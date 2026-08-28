/**
 * Capture smoke test against a real page.
 *
 * The ROX hover card is the chosen fixture because it exercises the two things
 * the IR exists to model: a transform-on-hover with no Elementor equivalent,
 * and an overlay whose hover is triggered by its ancestor rather than itself.
 */

import { chromium } from 'playwright';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';

const ROOT = 'D:/Scarp/rox-hitech.com';
const PAGE_PATH = '/Enterprise_IT_Infrastructure.html';
const MODULE = 'D:/Scarp/html2elementor/capture/capture.js';

const MIME = {
	'.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
	'.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
	'.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff',
};

/**
 * Serve the scrape over HTTP. Under file://, Chromium treats every stylesheet
 * as cross-origin and `cssRules` throws — the capture would silently see only
 * inline <style> rules and look like it worked.
 */
function serve(root) {
	const server = createServer((req, res) => {
		const rel = decodeURIComponent(req.url.split('?')[0]);
		const path = normalize(join(root, rel));
		if (!path.startsWith(normalize(root)) || !existsSync(path) || statSync(path).isDirectory()) {
			res.writeHead(404).end('not found');
			return;
		}
		res.writeHead(200, { 'Content-Type': MIME[extname(path).toLowerCase()] || 'application/octet-stream' });
		res.end(readFileSync(path));
	});
	return new Promise((resolve) => {
		server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
	});
}

function asClassicScript(path) {
	return readFileSync(path, 'utf8')
		.replace(/^export default capture;\s*$/m, 'window.__capture = capture;')
		.replace(/^export function capture/m, 'function capture');
}

const results = [];
function check(name, pass, detail = '') {
	results.push({ name, pass, detail });
	console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

const { server, port } = await serve(ROOT);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

await page.goto(`http://127.0.0.1:${port}${PAGE_PATH}`, { waitUntil: 'load' });
await page.addScriptTag({ content: asClassicScript(MODULE) });

const ir = await page.evaluate(() => {
	const card = document.querySelector('.vertical-card');
	return window.__capture(card, { selection: '.vertical-card' });
});

await browser.close();
server.close();

/* ---------------------------------------------------------------- */

const root = ir.root;
const flat = [];
(function walk(n) {
	flat.push(n);
	n.children.forEach(walk);
})(root);

const layersOf = (n) => n.layers || [];
const hoverLayers = (n) => layersOf(n).filter((l) => l.state === 'hover');

check('IR version present', ir.ir_version === '1.0', ir.ir_version);
check('rules scanned', ir.meta.rules_scanned > 0, `${ir.meta.rules_scanned} rules`);
check('no inaccessible sheets', ir.meta.inaccessible_sheets.length === 0,
	ir.meta.inaccessible_sheets.join(', ') || 'none');

// --- structure -----------------------------------------------------
check('root is a box', root.role === 'box', root.role);
check('captured a subtree', flat.length >= 4, `${flat.length} nodes`);

const heading = flat.find((n) => n.tag === 'h3');
const img = flat.find((n) => n.tag === 'img');
const overlay = flat.find((n) => n.tag === 'a');

check('heading captured as text', heading && heading.role === 'text', heading?.role);
check('heading keeps html and text', !!heading?.content?.html && !!heading?.content?.text,
	heading?.content?.text?.slice(0, 30));
check('heading <br> preserved in html', /<br\s*\/?>/i.test(heading?.content?.html || ''),
	heading?.content?.html);
check('image captured as media', img && img.role === 'media', img?.role);
check('image asset registered', !!img?.asset && !!ir.assets[img.asset],
	ir.assets[img?.asset]?.src?.split('/').pop());

// --- the two layers that matter ------------------------------------
const cardHover = hoverLayers(root);
const selfHover = cardHover.find((l) => l.trigger === 'self');

check('card has a self-triggered hover layer', !!selfHover,
	cardHover.map((l) => l.trigger).join(', ') || 'none');
check('card hover carries transform',
	!!selfHover && Object.keys(selfHover.props).some((p) => p.startsWith('transform')),
	selfHover ? Object.keys(selfHover.props).filter(p => p.startsWith('transform')).join(', ') : '');

const overlayHover = hoverLayers(overlay || {});
const ancestorTriggered = overlayHover.find((l) => l.trigger && l.trigger !== 'self');

check('overlay has an ancestor-triggered hover layer', !!ancestorTriggered,
	overlayHover.map((l) => l.trigger).join(', ') || 'none');
check('overlay hover trigger is the card',
	ancestorTriggered?.trigger === root.id,
	`trigger=${ancestorTriggered?.trigger} root=${root.id}`);
check('overlay hover sets bottom to 0',
	ancestorTriggered?.props?.bottom === '0px' || ancestorTriggered?.props?.bottom === '0',
	`bottom=${ancestorTriggered?.props?.bottom}`);
check('overlay hover layer is minimal (authored only)',
	ancestorTriggered && Object.keys(ancestorTriggered.props).length <= 4,
	`${Object.keys(ancestorTriggered?.props || {}).length} props: ${Object.keys(ancestorTriggered?.props || {}).join(', ')}`);

// --- longhand expansion --------------------------------------------
const base = layersOf(root).find((l) => l.state === 'base' && l.target === 'self');
check('base layer is longhand (no `padding` shorthand)',
	base && !('padding' in base.props) && 'padding-top' in base.props,
	Object.keys(base?.props || {}).length + ' props');

const overlayBase = layersOf(overlay || {}).find((l) => l.state === 'base' && l.target === 'self');
check('transition expanded to longhand',
	overlayBase && 'transition-property' in overlayBase.props,
	overlayBase?.props?.['transition-property']);

// --- provenance -----------------------------------------------------
check('hover layer records its source selector',
	!!ancestorTriggered?.origin?.selector,
	ancestorTriggered?.origin?.selector);

/* ---------------------------------------------------------------- */

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
