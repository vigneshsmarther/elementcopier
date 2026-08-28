/**
 * Capture inside an off-screen frame that is as wide as a phone or a tablet.
 *
 * The extension cannot resize the browser, and a breakpoint's real values can
 * only be read by rendering at that width — a rule inside `@media` still loses
 * to a plainer rule with higher specificity, so reading the rules alone gives
 * values the page never shows. A frame has its own viewport, so media queries
 * evaluate against its width and the page lays itself out accordingly.
 *
 * Injected into every frame of the tab, so it has to recognise its own: the
 * request travels in `window.name`, which the opener sets before the load and
 * which reads the same from an isolated world.
 */

(async () => {
	let request = null;
	try {
		request = JSON.parse(window.name || '');
	} catch {
		return;
	}
	if (!request || request.kind !== 'elementcopier-frame') return;

	try {
		const target = document.querySelector(request.selector);
		if (!target) {
			chrome.runtime.sendMessage({ type: 'frame-result', ...request, error: 'selector matched nothing' });
			return;
		}

		target.scrollIntoView({ block: 'center', behavior: 'instant' });
		await new Promise((r) => setTimeout(r, 1200));

		const { capture } = await import(chrome.runtime.getURL('lib/capture.js'));
		chrome.runtime.sendMessage({
			type: 'frame-result',
			...request,
			ir: capture(target, { selection: request.selector }),
		});
	} catch (error) {
		chrome.runtime.sendMessage({ type: 'frame-result', ...request, error: error.message });
	}
})();
