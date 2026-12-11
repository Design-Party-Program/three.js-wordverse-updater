import { UIPanel, UIRow } from './libs/ui.js';

// The r3f player is a separate static site served next to WordPress (see MANUAL.md 1.5,
// built with BASE_PATH=/RIT) - same origin as this editor.
const PLAYER_BASE_PATH = '/RIT';

// Live player endpoints per scene: [ label, route under /<sceneId> ]
const PLAYER_ENDPOINTS = [
	[ 'Stage (3D + HUD)', 'midi' ],
	[ 'Operator dashboard', 'dashboard' ],
	[ 'Player (clean render)', 'player' ],
	[ 'Viewer (spectator)', 'viewer' ],
	[ 'Phone controller', 'controller' ],
	[ 'Controller: audience', 'controller/audience' ],
	[ 'Controller: camera', 'controller/camera' ],
	[ 'Controller: MIDI in', 'controller/midi-in' ],
	[ 'Controller: MIDI out', 'controller/midi-out' ],
];

function getSceneId( editor ) {

	const wpData = editor.scene.userData && editor.scene.userData.wpData;
	const id = Number( wpData && wpData.id );
	return Number.isFinite( id ) && id > 0 ? id : null;

}

function MenubarPlayerLinks( editor ) {

	const container = new UIPanel();
	container.setClass( 'menu' );

	const title = new UIPanel();
	title.setClass( 'title' );
	title.setTextContent( 'Player' );
	container.add( title );

	const options = new UIPanel();
	options.setClass( 'options' );
	container.add( options );

	const header = new UIRow();
	header.setClass( 'option' );
	header.addClass( 'inactive' );
	options.add( header );

	const rows = PLAYER_ENDPOINTS.map( ( [ label, route ] ) => {

		const row = new UIRow();
		row.setClass( 'option' );
		row.setTextContent( label );
		row.onClick( function () {

			const sceneId = getSceneId( editor );
			if ( sceneId === null ) return;

			const url = window.location.origin + PLAYER_BASE_PATH + '/' + sceneId + '/' + route;
			// Window features make browsers open a separate window instead of a tab.
			window.open( url, '_blank', 'noopener,noreferrer,popup=yes,width=1280,height=800' );

		} );
		options.add( row );
		return row;

	} );

	// The scene is loaded after the menubar is built, so refresh when the menu is opened.
	container.dom.addEventListener( 'mouseenter', function () {

		const sceneId = getSceneId( editor );
		header.setTextContent( sceneId === null ? 'No scene loaded' : ( editor.scene.name || 'Scene' ) + ' (#' + sceneId + ')' );
		rows.forEach( ( row ) => row.dom.classList.toggle( 'inactive', sceneId === null ) );

	} );

	return container;

}

export { MenubarPlayerLinks };
