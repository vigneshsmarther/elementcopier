/**
 * Fold a narrower rendering into the wide one as breakpoint layers.
 *
 * Shared by the extension and the command-line harness, because a difference
 * between how the two build a conversion is a difference nobody would notice
 * until a page came out wrong from one of them.
 */

/** Elementor's own breakpoints, and a width inside each worth measuring at. */
export const BREAKPOINTS = [
	{ label: 'tablet', measureAt: 1024, appliesUpTo: 1024 },
	// Measured at a real phone width rather than at the top of the range: a
	// value read at 767 and applied down to 320 is a value the narrow end
	// never had.
	{ label: 'mobile', measureAt: 375, appliesUpTo: 767 },
];

function flatten(node, out = []) {
	out.push(node);
	for (const child of node.children || []) flatten(child, out);
	return out;
}

export function mergeBreakpoint(wide, narrow, appliesUpTo, label) {
	const notes = (wide.meta.breakpoint_notes = wide.meta.breakpoint_notes || []);
	const a = flatten(wide.root);
	const b = flatten(narrow.root);

	if (a.length !== b.length) {
		notes.push(`${label}: the page renders ${b.length} nodes against ${a.length}; not merged`);
		return;
	}

	let changed = 0;
	for (let i = 0; i < a.length; i++) {
		const wideBase = (a[i].layers || []).find((l) => l.state === 'base' && l.target === 'self');
		const narrowBase = (b[i].layers || []).find((l) => l.state === 'base' && l.target === 'self');
		if (!wideBase || !narrowBase) continue;

		const props = {};
		for (const [prop, value] of Object.entries(narrowBase.props)) {
			if (wideBase.props[prop] !== value) props[prop] = value;
		}
		if (!Object.keys(props).length) continue;

		// A breakpoint covers a range, and the section's width was measured at
		// one point in it. Elementor's tablet runs from 768 to 1024, so a width
		// read at 1024 overflows a 768 screen. Below its widest layout a design
		// is proportional — a container with padding — so the share of the
		// viewport holds across the range where the pixel count does not.
		if (i === 0 && typeof props['max-width'] === 'string' && props['max-width'].endsWith('px')) {
			const measured = parseFloat(props['max-width']);
			const viewport = narrow.meta?.viewport?.width || 0;
			if (measured > 0 && viewport > 0) {
				props['max-width'] = Math.round((measured / viewport) * 10000) / 100 + '%';
			}
		}

		// Only what the source states: a measured layer carries a full computed
		// style, and treating all of it as authored writes used values back.
		const authored = [...new Set([...(narrowBase.authored || []), ...(wideBase.authored || [])])]
			.filter((prop) => prop in props);
		if (!authored.length) continue;

		a[i].layers.push({
			state: 'base',
			trigger: null,
			target: 'self',
			media: { max_width: appliesUpTo },
			props,
			authored,
			important: [],
			origin: { selector: `(measured at ${narrow.meta?.viewport?.width}px)`, specificity: [0, 0, 0], sheet: null, order: -1 },
		});
		changed++;
	}

	notes.push(`${label}: ${changed} node(s) differ`);
}
