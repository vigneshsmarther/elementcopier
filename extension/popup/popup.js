/**
 * Popup — start a pick, then show and place the result.
 *
 * The popup closes the moment the user clicks the page, which is exactly what
 * picking requires, so it owns no state. It reads the worker's state on open
 * and again whenever the worker says something changed.
 */

const el = (id) => document.getElementById(id);

const ELEMENTOR_CLIPBOARD = 'elementor';

async function render() {
	const state = await chrome.runtime.sendMessage({ type: 'get-state' });

	const status = el('status');
	const result = el('result');

	if (state.error) {
		status.hidden = false;
		status.classList.add('error');
		el('statusText').textContent = state.error;
		result.hidden = true;
		el('pick').disabled = false;
		return;
	}

	status.classList.remove('error');

	if (state.picking) {
		status.hidden = false;
		el('statusText').textContent = 'Pick a section on the page.';
		result.hidden = true;
		el('pick').disabled = true;
		return;
	}

	el('pick').disabled = false;

	if (!state.result) {
		status.hidden = true;
		result.hidden = true;
		return;
	}

	const s = state.result.summary;
	status.hidden = false;
	el('statusText').textContent = state.label || s.selector;

	el('summary').innerHTML = '';
	const rows = [
		['Elements', s.elements],
		['Native settings', s.native],
		['CSS fallbacks', s.css],
		['Stylesheet', `${s.cssBytes} bytes`],
		['Unsupported', s.unsupported],
	];
	for (const [term, value] of rows) {
		const dt = document.createElement('dt');
		dt.textContent = term;
		const dd = document.createElement('dd');
		dd.textContent = value;
		el('summary').append(dt, dd);
	}

	const notes = el('notes');
	notes.innerHTML = '';
	for (const note of state.result.report.notes || []) {
		const li = document.createElement('li');
		li.textContent = note;
		notes.append(li);
	}
	for (const item of state.result.report.unsupported || []) {
		const li = document.createElement('li');
		li.textContent = `${item.node}: ${item.reason}`;
		notes.append(li);
	}
	if (!notes.children.length) {
		const li = document.createElement('li');
		li.textContent = 'Nothing to report.';
		notes.append(li);
	}

	result.hidden = false;
}

el('pick').addEventListener('click', async () => {
	const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
	await chrome.runtime.sendMessage({ type: 'start-picking', tabId: tab.id });
	// Picking needs the page, and the page needs the popup out of the way.
	window.close();
});

el('settings').addEventListener('click', (e) => {
	e.preventDefault();
	chrome.runtime.openOptionsPage();
});

el('copy').addEventListener('click', async () => {
	const state = await chrome.runtime.sendMessage({ type: 'get-state' });
	if (!state.result) return;

	// Elementor reads this exact envelope from the clipboard. `siteurl` is
	// deliberately empty: a non-empty one makes Elementor treat the paste as
	// coming from another site and try to import assets it cannot reach.
	const payload = {
		type: ELEMENTOR_CLIPBOARD,
		siteurl: '',
		elements: state.result.clipboard.elements,
	};

	await navigator.clipboard.writeText(JSON.stringify(payload));

	const button = el('copy');
	button.textContent = 'Copied — paste into Elementor';
	setTimeout(() => (button.textContent = 'Copy for Elementor'), 2000);
});

el('push').addEventListener('click', async () => {
	const pageId = Number(el('pageId').value);
	if (!pageId) {
		el('status').hidden = false;
		el('status').classList.add('error');
		el('statusText').textContent = 'Enter the numeric id of the page to replace.';
		return;
	}

	await chrome.storage.local.set({ pageId });

	const button = el('push');
	button.disabled = true;
	button.textContent = 'Pushing…';

	const r = await chrome.runtime.sendMessage({ type: 'push', pageId });

	button.disabled = false;
	button.textContent = 'Push to page';
	el('status').hidden = false;

	if (r.ok) {
		el('status').classList.remove('error');
		const lines = [
			`Saved to ${r.permalink}`,
			`${r.elements} top-level, ${r.bytes} bytes, ${r.css_bytes} bytes of CSS, ` +
				`${r.imported} image(s) imported.`,
		];
		// An image the site could not fetch keeps its remote URL and still
		// renders, but the page then depends on the source site staying up.
		if (r.failed?.length) {
			lines.push(`${r.failed.length} image(s) stayed remote:`, ...r.failed);
		}
		el('statusText').textContent = lines.join('\n');
	} else {
		el('status').classList.add('error');
		el('statusText').textContent = r.error;
	}
});

chrome.runtime.onMessage.addListener((message) => {
	if (message.type === 'state-changed') render();
});

chrome.storage.local.get('pageId').then(({ pageId }) => {
	if (pageId) el('pageId').value = pageId;
});

render();
