/** Shared test rig: static server + capture in a real browser. */

import { chromium } from 'playwright';
import { BREAKPOINTS, mergeBreakpoint, refineBand } from '../capture/breakpoints.mjs';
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

/**
 * Capture from a page already on the web.
 *
 * A local copy is a copy: its scripts may not run, its fonts may not load, and
 * a saved page can differ from the one visitors see. Reading the live page
 * removes that gap, and it is what the extension does anyway.
 */
export async function captureUrl(url, selector, modulePath, width = 1280) {
	const browser = await chromium.launch();
	const page = await browser.newPage({ viewport: { width, height: 900 } });

	await page.goto(url, { waitUntil: 'load', timeout: 60000 });

	// A long page loads its images as it is scrolled. Sweeping to the bottom
	// and back gives every one of them a chance to start before the section is
	// measured, so an image below the fold is not captured as an empty box.
	await page.evaluate(async () => {
		for (let y = 0; y < document.body.scrollHeight; y += 600) {
			window.scrollTo(0, y);
			await new Promise((r) => setTimeout(r, 120));
		}
		window.scrollTo(0, 0);
	});
	await page.waitForTimeout(1200);

	const ir = await captureSettled(page, selector, modulePath);
	await browser.close();
	return ir;
}

export async function captureIn(root, pagePath, selector, modulePath, width = 1280) {
	const { server, port } = await serve(root);
	const browser = await chromium.launch();
	// Capture and visual comparison must use the same viewport: a width
	// measured at one is simply wrong at another.
	const page = await browser.newPage({ viewport: { width, height: 900 } });

	await page.goto(`http://127.0.0.1:${port}${pagePath}`, { waitUntil: 'load' });

	const ir = await captureSettled(page, selector, modulePath);

	await browser.close();
	server.close();
	return ir;
}

/**
 * Scroll to the section, wait for it to stop changing, then capture it.
 *
 * A page shows its final state only once the section has been scrolled to:
 * counters count up, reveals fade in, lazy images load. Capturing without
 * scrolling records the state before any of that — a counter reading "0" where
 * the page shows 300 — and the conversion is faithful to a moment no visitor
 * ever sees.
 */
async function captureSettled(page, selector, modulePath) {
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

	const grab = () =>
		page.evaluate((sel) => {
			const el = document.querySelector(sel);
			if (!el) throw new Error('selector matched nothing: ' + sel);
			return window.__capture(el, { selection: sel });
		}, selector);

	const ir = await grab();

	// Measure the narrower widths rather than reason about the source's media
	// rules. A rule inside `@media` still loses to a plainer rule with higher
	// specificity, so reading the rules alone gives values the page never
	// shows. Rendering at the width and reading what came out cannot be wrong
	// in that way.
	const view = page.viewportSize();
	const measure = async (width) => {
		await page.setViewportSize({ width, height: view.height });
		await page.waitForTimeout(600);
		await page.addScriptTag({ content: asClassicScript(modulePath) });
		return grab();
	};

	for (const bp of BREAKPOINTS) {
		const reading = await measure(bp.measureAt);
		mergeBreakpoint(ir, reading, bp.appliesUpTo, bp.label);
		// A band Elementor draws is not a band the source has to respect.
		await refineBand(ir, bp, reading, measure);
	}
	await page.setViewportSize(view);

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
