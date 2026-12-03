// Collaborative Hydra draft editor for the object sidebar - ported from
// feature/virtual-midi-mqtt-bridge (commits d855fdb + e3ce6a3's duplicate-seed
// grace-period fix) with the REMOTE-CONTROL-SPEC.md hardening applied:
//
//   - Only active when the scene's effective control.features.collab is on
//     (and remote control itself is enabled with a broker URL); otherwise this
//     component IS the plain Hydra textarea the sidebar always had - zero CDN or
//     broker traffic in that mode.
//   - Connects through the same token-auth gated path as the virtual MIDI bridge
//     (collab/mqtt/mqttTokenClient.js) - no hardcoded broker or credentials.
//   - Joins the exact same Yjs session as the phones/player on
//     wordverse-hydra-doc-<sceneId>-<modelUuid> (dash-based, matches the broker ACL).
//
// Typing together only syncs the *shared draft* - it never changes any render by
// itself. Only the explicit "Apply Hydra" button does (Sidebar.Object.js), which now
// also publishes { modelUuid, code, clientId } to wordverse-hydra-apply-<sceneId> via
// publishApply() below; the player keeper enforces collabApply on that clientId.
//
// CodeMirror 6 + Yjs are loaded lazily from esm.sh the first time a collab session
// actually mounts, so the editor keeps working fully offline while the feature is off.
// `yjs` itself resolves through index.html's import map so this module, the provider
// and y-codemirror.next all share ONE Yjs instance (Yjs relies on instanceof checks).

import { UITextArea } from './libs/ui.js';
import { connectTokenMqttClient, getEditorClientId } from './collab/mqtt/mqttTokenClient.js';
import { hydraDocTopicForModel } from './collab/hydraCollabProtocol.js';

const YTEXT_NAME = 'hydra-code'; // shared type name - must match every peer

function SidebarObjectHydraCollab( editor ) {

	const dom = document.createElement( 'div' );
	dom.style.cssText = 'display:inline-block;vertical-align:middle;';

	// Plain-mode editor (and collab-mode fallback while connecting / on failure) -
	// identical to the UITextArea this component replaced in Sidebar.Object.js.
	const textarea = new UITextArea().setWidth( '150px' ).setHeight( '72px' ).setFontSize( '11px' );
	textarea.dom.style.fontFamily = 'monospace';
	textarea.dom.placeholder = 'Hydra JS \u2014 e.g.\nosc(4,0.1,0).out(o0)';
	dom.appendChild( textarea.dom );

	const cmHolder = document.createElement( 'div' );
	cmHolder.style.cssText = 'width:150px;height:120px;border:1px solid #555;border-radius:2px;overflow:hidden;display:none;background:#1e1e1e;';
	dom.appendChild( cmHolder );

	let modules = null; // lazily loaded CodeMirror/Yjs modules
	let mqttClient = null;
	let provider = null;
	let doc = null;
	let view = null;
	let currentUuid = null;
	let mountSeq = 0; // invalidates in-flight async mounts when selection changes again

	function control() {
		const wpData = editor.scene.userData.wpData;
		return ( wpData && wpData.control ) || null;
	}

	function sceneId() {
		const wpData = editor.scene.userData.wpData;
		return wpData && wpData.id;
	}

	function collabEnabled() {
		const cfg = control();
		return !! ( cfg && cfg.enabled && cfg.broker && cfg.broker.url && cfg.features && cfg.features.collab );
	}

	async function loadModules() {
		if ( modules ) return modules;
		const [ Y, awarenessProtocol, codemirror, state, langJs, yCm, providerModule ] = await Promise.all( [
			import( 'yjs' ),
			import( 'https://esm.sh/y-protocols@1.0.7/awareness?external=yjs' ),
			import( 'https://esm.sh/codemirror@6.0.2' ),
			import( 'https://esm.sh/@codemirror/state@6.7.4' ),
			import( 'https://esm.sh/@codemirror/lang-javascript@6.2.5' ),
			import( 'https://esm.sh/y-codemirror.next@0.3.6?external=yjs' ),
			import( './collab/mqtt/PahoYjsProvider.js' ),
		] );
		modules = {
			Y,
			Awareness: awarenessProtocol.Awareness,
			EditorView: codemirror.EditorView,
			basicSetup: codemirror.basicSetup,
			EditorState: state.EditorState,
			javascript: langJs.javascript,
			yCollab: yCm.yCollab,
			connectPahoYjsProvider: providerModule.connectPahoYjsProvider,
		};
		return modules;
	}

	function teardownCollab() {
		if ( provider ) provider.destroy();
		if ( mqttClient ) { try { mqttClient.disconnect(); } catch ( e ) {} }
		if ( view ) view.destroy();
		if ( doc ) doc.destroy();
		provider = null;
		mqttClient = null;
		view = null;
		doc = null;
		cmHolder.style.display = 'none';
		textarea.dom.style.display = '';
	}

	// Yjs docs start empty, and both this editor and the player's keeper are able to
	// seed one from the saved WP script. If both seeded unconditionally, two independent
	// inserts of the same text would merge as a literal duplicate (Yjs has no way to know
	// they're "the same" content) - so only seed after a short wait confirms nobody else
	// (normally the always-open player) has already provided the real content.
	function seedIfStillEmpty( targetDoc, ytext, seedCode ) {
		if ( ! seedCode ) return;
		let receivedContent = false;
		const onEarlyUpdate = () => { receivedContent = true; };
		targetDoc.on( 'update', onEarlyUpdate );
		setTimeout( () => {
			targetDoc.off( 'update', onEarlyUpdate );
			// Selection may have moved on (doc torn down/replaced) during the grace period.
			if ( targetDoc !== doc ) return;
			if ( ! receivedContent && ytext.length === 0 ) {
				ytext.insert( 0, seedCode );
			}
		}, 500 );
	}

	// Joins the collaborative session for one model's Hydra script. Any await below is
	// raced against newer mount()/teardown() calls via `seq`.
	async function mountCollab( modelUuid, seedCode, seq ) {
		let m;
		try {
			m = await loadModules();
		} catch ( err ) {
			console.warn( 'HydraCollab: failed to load CodeMirror/Yjs modules, falling back to plain textarea', err );
			return;
		}
		if ( seq !== mountSeq ) return;

		doc = new m.Y.Doc();
		const awareness = new m.Awareness( doc );
		awareness.setLocalStateField( 'user', {
			name: 'Editor-' + getEditorClientId().slice( - 4 ),
			color: '#ffbc42',
			colorLight: '#ffbc4233',
		} );

		const ytext = doc.getText( YTEXT_NAME );
		seedIfStillEmpty( doc, ytext, seedCode );
		const undoManager = new m.Y.UndoManager( ytext );

		const state = m.EditorState.create( {
			doc: ytext.toString(),
			extensions: [
				m.basicSetup,
				m.javascript(),
				m.yCollab( ytext, awareness, { undoManager } ),
				m.EditorView.theme( {
					'&': { fontSize: '11px', height: '120px', backgroundColor: '#1e1e1e', color: '#ddd' },
					'.cm-scroller': { overflow: 'auto' },
				}, { dark: true } ),
			],
		} );
		view = new m.EditorView( { state, parent: cmHolder } );
		textarea.dom.style.display = 'none';
		cmHolder.style.display = '';

		try {
			// Same token-auth gated path as the virtual MIDI bridge - one fresh client
			// per collab session (sequence number keeps concurrent MQTT client IDs unique).
			const client = await connectTokenMqttClient( control(), sceneId(), 'hydra-' + seq );
			if ( seq !== mountSeq ) {
				try { client.disconnect(); } catch ( e ) {}
				return;
			}
			mqttClient = client;
			provider = m.connectPahoYjsProvider(
				mqttClient,
				hydraDocTopicForModel( sceneId(), modelUuid ),
				doc,
				awareness,
				{ isKeeper: false }
			);
		} catch ( err ) {
			console.warn( 'HydraCollab: MQTT connect failed, editing locally only -', err.message );
		}
	}

	// (Re)binds the editor to the selected object's Hydra script. In collab mode this
	// joins/rejoins the shared session; in plain mode it just fills the textarea -
	// exactly what the old `objectHydraScript.setValue(...)` selection-refresh did.
	function mount( modelUuid, seedCode ) {
		if ( ! collabEnabled() ) {
			mountSeq ++;
			teardownCollab();
			currentUuid = modelUuid || null;
			textarea.setValue( seedCode || '' );
			return;
		}
		if ( modelUuid === currentUuid && ( view || ! modelUuid ) ) return;
		const seq = ++ mountSeq;
		teardownCollab();
		currentUuid = modelUuid || null;
		textarea.setValue( seedCode || '' ); // visible fallback until the session mounts
		if ( ! modelUuid ) return;
		mountCollab( modelUuid, seedCode, seq );
	}

	function getValue() {
		if ( doc ) return doc.getText( YTEXT_NAME ).toString();
		return textarea.getValue();
	}

	// Replaces the text of whichever editor is currently active - used by the image/
	// video texture pickers, which set the Hydra code programmatically for the object
	// that's already selected (and therefore already mounted via the selection-refresh
	// call to mount()).
	function setValue( code ) {
		if ( doc ) {
			const ytext = doc.getText( YTEXT_NAME );
			doc.transact( () => {
				ytext.delete( 0, ytext.length );
				if ( code ) ytext.insert( 0, code );
			} );
			return;
		}
		textarea.setValue( code || '' );
	}

	// One-shot publish of the current code as the live, in-effect script for this
	// model - separate from the Yjs doc sync, since "keep typing together" and "this
	// is now live" are different actions. Includes this editor session's clientId so
	// the player keeper can enforce collabApply. Silently a no-op when the collab
	// session isn't connected (feature off / offline), preserving the gating.
	function publishApply( applyTopic, modelUuid, code ) {
		if ( ! mqttClient || ! mqttClient.isConnected() ) return;
		const message = new Paho.MQTT.Message( JSON.stringify( {
			modelUuid,
			code,
			clientId: getEditorClientId(),
		} ) );
		message.destinationName = applyTopic;
		mqttClient.send( message );
	}

	// React to Remote Control panel saves without a reload: remount the current
	// model under the new effective config (collab toggled on -> join the session;
	// toggled off -> back to the plain textarea, keeping the current draft text).
	window.addEventListener( 'wordverse-remote-control-changed', () => {
		const uuid = currentUuid;
		const draft = getValue();
		mountSeq ++;
		teardownCollab();
		currentUuid = null;
		if ( uuid ) mount( uuid, draft );
	} );

	return { dom, mount, getValue, setValue, publishApply, teardown: teardownCollab };

}

export { SidebarObjectHydraCollab };
