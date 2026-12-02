// 로컬 미리보기와 실제 방에서 담비 렌더링·뼈대·장비·자세를 점검한다.
// node tools/dambi/check.mjs <결과 폴더> [vite 주소]
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
const out = resolve(process.argv[2]);
const base = process.argv[3] || 'http://127.0.0.1:5197';
mkdirSync(out, { recursive: true });
const port = await new Promise(r => { const s=createServer().listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p))}); });
const mock=spawn('node',['mock/mock-daemon.mjs'],{env:{...process.env,MOCK_PORT:String(port)},stdio:'ignore'});
let browser;
const results=[];
try {
 browser=await chromium.launch({headless:true,channel:'chrome'});
 for(const [name,query] of [['front',''],['side','angle=1.1'],['cap','gear=cap&angle=.6'],['band','gear=band'],['chalk','gear=chalk&angle=2.5'],['flower','gear=flower'],['sleep','animation=sleep'],['run','animation=run'],['curl','animation=curl'],['swim','animation=swimFree&gear=cap'],['climb','animation=climb']]) {
  const page=await browser.newPage({viewport:{width:1200,height:800}});const errors=[];
  page.on('pageerror',e=>errors.push(String(e)));
  await page.goto(`${base}/tools/dambi/preview.html?still=1&${query}`);
  await page.waitForFunction(()=>window.avatars?.every(a=>a.root.getObjectByName('Head')));
  await page.waitForTimeout(900);
  const data=await page.evaluate(()=>window.avatars.map(a=>{let bones=0,finite=true,skins=0;a.root.updateMatrixWorld(true);a.root.traverse(o=>{if(o.isBone)bones++;if(o.isSkinnedMesh){skins++;finite&&=Array.from(o.skeleton.boneMatrices).every(Number.isFinite)}});return {bones,finite,skins}}));
  if(errors.length||await page.evaluate(()=>!!window.failed)||data.some((d,i)=>!d.finite||d.bones!==(i?15:24)||d.skins!==(i?2:1)))throw new Error(`${name}: ${JSON.stringify({data,errors})}`);
  results.push({name,data,errors});await page.screenshot({path:resolve(out,`${name}.png`)});await page.close();
 }
 for(const layout of ['office','gym','pool','climb']) {
  const page=await browser.newPage({viewport:{width:1400,height:900}});const errors=[];page.on('pageerror',e=>errors.push(String(e)));
  await page.goto(`${base}/?time=14&ui=0&avatar=animal&species=dambi&layout=${layout}&ws=${encodeURIComponent(`ws://127.0.0.1:${port}/?scenario=work`)}`);
  await page.waitForFunction(()=>window.__world?.members().length>=4);
  await page.waitForFunction(()=>window.__world.members().every(m=>window.__world.avatar(m.id)?.root.getObjectByName('Head')));
  await page.waitForTimeout(1500);
  const models=await page.evaluate(()=>window.__world.members().map(m=>{const a=window.__world.avatar(m.id);return {id:m.id,url:a.spec?.url,animation:m.animation}}));
  if(errors.length||models.some(m=>m.url!=='/dambi-rig9.glb'))throw new Error(JSON.stringify({layout,models,errors}));
  await page.screenshot({path:resolve(out,`room-${layout}.png`)});
  await page.evaluate(()=>window.__world.focus(window.__world.members()[0].id,3.5));await page.waitForTimeout(500);
  await page.screenshot({path:resolve(out,`close-${layout}.png`)});
  results.push({name:`room-${layout}`,models,errors});await page.close();
 }
 writeFileSync(resolve(out,'checks.json'),JSON.stringify(results,null,2));console.log(`${results.length}/${results.length} rendering checks passed`);
} finally {await browser?.close();mock.kill();}
