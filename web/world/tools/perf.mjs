// 프레임 하나를 그리는 비용 재기. 화면 주사율에 묶이지 않도록 페이지 안의 bench 를 쓴다.
//   node tools/perf.mjs "" noao msaa4      ("" 는 기본 설정, 나머지는 ?fx= 실험값)
// 환경 변수: DSF(화소 배율, 기본 1.5), TIME(시각), SCN(가짜 데몬 장면), SHOT_URL(페이지 주소)
import { chromium } from 'playwright-core';
const variants = process.argv.slice(2);
const browser = await chromium.launch({ channel: 'msedge', headless: process.env.HEADED !== '1', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--window-position=-2400,-2400'] });
const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: Number(process.env.DSF ?? 1.5) });
for (const v of variants.length ? variants : ['']) {
  const page = await context.newPage();
  const ws = encodeURIComponent('ws://127.0.0.1:47610/?scenario=' + (process.env.SCN ?? 'work'));
  await page.goto(`${process.env.SHOT_URL ?? 'http://127.0.0.1:5180/'}?ws=${ws}&time=${process.env.TIME ?? 14}&fx=${v}`);
  await page.waitForFunction(() => window.__world && window.__world.members().length > 0);
  await page.waitForTimeout(3000);
  await page.evaluate(() => window.__world.bench(10));
  const ms = await page.evaluate(() => window.__world.bench(60));
  await page.evaluate(() => window.__world.resetPerf());
  await page.waitForTimeout(3000);
  const r = await page.evaluate(() => ({ ...window.__world.perf(), ...window.__world.rendererInfo() }));
  console.log((v || '(기본)').padEnd(34), `그리기 ${ms.toFixed(1)}ms (${(1000 / ms).toFixed(0)}fps 가능)`, `rAF ${r.avgMs.toFixed(1)}ms`, 'calls', r.calls, 'tris', r.triangles);
  await page.close();
}
await browser.close();
