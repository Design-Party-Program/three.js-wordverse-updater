// Virtual MIDI + signal bridge for the WordVerse three.js editor's own live previews
// (per-object hydraInstance canvases and the Rete Interactions preview). Ported from
// feature/virtual-midi-mqtt-bridge with the REMOTE-CONTROL-SPEC.md hardening applied:
//
//   - Only activates when the scene's effective remote-control config (the REST
//     `control` field on the vr-scenes post) is enabled - see startVirtualMidiBridge().
//   - Broker URL comes from that config (control.broker.url), never hardcoded.
//   - When control.broker.auth === 'token' it authenticates with a short-lived
//     HMAC token from GET /wp-json/<slug>/v1/mqtt-token?scene_id=<id> (username
//     'token', password = token) instead of static credentials.
//
// Patches navigator.requestMIDIAccess so any HydraMidi-style script authored in the
// Hydra textarea - and the editor's own MidiRegistry.js - also receives messages from
// `wordverse-midi-<sceneId>`. Additionally subscribes `wordverse-signal-<sceneId>/+`
// (the canonical named-signal transport, spec section 3: one retained subtopic per
// signal key, so late joiners receive the last value of every signal): every signal
// message updates SignalRegistry.js (feeding the Rete 'phone-signal' node) and, when
// the signal's registry row declares a cc/note mirror, is re-emitted as a synthetic
// MIDI message so existing Hydra scripts and 'midi-input' nodes respond without
// changes - byte-compatible with the player's virtual-MIDI bridge (see spec section
// 2's `cc` notes).

import { setSignalRegistry, getSignalMeta, updateSignalValue } from '../../SignalRegistry.js';
import { connectTokenMqttClient } from './mqttTokenClient.js';

class VirtualMidiInput {
	constructor() {
		this.id = 'virtual-mqtt-input';
		this.name = 'WordVerse Virtual MIDI (MQTT)';
		this.manufacturer = 'WordVerse';
		this.state = 'connected';
		this.connection = 'open';
		this.onmidimessage = null;
	}

	dispatch( event ) {
		if ( this.onmidimessage ) this.onmidimessage( event );
	}
}

// A scene can have several independently MIDI-controlled Hydra objects, each calling
// navigator.requestMIDIAccess() and assigning its own onmidimessage. A single shared
// VirtualMidiInput would let the last caller silently steal every earlier caller's
// messages (same limitation real MIDIInput has), so each requestMIDIAccess() call gets
// its own instance, and every instance receives every incoming MQTT message.
const activeVirtualInputs = new Set();
let polyfilled = false;

function installVirtualMidiAccessPolyfill() {
	if ( polyfilled || typeof navigator === 'undefined' ) return;
	polyfilled = true;

	const originalRequestMIDIAccess = navigator.requestMIDIAccess ? navigator.requestMIDIAccess.bind( navigator ) : null;

	navigator.requestMIDIAccess = async ( options ) => {
		const virtualInput = new VirtualMidiInput();
		activeVirtualInputs.add( virtualInput );

		const inputs = new Map();
		inputs.set( virtualInput.id, virtualInput );

		if ( originalRequestMIDIAccess ) {
			try {
				const real = await originalRequestMIDIAccess( options );
				real.inputs.forEach( ( input, key ) => inputs.set( key, input ) );
			} catch ( e ) {
				// Real MIDI unavailable/denied - virtual input still works on its own.
			}
		}

		return { inputs, outputs: new Map(), sysexEnabled: false, onstatechange: null };
	};
}

function dispatchVirtualMidi( status, data1, data2 ) {
	const event = { data: new Uint8Array( [ status & 0xff, data1 & 0x7f, data2 & 0x7f ] ) };
	activeVirtualInputs.forEach( ( input ) => input.dispatch( event ) );
}

// Token fetch + broker-URL normalization live in mqttTokenClient.js, shared with the
// collaborative Hydra sessions (Sidebar.Object.HydraCollab.js) so every remote-control
// feature uses the identical token-auth gated connection path.

class VirtualMidiBridge {
	#mqtt = null;
	#vrPostId;
	#control;
	#midiTopic;
	#signalTopicPrefix;
	#choiceIndexByKey = new Map(); // last picked index per `choice` signal (for note-off)
	#stopped = false;
	#retryTimer = null;
	#retryDelayMs = 5000;

	constructor( vrPostId, control ) {
		this.#vrPostId = vrPostId;
		this.#control = control || null;
		this.#midiTopic = `wordverse-midi-${ vrPostId }`;
		// Per-key retained subtopics (spec section 3): subscribe the one wildcard the
		// broker ACL allows token clients - this scene's own `/+` - so the last value
		// of EVERY signal is replayed on join, not just the last message overall.
		this.#signalTopicPrefix = `wordverse-signal-${ vrPostId }/`;
	}

	async connect() {
		const control = this.#control;
		if ( ! control || ! control.enabled || ! control.broker || ! control.broker.url ) {
			// Effective remote control disabled (or no broker configured): stay offline.
			return;
		}

		installVirtualMidiAccessPolyfill();
		setSignalRegistry( control.signals || [] );

		// connectTokenMqttClient fetches a fresh short-lived token on every
		// (re)connect attempt, so an expiry-triggered disconnect heals itself.
		let client;
		try {
			client = await connectTokenMqttClient( control, this.#vrPostId, 'midi' );
		} catch ( err ) {
			console.warn( 'VirtualMidiBridge: MQTT connect failed, retrying later -', err.message );
			this.#scheduleReconnect();
			return;
		}
		if ( this.#stopped ) {
			try { client.disconnect(); } catch ( e ) { /* already gone */ }
			return;
		}

		this.#mqtt = client;
		this.#retryDelayMs = 5000;
		this.#mqtt.onMessageArrived = ( msg ) => this.#onMessage( msg );
		this.#mqtt.onConnectionLost = ( responseObject ) => {
			if ( responseObject && responseObject.errorCode !== 0 ) {
				console.warn( 'VirtualMidiBridge: connection lost -', responseObject.errorMessage );
			}
			this.#scheduleReconnect();
		};
		this.#mqtt.subscribe( this.#midiTopic );
		this.#mqtt.subscribe( this.#signalTopicPrefix + '+' );
		console.log( `VirtualMidiBridge: connected, listening on ${ this.#midiTopic } + ${ this.#signalTopicPrefix }+` );
	}

	disconnect() {
		this.#stopped = true;
		if ( this.#retryTimer ) {
			clearTimeout( this.#retryTimer );
			this.#retryTimer = null;
		}
		if ( this.#mqtt ) {
			try {
				this.#mqtt.disconnect();
			} catch ( e ) {
				// Already disconnected.
			}
			this.#mqtt = null;
		}
	}

	#scheduleReconnect() {
		if ( this.#stopped || this.#retryTimer ) return;
		this.#retryTimer = setTimeout( () => {
			this.#retryTimer = null;
			if ( ! this.#stopped ) this.connect();
		}, this.#retryDelayMs );
		this.#retryDelayMs = Math.min( this.#retryDelayMs * 2, 60000 );
	}

	#onMessage( msg ) {
		let parsed;
		try {
			parsed = JSON.parse( msg.payloadString );
		} catch ( e ) {
			console.warn( 'VirtualMidiBridge: failed to parse MQTT payload', e );
			return;
		}

		if ( msg.destinationName === this.#midiTopic ) {
			// Legacy lanes / raw MIDI mirror: { status, data1, data2 }.
			dispatchVirtualMidi( parsed.status, parsed.data1, parsed.data2 );
			return;
		}

		if ( msg.destinationName.indexOf( this.#signalTopicPrefix ) === 0 ) {
			// Canonical named-signal transport (one retained subtopic per key):
			// wordverse-signal-<sceneId>/<key>, payload { key, value, clientId, ts } -
			// value is normalized 0-1 (xy: {x,y}). The payload `key` is authoritative;
			// the subtopic segment is the fallback for sparse payloads.
			const topicKey = msg.destinationName.slice( this.#signalTopicPrefix.length );
			const key = ( parsed && typeof parsed.key === 'string' && parsed.key ) ? parsed.key : topicKey;
			if ( ! key || key.indexOf( '/' ) !== - 1 ) return;
			updateSignalValue( key, parsed.value, parsed.ts );
			this.#mirrorSignalToMidi( key, parsed.value, parsed.channel );
		}
	}

	// Re-emit a registry signal as MIDI per its row's cc/note mirror config so Hydra
	// scripts (hydraInstance.ccN) and Rete 'midi-input' nodes see phone signals too.
	// `channel` (1-16, from the signal message's optional `channel` field - spec §3,
	// set from the sending phone's own jam bank) attributes this mirror to the same
	// MIDI channel that phone's direct legacy-lane publishes already use; absent falls
	// back to channel 0 (status byte unmodified), same as before this field existed.
	#mirrorSignalToMidi( key, value, channel ) {
		const row = getSignalMeta( key );
		if ( ! row ) return;

		const clamp01 = ( v ) => Math.min( 1, Math.max( 0, Number( v ) || 0 ) );
		const cc = ( row.cc === 0 || row.cc ) && row.cc !== '' ? Number( row.cc ) : null;
		const note = ( row.note === 0 || row.note ) && row.note !== '' ? Number( row.note ) : null;
		const ch = Number.isFinite( Number( channel ) ) && Number( channel ) >= 1 ? ( Number( channel ) - 1 ) & 0x0f : 0;
		const ccStatus = 0xb0 | ch;
		const noteOnStatus = 0x90 | ch;
		const noteOffStatus = 0x80 | ch;

		// Choice list: wire value is the picked string. CC = normalized index; note =
		// (base note + index), releasing the previous pick (same as the player's bridge).
		if ( row.type === 'choice' ) {
			const list = Array.isArray( row.values ) ? row.values : [];
			const index = list.indexOf( String( value ) );
			if ( index < 0 ) return;
			if ( cc !== null && Number.isFinite( cc ) ) {
				dispatchVirtualMidi( ccStatus, cc, Math.round( ( list.length > 1 ? index / ( list.length - 1 ) : 0 ) * 127 ) );
			}
			if ( note !== null && Number.isFinite( note ) ) {
				const previous = this.#choiceIndexByKey.get( key );
				if ( previous !== index ) {
					if ( previous !== undefined && note + previous <= 127 ) dispatchVirtualMidi( noteOffStatus, note + previous, 0 );
					if ( note + index <= 127 ) dispatchVirtualMidi( noteOnStatus, note + index, 127 );
					this.#choiceIndexByKey.set( key, index );
				}
			}
			return;
		}

		if ( cc !== null && Number.isFinite( cc ) ) {
			if ( row.type === 'hsv' && value && typeof value === 'object' && 'r' in value ) {
				// hsv: cc carries R, cc+1 carries G, cc+2 carries B (spec section 2).
				dispatchVirtualMidi( ccStatus, cc, Math.round( clamp01( value.r ) * 127 ) );
				if ( cc + 1 <= 127 ) dispatchVirtualMidi( ccStatus, cc + 1, Math.round( clamp01( value.g ) * 127 ) );
				if ( cc + 2 <= 127 ) dispatchVirtualMidi( ccStatus, cc + 2, Math.round( clamp01( value.b ) * 127 ) );
			} else if ( value && typeof value === 'object' ) {
				// xy: cc carries x, cc + 1 carries y (spec section 2).
				dispatchVirtualMidi( ccStatus, cc, Math.round( clamp01( value.x ) * 127 ) );
				if ( cc + 1 <= 127 ) dispatchVirtualMidi( ccStatus, cc + 1, Math.round( clamp01( value.y ) * 127 ) );
			} else {
				dispatchVirtualMidi( ccStatus, cc, Math.round( clamp01( value ) * 127 ) );
			}
		}

		if ( note !== null && Number.isFinite( note ) && row.type === 'toggle' && ! ( value && typeof value === 'object' ) ) {
			const on = clamp01( value ) >= 0.5;
			dispatchVirtualMidi( on ? noteOnStatus : noteOffStatus, note, on ? 127 : 0 );
		}
	}
}

// Gating entry point used by index.html: connects only when the effective config is
// enabled, and transparently reconnects/disconnects when the Remote Control panel
// saves a new config (RemoteControlWindow.js dispatches the window event below after
// a successful save + re-fetch of the REST `control` field).
function startVirtualMidiBridge( vrPostId, control ) {
	let bridge = null;

	const apply = ( nextControl ) => {
		if ( bridge ) {
			bridge.disconnect();
			bridge = null;
		}
		setSignalRegistry( nextControl && nextControl.signals ? nextControl.signals : [] );
		if ( nextControl && nextControl.enabled && nextControl.broker && nextControl.broker.url ) {
			bridge = new VirtualMidiBridge( vrPostId, nextControl );
			bridge.connect();
		}
	};

	apply( control );

	const onChanged = ( event ) => apply( event.detail || null );
	window.addEventListener( 'wordverse-remote-control-changed', onChanged );

	return {
		stop() {
			window.removeEventListener( 'wordverse-remote-control-changed', onChanged );
			if ( bridge ) {
				bridge.disconnect();
				bridge = null;
			}
		},
	};
}

export { VirtualMidiBridge, startVirtualMidiBridge };
