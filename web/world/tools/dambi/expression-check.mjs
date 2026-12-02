// State transitions, per-avatar isolation, sleepy precedence, and renderer errors.
// node tools/dambi/expression-check.mjs <output folder> [vite URL]
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
const out=resolve(process.argv[2]),base=process.argv[3]||'http://127.0.0.1:5197';mkdirSync(out,{recursive:true});
const port=await new Promise(r=>{const s=createServer().listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p))})});
const mock=spawn('node',['mock/mock-daemon.mjs'],{env:{...process.env,MOCK_PORT:String(port)},stdio:'ignore'});
let browser;const results=[];const errors=[];
function watch(page){page.route('**/PretendardVariable.woff2',r=>r.fulfill({path:resolve('node_modules/pretendard/dist/web/variable/woff2/PretendardVariable.woff2')}));page.on('pageerror',e=>errors.push(String(e)));page.on('console',m=>{if(m.type()==='error'&&!m.text().startsWith('Failed to load resource:'))errors.push(m.text())});page.on('response',r=>{if(r.status()>=400)errors.push(`${r.status()} ${r.url()}`)})}
try{
 browser=await chromium.launch({headless:true,channel:'chrome'});
 const p=await browser.newPage({viewport:{width:1500,height:850}});watch(p);
 await p.goto(base+'/tools/dambi/expressions.html');await p.waitForFunction(()=>window.avatars?.every(a=>a.smileCovers.length));
 await p.waitForTimeout(1200);
 const checks=await p.evaluate(()=>{
  window.pause=true;const [a,b,c]=window.avatars;const passed=[];
  const check=(name,ok)=>{if(!ok)throw Error(name);passed.push(name)};
  const step=(avatar,animation,n=90,eye=0)=>{avatar.override={nod:0,yaw:0,tilt:0,eye};for(let i=0;i<n;i++)avatar.update(1/60,2,{x:avatar===a?-.85:avatar===b?0:.85,z:0,facing:0,animation,seat:null,selected:false,cameraDir:[0,1]})};
  step(a,'idle');step(b,'idle');step(c,'idle');
  check('평소 원본 웃음·덮개 숨김',a.smile===0&&a.smileCovers.every(m=>m.opacity===0));
  a.celebrate();check('완료 몸동작 시작',a.pokeLeft>0);step(a,'idle',45);check('완료·반가움 활짝 웃음',a.smile===0&&a.happyLeft>0);
  check('다른 담비 표정 독립',b.smile===0&&b.happyLeft===0&&b.smileCovers[0]!==a.smileCovers[0]);
  step(a,'idle',240);check('반가움 종료 후 원본 웃음 유지',a.smile===0&&a.happyLeft===0);
  a.celebrate();step(a,'sleep',90,1);check('졸음 우선·눈 감기',a.smile===0&&a.eyeUniform.value===1&&a.eyeMorphs.every(({mesh,index})=>mesh.morphTargetInfluences[index]===1));
  step(a,'idle',240,0);check('잠에서 깨면 눈 뜨기',a.eyeUniform.value===0);
  a.poke();step(a,'idle',45);check('눌렀을 때 반가움',a.smile<.01);
  step(a,'idle',240);step(a,'idle',10,1);check('눈 깜빡임과 입 독립',a.smile===0&&a.eyeUniform.value===1);
  step(a,'idle',90,0);step(b,'chat',90,0);step(c,'sleep',90,1);
  check('대화·놀이 표정',b.smile===0);return passed;
 });results.push(...checks);await p.waitForTimeout(100);await p.screenshot({path:resolve(out,'expressions.png')});
 for(const [name,angle] of [['quarter',.6],['side',1.3]]){
  await p.evaluate(angle=>{window.avatars.forEach((a,i)=>{for(let n=0;n<60;n++)a.update(1/60,2,{x:(i-1)*.85,z:0,facing:angle,animation:i===1?'chat':i===2?'sleep':'idle',seat:null,selected:false,cameraDir:[0,1]})})},angle);
  await p.waitForTimeout(100);await p.screenshot({path:resolve(out,`expressions-${name}.png`)});
 }
 await p.close();
 const room=await browser.newPage({viewport:{width:1400,height:900}});watch(room);
 await room.goto(`${base}/?time=14&ui=0&avatar=animal&species=dambi&layout=office&ws=${encodeURIComponent(`ws://127.0.0.1:${port}/?scenario=work`)}`);
 await room.waitForFunction(()=>window.__world?.members().length>=4&&window.__world.members().every(m=>window.__world.avatar(m.id)?.smileCovers.length));
 const states=await room.evaluate(()=>{
  const w=window.__world,id=w.members()[0].id,a=w.avatar(id);const checks=[];
  const test=(name,ok)=>{if(!ok)throw Error(name);checks.push(name)};
  w.setStatus(id,{state:'responding'});w.setStatus(id,{state:'idle'});test('실제 상태 완료 이벤트 연결',a.happyLeft>2);
  a.happyLeft=0;w.setStatus(id,{state:'idle'});test('같은 상태 재수신은 웃음 재생 안 함',a.happyLeft===0);
  w.setStatus(id,{state:'failed',message:'test'});w.setStatus(id,{state:'idle'});test('실패 해제는 완료로 오인 안 함',a.happyLeft===0);
  w.setStatus(id,{state:'offline'});w.setStatus(id,{state:'idle'});test('접속만으로 완료 웃음 없음',a.happyLeft===0);
  w.setStatus(id,{state:'thinking'});w.setStatus(id,{state:'idle'});return checks;
 });results.push(...states);
 await room.waitForTimeout(450);await room.evaluate(()=>window.__world.focus(window.__world.members()[0].id,3.5));await room.waitForTimeout(400);await room.screenshot({path:resolve(out,'completion-room.png')});
 await room.close();if(errors.length)throw Error(JSON.stringify(errors));
 writeFileSync(resolve(out,'expression-checks.json'),JSON.stringify({passed:results.length,checks:results,errors},null,2));console.log(`${results.length}/${results.length} expression checks passed`);
}finally{await browser?.close();mock.kill()}
