// 실제 데몬의 목록·본문·경로 검사와 PC·휴대폰 스킬 화면. 임시 홈·데이터만 쓴다.
// node tools/skills-check.mjs <godambi-daemon 경로> <출력 폴더>
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createServer } from 'node:net';
import { WebSocket } from 'ws';
import { chromium } from 'playwright-core';
const [binary, output] = process.argv.slice(2);
if (!binary || !output) throw Error('daemon 경로와 출력 폴더가 필요해요');
const out=resolve(output);mkdirSync(out,{recursive:true});
const fixture=mkdtempSync(join(tmpdir(),'skills-check-'));
const dir=join(fixture,'.agents/skills/example');mkdirSync(dir,{recursive:true});
writeFileSync(join(dir,'SKILL.md'),'---\nname: example\ndescription: >-\n  A sample workflow\n  for testing.\n---\n# Example workflow\n\nRead the input, then verify the output.');
mkdirSync(join(fixture,'.claude/skills'),{recursive:true});symlinkSync(dir,join(fixture,'.claude/skills/example'));
const data=join(fixture,'data');mkdirSync(data);writeFileSync(join(data,'config.toml'),'port = 47699\nworktree_idle_hours = 0\n');
const port=await new Promise(r=>{const s=createServer().listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
const daemon=spawn(resolve(binary),['--data-dir',data,'--port',String(port),'--web-dir',resolve('dist')],{env:{...process.env,HOME:fixture,USERPROFILE:fixture,CLAUDE_CONFIG_DIR:join(fixture,'.claude'),CODEX_HOME:join(fixture,'.codex')},stdio:['ignore','ignore','pipe']});
let log='';daemon.stderr.on('data',b=>log+=b);let browser,ws;
try{
 let ready=false;for(let n=0;n<80;n++){try{if((await fetch(`http://127.0.0.1:${port}/`)).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}assert(ready,log);
 ws=new WebSocket(`ws://127.0.0.1:${port}`);const queue=[],waiters=[];
 ws.on('message',b=>{const m=JSON.parse(String(b)),w=waiters.find(w=>w.type===m.type);if(w){waiters.splice(waiters.indexOf(w),1);w.resolve(m);}else queue.push(m);});
 await new Promise((r,j)=>{ws.once('open',r);ws.once('error',j);});
 const receive=type=>{const i=queue.findIndex(m=>m.type===type);if(i>=0)return Promise.resolve(queue.splice(i,1)[0]);return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error(`timeout ${type}`)),10000);waiters.push({type,resolve:m=>{clearTimeout(timer);resolve(m);}});});};
 ws.send(JSON.stringify({type:'list_skills'}));const list=await receive('skills');assert.equal(list.skills.length,1);assert.equal(list.skills[0].locations.length,2);assert.equal(list.skills[0].description,'A sample workflow for testing.');
 ws.send(JSON.stringify({type:'get_skill',id:list.skills[0].id}));assert.match((await receive('skill')).text,/Example workflow/);
 ws.send(JSON.stringify({type:'get_skill',id:join(data,'config.toml')}));const error=await receive('error');assert.match(JSON.stringify(error),/스킬/);
 browser=await chromium.launch({headless:true,channel:'chrome'});
 for(const [name,width,height] of [['desktop',1440,1000],['phone',390,844]]){
  const page=await browser.newPage({viewport:{width,height}}),errors=[];page.on('pageerror',e=>errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${port}/`);await page.getByRole('radio',{name:'노트',exact:true}).click();await page.getByRole('radio',{name:'스킬',exact:true}).click();
  await page.getByRole('button',{name:/example A sample/}).click();await page.getByRole('heading',{name:'Example workflow'}).waitFor();
  await page.getByRole('button',{name:'원문 보기',exact:true}).click();assert.match(await page.locator('.skill-raw').innerText(),/name: example/);
  await page.getByRole('textbox',{name:'스킬 찾기'}).fill('no-such-skill');await page.getByText('맞는 스킬이 없어요. 다른 단어로 찾아보세요.').waitFor();await page.getByRole('textbox',{name:'스킬 찾기'}).fill('');
  await page.screenshot({path:join(out,`${name}.png`)});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth),false);assert.deepEqual(errors,[]);await page.close();
 }
 console.log('통과: 실제 목록·본문·임의 경로 거부, 심링크 중복 제거, PC·휴대폰 검색·원문·가로 넘침');
}finally{ws?.close();await browser?.close();daemon.kill();writeFileSync(join(out,'daemon.log'),log);}
