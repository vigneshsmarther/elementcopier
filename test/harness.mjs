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

const SETTLE_SOURCE = `
/**
 * Wait until a section stops changing.
 *
 * A page reaches its final state at its own pace: a counter counts up over
 * seconds, a reveal fades in, an image loads late. A fixed wait is a guess
 * that is either too short — capturing a counter reading 96 on its way to 300
 * — or wasted on a page that was ready immediately. Watching for mutations
 * answers the actual question.
 *
 * The cap matters as much as the quiet period: a carousel that plays on a loop
 * never stops changing, and waiting for it would never return.
 */
/**
 * Stop any slider inside the target before waiting for it to be still.
 *
 * A carousel that plays on a loop never stops changing, so waiting for quiet
 * waits for the cap and then captures mid-transition: half a slide in view,
 * the track translated to an arbitrary offset. Its structure is what a
 * conversion wants, not a moment of playback, so autoplay is stopped and the
 * track returned to its first slide.
 *
 * A slider whose instance is not reachable cannot be stopped. Waiting on it
 * would be worse than not waiting, so it is reported as still moving.
 */
function quietSliders(target) {
	const roots = [target, ...target.querySelectorAll('.swiper, .slick-slider')];
	let moving = false;

	for (const root of roots) {
		const isSlider = root.classList?.contains('swiper') || root.classList?.contains('slick-slider');
		if (!isSlider) continue;

		try {
			if (root.swiper) {
				root.swiper.autoplay?.stop();
				root.swiper.slideTo(0, 0, false);
			} else if (window.jQuery && root.classList.contains('slick-slider')) {
				window.jQuery(root).slick('slickPause');
				window.jQuery(root).slick('slickGoTo', 0, true);
			} else {
				moving = true;
			}
		} catch (e) {
			moving = true;
		}
	}

	return moving;
}

function settle(target, quiet = 1200, cap = 10000) {
	if (quietSliders(target)) return Promise.resolve();

	return new Promise((resolve) => {
		let timer;
		const stop = () => {
			observer.disconnect();
			clearTimeout(timer);
			clearTimeout(capTimer);
			resolve();
		};

		const observer = new MutationObserver(() => {
			clearTimeout(timer);
			timer = setTimeout(stop, quiet);
		});

		observer.observe(target, {
			subtree: true,
			childList: true,
			characterData: true,
			attributes: true,
		});

		timer = setTimeout(stop, quiet);
		const capTimer = setTimeout(stop, cap);
	});
}
`;

export async function captureIn(root, pagePath, selector, modulePath, width = 1280) {
	const { server, port } = await serve(root);
	const browser = await chromium.launch();
		// Capture and visual comparison must use the same viewport: a width
	// measured at one is simply wrong at another.
	const page = await browser.newPage({ viewport: { width, height: 900 } });

	await page.goto(`http://127.0.0.1:${port}${pagePath}`, { waitUntil: 'load' });

	// A page shows its final state only once the section has been scrolled to:
	// counters count up, reveals fade in, lazy images load. Capturing without
	// scrolling records the state before any of that — a counter reading "0"
	// where the page shows 300 — and the conversion is faithful to a moment no
	// visitor ever sees.
	const target = await page.$(selector);
	if (target) await target.scrollIntoViewIfNeeded();
	await page.evaluate(
		([sel, source]) => {
			const el = document.querySelector(sel);
			if (!el) return null;
			// eslint-disable-next-line no-new-func
			return new Function(`${source}; return settle(arguments[0]);`)(el);
		},
		[selector, SETTLE_SOURCE]
	);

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
