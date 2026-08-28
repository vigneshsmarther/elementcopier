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

		const [{ capture }, { emit }] = await Promise.all([
			import(chrome.runtime.getURL('lib/capture.js')),
			import(chrome.runtime.getURL('lib/emitter.mjs')),
		]);

		const ir = capture(target);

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
})();
