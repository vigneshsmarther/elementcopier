import { chromium } from 'playwright';
const b = await chromium.launch();
const p = await b.newPage({ viewport:{width:1280,height:1000} });
await p.goto(process.argv[2], { waitUntil:'domcontentloaded', timeout:90000 });
await p.waitForTimeout(3000);
console.log(await p.evaluate((sel) => {
  const el = document.querySelector(sel);
  if (!el) return 'no match';
  const out = [];
  const walk = (n) => {
    for (const c of n.children) {
      const tag = c.tagName.toLowerCase();
      if (['h1','h2','h3','h4','h5','h6','p','li','strong','b'].includes(tag)) {
        const t = c.textContent.replace(/\s+/g,' ').trim();
        if (t) out.push(tag.toUpperCase() + ' | ' + t);
        if (!['p','li'].includes(tag)) walk(c);
      } else walk(c);
    }
  };
  walk(el);
  return out.join('\n');
}, process.argv[3]));
await b.close();
