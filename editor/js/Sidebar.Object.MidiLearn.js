import { UIRow, UIButton, UIText } from './libs/ui.js';
import {
	fetchSceneRemoteControl,
	saveRemoteControl,
	announceRemoteControlChanged,
	slugifySignalKey,
	normalizeSignalRow,
	validateSignals,
} from './RemoteControl.js';
import { onSignalActivity } from './SignalRegistry.js';

// Guided "Signal Learn" wizard, ported from feature/virtual-midi-mqtt-bridge's MIDI
// Learn and extended for the signals registry (REMOTE-CONTROL-SPEC.md section 2): the
// author wiggles a control on a connected phone (or real hardware) and the wizard
// captures whichever CC is currently moving. Two modes, both driven by the same live
// capture readout:
//
//   - Signals registry mode (whenever the scene's effective remote-control config is
//     enabled): bind the captured CC to an existing rc_signals row's `cc` field, or
//     create a new signal row prefilled from the captured CC. Persisted immediately
//     through RemoteControl.js (same ACF REST write as the Remote Control panel).
//
//   - Legacy Hydra-template mode (when features.legacyModelLanes is on, or when
//     remote control is off entirely - plain hardware MIDI): steps through starter
//     parameter templates, inserting `hydraInstance.ccN` chains into the selected
//     object's Hydra script. Bindings are never spliced into an existing non-empty
//     script (too fragile to safely rewrite arbitrary author-written Hydra chains) -
//     a `// @midiLearn ccN -> key` reference comment is prepended instead, so the
//     binding rides along in the same `texture` string that's already persisted to
//     WordPress (see Sidebar.Object.js's _applyHydraTexture) and doubles as a way to
//     reconstruct "already learned" state from the saved script text alone.
//
// Uses navigator.requestMIDIAccess() directly - already polyfilled globally for this
// editor by collab/mqtt/VirtualMidiBridge.js when remote control is enabled, so this
// works identically whether the "MIDI" is real hardware or a phone over the bridge
// (registry signals reach it via their cc mirror; the moving signal's key is also
// shown directly via SignalRegistry activity).

const TEMPLATES = [
	{
		key: 'brightness',
		label: 'Brightness',
		instructions: 'Wiggle a fader on a connected phone for brightness.',
		starterCode: function ( cc ) {
			return 'osc(6, 0.1, 1).color(1, 1, 1, () => hydraInstance.cc' + cc + ').out(hydraInstance.synth.o0)';
		}
	},
	{
		key: 'kaleid',
		label: 'Kaleidoscope amount',
		instructions: 'Wiggle a fader for the kaleidoscope segment count.',
		starterCode: function ( cc ) {
			return 'osc(8, -0.1, 0.5).kaleid(() => 2 + hydraInstance.cc' + cc + ' / 12).out(hydraInstance.synth.o0)';
		}
	},
	{
		key: 'rotateSpeed',
		label: 'Rotation speed',
		instructions: 'Wiggle a fader for rotation speed (center = still).',
		starterCode: function ( cc ) {
			return 'shape(4).rotate(0, () => (hydraInstance.cc' + cc + ' - 64) / 400).out(hydraInstance.synth.o0)';
		}
	},
	{
		key: 'colorPulse',
		label: 'Color pulse',
		instructions: 'Wiggle a fader to pulse the hue.',
		starterCode: function ( cc ) {
			return 'noise(3).color(() => hydraInstance.cc' + cc + ' / 127, 0.4, () => 1 - hydraInstance.cc' + cc + ' / 127).out(hydraInstance.synth.o0)';
		}
	}
];

const CREATE_NEW = '__create_new__';

function SidebarObjectMidiLearn( editor, objectHydraScript, resolveTextureRoot, applyHydraTexture ) {

	let overlay = null;
	let midiInputs = [];
	let activity = new Map(); // cc -> { value, score }
	let pollTimer = null;
	let stepIndex = 0;
	let learned = [];
	let mode = 'signals'; // 'signals' | 'legacy'
	let lastSignalKey = ''; // most recently moving named signal (via SignalRegistry)
	let lastSignalAt = 0;
	let unsubscribeSignals = null;
	let saving = false;

	function control() {
		const wpData = editor.scene.userData.wpData;
		return ( wpData && wpData.control ) || null;
	}

	function sceneId() {
		const wpData = editor.scene.userData.wpData;
		return wpData && wpData.id;
	}

	function signalsModeAvailable() {
		return !! control();
	}

	function legacyModeAvailable() {
		const cfg = control();
		// No remote control at all = original hardware-MIDI behavior; with remote
		// control on, the Hydra starter templates are the experiment's CC-lane
		// workflow and stay gated behind features.legacyModelLanes.
		return ! cfg || ! ! ( cfg.features && cfg.features.legacyModelLanes );
	}

	function registrySignals() {
		const cfg = control();
		return cfg && Array.isArray( cfg.signals ) ? cfg.signals : [];
	}

	function openWizard() {
		if ( ! editor.selected ) return;
		stepIndex = 0;
		learned = [];
		activity.clear();
		lastSignalKey = '';
		lastSignalAt = 0;
		mode = signalsModeAvailable() ? 'signals' : 'legacy';
		buildOverlay();
		attachMidi();
		unsubscribeSignals = onSignalActivity( ( key, value, ts ) => {
			lastSignalKey = key;
			lastSignalAt = ts;
		} );
		startPolling();
		renderMode();
	}

	function closeWizard() {
		stopPolling();
		detachMidi();
		if ( unsubscribeSignals ) {
			unsubscribeSignals();
			unsubscribeSignals = null;
		}
		if ( overlay && overlay.parentNode ) overlay.parentNode.removeChild( overlay );
		overlay = null;
	}

	function attachMidi() {
		if ( ! navigator.requestMIDIAccess ) return;
		navigator.requestMIDIAccess().then( function ( access ) {
			midiInputs = Array.from( access.inputs.values() );
			midiInputs.forEach( function ( input ) {
				input.onmidimessage = onMidiMessage;
			} );
		} ).catch( function ( err ) {
			console.warn( '[SignalLearn] requestMIDIAccess failed', err );
		} );
	}

	function detachMidi() {
		midiInputs.forEach( function ( input ) { input.onmidimessage = null; } );
		midiInputs = [];
		activity.clear();
	}

	function onMidiMessage( event ) {
		const status = event.data[ 0 ], data1 = event.data[ 1 ], data2 = event.data[ 2 ];
		if ( ( status & 0xf0 ) !== 0xb0 ) return; // only control-change messages are learnable
		const prev = activity.get( data1 ) || { value: data2, score: 0 };
		const delta = Math.abs( data2 - prev.value );
		activity.set( data1, { value: data2, score: prev.score * 0.7 + delta } );
	}

	// The CC with the most recent movement "wins" - an author wiggling one fader will
	// quickly dominate over any incidental idle jitter on other CCs.
	function mostActiveCC() {
		let best = null;
		activity.forEach( function ( v, cc ) {
			if ( v.score > 1 && ( ! best || v.score > best.score ) ) best = { cc: cc, score: v.score, value: v.value };
		} );
		return best;
	}

	function startPolling() {
		pollTimer = setInterval( function () {
			activity.forEach( function ( v ) { v.score *= 0.9; } );
			renderLiveReadout();
		}, 150 );
	}

	function stopPolling() {
		if ( pollTimer ) clearInterval( pollTimer );
		pollTimer = null;
	}

	function buildOverlay() {
		overlay = document.createElement( 'div' );
		overlay.style.cssText =
			'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.6);' +
			'z-index:10000;display:flex;align-items:center;justify-content:center;font-family:sans-serif;';

		const card = document.createElement( 'div' );
		card.style.cssText =
			'background:#1b1b1b;border:1px solid #444;border-radius:10px;padding:20px 24px;width:360px;color:#eee;';
		overlay.appendChild( card );

		card.innerHTML =
			'<div style="display:flex;align-items:center;margin-bottom:8px;">' +
			'<div style="font-size:14px;font-weight:bold;">Signal Learn</div>' +
			'<div id="wv-learn-mode-switch" style="margin-left:auto;display:flex;gap:4px;"></div>' +
			'</div>' +
			'<div id="wv-learn-body"></div>' +
			'<div style="font-size:11px;opacity:0.7;margin:10px 0 4px;">Currently seeing:</div>' +
			'<div id="wv-learn-readout" style="font-family:monospace;font-size:13px;margin-bottom:6px;">\u2014</div>' +
			'<div style="height:8px;background:#333;border-radius:4px;overflow:hidden;margin-bottom:14px;">' +
			'<div id="wv-learn-bar" style="height:100%;width:0%;background:#2fffe0;"></div></div>' +
			'<div style="display:flex;gap:8px;justify-content:flex-end;" id="wv-learn-buttons"></div>' +
			'<div id="wv-learn-summary" style="margin-top:12px;font-size:11px;opacity:0.8;"></div>';

		document.body.appendChild( overlay );

		const modeSwitch = card.querySelector( '#wv-learn-mode-switch' );
		if ( signalsModeAvailable() && legacyModeAvailable() ) {
			[ [ 'signals', 'Signals' ], [ 'legacy', 'Hydra templates' ] ].forEach( function ( pair ) {
				const btn = document.createElement( 'button' );
				btn.textContent = pair[ 1 ];
				btn.dataset.mode = pair[ 0 ];
				btn.style.cssText = 'padding:3px 8px;font-size:11px;';
				btn.onclick = function () {
					mode = pair[ 0 ];
					renderMode();
				};
				modeSwitch.appendChild( btn );
			} );
		}
	}

	function setSummary( text ) {
		if ( ! overlay ) return;
		overlay.querySelector( '#wv-learn-summary' ).textContent = text;
	}

	function renderMode() {
		if ( ! overlay ) return;

		const modeSwitch = overlay.querySelector( '#wv-learn-mode-switch' );
		Array.from( modeSwitch.children ).forEach( function ( btn ) {
			btn.style.background = btn.dataset.mode === mode ? '#2fffe0' : '';
			btn.style.color = btn.dataset.mode === mode ? '#111' : '';
		} );

		if ( mode === 'signals' ) renderSignalsMode();
		else renderLegacyStep();
	}

	// ── Signals registry mode ────────────────────────────────────────────────────

	function renderSignalsMode() {
		const body = overlay.querySelector( '#wv-learn-body' );
		body.innerHTML =
			'<div style="font-size:12px;margin-bottom:8px;">Move a phone control (or hardware fader), pick where to bind the captured CC, then Capture.</div>' +
			'<div style="display:flex;gap:6px;align-items:center;">' +
			'<span style="font-size:11px;opacity:0.7;">Bind to:</span>' +
			'<select id="wv-learn-signal-target" style="flex:1;font-size:12px;"></select>' +
			'</div>';

		const targetSelect = body.querySelector( '#wv-learn-signal-target' );
		registrySignals().forEach( function ( row ) {
			const option = document.createElement( 'option' );
			option.value = row.key;
			option.textContent = row.key + ( row.cc === null || row.cc === undefined ? '' : ' (cc' + row.cc + ')' );
			targetSelect.appendChild( option );
		} );
		const createOption = document.createElement( 'option' );
		createOption.value = CREATE_NEW;
		createOption.textContent = '+ create new signal from captured CC';
		targetSelect.appendChild( createOption );
		if ( ! registrySignals().length ) targetSelect.value = CREATE_NEW;

		const buttons = overlay.querySelector( '#wv-learn-buttons' );
		buttons.innerHTML =
			'<button id="wv-learn-capture" style="padding:6px 12px;background:#2fffe0;border:none;border-radius:4px;">Capture</button>' +
			'<button id="wv-learn-finish" style="padding:6px 12px;">Close</button>';
		buttons.querySelector( '#wv-learn-capture' ).onclick = captureSignalBinding;
		buttons.querySelector( '#wv-learn-finish' ).onclick = closeWizard;
	}

	// Binds the captured CC to the chosen rc_signals row (or creates a new row
	// prefilled from it) and persists immediately - fetches a fresh snapshot first so
	// a concurrent Remote Control panel save isn't clobbered.
	async function captureSignalBinding() {
		if ( saving ) return;
		const best = mostActiveCC();
		if ( ! best ) {
			setSummary( 'No moving CC detected yet - wiggle a control first.' );
			return;
		}
		const id = sceneId();
		if ( ! id ) {
			setSummary( 'Save the scene at least once before binding signals.' );
			return;
		}
		const targetSelect = overlay.querySelector( '#wv-learn-signal-target' );
		const target = targetSelect ? targetSelect.value : CREATE_NEW;

		saving = true;
		setSummary( 'Saving\u2026' );
		try {
			const snapshot = await fetchSceneRemoteControl( id );
			const rows = snapshot.values.rc_signals;

			if ( target === CREATE_NEW ) {
				// Prefill from the moving named signal when one was seen recently
				// (phone board already registry-driven), else from the raw CC.
				const freshSignal = lastSignalKey && ( Date.now() - lastSignalAt ) < 5000 ? lastSignalKey : '';
				let key = slugifySignalKey( freshSignal || ( 'cc-' + best.cc ) );
				const existingKeys = new Set( rows.map( function ( row ) { return row.key; } ) );
				let candidate = key, i = 2;
				while ( existingKeys.has( candidate ) ) candidate = key + '-' + ( i ++ );
				rows.push( normalizeSignalRow( {
					key: candidate,
					label: freshSignal || ( 'CC ' + best.cc ),
					type: 'fader',
					min: 0,
					max: 1,
					default: best.value / 127,
					cc: best.cc,
				} ) );
				setSummary( 'Created signal "' + candidate + '" \u2192 CC' + best.cc );
			} else {
				const row = rows.find( function ( r ) { return r.key === target; } );
				if ( ! row ) throw new Error( 'signal row "' + target + '" no longer exists' );
				row.cc = best.cc;
				setSummary( 'Bound "' + target + '" \u2192 CC' + best.cc );
			}

			const errors = validateSignals( rows );
			if ( errors.length ) throw new Error( errors.join( '; ' ) );

			await saveRemoteControl( id, { rc_signals: rows } );
			const updated = await fetchSceneRemoteControl( id );
			if ( editor.scene.userData.wpData ) editor.scene.userData.wpData.control = updated.control;
			announceRemoteControlChanged( updated.control );
			renderSignalsMode();
		} catch ( err ) {
			console.error( '[SignalLearn] binding save failed', err );
			setSummary( 'Save failed: ' + err.message );
		}
		saving = false;
	}

	// ── Legacy Hydra-template mode (features.legacyModelLanes) ──────────────────

	function renderLegacyStep() {
		const body = overlay.querySelector( '#wv-learn-body' );
		const step = TEMPLATES[ stepIndex ];

		const buttons = overlay.querySelector( '#wv-learn-buttons' );
		buttons.innerHTML =
			'<button id="wv-learn-skip" style="padding:6px 12px;">Skip</button>' +
			'<button id="wv-learn-capture" style="padding:6px 12px;background:#2fffe0;border:none;border-radius:4px;">Capture</button>' +
			'<button id="wv-learn-finish" style="padding:6px 12px;">Finish</button>';
		buttons.querySelector( '#wv-learn-skip' ).onclick = nextLegacyStep;
		buttons.querySelector( '#wv-learn-capture' ).onclick = captureLegacyStep;
		buttons.querySelector( '#wv-learn-finish' ).onclick = closeWizard;

		if ( ! step ) {
			body.innerHTML = '<div style="font-size:12px;opacity:0.8;margin-bottom:10px;">All done</div>';
			setSummary( learned.length
				? 'Captured: ' + learned.map( function ( l ) { return l.label + ' \u2192 CC' + l.cc; } ).join( ', ' )
				: 'No new bindings captured.' );
			buttons.querySelector( '#wv-learn-capture' ).style.display = 'none';
			buttons.querySelector( '#wv-learn-skip' ).style.display = 'none';
			return;
		}

		body.innerHTML =
			'<div style="font-size:12px;opacity:0.8;margin-bottom:10px;">Step ' + ( stepIndex + 1 ) + ' of ' + TEMPLATES.length +
			' \u2014 ' + step.label + '</div>' +
			'<div style="font-size:12px;margin-bottom:10px;">' + step.instructions + '</div>';
	}

	function renderLiveReadout() {
		if ( ! overlay ) return;
		const readoutEl = overlay.querySelector( '#wv-learn-readout' );
		const barEl = overlay.querySelector( '#wv-learn-bar' );
		if ( ! readoutEl ) return;
		const best = mostActiveCC();
		const signalFresh = lastSignalKey && ( Date.now() - lastSignalAt ) < 3000;
		if ( best ) {
			readoutEl.textContent = 'CC' + best.cc + ' = ' + best.value + ( signalFresh ? '  (signal: ' + lastSignalKey + ')' : '' );
			barEl.style.width = Math.round( ( best.value / 127 ) * 100 ) + '%';
		} else if ( signalFresh ) {
			readoutEl.textContent = 'signal: ' + lastSignalKey + ' (no CC mirror configured)';
			barEl.style.width = '0%';
		} else {
			readoutEl.textContent = '\u2014 (move a control)';
			barEl.style.width = '0%';
		}
	}

	function nextLegacyStep() {
		stepIndex ++;
		activity.clear();
		renderLegacyStep();
	}

	function captureLegacyStep() {
		const step = TEMPLATES[ stepIndex ];
		const best = mostActiveCC();
		if ( ! step || ! best ) return;

		learned.push( { key: step.key, label: step.label, cc: best.cc } );

		const object = editor.selected;
		const existing = ( objectHydraScript.getValue() || '' ).trim();
		const marker = '// @midiLearn cc' + best.cc + ' -> ' + step.key;

		const code = existing
			? marker + ' (reference only -- wire hydraInstance.cc' + best.cc + ' into your chain above)\n' + existing
			: marker + '\n' + step.starterCode( best.cc );

		objectHydraScript.setValue( code );
		applyHydraTexture( object, code );

		nextLegacyStep();
	}

	const container = new UIRow();
	const learnButton = new UIButton( 'Signal Learn\u2026' ).onClick( openWizard );
	learnButton.dom.title = 'Guided wizard: wiggle a phone control to bind its CC to a registry signal, or capture CC numbers for Hydra starter templates.';
	container.add( new UIText( '' ).setWidth( '90px' ) );
	container.add( learnButton );
	return container;
}

export { SidebarObjectMidiLearn };
