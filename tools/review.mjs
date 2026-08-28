/**
 * Look at the converted page the way a person does.
 *
 * The visual diff crops to the section and compares pixels; the probe reads
 * computed values. Both can pass while the page around them is wrong, and
 * neither ever shows the hover actually painted. This screenshots the whole
 * page, then screenshots it again with the hover forced on a visible card.
 *
 * Usage: node tools/review.mjs <url>
 */

import { chromium } from 'playwright';

const url = process.argv[2];
if (!url) {
	console.error('usage: node tools/review.mjs <url>');
	process.exit(1);
}

const browser = await chromium.launch();
const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });
await p.goto(`${url}${url.includes('?') ? '&' : '?'}cb=${Date.now()}`, { waitUntil: 'load' });
await p.waitForTimeout(3000);

// The theme's own header and footer are not part of the conversion.
await p.addStyleTag({
	content: 'header,footer,.elementor-location-header,.elementor-location-footer{display:none!important}',
});
await p.waitForTimeout(500);

await p.screenshot({ path: 'out/review-page.png', fullPage: true });

// Force hover on a card that is actually on screen, not a carousel clone.
const picked = await p.evaluate(() => {
	const onScreen = (e) => {
		const r = e.getBoundingClientRect();
		return r.width > 100 && r.left >= 0 && r.right <= window.innerWidth;
	};
	const btn = [...document.querySelectorAll('.swiper-slide *')].find((e) => {
		if (!/^Read More/i.test((e.textContent || '').trim())) return false;
		const c = getComputedStyle(e, '::before').content;
		return c && c !== 'none' && onScreen(e);
	});
	if (!btn) return null;
	btn.setAttribute('data-probe', '1');
	const card = btn.closest('.swiper-slide');
	if (card) card.setAttribute('data-card', '1');
	return btn.getBoundingClientRect().top;
});

if (picked === null) {
	console.log('no on-screen button found');
} else {
	const cdp = await p.context().newCDPSession(p);
	await cdp.send('DOM.enable');
	await cdp.send('CSS.enable');
	const doc = await cdp.send('DOM.getDocument');
	for (const sel of ['[data-card]', '[data-probe]']) {
		const n = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: sel });
		if (n.nodeId) {
			await cdp.send('CSS.forcePseudoState', { nodeId: n.nodeId, forcedPseudoClasses: ['hover'] });
		}
	}
	await p.waitForTimeout(1200);
	const card = await p.$('[data-card]');
	await card.screenshot({ path: 'out/review-hover.png' });
	console.log('hovered card written');
}

console.log('wrote out/review-page.png, out/review-hover.png');
await browser.close();
