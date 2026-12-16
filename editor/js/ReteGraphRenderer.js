// Hand-written vanilla-DOM "render plugin" for rete.js v2's AreaPlugin/ConnectionPlugin.
//
// rete.js v2 only ships official render adapters for React/Vue/Angular/Svelte/Lit - none
// for plain DOM (confirmed against the retejs.org docs + the area-plugin/connection-plugin
// source). This editor has no build step and uses no UI framework (see Animation.js's
// hand-rolled Scene Timeline for the existing precedent of custom DOM-only authoring UI
// in this codebase), so rather than pull in a framework for one modal, this file
// replicates the ~150-line contract every official render plugin fulfills:
//
//   area.addPipe(context => {
//     if (context.type === 'render') {
//       // context.data.type is 'node' | 'connection' | 'socket'
//       // context.data.element is an empty container AreaPlugin/ConnectionPlugin
//       // already created and positioned/wired for drag+zoom+pick - we just need to
//       // fill it with content and (for sockets) tell ConnectionPlugin about it.
//     }
//   })
//
// See https://github.com/retejs/area-plugin (src/index.ts addNodeView/addConnectionView)
// and https://github.com/retejs/connection-plugin (src/index.ts render/socket handling).

import { NODE_TYPES, MATH_OPS, GROUP_SET_ALL_TARGETS } from './ReteGraph.js';

function el( tag, className, text ) {
	const node = document.createElement( tag );
	if ( className ) node.className = className;
	if ( text !== undefined ) node.textContent = text;
	return node;
}

// Below this zoom factor, nodes are too small on screen for their controls to be usable -
// skip building them (dropdowns/inputs, each potentially walking the whole scene for its
// options) entirely rather than pay the DOM cost for hundreds of invisible-detail nodes.
const LOD_ZOOM_THRESHOLD = 0.35;

// Keeps the 'watch' node's live readout compact regardless of the piped-in value's type.
function formatWatchValue( value ) {
	if ( value === undefined ) return '-';
	if ( typeof value === 'number' ) return value.toFixed( 3 );
	if ( typeof value === 'object' && value !== null ) {
		return Object.keys( value ).map( ( k ) => `${ k }:${ Number( value[ k ] ).toFixed( 2 ) }` ).join( ' ' );
	}
	return String( value );
}

// Renders one node's body into the (already-positioned) container AreaPlugin gives us.
// `reteNode` is rete's own lightweight bookkeeping object ({id,inputs,outputs,selected} -
// see toReteNode() in ReteGraphWindow.js) and carries NO type/data; the real graph node
// (type/data/position) is looked up via `hooks.getGraphNode(id)`.
// `hooks` lets the owning window (ReteGraphWindow.js) supply live scene data without this
// module needing to import Editor.js / three.js itself.
function renderNodeBody( container, reteNode, area, hooks ) {

	const id = reteNode.id;
	const node = hooks.getGraphNode( id );

	container.innerHTML = '';
	container.classList.add( 'rete-node' );
	container.classList.toggle( 'rete-node-selected', !! reteNode.selected );
	container.classList.toggle( 'rete-node-highlighted', hooks.isHighlighted( reteNode ) );

	// A node that has ever been used as a scope (see ScopesPlugin/rete-scopes.js) carries
	// an explicit width/height - applied here as its real box size, with its own header/
	// controls rendered normally at the top and the rest left empty for its (separately
	// positioned, not DOM-nested) children to visually sit inside. Stays explicitly sized
	// even at 0 current children, matching the official scopes plugin's own behavior.
	const isScope = node && node.width !== undefined && node.height !== undefined;
	container.classList.toggle( 'rete-node-scope', !! isScope );
	container.style.width = isScope ? node.width + 'px' : '';
	container.style.height = isScope ? node.height + 'px' : '';

	const typeDef = node && NODE_TYPES[ node.type ];
	if ( ! typeDef ) {
		container.appendChild( el( 'div', 'rete-node-header', ( node ? node.type : id ) + ' (unknown)' ) );
		return;
	}

	const header = el( 'div', 'rete-node-header', typeDef.label );
	const removeBtn = el( 'span', 'rete-node-remove', '\u00d7' );
	removeBtn.title = 'Delete node';
	removeBtn.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
	removeBtn.addEventListener( 'click', () => hooks.onRemoveNode( id ) );
	header.appendChild( removeBtn );
	container.appendChild( header );

	const body = el( 'div', 'rete-node-body' );
	container.appendChild( body );

	const zoom = area.area.transform.k || 1;
	const lowDetail = zoom < LOD_ZOOM_THRESHOLD;

	const connectedInputs = new Set(
		hooks.getConnections().filter( ( c ) => c.target === id ).map( ( c ) => c.targetInput )
	);

	// Outputs first (top), inputs below - purely cosmetic ordering choice.
	typeDef.outputs.forEach( ( key ) => {
		const row = el( 'div', 'rete-socket-row rete-socket-row-output' );
		row.appendChild( el( 'span', 'rete-socket-label', key ) );
		const socket = el( 'div', 'rete-socket rete-socket-output' );
		row.appendChild( socket );
		body.appendChild( row );
		void area.emit( { type: 'render', data: { element: socket, type: 'socket', nodeId: id, side: 'output', key } } );
	} );

	typeDef.inputs.forEach( ( key ) => {

		// 'math' always declares all 3 sockets ('a'/'b'/'c') so a connection to any of them
		// survives switching ops, but only the ones the CURRENT op actually uses are shown -
		// e.g. 'floor' (arity 1) only shows 'a', 'lerp' (arity 3) shows all three.
		if ( node.type === 'math' ) {
			const arity = ( MATH_OPS[ node.data.op ] || MATH_OPS.add ).arity;
			if ( ( key === 'b' && arity < 2 ) || ( key === 'c' && arity < 3 ) ) return;
		}

		const row = el( 'div', 'rete-socket-row rete-socket-row-input' );
		const socket = el( 'div', 'rete-socket rete-socket-input' );
		row.appendChild( socket );
		row.appendChild( el( 'span', 'rete-socket-label', key ) );

		// target_uuid is a string (object uuid), not a number - renderInlineControl() only
		// supports numeric defaults, and target_uuid already has its own dropdown picker
		// below; still render its socket above so it can be wired from an Iterator Pair.
		// 'text' (text-set) is also a string, with its own text-input control below.
		if ( ! connectedInputs.has( key ) && ! lowDetail && key !== 'target_uuid' && key !== 'text' ) {
			row.appendChild( renderInlineControl( node, key, hooks ) );
		}

		body.appendChild( row );
		void area.emit( { type: 'render', data: { element: socket, type: 'socket', nodeId: id, side: 'input', key } } );
	} );

	// Node-specific config controls (not sockets) - e.g. oscillator waveform, math op,
	// and the property-get/set target+property pickers. Skipped when zoomed out (LOD):
	// these are the most expensive part per node (dropdowns, some backed by a full
	// scene walk) and illegible at that scale anyway.
	if ( ! lowDetail ) renderNodeControls( body, node, hooks, area );
}

function renderInlineControl( node, key, hooks ) {
	const value = node.data ? node.data[ key ] : undefined;
	const input = document.createElement( 'input' );
	input.className = 'rete-inline-control';
	input.type = 'number';
	input.step = 'any';
	input.value = typeof value === 'number' ? value : 0;
	input.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
	input.addEventListener( 'change', () => {
		node.data[ key ] = Number( input.value ) || 0;
		hooks.onNodeDataChanged( node );
	} );
	return input;
}

function select( options, value, onChange ) {
	const sel = document.createElement( 'select' );
	sel.className = 'rete-inline-select';
	options.forEach( ( opt ) => {
		const option = document.createElement( 'option' );
		option.value = opt;
		option.textContent = opt;
		if ( opt === value ) option.selected = true;
		sel.appendChild( option );
	} );
	sel.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
	sel.addEventListener( 'change', () => onChange( sel.value ) );
	return sel;
}

// Shows which scope (loop/group-set node) a 'property-set'/'play-sample'/'watch' node
// is currently nested inside (node.parent) - read-only, since assignment now happens by
// long-pressing the node and dropping it onto the target (see rete-scopes.js), not a
// dropdown. Shows nothing for a top-level (unparented) node.
function renderParentIndicator( body, node, hooks ) {
	if ( ! node.parent ) return;
	const parentNode = hooks.getAllNodes().find( ( n ) => n.id === node.parent );
	const parentTypeDef = parentNode && NODE_TYPES[ parentNode.type ];
	const label = parentTypeDef ? parentTypeDef.label : node.parent.slice( 0, 8 );
	const row = el( 'div', 'rete-node-controls' );
	row.appendChild( el( 'span', 'rete-node-description', `\u21b3 nested in: ${ label }` ) );
	body.appendChild( row );
}

function renderNodeControls( body, node, hooks, area ) {
	if ( node.type === 'audience-loop' ) {
		const row = el( 'div', 'rete-node-controls' );
		const label = el( 'label', '', 'Video tag: ' );
		const input = document.createElement( 'input' );
		input.type = 'text';
		input.value = node.data.videoTag || '';
		input.addEventListener( 'pointerdown', ( event ) => event.stopPropagation() );
		input.addEventListener( 'change', () => {
			node.data.videoTag = input.value.trim();
			hooks.onNodeDataChanged( node );
		} );
		label.appendChild( input );
		row.appendChild( label );
		body.appendChild( row );
	}
	if ( node.type === 'video-set' ) renderParentIndicator( body, node, hooks );
	if ( node.type === 'oscillator' ) {
		const row = el( 'div', 'rete-node-controls' );
		row.appendChild( select( [ 'sine', 'triangle', 'square', 'sawtooth' ], node.data.waveform, ( v ) => {
			node.data.waveform = v;
			hooks.onNodeDataChanged( node );
		} ) );
		body.appendChild( row );
	}

	if ( node.type === 'math' ) {
		const row = el( 'div', 'rete-node-controls' );
		row.appendChild( select( Object.keys( MATH_OPS ), node.data.op, ( v ) => {
			node.data.op = v;
			hooks.onNodeDataChanged( node );
			// Switching op can change its arity (which sockets/controls are shown) -
			// re-render this node's whole body to reflect that immediately.
			void area.update( 'node', node.id );
		} ) );
		body.appendChild( row );
	}

	if ( node.type === 'compare' ) {
		const row = el( 'div', 'rete-node-controls' );
		row.appendChild( select( [ 'gt', 'lt', 'gte', 'lte', 'eq', 'neq' ], node.data.op, ( v ) => {
			node.data.op = v;
			hooks.onNodeDataChanged( node );
		} ) );
		body.appendChild( row );
	}

	if ( node.type === 'logic' ) {
		const row = el( 'div', 'rete-node-controls' );
		row.appendChild( select( [ 'and', 'or', 'not', 'xor' ], node.data.op, ( v ) => {
			node.data.op = v;
			hooks.onNodeDataChanged( node );
		} ) );
		body.appendChild( row );
	}

	if ( node.type === 'random' ) {
		const row = el( 'div', 'rete-node-controls' );
		row.appendChild( select( [ 'continuous', 'trigger' ], node.data.mode, ( v ) => {
			node.data.mode = v;
			hooks.onNodeDataChanged( node );
		} ) );
		body.appendChild( row );
	}

	if ( node.type === 'watch' ) {
		const row = el( 'div', 'rete-node-controls' );
		const display = el( 'span', 'rete-watch-value', formatWatchValue( node.data._lastValue ) );
		row.appendChild( display );
		body.appendChild( row );
		hooks.registerWatchElement( node.id, display );
		renderParentIndicator( body, node, hooks );
	}

	if ( node.type === 'color' ) {
		const row = el( 'div', 'rete-node-controls' );
		const input = document.createElement( 'input' );
		input.type = 'color';
		input.value = node.data.hex || '#ffffff';
		input.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
		input.addEventListener( 'change', () => {
			node.data.hex = input.value;
			hooks.onNodeDataChanged( node );
		} );
		row.appendChild( input );
		body.appendChild( row );
	}

	if ( node.type === 'property-get' || node.type === 'property-set' ) {
		const row = el( 'div', 'rete-node-controls' );

		const targetSelect = document.createElement( 'select' );
		targetSelect.className = 'rete-inline-select';
		const blank = document.createElement( 'option' );
		blank.value = '';
		blank.textContent = node.parent ? '(current member)' : '(select object)';
		targetSelect.appendChild( blank );
		hooks.getSceneObjects().forEach( ( obj ) => {
			const option = document.createElement( 'option' );
			option.value = obj.uuid;
			option.textContent = obj.name || obj.type;
			if ( obj.uuid === node.data.target_uuid ) option.selected = true;
			targetSelect.appendChild( option );
		} );
		targetSelect.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
		targetSelect.addEventListener( 'change', () => {
			node.data.target_uuid = targetSelect.value;
			hooks.onNodeDataChanged( node );
			renderPropertySelect();
		} );
		row.appendChild( targetSelect );

		const propertyContainer = el( 'div' );
		row.appendChild( propertyContainer );
		body.appendChild( row );

		function renderPropertySelect() {
			propertyContainer.innerHTML = '';
			const target = hooks.getSceneObjects().find( ( o ) => o.uuid === node.data.target_uuid );
			// An unset-target Get/Set Property is only meaningful nested inside a Set Group
			// Property (it then targets the current member) - still needs a property picker.
			if ( ! target && ! node.parent ) return;
			const properties = hooks.getAnimatableProperties( target || {} );
			const propSelect = select( properties, node.data.property, ( v ) => {
				node.data.property = v;
				hooks.onNodeDataChanged( node );
			} );
			propertyContainer.appendChild( propSelect );
		}
		renderPropertySelect();

		renderParentIndicator( body, node, hooks );
	}

	if ( node.type === 'text-set' ) {
		const row = el( 'div', 'rete-node-controls' );

		const targetSelect = document.createElement( 'select' );
		targetSelect.className = 'rete-inline-select';
		const blank = document.createElement( 'option' );
		blank.value = '';
		blank.textContent = '(select text object)';
		targetSelect.appendChild( blank );
		hooks.getSceneObjects()
			.filter( ( obj ) => obj.userData && obj.userData.wpData && obj.userData.wpData.type === 'text-3d' )
			.forEach( ( obj ) => {
				const option = document.createElement( 'option' );
				option.value = obj.uuid;
				option.textContent = obj.name || obj.type;
				if ( obj.uuid === node.data.target_uuid ) option.selected = true;
				targetSelect.appendChild( option );
			} );
		targetSelect.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
		targetSelect.addEventListener( 'change', () => {
			node.data.target_uuid = targetSelect.value;
			hooks.onNodeDataChanged( node );
		} );
		row.appendChild( targetSelect );

		const textInput = document.createElement( 'input' );
		textInput.type = 'text';
		textInput.className = 'rete-inline-control';
		textInput.style.width = '100px';
		textInput.value = node.data.text || '';
		textInput.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
		textInput.addEventListener( 'change', () => {
			node.data.text = textInput.value;
			hooks.onNodeDataChanged( node );
		} );
		row.appendChild( textInput );

		body.appendChild( row );
	}

	if ( node.type === 'audio-analyser' ) {
		const row = el( 'div', 'rete-node-controls' );

		const targetSelect = document.createElement( 'select' );
		targetSelect.className = 'rete-inline-select';
		const blank = document.createElement( 'option' );
		blank.value = '';
		blank.textContent = '(select object)';
		targetSelect.appendChild( blank );
		hooks.getSceneObjects().forEach( ( obj ) => {
			const option = document.createElement( 'option' );
			option.value = obj.uuid;
			option.textContent = obj.name || obj.type;
			if ( obj.uuid === node.data.target_uuid ) option.selected = true;
			targetSelect.appendChild( option );
		} );
		targetSelect.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
		targetSelect.addEventListener( 'change', () => {
			node.data.target_uuid = targetSelect.value;
			hooks.onNodeDataChanged( node );
		} );
		row.appendChild( targetSelect );
		row.appendChild( el( 'span', 'rete-node-description', '(no sound in editor preview)' ) );
		body.appendChild( row );
	}

	if ( node.type === 'group-set' ) {
		const row = el( 'div', 'rete-node-controls' );

		const groupSelect = document.createElement( 'select' );
		groupSelect.className = 'rete-inline-select';
		const blank = document.createElement( 'option' );
		blank.value = '';
		blank.textContent = '(select group)';
		groupSelect.appendChild( blank );
		Object.keys( GROUP_SET_ALL_TARGETS ).forEach( ( key ) => {
			const option = document.createElement( 'option' );
			option.value = key;
			option.textContent = GROUP_SET_ALL_TARGETS[ key ];
			if ( key === node.data.group_uuid ) option.selected = true;
			groupSelect.appendChild( option );
		} );
		hooks.getSceneObjects().filter( ( obj ) => obj.userData && obj.userData.wvIsGroupContainer ).forEach( ( obj ) => {
			const option = document.createElement( 'option' );
			option.value = obj.uuid;
			option.textContent = obj.name || 'Group';
			if ( obj.uuid === node.data.group_uuid ) option.selected = true;
			groupSelect.appendChild( option );
		} );
		groupSelect.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
		groupSelect.addEventListener( 'change', () => {
			node.data.group_uuid = groupSelect.value;
			hooks.onNodeDataChanged( node );
			renderPropertySelect();
		} );
		row.appendChild( groupSelect );

		const propertyContainer = el( 'div' );
		row.appendChild( propertyContainer );
		body.appendChild( row );

		function renderPropertySelect() {
			propertyContainer.innerHTML = '';
			const target = hooks.getSceneObjects().find( ( o ) => o.uuid === node.data.group_uuid );
			const isAllTarget = !! GROUP_SET_ALL_TARGETS[ node.data.group_uuid ];
			if ( ! target && ! isAllTarget ) return;
			// An "all ..." target spans mixed object kinds - offer the properties every kind shares.
			const properties = hooks.getAnimatableProperties( target || {} );
			const propSelect = select( properties, node.data.property, ( v ) => {
				node.data.property = v;
				hooks.onNodeDataChanged( node );
			} );
			propertyContainer.appendChild( propSelect );
		}
		renderPropertySelect();

		const bodyCount = hooks.getAllNodes().filter( ( n ) => n.parent === node.id ).length;
		const modeRow = el( 'div', 'rete-node-controls' );
		modeRow.appendChild( el( 'span', 'rete-node-description', bodyCount
			? `${ bodyCount } nested node${ bodyCount === 1 ? '' : 's' } define the per-member body (its own "value"/"property" above are unused in this mode).`
			: 'No nested nodes - using the "value" input + "property" above for every member (long-press + drop a Set Property/Play Sample/Watch node onto this one to switch to per-member nesting instead).' ) );
		body.appendChild( modeRow );
	}

	if ( node.type === 'midi-input' ) {
		const row = el( 'div', 'rete-node-controls' );
		row.appendChild( select( [ 'device', 'sequence' ], node.data.source || 'device', ( v ) => {
			node.data.source = v;
			hooks.onNodeDataChanged( node );
		} ) );
		row.appendChild( select( [ 'note', 'cc' ], node.data.mode, ( v ) => {
			node.data.mode = v;
			hooks.onNodeDataChanged( node );
		} ) );

		const channelInput = document.createElement( 'input' );
		channelInput.className = 'rete-inline-control';
		channelInput.type = 'number';
		channelInput.title = 'MIDI channel (0 = any)';
		channelInput.min = '0';
		channelInput.max = '16';
		channelInput.value = node.data.channel || 0;
		channelInput.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
		channelInput.addEventListener( 'change', () => {
			node.data.channel = Number( channelInput.value ) || 0;
			hooks.onNodeDataChanged( node );
		} );
		row.appendChild( channelInput );
		// 'number' is a wireable socket now (see ReteGraph.js) - its own inline numeric
		// default is rendered generically by the socket-row loop above, no need to repeat it here.

		body.appendChild( row );
	}

	if ( node.type === 'phone-signal' ) {
		const row = el( 'div', 'rete-node-controls' );
		// Choice signals only: stand in for a phone by picking a list value locally (the
		// editor preview's own signal registry - nothing is published to the broker).
		const simulateContainer = el( 'div' );
		function renderSimulatePick() {
			simulateContainer.innerHTML = '';
			const meta = hooks.getSignalMeta && node.data.signalKey ? hooks.getSignalMeta( node.data.signalKey ) : null;
			if ( ! meta || meta.type !== 'choice' || ! Array.isArray( meta.values ) || ! meta.values.length || ! hooks.simulateSignal ) return;
			const labels = Array.isArray( meta.labels ) ? meta.labels : [];
			const picker = document.createElement( 'select' );
			picker.className = 'rete-inline-select';
			picker.title = 'Simulate a phone pick (editor preview only)';
			const prompt = document.createElement( 'option' );
			prompt.value = '';
			prompt.textContent = '(simulate pick)';
			picker.appendChild( prompt );
			meta.values.forEach( ( value, i ) => {
				const option = document.createElement( 'option' );
				option.value = String( i );
				option.textContent = labels[ i ] || value;
				picker.appendChild( option );
			} );
			picker.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
			picker.addEventListener( 'change', () => {
				if ( picker.value !== '' ) hooks.simulateSignal( node.data.signalKey, meta.values[ Number( picker.value ) ] );
			} );
			simulateContainer.appendChild( picker );
		}
		// Prefer a dropdown of the scene's registry keys when the host page can
		// provide them (ReteGraphWindow/rete-standalone); plain text input otherwise
		// so the signalKey is still editable before the registry is authored.
		const options = ( hooks.getSignalOptions ? hooks.getSignalOptions() : [] ) || [];
		if ( options.length ) {
			const keys = options.includes( node.data.signalKey ) || ! node.data.signalKey
				? options
				: [ node.data.signalKey ].concat( options );
			const signalSelect = select( [ '' ].concat( keys ), node.data.signalKey || '', ( v ) => {
				node.data.signalKey = v;
				hooks.onNodeDataChanged( node );
				renderSimulatePick();
			} );
			signalSelect.title = 'Signal key from this scene\'s remote-control signals registry';
			row.appendChild( signalSelect );
		} else {
			const keyInput = document.createElement( 'input' );
			keyInput.className = 'rete-inline-control';
			keyInput.type = 'text';
			keyInput.style.width = '110px';
			keyInput.placeholder = 'signal key';
			keyInput.title = 'Signal key from this scene\'s remote-control signals registry (no registry rows found yet)';
			keyInput.value = node.data.signalKey || '';
			keyInput.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
			keyInput.addEventListener( 'change', () => {
				node.data.signalKey = keyInput.value.trim();
				hooks.onNodeDataChanged( node );
				renderSimulatePick();
			} );
			row.appendChild( keyInput );
		}
		row.appendChild( simulateContainer );
		renderSimulatePick();
		body.appendChild( row );
	}

	if ( node.type === 'play-sample' ) {
		const row = el( 'div', 'rete-node-controls' );

		const targetSelect = document.createElement( 'select' );
		targetSelect.className = 'rete-inline-select';
		const blank = document.createElement( 'option' );
		blank.value = '';
		blank.textContent = '(select object)';
		targetSelect.appendChild( blank );
		hooks.getSceneObjects().forEach( ( obj ) => {
			const option = document.createElement( 'option' );
			option.value = obj.uuid;
			option.textContent = obj.name || obj.type;
			if ( obj.uuid === node.data.target_uuid ) option.selected = true;
			targetSelect.appendChild( option );
		} );
		targetSelect.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
		targetSelect.addEventListener( 'change', () => {
			node.data.target_uuid = targetSelect.value;
			hooks.onNodeDataChanged( node );
		} );
		row.appendChild( targetSelect );
		row.appendChild( el( 'span', 'rete-node-description', '(no sound in editor preview)' ) );
		body.appendChild( row );
		renderParentIndicator( body, node, hooks );
	}

	if ( node.type === 'timeline-track' ) {
		const row = el( 'div', 'rete-node-controls' );

		const targetSelect = document.createElement( 'select' );
		targetSelect.className = 'rete-inline-select';
		const blank = document.createElement( 'option' );
		blank.value = '';
		blank.textContent = '(select object)';
		targetSelect.appendChild( blank );
		hooks.getSceneObjects().forEach( ( obj ) => {
			const option = document.createElement( 'option' );
			option.value = obj.uuid;
			option.textContent = obj.name || obj.type;
			if ( obj.uuid === node.data.target_uuid ) option.selected = true;
			targetSelect.appendChild( option );
		} );
		targetSelect.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
		targetSelect.addEventListener( 'change', () => {
			node.data.target_uuid = targetSelect.value;
			hooks.onNodeDataChanged( node );
			renderPropertySelect();
		} );
		row.appendChild( targetSelect );

		const propertyContainer = el( 'div' );
		row.appendChild( propertyContainer );
		body.appendChild( row );

		function renderPropertySelect() {
			propertyContainer.innerHTML = '';
			const target = hooks.getSceneObjects().find( ( o ) => o.uuid === node.data.target_uuid );
			if ( ! target ) return;
			const properties = hooks.getAnimatableProperties( target );
			const propSelect = select( properties, node.data.property, ( v ) => {
				node.data.property = v;
				hooks.onNodeDataChanged( node );
				renderKeyframes();
			} );
			propertyContainer.appendChild( propSelect );
		}
		renderPropertySelect();

		const loopRow = el( 'div', 'rete-node-controls' );
		const loopLabel = document.createElement( 'label' );
		const loopCheckbox = document.createElement( 'input' );
		loopCheckbox.type = 'checkbox';
		loopCheckbox.checked = !! node.data.loop;
		loopCheckbox.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
		loopCheckbox.addEventListener( 'change', () => {
			node.data.loop = loopCheckbox.checked;
			hooks.onNodeDataChanged( node );
		} );
		loopLabel.appendChild( loopCheckbox );
		loopLabel.appendChild( document.createTextNode( ' Loop track' ) );
		loopRow.appendChild( loopLabel );
		body.appendChild( loopRow );

		const listContainer = el( 'div', 'rete-pair-list' );
		body.appendChild( listContainer );

		// Renders one keyframe's value editor - dispatches on the currently-selected
		// property's shape (boolean/color/vector/scalar), same categories as
		// getAnimatablePropertiesForObject()'s own list.
		function renderKeyframeValue( container, keyframe ) {
			container.innerHTML = '';
			const property = node.data.property;

			if ( property === 'visible' ) {
				const checkbox = document.createElement( 'input' );
				checkbox.type = 'checkbox';
				checkbox.checked = !! keyframe.value;
				checkbox.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
				checkbox.addEventListener( 'change', () => {
					keyframe.value = checkbox.checked;
					hooks.onNodeDataChanged( node );
				} );
				container.appendChild( checkbox );
				return;
			}

			if ( property === 'color_texture' || property === 'color' ) {
				const input = document.createElement( 'input' );
				input.type = 'color';
				input.value = keyframe.value || '#ffffff';
				input.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
				input.addEventListener( 'change', () => {
					keyframe.value = input.value;
					hooks.onNodeDataChanged( node );
				} );
				container.appendChild( input );
				return;
			}

			if ( property === 'position' || property === 'rotation' || property === 'scale' ) {
				const fallback = property === 'scale' ? 1 : 0;
				[ 'x', 'y', 'z' ].forEach( ( axis ) => {
					const input = document.createElement( 'input' );
					input.type = 'number';
					input.step = 'any';
					input.className = 'rete-inline-control';
					input.title = axis;
					input.value = ( keyframe.value && keyframe.value[ axis ] !== undefined ) ? keyframe.value[ axis ] : fallback;
					input.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
					input.addEventListener( 'change', () => {
						if ( ! keyframe.value || typeof keyframe.value !== 'object' ) {
							keyframe.value = { x: fallback, y: fallback, z: fallback };
						}
						keyframe.value[ axis ] = Number( input.value ) || fallback;
						hooks.onNodeDataChanged( node );
					} );
					container.appendChild( input );
				} );
				return;
			}

			const input = document.createElement( 'input' );
			input.type = 'number';
			input.step = 'any';
			input.className = 'rete-inline-control';
			input.value = Number( keyframe.value ) || 0;
			input.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
			input.addEventListener( 'change', () => {
				keyframe.value = Number( input.value ) || 0;
				hooks.onNodeDataChanged( node );
			} );
			container.appendChild( input );
		}

		function renderKeyframes() {
			listContainer.innerHTML = '';
			if ( ! Array.isArray( node.data.keyframes ) ) node.data.keyframes = [];
			node.data.keyframes.sort( ( a, b ) => a.time - b.time );
			node.data.keyframes.forEach( ( keyframe, index ) => {
				const kfRow = el( 'div', 'rete-pair-row' );

				const timeInput = document.createElement( 'input' );
				timeInput.type = 'number';
				timeInput.step = 'any';
				timeInput.className = 'rete-inline-control';
				timeInput.title = 'Time (seconds)';
				timeInput.value = keyframe.time;
				timeInput.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
				timeInput.addEventListener( 'change', () => {
					keyframe.time = Number( timeInput.value ) || 0;
					hooks.onNodeDataChanged( node );
					renderKeyframes();
				} );
				kfRow.appendChild( timeInput );

				const valueContainer = el( 'span', 'rete-keyframe-value' );
				kfRow.appendChild( valueContainer );
				renderKeyframeValue( valueContainer, keyframe );

				kfRow.appendChild( select( [ 'tween', 'set' ], keyframe.mode || 'tween', ( v ) => {
					keyframe.mode = v;
					hooks.onNodeDataChanged( node );
				} ) );

				kfRow.appendChild( select( [ 'linear', 'easeInQuad', 'easeOutQuad', 'easeInOutQuad' ], keyframe.easing || 'linear', ( v ) => {
					keyframe.easing = v;
					hooks.onNodeDataChanged( node );
				} ) );

				const removeBtn = el( 'span', 'rete-node-remove', '\u00d7' );
				removeBtn.title = 'Remove keyframe';
				removeBtn.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
				removeBtn.addEventListener( 'click', () => {
					node.data.keyframes.splice( index, 1 );
					hooks.onNodeDataChanged( node );
					renderKeyframes();
				} );
				kfRow.appendChild( removeBtn );

				listContainer.appendChild( kfRow );
			} );
		}
		renderKeyframes();

		const addRow = el( 'div', 'rete-node-controls' );
		const addButton = document.createElement( 'button' );
		addButton.textContent = '+ Add keyframe';
		addButton.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
		addButton.addEventListener( 'click', () => {
			const last = node.data.keyframes[ node.data.keyframes.length - 1 ];
			node.data.keyframes.push( {
				id: 'kf-' + Date.now().toString( 36 ) + '-' + Math.floor( Math.random() * 1e6 ).toString( 36 ),
				type: 'keyframe',
				time: last ? last.time + 1 : 0,
				mode: 'tween',
				value: last ? last.value : 0,
				easing: 'linear',
				inputs: {},
				outputs: {},
			} );
			hooks.onNodeDataChanged( node );
			renderKeyframes();
		} );
		addRow.appendChild( addButton );
		body.appendChild( addRow );
	}

	if ( node.type === 'midi-pair-list' ) {
		const listContainer = el( 'div', 'rete-pair-list' );
		body.appendChild( listContainer );

		function renderPairs() {
			listContainer.innerHTML = '';
			if ( ! Array.isArray( node.data.pairs ) ) node.data.pairs = [];
			node.data.pairs.forEach( ( pair, index ) => {
				const pairRow = el( 'div', 'rete-pair-row' );

				const objectSelect = document.createElement( 'select' );
				objectSelect.className = 'rete-inline-select';
				const blankOption = document.createElement( 'option' );
				blankOption.value = '';
				blankOption.textContent = '(select object)';
				objectSelect.appendChild( blankOption );
				hooks.getSceneObjects().forEach( ( obj ) => {
					const option = document.createElement( 'option' );
					option.value = obj.uuid;
					option.textContent = obj.name || obj.type;
					if ( obj.uuid === pair.uuid ) option.selected = true;
					objectSelect.appendChild( option );
				} );
				objectSelect.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
				objectSelect.addEventListener( 'change', () => {
					pair.uuid = objectSelect.value;
					hooks.onNodeDataChanged( node );
				} );
				pairRow.appendChild( objectSelect );

				const noteInput = document.createElement( 'input' );
				noteInput.className = 'rete-inline-control';
				noteInput.type = 'number';
				noteInput.title = 'Note or CC number (0-127)';
				noteInput.min = '0';
				noteInput.max = '127';
				noteInput.value = pair.number || 0;
				noteInput.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
				noteInput.addEventListener( 'change', () => {
					pair.number = Number( noteInput.value ) || 0;
					hooks.onNodeDataChanged( node );
				} );
				pairRow.appendChild( noteInput );

				const removeBtn = el( 'span', 'rete-node-remove', '\u00d7' );
				removeBtn.title = 'Remove pair';
				removeBtn.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
				removeBtn.addEventListener( 'click', () => {
					node.data.pairs.splice( index, 1 );
					hooks.onNodeDataChanged( node );
					renderPairs();
				} );
				pairRow.appendChild( removeBtn );

				listContainer.appendChild( pairRow );
			} );
		}
		renderPairs();

		const addRow = el( 'div', 'rete-node-controls' );
		const addButton = document.createElement( 'button' );
		addButton.textContent = '+ Add pair';
		addButton.addEventListener( 'pointerdown', ( e ) => e.stopPropagation() );
		addButton.addEventListener( 'click', () => {
			node.data.pairs.push( { uuid: '', number: 0 } );
			hooks.onNodeDataChanged( node );
			renderPairs();
		} );
		addRow.appendChild( addButton );
		body.appendChild( addRow );
	}

	if ( node.type === 'midi-pair-loop' ) {
		const row = el( 'div', 'rete-node-controls' );
		const bodyCount = hooks.getAllNodes().filter( ( n ) => n.parent === node.id ).length;
		row.appendChild( el( 'span', 'rete-node-description',
			`${ bodyCount } node${ bodyCount === 1 ? '' : 's' } nested inside this loop (long-press + drop a node onto this one to nest it).` ) );
		body.appendChild( row );
	}
}

// Draws one connection as an SVG cubic-bezier path between its source/target socket
// DOM elements - recomputed on demand (not continuously) since area-plugin only tells
// us "something changed", not what, so the window re-triggers this via area.update().
function renderConnectionPath( element, connection, area, sourceSocketEl, targetSocketEl, overridePoint ) {
	element.classList.add( 'rete-connection' );
	if ( ! element.firstChild ) {
		const svg = document.createElementNS( 'http://www.w3.org/2000/svg', 'svg' );
		svg.setAttribute( 'class', 'rete-connection-svg' );
		const path = document.createElementNS( 'http://www.w3.org/2000/svg', 'path' );
		path.setAttribute( 'class', 'rete-connection-path' );
		svg.appendChild( path );
		element.appendChild( svg );
	}

	const holder = area.area.content.holder;
	const holderRect = holder.getBoundingClientRect();
	const k = area.area.transform.k || 1;

	function socketPoint( socketEl ) {
		const rect = socketEl.getBoundingClientRect();
		return {
			x: ( rect.left + rect.width / 2 - holderRect.left ) / k,
			y: ( rect.top + rect.height / 2 - holderRect.top ) / k,
		};
	}

	const start = sourceSocketEl ? socketPoint( sourceSocketEl ) : overridePoint;
	const end = targetSocketEl ? socketPoint( targetSocketEl ) : overridePoint;
	if ( ! start || ! end ) return;

	const dx = Math.max( 40, Math.abs( end.x - start.x ) / 2 );
	const d = `M ${ start.x } ${ start.y } C ${ start.x + dx } ${ start.y }, ${ end.x - dx } ${ end.y }, ${ end.x } ${ end.y }`;

	const svg = element.querySelector( '.rete-connection-svg' );
	const path = element.querySelector( '.rete-connection-path' );
	const minX = Math.min( start.x, end.x ) - 20;
	const minY = Math.min( start.y, end.y ) - 20;
	const w = Math.abs( end.x - start.x ) + 40;
	const h = Math.abs( end.y - start.y ) + 40;
	// viewBox stays "0 0 w h" (not "minX minY w h") since the path itself is already
	// shifted into that box via its own transform below - combining both offsets would
	// double-correct and draw the path far outside the visible connection element.
	svg.setAttribute( 'viewBox', `0 0 ${ w } ${ h }` );
	svg.style.left = minX + 'px';
	svg.style.top = minY + 'px';
	svg.style.width = w + 'px';
	svg.style.height = h + 'px';
	path.setAttribute( 'transform', `translate(${ -minX }, ${ -minY })` );
	path.setAttribute( 'd', d );
}

// Wires a vanilla renderer into an already-constructed NodeEditor+AreaPlugin+ConnectionPlugin
// trio. `hooks` - see calls above for the full shape - is supplied by ReteGraphWindow.js.
function attachReteRenderer( editor, area, connection, hooks ) {

	const socketElements = new Map(); // "nodeId::side::key" -> HTMLElement

	// Panning/zooming moves every connection on screen, but raw pointermove/wheel events
	// fire far more often than animation frames - coalesce the full-graph refresh to once
	// per frame instead of once per event.
	let pendingConnectionRefresh = null;
	function scheduleConnectionRefresh() {
		if ( pendingConnectionRefresh ) return;
		pendingConnectionRefresh = requestAnimationFrame( () => {
			pendingConnectionRefresh = null;
			hooks.getConnections().forEach( ( c ) => void area.update( 'connection', c.id ) );
		} );
	}

	// Crossing the LOD threshold changes every node's rendered content (controls shown/
	// hidden) - re-render all nodes, but only on the rare frame where the bucket flips.
	let lastLodBucket = ( ( area.area.transform.k || 1 ) < LOD_ZOOM_THRESHOLD ) ? 'low' : 'high';

	area.addPipe( ( context ) => {
		if ( ! context || typeof context !== 'object' ) return context;

		if ( context.type === 'render' ) {
			const { element, type, payload } = context.data;

			if ( type === 'node' ) {
				renderNodeBody( element, payload, area, hooks );
			} else if ( type === 'socket' ) {
				socketElements.set( `${ context.data.nodeId }::${ context.data.side }::${ context.data.key }`, element );
			} else if ( type === 'connection' ) {
				const sourceKey = `${ payload.source }::output::${ payload.sourceOutput }`;
				const targetKey = `${ payload.target }::input::${ payload.targetInput }`;
				const sourceEl = socketElements.get( sourceKey );
				const targetEl = socketElements.get( targetKey );
				if ( ! sourceEl || ! targetEl ) {
					// Surfaces exactly which socket lookup failed (and what IS registered)
					// instead of silently drawing nothing - this has been the recurring
					// failure point for connection rendering.
					console.warn( 'Rete: connection render skipped, missing socket element(s)', {
						connectionId: payload.id, sourceKey, targetKey,
						hasSource: !! sourceEl, hasTarget: !! targetEl,
						knownSockets: Array.from( socketElements.keys() ),
					} );
				}
				const overridePoint = context.data.start || context.data.end;
				renderConnectionPath( element, payload, area, sourceEl, targetEl, overridePoint );
			}
		}

		if ( context.type === 'nodetranslated' ) {
			// Only this node's own connections moved - no need to touch the other ~hundreds.
			const movedId = context.data.id;
			hooks.getConnections().filter( ( c ) => c.source === movedId || c.target === movedId )
				.forEach( ( c ) => void area.update( 'connection', c.id ) );
		}

		if ( context.type === 'zoomed' || context.type === 'translated' ) {
			scheduleConnectionRefresh();

			const bucket = ( ( area.area.transform.k || 1 ) < LOD_ZOOM_THRESHOLD ) ? 'low' : 'high';
			if ( bucket !== lastLodBucket ) {
				lastLodBucket = bucket;
				hooks.getAllNodeIds().forEach( ( id ) => void area.update( 'node', id ) );
			}
		}

		if ( context.type === 'unmount' ) {
			for ( const [ key, el2 ] of socketElements ) {
				if ( el2 === context.data.element ) socketElements.delete( key );
			}
		}

		return context;
	} );
}

export { attachReteRenderer, formatWatchValue };
