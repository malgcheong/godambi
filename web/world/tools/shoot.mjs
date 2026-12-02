// 자동 화면 갈무리. 설치된 Edge 를 Playwright 로 몰아 장면별로 PNG 를 남긴다.
//
// 먼저 가짜 데몬과 개발 서버를 띄워 둔다:
//   npm run mock      (ws://127.0.0.1:47610)
//   npm run dev       (http://127.0.0.1:5180)
// 그다음:
//   node tools/shoot.mjs [갈무리 이름 ...]     이름을 주지 않으면 전부 찍는다
//
// 환경 변수: SHOT_URL(페이지 주소), SHOT_WS(가짜 데몬 주소), SHOT_OUT(저장 폴더), SHOT_HEADED=1(창 띄우기),
//            SHOT_FX(?fx= 에 넘길 화질 실험값), SHOT_QUERY(덧붙일 주소 매개변수, 예: layout=backs)

import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const here = dirname(fileURLToPath(import.meta.url));
const PAGE = process.env.SHOT_URL ?? 'http://127.0.0.1:5180/';
const WS = process.env.SHOT_WS ?? 'ws://127.0.0.1:47610';
const OUT = resolve(process.env.SHOT_OUT ?? join(here, '..', 'shots'));
const HEADED = process.env.SHOT_HEADED === '1';
const FX = process.env.SHOT_FX ?? '';
const QUERY = process.env.SHOT_QUERY ?? '';

// 장면 목록. wait 는 찍기 전에 기다릴 시간(초), then 은 페이지 안에서 미리 할 일.
const SHOTS = [
  { name: '01-day-work', scenario: 'work', time: '14', wait: 7 },
  { name: '02-night-work', scenario: 'work', time: '22', wait: 7 },
  { name: '03-golden-hour', scenario: 'work', time: '17:40', wait: 7 },
  { name: '04-day-mixed', scenario: 'mixed', time: '11', wait: 4 },
  { name: '05-night-rest', scenario: 'rest', time: '23', wait: 3 },
  { name: '06-day-idle', scenario: 'idle', time: '10', wait: 3 },
  { name: '07-alarm-walking', scenario: 'alarm', time: '15', wait: 5.2 },
  { name: '08-closeup-typing', scenario: 'work', time: '14', wait: 7, focus: ['dad', 3.3] },
  { name: '09-closeup-reading', scenario: 'work', time: '14', wait: 7, focus: ['mom', 3.3] },
  { name: '10-closeup-night-desk', scenario: 'work', time: '22', wait: 7, focus: ['hyung', 3.0] },
  { name: '11-selected', scenario: 'work', time: '14', wait: 7, select: 'mom' },
  { name: '12-closeup-idle', scenario: 'idle', time: '10', wait: 3, focus: ['hyung', 2.6] },
  { name: '13-closeup-sleep', scenario: 'rest', time: '23', wait: 3, focus: ['mom', 2.6], select: 'mom' },
  { name: '14-closeup-alert-failed', scenario: 'mixed', time: '11', wait: 4, focus: ['dad', 2.4] },
  { name: '15-dusk-cycle', scenario: 'cycle', time: '19', wait: 24 },
  { name: '16-walking', scenario: 'walk', time: '15', wait: 3.4, zoom: 1.5 },
  { name: '18-bubbles-crowded', scenario: 'chatty', time: '14', wait: 5.5 },
  { name: '17-disconnected', scenario: 'idle', time: '14', wait: 3.2, ws: 'ws://127.0.0.1:47699' },
];

const wanted = process.argv.slice(2);
const list = wanted.length ? SHOTS.filter((shot) => wanted.some((w) => shot.name.includes(w))) : SHOTS;
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  channel: 'msedge',
  headless: !HEADED,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--window-position=-2400,-2400'],
});
const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1.5 });

for (const shot of list) {
  const page = await context.newPage();
  page.on('pageerror', (error) => console.error(`[${shot.name}] 페이지 오류: ${error.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error' || msg.type() === 'warning') console.error(`[${shot.name}] ${msg.type()}: ${msg.text()}`);
  });
  const ws = shot.ws ?? `${WS}/?scenario=${shot.scenario}`;
  const url = `${PAGE}?ws=${encodeURIComponent(ws)}&time=${encodeURIComponent(shot.time)}${FX ? `&fx=${FX}` : ''}${QUERY ? `&${QUERY}` : ''}`;
  await page.goto(url, { waitUntil: 'load' });
  if (!shot.ws) await page.waitForFunction(() => window.__world && window.__world.members().length > 0, null, { timeout: 15000 });
  await page.waitForTimeout(shot.wait * 1000);
  if (shot.select) await page.evaluate((id) => window.__world.select(id), shot.select);
  if (shot.focus) await page.evaluate(([id, zoom]) => window.__world.focus(id, zoom), shot.focus);
  if (shot.zoom) {
    // 화면 가운데를 기준으로 휠을 굴려 그 배율까지 확대한다.
    await page.mouse.move(640, 400);
    await page.mouse.wheel(0, -Math.log(shot.zoom) / 0.0014);
    await page.waitForTimeout(700);
  }
  await page.waitForTimeout(shot.focus || shot.select ? 1300 : 100);
  const file = join(OUT, `${shot.name}.png`);
  await page.screenshot({ path: file });
  const info = await page.evaluate(() => ({ ...window.__world.rendererInfo(), ...window.__world.perf() }));
  console.log(`${shot.name}.png  ${info.avgMs.toFixed(1)}ms/frame  calls=${info.calls}  tris=${info.triangles}  gpu=${info.gpu}`);
  await page.close();
}

await browser.close();
