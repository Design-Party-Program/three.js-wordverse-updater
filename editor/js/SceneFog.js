import * as THREE from 'three';

// Scene fog <-> the scene's `fog` ACF field (a JSON string, like `timeline`/`rete_graph`):
//   { type: 'Fog', color: '#aaaaaa', near: 0.1, far: 50 }
//   { type: 'FogExp2', color: '#aaaaaa', density: 0.05 }
// An empty value means no fog. Mirrored by wordverse-r3f-player's lib/sceneFog.ts.

function serializeFog( fog ) {

	if ( fog && fog.isFogExp2 ) {

		return JSON.stringify( { type: 'FogExp2', color: '#' + fog.color.getHexString(), density: fog.density } );

	}

	if ( fog && fog.isFog ) {

		return JSON.stringify( { type: 'Fog', color: '#' + fog.color.getHexString(), near: fog.near, far: fog.far } );

	}

	return '';

}

// Accepts the ACF string or an already-parsed object (MQTT live updates); returns null
// for "no fog" or anything unusable.
function parseFog( raw ) {

	let parsed = raw;

	if ( typeof raw === 'string' ) {

		if ( raw.trim().charAt( 0 ) !== '{' ) return null;

		try {

			parsed = JSON.parse( raw );

		} catch ( err ) {

			console.error( 'Failed to parse fog JSON:', err );
			return null;

		}

	}

	if ( ! parsed || ( parsed.type !== 'Fog' && parsed.type !== 'FogExp2' ) ) return null;

	return {
		type: parsed.type,
		color: typeof parsed.color === 'string' ? parsed.color : '#aaaaaa',
		near: Number( parsed.near ) || 0.1,
		far: Number( parsed.far ) || 50,
		density: Number( parsed.density ) || 0.05,
	};

}

// Goes through the same signals the sidebar's fog controls use, so the viewport renders
// it; sceneGraphChanged then refreshes the sidebar controls from scene.fog.
function applyFogToEditor( editor, raw ) {

	const fog = parseFog( raw );

	if ( fog ) {

		editor.signals.sceneFogChanged.dispatch( fog.type, new THREE.Color( fog.color ).getHex(), fog.near, fog.far, fog.density );

	} else {

		editor.signals.sceneFogChanged.dispatch( 'None' );

	}

	editor.signals.sceneGraphChanged.dispatch();

}

export { serializeFog, parseFog, applyFogToEditor };
