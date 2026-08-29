import { chromium } from 'playwright';
const [url, sel, wArg, depth] = process.argv.slice(2);
const b = await chromium.launch();
const p = await b.newPage({ viewport:{width:Number(wArg)||1280, height:1000} });
await p.goto(url, { waitUntil:'domcontentloaded', timeout:90000 });
await p.waitForTimeout(5000);
console.log(await p.evaluate(([s, d]) => {
  const root = document.querySelector(s); const out = [];
  const walk = (el, lvl) => {
    const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    out.push('  '.repeat(lvl) + `${el.tagName.toLowerCase()} x=${Math.round(r.x)} y=${Math.round(r.y)} w=${Math.round(r.width)} h=${Math.round(r.height)} ` +
      `disp=${cs.display} pos=${cs.position} of=${cs.objectFit} pad=[${cs.padding}] bg=${cs.backgroundImage.slice(0,40)} ta=${cs.textAlign}`);
    for (const c of el.children) if (lvl < Number(d)) walk(c, lvl+1);
  };
  walk(root, 0); return out.join('\n');
}, [sel, depth]));
await b.close();
