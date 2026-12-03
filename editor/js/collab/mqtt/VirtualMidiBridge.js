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

function pluginSlug() {
	return ( typeof window !== 'undefined' && window.WORDVERSE_PLUGIN_SLUG ) || 'word-verse';
}

async function fetchMqttToken( sceneId ) {
	const response = await fetch( `/wp-json/${ pluginSlug() }/v1/mqtt-token?scene_id=${ encodeURIComponent( sceneId ) }` );
	if ( ! response.ok ) throw new Error( 'mqtt-token HTTP ' + response.status );
	const data = await response.json();
	if ( ! data || ! data.token ) throw new Error( 'mqtt-token: no token in response' );
	return data.token;
}

// Paho's 2-arg Client(uri, clientId) form requires an explicit path on the URI -
// normalize a configured broker URL like wss://host:8884 to wss://host:8884/mqtt
// (Paho's own default path when built from host/port parts).
function normalizeBrokerUri( brokerUrl ) {
	const url = new URL( brokerUrl );
	if ( url.protocol !== 'wss:' && url.protocol !== 'ws:' ) {
		throw new Error( 'broker URL must be ws:// or wss://, got ' + url.protocol );
	}
	const port = url.port || ( url.protocol === 'wss:' ? '443' : '80' );
	const path = ( url.pathname && url.pathname !== '/' ) ? url.pathname : '/mqtt';
	return `${ url.protocol }//${ url.hostname }:${ port }${ path }`;
}

class VirtualMidiBridge {
	#mqtt = null;
	#vrPostId;
	#control;
	#midiTopic;
	#signalTopicPrefix;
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
		if ( typeof Paho === 'undefined' || ! Paho.MQTT ) {
			console.warn( 'VirtualMidiBridge: Paho MQTT library not loaded, staying offline' );
			return;
		}

		installVirtualMidiAccessPolyfill();
		setSignalRegistry( control.signals || [] );

		let uri;
		try {
			uri = normalizeBrokerUri( control.broker.url );
		} catch ( err ) {
			console.warn( 'VirtualMidiBridge: invalid broker URL in remote-control config', err );
			return;
		}

		const options = {
			timeout: 10,
			onSuccess: () => {
				this.#retryDelayMs = 5000;
				this.#mqtt.subscribe( this.#midiTopic );
				this.#mqtt.subscribe( this.#signalTopicPrefix + '+' );
				console.log( `VirtualMidiBridge: connected, listening on ${ this.#midiTopic } + ${ this.#signalTopicPrefix }+` );
			},
			onFailure: ( err ) => {
				console.warn( 'VirtualMidiBridge: MQTT connect failed', err && err.errorMessage );
				this.#scheduleReconnect();
			},
		};

		// Tokens are short-lived (1h) - fetched fresh on every (re)connect attempt, so
		// an expiry-triggered disconnect heals itself on the next reconnect.
		if ( control.broker.auth === 'token' ) {
			try {
				options.userName = 'token';
				options.password = await fetchMqttToken( this.#vrPostId );
			} catch ( err ) {
				console.warn( 'VirtualMidiBridge: could not fetch MQTT token, staying offline', err );
				this.#scheduleReconnect();
				return;
			}
		}
		if ( this.#stopped ) return;

		const clientId = 'wordverse-editor-midi-' + Math.floor( Math.random() * 100000 );
		this.#mqtt = new Paho.MQTT.Client( uri, clientId );
		this.#mqtt.onMessageArrived = ( msg ) => this.#onMessage( msg );
		this.#mqtt.onConnectionLost = ( responseObject ) => {
			if ( responseObject && responseObject.errorCode !== 0 ) {
				console.warn( 'VirtualMidiBridge: connection lost -', responseObject.errorMessage );
			}
			this.#scheduleReconnect();
		};
		this.#mqtt.connect( options );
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
			this.#mirrorSignalToMidi( key, parsed.value );
		}
	}

	// Re-emit a registry signal as MIDI per its row's cc/note mirror config so Hydra
	// scripts (hydraInstance.ccN) and Rete 'midi-input' nodes see phone signals too.
	#mirrorSignalToMidi( key, value ) {
		const row = getSignalMeta( key );
		if ( ! row ) return;

		const clamp01 = ( v ) => Math.min( 1, Math.max( 0, Number( v ) || 0 ) );
		const cc = ( row.cc === 0 || row.cc ) && row.cc !== '' ? Number( row.cc ) : null;
		const note = ( row.note === 0 || row.note ) && row.note !== '' ? Number( row.note ) : null;

		if ( cc !== null && Number.isFinite( cc ) ) {
			if ( value && typeof value === 'object' ) {
				// xy: cc carries x, cc + 1 carries y (spec section 2).
				dispatchVirtualMidi( 0xb0, cc, Math.round( clamp01( value.x ) * 127 ) );
				if ( cc + 1 <= 127 ) dispatchVirtualMidi( 0xb0, cc + 1, Math.round( clamp01( value.y ) * 127 ) );
			} else {
				dispatchVirtualMidi( 0xb0, cc, Math.round( clamp01( value ) * 127 ) );
			}
		}

		if ( note !== null && Number.isFinite( note ) && row.type === 'toggle' && ! ( value && typeof value === 'object' ) ) {
			const on = clamp01( value ) >= 0.5;
			dispatchVirtualMidi( on ? 0x90 : 0x80, note, on ? 127 : 0 );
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
