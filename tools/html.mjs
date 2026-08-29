import { chromium } from 'playwright';
const b = await chromium.launch();
const p = await b.newPage({ viewport:{width:1280,height:1000} });
await p.goto(process.argv[2], { waitUntil:'domcontentloaded', timeout:90000 });
await p.waitForTimeout(5000);
console.log(await p.evaluate((sel) => {
  const el = document.querySelector(sel);
  return el ? el.outerHTML.slice(0, Number(1200)) : 'no match for ' + sel;
}, process.argv[3]));
await b.close();
