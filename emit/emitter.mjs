/**
 * Emitter — Capture IR to Elementor clipboard JSON.
 *
 * Applies the three-rung ladder from docs/IR-SCHEMA.md:
 *   1. native Elementor control, where the registry has a verified mapping
 *   2. bridge-widget control  (not yet built — reserved)
 *   3. scoped CSS, emitted as a stylesheet keyed by generated class names
 *
 * Anything reaching rung 3 is reported, never silently dropped.
 *
 * Every control name below was read out of data/controls.json rather than
 * recalled — inventing a control name produces JSON that imports cleanly and
 * then does nothing, which is the worst possible failure mode.
 */

import { collapse } from './collapse.mjs';

/* ------------------------------------------------------------------ *
 * Verified control map                                                *
 * ------------------------------------------------------------------ */

const DIM = 'dimensions';
const HEX = 'hex';
const SLIDER = 'slider';
const STR = 'string';

// Keys are the CSS property as written in the *source*; `control` is the
// Elementor setting it lands in. Container emits most of these through CSS
// custom properties (`--width`), but nobody authors those — the registry lookup
// names the control, the source names the key.
const CONTAINER = {
	'padding': { control: 'padding', shape: DIM },
	'margin': { control: 'margin', shape: DIM },
	// container.php:435 gates `width` behind `content_width: full`, which
	// defaults to `boxed`. Writing the width alone is accepted and then ignored.
	'width': { control: 'width', shape: SLIDER, needs: { content_width: 'full' } },
	// Recorded on the selection root, standing in for the layout container the
	// section no longer has. Elementor imposes it through the same control.
	'max-width': { control: 'width', shape: SLIDER, needs: { content_width: 'full' } },
	'min-height': { control: 'min_height', shape: SLIDER },
	'border-radius': { control: 'border_radius', shape: DIM },
	'background-color': { control: 'background_color', shape: HEX, needs: { background_background: 'classic' } },
	'box-shadow': { control: 'box_shadow_box_shadow', shape: 'box_shadow' },
	'flex-direction': { control: 'flex_direction', shape: STR },
	'justify-content': { control: 'flex_justify_content', shape: STR },
	'align-items': { control: 'flex_align_items', shape: STR },
	'gap': { control: 'flex_gap', shape: 'gap' },
};

const HEADING = {
	'color': { control: 'title_color', shape: HEX },
	'text-align': { control: 'align', shape: STR },
	'font-size': { control: 'typography_font_size', shape: SLIDER, group: 'typography' },
	'font-weight': { control: 'typography_font_weight', shape: STR, group: 'typography' },
	'font-family': { control: 'typography_font_family', shape: 'family', group: 'typography' },
	'line-height': { control: 'typography_line_height', shape: SLIDER, group: 'typography' },
	'letter-spacing': { control: 'typography_letter_spacing', shape: SLIDER, group: 'typography' },
	'text-transform': { control: 'typography_text_transform', shape: STR, group: 'typography' },
};

// The text editor shares the heading's typography group but not its colour.
// Its control is `text_color`; written as the heading's `title_color` the value
// is stored without complaint and never rendered, so white body text on a
// black card came out in the theme's dark grey and could not be read.
const TEXT_EDITOR = { ...HEADING, 'color': { control: 'text_color', shape: HEX } };

const IMAGE = {
	'width': { control: 'width', shape: SLIDER },
	'height': { control: 'height', shape: SLIDER },
	'border-radius': { control: 'image_border_radius', shape: DIM },
	// image.php:383 gates `object-fit` behind `height[size]!`. Without a height
	// the value is accepted and ignored, and the image renders stretched.
	'object-fit': { control: 'object-fit', shape: STR, requires: 'height' },
};

// Button controls live in the shared Button_Trait, not in button.php.
const BUTTON = {
	'background-color': { control: 'background_color', shape: HEX, needs: { background_background: 'classic' } },
	'color': { control: 'button_text_color', shape: HEX },
	'border-radius': { control: 'border_radius', shape: DIM },
	'padding': { control: 'text_padding', shape: DIM },
	'font-size': { control: 'typography_font_size', shape: SLIDER, group: 'typography' },
};

// Advanced-tab controls available on every widget.
const UNIVERSAL = {
	'padding': { control: '_padding', shape: DIM },
	// A widget's own margin, and the only way to state one that holds. Elementor
	// zeroes the gap between a container's children with `.e-con > .elementor-
	// widget { margin-block-end: 0 }` — two classes, and a logical property, so
	// a plain `margin-bottom` in the fallback sheet loses to it and every
	// heading sits flush against the paragraph under it.
	'margin': { control: '_margin', shape: DIM },
	'border-radius': { control: '_border_radius', shape: DIM },
	'box-shadow': { control: '_box_shadow_box_shadow', shape: 'box_shadow' },
	'z-index': { control: '_z_index', shape: 'number' },
};

// The icon widget sizes its glyph through font-size, not width or height.
const ICON = {
	'font-size': { control: 'size', shape: SLIDER },
	'color': { control: 'primary_color', shape: HEX },
};

const MAPS = {
	container: CONTAINER,
	icon: ICON,
	heading: HEADING,
	image: IMAGE,
	button: BUTTON,
	'text-editor': TEXT_EDITOR,
};

/**
 * Controls added by the Design Bridge plugin, available on every element.
 * These cover the properties Elementor itself has no control for.
 */
const BRIDGE = {
	'transition-duration': { control: 'dbr_transition_duration', shape: SLIDER },
	'transition-property': { control: 'dbr_transition_property', shape: STR },
	'transition-timing-function': { control: 'dbr_transition_timing', shape: STR },
};

const BRIDGE_TRANSFORM = {
	tx: 'dbr_translate_x',
	ty: 'dbr_translate_y',
	scale: 'dbr_scale',
	rotate: 'dbr_rotate',
};

/**
 * Descendant-hover controls: written on the ancestor that owns the `:hover`,
 * applying to any child carrying the `dbr-target` class.
 */
const BRIDGE_DESC = {
	'bottom': { control: 'dbr_desc_bottom', shape: SLIDER },
	'top': { control: 'dbr_desc_top', shape: SLIDER },
	'left': { control: 'dbr_desc_left', shape: SLIDER },
	'right': { control: 'dbr_desc_right', shape: SLIDER },
	'opacity': { control: 'dbr_desc_opacity', shape: 'number' },
};

const BRIDGE_DESC_TRANSFORM = {
	tx: 'dbr_desc_translate_x',
	ty: 'dbr_desc_translate_y',
	scale: 'dbr_desc_scale',
	rotate: 'dbr_desc_rotate',
};

const TARGET_CLASS = 'dbr-target';

/**
 * FontAwesome class prefixes to the icon libraries Elementor ships.
 *
 * `fa-light`, `fa-thin` and `fa-duotone` are FontAwesome *Pro* weights. The
 * free set Elementor bundles has no glyphs for them, so an icon copied from a
 * site with a Pro licence renders as nothing at all. Substituting solid keeps
 * the icon visible; the substitution is reported rather than made quietly,
 * since it is a visible change to the design.
 */
const FA_LIBRARY = {
	'fas': 'fa-solid', 'fa-solid': 'fa-solid',
	'far': 'fa-regular', 'fa-regular': 'fa-regular',
	'fab': 'fa-brands', 'fa-brands': 'fa-brands',
};

const FA_PRO = {
	'fal': 'fa-light', 'fa-light': 'fa-light',
	'fat': 'fa-thin', 'fa-thin': 'fa-thin',
	'fad': 'fa-duotone', 'fa-duotone': 'fa-duotone',
};

const FA_PREFIX = { 'fa-solid': 'fas', 'fa-regular': 'far', 'fa-brands': 'fab' };

/**
 * FontAwesome 6 renamed several glyphs. A target site running FA5, or FA6 with
 * only part of the set, has no rule for the new name and the icon renders as an
 * empty box. The older name exists in every version.
 */
const FA6_ALIASES = {
	'fa-arrow-right-long': 'fa-long-arrow-right',
	'fa-arrow-left-long': 'fa-long-arrow-left',
	'fa-arrow-up-long': 'fa-long-arrow-up',
	'fa-arrow-down-long': 'fa-long-arrow-down',
	'fa-xmark': 'fa-times',
	'fa-bars-staggered': 'fa-bars',
};

/**
 * Inline shapes for the icons a converted section actually uses.
 *
 * An icon font only renders if the *target* site loads that font. Sites often
 * do not: the one under test resolves `.fas` to "Font Awesome 6 Pro" and loads
 * no stylesheet at all, so every icon renders as an empty box whatever it is
 * named. A drawn shape carries no such dependency, and it also covers the Pro
 * weights (`fa-light`, `fa-thin`) that no free icon set contains.
 *
 * `currentColor` keeps the icon inheriting its colour, as the font did.
 */
const ICON_SVG = {
	'fa-arrow-right-long': 'M2 12h20M15 5l7 7-7 7',
	'fa-long-arrow-right': 'M2 12h20M15 5l7 7-7 7',
	'fa-arrow-right': 'M4 12h16M13 5l7 7-7 7',
	'fa-arrow-left-long': 'M22 12H2M9 5l-7 7 7 7',
	'fa-long-arrow-left': 'M22 12H2M9 5l-7 7 7 7',
	'fa-arrow-left': 'M20 12H4M11 5l-7 7 7 7',
	'fa-arrow-up': 'M12 20V4M5 11l7-7 7 7',
	'fa-arrow-down': 'M12 4v16M5 13l7 7 7-7',
	'fa-angle-right': 'M9 5l7 7-7 7',
	'fa-angle-left': 'M15 5l-7 7 7 7',
	'fa-chevron-right': 'M9 5l7 7-7 7',
	'fa-chevron-left': 'M15 5l-7 7 7 7',
	'fa-plus': 'M12 4v16M4 12h16',
	'fa-minus': 'M4 12h16',
	'fa-check': 'M4 12l5 5L20 6',
	'fa-xmark': 'M5 5l14 14M19 5L5 19',
	'fa-times': 'M5 5l14 14M19 5L5 19',
};

/**
 * Draw the icon inline, so it does not depend on the target site's fonts.
 * Returns null when the glyph has no shape here.
 */
function iconSvg(node, report) {
	// The source already drew it. An inline `<svg>` needs no font, no mapping
	// and no nearest equivalent — it only has to be carried across. Without
	// this the icon widget hunts for a FontAwesome class it will never find and
	// reports the artwork as unsupported.
	if (node.content?.svg) {
		report.notes.push(`${node.id}: inline SVG carried across as drawn`);
		// An `<svg>` with a viewBox and no size stretches to whatever box it
		// lands in, and Elementor's html widget is not the box it was drawn in:
		// four round icons came out as tall ellipses. The size it was drawn at
		// is the one thing that settles it.
		const box = node.geometry;
		if (box && box.w > 0 && box.h > 0 && !/<svg[^>]*\swidth=/.test(node.content.svg)) {
			return node.content.svg.replace(
				/<svg\b/,
				`<svg width="${Math.round(box.w)}" height="${Math.round(box.h)}"`
			);
		}
		return node.content.svg;
	}

	const classes = node.content?.classes || [];
	const glyph = classes.find((c) => ICON_SVG[c]);
	if (!glyph) return null;

	const base = node.layers.find((l) => l.state === 'base' && l.target === 'self');
	const size = parseLength(base?.props?.['font-size'] || '16px');
	const px = size ? Math.round(size.size) : 16;
	const stroke = px <= 20 ? 2 : 1.6;

	report.notes.push(`${node.id}: ${glyph} drawn inline; the target site's icon font is not required`);

	return `<svg width="${px}" height="${px}" viewBox="0 0 24 24" fill="none" ` +
		`stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" ` +
		`stroke-linejoin="round" aria-hidden="true" focusable="false" ` +
		`style="display:inline-block;vertical-align:middle">` +
		`<path d="${ICON_SVG[glyph]}"/></svg>`;
}

/**
 * Turn a source icon's classes into Elementor's `selected_icon` value.
 * Returns null when there is no FontAwesome glyph to map.
 */
function iconSetting(node, report) {
	const classes = node.content?.classes || [];
	if (!classes.length) return null;

	const glyph = classes.find((c) => /^fa-/.test(c) && !FA_LIBRARY[c] && !FA_PRO[c]);
	if (!glyph) return null;

	let library = null;
	for (const c of classes) {
		if (FA_LIBRARY[c]) { library = FA_LIBRARY[c]; break; }
		if (FA_PRO[c]) {
			library = 'fa-solid';
			report.notes.push(
				`${node.id}: ${FA_PRO[c]} is a FontAwesome Pro weight with no free glyph; using solid`
			);
			break;
		}
	}

	if (!library) library = 'fa-solid';

	let name = glyph;
	if (FA6_ALIASES[glyph]) {
		name = FA6_ALIASES[glyph];
		report.notes.push(`${node.id}: ${glyph} is FontAwesome 6 only; using ${name}`);
	}

	return { value: `${FA_PREFIX[library]} ${name}`, library };
}

/**
 * Configure the bridge carousel from the slider options the page declared.
 *
 * The flag has to land on the node whose *direct children* are the slides.
 * In Swiper markup that is the wrapper, not the outer element the library is
 * initialised on, so a carousel node with a single child defers to it.
 */
function applyCarousel(node, settings, report) {
	const params = node.params || {};
	const breakpoints = params.breakpoints || {};

	// A breakpoint applies from its width upwards, so the value in force at a
	// given width is the widest breakpoint at or below it — not the last one
	// listed. Taking the last gave a carousel written as 3-up at 1200 and 4-up
	// at 1400 four slides at every desktop width.
	//
	// The width that decides the desktop value is the one the design was
	// captured at, because that is the layout being reproduced.
	const perView = (reference, fallback) => {
		let best = null;
		for (const [width, opts] of Object.entries(breakpoints)) {
			const w = Number(width);
			const n = Number(opts?.slidesPerView);
			if (!Number.isFinite(n) || !Number.isFinite(w) || w > reference) continue;
			if (!best || w > best.w) best = { w, n };
		}
		return best ? best.n : fallback;
	};

	// Each band is read at the width where it starts, since that is the width
	// the whole band renders at in the target: the plugin's tablet rule runs
	// from 768 up, so 768 is the value it should carry.
	const mobile = perView(767, 1);
	const tablet = perView(768, 2);
	const desktop = perView(captureWidth, 3);

	Object.assign(settings, {
		dbr_carousel_enable: 'yes',
		dbr_carousel_per_view: desktop,
		dbr_carousel_per_view_tablet: tablet,
		dbr_carousel_per_view_mobile: mobile,
		dbr_carousel_loop: params.loop === false ? '' : 'yes',
		dbr_carousel_arrows: params.navigation === false ? '' : 'yes',
	});

	if (Number.isFinite(Number(params.speed))) settings.dbr_carousel_speed = Number(params.speed);
	if (params.autoplay && Number.isFinite(Number(params.autoplay.delay))) {
		settings.dbr_carousel_autoplay = Number(params.autoplay.delay);
	}

	report.native += 6;
	report.notes.push(
		`${node.id}: carousel enabled — ${desktop}/${tablet}/${mobile} slides per view`
	);
}

/**
 * Find every carousel and decide which node carries its settings.
 */
function planCarousels(root, report) {
	const plan = new Map();

	(function walk(node) {
		if (node.role === 'component' && node.component === 'carousel') {
			if (!bridgeEnabled) {
				report.unsupported.push({
					node: node.id,
					reason: 'carousel — needs Design Bridge; emitted as a plain container',
					detection: node.detection,
				});
			} else {
				const host = carouselHost(node);
				const settings = {};
				applyCarousel(node, settings, report);
				plan.set(host.id, settings);
				if (host !== node) {
					report.notes.push(`${node.id}: slides live under ${host.id}; carousel set there`);
				}
			}
		}
		node.children.forEach(walk);
	})(root);

	return plan;
}

/**
 * The node whose children are the slides.
 *
 * Swiper wraps slides one level down, and that wrapper usually carries no
 * styling of its own, so it survives collapse only because it has siblings or
 * multiple children.
 */
function carouselHost(node) {
	if (node.children.length === 1 && node.children[0].children.length >= 2) {
		return node.children[0];
	}
	return node;
}

/**
 * Decide which ancestor-triggered hover layers the bridge can express.
 *
 * The plugin reaches children through a single marker class, so one ancestor
 * can drive one target group. A second target under the same ancestor keeps
 * its CSS rule rather than silently stealing the first one's controls.
 */
/**
 * Mark an element that holds nothing but inline runs.
 *
 * Such an element has to stay one widget. Splitting a paragraph of "icon,
 * text, icon, text" into a widget per piece cannot be repaired by layout:
 * flex items do not share a line box, so a text run wider than the line takes
 * the whole line and the icon beside it is pushed onto its own. Inline flow is
 * the only thing that puts them on the same line, and that means keeping the
 * markup together.
 */
function planInlineRuns(root) {
	const marked = new Set();

	const visit = (node) => {
		if (allChildrenInline(node)) marked.add(node.id);
		for (const child of node.children || []) visit(child);
	};
	visit(root);

	return marked;
}

function planDescendantHovers(root, report) {
	const claimed = new Map();  // triggerId -> targetNodeId
	const plan = new Map();     // targetNodeId -> { triggerId, settings }

	(function walk(node) {
		for (const layer of node.layers) {
			if (layer.state !== 'hover' || layer.target !== 'self' || layer.media) continue;
			if (!layer.trigger || layer.trigger === 'self') continue;

			const settings = {};
			let mapped = 0;
			let unmapped = 0;

			for (const [prop, value] of Object.entries(layer.props)) {
				const spec = BRIDGE_DESC[prop];
				if (spec) {
					const shaped = spec.shape === SLIDER ? slider(value) : parseFloat(value);
					if (shaped !== null && !Number.isNaN(shaped)) {
						settings[spec.control] = shaped;
						mapped++;
						continue;
					}
				}
				if (prop === 'transform') {
					const parts = parseTransform(value);
					if (parts) {
						for (const [key, control] of Object.entries(BRIDGE_DESC_TRANSFORM)) {
							if (parts[key] === undefined) continue;
							if (key === 'scale') settings[control] = { unit: 'px', size: parts.scale, sizes: [] };
							else if (key === 'rotate') settings[control] = { unit: 'deg', size: parts.rotate, sizes: [] };
							else {
								const l = parseLength(parts[key]);
								if (l) settings[control] = { unit: l.unit, size: l.size, sizes: [] };
							}
							mapped++;
						}
						continue;
					}
				}
				if (!isNoise(prop, value)) unmapped++;
			}

			if (!mapped) continue;

			if (claimed.has(layer.trigger)) {
				report.notes.push(
					`${node.id}: ancestor ${layer.trigger} already drives ${claimed.get(layer.trigger)}; kept as CSS`
				);
				continue;
			}

			claimed.set(layer.trigger, node.id);
			plan.set(node.id, { triggerId: layer.trigger, settings, layer, unmapped });
		}
		node.children.forEach(walk);
	})(root);

	return plan;
}

/**
 * Split an authored transform into the parts the bridge controls expose.
 * Returns null for anything else — skew, 3d, matrix — which must stay as CSS
 * rather than be silently approximated.
 */
function parseTransform(value) {
	if (!value || value === 'none') return null;

	const out = {};
	const fns = value.matchAll(/([a-zA-Z]+)\(([^)]*)\)/g);
	for (const [, fn, argsRaw] of fns) {
		const args = argsRaw.split(',').map((a) => a.trim());
		switch (fn) {
			case 'translateY': out.ty = args[0]; break;
			case 'translateX': out.tx = args[0]; break;
			case 'translate': out.tx = args[0]; if (args[1]) out.ty = args[1]; break;
			case 'scale': out.scale = parseFloat(args[0]); break;
			case 'scaleX': case 'scaleY': out.scale = parseFloat(args[0]); break;
			case 'rotate': case 'rotateZ': out.rotate = parseFloat(args[0]); break;
			default: return null; // matrix, skew, 3d: not representable
		}
	}
	return Object.keys(out).length ? out : null;
}

/** Write transform parts into bridge controls. Returns true when handled. */
function writeTransform(value, settings, suffix, report) {
	const parts = parseTransform(value);
	if (!parts) return false;

	for (const [key, control] of Object.entries(BRIDGE_TRANSFORM)) {
		if (parts[key] === undefined) continue;
		const name = control + suffix;
		if (key === 'scale') settings[name] = { unit: 'px', size: parts.scale, sizes: [] };
		else if (key === 'rotate') settings[name] = { unit: 'deg', size: parts.rotate, sizes: [] };
		else {
			const l = parseLength(parts[key]);
			if (!l) return false;
			settings[name] = { unit: l.unit, size: l.size, sizes: [] };
		}
		report.native++;
	}
	return true;
}

/* ------------------------------------------------------------------ *
 * Value shaping                                                       *
 * ------------------------------------------------------------------ */

// Time and angle units matter as much as lengths: a transition duration of
// "0.3s" that fails to parse leaves dbr_transition_duration unset, and the
// dependent property/easing controls are then hidden by their condition.
// `ms` must precede `s` or it never matches.
const LEN = /^(-?\d*\.?\d+)(px|em|rem|%|vh|vw|ms|s|deg)?$/;

function parseLength(value) {
	const m = LEN.exec(String(value).trim());
	if (!m) return null;
	return { size: parseFloat(m[1]), unit: m[2] || 'px' };
}

function slider(value) {
	const l = parseLength(value);
	if (!l) return null;
	return { unit: l.unit, size: l.size, sizes: [] };
}

/** Build a dimensions object from four longhand sides. */
function dimensions(props, prefix, suffix = '') {
	const side = (s) => {
		const raw = props[`${prefix}-${s}${suffix}`];
		const l = raw != null ? parseLength(raw) : null;
		return l ? { v: String(l.size), u: l.unit } : null;
	};
	const top = side('top');
	const right = side('right');
	const bottom = side('bottom');
	const left = side('left');
	if (!top && !right && !bottom && !left) return null;

	// One unit covers all four sides, so a zero must not be the side that picks
	// it: `margin: 0 3.13%` read its unit off the top and wrote 3.13 *pixels*
	// down each flank. A zero is the same length in any unit; the sides that
	// carry a value are the ones that know which unit is meant.
	const present = [top, right, bottom, left].filter(Boolean);
	const unit = (present.find((s) => parseFloat(s.v) !== 0) || present[0]).u;
	const vals = [top, right, bottom, left].map((x) => (x ? x.v : '0'));
	return {
		unit,
		top: vals[0], right: vals[1], bottom: vals[2], left: vals[3],
		isLinked: vals.every((v) => v === vals[0]),
	};
}

/** border-radius longhands are corner-named, not side-named. */
function radiusDimensions(props) {
	const corner = (c) => {
		const l = props[`border-${c}-radius`] != null ? parseLength(props[`border-${c}-radius`]) : null;
		return l ? String(l.size) : null;
	};
	const tl = corner('top-left'), tr = corner('top-right');
	const br = corner('bottom-right'), bl = corner('bottom-left');
	if (!tl && !tr && !br && !bl) return null;
	const unit = parseLength(props['border-top-left-radius'] || '0px')?.unit || 'px';
	const vals = [tl || '0', tr || '0', br || '0', bl || '0'];
	return { unit, top: vals[0], right: vals[1], bottom: vals[2], left: vals[3], isLinked: vals.every((v) => v === vals[0]) };
}

/**
 * Elementor stores a shadow as parts, not a CSS string.
 * Verified shape: { horizontal, vertical, blur, spread, color }
 * Computed style writes the colour first: "rgba(0,0,0,.1) 0px 8px 16px 0px".
 */
function boxShadow(value) {
	if (!value || value === 'none') return null;
	if (value.includes(',') && /\)\s*[\d-]/.test(value) === false) return null; // multiple shadows: keep as CSS

	const colorMatch = /(rgba?\([^)]*\)|#[0-9a-f]{3,8})/i.exec(value);
	const color = colorMatch ? colorMatch[1] : 'rgba(0,0,0,0.5)';
	const nums = value.replace(color, '').match(/-?\d*\.?\d+px/g) || [];
	if (nums.length < 2) return null;

	const n = (i) => (nums[i] === undefined ? 0 : parseFloat(nums[i]));
	return { horizontal: n(0), vertical: n(1), blur: n(2), spread: n(3), color };
}

/** Border is three separate controls: style, width dimensions, colour. */
function borderSettings(props, prefix = '') {
	const out = {};
	const style = props['border-top-style'] || props['border-style'];
	if (style && style !== 'none') out[`${prefix}border_border`] = style;

	const width = dimensions(props, 'border', '-width');
	if (width && !['0', '0px'].includes(width.top)) out[`${prefix}border_width`] = width;

	const color = props['border-top-color'] || props['border-color'];
	if (color && !isTransparent(color)) out[`${prefix}border_color`] = rgbToHex(color);

	return Object.keys(out).length ? out : null;
}

/**
 * Elementor addresses breakpoints by control-name suffix, verified against
 * authored templates: `width_mobile`, `typography_font_size_mobile`.
 * Defaults are mobile <= 767 and tablet <= 1024.
 */
function breakpointSuffix(media) {
	if (!media) return '';
	if (media.max_width !== undefined) {
		if (media.max_width <= 767) return '_mobile';
		// Elementor's tablet ends at 1024, but a source's does not have to: 1199
		// is the common Bootstrap edge. Such a rule covers tablet and phone, so
		// it lands on tablet and cascades down. It starts applying later than it
		// did in the source — at 1024 rather than 1199 — which is a bounded
		// error, and far better than dropping the rule, which is what happened
		// before: the heading kept its desktop size on a phone.
		return '_tablet';
	}
	return null; // min-width rules describe desktop, already the base
}

function isTransparent(color) {
	return !color || color === 'transparent' || /rgba\([^)]*,\s*0\s*\)$/.test(color);
}

function rgbToHex(color) {
	const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,/\s]+([\d.]+))?/.exec(color || '');
	if (!m) return color && color.startsWith('#') ? color : null;
	const [r, g, b] = [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0'));
	const a = m[4] === undefined ? 1 : parseFloat(m[4]);
	// Elementor accepts 8-digit hex for alpha.
	const alpha = a >= 1 ? '' : Math.round(a * 255).toString(16).padStart(2, '0');
	return `#${r}${g}${b}${alpha}`;
}

/* ------------------------------------------------------------------ *
 * Emit                                                                *
 * ------------------------------------------------------------------ */

let seq = 0;
// Elementor keys the CSS it generates from its controls on the element id, so
// two conversions numbering from 1 style each other's elements the moment they
// share a page — which is the normal case, since a page is built from several
// sections. Seeding from the conversion's own hash keeps the ids apart while
// leaving them stable, so a re-push replaces a section rather than duplicating
// it.
let idBase = 0;
const nextId = () => ((idBase + ++seq) >>> 0).toString(16).padStart(7, '0').slice(-7);

let CLASS_PREFIX = 'h2e';

/**
 * Class names must be unique per conversion.
 *
 * Sequential names alone (h2e-n002) collide across sections: a stylesheet from
 * an earlier conversion still installed on the site will style an unrelated
 * element in a later one. A short digest of the source keeps them apart.
 */
function conversionHash(ir) {
	// The test harness serves from an ephemeral port, so the origin is not
	// stable between runs. Seed from the path and selector, which are.
	let path = ir?.meta?.source_url || '';
	try {
		path = new URL(path).pathname;
	} catch { /* not a URL: use as-is */ }
	const seed = `${path}|${ir?.meta?.selection || ''}`;
	let h = 0x811c9dc5;
	for (let i = 0; i < seed.length; i++) {
		h ^= seed.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return h;
}

function conversionPrefix(ir) {
	return 'h2e' + conversionHash(ir).toString(36).slice(0, 4);
}

export function emit(ir, options = {}) {
	seq = 0;
	initials = ir.initials || {};
	tokens = ir.tokens || {};
	CLASS_PREFIX = options.prefix || conversionPrefix(ir);
	// Keep the low bits clear of the sequence so ids stay inside 7 hex digits.
	idBase = (conversionHash(ir) % 0xf00000) + 0x100000;
	// Bridge controls need the Design Bridge plugin installed on the target.
	bridgeEnabled = options.bridge !== false;
	const report = { native: 0, css: 0, collapsed: 0, unsupported: [], notes: [] };
	const cssRules = [];

	// Source markup nests far deeper than Elementor needs; drop the wrappers
	// that carry no design before anything is written.
	const { root, removed, emptied } = options.collapse === false
		? { root: ir.root, removed: 0, emptied: 0 }
		: collapse(ir);
	report.collapsed = removed + emptied;
	collapseMargins(root, report);

	// Each node's parent width, for decisions that depend on whether a child
	// filled the space it was given.
	(function stamp(node) {
		for (const child of node.children || []) {
			child.__parentWidth = node.geometry?.w;
			stamp(child);
		}
	})(root);

	// Ancestor-triggered hover: the controls live on the ancestor, the marker
	// class on the child, so both ends must be known before either is written.
	descendantPlan = bridgeEnabled ? planDescendantHovers(root, report) : new Map();
	captureWidth = Number(ir.meta?.viewport?.width) || 1280;
	carouselPlan = planCarousels(root, report);
	centredBoxes = new Set();
	marginSizes = planMarginSizing(root, centredBoxes);
	inlineRunPlan = planInlineRuns(root);

	const elements = [convertNode(root, ir, report, cssRules, options)];

	// An `animation-name` naming a keyframe set that was never emitted is a
	// declaration the browser accepts and ignores. The rules go in front of
	// the selectors that use them, and only the ones actually referenced.
	const keyframes = emitKeyframes(ir, cssRules, report);
	reportUnloadedFonts(ir, report);

	// Ancestor-triggered hover only survives because the IR carries `trigger`;
	// it becomes a descendant rule scoped to the triggering node's class.
	const stylesheet = [...keyframes, ...cssRules].join('\n');

	return {
		clipboard: { type: 'elementor', siteurl: options.siteurl || '', elements },
		stylesheet,
		report,
	};
}

/**
 * Write the keyframe sets the emitted rules refer to.
 *
 * A conversion that emits `animation-name: ripple3` and no `@keyframes ripple3`
 * produces a declaration the browser accepts and ignores — the ripple simply
 * never happens, and nothing says so.
 */
function emitKeyframes(ir, cssRules, report) {
	const defined = ir.animations || {};
	const used = new Set();

	for (const text of cssRules) {
		for (const match of String(text).matchAll(/animation-name:\s*([^;]+);/g)) {
			for (const name of match[1].split(',')) used.add(name.trim());
		}
	}

	const out = [];

	for (const name of used) {
		if (name === 'none') continue;

		const set = defined[name];
		if (!set?.stops?.length) {
			// Named by a stylesheet the page would not let us read.
			report.unsupported.push({
				node: name,
				reason: 'keyframes not readable; the animation will not run',
			});
			continue;
		}

		const stops = set.stops
			.map((stop) => {
				const body = Object.entries(stop.props)
					.map(([prop, value]) => `\t\t${prop}: ${resolveVars(value)};`)
					.join('\n');
				return `\t${stop.offset}% {\n${body}\n\t}`;
			})
			.join('\n');

		out.push(`@keyframes ${name} {\n${stops}\n}`);
		report.css += set.stops.length;
	}

	return out;
}

/** Families the browser resolves without a web font being loaded. */
const GENERIC_FAMILIES = new Set([
	'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui',
	'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'inherit', 'initial',
]);

/**
 * Name the fonts the source page asks for but never loads.
 *
 * Such a declaration renders in whatever the visitor's machine supplies, which
 * differs from machine to machine and from the target site — one that does
 * load the font renders the same declaration in different metrics, so a
 * heading wraps to two lines on one and one line on the other. That reads as a
 * conversion fault, and it is worth knowing it is not.
 */
function reportUnloadedFonts(ir, report) {
	const loaded = new Set((ir.meta?.webfonts || []).map((f) => f.replace(/["']/g, '').toLowerCase()));
	const asked = new Set();

	const visit = (node) => {
		for (const layer of node.layers || []) {
			const family = layer.props?.['font-family'];
			if (!family) continue;
			const first = String(family).split(',')[0].replace(/["']/g, '').trim();
			if (first && !GENERIC_FAMILIES.has(first.toLowerCase())) asked.add(first);
		}
		for (const child of node.children || []) visit(child);
	};
	visit(ir.root);

	const missing = [...asked].filter((f) => !loaded.has(f.toLowerCase()));
	if (!missing.length) return;

	report.notes.push(
		`the source page does not load ${missing.join(', ')}; it renders with whatever the ` +
			'visitor has, so a target site that does load it will space the text differently'
	);
}

/**
 * Elementor's native accordion, built from the pairs the capture found.
 *
 * A converted section cannot carry behaviour: CSS has no way to express "this
 * opens when that is clicked", and shipping a script alongside every section is
 * not something a page should have to carry. The widget already knows how to
 * open and close, so the conversion supplies the content and lets it.
 *
 * The shape is a repeater of titles beside one child container per item, paired
 * by position. Nothing else pairs them, so a missing container silently shifts
 * every answer onto the wrong question.
 */
function accordionWidget(node, settings, ir, report, cssRules, options) {
	const items = [];
	const panels = [];

	for (const item of node.children) {
		const panel = item.children[item.children.length - 1];
		const title = (node.params?.items?.[items.length]?.title || '').trim();

		items.push({ item_title: title, element_css_id: '', _id: nextId() });

		// The panel's own children become the item's content. The panel itself
		// is not kept: it carries the source's `display: none`, which would
		// hide the answer the widget just opened.
		panels.push({
			id: nextId(),
			elType: 'container',
			isInner: true,
			settings: { content_width: 'full' },
			elements: (panel?.children || []).map((c) => convertNode(c, ir, report, cssRules, options)),
		});
	}

	// The widget opens its first item by default; the source had every panel
	// closed, which is how the detector recognised it in the first place.
	const style = accordionStyle(node, report);

	report.notes.push(`${node.id}: ${items.length} items as Elementor's accordion widget`);

	return {
		id: nextId(),
		elType: 'widget',
		widgetType: 'nested-accordion',
		settings: { ...settings, ...style, items, default_state: 'all_collapsed' },
		elements: panels,
	};
}

/**
 * Dress the accordion widget the way the source dressed its items.
 *
 * The item, header and panel elements are gone — the widget builds its own —
 * so whatever they were styled with has to be read off them before they are
 * dropped and written onto the widget's controls instead. Without this the
 * section works but wears Elementor's default skin, which is not the design
 * anyone asked to convert.
 *
 * Every control name below was read out of the widget's own source.
 */
function accordionStyle(node, report) {
	const first = node.children[0];
	if (!first) return {};

	const item = baseLayerOf(first)?.props || {};
	const header = baseLayerOf(first.children[0])?.props || {};
	const panel = baseLayerOf(first.children[first.children.length - 1])?.props || {};
	const own = baseLayerOf(node)?.props || {};

	const out = {};
	const write = (key, value) => {
		if (value === null || value === undefined) return;
		out[key] = value;
		report.native++;
	};

	// Elementor puts its indicator before the title; the source often puts it
	// after, at the far end of the row.
	const shape = node.params?.items?.[0] || {};
	if (shape.markerAtEnd) write('accordion_item_title_icon_position', 'end');
	// A header that spreads its title and marker to opposite edges is the
	// widget's `stretch`; without it the marker sits against the text and a
	// short question leaves it stranded mid-row.
	if (shape.markerSpread) write('accordion_item_title_position_horizontal', 'stretch');

	// The item's own box.
	write('accordion_padding', dimensions(header, 'padding'));
	write('accordion_border_radius', radiusDimensions(item));

	if (!isTransparent(item['background-color'])) {
		write('accordion_background_normal_background', 'classic');
		write('accordion_background_normal_color', rgbToHex(item['background-color']));
	}

	// The border group here is named `accordion_border_normal`, so its fields
	// are `_border`, `_width`, `_color` — not the `border_border` shape the
	// container's own group uses. A border with no colour is not a border: the
	// source draws a transparent one to reserve the space, and passing the
	// width alone would have Elementor paint its default colour into it.
	const border = borderSettings(item);
	if (border && border.border_color) {
		write('accordion_border_normal_border', border.border_border || 'solid');
		if (border.border_width) write('accordion_border_normal_width', border.border_width);
		write('accordion_border_normal_color', border.border_color);
	}

	// Items are spaced either by a gap on the parent or by a margin on each
	// item. The widget has one control for it, so whichever the source used has
	// to end up there — a margin on the item is lost, since the item is gone.
	const gap = parseLength(own['row-gap'] || own.gap || '') || parseLength(item['margin-bottom'] || '');
	if (gap && gap.size > 0) {
		write('accordion_item_title_space_between', { unit: gap.unit, size: gap.size, sizes: [] });
	}

	// The header's text.
	if (!isTransparent(header.color)) write('normal_title_color', rgbToHex(header.color));

	const size = parseLength(header['font-size'] || '');
	if (size) {
		write('title_typography_typography', 'custom');
		write('title_typography_font_size', { unit: size.unit, size: size.size, sizes: [] });
		if (header['font-weight']) write('title_typography_font_weight', String(header['font-weight']));
		if (header['font-family']) {
			write('title_typography_font_family', String(header['font-family']).split(',')[0].replace(/["']/g, '').trim());
		}
	}

	// The panel behind the answer.
	if (!isTransparent(panel['background-color'])) {
		write('content_background_background', 'classic');
		write('content_background_color', rgbToHex(panel['background-color']));
	}
	write('content_padding', dimensions(panel, 'padding'));
	write('content_border_radius', radiusDimensions(panel));

	return out;
}

/**
 * Controls Elementor registers with `add_responsive_control`, or whose group
 * marks its fields responsive. Read out of the Elementor source, not recalled.
 */
const RESPONSIVE_CONTROLS = new Set([
	'width', 'height', 'min_height', 'padding', 'margin', 'border_radius',
	'image_border_radius', 'object-fit', 'size', 'text_padding', 'align',
	'content_width', '_padding', '_border_radius', '_z_index', '_element_width',
	'_element_custom_width', '_flex_align_self', '_margin',
	'flex_direction', 'flex_justify_content', 'flex_align_items', 'flex_gap',
	'flex_wrap', 'typography_typography', 'typography_font_size',
	'typography_font_weight', 'typography_font_family', 'typography_line_height',
	'typography_letter_spacing', 'typography_text_transform',
]);

const BREAKPOINTS = ['_tablet', '_mobile'];

/**
 * Write a control, and hold it at the smaller breakpoints too.
 *
 * A value the source sets applies at every width until one of its own media
 * rules says otherwise. Elementor does not work that way: its responsive
 * controls have defaults of their own, and an unset one wins at that
 * breakpoint. A container given `width: 300px` therefore springs to full width
 * on a phone, because Elementor's own mobile default is 100%.
 *
 * Holding the value at every breakpoint restores the cascade. The source's real
 * breakpoint rules are applied afterwards and overwrite these, so a section that
 * genuinely changes on a phone still does.
 */
function pin(settings, control, value) {
	settings[control] = value;
	if (!RESPONSIVE_CONTROLS.has(control)) return;
	for (const suffix of BREAKPOINTS) settings[control + suffix] = value;
}

/** Put a rule inside the breakpoint it belongs to. */
function mediaWrap(text, media) {
	if (!text || !media) return text;
	const condition = [
		media.min_width ? '(min-width: ' + media.min_width + 'px)' : null,
		media.max_width ? '(max-width: ' + media.max_width + 'px)' : null,
	].filter(Boolean).join(' and ');
	return condition ? '@media ' + condition + ' {' + String.fromCharCode(10) + text + String.fromCharCode(10) + '}' : text;
}

/**
 * A list whose every item is an icon beside a line of text.
 *
 * This is what Elementor's own Icon List renders, and half the kits on the
 * market use it. Sent to a text editor the whole list vanishes — a widget
 * takes no children — so the ticks and their labels simply were not there.
 */
function iconListItems(node) {
	const items = [];
	for (const child of node.children || []) {
		if (child.role !== 'text') return null;
		const html = child.content?.html || '';
		const text = (child.content?.text || '').trim();
		if (!text) return null;
		const classes = [...html.matchAll(/class="([^"]*)"/g)]
			.flatMap((m) => m[1].split(/\s+/))
			.filter((c) => /^fa[srlbd]?$|^fa-/.test(c));
		items.push({ text, classes, node: child });
	}
	return items.length ? items : null;
}

function isIconList(node) {
	const items = iconListItems(node);
	return !!items && items.every((i) => i.classes.length);
}

function iconListWidget(node, settings, report) {
	const items = iconListItems(node) || [];
	settings.icon_list = items.map((item, i) => {
		const icon = iconSetting({ id: node.id, content: { classes: item.classes } }, report);
		return {
			_id: (String(node.id).replace(/\W/g, '') + i).slice(-7),
			text: item.text,
			selected_icon: icon || { value: 'fas fa-check', library: 'fa-solid' },
			link: { url: '', is_external: '', nofollow: '', custom_attributes: '' },
		};
	});

	// The icon and the label are styled separately, and neither is styled on
	// the <li>: the item inherits 16px from the page while its icon is 30px
	// green and its text 20px. Both are already written into the markup the
	// capture carried, which is the only place that knows them apart.
	const declared = (html, tagClass) => {
		const tag = new RegExp(`<[a-z]+[^>]*class="[^"]*${tagClass}[^"]*"[^>]*style="([^"]*)"`, 'i');
		const found = tag.exec(html || '');
		if (!found) return {};
		return Object.fromEntries(
			found[1].split(';').map((d) => d.split(':').map((s) => s.trim())).filter((d) => d.length === 2)
		);
	};

	const first = items[0];
	if (first) {
		const icon = declared(first.node.content?.html, 'elementor-icon-list-icon');
		const iconGlyph = declared(first.node.content?.html, 'fa-');
		const label = declared(first.node.content?.html, 'elementor-icon-list-text');

		const iconColor = iconGlyph.color || icon.color;
		if (iconColor && !isTransparent(iconColor)) settings.icon_color = rgbToHex(iconColor);

		const iconSize = parseLength(iconGlyph['font-size'] || icon['font-size'] || '');
		if (iconSize) settings.icon_size = { unit: iconSize.unit, size: iconSize.size, sizes: [] };

		// The label usually declares no colour of its own — it inherits the
		// item's. Leaving it unset hands the list to Elementor's accent colour,
		// which turned every line of body text pink.
		const own = first.node.layers.find((l) => l.state === 'base' && l.target === 'self' && !l.media);
		const textColor = label.color || own?.props?.color;
		if (textColor && !isTransparent(textColor)) settings.text_color = rgbToHex(textColor);
		const textSize = parseLength(label['font-size'] || '');
		const textLead = parseLength(label['line-height'] || '');
		if (textSize || textLead) {
			settings.icon_typography_typography = 'custom';
			if (textSize) settings.icon_typography_font_size = { unit: textSize.unit, size: textSize.size, sizes: [] };
			if (textLead) settings.icon_typography_line_height = { unit: textLead.unit, size: textLead.size, sizes: [] };
		}
	}

	// The gap between items belongs to the widget in the source too, so no rule
	// declares it. What the items were drawn at does say: the space one item
	// leaves before the next one starts.
	const boxes = items.map((i) => i.node.geometry).filter(Boolean);
	if (boxes.length > 1) {
		const spacing = Math.round(boxes[1].y - (boxes[0].y + boxes[0].h));
		if (spacing > 0) settings.space_between = { unit: 'px', size: spacing, sizes: [] };
	}

	report.native += settings.icon_list.length;
}

function widgetFor(node) {
	switch (node.role) {
		case 'text': {
			const len = (node.content?.text || '').length;
			return len > 120 ? 'text-editor' : 'heading';
		}
		case 'media': return 'image';
		case 'link': return looksLikeButton(node) ? 'button' : 'heading';
		case 'icon': return 'icon';
		// A list is only text when its items are. A navigation list whose items
		// are styled links — each a box with its own padding and background —
		// sent to a text editor loses every item, because a widget takes no
		// children. Kept as a container, each item keeps its styling.
		case 'list':
			if ( isIconList( node ) ) return 'icon-list';
			return ( node.children || [] ).every( ( child ) => child.role === 'text' ) ? 'text-editor' : null;
		default: return null; // box / component -> container
	}
}

/**
 * Distinguish a call-to-action from an ordinary text link.
 *
 * Emitting every `<a>` as a Button widget makes plain card titles inherit the
 * theme's button styling — filled, padded and coloured — which is nothing like
 * the source. A link only becomes a button when it is painted like one.
 */
function looksLikeButton(node) {
	const base = node.layers.find((l) => l.state === 'base' && l.target === 'self');
	if (!base) return false;

	const authored = new Set(base.authored || []);
	const p = base.props;

	if (authored.has('background-color') && !isTransparent(p['background-color'])) return true;

	const borderWidth = parseLength(p['border-top-width'] || '0px');
	if (authored.has('border-top-width') && borderWidth && borderWidth.size > 0) return true;

	const padY = parseLength(p['padding-top'] || '0px');
	const display = p.display || '';
	if (padY && padY.size >= 6 && display !== 'inline') return true;

	return false;
}

/**
 * Carry the source's layout direction onto the container.
 *
 * An Elementor container stacks its children in a column by default. A source
 * element whose children flowed inline — a link holding a label beside its
 * arrow — therefore comes out with the label on one line and the icon beneath
 * it, which is both wrong and much taller than the original.
 */
function applyFlowDirection(base, settings, node) {
	const display = String(base?.props?.display || '');
	const inlineLevel = display.startsWith('inline');

	// A boxed container wraps its children in `.e-con-inner`, so a grid laid on
	// the container itself has exactly one grid item and collapses to a single
	// column. A full-width container has no wrapper, and the grid reaches the
	// children it was written for.
	if (display.includes('grid')) {
		settings.content_width = 'full';
	}

	if (!settings.flex_direction) {
		if (display.includes('flex')) {
			const dir = String(base.props['flex-direction'] || 'row');
			settings.flex_direction = dir.startsWith('column') ? 'column' : 'row';
		} else if (inlineLevel || allChildrenInline(node)) {
			// Inline and inline-block elements lay their children out
			// horizontally, and so does a block that holds nothing but inline
			// runs — a paragraph of "icon, text, icon, text" is one flowing
			// line, not one line per piece. A container stacks its children in
			// a column by default, which puts every arrow on a line of its own.
			settings.flex_direction = 'row';
			settings.flex_align_items = 'center';
			if (!inlineLevel) settings.flex_wrap = 'wrap';
		}
	}

	// Everything below describes an inline *box*, so it applies to inline-flex
	// as much as to plain inline. Testing for 'flex' first sent every
	// `inline-flex` button down the other path and skipped all of it.
	if (!inlineLevel) return;

	// An Elementor container fills its parent. An inline element was only as
	// wide as its content, so a button ends up spanning the whole card.
	settings.content_width = 'full';
	settings.width = { unit: 'custom', size: '', sizes: [] };
	settings._element_width = 'initial';
	settings._element_custom_width = { unit: 'px', size: '', sizes: [] };

	// An inline box is placed by the text alignment it inherits, which is how
	// a centred button sits in the middle of a card. A container is a flex
	// item instead, where text-align no longer positions it, so the alignment
	// has to be carried across or every button snaps to the left.
	// The key is `_flex_align_self`, not `flex_align_self`. The container's own
	// flex group aligns its children; this one aligns the container inside its
	// parent, and it belongs to the `_flex` group declared in container.php.
	// The wrong key is stored without complaint and simply never rendered.
	const selfAlign = (value) => {
		const align = String(value || '').trim();
		if (!align) return null;
		return align === 'center' ? 'center' : align === 'right' || align === 'end' ? 'flex-end' : 'flex-start';
	};

	settings._flex_align_self = selfAlign(base.props['text-align']) || 'flex-start';

	// And at each breakpoint the source re-aligns at. A button centred only on
	// a phone reaches Elementor as a flex item whose desktop `flex-start` is
	// pinned across every width, so it stays hard against the left edge no
	// matter what the mobile rule says about text.
	for (const layer of node?.layers || []) {
		if (layer.state !== 'base' || layer.target !== 'self' || !layer.media) continue;
		const suffix = breakpointSuffix(layer.media);
		if (!suffix) continue;
		const value = selfAlign(layer.props['text-align']);
		if (value) settings['_flex_align_self' + suffix] = value;
	}
}

/**
 * Does this element contain inline runs only?
 *
 * Text and inline boxes flow together on one line. Every child has to qualify:
 * a single block child breaks the line anyway, and forcing a row there would
 * put siblings beside each other that the source stacked.
 */
function allChildrenInline(node) {
	const children = node?.children || [];
	if (children.length < 2) return false;

	return children.every((child) => {
		// Only a synthetic run — text lifted out of mixed content — is inline
		// by nature. A real <h3> also classifies as text and is a block, so
		// trusting the role folds a heading and its label into one widget and
		// loses both their sizes.
		if (child.tag === '#text') return true;
		const display = String(baseLayerOf(child)?.props?.display || '');
		return display.startsWith('inline');
	});
}

function baseLayerOf(node) {
	return node.layers.find((l) => l.state === 'base' && l.target === 'self');
}

/**
 * Rebuild an inline run as markup.
 *
 * An icon becomes the shape it stands for rather than a font class, because
 * the target site is not required to load the source's icon font. A text run
 * keeps whatever markup it carried.
 */
function inlineMarkup(node, report) {
	const parts = [];

	for (const child of node.children) {
		if (child.role === 'icon') {
			const svg = iconSvg(child, report);
			if (!svg) return null; // an icon we cannot draw: leave the tree alone
			parts.push(svg);
		} else if (child.role === 'text') {
			parts.push(child.content?.html || child.content?.text || '');
		} else {
			return null;
		}
	}

	const html = parts.filter(Boolean).join(' ').trim();
	if (!html) return null;

	report.notes.push(`${node.id}: kept as one inline run; its pieces share a line box`);
	return html;
}

function convertNode(node, ir, report, cssRules, options) {
	const cls = `${CLASS_PREFIX}-${node.id.replace('_', '')}`;
	let widgetType = widgetFor(node);

	// Decided before styling, because a replaced icon must not contribute its
	// captured rules: the drawn shape stands in for the element entirely.
	const iconShape = widgetType === 'icon' ? iconSvg(node, report) : null;
	const replacedBySvg = !!iconShape;
	if (replacedBySvg) widgetType = 'html';
	const settings = {};

	// An element of inline runs stays one widget, so its pieces keep sharing
	// a line box. Its children are folded into that markup and not converted.
	const inlineRun = !widgetType && inlineRunPlan.has(node.id) ? inlineMarkup(node, report) : null;
	if (inlineRun) widgetType = 'html';

	if (carouselPlan.has(node.id)) {
		Object.assign(settings, carouselPlan.get(node.id));
	}

	const base = baseLayerOf(node);
	if (base && !replacedBySvg) {
		applyLayer(node, base, widgetType, settings, cls, report, cssRules);
	}

	// Breakpoint bookkeeping belongs to this node alone.
	responsiveTouched = {};

	// conditional layers: hover, breakpoints, pseudo-elements
	for (const layer of node.layers) {
		if (layer === base || replacedBySvg) continue;
		// A breakpoint layer can often become a responsive control rather than
		// a @media block, which keeps it editable in the panel.
		if (layer.media && layer.state === 'base' && layer.target === 'self') {
			const remaining = applyResponsive(layer, widgetType, settings, report, base?.props || {});
			if (!remaining) continue;
		}
		applyConditional(node, layer, cls, report, cssRules, settings);
	}

	// content
	if (widgetType === 'heading') {
		settings.title = node.content?.html || node.content?.text || '';
		if (node.tag.match(/^h[1-6]$/)) settings.header_size = node.tag;
	} else if (widgetType === 'text-editor') {
		settings.editor = node.content?.html
			? `<p>${node.content.html}</p>`
			: `<p>${node.content?.text || ''}</p>`;
	} else if (widgetType === 'icon-list') {
		iconListWidget(node, settings, report);
	} else if (widgetType === 'image') {
		const asset = ir.assets[node.asset];
		settings.image = asset?.local_id
			? { id: asset.local_id, url: asset.src }
			: { url: asset?.src || '', id: '' };
		if (node.content?.alt) settings.image_alt = node.content.alt;

		// Elementor's image widget serves the "large" rendition unless told
		// otherwise, which WordPress caps well below a full-width banner. The
		// source served the file itself; a 1280px hero came out 800px wide and
		// boxed in the middle of the page.
		settings.image_size = 'full';

		// An image that spanned its container was sized by that container, not
		// by its own pixels. Without saying so it renders at its natural width
		// and stops short of the edge.
		const box = node.geometry;
		const frame = node.__parentWidth;
		if (box && frame && Math.abs(box.w - frame) <= 2) {
			settings.width = { unit: '%', size: 100, sizes: [] };
		}

		// A percentage height resolves against the nearest ancestor with a
		// definite one. The source's image was a child of the box it filled;
		// after conversion two wrappers stand between them, both `height: auto`,
		// so `height: 100%` quietly becomes `auto` and the photo reverts to its
		// natural proportions. Give the wrappers the height to resolve against.
		const own = node.layers.find((l) => l.state === 'base' && l.target === 'self' && !l.media);
		if (String(own?.props?.height || '').trim().endsWith('%')) {
			push(cssRules, `.${cls}.${cls},\n.${cls}.${cls} > .elementor-widget-container {\n\theight: 100%;\n}`);
			report.css += 2;
		}
	} else if (widgetType === 'button') {
		settings.text = node.content?.text || '';
		if (node.content?.href) settings.link = { url: node.content.href, is_external: node.content.target === '_blank' };
	} else if (widgetType === 'icon') {
		const icon = iconSetting(node, report);
		if (icon) {
			settings.selected_icon = icon;
			settings.view = 'default';
			report.native++;
		} else {
			// An inline SVG or an unrecognised icon font: an empty icon widget
			// would render nothing at all, so say so rather than ship a blank.
			report.unsupported.push({
				node: node.id,
				reason: node.content?.svg ? 'inline SVG icon — no FontAwesome equivalent' : 'unrecognised icon classes',
			});
		}
	} else if (widgetType === 'html' && (iconShape || inlineRun)) {
		settings.html = iconShape || inlineRun;
		report.native++;
	}

	// Containers and widgets name this control differently: container.php uses
	// `css_classes`, common-base.php uses `_css_classes`. Using the widget form
	// on a container is accepted silently and then ignored, so the class never
	// reaches the DOM and every rule scoped to it misses.
	const classKey = widgetType ? '_css_classes' : 'css_classes';

	// And the same split for the stacking order. A container's control is
	// `z_index`; the leading underscore is the widget's. Written the widget way
	// on a container it is stored and ignored, so a decorative shape the source
	// puts behind a card was painted straight over it.
	if (!widgetType && settings._z_index !== undefined) {
		for (const suffix of ['', '_tablet', '_mobile']) {
			const from = '_z_index' + suffix;
			if (settings[from] === undefined) continue;
			settings['z_index' + suffix] = settings[from];
			delete settings[from];
		}
	}
	const classes = [settings[classKey], cls];

	// This node is the target of an ancestor's hover: mark it.
	if (descendantPlan.has(node.id)) classes.push(TARGET_CLASS);

	// This node is the ancestor driving one: give it the controls.
	for (const [targetId, entry] of descendantPlan) {
		if (entry.triggerId !== node.id) continue;
		Object.assign(settings, entry.settings);
		report.native += Object.keys(entry.settings).length;
		report.notes.push(`${node.id} drives ${targetId} on hover via ${TARGET_CLASS}`);
	}

	settings[classKey] = classes.filter(Boolean).join(' ');

	// An accordion becomes Elementor's own accordion widget, which brings the
	// open-and-close behaviour with it. Its children are the panels, paired
	// with the titles by position, so they are converted here rather than in
	// the ordinary child pass.
	if (node.component === 'accordion') {
		return accordionWidget(node, settings, ir, report, cssRules, options);
	}

	const el = {
		id: nextId(),
		settings,
		elements: node.children.map((c) => convertNode(c, ir, report, cssRules, options)),
	};

	if (widgetType) {
		el.elType = 'widget';
		el.widgetType = widgetType;
		el.elements = []; // widgets take no children
		// A widget with children in the source loses them; say so. An inline
		// run is the exception: its children are in the markup, not lost.
		if (node.children.length && !inlineRun && widgetType !== 'icon-list') {
			report.unsupported.push({
				node: node.id,
				reason: `${widgetType} cannot hold ${node.children.length} child node(s)`,
			});
		}
	} else {
		el.elType = 'container';
		el.isInner = true;
		applyFlowDirection(base, settings, node);

		// An Elementor container spaces its children by a default gap taken from
		// the kit, so the gap must always be stated. Forcing zero is wrong where
		// the source used a real gap, so read what the source actually resolved
		// to: `normal` and block layout both mean no gap.
		if (settings.flex_gap === undefined) {
			const rowGap = parseLength(base?.props?.['row-gap'] || '');
			const colGap = parseLength(base?.props?.['column-gap'] || '');
			const row = rowGap ? rowGap.size : 0;
			const col = colGap ? colGap.size : 0;
			settings.flex_gap = {
				size: row,
				row: String(row),
				column: String(col),
				unit: (rowGap || colGap || { unit: 'px' }).unit,
			};
		}
		// Elementor's containers are "boxed" unless told otherwise, which caps
		// their content at 1140px and centres it. Nothing in the source said
		// so: a full-width row came out 1140 wide with 70px of air either side,
		// and its columns shrank to match — which on this kit squeezed a
		// three-line heading onto four. A cap the source really has arrives as
		// its own `max-width`, so saying "full" here loses nothing.
		if (settings.content_width === undefined) settings.content_width = 'full';

		// Elementor gives inner containers 10px padding unless told otherwise.
		if (!('padding' in settings)) {
			settings.padding = { unit: 'px', top: '0', right: '0', bottom: '0', left: '0', isLinked: true };
		}
	}

	return el;
}

/**
 * Rung 1 for the base layer: write what a native control can express, and
 * hand the rest to rung 3.
 */
function applyLayer(node, layer, widgetType, settings, cls, report, cssRules) {
	const map = MAPS[widgetType || 'container'] || {};
	const authored = new Set(layer.authored || Object.keys(layer.props));
	const handled = new Set();
	const props = layer.props;

	const write = (spec, value) => {
		if (value === null || value === undefined) return false;
		pin(settings, spec.control, value);
		if (spec.needs) {
			for (const [key, val] of Object.entries(spec.needs)) pin(settings, key, val);
		}
		if (spec.group === 'typography') pin(settings, 'typography_typography', 'custom');
		report.native++;
		return true;
	};

	// composite properties first, so their longhands are not re-emitted as CSS
	const composite = [
		{ key: 'padding', build: () => dimensions(props, 'padding'), sides: sideNames('padding') },
		{ key: 'margin', build: () => dimensions(props, 'margin'), sides: sideNames('margin') },
		{ key: 'border-radius', build: () => radiusDimensions(props), sides: cornerNames() },
	];

	for (const c of composite) {
		const spec = map[c.key] || UNIVERSAL[c.key];
		if (!spec) continue;
		// A dimensions control holds four values and is built from four
		// longhands, so firing it when one of them was stated writes the other
		// three down as though they had been: a row that states only
		// `max-width: 860px` was handed the 130px of leftover space either side
		// as a real margin, and kept it on a 375px screen. But demanding all
		// four is too strict — a heading that states only its bottom margin
		// would lose the control, and the fallback sheet loses in turn to
		// Elementor's own `margin-block-end: 0`. A side nobody stated and that
		// measures zero contributes nothing either way.
		if (!c.sides.every((side) => authored.has(side) || parseFloat(props[side]) === 0)) continue;

		// A dimensions control holds numbers only. `margin: 0 auto` — the way a
		// section is centred — would be written as zeros, which both loses the
		// centring and blocks the CSS fallback that could have expressed it.
		if (c.sides.some((s) => String(props[s]).trim() === 'auto')) continue;

		if (write(spec, c.build())) c.sides.forEach((s) => handled.add(s));
	}

	// A side margin resizes a box in normal flow. A negative one widens it —
	// the grid row that pulls back its container's gutter is 24px wider than
	// the space it sits in, and its columns line up with the edge because of
	// it. A positive one narrows it, which is how this kit holds a heading to
	// 430px inside a 450px column so it breaks onto four lines.
	//
	// Elementor makes every container a flex item at `width: 100%`, and 100% is
	// measured before the margin. So neither happens: the negative margin only
	// shifts the box, and the positive one pushes it over its parent's edge
	// instead of shrinking it. Both need the width saying out loud.
	if (!widgetType && centredBoxes.has(node.id)) {
		// Auto margins alone make a flex item shrink to its content, which is
		// not what a centred section does — it fills the space its cap allows
		// and centres what is left over. Without the width the container came
		// out 628px wide inside a 768px screen with 70px of air either side,
		// exactly the gaps it had at 1280. The cap is what limits it, so this
		// is only safe where the source states one.
		const centring = { 'margin-left': 'auto', 'margin-right': 'auto' };
		const names = ['margin-left', 'margin-right'];
		if (authored.has('max-width')) {
			// And the cap has to come with it. Elementor keeps a container's cap
			// in its width control, so a bare `width: 100%` here overrode the
			// cap rather than working under it, and the box filled the screen.
			centring.width = '100%';
			centring['max-width'] = props['max-width'];
			names.push('width', 'max-width');
		}
		push(cssRules, rule(`.${cls}.${cls}`, names, centring));
	}

	if (!widgetType && !authored.has('width') && marginSizes.has(node.id)) {
		const net = marginSizes.get(node.id);
		const width = net < 0 ? `calc(100% + ${-net}px)` : `calc(100% - ${net}px)`;
		push(cssRules, rule(`.${cls}.${cls}`, ['width'], { width }));
	}

	// Border is three controls driven by several longhands, so it does not fit
	// the one-property-one-control loop below.
	const borderProps = ['border-top-style', 'border-top-width', 'border-top-color'];
	if (borderProps.some((p) => authored.has(p))) {
		const border = borderSettings(props);
		if (border) {
			Object.assign(settings, border);
			report.native += Object.keys(border).length;
			for (const side of ['top', 'right', 'bottom', 'left']) {
				for (const part of ['style', 'width', 'color']) handled.add(`border-${side}-${part}`);
			}
		}
	}

	// Transform is one property but four controls, so it sits outside the loop.
	if (bridgeEnabled && authored.has('transform') && writeTransform(props.transform, settings, '', report)) {
		handled.add('transform');
	}

	for (const prop of authored) {
		if (handled.has(prop)) continue;
		// Both map to the same control, and `width` is the real constraint:
		// `max-width: 100%` is the reset every grid framework applies, and
		// letting it land last turns a half-width column into a full one.
		if (prop === 'max-width' && authored.has('width')) continue;

		// A cap that binds is a width; a cap that does not is only a cap.
		// `max-width` shares Elementor's `width` control, which is right when
		// the box fills its cap — the usual `max-width: 1140px` on a container
		// 1140px wide. Here the kit caps its rows at 1700px inside a 1280px
		// page, and mapping that to a width made a 1700px box: the row
		// overflowed its container and dragged every column out with it.
		if (prop === 'max-width' && !widgetType) {
			const cap = parseLength(props['max-width'] || '');
			const used = parseLength(props.width || '');
			// Left unhandled, so it leaves as a plain `max-width` in the sheet.
			if (cap && used && cap.unit === 'px' && used.unit === 'px' && Math.abs(cap.size - used.size) > 1) continue;
		}

		const spec = map[prop] || (bridgeEnabled ? BRIDGE[prop] : null) || UNIVERSAL[prop];
		const value = props[prop];
		if (!spec) continue;

		let shaped = null;
		switch (spec.shape) {
			case HEX: shaped = isTransparent(value) ? null : rgbToHex(value); break;
			case SLIDER: shaped = slider(value); break;
			case STR: shaped = value; break;
			case 'family': shaped = String(value).split(',')[0].replace(/["']/g, '').trim(); break;
			case 'number': shaped = /^-?\d+$/.test(value) ? Number(value) : null; break;
			case 'gap': {
				// Verified against an authored kit: the flex gap control stores
				// column and row as strings beside the size, not a `sizes` array.
				const l = parseLength(String(value).split(' ')[0]);
				shaped = l
					? { size: l.size, column: String(l.size), row: String(l.size), unit: l.unit }
					: null;
				break;
			}
			case 'box_shadow': {
				shaped = boxShadow(value);
				// The group needs its type flag set or the value is ignored.
				if (shaped) settings[spec.control.replace(/_box_shadow$/, '_box_shadow_type')] = 'yes';
				break;
			}
			default: shaped = null;
		}

		if (shaped !== null && write(spec, shaped)) handled.add(prop);
	}

	// A control Elementor gates behind another one is accepted and ignored when
	// its gate is unset, so it must not be written alone. Emitting it as CSS
	// instead keeps the appearance correct.
	for (const [prop, spec] of Object.entries(map)) {
		if (!spec.requires) continue;
		if (settings[spec.control] === undefined) continue;
		if (settings[spec.requires] !== undefined) continue;
		delete settings[spec.control];
		report.native--;
		handled.delete(prop);
	}

	// rung 3
	const leftover = [...authored].filter((p) => !handled.has(p) && !isNoise(p, props[p]));

	// A container is block-level: it fills its parent. An inline-level source
	// box shrinks to its content, and no rule declares that width because the
	// display value already implied it. So a button written as `inline-flex`
	// becomes a full-width bar the moment it is expressed as a container.
	// `fit-content` restores the shrink without pinning the measured pixels,
	// so the button still grows with its own text.
	let emitProps = props;
	if (!widgetType && INLINE_LEVEL.has(props.display) && !authored.has('width')) {
		leftover.push('width');
		emitProps = { ...props, width: 'fit-content' };
	}

	if (leftover.length) {
		const text = rule(`.${cls}`, leftover, emitProps, !widgetType);
		push(cssRules, text);
		report.css += countDeclarations(text);
	}

	// The whole subtree relied on inheriting from here, and Elementor ends
	// inheritance at every element it builds.
	inheritDown(node, `.${cls}`, [...authored], props, report, cssRules);
}

/**
 * Write a breakpoint layer into responsive controls where one exists.
 * Returns true if anything is left over and still needs a @media rule.
 */
function applyResponsive(layer, widgetType, settings, report, baseProps = {}) {
	const suffix = breakpointSuffix(layer.media);
	if (suffix === null || suffix === '') return true; // desktop, or unmappable
	// A layer measured at an edge the source chose, not one Elementor knows
	// about. Its width has no control to live in, so it leaves as a media rule.
	if (layer.exact) return true;

	const map = MAPS[widgetType || 'container'] || {};
	const props = layer.props;
	let leftover = false;
	const touched = responsiveTouched;
	const authoredHere = new Set(layer.authored || Object.keys(props));
	const handled = new Set();

	// A breakpoint layer holds only what changed at that width. A four-sided
	// control built from it alone invents a zero for every side that stayed
	// the same, which is how a heading's `margin-top: -12.8px` turned into 0
	// on a phone. The other three sides come from the base underneath.
	const whole = { ...baseProps, ...props };

	// Padding, margin and radius are four longhands driving one control, so
	// they do not fit the one-property-one-control loop below. Without this the
	// desktop value pinned across every breakpoint stays where the source
	// stated a narrower one, and only the fallback sheet disagrees with it.
	for (const [key, sides, build] of [
		['padding', sideNames('padding'), () => dimensions(whole, 'padding')],
		['margin', sideNames('margin'), () => dimensions(whole, 'margin')],
		['border-radius', cornerNames(), () => radiusDimensions(whole)],
	]) {
		const spec = map[key] || UNIVERSAL[key];
		if (!spec || !sides.every((side) => authoredHere.has(side) || parseFloat(whole[side]) === 0)) continue;
		// `margin: 0 auto` centres a box; written as zeros it does neither.
		if (sides.some((s) => String(props[s]).trim() === 'auto')) continue;
		const value = build();
		if (!value) continue;
		settings[spec.control + suffix] = value;
		if (suffix === '_tablet' && !(spec.control + '_mobile' in touched)) {
			settings[spec.control + '_mobile'] = value;
		}
		touched[spec.control + suffix] = true;
		sides.forEach((s) => handled.add(s));
		report.native++;
	}

	// Only what the source stated, exactly as the base layer is read. A layer
	// measured at a narrower width carries a full computed style, and taking
	// every property from it writes used values back as if they were authored —
	// a fluid section recorded as `max-width: 100%` also carries `width: 375px`,
	// and whichever landed last decided the layout.
	for (const prop of layer.authored || Object.keys(props)) {
		if (handled.has(prop)) continue;
		const spec = map[prop];
		if (!spec) {
			if (!isNoise(prop, props[prop])) leftover = true;
			continue;
		}

		let shaped = null;
		if (spec.shape === SLIDER) shaped = slider(props[prop]);
		else if (spec.shape === STR) shaped = props[prop];
		else if (spec.shape === HEX) shaped = isTransparent(props[prop]) ? null : rgbToHex(props[prop]);

		if (shaped === null) {
			// The value leaves as CSS instead. But a wider breakpoint may have
			// written this same control here — see the `_tablet` carry below —
			// and that native setting would fight the CSS. `max-width: none` on
			// a phone shapes into no slider, and left alone the tablet's
			// `width: 960px` went on forcing a 960px box onto a 375px screen.
			// Put the control back to what the desktop stated, which is what
			// this breakpoint would have inherited had the wider one kept quiet.
			const control = spec.control + suffix;
			if (touched[control] === undefined && control in settings) {
				if (spec.control in settings) settings[control] = settings[spec.control];
				else delete settings[control];
				touched[control] = true;
			}
			leftover = true;
			continue;
		}

		settings[spec.control + suffix] = shaped;
		// A rule for the narrower breakpoint applies at the narrower ones too,
		// the same way `max-width: 1024px` also covers a phone.
		if (suffix === '_tablet') {
			const mobile = spec.control + '_mobile';
			if (!(mobile in touched)) settings[mobile] = shaped;
		}
		touched[spec.control + suffix] = true;
		if (spec.group === 'typography') settings.typography_typography = 'custom';
		report.native++;
	}

	return leftover;
}

/** Conditional layers go straight to rung 3 in v1, correctly scoped. */
function applyConditional(node, layer, cls, report, cssRules, settings) {
	const props = layer.props;
	const consumed = new Set();

	// Self-triggered hover maps to the bridge's hover controls. Ancestor-
	// triggered hover cannot: those controls emit `{{WRAPPER}}:hover`, which
	// only ever describes the element hovering itself, so it stays as CSS.
	// Handled by the descendant-hover plan; emitting it again would duplicate.
	const planned = descendantPlan.get(node.id);
	if (planned && planned.layer === layer) return;

	if (bridgeEnabled && settings && layer.state === 'hover' && layer.trigger === 'self' && layer.target === 'self' && !layer.media) {
		if (props.transform && writeTransform(props.transform, settings, '_hover', report)) {
			consumed.add('transform');
		}
	}

	// A state layer holds only what its rule authored, so every declaration in
	// it is a deliberate change. Filtering "noise" values here would discard
	// `bottom: 0` — the endpoint of a slide-in whose resting value is -100%.
	// A pseudo-element that is actually drawn carries the start state of an
	// effect: a sweep rests at `height: 0; opacity: 1` and grows while it fades.
	// Those read as noise and as an initial value, so filtering them leaves a
	// panel that never animates and simply covers what is beneath it.
	//
	// A pseudo-element with no `content` is not drawn at all — every element on
	// the page has a pair from `*::before, *::after { box-sizing: border-box }`
	// — so those keep the ordinary filtering.
	const drawnPseudo = layer.target !== 'self' && props.content && props.content !== 'none';
	const isState = layer.state !== 'base';

	// Only the properties an effect actually animates are exempt. Exempting the
	// whole layer floods the rule with shorthand-expansion residue.
	const ANIMATED = new Set(['height', 'width', 'opacity', 'top', 'right', 'bottom', 'left', 'content']);

	// Pseudo layers carry a full computed style; `authored` is the index into
	// the handful of properties someone actually wrote.
	// A breakpoint layer that exists to take a wider breakpoint's statement back
	// says so with the very values the filter throws away: `margin-left: 0`,
	// `max-width: none`. Read as initials they look like shorthand residue; read
	// against the rule still in force at this width they are the whole point.
	const undoes = new Set(layer.undoes || []);

	const candidates = (layer.authored || Object.keys(props)).filter((p) => !consumed.has(p));
	let names = candidates.filter(
		(p) => isState || undoes.has(p) || (drawnPseudo && ANIMATED.has(p)) || !isNoise(p, props[p])
	);

	// A glyph from an icon font cannot render on a site without that font.
	if (layer.target !== 'self' && isIconGlyph(props)) {
		names = names.filter((p) => p !== 'content' && p !== 'font-family');
		report.notes.push(`${node.id}: dropped an icon-font glyph on ${layer.target}; it has no font to render with`);
	}
	if (!names.length) return;

	// Elementor draws a container's border and overlay with its own
	// `::before`, positioned at the element's corner. A captured pseudo lands
	// on the same element, inherits those offsets, and is then
	// over-constrained: `top` and `height` win and the `bottom` the source
	// wrote is ignored, so a dot placed at the bottom right appears at the top
	// left. The offsets the source left unset have to be said out loud.
	const OFFSETS = ['top', 'right', 'bottom', 'left'];
	let emitProps = props;
	if (layer.target !== 'self' && /absolute|fixed/.test(String(props.position || ''))) {
		const unset = OFFSETS.filter((p) => !names.includes(p));
		if (unset.length && unset.length < OFFSETS.length) {
			emitProps = { ...props };
			for (const p of unset) {
				emitProps[p] = 'auto';
				names.push(p);
			}
		}
	}

	// A pseudo-element keeps its suffix in every state, or the rule lands on the
	// element itself and the effect paints over the content instead of beside it.
	const pseudo = layer.target === 'self' ? '' : layer.target;

	// A state rule competes with the CSS Elementor generates from its own
	// controls, which sits at one class plus one element and therefore ties.
	// A tie resolves on load order, which nothing here controls, so a hover
	// that changes a property a control also sets wins or loses at random.
	// Repeating the class settles it: the authored state is the truth for
	// that state, and no control describes it.
	// A breakpoint rule has to beat the value pinned onto the control for that
	// breakpoint, which Elementor writes at one class plus one element.
	const self = layer.state === 'base' && !layer.media ? `.${cls}` : `.${cls}.${cls}`;

	let selector;
	if (layer.state === 'base') {
		selector = `${self}${pseudo}`;
	} else if (layer.trigger === 'self') {
		selector = `${self}:${layer.state}${pseudo}`;
	} else if (layer.trigger) {
		// the case every other converter drops
		const triggerCls = `${CLASS_PREFIX}-${layer.trigger.replace('_', '')}`;
		selector = `.${triggerCls}:${layer.state} ${self}${pseudo}`;
	} else {
		selector = `${self}${pseudo}`;
	}

	// The height denylist guards a container's own box from being pinned to a
	// measured value. A pseudo-element or a hover state is different: there the
	// height is the effect itself — a sweep grows from 0 to 100% — so stripping
	// it leaves a panel with no animation sitting over the image.
	const ownBox = layer.state === 'base' && layer.target === 'self';
	const text = mediaWrap(rule(selector, names, emitProps, ownBox && !widgetFor(node)), layer.media);

	push(cssRules, text);
	report.css += countDeclarations(text);

	inheritDown(node, selector, names, props, report, cssRules, layer.media);
}

/**
 * Properties a descendant relies on inheriting, which Elementor breaks.
 *
 * Inheritance is how a source styles a subtree from one place: a card sets a
 * colour, a circle centres its text, and everything inside follows. Elementor
 * ends that at every element it builds — a widget carries the colour it
 * inherited as its own declaration, and `.e-con-boxed` resets `text-align`
 * outright — so the ancestor's value stops before it arrives.
 */
const INHERITED_RESET = ['color', 'text-align'];

/**
 * Carry those properties down to the children that only inherited them.
 *
 * Only children whose own resting value is the ancestor's qualify: those are
 * the ones that were inheriting. A child with a value of its own kept it in
 * the source too, in every state.
 */
function inheritDown(node, selector, names, props, report, cssRules, media) {
	const carried = INHERITED_RESET.filter((p) => names.includes(p) && props[p]);
	if (!carried.length) return;

	const base = baseLayerOf(node);
	if (!base) return;

	for (const prop of carried) {
		const resting = base.props?.[prop];
		if (!resting) continue;

		const targets = [];
		const visit = (n) => {
			for (const child of n.children || []) {
				if (baseLayerOf(child)?.props?.[prop] !== resting) continue;
				const childCls = `${CLASS_PREFIX}-${child.id.replace('_', '')}`;
				// A leaf's inner markup is Elementor's own — a heading's title
				// tag carries a colour from its control, which an inherited
				// value cannot beat — so the rule has to reach inside it. A
				// branch has captured children, visited on their own terms.
				targets.push(`${selector} .${childCls}`);
				if (!(child.children || []).length) targets.push(`${selector} .${childCls} *`);
				visit(child);
			}
		};
		visit(node);

		if (!targets.length) continue;
		// The rule belongs to the same breakpoint as the layer it came from.
		// Emitted bare, a value measured on a phone applies at every width, and
		// its extra class outranks the desktop rule it was meant to sit under.
		const text = mediaWrap(rule(targets.join(',\n'), [prop], { [prop]: props[prop] }), media);
		push(cssRules, text);
		report.css += countDeclarations(text);
	}
}

/**
 * Drop longhands whose feature is switched off by a master property.
 *
 * `a { text-decoration: none }` expands to four longhands; three of them
 * describe a decoration that is not drawn. Across a page of links this residue
 * was 39% of the emitted stylesheet.
 */
const DEPENDENTS = [
	{ master: 'text-decoration-line', off: ['none'], drop: ['text-decoration-color', 'text-decoration-style', 'text-decoration-thickness'] },
	// `outline: none` expands to `outline-style: initial`, not `none`.
	{ master: 'outline-style', off: ['none', 'initial'], drop: ['outline-color', 'outline-width', 'outline-offset'] },
	{ master: 'outline-width', off: ['0px', '0'], drop: ['outline-color', 'outline-style', 'outline-offset'] },
	{ master: 'background-image', off: ['none'], drop: ['background-position-x', 'background-position-y', 'background-size', 'background-repeat', 'background-attachment', 'background-origin', 'background-clip'] },
	{ master: 'transition-duration', off: ['0s', '0'], drop: ['transition-timing-function', 'transition-delay', 'transition-property', 'transition-behavior'] },
	...['top', 'right', 'bottom', 'left'].map((side) => ({
		master: `border-${side}-style`,
		off: ['none'],
		drop: [`border-${side}-color`, `border-${side}-width`],
	})),
];

function elide(names, props) {
	const dead = new Set();
	for (const { master, off, drop } of DEPENDENTS) {
		const value = props[master];
		if (value !== undefined && off.includes(String(value).trim())) {
			drop.forEach((p) => dead.add(p));
			dead.add(master);
		}
	}
	return dead.size ? names.filter((p) => !dead.has(p)) : names;
}

/**
 * A container's height follows from its content.
 *
 * Capture records the *used* height in pixels, so a rule like
 * `.swiper-wrapper { height: 100% }` arrives as `height: 378.609px`. Pinned to
 * that, a container whose content needs more is clipped by `overflow: hidden`
 * and the bottom of the card disappears. Images keep their height: theirs is a
 * real design decision and gates `object-fit`.
 */
const CONTAINER_SIZE_DENY = new Set(['height', 'block-size', 'min-height', 'max-height']);

// Source displays that shrink to their content. A container does not.
const INLINE_LEVEL = new Set(['inline', 'inline-flex', 'inline-block', 'inline-grid']);

/**
 * Is this pseudo-element's content an icon-font glyph?
 *
 * Icon fonts place their glyphs in the Unicode private use area and select them
 * with `content: "30b"`. That codepoint means nothing without the font, so on
 * a site that does not load it the result is an empty box. Dropping it is
 * strictly better than showing the box.
 */
function isIconGlyph(props) {
	const content = String(props.content || '');
	const font = String(props['font-family'] || '');
	if (!/awesome|icomoon|material icons|glyphicon|elementor icons/i.test(font)) return false;
	return [...content].some((ch) => {
		const code = ch.codePointAt(0);
		return code >= 0xe000 && code <= 0xf8ff;
	});
}

function rule(selector, names, props, isContainer = false) {
	props = Object.fromEntries(Object.entries(props).map(([k, v]) => [k, resolveVars(v)]));
	// A container that clips is a deliberate frame: the source sized it and
	// hid the overflow so a scaled child stays inside. Dropping its height lets
	// the frame grow with the child instead of clipping it, and a zoom on hover
	// spills over its neighbours.
	const clips = /hidden|clip/.test(String(props['overflow-x'] || props.overflow || ''));
	// An absolutely positioned box is out of flow: its height cannot push a
	// sibling down or clip a parent, so the denylist has nothing to protect.
	// Dropping it is actively wrong — an overlay sized `height: 100%` and
	// parked at `bottom: -100%` grows to its content instead, ends up taller
	// than the card, and the surplus stays visible at rest.
	const outOfFlow = /absolute|fixed/.test(String(props.position || ''));
	// A percentage is not a measurement. The denylist exists to stop the pixels
	// a container happened to occupy being pinned onto it; `height: 100%` is
	// the author saying "fill the parent", and on a box whose children are all
	// absolutely positioned it is the only thing giving it any height. The inner
	// wrapper of a flip card lost it and collapsed to nothing, and both faces
	// with it.
	if (isContainer && !clips && !outOfFlow) {
		names = names.filter((p) => !CONTAINER_SIZE_DENY.has(p) || /%\s*$/.test(String(props[p])));
	}
	names = elide(names, props);
	if (!names.length) return null;
	const body = names.map((p) => `\t${p}: ${props[p]};`).join('\n');
	return `${selector} {\n${body}\n}`;
}

/** Count what actually reached the stylesheet, after elision. */
function countDeclarations(text) {
	return text ? (text.match(/^	[-a-zA-Z]+:/gm) || []).length : 0;
}

function push(cssRules, text) {
	if (text) cssRules.push(text);
}

function sideNames(prefix) {
	return ['top', 'right', 'bottom', 'left'].map((s) => `${prefix}-${s}`);
}

function cornerNames() {
	return ['top-left', 'top-right', 'bottom-right', 'bottom-left'].map((c) => `border-${c}-radius`);
}

/** Values that carry no intent and would only bloat the stylesheet. */
// Offsets: meaningful at zero, unlike almost every other property.
const INSETS = new Set(['top', 'right', 'bottom', 'left', 'inset-block-start', 'inset-block-end', 'inset-inline-start', 'inset-inline-end']);

const NOISE_VALUES = new Set(['none', 'normal', 'auto', '0px', 'initial', 'rgba(0, 0, 0, 0)']);

// Elementor applies these globally itself, so carrying them over is redundant.
const REDUNDANT = new Set(['box-sizing']);

let initials = {};
let tokens = {};

/**
 * Replace `var(--x)` with the value the source resolved it to.
 *
 * A base layer holds computed values, so its variables are already resolved.
 * A hover or pseudo layer is read from the rule text instead, and carries the
 * reference verbatim — `var(--title-color)` then means whatever the *target*
 * site defines, or nothing at all, and the colour silently changes.
 */
function resolveVars(value, depth = 0) {
	const text = String(value);
	if (depth > 4 || !text.includes('var(')) return text;

	const out = text.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*))?\)/g, (whole, name, fallback) => {
		const token = tokens[name];
		if (token) return token;
		return fallback !== undefined ? fallback.trim() : whole;
	});

	return out === text ? out : resolveVars(out, depth + 1);
}
let bridgeEnabled = true;
let captureWidth = 1280;
// Which breakpoint controls a node's own media rules have already written, so a
// tablet rule does not overwrite a mobile rule that was more specific.
let responsiveTouched = {};
let descendantPlan = new Map();
let inlineRunPlan = new Set();
let carouselPlan = new Map();
let marginSizes = new Map();
let centredBoxes = new Set();

/**
 * Do by hand what Elementor's containers stopped doing: collapse margins.
 *
 * In normal flow a parent's top and bottom margins are adjoining to its first
 * and last child's, and adjoining margins collapse to the larger of the two.
 * Elementor makes every container a flex container, where they do not collapse
 * at all, so the two margins add up: a paragraph with `margin-bottom: 18px`
 * ending a block with `margin-bottom: 40px` leaves 58px of air where the source
 * left 40, and the gap grows with every level of nesting.
 *
 * Only the case the source actually collapsed is emulated — a block parent with
 * nothing on that edge to keep the margins apart.
 */
/**
 * Which boxes their side margins actually resized, and by how much.
 *
 * A margin resizes a box in normal flow — negative widens, positive narrows —
 * and Elementor's `width: 100%` on every container stops both, because 100% is
 * measured before the margin. But saying the width out loud everywhere a
 * margin exists is wrong: plenty of margins sit on boxes that were never full
 * width to begin with, and there the correction shrinks them twice.
 *
 * The source settles it. If the box plus its margins fills the parent's content
 * box, the margin was doing the sizing and has to keep doing it.
 */
function planMarginSizing(root, centred) {
	const plan = new Map();
	const px = (value) => {
		const length = parseLength(String(value || ''));
		return length && length.unit === 'px' ? length.size : 0;
	};
	const base = (node) => node.layers.find((l) => l.state === 'base' && l.target === 'self' && !l.media);

	(function walk(node) {
		const parentBox = node.geometry;
		const parentBase = base(node);
		for (const child of node.children || []) {
			walk(child);
			if (child.role !== 'box' || !parentBox || !child.geometry || !parentBase) continue;
			const own = base(child);
			if (!own) continue;

			// Only margins the source stated, and never an `auto` one: its used
			// value is the leftover space at one width, and subtracting that
			// from every other width left a 335px row 75px wide.
			const stated = (name) => ((own.authored || []).includes(name) ? own.props[name] : '');
			const auto = ['margin-left', 'margin-right', 'margin-inline-start', 'margin-inline-end']
				.some((name) => String(own.props[name] || '').trim() === 'auto');
			if (auto) continue;
			const net = px(stated('margin-left')) + px(stated('margin-right'));
			const left = parentBox.x + px(parentBase.props['padding-left']);
			const right = parentBox.x + parentBox.w - px(parentBase.props['padding-right']);
			const inner = right - left;

			// Centred by auto margins. Their used value reads back as a length,
			// or as nothing at all, and either way it is the width it was read
			// at — a section centred with `margin: 0 auto` came out flush left.
			// Equal gaps on both sides is what centring looks like, and `auto`
			// is what keeps it centred at every other width.
			const gapLeft = Math.round(child.geometry.x - left);
			const gapRight = Math.round(right - (child.geometry.x + child.geometry.w));
			// And only where something limits the width. Auto margins centre what
			// is left over after a cap; with no cap they make a flex item shrink
			// to its content instead, and a card row 335px wide collapsed to the
			// 75px its text needed. A box with no cap that happens to sit in the
			// middle was centred by something else — its parent's alignment —
			// which travels on its own.
			const caps = (own.authored || []).includes('max-width');
			if (net === 0 && caps && gapLeft > 1 && Math.abs(gapLeft - gapRight) <= 1) {
				centred.add(child.id);
				continue;
			}

			if (net === 0) continue;
			if (Math.abs(child.geometry.w + net - inner) <= 1) plan.set(child.id, net);
		}
	})(root);

	return plan;
}

function collapseMargins(root, report) {
	const selfBase = (node) =>
		(node.layers || []).find((l) => l.state === 'base' && l.target === 'self' && !l.media);

	const px = (value) => {
		const length = parseLength(String(value ?? ''));
		return length && length.unit === 'px' ? length.size : null;
	};

	const state = (node, edge) => {
		const layer = selfBase(node);
		if (!layer) return null;
		const props = layer.props;
		// Padding, a border or a scroll container on that edge keeps the two
		// margins apart, and then nothing collapsed in the source either.
		if (px(props[`padding-${edge}`]) !== 0) return null;
		if (px(props[`border-${edge}-width`]) !== 0) return null;
		if (!/^(visible|)$/.test(String(props['overflow-y'] ?? '').trim())) return null;
		const display = String(props.display ?? 'block').trim();
		if (display !== 'block' && display !== 'list-item') return null;
		return layer;
	};

	let collapsed = 0;

	(function walk(node) {
		for (const child of node.children || []) walk(child);

		const kids = node.children || [];
		if (!kids.length) return;

		for (const [edge, kid] of [['top', kids[0]], ['bottom', kids[kids.length - 1]]]) {
			const parent = state(node, edge);
			const inner = selfBase(kid);
			if (!parent || !inner) continue;
			// A child that establishes its own formatting context — a flex or
			// grid box, a float, anything positioned — never had an adjoining
			// margin to collapse.
			const display = String(inner.props.display ?? 'block').trim();
			if (display !== 'block' && display !== 'list-item') continue;
			if (/absolute|fixed/.test(String(inner.props.position ?? ''))) continue;

			const outer = px(parent.props[`margin-${edge}`]) ?? 0;
			const child = px(inner.props[`margin-${edge}`]);
			if (child === null || child <= 0 || outer < 0) continue;

			parent.props[`margin-${edge}`] = Math.max(outer, child) + 'px';
			inner.props[`margin-${edge}`] = '0px';
			for (const [layer, prop] of [[parent, `margin-${edge}`], [inner, `margin-${edge}`]]) {
				layer.authored = layer.authored || [];
				if (!layer.authored.includes(prop)) layer.authored.push(prop);
			}
			collapsed++;
		}
	})(root);

	if (collapsed) report.notes.push(`collapsed ${collapsed} adjoining margin(s) Elementor's flex containers would have added up`);
}

function isNoise(prop, value) {
	if (prop.startsWith('-webkit-') || prop.startsWith('-moz-')) return true;
	// `display: none` is the most consequential declaration there is. Filtering
	// it because `none` reads as an initial leaves every collapsed panel of an
	// accordion open at once. Only that value is exempt: exempting the property
	// emits `display: block` on every container, which beats the flex layout
	// Elementor gives them and takes the page apart.
	if (prop === 'display' && String(value).trim() === 'none') return false;
	// A zero offset is what pins a positioned box to an edge. Filtering it as
	// noise leaves the box at its static position, which for an image parked in
	// the corner of a banner means it lands below the text and is clipped away
	// by the banner's own overflow.
	if (INSETS.has(prop) && String(value).trim() !== 'auto') return false;
	// `auto` carries no meaning on most properties, but on a margin it is what
	// centres the element, so it must survive the filter.
	if (prop.startsWith('margin') && String(value).trim() === 'auto') return false;
	if (prop.startsWith('--')) return false;
	if (REDUNDANT.has(prop)) return true;
	// Shorthand expansion residue: the author wrote `background: #fff` and got
	// background-repeat/-attachment/-origin/-clip at their initial values too.
	if (initials[prop] !== undefined && initials[prop] === String(value).trim()) return true;
	return NOISE_VALUES.has(String(value).trim());
}

export default emit;
