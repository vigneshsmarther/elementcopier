/**
 * Run the conversion in the page.
 *
 * The capture reads `document.styleSheets`, so it has to run where the page's
 * stylesheets are readable — the same document, after they have loaded. The
 * emitter is pure and could run anywhere, but running it here keeps the whole
 * conversion in one place and means only the result crosses back.
 *
 * Injected on demand and returns its result through a message, because an
 * injected function's return value cannot carry structured data reliably once
 * it grows past a few kilobytes.
 */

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

(async () => {
	const { selector, requestId } = window.__elementcopierRequest || {};
	delete window.__elementcopierRequest;

	const done = (payload) =>
		chrome.runtime.sendMessage({ type: 'convert-result', requestId, ...payload });

	try {
		const target = document.querySelector(selector);
		if (!target) {
			done({ error: `The element is no longer on the page (${selector}).` });
			return;
		}

		// A page shows its final state only once the section has been scrolled
		// to: counters count up, reveals fade in, lazy images load. Converting
		// without scrolling records a moment no visitor ever sees.
		target.scrollIntoView({ block: 'center', behavior: 'instant' });
		await settle(target);

		const [{ capture }, { emit }, breakpoints] = await Promise.all([
			import(chrome.runtime.getURL('lib/capture.js')),
			import(chrome.runtime.getURL('lib/emitter.mjs')),
			import(chrome.runtime.getURL('lib/breakpoints.mjs')),
		]);

		const ir = capture(target, { selection: selector });

		// A breakpoint's real values can only be read by rendering at that
		// width. The browser cannot be resized from here, but a frame has a
		// viewport of its own, so the page laid out at a phone's width can be
		// read out of one.
		await measureBreakpoints(ir, selector, breakpoints, requestId);

		// Assets are still relative to the page they came from. An Elementor
		// paste runs in the browser and never resolves them, so a converted
		// section arrives with every image broken unless they are absolute.
		for (const asset of Object.values(ir.assets || {})) {
			if (asset.src) asset.src = new URL(asset.src, location.href).href;
			if (asset.srcset) {
				asset.srcset = asset.srcset
					.split(',')
					.map((part) => {
						const [url, ...rest] = part.trim().split(/\s+/);
						return [new URL(url, location.href).href, ...rest].join(' ');
					})
					.join(', ');
			}
		}

		const { clipboard, stylesheet, report } = emit(ir);

		done({
			clipboard,
			stylesheet,
			report,
			breakpointNotes: ir.meta.breakpoint_notes || [],
			summary: {
				selector,
				elements: countElements(clipboard.elements),
				native: report.native,
				css: report.css,
				unsupported: report.unsupported.length,
				cssBytes: stylesheet.length,
			},
		});
	} catch (error) {
		done({ error: `${error.message}\n${(error.stack || '').split('\n').slice(1, 3).join('\n')}` });
	}

	function countElements(elements) {
		return elements.reduce((n, el) => n + 1 + countElements(el.elements || []), 0);
	}

	/**
	 * Render the page again in an off-screen frame at each narrower width, and
	 * fold what differs into the conversion.
	 *
	 * A site may refuse to be framed. That costs the breakpoints, not the
	 * conversion, so it is recorded and the rest carries on: a section that is
	 * right at one width beats no section at all.
	 */
	async function measureBreakpoints(ir, sel, breakpoints, id) {
		// One frame per reading, torn down each time: `refineBand` asks for
		// several while it looks for the width the source actually changes at.
		const measure = async (width) => {
			let frame;
			try {
				return await captureInFrame(width, sel, id, (f) => (frame = f));
			} finally {
				if (frame) frame.remove();
			}
		};

		for (const bp of breakpoints.BREAKPOINTS) {
			let frame;
			try {
				const narrow = await captureInFrame(bp.measureAt, sel, id, (f) => (frame = f));
				if (narrow) {
					breakpoints.mergeBreakpoint(ir, narrow, bp.appliesUpTo, bp.label);
					await breakpoints.refineBand(ir, bp, narrow, measure);
				}
			} catch (error) {
				ir.meta.breakpoint_notes = ir.meta.breakpoint_notes || [];
				ir.meta.breakpoint_notes.push(`${bp.label}: not measured — ${error.message}`);
			} finally {
				if (frame) frame.remove();
			}
		}
	}

	function captureInFrame(width, sel, id, keep) {
		return new Promise((resolve, reject) => {
			const frame = document.createElement('iframe');
			keep(frame);

			// The request travels in the frame's name: an injected script runs
			// in an isolated world and cannot be handed arguments, but
			// `window.name` reads the same from either world.
			frame.name = JSON.stringify({
				kind: 'elementcopier-frame',
				selector: sel,
				requestId: id,
				width,
			});
			frame.setAttribute('aria-hidden', 'true');
			frame.style.cssText =
				`position:fixed;left:-20000px;top:0;width:${width}px;height:900px;border:0;visibility:hidden`;

			const done = (fn) => (value) => {
				chrome.runtime.onMessage.removeListener(listener);
				clearTimeout(timer);
				fn(value);
			};
			const finish = done(resolve);
			const fail = done(reject);

			const listener = (message) => {
				if (message.type !== 'frame-result' || message.requestId !== id || message.width !== width) return;
				if (message.error) fail(new Error(message.error));
				else finish(message.ir);
			};
			chrome.runtime.onMessage.addListener(listener);

			const timer = setTimeout(() => fail(new Error('the page did not render in a frame')), 20000);

			frame.addEventListener('load', () => {
				// The frame is same-origin, but only the worker can inject into
				// it: a script tag added here would face the page's own policy.
				chrome.runtime.sendMessage({ type: 'capture-frames' });
			});
			frame.addEventListener('error', () => fail(new Error('the frame failed to load')));

			frame.src = location.href;
			document.body.appendChild(frame);
		});
	}
})();
