import { chromium } from 'playwright';
const b = await chromium.launch();
const p = await b.newPage({ viewport:{width:Number(process.env.W)||1280,height:1000} });
await p.goto(process.argv[2], { waitUntil:'domcontentloaded', timeout:90000 });
await p.waitForTimeout(5000);
console.log(await p.evaluate(([sel, props]) => {
  const el = document.querySelector(sel);
  if (!el) return 'no match';
  const cs = getComputedStyle(el);
  const par = el.parentElement, pcs = getComputedStyle(par);
  return JSON.stringify({
    self: Object.fromEntries(props.map(k => [k, cs.getPropertyValue(k)])),
    box: el.getBoundingClientRect().width,
    parent: { tag: par.tagName, disp: pcs.display, jc: pcs.justifyContent, ai: pcs.alignItems, w: par.getBoundingClientRect().width },
  }, null, 1);
}, [process.argv[3], process.argv.slice(4)]));
await b.close();
