/**
 * Matcher prototype — can our IR nodes be paired with another converter's output?
 *
 * The hybrid idea stands or falls on one question: for every node that needs a
 * Design Bridge control (hover, transform, carousel), can we find the
 * corresponding element in the third-party JSON? If not, the effects have
 * nowhere to attach and the merge is impossible.
 *
 * Both trees derive from the same DOM but nest differently, so there is no
 * shared identifier. Matching is done on content that survives both pipelines:
 * image filenames and normalised text. Containers are then inferred from the
 * leaves they contain.
 *
 * Usage: node tools/match.mjs <ir.json> <extension.json>
 */

import { readFileSync } from 'node:fs';

const [irPath, extPath] = process.argv.slice(2);
if (!irPath || !extPath) {
	console.error('usage: node tools/match.mjs <ir.json> <extension.json>');
	process.exit(1);
}

const ir = JSON.parse(readFileSync(irPath, 'utf8'));
const ext = JSON.parse(readFileSync(extPath, 'utf8'));

const norm = (s) => String(s || '')
	.replace(/<[^>]+>/g, ' ')
	.replace(/&nbsp;/g, ' ')
	.replace(/\s+/g, ' ')
	.trim()
	.toLowerCase();

const basename = (url) => String(url || '').split('/').pop().split('?')[0].toLowerCase();

/* ---- signatures -------------------------------------------------- */

/** A key that should survive either pipeline, or null if the node has none. */
function irSignature(node) {
	if (node.role === 'media' && node.asset) {
		return 'img:' + basename(ir.assets?.[node.asset]?.src);
	}
	const text = norm(node.content?.text || node.content?.html);
	if (text.length >= 4) return 'txt:' + text.slice(0, 60);
	return null;
}

function extSignature(el) {
	const s = el.settings || {};
	if (s.image?.url) return 'img:' + basename(s.image.url);
	const text = norm(s.title || s.editor || s.text);
	if (text.length >= 4) return 'txt:' + text.slice(0, 60);
	return null;
}

/* ---- walk both trees --------------------------------------------- */

function walkIr(node, depth = 0, out = []) {
	out.push({ node, depth, sig: irSignature(node) });
	node.children.forEach((c) => walkIr(c, depth + 1, out));
	return out;
}

function walkExt(el, depth = 0, out = []) {
	out.push({ el, depth, sig: extSignature(el) });
	(el.elements || []).forEach((c) => walkExt(c, depth + 1, out));
	return out;
}

const irNodes = walkIr(ir.root);
const extNodes = ext.elements.flatMap((e) => walkExt(e));

/* ---- leaf matching ------------------------------------------------ */

const extBySig = new Map();
for (const entry of extNodes) {
	if (!entry.sig) continue;
	if (!extBySig.has(entry.sig)) extBySig.set(entry.sig, []);
	extBySig.get(entry.sig).push(entry);
}

const matched = new Map(); // ir node id -> ext entry
let ambiguous = 0;

for (const entry of irNodes) {
	if (!entry.sig) continue;
	const candidates = extBySig.get(entry.sig);
	if (!candidates || !candidates.length) continue;
	if (candidates.length > 1) ambiguous++;
	matched.set(entry.node.id, candidates.shift()); // consume in document order
}

/* ---- container inference ------------------------------------------ */

/** Signatures contained anywhere beneath a node. */
function irLeafSet(node) {
	const set = new Set();
	(function walk(n) {
		const s = irSignature(n);
		if (s) set.add(s);
		n.children.forEach(walk);
	})(node);
	return set;
}

function extLeafSet(el) {
	const set = new Set();
	(function walk(e) {
		const s = extSignature(e);
		if (s) set.add(s);
		(e.elements || []).forEach(walk);
	})(el);
	return set;
}

const extContainers = extNodes.filter((e) => (e.el.elements || []).length);

/**
 * A container matches when it covers the same leaves. The smallest such
 * container wins: the ancestors above it also contain those leaves, and
 * attaching an effect too high applies it to unrelated siblings.
 */
function inferContainer(node) {
	const want = irLeafSet(node);
	if (!want.size) return null;

	let best = null;
	let bestSize = Infinity;

	for (const cand of extContainers) {
		const have = extLeafSet(cand.el);
		if (have.size > bestSize) continue;
		let covers = true;
		for (const sig of want) {
			if (!have.has(sig)) { covers = false; break; }
		}
		if (covers && have.size < bestSize) {
			best = cand;
			bestSize = have.size;
		}
	}
	return best ? { entry: best, exact: bestSize === want.size } : null;
}

/* ---- the decisive metric ------------------------------------------ */

const INERT = new Set(['none', 'normal', 'auto', '0px', '0', 'visible', 'static', 'initial', 'rgba(0, 0, 0, 0)', 'border-box', 'content-box']);

/**
 * Does this layer actually paint anything?
 *
 * A universal reset (`*, *::before, *::after { box-sizing: border-box }`) gives
 * every element on the page a pair of pseudo layers. Counting those as needing
 * a bridge control inflates the denominator with nodes that need nothing.
 */
function paints(layer, initials) {
	const names = layer.authored || Object.keys(layer.props || {});
	return names.some((p) => {
		const v = String(layer.props[p]).trim();
		if (initials[p] !== undefined && initials[p] === v) return false;
		return !INERT.has(v);
	});
}

function needsBridge(node) {
	const initials = ir.initials || {};
	const reasons = [];
	if (node.role === 'component' && node.component === 'carousel') reasons.push('carousel');
	for (const layer of node.layers || []) {
		if (!paints(layer, initials)) continue;
		if (layer.state === 'hover' && layer.trigger === 'self') reasons.push('self-hover');
		else if (layer.state === 'hover' && layer.trigger) reasons.push('ancestor-hover');
		else if (layer.target !== 'self' && layer.state === 'base') reasons.push('pseudo');
	}
	return [...new Set(reasons)];
}

const needing = irNodes.filter((e) => needsBridge(e.node).length);

console.log(`ir nodes            ${irNodes.length}`);
console.log(`extension nodes     ${extNodes.length}`);
console.log(`leaf matches        ${matched.size}${ambiguous ? `  (${ambiguous} ambiguous, resolved by order)` : ''}`);
console.log(`nodes needing bridge ${needing.length}`);
console.log('');

let locatable = 0;
let exact = 0;
const misses = [];

for (const entry of needing) {
	const direct = matched.get(entry.node.id);
	const via = direct ? { entry: direct, exact: true } : inferContainer(entry.node);
	if (via) {
		locatable++;
		if (via.exact) exact++;
	} else {
		misses.push({ id: entry.node.id, tag: entry.node.tag, why: needsBridge(entry.node).join(',') });
	}
}

const pct = needing.length ? Math.round((locatable / needing.length) * 100) : 0;
console.log(`locatable in extension output: ${locatable}/${needing.length}  (${pct}%)`);
console.log(`  of those, exact leaf-set match: ${exact}`);
if (misses.length) {
	console.log('\nunlocatable:');
	misses.slice(0, 12).forEach((m) => console.log(`  ${m.id} <${m.tag}> needs ${m.why}`));
}
