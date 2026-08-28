/**
 * Visual diff — the only check that answers "does it look like the source".
 *
 * Every other test in this project asserts a property: is `transform` set, did
 * the class land, is `bottom` zero. All of those can pass while the page looks
 * wrong, because they never compare the result to the original. This does.
 *
 * Usage:
 *   node tools/diff.mjs <source-root> <page> <selector> <live-url> <live-selector> [width]
 *
 * Writes out/diff-source.png, out/diff-target.png, out/diff.png and prints a
 * band-by-band breakdown so the largest differences can be fixed first.
 */

import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { serve } from '../test/harness.mjs';

// Two shapes, matching tools/convert.mjs:
//   node tools/diff.mjs <root> <page> <selector> <live-url> <live-selector> [width]
//   node tools/diff.mjs <source-url> <selector> <live-url> <live-selector> [width]
const argv = process.argv.slice(2);
const sourceIsUrl = /^https?:/.test(argv[0]);

const [root, page, selector, liveUrl, liveSelector, widthArg] = sourceIsUrl
	? [argv[0], null, argv[1], argv[2], argv[3], argv[4]]
	: argv;

if (!root || !selector || !liveUrl || !liveSelector || (!sourceIsUrl && !page)) {
	console.error('usage: node tools/diff.mjs <source-root> <page> <selector> <live-url> <live-selector> [width]');
	console.error('   or: node tools/diff.mjs <source-url> <selector> <live-url> <live-selector> [width]');
	process.exit(1);
}

// Git Bash rewrites a leading-slash argument into a Windows path, so the page
// path may arrive with or without one.
const pagePath = sourceIsUrl ? null : '/' + String(page).replace(/^.*[\\/]/, '');

const WIDTH = Number(widthArg) || 1280;
const OUT = 'out';
mkdirSync(OUT, { recursive: true });

/** Screenshot one element, with animations frozen so the compare is stable. */
async function shoot(browser, url, sel, file) {
	const p = await browser.newPage({ viewport: { width: WIDTH, height: 1400 } });
	// `networkidle` never fires on a live WordPress site — analytics and
	// heartbeat keep connections open indefinitely.
	await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
	await p.waitForLoadState('load').catch(() => {});
	// A fixed settle beats waiting on every image: the live page is heavy
	// enough that holding promises for each one crashed the renderer.
	await p.waitForTimeout(3500);

	// Motion would make two runs differ for reasons that are not defects.
	// A sticky or fixed header is worse: it renders on top of the element once
	// Playwright scrolls it into view, so the screenshot contains site chrome
	// that belongs to neither the section nor the comparison.
	await p.addStyleTag({
		content: `
			*,*::before,*::after{animation:none!important;transition:none!important}
			/* The target page carries a theme header and footer. They are not
			   part of the section, so they must not reach the screenshot. */
			header,footer,.elementor-location-header,.elementor-location-footer{display:none!important}
		`,
	});
	await p.evaluate(() => {
		for (const el of document.querySelectorAll('body *')) {
			const pos = getComputedStyle(el).position;
			if (pos === 'fixed' || pos === 'sticky') el.style.setProperty('position', 'static', 'important');
		}
	});

	const el = p.locator(sel).first();
	if (!(await el.count())) {
		await p.close();
		throw new Error(`selector matched nothing: ${sel} on ${url}`);
	}
	await el.scrollIntoViewIfNeeded();
	await p.waitForTimeout(300);
	await el.screenshot({ path: file });

	const box = await el.boundingBox();
	await p.close();
	return box;
}

const browser = await chromium.launch();
// A live source needs no server of its own.
const { server, port } = sourceIsUrl ? { server: null, port: 0 } : await serve(root);

const srcFile = `${OUT}/diff-source.png`;
const tgtFile = `${OUT}/diff-target.png`;

const srcUrl = sourceIsUrl ? root : `http://127.0.0.1:${port}${pagePath}`;
const srcBox = await shoot(browser, srcUrl, selector, srcFile);
const tgtBox = await shoot(browser, `${liveUrl}${liveUrl.includes('?') ? '&' : '?'}cb=${Date.now()}`, liveSelector, tgtFile);

if (server) server.close();
await browser.close();

/* ---- compare ------------------------------------------------------ */

const src = PNG.sync.read(readFileSync(srcFile));
const tgt = PNG.sync.read(readFileSync(tgtFile));

console.log(`source  ${src.width}x${src.height}`);
console.log(`target  ${tgt.width}x${tgt.height}`);

const dw = Math.abs(src.width - tgt.width);
const dh = Math.abs(src.height - tgt.height);
if (dw > 2 || dh > 2) {
	console.log(`size differs by ${dw}x${dh}px — layout, not just styling`);
}

// Compare over the shared area; the rest is reported as a size difference.
const w = Math.min(src.width, tgt.width);
const h = Math.min(src.height, tgt.height);

const crop = (png) => {
	const out = new PNG({ width: w, height: h });
	PNG.bitblt(png, out, 0, 0, w, h, 0, 0);
	return out;
};

const a = crop(src);
const b = crop(tgt);
const diff = new PNG({ width: w, height: h });

const mismatched = pixelmatch(a.data, b.data, diff.data, w, h, { threshold: 0.15 });
writeFileSync(`${OUT}/diff.png`, PNG.sync.write(diff));

const total = w * h;
console.log(`\nmismatched pixels ${mismatched} / ${total}  (${((mismatched / total) * 100).toFixed(1)}%)`);

/* ---- where the differences are ------------------------------------ */

const BANDS = 10;
const bandHeight = Math.max(1, Math.floor(h / BANDS));
const rows = [];

for (let band = 0; band < BANDS; band++) {
	const y0 = band * bandHeight;
	const y1 = Math.min(h, y0 + bandHeight);
	let bad = 0;
	for (let y = y0; y < y1; y++) {
		for (let x = 0; x < w; x++) {
			const idx = (w * y + x) << 2;
			// pixelmatch paints differences red; anything non-transparent differs.
			if (diff.data[idx + 3] !== 0 && diff.data[idx] > 200 && diff.data[idx + 1] < 100) bad++;
		}
	}
	const area = (y1 - y0) * w;
	rows.push({ band, y: `${y0}-${y1}`, pct: (bad / area) * 100 });
}

console.log('\nworst regions (top to bottom):');
rows.sort((x, y) => y.pct - x.pct);
for (const r of rows.slice(0, 5)) {
	const bar = '#'.repeat(Math.round(r.pct / 3));
	console.log(`  y ${r.y.padEnd(11)} ${r.pct.toFixed(1).padStart(5)}%  ${bar}`);
}

console.log(`\nwrote ${OUT}/diff-source.png, ${OUT}/diff-target.png, ${OUT}/diff.png`);
