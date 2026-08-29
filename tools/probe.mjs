import { chromium } from 'playwright';
const b = await chromium.launch();
const p = await b.newPage({ viewport:{width:Number(process.argv[4])||375,height:900} });
await p.goto(process.argv[2], { waitUntil:'domcontentloaded', timeout:60000 });
await p.waitForTimeout(3000);
const rows = await p.evaluate((sel)=>{
  const root = document.querySelector(sel);
  const out = [];
  const walk = (el, d) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    out.push({ d, tag: el.tagName.toLowerCase(),
      cls: (el.className||'').toString().split(/\s+/).filter(c=>/h2e|elementor-element-|e-con|elementor-widget/.test(c)).join(' ').slice(0,80),
      x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
      disp: cs.display, mw: cs.maxWidth, wd: cs.width, fs: cs.fontSize, ws: cs.whiteSpace });
    for (const c of el.children) if (d < 14) walk(c, d+1);
  };
  walk(root, 0);
  return out;
}, process.argv[3]);
for (const r of rows) console.log('  '.repeat(r.d)+`${r.tag} [${r.cls}] x=${r.x} y=${r.y} w=${r.w} h=${r.h} disp=${r.disp} mw=${r.mw} w:${r.wd} fs=${r.fs}`);
await b.close();
