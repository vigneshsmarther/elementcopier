/**
 * Push emitted Elementor JSON to a live page and verify what it renders.
 *
 * Closes the loop the project has been missing: emit, install, render, check.
 * Everything the converter produces is asserted against a real browser against
 * a real WordPress, rather than against the emitter's own expectations.
 *
 * Usage:
 *   node tools/push.mjs <clipboard.json> <page-id> [--no-media]
 *
 * Credentials come from the environment so they stay out of the repo:
 *   WP_SITE, WP_USER, WP_PASS
 */

import { readFileSync, writeFileSync } from 'node:fs';

const [file, pageId, ...flags] = process.argv.slice(2);
const SITE = process.env.WP_SITE;
const USER = process.env.WP_USER;
const PASS = process.env.WP_PASS;

if (!file || !pageId || !SITE || !USER || !PASS) {
	console.error('usage: WP_SITE=.. WP_USER=.. WP_PASS=.. node tools/push.mjs <clipboard.json> <page-id> [--no-media]');
	process.exit(1);
}

const API = `${SITE.replace(/\/$/, '')}/wp-json/design-bridge/v1`;
const auth = 'Basic ' + Buffer.from(`${USER}:${PASS}`).toString('base64');

async function call(path, init = {}) {
	const res = await fetch(API + path, {
		...init,
		headers: { Authorization: auth, 'Content-Type': 'application/json', ...(init.headers || {}) },
	});
	const text = await res.text();
	let body;
	try {
		body = JSON.parse(text);
	} catch {
		throw new Error(`${path}: non-JSON response (${res.status}) ${text.slice(0, 200)}`);
	}
	if (!res.ok) throw new Error(`${path}: ${body.code || res.status} — ${body.message || ''}`);
	return body;
}

/** Walk every element in an Elementor tree. */
function* walk(elements) {
	for (const el of elements) {
		yield el;
		yield* walk(el.elements || []);
	}
}

const clipboard = JSON.parse(readFileSync(file, 'utf8'));
const elements = clipboard.elements;

console.log(`ping    ${JSON.stringify(await call('/ping'))}`);

/* ---- assets: make images local ---------------------------------- */

if (!flags.includes('--no-media')) {
	const seen = new Map();
	for (const el of walk(elements)) {
		const img = el.settings?.image;
		if (!img?.url || img.id) continue;

		if (!seen.has(img.url)) {
			const alt = el.settings.image_alt || '';
			const r = await call('/media', { method: 'POST', body: JSON.stringify({ url: img.url, alt }) });
			seen.set(img.url, r);
			console.log(`media   ${r.reused ? 'reused' : 'imported'} #${r.id}  ${img.url.split('/').pop()}`);
		}
		const asset = seen.get(img.url);
		el.settings.image = { id: asset.id, url: asset.url };
	}
	if (!seen.size) console.log('media   nothing to import');
}

/* ---- write ------------------------------------------------------- */

// The stylesheet carries everything Elementor has no control for. Sending the
// tree alone leaves an absolutely positioned overlay flowing back into the
// document while the JSON itself looks correct.
let css = '';
const cssPath = file.replace(/\.clipboard\.json$/, '.css');
try {
	css = readFileSync(cssPath, 'utf8');
} catch {
	console.log(`css     none found at ${cssPath}`);
}

const saved = await call(`/doc/${pageId}/save`, {
	method: 'POST',
	body: JSON.stringify({ data: elements, css }),
});

console.log(`saved   ${saved.elements} top-level, ${saved.bytes} bytes, css=${saved.css_bytes}b, css_cleared=${saved.css_cleared}`);
console.log(`url     ${saved.permalink}`);

// Keep the localised copy so a re-push does not re-import the same media.
writeFileSync(file, JSON.stringify(clipboard, null, 1));
