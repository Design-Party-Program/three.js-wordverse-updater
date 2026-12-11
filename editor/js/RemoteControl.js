// Shared data layer for the editor's Remote Control authoring surface
// (RemoteControlWindow.js, Sidebar.Object.MidiLearn.js). Reads/writes the exact same
// ACF fields the PHP local field group `remote_control` defines on vr-scenes posts
// (WordVerse includes/class-word-verse.php, field keys field_wvrc_*) through the
// standard authenticated WP REST route the rest of the editor already uses for saves
// (see Menubar.Save.js / rete-standalone.html): POST /wp-json/wp/v2/vr-scenes/<id>
// with an `acf` body and the X-WP-Nonce from parent.POST_SUBMITTER.
//
// Config model: admin/REMOTE-CONTROL-SPEC.md sections 1.2 (tri-state overrides) and
// 2 (signals registry).

// Must match Word_Verse::remote_control_feature_flags() (spec 1.3).
const FEATURE_FLAGS = [
	'legacyModelLanes',
	'camera',
	'audience',
	'presence',
	'preview',
	'hud',
	'jam',
	'tilt',
	'presets',
	'collab',
	'focusFollow',
];

const TRI_STATE_VALUES = [ 'inherit', 'on', 'off' ];
const COLLAB_APPLY_VALUES = [ 'inherit', 'conductor', 'editor', 'anyone' ];
const SIGNAL_TYPES = [ 'fader', 'toggle', 'xy', 'tilt', 'hsv', 'choice' ];

const SIGNAL_KEY_PATTERN = /^[a-z0-9]([a-z0-9_-]*[a-z0-9])?$/;

function getRestNonce() {
	const submitter = ( typeof parent !== 'undefined' && parent.POST_SUBMITTER ) ||
		( typeof window !== 'undefined' && window.POST_SUBMITTER );
	return ( submitter && submitter.nonce ) || '';
}

function normalizeTriState( value ) {
	return TRI_STATE_VALUES.includes( value ) ? value : 'inherit';
}

function slugifySignalKey( raw ) {
	return String( raw || '' )
		.toLowerCase()
		.replace( /[^a-z0-9_-]+/g, '-' )
		.replace( /^[-_]+|[-_]+$/g, '' )
		.slice( 0, 64 );
}

// Normalizes one signals-registry row to the ACF sub-field shape (names match the
// repeater sub-fields: key/label/type/min/max/default/color/cc/note/group).
function normalizeSignalRow( row ) {
	row = row || {};
	const num = ( v, fallback ) => {
		if ( v === '' || v === null || v === undefined ) return fallback;
		const n = Number( v );
		return Number.isFinite( n ) ? n : fallback;
	};
	const intOrNull = ( v ) => {
		if ( v === '' || v === null || v === undefined ) return null;
		const n = Number( v );
		return Number.isFinite( n ) ? Math.round( n ) : null;
	};
	return {
		key: slugifySignalKey( row.key ),
		label: String( row.label || '' ),
		// Round-trip whatever type string is already there, even one this particular
		// client doesn't recognize (e.g. a type added after this page was loaded) -
		// coercing an unknown value down to 'fader' silently destroyed data the first
		// time a stale/pre-deploy client saved an 'hsv' row. Only an actually-empty
		// type (a brand new row, or the dropdown explicitly set to a known value)
		// falls back to 'fader'.
		type: String( row.type || '' ) || 'fader',
		min: num( row.min, 0 ),
		max: num( row.max, 1 ),
		default: num( row.default, 0 ),
		color: String( row.color || '' ),
		cc: intOrNull( row.cc ),
		note: intOrNull( row.note ),
		group: String( row.group || '' ),
		// `choice` (pick-from-list) rows keep their list settings: the repeater is rewritten on
		// every save, so dropping these here would silently empty a choice signal's list.
		// Edited in the WP signals registry / the dockview editor, only round-tripped here.
		choice_source: String( row.choice_source || 'manual' ),
		choice_values: String( row.choice_values || '' ),
		choice_widget: String( row.choice_widget || 'dropdown' ),
	};
}

// Basic validation per spec section 2: unique slug keys and sane numeric ranges.
// Returns an array of human-readable error strings (empty = valid).
function validateSignals( rows ) {
	const errors = [];
	const seen = new Set();
	( rows || [] ).forEach( ( row, index ) => {
		const label = `Signal ${ index + 1 }${ row.key ? ` (${ row.key })` : '' }`;
		if ( ! row.key || ! SIGNAL_KEY_PATTERN.test( row.key ) ) {
			errors.push( `${ label }: key must be a slug (a-z, 0-9, - or _), e.g. hero-brightness.` );
		} else if ( seen.has( row.key ) ) {
			errors.push( `${ label }: duplicate key - keys must be unique per scene.` );
		} else {
			seen.add( row.key );
		}
		if ( ! Number.isFinite( row.min ) || ! Number.isFinite( row.max ) ) {
			errors.push( `${ label }: min/max must be numbers.` );
		} else if ( row.max <= row.min ) {
			errors.push( `${ label }: max must be greater than min.` );
		} else if ( Number.isFinite( row.default ) && ( row.default < row.min || row.default > row.max ) ) {
			errors.push( `${ label }: default must lie within [min, max].` );
		}
		if ( row.cc !== null && ( row.cc < 0 || row.cc > 127 ) ) {
			errors.push( `${ label }: cc must be 0-127 (or empty).` );
		}
		if ( row.cc !== null && row.type === 'xy' && row.cc > 126 ) {
			errors.push( `${ label }: xy signals use cc and cc+1, so cc must be 0-126.` );
		}
		if ( row.cc !== null && row.type === 'hsv' && row.cc > 125 ) {
			errors.push( `${ label }: hsv signals use cc, cc+1 and cc+2 (R/G/B), so cc must be 0-125.` );
		}
		if ( row.note !== null && ( row.note < 0 || row.note > 127 ) ) {
			errors.push( `${ label }: note must be 0-127 (or empty).` );
		}
		if ( row.color && ! /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test( row.color ) ) {
			errors.push( `${ label }: color must be a hex string like #7df or empty.` );
		}
	} );
	return errors;
}

// Fresh scene snapshot: the raw ACF rc_* values the panel edits plus the merged
// REST `control` block (joinCode, effective flags) - acf_format=standard so the
// repeater comes back as an array of row objects.
async function fetchSceneRemoteControl( sceneId ) {
	const response = await fetch( `/wp-json/wp/v2/vr-scenes/${ sceneId }?acf_format=standard`, {
		credentials: 'same-origin',
		headers: { 'X-WP-Nonce': getRestNonce() },
	} );
	if ( ! response.ok ) throw new Error( 'fetch vr-scenes HTTP ' + response.status );
	const scene = await response.json();
	const acf = scene.acf || {};
	const values = {
		rc_enabled: normalizeTriState( acf.rc_enabled ),
		rc_collab_apply: COLLAB_APPLY_VALUES.includes( acf.rc_collab_apply ) ? acf.rc_collab_apply : 'inherit',
		rc_signals: ( Array.isArray( acf.rc_signals ) ? acf.rc_signals : [] ).map( normalizeSignalRow ),
	};
	FEATURE_FLAGS.forEach( ( flag ) => {
		values[ 'rc_feature_' + flag ] = normalizeTriState( acf[ 'rc_feature_' + flag ] );
	} );
	return { values, control: scene.control || null };
}

// Persists the panel's values into the same ACF fields the PHP group defines. ACF
// stores false for an empty repeater, so an empty signals list round-trips fine.
async function saveRemoteControl( sceneId, values ) {
	const response = await fetch( `/wp-json/wp/v2/vr-scenes/${ sceneId }?acf_format=standard`, {
		method: 'POST',
		credentials: 'same-origin',
		headers: {
			'Content-Type': 'application/json;charset=UTF-8',
			'X-WP-Nonce': getRestNonce(),
		},
		body: JSON.stringify( { acf: values } ),
	} );
	if ( ! response.ok ) throw new Error( 'save vr-scenes HTTP ' + response.status );
	return response.json();
}

// Broadcast a freshly saved effective config so the running virtual MIDI bridge
// (collab/mqtt/VirtualMidiBridge.js) reconnects/disconnects without a page reload.
function announceRemoteControlChanged( control ) {
	window.dispatchEvent( new CustomEvent( 'wordverse-remote-control-changed', { detail: control || null } ) );
}

export {
	FEATURE_FLAGS,
	TRI_STATE_VALUES,
	COLLAB_APPLY_VALUES,
	SIGNAL_TYPES,
	SIGNAL_KEY_PATTERN,
	getRestNonce,
	slugifySignalKey,
	normalizeSignalRow,
	validateSignals,
	fetchSceneRemoteControl,
	saveRemoteControl,
	announceRemoteControlChanged,
};
