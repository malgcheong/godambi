// 한 장면을 찍는다.
//   node tools/snap.mjs <출력 png> [장면=rest] [시각=14] [기다릴 초=9] [가까이 볼 구성원 id]
// 환경 변수: SNAP_PAGE(페이지 주소, 기본 http://127.0.0.1:5180/), SNAP_WS(가짜 데몬 주소, 기본 ws://127.0.0.1:47610)
import { chromium } from 'playwright-core';
const [out, scenario = 'rest', time = '14', wait = '9', focus = ''] = process.argv.slice(2);
const PAGE = process.env.SNAP_PAGE ?? 'http://127.0.0.1:5180/';
const WS = process.env.SNAP_WS ?? 'ws://127.0.0.1:47610';
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1.5 })).newPage();
await page.goto(`${PAGE}?ws=${encodeURIComponent(`${WS}/?scenario=${scenario}`)}&time=${time}&fx=q0`);
await page.waitForFunction(() => window.__world && window.__world.members().length > 0);
if (focus) await page.evaluate((id) => window.__world.focus(id, 2.6), focus);
await page.waitForTimeout(Number(wait) * 1000);
await page.screenshot({ path: out });
console.log(JSON.stringify(await page.evaluate(() => window.__world.members().map((m) => `${m.name}:${m.animation}`))));
await browser.close();
