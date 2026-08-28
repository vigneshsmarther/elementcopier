/** Shared test rig: static server + capture in a real browser. */

import { chromium } from 'playwright';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';

const MIME = {
	'.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
	'.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
	'.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff',
};

/**
 * Serve a directory over HTTP.
 *
 * Under file://, Chromium treats every stylesheet as cross-origin and
 * `cssRules` throws — a capture would silently see only inline <style> rules
 * and still look successful.
 */
export function serve(root) {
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

/** capture.js is an ES module; the page needs it as a classic script. */
export function asClassicScript(path) {
	return readFileSync(path, 'utf8')
		.replace(/^export default capture;\s*$/m, 'window.__capture = capture;')
		.replace(/^export function capture/m, 'function capture');
}

export async function captureIn(root, pagePath, selector, modulePath, width = 1280) {
	const { server, port } = await serve(root);
	const browser = await chromium.launch();
		// Capture and visual comparison must use the same viewport: a width
	// measured at one is simply wrong at another.
	const page = await browser.newPage({ viewport: { width, height: 900 } });

	await page.goto(`http://127.0.0.1:${port}${pagePath}`, { waitUntil: 'load' });
	await page.addScriptTag({ content: asClassicScript(modulePath) });

	const ir = await page.evaluate((sel) => {
		const el = document.querySelector(sel);
		if (!el) throw new Error('selector matched nothing: ' + sel);
		return window.__capture(el, { selection: sel });
	}, selector);

	await browser.close();
	server.close();
	return ir;
}

export function makeChecker() {
	const results = [];
	const check = (name, pass, detail = '') => {
		results.push({ name, pass });
		console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
	};
	check.finish = () => {
		const failed = results.filter((r) => !r.pass);
		console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
		process.exit(failed.length ? 1 : 0);
	};
	return check;
}
