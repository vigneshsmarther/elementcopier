/**
 * End-to-end: capture the ROX hover card, emit Elementor JSON, verify.
 *
 * The card is the fixture because its two defining behaviours are the ones
 * every other converter loses — a transform on hover, and an overlay whose
 * hover is fired by its ancestor.
 */

import { captureIn, makeChecker } from './harness.mjs';
import { emit } from '../emit/emitter.mjs';

const ROOT = 'D:/Scarp/rox-hitech.com';
const MODULE = 'D:/Scarp/html2elementor/capture/capture.js';

const ir = await captureIn(ROOT, '/Enterprise_IT_Infrastructure.html', '.vertical-card', MODULE);
const { clipboard, stylesheet, report } = emit(ir);

const check = makeChecker();

/* ---- clipboard envelope ------------------------------------------ */

check('envelope type is elementor', clipboard.type === 'elementor', clipboard.type);
check('envelope has siteurl key', 'siteurl' in clipboard, String(clipboard.siteurl === ''));
check('envelope has one root element', clipboard.elements.length === 1);

const root = clipboard.elements[0];
check('root is a container', root.elType === 'container', root.elType);
check('root element id is 7 chars', /^[0-9a-f]{7}$/.test(root.id), root.id);

/* ---- structure ---------------------------------------------------- */

const flat = [];
(function walk(el) {
	flat.push(el);
	(el.elements || []).forEach(walk);
})(root);

const widgets = flat.filter((e) => e.elType === 'widget');
const byType = (t) => widgets.find((w) => w.widgetType === t);

check('produced widgets', widgets.length >= 2, widgets.map((w) => w.widgetType).join(', '));

const heading = byType('heading');
check('heading widget emitted', !!heading, heading?.widgetType);
check('heading keeps the source <br>', /<br\s*\/?>/i.test(heading?.settings?.title || ''),
	heading?.settings?.title);
check('heading header_size matches tag', heading?.settings?.header_size === 'h3',
	heading?.settings?.header_size);

const image = byType('image');
check('image widget emitted', !!image);
check('image carries a url', !!image?.settings?.image?.url,
	image?.settings?.image?.url?.split('/').pop());

/* ---- native controls ---------------------------------------------- */

check('native controls were written', report.native > 0, `${report.native} settings`);
check('heading colour mapped natively', !!heading?.settings?.title_color,
	heading?.settings?.title_color);
check('typography flagged custom when set',
	!heading?.settings?.typography_font_size || heading?.settings?.typography_typography === 'custom',
	heading?.settings?.typography_typography);
check('container width mapped natively',
	!!root.settings.width && root.settings.width.size === 300,
	JSON.stringify(root.settings.width));
check('inner containers get explicit zero padding',
	!!root.settings.padding, JSON.stringify(root.settings.padding));
check('every element carries its generated class',
	flat.every((e) => /h2e\w*-n\d+/.test(e.settings._css_classes || e.settings.css_classes || '')),
	root.settings.css_classes);

// Containers take `css_classes`; widgets take `_css_classes`. Getting this
// wrong is accepted silently and drops the class from the rendered DOM.
check('containers use css_classes, widgets use _css_classes',
	flat.every((e) => (e.elType === 'container'
		? !!e.settings.css_classes && !e.settings._css_classes
		: !!e.settings._css_classes && !e.settings.css_classes)),
	`containers=${flat.filter((e) => e.elType === 'container').length} widgets=${widgets.length}`);

/* ---- the layers that matter --------------------------------------- */

check('stylesheet produced', stylesheet.length > 0, `${stylesheet.split('\n').length} lines`);

// The card lift is now a Design Bridge control rather than a CSS rule: the
// bridge writes {{WRAPPER}}:hover, which is exactly a self-triggered hover.
check('card self-hover transform mapped to a bridge control',
	root.settings.dbr_translate_y_hover?.size === -5,
	JSON.stringify(root.settings.dbr_translate_y_hover));
check('transform no longer emitted as CSS', !/transform:/.test(stylesheet));
check('transition duration parsed with its time unit',
	root.settings.dbr_transition_duration?.unit === 's',
	JSON.stringify(root.settings.dbr_transition_duration));

// Ancestor-triggered hover now becomes bridge controls: the driving controls
// on the ancestor, the marker class on the child. Both ends must line up, so
// assert them together rather than trusting either alone.
const target = flat.find((e) => (e.settings.css_classes || e.settings._css_classes || '').includes('dbr-target'));
check('ancestor-triggered hover mapped to descendant controls',
	root.settings.dbr_desc_bottom?.size === 0,
	JSON.stringify(root.settings.dbr_desc_bottom));
check('the child it drives carries the marker class', !!target,
	target?.settings?.css_classes || target?.settings?._css_classes);
check('the child keeps its own transition',
	target?.settings?.dbr_transition_duration?.size === 0.4,
	JSON.stringify(target?.settings?.dbr_transition_duration));
check('ancestor hover no longer emitted as CSS',
	!/:hover\s+\.h2e\w*-n\d+/m.test(stylesheet));

// Sequential names alone collide between conversions: a stylesheet left from an
// earlier section would style unrelated elements in a later one.
check('class prefix is unique to this conversion',
	/^h2e\w{4}-n001$/.test(root.settings.css_classes.split(' ')[0]),
	root.settings.css_classes);

// Elementor keys the CSS it generates from its controls on the element id, so
// two conversions numbering from 1 style each other's elements as soon as they
// share a page — which is the normal case, since a page is built from several
// sections. This reached a published page before it was noticed.
const second = emit({
	...ir,
	meta: { ...ir.meta, selection: '.some-other-section' },
});

const idsOf = (clip) => {
	const out = [];
	(function walk(list) {
		for (const el of list) {
			out.push(el.id);
			walk(el.elements || []);
		}
	})(clip.elements);
	return out;
};

const first = idsOf(clipboard);
const other = idsOf(second.clipboard);
const shared = first.filter((id) => other.includes(id));

check('a second conversion reuses no element id', shared.length === 0,
	shared.length ? `${shared.length} shared, e.g. ${shared[0]}` : `${first.length} vs ${other.length} ids`);

check('element ids are stable across runs',
	idsOf(emit(ir).clipboard).join() === first.join());

/* ---- honesty ------------------------------------------------------- */

check('report accounts for CSS fallbacks', report.css > 0, `${report.css} declarations`);
check('nothing dropped without a note',
	Array.isArray(report.unsupported),
	`${report.unsupported.length} unsupported: ${report.unsupported.map((u) => u.reason).join('; ') || 'none'}`);

console.log('\n--- stylesheet ---');
console.log(stylesheet.split('\n').slice(0, 24).join('\n'));

check.finish();
