import { chromium } from 'playwright';
const [url, sel, wArg] = process.argv.slice(2);
const b = await chromium.launch();
const p = await b.newPage({ viewport:{width:Number(wArg)||1280, height:900} });
await p.goto(url, { waitUntil:'domcontentloaded', timeout:90000 });
await p.evaluate(async () => { for (let y=0;y<document.body.scrollHeight;y+=600){window.scrollTo(0,y);await new Promise(r=>setTimeout(r,100));} window.scrollTo(0,0); });
await p.waitForTimeout(3000);
console.log(await p.evaluate((s) => {
  const root = document.querySelector(s);
  return [...root.children].map((c,i) => `[${i}] h=${Math.round(c.getBoundingClientRect().height)}`).join('  ');
}, sel));
await b.close();
