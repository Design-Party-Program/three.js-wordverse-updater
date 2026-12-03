import { UIPanel } from './libs/ui.js';
import { ToolbarButton } from './ToolbarButton.js';
import { RemoteControlWindow } from './RemoteControlWindow.js';

// No dedicated icon asset exists for this toolbar yet (same situation as
// Toolbar.Rete.js), so inline a simple phone-with-waves glyph.
const REMOTE_CONTROL_ICON = 'data:image/svg+xml;utf8,' + encodeURIComponent(
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="1.6">' +
	'<rect x="7" y="3" width="10" height="18" rx="2"/>' +
	'<line x1="10" y1="18" x2="14" y2="18"/>' +
	'<path d="M2.5 9 a6 6 0 0 1 0 6 M21.5 9 a6 6 0 0 0 0 6"/>' +
	'</svg>'
);

function ToolbarRemoteControl( editor ) {

	const container = new UIPanel();
	container.setId( 'toolbar-remote-control' );

	const button = new ToolbarButton(
		'Remote Control',
		REMOTE_CONTROL_ICON,
		() => window_.open()
	);
	container.add( button );

	const window_ = new RemoteControlWindow( editor );
	document.body.appendChild( window_.dom );

	return container;

}

export { ToolbarRemoteControl };
