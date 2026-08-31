/**
 * Fold a narrower rendering into the wide one as breakpoint layers.
 *
 * Shared by the extension and the command-line harness, because a difference
 * between how the two build a conversion is a difference nobody would notice
 * until a page came out wrong from one of them.
 */

/** Elementor's own breakpoints, and a width inside each worth measuring at. */
export const BREAKPOINTS = [
	// `floor` is the bottom of the band. A source is free to change inside it —
	// Bootstrap steps `.container` and its grid at 992, in the middle of
	// Elementor's 768-to-1024 tablet — and one layer cannot hold both values.
	// A width can be recorded as a share of the viewport and scale across the
	// band; a column count cannot, it steps. So the floor is measured too.
	{ label: 'tablet', measureAt: 1024, appliesUpTo: 1024, floor: 768 },
	// Measured at a real phone width rather than at the top of the range: a
	// value read at 767 and applied down to 320 is a value the narrow end
	// never had.
	{ label: 'mobile', measureAt: 375, appliesUpTo: 767 },
];

/**
 * Properties a measured layer must never carry.
 *
 * Logical properties are aliases: writing `inline-size: 375px` beside the
 * physical `width` pins the box to the width it happened to be measured at.
 * `perspective-origin` and `transform-origin` come back as resolved pixel
 * pairs, which say where the box was, not what anyone wrote.
 */
const MEASURED_ONLY = /^(inline|block)-size$|^(min|max)-(inline|block)-size$|^(margin|padding|border|inset)-(inline|block)|^(perspective|transform)-origin$/;

/** Every track a raw pixel length: a used value wearing an author's clothes. */
function isMeasuredTrackList(value) {
	const tracks = String(value || '').trim().split(/\s+/);
	return tracks.length > 0 && tracks.every((t) => /^[\d.]+px$/.test(t));
}

function flatten(node, out = []) {
	out.push(node);
	for (const child of node.children || []) flatten(child, out);
	return out;
}

export function mergeBreakpoint(wide, narrow, appliesUpTo, label, exact = false, appliesFrom = 0) {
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

		// What is already in force at this width, not merely what the desktop
		// said. A breakpoint covers everything below it — `max-width: 1024px`
		// applies on a phone too — so a value that changes at tablet and then
		// returns to its desktop value on a phone still has to be written down.
		// Compared against the desktop alone it looks unchanged, and the tablet
		// value goes on applying at 375: that is how a 960px-wide container
		// reached a 375px screen.
		const wider = (a[i].layers || []).filter(
			(l) => l.state === 'base' && l.target === 'self' && l.media && l.media.max_width >= appliesUpTo
		);
		// Only what a wider layer actually states. Its `props` also carry the
		// whole computed style, none of which is emitted, and treating that as
		// something to take back marked a measured `width: 456px` as authored
		// and pinned a heading to the box it was read in.
		const effective = { ...wideBase.props };
		const restated = new Set();
		for (const layer of wider) {
			for (const prop of layer.authored || []) {
				effective[prop] = layer.props[prop];
				restated.add(prop);
			}
		}

		const props = {};
		for (const [prop, value] of Object.entries(narrowBase.props)) {
			if (MEASURED_ONLY.test(prop)) continue;
			// A grid template of bare pixel tracks is what the browser worked
			// out, never what anyone wrote. Carried into a breakpoint it pins
			// every row to the height the text needed at the one width it was
			// read at, so a phone a size larger clips its cards.
			if (/^grid-template-(rows|columns)$/.test(prop) && isMeasuredTrackList(value)) continue;
			if (effective[prop] !== value) props[prop] = value;
		}
		if (!Object.keys(props).length) continue;

		// A breakpoint covers a range, and the section's width was measured at
		// one point in it. Elementor's tablet runs from 768 to 1024, so a width
		// read at 1024 overflows a 768 screen. Below its widest layout a design
		// is proportional — a container with padding — so the share of the
		// viewport holds across the range where the pixel count does not.
		//
		// This is not only the root's problem. Bootstrap steps `.container`
		// down at 992, inside Elementor's tablet band, so one layer has to
		// stand for two of the framework's own values: 960px read at 1024 is
		// 93.75% of it, which is 720px at 768 — Bootstrap's next step exactly.
		// Only a box that is most of the viewport is treated this way; a card
		// with a deliberate 300px cap is a fixed width and stays one.
		const cap = parseFloat(props['max-width']);
		const share = cap / (narrow.meta?.viewport?.width || Infinity);
		if (typeof props['max-width'] === 'string' && props['max-width'].endsWith('px') && (i === 0 || share >= 0.6)) {
			const measured = cap;
			const viewport = narrow.meta?.viewport?.width || 0;
			if (measured > 0 && viewport > 0) {
				const pct = (value) => Math.round((value / viewport) * 10000) / 100 + '%';
				props['max-width'] = pct(measured);
				// The box is now expressed as a share of the screen. The pixel
				// width beside it is only what the page happened to be when it
				// was read, and it overrides the share — which is how a grid
				// came out 300px wide on every phone, right on the one that is
				// 375 and narrow on every other.
				if (/px$/.test(String(props.width || '').trim())) delete props.width;
				// The gutter beside it steps with the same framework rule —
				// 32px at 1024 is 24px at 768 — so it has to scale with it or
				// the box lands 8px off at the bottom of the band.
				for (const side of ['margin-left', 'margin-right']) {
					const gutter = parseFloat(props[side]);
					if (String(props[side] || '').endsWith('px') && gutter > 0) props[side] = pct(gutter);
				}
			}
		}

		// Only what the source states: a measured layer carries a full computed
		// style, and treating all of it as authored writes used values back.
		// A property a wider breakpoint stated counts as authored here as well:
		// this layer exists to take that statement back.
		const authored = [...new Set([...(narrowBase.authored || []), ...(wideBase.authored || []), ...restated])]
			.filter((prop) => prop in props);
		if (!authored.length) continue;

		a[i].layers.push({
			state: 'base',
			trigger: null,
			target: 'self',
			media: appliesFrom ? { min_width: appliesFrom, max_width: appliesUpTo } : { max_width: appliesUpTo },
			// An exact layer names a width that is nobody's breakpoint, so it
			// must leave as a media rule rather than an Elementor control.
			exact,
			props,
			authored,
			// The properties this layer exists to take back. They usually hold
			// initial values, which the emitter would otherwise drop as residue.
			undoes: [...restated].filter((prop) => prop in props),
			important: [],
			origin: { selector: `(measured at ${narrow.meta?.viewport?.width}px)`, specificity: [0, 0, 0], sheet: null, order: -1 },
		});
		changed++;
	}

	notes.push(`${label}: ${changed} node(s) differ`);
}

/** The base self layer of every node, in tree order. */
function baseLayers(ir) {
	return flatten(ir.root).map((node) =>
		(node.layers || []).find((l) => l.state === 'base' && l.target === 'self')
	);
}

/**
 * Do two renderings disagree about anything the source stated?
 *
 * A length differs between two widths for two quite different reasons, and
 * only one of them is a breakpoint. A fluid box simply scales: read at 1024
 * and again at 768 it comes back at three quarters of the size, and that is
 * the same design, not a new one. A box the source re-states at a breakpoint
 * does not scale — it steps, and the value that arrives is nothing like the
 * one the ratio predicts.
 *
 * Ignoring every length missed those steps, and half this kit's tablet layout
 * with them: a text column that the source widens at 768 stayed at the share
 * it had at 1024, so its text wrapped twice as often and the section came out
 * near enough double its height.
 */
function readingsDiffer(a, b) {
	const x = baseLayers(a);
	const y = baseLayers(b);
	if (x.length !== y.length) return true;

	const ratio = (b.meta?.viewport?.width || 0) / (a.meta?.viewport?.width || 1);

	for (let i = 0; i < x.length; i++) {
		if (!x[i] || !y[i]) continue;
		const names = new Set([...(x[i].authored || []), ...(y[i].authored || [])]);
		for (const prop of names) {
			if (MEASURED_ONLY.test(prop)) continue;
			const wide = String(x[i].props[prop] ?? '');
			const narrow = String(y[i].props[prop] ?? '');
			if (wide === narrow) continue;

			const px = /^(-?[\d.]+)px$/;
			if (ratio > 0 && px.test(wide) && px.test(narrow)) {
				// Scaling with the viewport is the same design at another size.
				const expected = parseFloat(px.exec(wide)[1]) * ratio;
				const actual = parseFloat(px.exec(narrow)[1]);
				if (Math.abs(actual - expected) <= Math.max(2, Math.abs(expected) * 0.05)) continue;
				// A length that holds its pixels is fixed, not stepped.
				if (Math.abs(actual - parseFloat(px.exec(wide)[1])) <= 1) continue;
			}

			return true;
		}
	}
	return false;
}

/**
 * Find where inside a band the source actually changes, and record it.
 *
 * Elementor's bands and a framework's are not the same bands. Reading the
 * source's `@media` rules would say where its authors put the edge, but a rule
 * inside `@media` still loses to a plainer rule with higher specificity, so the
 * edge that matters is the one the page shows. Render at the bottom of the
 * band; if it disagrees with the top, bisect for the width where it flips.
 *
 * The layer this records carries a `max_width` that is nobody's breakpoint, so
 * it leaves as a plain media rule rather than an Elementor control.
 */
export async function refineBand(ir, bp, topReading, measure) {
	if (!bp.floor) return;
	const notes = (ir.meta.breakpoint_notes = ir.meta.breakpoint_notes || []);

	const atFloor = await measure(bp.floor);
	if (!readingsDiffer(topReading, atFloor)) return;

	// The largest width that still looks like the floor. Eight steps take
	// 768-to-1024 down to the exact pixel, and they only ever run on a section
	// that changes inside the band.
	let lo = bp.floor;
	let hi = bp.measureAt;
	for (let i = 0; i < 8 && hi - lo > 1; i++) {
		const mid = Math.round((lo + hi) / 2);
		if (readingsDiffer(topReading, await measure(mid))) lo = mid;
		else hi = mid;
	}

	// Bounded below as well as above. This layer describes one stretch of one
	// band; the next breakpoint down has its own measurements and must not be
	// overruled by these. Unbounded, a `max-width: 93.75%` measured for
	// 768-to-991 went on capping a 375px screen.
	mergeBreakpoint(ir, atFloor, lo, `${bp.label} floor`, true, bp.floor);
	notes.push(`${bp.label}: the source changes again at ${lo + 1}px, measured at ${bp.floor}`);
}
