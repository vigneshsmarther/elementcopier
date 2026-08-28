/**
 * Capture a section from a page and write pasteable Elementor output.
 *
 * Usage:
 *   node tools/convert.mjs <root-dir> <page-path> <selector> <out-name> [public-base-url]
 *
 * The capture runs against a local server, so asset URLs come back pointing at
 * 127.0.0.1. Pass the public base URL and they are rewritten to absolute links
 * that will actually resolve once pasted.
 */

import { captureIn, captureUrl } from '../test/harness.mjs';
import { emit } from '../emit/emitter.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Two shapes: a local root plus a page, or a single live URL.
//   node tools/convert.mjs <root> <page> <selector> <out-name> [public-base]
//   node tools/convert.mjs <url> <selector> <out-name>
const args = process.argv.slice(2);
const live = /^https?:\/\//.test(args[0]);

const [root, pagePath, selector, outName, publicBase] = live
	? [args[0], null, args[1], args[2], null]
	: args;

if (!root || !selector || !outName || (!live && !pagePath)) {
	console.error('usage: node tools/convert.mjs <root> <page> <selector> <out-name> [public-base-url]');
	console.error('   or: node tools/convert.mjs <url> <selector> <out-name>');
	process.exit(1);
}

const MODULE = new URL('../capture/capture.js', import.meta.url).pathname.replace(/^\//, '');

// Git Bash rewrites a leading-slash argument into a Windows path, so the page
// path may arrive with or without one.
const page = '/' + String(pagePath).replace(/^.*[\\/]/, '');

const ir = live
	? await captureUrl(root, selector, MODULE)
	: await captureIn(root, page, selector, MODULE);

// A live capture already holds absolute URLs; only a local one needs rewriting.
if (publicBase) {
	const origin = new URL(ir.meta.source_url).origin;
	const swap = (s) => (typeof s === 'string' ? s.split(origin).join(publicBase.replace(/\/$/, '')) : s);
	for (const asset of Object.values(ir.assets)) {
		asset.src = swap(asset.src);
		asset.srcset = swap(asset.srcset);
	}
	ir.meta.source_url = swap(ir.meta.source_url);
}

const { clipboard, stylesheet, report } = emit(ir);

const outDir = join(process.cwd(), 'out');
mkdirSync(outDir, { recursive: true });

writeFileSync(join(outDir, `${outName}.clipboard.json`), JSON.stringify(clipboard, null, 1));
writeFileSync(join(outDir, `${outName}.css`), stylesheet);
writeFileSync(join(outDir, `${outName}.ir.json`), JSON.stringify(ir, null, 1));
writeFileSync(join(outDir, `${outName}.report.json`), JSON.stringify(report, null, 1));

const count = (el) => 1 + (el.elements || []).reduce((n, c) => n + count(c), 0);

console.log(`elements        ${clipboard.elements.reduce((n, e) => n + count(e), 0)}`);
console.log(`native settings ${report.native}`);
console.log(`css fallbacks   ${report.css}`);
console.log(`unsupported     ${report.unsupported.length}`);
for (const u of report.unsupported) console.log(`  - ${u.node}: ${u.reason}`);
console.log(`\nwrote out/${outName}.{clipboard.json,css,ir.json,report.json}`);
