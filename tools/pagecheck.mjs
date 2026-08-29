import { chromium } from 'playwright';
const b = await chromium.launch();
const p = await b.newPage({ viewport:{width:1280,height:900} });
await p.goto(process.argv[2], { waitUntil:'domcontentloaded', timeout:90000 });
await p.waitForTimeout(6000);
console.log(await p.evaluate(() => {
  const out = [];
  for (const t of document.querySelectorAll('[data-elementor-type]')) {
    out.push(`${t.getAttribute('data-elementor-type')}  ${t.className.slice(0,60)}  kids=${t.children.length}  h=${Math.round(t.getBoundingClientRect().height)}`);
  }
  const main = document.querySelector('[data-elementor-type="wp-page"], .entry-content, main');
  out.push('--- main children ---');
  if (main) for (const c of main.children) out.push(`  ${c.tagName}.${c.className.toString().slice(0,70)} h=${Math.round(c.getBoundingClientRect().height)}`);
  out.push('body height ' + Math.round(document.body.scrollHeight));
  return out.join('\n');
}));
await b.close();
