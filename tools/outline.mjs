import { chromium } from 'playwright';
const b = await chromium.launch();
const p = await b.newPage({ viewport:{width:1280,height:900} });
await p.goto(process.argv[2], { waitUntil:'domcontentloaded', timeout:90000 });
await p.waitForTimeout(5000);
console.log(await p.evaluate((sel) => {
  const main = document.querySelector(sel) || document.body;
  const lines = ['MAIN: ' + main.tagName + '.' + (main.className||'').toString().slice(0,90)];
  let i = 0;
  for (const s of main.children) {
    const r = s.getBoundingClientRect();
    lines.push(`  [${i++}] ${s.tagName}.${(s.className||'').toString().slice(0,80)} h=${Math.round(r.height)} kids=${s.children.length}`);
  }
  return lines.join('\n');
}, process.argv[3]));
await b.close();
