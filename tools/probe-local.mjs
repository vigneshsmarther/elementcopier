import { chromium } from 'playwright';
import { serve } from '../test/harness.mjs';
const { server, port } = await serve(process.argv[2]);
const b = await chromium.launch();
const p = await b.newPage({ viewport:{width:Number(process.argv[5])||375,height:900} });
await p.goto(`http://127.0.0.1:${port}/${process.argv[3]}`, { waitUntil:'load' });
await p.waitForTimeout(1500);
const rows = await p.evaluate((sel)=>{
  const root = document.querySelector(sel); const out=[];
  const walk=(el,d)=>{ const r=el.getBoundingClientRect(); const cs=getComputedStyle(el);
    out.push({d,tag:el.tagName.toLowerCase(),cls:(el.className||'').toString().slice(0,50),
      x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height),
      pad:`${cs.paddingTop} ${cs.paddingRight} ${cs.paddingBottom} ${cs.paddingLeft}`,
      mar:`${cs.marginTop} ${cs.marginRight} ${cs.marginBottom} ${cs.marginLeft}`,
      fs:cs.fontSize, lh:cs.lineHeight});
    for(const c of el.children) if(d<8) walk(c,d+1); };
  walk(root,0); return out;
}, process.argv[4]);
for(const r of rows) console.log('  '.repeat(r.d)+`${r.tag}.${r.cls} x=${r.x} y=${r.y} w=${r.w} h=${r.h} pad=[${r.pad}] mar=[${r.mar}] fs=${r.fs} lh=${r.lh}`);
server.close(); await b.close();
