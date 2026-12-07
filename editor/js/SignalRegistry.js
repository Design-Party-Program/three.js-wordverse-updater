// Last-known value of every named phone signal (spec section 2 of
// WordVerse/admin/REMOTE-CONTROL-SPEC.md) published retained on the per-key
// subtopics wordverse-signal-<sceneId>/<key>, written by the virtual MIDI/signal
// bridge (collab/mqtt/VirtualMidiBridge.js) and
// read by the Rete 'phone-signal' node each preview tick - same "snapshot of a live
// external source" shape as MidiRegistry.js, no event handling inside the graph
// engine itself. Offline (bridge not connected / remote control disabled) every
// read returns zeros, matching the player engine's `signals` context contract.

const ACTIVE_WINDOW_MS = 2000; // 'active' output: 1 while any client published within the last 2s

const meta = new Map(); // key -> registry row { key, label, type, min, max, default, color, cc, note, group }
const values = new Map(); // key -> { value: number | {x,y}, ts: epoch ms }
const listeners = new Set(); // (key, value, ts) => void - used by the Signal Learn wizard

// Replaces the registry metadata snapshot (the scene's effective control.signals
// array). Stale live values for keys that no longer exist are dropped.
function setSignalRegistry( signals ) {
	meta.clear();
	( Array.isArray( signals ) ? signals : [] ).forEach( ( signal ) => {
		if ( signal && signal.key ) meta.set( String( signal.key ), signal );
	} );
	for ( const key of Array.from( values.keys() ) ) {
		if ( ! meta.has( key ) ) values.delete( key );
	}
}

function getSignalRegistry() {
	return Array.from( meta.values() );
}

function getSignalMeta( key ) {
	return meta.get( String( key ) ) || null;
}

function updateSignalValue( key, value, ts ) {
	key = String( key );
	const stamped = Number( ts ) || Date.now();
	values.set( key, { value, ts: stamped } );
	listeners.forEach( ( listener ) => {
		try {
			listener( key, value, stamped );
		} catch ( err ) {
			console.warn( 'SignalRegistry: listener threw', err );
		}
	} );
}

// xy signals carry {x,y} - the scalar reading is x (cc mirror lane), matching the
// "cc = x, cc + 1 = y" mirror convention from the spec.
function toScalar( value ) {
	if ( value && typeof value === 'object' ) return Number( value.x ) || 0;
	const n = Number( value );
	return Number.isFinite( n ) ? n : 0;
}

// Snapshot for the 'phone-signal' node: { value (normalized 0-1), scaled
// (denormalized via the registry row's min/max), active (1 while fresh) }.
function readSignal( key ) {
	const entry = values.get( String( key ) );
	const row = meta.get( String( key ) );
	const value = entry ? Math.min( 1, Math.max( 0, toScalar( entry.value ) ) ) : 0;
	const min = row && Number.isFinite( Number( row.min ) ) ? Number( row.min ) : 0;
	const max = row && Number.isFinite( Number( row.max ) ) ? Number( row.max ) : 1;
	return {
		value,
		scaled: min + value * ( max - min ),
		active: entry && ( Date.now() - entry.ts ) < ACTIVE_WINDOW_MS ? 1 : 0,
	};
}

function signalLastTs( key ) {
	const entry = values.get( String( key ) );
	return entry ? entry.ts : 0;
}

// Full wire shape (number | {x,y} | {r,g,b}), undefined if never published - backs the
// 'phone-signal' node's r/g/b/hex outputs for `hsv` signals (see ReteGraph.js).
function getRawSignalValue( key ) {
	const entry = values.get( String( key ) );
	return entry ? entry.value : undefined;
}

// Signal Learn support: notified on every incoming signal message so the wizard can
// show which named signal is currently being wiggled. Returns an unsubscribe fn.
function onSignalActivity( listener ) {
	listeners.add( listener );
	return () => listeners.delete( listener );
}

export {
	setSignalRegistry,
	getSignalRegistry,
	getSignalMeta,
	updateSignalValue,
	readSignal,
	signalLastTs,
	getRawSignalValue,
	onSignalActivity,
};
