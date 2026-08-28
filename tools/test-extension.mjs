/**
 * Load the extension in a real browser and convert a real page with it.
 *
 * The engine is already covered by the harness; what is unproven here is the
 * plumbing — whether the modules load from an extension URL, whether the
 * picker's selector finds its element again, and whether the conversion
 * survives the trip back. None of that shows up in a syntax check.
 *
 * Usage: node tools/test-extension.mjs
 */

import { chromium } from 'playwright';
import { serve } from '../test/harness.mjs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ext = new URL('../extension', import.meta.url).pathname.replace(/^\//, '');
const { server, port } = await serve('D:/Scarp/rox-hitech.com');

const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'ec-')), {
	headless: false,
	args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
	viewport: { width: 1280, height: 900 },
});

let failures = 0;
const check = (name, ok, detail = '') => {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
	if (!ok) failures++;
};

// The worker registers on first load; give it a moment to appear.
let worker = context.serviceWorkers()[0];
if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 15000 });
check('service worker started', !!worker, worker?.url().split('/').pop());

const page = await context.newPage();
await page.goto(`http://127.0.0.1:${port}/Enterprise_IT_Infrastructure.html`, { waitUntil: 'load' });
await page.waitForTimeout(2000);

// A worker cannot message itself — `sendMessage` reaches other extension
// contexts only — so the popup drives it, exactly as it does in use.
const extensionId = new URL(worker.url()).host;
const popup = await context.newPage();
await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);
await popup.waitForTimeout(300);

const tabId = await worker.evaluate(async (url) => {
	const [tab] = await chrome.tabs.query({ url });
	return tab?.id;
}, `http://127.0.0.1:${port}/*`);
check('found the tab', typeof tabId === 'number', String(tabId));

/* ---- the picker ---------------------------------------------------- */

await popup.evaluate((id) => chrome.runtime.sendMessage({ type: 'start-picking', tabId: id }), tabId);
await page.waitForTimeout(1000);

check(
	'picker drew its highlight',
	await page.evaluate(() => !!document.getElementById('elementcopier-highlight'))
);

// Hovering the element itself, rather than coordinates measured earlier:
// scrolling moves the page, and a box read before the scroll points somewhere
// else afterwards.
await page.bringToFront();
const card = await page.$('.vertical-card');
await card.hover();
await page.waitForTimeout(400);

const readLabel = () =>
	page.evaluate(() => document.getElementById('elementcopier-label')?.textContent || '');

const labelled = await readLabel();
check('picker labelled what is under the pointer', labelled.length > 0, labelled);

// The element under the pointer is a heading inside the card, not the card.
// Widening is the normal way to reach it, so the test uses it.
let widened = labelled;
for (let i = 0; i < 6 && !widened.includes('vertical-card'); i++) {
	await page.keyboard.press('ArrowUp');
	await page.waitForTimeout(150);
	widened = await readLabel();
}
check('ArrowUp widens the selection', widened.includes('vertical-card'), widened);

await page.keyboard.press('Enter');

/* ---- the conversion ------------------------------------------------ */

let state = null;
for (let i = 0; i < 40; i++) {
	state = await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'get-state' }));
	if (state.result || state.error) break;
	await page.waitForTimeout(500);
}

check('conversion finished', !!state?.result, state?.error || '');

if (state?.result) {
	const s = state.result.summary;
	console.log(`      ${JSON.stringify(s)}`);
	check('produced elements', s.elements > 5, `${s.elements} elements`);
	check('produced a stylesheet', s.cssBytes > 100, `${s.cssBytes} bytes`);
	check('nothing unsupported', s.unsupported === 0, String(s.unsupported));
	check('images made absolute', JSON.stringify(state.result.clipboard).includes('http://127.0.0.1'));

	const overlay = JSON.stringify(state.result.clipboard).includes('dbr-target');
	check('ancestor-triggered hover survived', overlay);

	// Read the widget rather than the serialised tree: a regex over JSON also
	// matches across unrelated elements, which passes for the wrong reason.
	const widgets = [];
	(function collect(list) {
		for (const el of list) {
			widgets.push(el);
			collect(el.elements || []);
		}
	})(state.result.clipboard.elements);

	const run = widgets.find(
		(w) => w.widgetType === 'html' && /Infrastructure as strategic/.test(w.settings?.html || '')
	);
	check('inline run kept as one widget', !!run);

	// A breakpoint's values are measured by rendering at that width, which the
	// extension does in an off-screen frame. Without it every conversion would
	// carry desktop values onto a phone.
	const notes = state.result.breakpointNotes;
	check('breakpoints were measured', Array.isArray(notes) && notes.length >= 2,
		notes ? notes.join(' | ') : 'no note');
	check('its icon is drawn, not a font class', !!run && run.settings.html.includes('<svg'));
	check('its line breaks survived', !!run && run.settings.html.includes('<br>'));
}

/* ---- the push ------------------------------------------------------ */

// Only when a target is offered, because it replaces that page's content.
const { WP_SITE, WP_USER, WP_PASS, WP_PAGE } = process.env;
if (state?.result && WP_SITE && WP_USER && WP_PASS && WP_PAGE) {
	await popup.evaluate(
		(creds) => chrome.storage.local.set(creds),
		{ site: WP_SITE, user: WP_USER, password: WP_PASS }
	);

	const pushed = await popup.evaluate(
		(id) => chrome.runtime.sendMessage({ type: 'push', pageId: id }),
		Number(WP_PAGE)
	);

	check('push succeeded', pushed.ok, pushed.error || pushed.permalink || '');
	if (pushed.ok) {
		check('push carried the stylesheet', pushed.css_bytes > 100, `${pushed.css_bytes} bytes`);
		// The source here is a local server, so the site cannot fetch its
		// images. The push has to survive that, and say which ones it lost.
		check(
			'an image the site cannot fetch does not stop the push',
			pushed.imported + (pushed.failed?.length || 0) > 0,
			`${pushed.imported} imported, ${pushed.failed?.length || 0} stayed remote`
		);
	}
} else {
	console.log('SKIP  push — set WP_SITE, WP_USER, WP_PASS and WP_PAGE to test it');
}

/* ---- picking can be abandoned -------------------------------------- */

await popup.evaluate((id) => chrome.runtime.sendMessage({ type: 'start-picking', tabId: id }), tabId);
await page.waitForTimeout(600);
await page.bringToFront();
await page.keyboard.press('Escape');
await page.waitForTimeout(400);
check(
	'Escape removes the picker',
	await page.evaluate(() => !document.getElementById('elementcopier-highlight'))
);

console.log(`\n${failures ? failures + ' check(s) failed' : 'all checks passed'}`);

server.close();
await context.close();
process.exit(failures ? 1 : 0);
