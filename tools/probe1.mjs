import { chromium } from 'playwright';
const b = await chromium.launch();
const p = await b.newPage({ viewport:{width:1280,height:1000} });
await p.goto(process.argv[2], { waitUntil:'domcontentloaded', timeout:90000 });
await p.waitForTimeout(5000);
console.log(await p.evaluate((sel) => {
  const el = document.querySelector(sel);
  if (!el) return 'no match';
  const li = el.querySelector('li');
  const bef = getComputedStyle(li, '::before');
  return JSON.stringify({
    ulTag: el.tagName, ulClass: el.className, ulHTML: el.outerHTML.slice(0, 400),
    liClass: li.className,
    before: { content: bef.content, bg: bef.backgroundImage.slice(0,60), w: bef.width, h: bef.height, ff: bef.fontFamily, color: bef.color },
    liChildren: [...li.children].map(c => c.tagName + '.' + c.className).join(','),
  }, null, 1);
}, process.argv[3]));
await b.close();
