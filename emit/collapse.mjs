/**
 * Container collapse — remove wrapper nodes that carry no design.
 *
 * Source markup nests far more deeply than Elementor needs: the SAP carousel
 * arrives as roughly seven wrapper divs per slide. Each becomes a container,
 * each contributes its own declarations, and none of them are doing anything.
 *
 * This runs on the IR before emitting. Capture stays lossless by design; the
 * decision about which nodes deserve to exist belongs here.
 */

const STRUCTURAL_ONLY = new Set([
	'display', 'box-sizing', 'position', 'flex-direction', 'flex-wrap',
	'align-items', 'justify-content', 'width', 'height', 'max-width',
	'min-width', 'block-size', 'inline-size',
]);

/**
 * A node is a pass-through wrapper when it paints nothing, reacts to nothing,
 * and exists only to hold a single child.
 */
function isPassThrough(node, triggers, initials) {
	if (node.role !== 'box') return false;          // text, media, components stay
	if (node.children.length !== 1) return false;   // not a lone wrapper
	if (triggers.has(node.id)) return false;        // some layer's hover fires from here

	// Every layer gets the same test. Judging conditional layers merely by
	// their existence keeps almost everything alive: a universal reset like
	// `*, *::before, *::after { box-sizing: border-box }` gives every element
	// on the page a pair of pseudo layers that paint nothing at all.
	return node.layers.every((layer) => meaningful(layer, initials).length === 0);
}

/** Declarations in a layer that actually change how the node looks. */
function meaningful(layer, initials) {
	const candidates = layer.authored || Object.keys(layer.props);
	return candidates.filter((p) => {
		const value = layer.props[p];
		if (initials[p] !== undefined && initials[p] === String(value).trim()) return false;
		if (STRUCTURAL_ONLY.has(p)) return false;
		return !isTrivial(p, value);
	});
}

const TRIVIAL = new Set(['none', 'normal', 'auto', '0px', '0', 'visible', 'static', 'initial', 'rgba(0, 0, 0, 0)']);

function isTrivial(prop, value) {
	if (prop.startsWith('-webkit-') || prop.startsWith('-moz-')) return true;
	return TRIVIAL.has(String(value).trim());
}

/**
 * An empty wrapper: no children, no content, and nothing drawn.
 *
 * Childless is not the same as empty. An element with nothing inside it is how
 * CSS draws decoration — a ring, a divider, a dot — and a decoration is
 * usually childless precisely because it holds no content. The counter circles
 * are one element carrying a border, a radius and a pair of pseudo-elements,
 * so a test on children alone deletes the whole design and leaves the labels.
 */
/** A text run with no words in it — a trailing `<br><br>` and nothing else. */
function isBreakRun(node) {
	if (node.role !== 'text' || node.children.length || node.asset) return false;
	const text = String(node.content?.text ?? node.content?.html ?? '');
	return !text.replace(/<[^>]*>/g, '').trim();
}

/**
 * Keep the space a trailing break run occupies, and drop the run.
 *
 * As a widget of its own it becomes a heading holding `<br><br>`, two full line
 * boxes — twice the space the breaks take in the source, where they end the
 * line the inline-block beside them started. Deleting it outright is no better:
 * the breaks do hold the section open, and the box comes out short by exactly
 * as much. So measure what they occupy — whatever the parent's box holds below
 * the last child that was laid out — and give that back as padding.
 */
function absorbBreakRun(parent, run) {
	const box = parent.geometry;
	if (!box) return false;

	const laid = parent.children.filter((child) => child !== run && child.geometry);
	if (!laid.length) return false;
	const last = laid[laid.length - 1];

	const residual = Math.round((box.y + box.h) - (last.geometry.y + last.geometry.h));
	if (residual <= 0) return false;

	const layer = parent.layers.find((l) => l.state === 'base' && l.target === 'self' && !l.media);
	if (!layer) return false;

	const current = parseFloat(layer.props['padding-bottom']) || 0;
	layer.props['padding-bottom'] = current + residual + 'px';
	layer.authored = layer.authored || [];
	if (!layer.authored.includes('padding-bottom')) layer.authored.push('padding-bottom');
	return true;
}

function isEmpty(node, triggers, initials) {
	if (node.role !== 'box') return false;
	if (node.children.length || node.content || node.asset) return false;
	if (triggers.has(node.id)) return false;

	return node.layers.every((layer) => meaningful(layer, initials).length === 0);
}

/** Every node id referenced as the trigger of some layer, anywhere in the tree. */
function collectTriggers(root) {
	const triggers = new Set();
	(function walk(node) {
		for (const layer of node.layers) {
			if (layer.trigger && layer.trigger !== 'self') triggers.add(layer.trigger);
		}
		node.children.forEach(walk);
	})(root);
	return triggers;
}

/**
 * @returns {{root: object, removed: number, emptied: number}}
 */
export function collapse(ir) {
	const initials = ir.initials || {};
	const triggers = collectTriggers(ir.root);
	let removed = 0;
	let emptied = 0;

	function visit(node, isRoot) {
		node.children = node.children
			.map((child) => visit(child, false))
			.filter((child) => {
				if (child && isBreakRun(child) && !triggers.has(child.id)) {
					absorbBreakRun(node, child);
					emptied++;
					return false;
				}
				if (child && isEmpty(child, triggers, initials)) {
					emptied++;
					return false;
				}
				return !!child;
			});

		// The root anchors the section and the generated classes, so it stays
		// even when it is a bare wrapper.
		if (!isRoot && isPassThrough(node, triggers, initials)) {
			removed++;
			return node.children[0];
		}
		return node;
	}

	const root = visit(ir.root, true);
	return { root, removed, emptied };
}

export default collapse;
