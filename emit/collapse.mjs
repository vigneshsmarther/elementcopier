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
