// "Remote Control" authoring panel - opened from the toolbar (Toolbar.RemoteControl.js),
// same modal Dialog conventions as ReteGraphWindow.js. Lets an author, per scene:
// toggle rc_enabled and each rc_feature_* tri-state, set rc_collab_apply, and CRUD the
// rc_signals registry rows (spec: WordVerse/admin/REMOTE-CONTROL-SPEC.md sections 1.2
// and 2) with basic validation (unique slug keys, numeric ranges). Shows the scene's
// join code (read-only) when the effective config is enabled.
//
// Persistence goes through RemoteControl.js - the same authenticated WP REST +
// X-WP-Nonce mechanism every other editor save uses - into the exact ACF fields the
// PHP group `remote_control` defines, so the WP post edit screen stays in sync.

import { UIDiv, UIButton, UIText } from './libs/ui.js';
import {
	FEATURE_FLAGS,
	TRI_STATE_VALUES,
	COLLAB_APPLY_VALUES,
	SIGNAL_TYPES,
	normalizeSignalRow,
	validateSignals,
	fetchSceneRemoteControl,
	saveRemoteControl,
	announceRemoteControlChanged,
} from './RemoteControl.js';

let stylesInjected = false;
function injectStylesOnce() {
	if ( stylesInjected ) return;
	stylesInjected = true;
	const style = document.createElement( 'style' );
	style.textContent = `
		.RemoteControlWindow-content { width: 760px; max-width: 94vw; max-height: 86vh; display: flex; flex-direction: column; padding: 0; background:#1b1b1b; color:#eee; }
		.wvrc-header { display:flex; align-items:center; gap:10px; padding:8px 12px; border-bottom:1px solid #444; flex-shrink:0; }
		.wvrc-join-code { margin-left:auto; font-family:monospace; font-size:14px; letter-spacing:2px; color:#2fffe0; }
		.wvrc-join-code-label { font-size:11px; color:#999; margin-right:4px; letter-spacing:normal; }
		.wvrc-body { flex:1; overflow-y:auto; padding:10px 12px; font-size:12px; }
		.wvrc-section-title { font-weight:bold; margin:12px 0 6px; font-size:12px; }
		.wvrc-section-title:first-child { margin-top:0; }
		.wvrc-flag-grid { display:grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap:4px 14px; }
		.wvrc-flag-row { display:flex; align-items:center; justify-content:space-between; gap:6px; }
		.wvrc-flag-row label { color:#ccc; }
		.wvrc-flag-row select { font-size:11px; }
		.wvrc-signals-table { width:100%; border-collapse:collapse; font-size:11px; }
		.wvrc-signals-table th { text-align:left; color:#999; font-weight:normal; padding:2px 4px; }
		.wvrc-signals-table td { padding:2px 4px; vertical-align:middle; }
		.wvrc-signals-table input, .wvrc-signals-table select { width:100%; box-sizing:border-box; font-size:11px; }
		.wvrc-signals-table input[type=number] { width:52px; }
		.wvrc-signals-table input[type=color] { width:28px; padding:0; height:20px; }
		.wvrc-signal-remove { cursor:pointer; opacity:0.6; padding:0 4px; }
		.wvrc-signal-remove:hover { opacity:1; color:#ff5252; }
		.wvrc-errors { color:#ff6e6e; font-size:11px; white-space:pre-line; margin-top:8px; }
		.wvrc-footer { display:flex; align-items:center; gap:8px; padding:8px 12px; border-top:1px solid #444; flex-shrink:0; }
		.wvrc-status { font-size:11px; color:#999; }
		.wvrc-status-error { color:#ff6e6e; }
		.wvrc-status-saved { color:#8bc34a; }
		.wvrc-hint { color:#888; font-size:11px; margin:4px 0 0; }
	`;
	document.head.appendChild( style );
}

function makeSelect( options, value, onChange ) {
	const sel = document.createElement( 'select' );
	options.forEach( ( opt ) => {
		const option = document.createElement( 'option' );
		option.value = opt;
		option.textContent = opt;
		if ( opt === value ) option.selected = true;
		sel.appendChild( option );
	} );
	sel.addEventListener( 'change', () => onChange( sel.value ) );
	return sel;
}

function RemoteControlWindow( editor ) {

	injectStylesOnce();

	// Working copy edited by the form - loaded fresh from WP on every open().
	let values = null;
	let control = null;
	let loading = false;

	const dom = new UIDiv();
	dom.setClass( 'Dialog' );
	dom.dom.style.display = 'none';
	this.dom = dom.dom;

	const background = new UIDiv();
	background.setClass( 'Dialog-background' );
	background.dom.addEventListener( 'click', () => this.close() );
	dom.add( background );

	const content = new UIDiv();
	content.setClass( 'Dialog-content RemoteControlWindow-content' );
	dom.add( content );

	// ── Header ──────────────────────────────────────────────────────────────────

	const header = new UIDiv();
	header.setClass( 'wvrc-header' );
	content.add( header );
	header.add( new UIText( 'Remote Control' ).setClass( 'Label' ) );

	const joinCodeEl = document.createElement( 'span' );
	joinCodeEl.className = 'wvrc-join-code';
	header.dom.appendChild( joinCodeEl );

	const closeButton = new UIButton( 'Close' );
	closeButton.onClick( () => this.close() );
	header.add( closeButton );

	// ── Body (rebuilt from `values` on every load) ──────────────────────────────

	const body = document.createElement( 'div' );
	body.className = 'wvrc-body';
	content.dom.appendChild( body );

	const footer = new UIDiv();
	footer.setClass( 'wvrc-footer' );
	content.add( footer );

	const saveButton = new UIButton( 'Save' );
	footer.add( saveButton );

	const statusEl = document.createElement( 'span' );
	statusEl.className = 'wvrc-status';
	footer.dom.appendChild( statusEl );

	function setStatus( text, cls ) {
		statusEl.textContent = text;
		statusEl.className = 'wvrc-status' + ( cls ? ' wvrc-status-' + cls : '' );
	}

	function sceneId() {
		const wpData = editor.scene.userData.wpData;
		return wpData && wpData.id;
	}

	function renderJoinCode() {
		joinCodeEl.innerHTML = '';
		const label = document.createElement( 'span' );
		label.className = 'wvrc-join-code-label';
		label.textContent = 'Join code:';
		joinCodeEl.appendChild( label );
		joinCodeEl.appendChild( document.createTextNode(
			control && control.joinCode ? control.joinCode : '\u2014'
		) );
		joinCodeEl.title = control && control.joinCode
			? 'Phones join this scene with this code (read-only).'
			: 'Available once remote control is effectively enabled and saved.';
	}

	function render() {
		body.innerHTML = '';
		renderJoinCode();
		if ( loading ) {
			body.textContent = 'Loading\u2026';
			return;
		}
		if ( ! values ) {
			body.textContent = 'Save the scene at least once before configuring remote control.';
			return;
		}

		// ── Master switch + collab apply ──
		const generalTitle = document.createElement( 'div' );
		generalTitle.className = 'wvrc-section-title';
		generalTitle.textContent = 'General';
		body.appendChild( generalTitle );

		const generalGrid = document.createElement( 'div' );
		generalGrid.className = 'wvrc-flag-grid';
		body.appendChild( generalGrid );

		generalGrid.appendChild( flagRow( 'Remote control', values.rc_enabled, TRI_STATE_VALUES, ( v ) => {
			values.rc_enabled = v;
		}, 'Overrides the site-wide master switch for this scene.' ) );

		generalGrid.appendChild( flagRow( 'Collab apply', values.rc_collab_apply, COLLAB_APPLY_VALUES, ( v ) => {
			values.rc_collab_apply = v;
		}, 'Who may push a collaborative Hydra draft live in this scene.' ) );

		// ── Feature flags ──
		const flagsTitle = document.createElement( 'div' );
		flagsTitle.className = 'wvrc-section-title';
		flagsTitle.textContent = 'Features (inherit = site default)';
		body.appendChild( flagsTitle );

		const flagGrid = document.createElement( 'div' );
		flagGrid.className = 'wvrc-flag-grid';
		body.appendChild( flagGrid );

		FEATURE_FLAGS.forEach( ( flag ) => {
			flagGrid.appendChild( flagRow( flag, values[ 'rc_feature_' + flag ], TRI_STATE_VALUES, ( v ) => {
				values[ 'rc_feature_' + flag ] = v;
			} ) );
		} );

		// ── Signals registry ──
		const signalsTitle = document.createElement( 'div' );
		signalsTitle.className = 'wvrc-section-title';
		signalsTitle.textContent = 'Signals registry';
		body.appendChild( signalsTitle );

		const hint = document.createElement( 'div' );
		hint.className = 'wvrc-hint';
		hint.textContent = 'Named signals the phone controller board renders. Wire values are normalized 0-1; min/max/default describe the engineering range. cc/note optionally mirror a signal as MIDI for Hydra scripts and midi-input nodes (xy uses cc and cc+1; hsv uses cc, cc+1, cc+2 for R/G/B). hsv also exposes r/g/b (0-254) and hex outputs on its Rete \u2018Phone Signal\u2019 node, for driving an object\u2019s color_texture directly.';
		body.appendChild( hint );

		body.appendChild( renderSignalsTable() );

		const addSignal = document.createElement( 'button' );
		addSignal.textContent = '+ Add signal';
		addSignal.style.marginTop = '6px';
		addSignal.addEventListener( 'click', () => {
			values.rc_signals.push( normalizeSignalRow( {
				key: uniqueKey( 'signal' ),
				type: 'fader',
				min: 0,
				max: 1,
				default: 0,
			} ) );
			render();
		} );
		body.appendChild( addSignal );

		const errorsEl = document.createElement( 'div' );
		errorsEl.className = 'wvrc-errors';
		errorsEl.id = 'wvrc-errors';
		body.appendChild( errorsEl );
	}

	function flagRow( label, value, options, onChange, title ) {
		const row = document.createElement( 'div' );
		row.className = 'wvrc-flag-row';
		if ( title ) row.title = title;
		const labelEl = document.createElement( 'label' );
		labelEl.textContent = label;
		row.appendChild( labelEl );
		row.appendChild( makeSelect( options, value, onChange ) );
		return row;
	}

	function uniqueKey( base ) {
		const existing = new Set( values.rc_signals.map( ( row ) => row.key ) );
		if ( ! existing.has( base ) ) return base;
		let i = 2;
		while ( existing.has( base + '-' + i ) ) i ++;
		return base + '-' + i;
	}

	function renderSignalsTable() {
		const table = document.createElement( 'table' );
		table.className = 'wvrc-signals-table';
		const head = table.createTHead().insertRow();
		[ 'Key', 'Label', 'Type', 'Min', 'Max', 'Default', 'Color', 'CC', 'Note', 'Group', '' ].forEach( ( column ) => {
			const th = document.createElement( 'th' );
			th.textContent = column;
			head.appendChild( th );
		} );

		const tbody = table.createTBody();
		values.rc_signals.forEach( ( row, index ) => {
			const tr = tbody.insertRow();

			const textCell = ( prop, placeholder, normalize ) => {
				const input = document.createElement( 'input' );
				input.type = 'text';
				input.value = row[ prop ] == null ? '' : row[ prop ];
				if ( placeholder ) input.placeholder = placeholder;
				input.addEventListener( 'change', () => {
					row[ prop ] = normalize ? normalize( input.value ) : input.value;
					input.value = row[ prop ];
				} );
				tr.insertCell().appendChild( input );
			};

			const numberCell = ( prop, min, max, allowEmpty ) => {
				const input = document.createElement( 'input' );
				input.type = 'number';
				input.step = 'any';
				if ( min !== undefined ) input.min = String( min );
				if ( max !== undefined ) input.max = String( max );
				input.value = row[ prop ] == null ? '' : row[ prop ];
				input.addEventListener( 'change', () => {
					if ( allowEmpty && input.value === '' ) {
						row[ prop ] = null;
						return;
					}
					const n = Number( input.value );
					row[ prop ] = Number.isFinite( n ) ? n : ( allowEmpty ? null : 0 );
				} );
				tr.insertCell().appendChild( input );
			};

			textCell( 'key', 'hero-brightness', ( v ) => normalizeSignalRow( { key: v } ).key );
			textCell( 'label', 'Phone UI label' );

			const typeCell = tr.insertCell();
			typeCell.appendChild( makeSelect( SIGNAL_TYPES, row.type, ( v ) => {
				row.type = v;
			} ) );

			numberCell( 'min' );
			numberCell( 'max' );
			numberCell( 'default' );

			const colorCell = tr.insertCell();
			const colorInput = document.createElement( 'input' );
			colorInput.type = 'color';
			colorInput.value = /^#[0-9a-fA-F]{6}$/.test( row.color ) ? row.color : '#77ddff';
			colorInput.title = row.color || 'accent color';
			colorInput.addEventListener( 'change', () => {
				row.color = colorInput.value;
			} );
			colorCell.appendChild( colorInput );

			numberCell( 'cc', 0, 127, true );
			numberCell( 'note', 0, 127, true );
			textCell( 'group', '' );

			const removeCell = tr.insertCell();
			const remove = document.createElement( 'span' );
			remove.className = 'wvrc-signal-remove';
			remove.textContent = '\u00d7';
			remove.title = 'Remove this signal';
			remove.addEventListener( 'click', () => {
				values.rc_signals.splice( index, 1 );
				render();
			} );
			removeCell.appendChild( remove );
		} );

		if ( ! values.rc_signals.length ) {
			const tr = tbody.insertRow();
			const td = tr.insertCell();
			td.colSpan = 11;
			td.style.color = '#888';
			td.textContent = 'No signals yet - the phone board will be empty (legacy model lanes excepted).';
		}

		return table;
	}

	// ── Load / save ─────────────────────────────────────────────────────────────

	async function load() {
		const id = sceneId();
		if ( ! id ) {
			values = null;
			render();
			return;
		}
		loading = true;
		render();
		try {
			const snapshot = await fetchSceneRemoteControl( id );
			values = snapshot.values;
			control = snapshot.control;
		} catch ( err ) {
			console.error( 'RemoteControlWindow: load failed', err );
			values = null;
			setStatus( 'Load failed - see console', 'error' );
		}
		loading = false;
		render();
	}

	saveButton.onClick( async () => {
		const id = sceneId();
		if ( ! id || ! values ) return;

		values.rc_signals = values.rc_signals.map( normalizeSignalRow );
		const errors = validateSignals( values.rc_signals );
		const errorsEl = body.querySelector( '#wvrc-errors' );
		if ( errors.length ) {
			if ( errorsEl ) errorsEl.textContent = errors.join( '\n' );
			setStatus( 'Fix validation errors before saving', 'error' );
			return;
		}
		if ( errorsEl ) errorsEl.textContent = '';

		setStatus( 'Saving\u2026' );
		try {
			await saveRemoteControl( id, values );
			// Re-fetch so the merged `control` block (joinCode, effective flags after
			// the tri-state merge) reflects what the server actually computed.
			const snapshot = await fetchSceneRemoteControl( id );
			values = snapshot.values;
			control = snapshot.control;
			if ( editor.scene.userData.wpData ) editor.scene.userData.wpData.control = control;
			announceRemoteControlChanged( control );
			render();
			setStatus( 'Saved', 'saved' );
		} catch ( err ) {
			console.error( 'RemoteControlWindow: save failed', err );
			setStatus( 'Save failed - see console', 'error' );
		}
	} );

	// ── Open/close ──────────────────────────────────────────────────────────────

	this.open = function () {
		this.dom.style.display = '';
		if ( document.activeElement && document.activeElement !== document.body ) document.activeElement.blur();
		setStatus( '' );
		load();
	};

	this.close = function () {
		this.dom.style.display = 'none';
	};

}

export { RemoteControlWindow };
