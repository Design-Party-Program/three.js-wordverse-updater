import { UIPanel, UIButton } from './libs/ui.js';
import { serializeFog } from './SceneFog.js';

function MenubarSaveButtons( editor ) {

	const strings = editor.strings;

	const container = new UIPanel();
	container.setClass( 'menu' );



  const saveIcon = document.createElement( 'img' );
  saveIcon.title = strings.getKey( 'toolbar/fullscreen' );
  saveIcon.src = 'images/controls/Font_Awesome_5_solid_cloud-upload-alt.svg';


  const save = new UIButton();
  save.dom.className = 'Button';
  save.dom.appendChild(saveIcon );



	save.onClick( function () {
		console.log(editor.scene);        
    if ( confirm( `Save scene "${editor.scene.name}"?` ) ) {
      const sceneData = editor.scene.userData.wpData;
      const vrModels = [];
      const svgModels = [];
      const textModels = [];
      const wpElements = [];
      const primitives = [];
      const lights = [];
      const groups = [];
      const cameras = [];

      // Pull texture fields from the model root, or from any descendant where they were set.
      const _pickTexture = ( model, key ) => {
        if ( model.userData && model.userData[ key ] ) return model.userData[ key ];
        let found = "";
        model.traverse( child => {
          if ( ! found && child !== model && child.userData && child.userData[ key ] ) {
            found = child.userData[ key ];
          }
        } );
        return found;
      };

      // A group's texture is only ever stored on the group itself (never inferred from
      // members), unlike _pickTexture's descendant fallback used for models/primitives/svg
      const _ownTexture = ( model, key ) => ( model.userData && model.userData[ key ] ) || "";

      // the uuid of the immediate parent Ctrl+G group, or "" if top-level
      const _groupUuidOf = ( model ) =>
        ( model.parent && model.parent.userData && model.parent.userData.wvIsGroupContainer ) ? model.parent.uuid : "";

      // Lights have no dedicated ACF sub-fields for intensity/color/etc. (only type/
      // position/rotation/scale) - reuses the existing (previously unused) free-text
      // `properties_json` field instead of adding new ACF schema, so no re-import needed.
      // Only includes properties the live THREE.Light subtype actually has.
      const _serializeLightProperties = ( model ) => {
        const props = {};
        if ( model.color ) props.color = '#' + model.color.getHexString();
        if ( model.groundColor ) props.groundColor = '#' + model.groundColor.getHexString();
        if ( model.intensity !== undefined ) props.intensity = model.intensity;
        if ( model.distance !== undefined ) props.distance = model.distance;
        if ( model.angle !== undefined ) props.angle = model.angle;
        if ( model.penumbra !== undefined ) props.penumbra = model.penumbra;
        if ( model.decay !== undefined ) props.decay = model.decay;
        if ( model.castShadow !== undefined ) props.castShadow = model.castShadow;
        return JSON.stringify( props );
      };

      const walk = ( model ) => {

        if ( model.userData && model.userData.wvIsGroupContainer ) {
          groups.push( {
            uuid: model.uuid,
            name: model.name,
            position: model.position,
            scale: model.scale,
            rotation: {
              x: model.rotation._x,
              y: model.rotation._y,
              z: model.rotation._z
            },
            // A group's own texture overrides every member's texture (r3f player)
            imageTexture: _ownTexture( model, 'imageTexture' ),
            texture: _ownTexture( model, 'texture' ),
            videoTexture: _ownTexture( model, 'videoTexture' ),
            color_texture: _ownTexture( model, 'colorTexture' ),
            scene_texture: _ownTexture( model, 'sceneTexture' ),
          } );
          model.children.forEach( walk );
          return;
        }

        if ( model.isCamera ) {
          cameras.push( {
            uuid: model.uuid,
            name: model.name,
            position: model.position,
            rotation: {
              x: model.rotation._x,
              y: model.rotation._y,
              z: model.rotation._z
            },
            fov: model.fov,
            near: model.near,
            far: model.far,
            is_default: !! model.userData.wvIsDefaultCamera,
            group_uuid: _groupUuidOf( model ),
          } );
          return;
        }

        // compile a query and send it to the api

        if( model.userData.wpData ){
        // filter out all models, and add them and their spatial data to the models acf field

          if (model.userData.wpData.type === "vr-model"){
            vrModels.push({
              vrmodel:model.userData.wpData.id,
              uuid:model.uuid,
              name:model.name,
              position:model.position,
              scale:model.scale,
              rotation:{
                x:model.rotation._x,
                y:model.rotation._y,
                z:model.rotation._z
              },
              imageTexture: _pickTexture( model, 'imageTexture' ),
              texture: _pickTexture( model, 'texture' ),
              videoTexture: _pickTexture( model, 'videoTexture' ),
              color_texture: _pickTexture( model, 'colorTexture' ),
              scene_texture: _pickTexture( model, 'sceneTexture' ),
              group_uuid: _groupUuidOf( model ),
              useAnimations: !! model.userData.useAnimations,
              // Attachment id or null (NOT the {ID,url,...} read-shape) - see Editor.js's
              // addObjectAndSetMeta, which stores these as-is from the loader's meta.
              audio_ambient: model.userData.audio_ambient ?? null,
              audio_trigger_s: model.userData.audio_trigger_s ?? null,
              audio_trigger_m: model.userData.audio_trigger_m ?? null,
              audio_trigger_l: model.userData.audio_trigger_l ?? null,
              audio_trigger_xl: model.userData.audio_trigger_xl ?? null,
              audio_trigger_volume: model.userData.audio_trigger_volume ?? 100,
            });
          }

          if ( model.userData.wpData.type === "primitive" ){ 
            console.log( "primitive object save", model, model.position, model.position.x );
            primitives.push( {
              name: model.name,
              uuid: model.uuid,
              type: model.userData.wpData.subtype,
              position: model.position,
              scale: model.scale,
              rotation:{
                x: model.rotation._x,
                y: model.rotation._y,
                z: model.rotation._z
              },
              imageTexture: _pickTexture( model, 'imageTexture' ),
              texture: _pickTexture( model, 'texture' ),
              videoTexture: _pickTexture( model, 'videoTexture' ),
              color_texture: _pickTexture( model, 'colorTexture' ),
              scene_texture: _pickTexture( model, 'sceneTexture' ),
              group_uuid: _groupUuidOf( model ),
            } )
          }

          if ( model.userData.wpData.type === "light" ){ 
            console.log( "light content save", model, model.position, model.position.x );
            lights.push( {
              name: model.name,
              uuid: model.uuid,
              type: model.userData.wpData.subtype,
              position: model.position,
              scale: model.scale,
              rotation:{
                x: model.rotation._x,
                y: model.rotation._y,
                z: model.rotation._z
              },
              group_uuid: _groupUuidOf( model ),
              properties_json: _serializeLightProperties( model ),
            } )
          }

          if (model.userData.wpData.type === "attachment" && model.userData.wpData.mime_type === "image/svg+xml" ){
            console.log("found an svg!");
            svgModels.push({
              svgmodel:model.userData.wpData.id,
              uuid:model.uuid,
              name:model.name,
              position:model.position,
              scale:model.scale,
              rotation:{
                x:model.rotation._x,
                y:model.rotation._y,
                z:model.rotation._z
              },
              imageTexture: _pickTexture( model, 'imageTexture' ),
              texture: _pickTexture( model, 'texture' ),
              videoTexture: _pickTexture( model, 'videoTexture' ),
              color_texture: _pickTexture( model, 'colorTexture' ),
              scene_texture: _pickTexture( model, 'sceneTexture' ),
              group_uuid: _groupUuidOf( model ),
            });
          }

          if ( model.userData.wpData.type === "text-3d" ){
            console.log( "3D text content save", model );
            textModels.push({
              font: model.userData.wpData.id,
              text: model.userData.wpData.text,
              size: model.userData.wpData.size,
              depth: model.userData.wpData.depth,
              bevel_enabled: !! model.userData.wpData.bevelEnabled,
              align: model.userData.wpData.align || 'left',
              max_width: model.userData.wpData.maxWidth || 0,
              word_wrap: model.userData.wpData.wordWrap !== false,
              letter_spacing: model.userData.wpData.letterSpacing || 0,
              line_height: model.userData.wpData.lineHeight || 1.2,
              kerning: model.userData.wpData.kerning !== false,
              uuid:model.uuid,
              name:model.name,
              position:model.position,
              scale:model.scale,
              rotation:{
                x:model.rotation._x,
                y:model.rotation._y,
                z:model.rotation._z
              },
              imageTexture: _pickTexture( model, 'imageTexture' ),
              texture: _pickTexture( model, 'texture' ),
              videoTexture: _pickTexture( model, 'videoTexture' ),
              color_texture: _pickTexture( model, 'colorTexture' ),
              scene_texture: _pickTexture( model, 'sceneTexture' ),
              group_uuid: _groupUuidOf( model ),
            });
          }

          if ( model.userData.wpData.type === "wordpress-component" ){ 
            console.log( "wp comp content save", model, model.position, model.position.x );
            wpElements.push( {
              component_type: model.userData.wpData.componentType,
              data_selector: model.userData.wpData.data_selector,
              position: model.position,
              scale: model.scale,
              rotation:{
                x: model.rotation._x,
                y: model.rotation._y,
                z: model.rotation._z
              },
              group_uuid: _groupUuidOf( model ),
            } )

          }

        }

      };

      editor.scene.children.forEach( walk );
      console.log(sceneData, vrModels, wpElements);


      // update the wordpress post object

      console.log("POST SUBMITTER", parent.POST_SUBMITTER); 

      fetch(
        `/wp-json/wp/v2/vr-scenes/${sceneData.id}`, //
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: new Headers({
            'Content-Type': 'application/json;charset=UTF-8',
            'X-WP-Nonce' : parent.POST_SUBMITTER.nonce
          }),
          body: JSON.stringify({
            ID: sceneData.id,
            title: editor.scene.name,
            status: "publish",
            acf:{
              scale:1,
              models: vrModels,
              wp_elements: wpElements,
              svg_models: svgModels,
              text_models: textModels,
              primitives: primitives,
              lights: lights,
              groups: groups,
              cameras: cameras,
              skycolor: `#${editor.scene.background.getHexString()}`,
              // Scene fog (Sidebar.Scene.js) - JSON string, "" when fog is off; see SceneFog.js
              fog: serializeFog( editor.scene.fog ),
              // Scene Timeline (Animation.js "Scene Timeline" section); cutscene_duration
              // stays the single source of truth for the timeline's total duration
              timeline: JSON.stringify( editor.scene.userData.timeline || { duration: 10, nodes: [], bases: {} } ),
              cutscene_duration: ( editor.scene.userData.timeline && editor.scene.userData.timeline.duration ) || 10,
              // Rete Interactions graph (ReteGraphWindow.js) - scene-wide node graph driving
              // mutable object properties, see ReteGraph.js for the shape/evaluator
              rete_graph: JSON.stringify( editor.scene.userData.reteGraph || { version: 1, nodes: [], connections: [] } ),
            }
          }),
        }
      ).then(response => {
        console.log(response);
        return response.json();
      });
    }

	} );
	container.add( save );

	// VR (Work in progress)

	// if ( 'xr' in navigator ) {

	// 	navigator.xr.isSessionSupported( 'immersive-vr' )
	// 		.then( function ( supported ) {

	// 			if ( supported ) {

	// 				const option = new UIRow();
	// 				option.setClass( 'option' );
	// 				option.setTextContent( 'VR' );
	// 				option.onClick( function () {

	// 					editor.signals.toggleVR.dispatch();

	// 				} );
	// 				options.add( option );

	// 			}

	// 		} );

	// }

	return container;

}

export { MenubarSaveButtons };
