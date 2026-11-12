import * as THREE from 'three';
import opentype from 'https://cdn.jsdelivr.net/npm/opentype.js@1.3.4/+esm';

// Builds an extruded 3D text mesh directly from a parsed opentype.js Font - NOT via
// three.js's own TTFLoader/Font/TextGeometry stack, which round-trips through a lossy
// "typeface JSON" format that drops per-glyph kerning pairs and font name/weight
// metadata, both needed here. Mirrors the SAME proven pipeline ExtrudeMeshFromSvg.js
// already uses (path commands -> THREE.ShapePath -> toShapes -> ExtrudeGeometry) -
// just fed from opentype.js glyph outlines instead of SVG path data.

export const parseFontBuffer = ( arrayBuffer ) => opentype.parse( arrayBuffer );

// ACF/WP REST often returns "number" sub-fields as strings and "true_false" sub-fields
// as "0"/"1" strings (both are truthy as plain JS strings!). Coercing defensively here -
// the single entry point - matters a lot more than for position/rotation/scale elsewhere
// in this codebase: layoutShapes() below accumulates `x` via `+=`, and `number += string`
// silently does STRING CONCATENATION instead of addition, which cascades into NaN vertex
// positions a few glyphs later (not just a wrong number) - see the "ACF numbers come back
// as strings" lesson already learned the hard way for camera near/far.
function toNumber( value, fallback ) {
	// ACF reports a field as `false` when its schema hasn't been (re-)imported yet or it
	// genuinely has no value - treat that the same as unset rather than coercing to 0.
	if ( value === false || value === undefined || value === null || value === '' ) return fallback;
	const n = Number( value );
	return Number.isFinite( n ) ? n : fallback;
}

function toBool( value, fallback ) {
	if ( value === undefined || value === null || value === '' ) return fallback;
	if ( typeof value === 'string' ) return value !== '0' && value.toLowerCase() !== 'false';
	return !! value;
}

// Best-effort static metadata read directly off the font file - opentype.js has no
// support for applying variable-font (fvar/gvar) axes to glyph outlines, so a single
// uploaded TTF/OTF only ever has ONE baked-in weight/style. "Choosing a variant" means
// picking a DIFFERENT uploaded font file (e.g. "MyFont-Bold.ttf"), not a weight slider -
// this just surfaces what's actually in the file so that choice is informed.
export const getFontInfo = ( font ) => {
	const names = font.names || {};
	const pickName = ( field ) => {
		const rec = names[ field ];
		if ( ! rec ) return '';
		return rec.en || Object.values( rec )[ 0 ] || '';
	};
	const macStyle = ( font.tables.head && font.tables.head.macStyle ) || 0;
	return {
		familyName: pickName( 'fontFamily' ) || pickName( 'preferredFamily' ),
		subfamilyName: pickName( 'fontSubfamily' ) || pickName( 'preferredSubfamily' ),
		weightClass: font.tables.os2 ? font.tables.os2.usWeightClass : undefined,
		isBold: !! ( macStyle & 0b01 ),
		isItalic: !! ( macStyle & 0b10 ),
	};
};

// Lays out `text` into THREE.Shape[] - handles forced ('\n') + wrapped line breaks,
// left/center/right alignment (relative to maxWidth, or the longest line if unset),
// per-pair kerning (opentype.js's own GPOS/kern table reader) and manual letter-spacing
// / line-height. Returns plain Shapes (not yet extruded) so the caller can feed them
// into one ExtrudeGeometry call, exactly like Font.generateShapes()+TextGeometry do.
function layoutShapes( font, text, { size, align, maxWidth, wordWrap, letterSpacing, lineHeight, kerning } ) {

	const scale = size / font.unitsPerEm;

	const advanceOf = ( glyph ) => ( glyph.advanceWidth || 0 ) * scale;
	const kernBetween = ( prevGlyph, glyph ) =>
		( kerning && prevGlyph ) ? font.getKerningValue( prevGlyph, glyph ) * scale : 0;

	function measureLine( line ) {
		let width = 0;
		let prevGlyph = null;
		for ( const ch of line ) {
			const glyph = font.charToGlyph( ch );
			width += kernBetween( prevGlyph, glyph ) + advanceOf( glyph ) + letterSpacing;
			prevGlyph = glyph;
		}
		return line.length ? width - letterSpacing : 0;
	}

	function wrapParagraph( paragraph ) {
		if ( ! maxWidth || maxWidth <= 0 ) return [ paragraph ];
		const lines = [];
		if ( wordWrap ) {
			const words = paragraph.split( ' ' );
			let current = '';
			words.forEach( ( word ) => {
				const trial = current ? current + ' ' + word : word;
				if ( current && measureLine( trial ) > maxWidth ) {
					lines.push( current );
					current = word;
				} else {
					current = trial;
				}
			} );
			lines.push( current );
		} else {
			// No word-wrap: hard-break at whatever character crosses maxWidth.
			let current = '';
			for ( const ch of paragraph ) {
				const trial = current + ch;
				if ( current && measureLine( trial ) > maxWidth ) {
					lines.push( current );
					current = ch;
				} else {
					current = trial;
				}
			}
			lines.push( current );
		}
		return lines;
	}

	const lines = text.split( '\n' ).flatMap( wrapParagraph );
	const lineWidths = lines.map( measureLine );
	const blockWidth = maxWidth > 0 ? maxWidth : Math.max( 0, ...lineWidths );
	const lineHeightPx = ( font.ascender - font.descender ) * scale * lineHeight;
	const alignFactor = align === 'center' ? 0.5 : align === 'right' ? 1 : 0;

	const shapes = [];
	lines.forEach( ( line, lineIndex ) => {
		let x = ( blockWidth - lineWidths[ lineIndex ] ) * alignFactor;
		const y = - lineIndex * lineHeightPx;
		let prevGlyph = null;
		for ( const ch of line ) {
			const glyph = font.charToGlyph( ch );
			x += kernBetween( prevGlyph, glyph );
			if ( ch !== ' ' && glyph.path && glyph.path.commands.length ) {
				// glyph.path commands are in raw font units with Y pointing UP - the same
				// convention THREE.Shape uses. Scale/translate them manually instead of
				// glyph.getPath( x, y, size ), which bakes in a 2D-canvas-style Y-DOWN
				// flip ( y - glyphY * scale ) and renders every glyph upside down.
				const shapePath = new THREE.ShapePath();
				const tx = ( vx ) => x + vx * scale;
				const ty = ( vy ) => y + vy * scale;
				glyph.path.commands.forEach( ( cmd ) => {
					switch ( cmd.type ) {
						case 'M': shapePath.moveTo( tx( cmd.x ), ty( cmd.y ) ); break;
						case 'L': shapePath.lineTo( tx( cmd.x ), ty( cmd.y ) ); break;
						case 'Q': shapePath.quadraticCurveTo( tx( cmd.x1 ), ty( cmd.y1 ), tx( cmd.x ), ty( cmd.y ) ); break;
						case 'C': shapePath.bezierCurveTo( tx( cmd.x1 ), ty( cmd.y1 ), tx( cmd.x2 ), ty( cmd.y2 ), tx( cmd.x ), ty( cmd.y ) ); break;
						case 'Z': shapePath.currentPath.autoClose = true; break;
					}
				} );
				shapes.push( ...shapePath.toShapes( false ) );
			}
			x += advanceOf( glyph ) + letterSpacing;
			prevGlyph = glyph;
		}
	} );

	return shapes;
}

export const ExtrudeMeshFromFont = ( font, text, options = {} ) => {

	// Single sanitization point - every numeric/boolean field is coerced here once,
	// then both layoutShapes() and ExtrudeGeometry() below consume the clean values.
	const size = toNumber( options.size, 1 );
	const depth = toNumber( options.depth, 0.2 );
	const bevelEnabled = toBool( options.bevelEnabled, false );
	const align = options.align === 'center' || options.align === 'right' ? options.align : 'left';
	const maxWidth = toNumber( options.maxWidth, 0 );
	const wordWrap = toBool( options.wordWrap, true );
	const letterSpacing = toNumber( options.letterSpacing, 0 );
	const lineHeight = toNumber( options.lineHeight, 1.2 );
	const kerning = toBool( options.kerning, true );
	const color = options.color || 0x222222;

	const shapes = layoutShapes( font, text || '', {
		size, align, maxWidth, wordWrap, letterSpacing, lineHeight, kerning,
	} );

	const geometry = shapes.length
		? new THREE.ExtrudeGeometry( shapes, {
			depth,
			bevelEnabled,
			bevelThickness: 0.02,
			bevelSize: 0.01,
			curveSegments: 6,
		} )
		: new THREE.BufferGeometry();

	geometry.computeBoundingBox();
	geometry.center();

	const material = new THREE.MeshBasicMaterial( { color, side: THREE.DoubleSide } );
	const mesh = new THREE.Mesh( geometry, material );

	const returnGroup = new THREE.Group();
	returnGroup.add( mesh );
	return returnGroup;
};
