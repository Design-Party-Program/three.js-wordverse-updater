// Shared token-auth MQTT connection path for every remote-control feature in this
// editor (the virtual MIDI/signal bridge and the collaborative Hydra sessions) -
// REMOTE-CONTROL-SPEC.md sections 4.2 / 7. Broker URL and auth mode come exclusively
// from the scene's effective `control` block (never hardcoded); when
// control.broker.auth === 'token' a short-lived HMAC token is fetched from
// GET /wp-json/<slug>/v1/mqtt-token?scene_id=<id> and used as the MQTT password with
// username 'token' - fetched fresh on every (re)connect so token expiry heals itself.

function pluginSlug() {
	return ( typeof window !== 'undefined' && window.WORDVERSE_PLUGIN_SLUG ) || 'word-verse';
}

async function fetchMqttToken( sceneId ) {
	const response = await fetch( `/wp-json/${ pluginSlug() }/v1/mqtt-token?scene_id=${ encodeURIComponent( sceneId ) }` );
	if ( ! response.ok ) throw new Error( 'mqtt-token HTTP ' + response.status );
	const data = await response.json();
	// 'static' broker-auth mode (spec 4.2 fallback): the endpoint hands out a shared
	// username/password pair held server-side instead of a signed scene token.
	if ( data && data.authMode === 'static' ) {
		return { userName: String( data.username || '' ), password: String( data.password || '' ) };
	}
	if ( ! data || ! data.token ) throw new Error( 'mqtt-token: no token in response' );
	return { userName: 'token', password: data.token };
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

// One stable identity per editor page load. Individual MQTT connections derive their
// (necessarily unique) client IDs from it via suffixes, while application payloads
// that carry a `clientId` (e.g. wordverse-hydra-apply, whose receiver enforces
// collabApply) always send this base identity so the whole editor session is
// attributable as a single client.
let editorClientId = null;
function getEditorClientId() {
	if ( ! editorClientId ) {
		editorClientId = 'wordverse-editor-' + Math.random().toString( 36 ).slice( 2, 10 );
	}
	return editorClientId;
}

// Creates and connects a fresh Paho client for the given scene per its effective
// control block. Resolves with the connected client (caller sets handlers and
// subscribes); throws when remote control is effectively disabled, the broker URL is
// missing/invalid, the token fetch fails, or the connect itself fails.
async function connectTokenMqttClient( control, sceneId, clientIdSuffix ) {
	if ( ! control || ! control.enabled || ! control.broker || ! control.broker.url ) {
		throw new Error( 'remote control disabled or no broker configured' );
	}
	if ( typeof Paho === 'undefined' || ! Paho.MQTT ) {
		throw new Error( 'Paho MQTT library not loaded' );
	}

	const uri = normalizeBrokerUri( control.broker.url );
	const options = { timeout: 10 };
	if ( control.broker.auth === 'token' || control.broker.auth === 'static' ) {
		const credentials = await fetchMqttToken( sceneId );
		options.userName = credentials.userName;
		options.password = credentials.password;
	}

	const clientId = getEditorClientId() + '-' + ( clientIdSuffix || 'client' );
	const client = new Paho.MQTT.Client( uri, clientId );

	await new Promise( ( resolve, reject ) => {
		options.onSuccess = resolve;
		options.onFailure = ( err ) => reject( new Error( ( err && err.errorMessage ) || 'MQTT connect failed' ) );
		client.connect( options );
	} );

	return client;
}

export { fetchMqttToken, normalizeBrokerUri, getEditorClientId, connectTokenMqttClient };
