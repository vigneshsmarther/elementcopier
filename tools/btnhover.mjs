/**
 * Compare an element's rest and hover appearance on both sides.
 *
 * Moving the mouse is unreliable here: a carousel keeps clones off-screen, and
 * an overlay can take the pointer, so a hover that never fires reads exactly
 * like an element with no hover effect at all. Forcing the pseudo-state through
 * the devtools protocol removes the pointer from the question.
 *
 * Usage: node tools/btnhover.mjs
 */

import { chromium } from 'playwright';
import { serve } from '../test/harness.mjs';

const { server, port } = await serve('D:/Scarp/rox-hitech.com');
const browser = await chromium.launch();

async function probe(url, mark, label) {
	const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });
	await p.goto(url, { waitUntil: 'load' });
	await p.waitForTimeout(2500);

	if (!(await p.evaluate(mark))) {
		await p.close();
		return { err: `${label}: element not found` };
	}

	const read = () => p.evaluate(() => {
		const e = document.querySelector('[data-probe]');
		const cs = getComputedStyle(e);
		const bef = getComputedStyle(e, '::before');
		return {
			color: cs.color,
			bg: cs.backgroundColor,
			border: cs.borderTopColor,
			w: Math.round(e.getBoundingClientRect().width),
			beforeW: bef.width,
			beforeBg: bef.backgroundColor,
		};
	});

	const rest = await read();

	const cdp = await p.context().newCDPSession(p);
	await cdp.send('DOM.enable');
	await cdp.send('CSS.enable');
	const doc = await cdp.send('DOM.getDocument');
	const node = await cdp.send('DOM.querySelector', {
		nodeId: doc.root.nodeId,
		selector: '[data-probe]',
	});
	await cdp.send('CSS.forcePseudoState', {
		nodeId: node.nodeId,
		forcedPseudoClasses: ['hover'],
	});
	await p.waitForTimeout(900);

	const hover = await read();
	await p.close();
	return { rest, hover };
}

const src = await probe(
	`http://127.0.0.1:${port}/Enterprise_Application_Management.html`,
	() => {
		const el = [...document.querySelectorAll('#categorySlider3 a')]
			.find((a) => /read more/i.test(a.textContent || ''));
		if (!el) return false;
		el.setAttribute('data-probe', '1');
		return true;
	},
	'source'
);

const tgt = await probe(
	`https://www.smartappcoder.com/aerann/1aaa/?cb=${Date.now()}`,
	() => {
		// The button is whichever element carries the sweep, not the wrapper
		// that happens to contain its text. A wrapper matches the same text
		// test and is 100px wider, so probing it reports a button that never
		// changes even when the button underneath works.
		const el = [...document.querySelectorAll('.swiper-slide *')].find((e) => {
			if (!/^Read More/i.test((e.textContent || '').trim())) return false;
			const content = getComputedStyle(e, '::before').content;
			return content && content !== 'none';
		});
		if (!el) return false;
		el.setAttribute('data-probe', '1');
		return true;
	},
	'target'
);

function show(name, side) {
	if (side.err) return console.log(name, side.err);
	const changed = JSON.stringify(side.rest) !== JSON.stringify(side.hover);
	console.log(`${name} rest   ${JSON.stringify(side.rest)}`);
	console.log(`${name} hover  ${JSON.stringify(side.hover)}   ${changed ? 'CHANGED' : 'no change'}`);
}

show('SOURCE', src);
show('TARGET', tgt);

server.close();
await browser.close();
