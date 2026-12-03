// Paho-MQTT transport binding for a Yjs doc + awareness - mirror of the player
// repo's mqttYjsProvider (wordverse-r3f-player, src/lib/control/; see
// WordVerse/admin/REMOTE-CONTROL-SPEC.md section 3 - this copy must stay
// byte-compatible on the wire). This editor's own collab system (MqttConnector.js)
// uses the Paho MQTT client (mqttws31.js, a global), not the `mqtt` npm package the
// player uses, so the transport code can't be shared verbatim - but the WIRE FORMAT
// (JSON envelope { t, d } with a base64-encoded Yjs/awareness update) is identical,
// which is what actually matters: every app joins the exact same collaborative
// session regardless of which MQTT client library it happens to use.
//
// `yjs` resolves through index.html's import map (one shared instance is essential -
// Yjs relies on instanceof checks across modules).
import * as Y from 'yjs';
import { encodeAwarenessUpdate, applyAwarenessUpdate, removeAwarenessStates } from 'https://esm.sh/y-protocols@1.0.7/awareness?external=yjs';

const REMOTE_ORIGIN = 'mqtt-remote';

function uint8ToBase64( bytes ) {
	let binary = '';
	for ( let i = 0; i < bytes.length; i ++ ) binary += String.fromCharCode( bytes[ i ] );
	return btoa( binary );
}

function base64ToUint8( base64 ) {
	const binary = atob( base64 );
	const bytes = new Uint8Array( binary.length );
	for ( let i = 0; i < binary.length; i ++ ) bytes[ i ] = binary.charCodeAt( i );
	return bytes;
}

// This editor owns `mqttClient` exclusively (a fresh Paho client created just for one
// Hydra-collab session via mqttTokenClient.js, not the shared scene-graph collab
// connection), so it's safe to set `onMessageArrived` directly rather than chaining
// onto an existing handler.
export function connectPahoYjsProvider( mqttClient, topic, doc, awareness, options = {} ) {

	const send = ( t, payload ) => {
		if ( ! mqttClient.isConnected() ) return;
		const envelope = { t, d: uint8ToBase64( payload ) };
		const message = new Paho.MQTT.Message( JSON.stringify( envelope ) );
		message.destinationName = topic;
		mqttClient.send( message );
	};

	const onDocUpdate = ( update, origin ) => {
		if ( origin === REMOTE_ORIGIN ) return; // don't re-broadcast what we just received
		send( 'update', update );
	};
	doc.on( 'update', onDocUpdate );

	const onAwarenessUpdate = ( { added, updated, removed }, origin ) => {
		if ( origin === REMOTE_ORIGIN ) return;
		const changed = added.concat( updated, removed );
		if ( changed.length === 0 ) return;
		send( 'awareness', encodeAwarenessUpdate( awareness, changed ) );
	};
	awareness.on( 'update', onAwarenessUpdate );

	mqttClient.onMessageArrived = ( msg ) => {
		if ( msg.destinationName !== topic ) return;
		let envelope;
		try {
			envelope = JSON.parse( msg.payloadString );
		} catch ( e ) {
			return;
		}
		const body = base64ToUint8( envelope.d );
		if ( envelope.t === 'update' ) {
			Y.applyUpdate( doc, body, REMOTE_ORIGIN );
		} else if ( envelope.t === 'awareness' ) {
			applyAwarenessUpdate( awareness, body, REMOTE_ORIGIN );
		} else if ( envelope.t === 'sync-request' ) {
			if ( options.isKeeper ) send( 'sync-response', Y.encodeStateAsUpdate( doc ) );
		} else if ( envelope.t === 'sync-response' ) {
			Y.applyUpdate( doc, body, REMOTE_ORIGIN );
		}
	};
	mqttClient.subscribe( topic );

	// Ask whoever's holding state (the player) for a sync as soon as we join.
	if ( ! options.isKeeper ) send( 'sync-request', new Uint8Array( 0 ) );

	return {
		destroy: () => {
			doc.off( 'update', onDocUpdate );
			awareness.off( 'update', onAwarenessUpdate );
			try { mqttClient.unsubscribe( topic ); } catch ( e ) {}
			removeAwarenessStates( awareness, [ doc.clientID ], 'local-destroy' );
		},
	};

}
