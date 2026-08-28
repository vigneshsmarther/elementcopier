/**
 * Settings — where a push goes, and proof that it can get there.
 *
 * The test button exists because every failure mode here looks the same from
 * the popup: a wrong password, a missing plugin and a typo in the URL all end
 * as "the push failed" long after the conversion is done.
 */

const el = (id) => document.getElementById(id);
const FIELDS = ['site', 'user', 'password'];

chrome.storage.local.get(FIELDS).then((stored) => {
	for (const field of FIELDS) el(field).value = stored[field] || '';
});

el('save').addEventListener('click', async () => {
	const values = Object.fromEntries(FIELDS.map((f) => [f, el(f).value.trim()]));
	await chrome.storage.local.set(values);
	el('status').textContent = 'Saved.';
});

el('test').addEventListener('click', async () => {
	const site = el('site').value.trim().replace(/\/$/, '');
	const user = el('user').value.trim();
	const password = el('password').value.trim();

	if (!site || !user || !password) {
		el('status').textContent = 'Fill in all three fields first.';
		return;
	}

	el('status').textContent = 'Testing…';

	try {
		const res = await fetch(`${site}/wp-json/design-bridge/v1/ping`, {
			headers: { Authorization: 'Basic ' + btoa(`${user}:${password}`) },
		});
		const text = await res.text();

		let body;
		try {
			body = JSON.parse(text);
		} catch {
			el('status').textContent =
				`The site answered with ${res.status} but not with JSON. ` +
				'Check the URL, and that Design Bridge is active.';
			return;
		}

		if (!res.ok) {
			el('status').textContent = `${res.status}: ${body.message || body.code}`;
			return;
		}

		el('status').textContent =
			`Connected as ${body.user}. Design Bridge ${body.plugin}, Elementor ${body.elementor}, ` +
			`WordPress ${body.wp}.`;
	} catch (error) {
		el('status').textContent = `Could not reach the site: ${error.message}`;
	}
});
