import { chromium } from 'playwright';
const [url, sel, out, wArg, y0, y1] = process.argv.slice(2);
const b = await chromium.launch();
const p = await b.newPage({ viewport:{width:Number(wArg)||1280, height:1000} });
await p.goto(url, { waitUntil:'domcontentloaded', timeout:90000 });
await p.waitForLoadState('load').catch(()=>{});
await p.evaluate(async () => {
  for (let y = 0; y < document.body.scrollHeight; y += 600) { window.scrollTo(0, y); await new Promise(r=>setTimeout(r,120)); }
  window.scrollTo(0,0);
});
await p.waitForTimeout(4000);
await p.addStyleTag({content:`*,*::before,*::after{animation:none!important;transition:none!important}
header,footer,.elementor-location-header,.elementor-location-footer{display:none!important}`});
await p.evaluate(() => { for (const el of document.querySelectorAll('body *')) { const s=getComputedStyle(el).position; if (s==='fixed'||s==='sticky') el.style.setProperty('position','static','important'); } });
await p.waitForTimeout(500);
const box = await p.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.x + scrollX, y: r.y + scrollY, w: r.width, h: r.height }; }, sel);
const clip = y0 === undefined
  ? { x: box.x, y: box.y, width: box.w, height: Math.min(box.h, 4000) }
  : { x: box.x, y: box.y + Number(y0), width: box.w, height: Number(y1) - Number(y0) };
await p.screenshot({ path: out, fullPage: true, clip });
console.log(out, JSON.stringify(box));
await b.close();
