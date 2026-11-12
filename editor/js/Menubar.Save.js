import { UIPanel, UIRow } from './libs/ui.js';

function MenubarSave( editor ) {

	const strings = editor.strings;

	const container = new UIPanel();
	container.setClass( 'menu' );

	const title = new UIPanel();
	title.setClass( 'title' );
	title.setTextContent( strings.getKey( 'menubar/save' ) );

	title.onClick( function () {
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

      // the uuid of the immediate parent Ctrl+G group, or "" if top-level
      const _groupUuidOf = ( model ) =>
        ( model.parent && model.parent.userData && model.parent.userData.wvIsGroupContainer ) ? model.parent.uuid : "";

      // See Menubar.Save.buttons.js for why this reuses the existing properties_json field.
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
              imageTexture: model.userData.imageTexture || "",
              texture: model.userData.texture || "",
              videoTexture: model.userData.videoTexture || "",
              color_texture: model.userData.colorTexture || "",
              scene_texture: model.userData.sceneTexture || "",
              group_uuid: _groupUuidOf( model ),
              useAnimations: !! model.userData.useAnimations,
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
              imageTexture: model.userData.imageTexture || "",
              texture: model.userData.texture || "",
              videoTexture: model.userData.videoTexture || "",
              color_texture: model.userData.colorTexture || "",
              scene_texture: model.userData.sceneTexture || "",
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
              imageTexture: model.userData.imageTexture || "",
              texture: model.userData.texture || "",
              videoTexture: model.userData.videoTexture || "",
              color_texture: model.userData.colorTexture || "",
              scene_texture: model.userData.sceneTexture || "",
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
              skycolor: `#${editor.scene.background.getHexString()}`
            }
          }),
        }
      ).then(response => {
        console.log(response);
        return response.json();
      });
    }

	} );
	container.add( title );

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

export { MenubarSave };
