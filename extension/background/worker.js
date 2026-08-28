/**
 * Background worker — holds the conversion and talks to WordPress.
 *
 * The popup closes whenever the user clicks the page, which is exactly what
 * picking an element requires, so no state can live there. It lives here.
 *
 * The push to WordPress also runs here: a content script's fetch is subject to
 * the page's CORS rules, while an extension worker with host permissions is
 * not, so the same request fails from the page and succeeds from here.
 */

const state = {
	tabId: null,
	picking: false,
	result: null, // { clipboard, stylesheet, report, summary }
	error: null,
	label: null,
};

const pending = new Map();

/* ---- picking ----------------------------------------------------- */

async function startPicking(tabId) {
	state.tabId = tabId;
	state.picking = true;
	state.result = null;
	state.error = null;
	state.label = null;

	await chrome.scripting.executeScript({
		target: { tabId },
		files: ['content/picker.js'],
	});
}

async function convert(tabId, selector) {
	const requestId = String(Date.now());

	const finished = new Promise((resolve) => pending.set(requestId, resolve));

	// The selector is handed over on the window rather than as an argument,
	// because the conversion runs as a file injection and files take none.
	await chrome.scripting.executeScript({
		target: { tabId },
		func: (sel, id) => {
			window.__elementcopierRequest = { selector: sel, requestId: id };
		},
		args: [selector, requestId],
	});

	await chrome.scripting.executeScript({ target: { tabId }, files: ['content/convert.js'] });

	return finished;
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
	if (message.type === 'picker-cancelled') {
		state.picking = false;
		notify();
		return;
	}

	if (message.type === 'picker-chose') {
		state.picking = false;
		state.label = message.label;
		notify();

		convert(sender.tab.id, message.path).then((result) => {
			if (result.error) {
				state.error = result.error;
				state.result = null;
			} else {
				state.error = null;
				state.result = result;
			}
			notify();
		});
		return;
	}

	// A narrow frame has loaded and needs the capture script. Only the worker
	// can put it there: a script tag added by the page would face the page's
	// own content policy, while an injected one is exempt.
	if (message.type === 'capture-frames') {
		chrome.scripting
			.executeScript({
				target: { tabId: sender.tab.id, allFrames: true },
				files: ['content/frame-capture.js'],
			})
			.catch(() => {});
		return;
	}

	if (message.type === 'frame-result') {
		// Relayed to the top frame, which is waiting for it.
		chrome.tabs.sendMessage(sender.tab.id, message, { frameId: 0 }).catch(() => {});
		return;
	}

	if (message.type === 'convert-result') {
		const resolve = pending.get(message.requestId);
		if (resolve) {
			pending.delete(message.requestId);
			resolve(message);
		}
		return;
	}

	if (message.type === 'get-state') {
		respond(state);
		return true;
	}

	if (message.type === 'start-picking') {
		startPicking(message.tabId).catch((e) => {
			state.picking = false;
			state.error = `Cannot run on this page: ${e.message}`;
			notify();
		});
		return;
	}

	if (message.type === 'push') {
		push(message.pageId)
			.then((r) => respond({ ok: true, ...r }))
			.catch((e) => respond({ ok: false, error: e.message }));
		return true;
	}

	return false;
});

/** Tell the popup something changed, and do not care if it is closed. */
function notify() {
	chrome.runtime.sendMessage({ type: 'state-changed' }).catch(() => {});
}

/* ---- push to WordPress ------------------------------------------- */

/**
 * Send the conversion to a page on the target site.
 *
 * A conversion has two halves. Pasting the tree alone leaves behind every rule
 * Elementor has no control for, and the result looks broken while the JSON
 * itself is correct — so the stylesheet goes with it, and images are pulled
 * into the media library on the way.
 */
async function push(pageId) {
	if (!state.result) throw new Error('Nothing converted yet.');

	const { site, user, password } = await chrome.storage.local.get(['site', 'user', 'password']);
	if (!site || !user || !password) {
		throw new Error('Set the site and application password in the options first.');
	}

	const api = `${site.replace(/\/$/, '')}/wp-json/design-bridge/v1`;
	const auth = 'Basic ' + btoa(`${user}:${password}`);

	const call = async (path, init = {}) => {
		const res = await fetch(api + path, {
			...init,
			headers: { Authorization: auth, 'Content-Type': 'application/json', ...(init.headers || {}) },
		});
		const text = await res.text();
		let body;
		try {
			body = JSON.parse(text);
		} catch {
			throw new Error(`${path}: the site did not return JSON (${res.status}). Is Design Bridge active?`);
		}
		if (!res.ok) throw new Error(`${path}: ${body.message || body.code || res.status}`);
		return body;
	};

	await call('/ping');

	// Deep copy: the media ids are written into the tree, and the stored
	// conversion has to stay pushable to a second page afterwards.
	const elements = JSON.parse(JSON.stringify(state.result.clipboard.elements));

	const seen = new Map();
	const failed = [];
	let imported = 0;

	for (const el of walk(elements)) {
		const image = el.settings?.image;
		if (!image?.url || image.id) continue;

		if (!seen.has(image.url)) {
			// One image the site cannot fetch — a local address, a 403, a file
			// that has moved — must not cost the whole conversion. The element
			// keeps the remote URL, which still renders, and the image is named
			// so it can be dealt with rather than discovered later.
			try {
				seen.set(
					image.url,
					await call('/media', {
						method: 'POST',
						body: JSON.stringify({ url: image.url, alt: el.settings.image_alt || '' }),
					})
				);
				imported++;
			} catch (error) {
				seen.set(image.url, null);
				failed.push(`${image.url.split('/').pop()}: ${error.message.replace(/^\/media: /, '')}`);
			}
		}

		const asset = seen.get(image.url);
		if (asset) el.settings.image = { id: asset.id, url: asset.url };
	}

	const saved = await call(`/doc/${pageId}/save`, {
		method: 'POST',
		body: JSON.stringify({ data: elements, css: state.result.stylesheet }),
	});

	return { imported, failed, ...saved };
}

function* walk(elements) {
	for (const el of elements) {
		yield el;
		yield* walk(el.elements || []);
	}
}
