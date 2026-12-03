import { UIPanel, UIButton, UICheckbox, UIHorizontalRule  } from './libs/ui.js';
import { ToolbarButton } from './ToolbarButton.js';
import { ToolbarPrimitives } from './Toolbar.Primitives.js';
import { ToolbarLights } from './Toolbar.Lights.js';
import { ToolbarCameras } from './Toolbar.Cameras.js';
import { ToolbarRete } from './Toolbar.Rete.js';
import { ToolbarRemoteControl } from './Toolbar.RemoteControl.js';
import { AddObjectCommand } from './commands/AddObjectCommand.js';

function Toolbar( editor ) {

	const signals = editor.signals;
	const strings = editor.strings;

	const container = new UIPanel();
	container.setId( 'toolbar' );


  // Primitives ToolbarButton
  container.add(new ToolbarPrimitives(editor));

  // Lights ToolbarButton
  container.add(new ToolbarLights(editor));

  // Cameras ToolbarButton
  container.add(new ToolbarCameras(editor));

  // Rete Interactions ToolbarButton - opens the node-graph window for the selected object
  container.add(new ToolbarRete(editor));

  // Remote Control ToolbarButton - opens the per-scene remote-control config panel
  container.add(new ToolbarRemoteControl(editor));

  // add a seperator rule
	container.add( new UIHorizontalRule() );

	// translate / rotate / scale

	const translateIcon = document.createElement( 'img' );
	translateIcon.title = strings.getKey( 'toolbar/translate' );
	translateIcon.src = 'images/translate.svg';

	const translate = new UIButton();
	translate.dom.className = 'Button selected';
	translate.dom.appendChild( translateIcon );
	translate.onClick( function () {

		signals.transformModeChanged.dispatch( 'translate' );

	} );
	container.add( translate );

	const rotateIcon = document.createElement( 'img' );
	rotateIcon.title = strings.getKey( 'toolbar/rotate' );
	rotateIcon.src = 'images/rotate.svg';

	const rotate = new UIButton();
	rotate.dom.appendChild( rotateIcon );
	rotate.onClick( function () {

		signals.transformModeChanged.dispatch( 'rotate' );

	} );
	container.add( rotate );

	const scaleIcon = document.createElement( 'img' );
	scaleIcon.title = strings.getKey( 'toolbar/scale' );
	scaleIcon.src = 'images/scale.svg';

	const scale = new UIButton();
	scale.dom.appendChild( scaleIcon );
	scale.onClick( function () {

		signals.transformModeChanged.dispatch( 'scale' );

	} );
	container.add( scale );

	const local = new UICheckbox( false );
	local.dom.title = strings.getKey( 'toolbar/local' );
	local.onChange( function () {

		signals.spaceChanged.dispatch( this.getValue() === true ? 'local' : 'world' );

	} );
	container.add( local );

	//

	signals.transformModeChanged.add( function ( mode ) {

		translate.dom.classList.remove( 'selected' );
		rotate.dom.classList.remove( 'selected' );
		scale.dom.classList.remove( 'selected' );

		switch ( mode ) {

			case 'translate': translate.dom.classList.add( 'selected' ); break;
			case 'rotate': rotate.dom.classList.add( 'selected' ); break;
			case 'scale': scale.dom.classList.add( 'selected' ); break;

		}

	} );

	return container;

}

export { Toolbar };
