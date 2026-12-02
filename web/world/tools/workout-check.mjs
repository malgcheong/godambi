// 기억 정리 운동 확인: 운동 맵(헬스장·수영장·클라이밍)에서 한가한 세션을 기구·물·암벽에 끌어다 놓으면
// 그 기구에서 운동하고, 가짜 데몬이 한 턴 일한 뒤 결과 한 줄을 말풍선으로 띄우고 쉬는 곳으로 돌아가는지 본다.
// 일하는 세션은 받지 않는지도 본다.
//   node tools/workout-check.mjs <출력 폴더>
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const out = process.argv[2];
if (!out) throw new Error('사용: node tools/workout-check.mjs <출력 폴더>');
mkdirSync(out, { recursive: true });
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const freePort = () =>
  new Promise((done) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
const mockPort = await freePort();
const webPort = await freePort();
const kids = [
  spawn('node', ['mock/mock-daemon.mjs'], { cwd: root, env: { ...process.env, MOCK_PORT: String(mockPort), MOCK_TURN: '10' }, stdio: 'ignore' }),
  spawn('npx', ['vite', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], { cwd: root, stdio: 'ignore' }),
];

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? '통과' : '실패'}  ${name}${detail ? ` — ${detail}` : ''}`);
};
const url = (scenario, layout) =>
  `http://127.0.0.1:${webPort}/?${new URLSearchParams({ time: '14', layout, ws: `ws://127.0.0.1:${mockPort}/?scenario=${scenario}` })}`;
const fmt = (p) => `(${p.x.toFixed(2)}, ${p.z.toFixed(2)})`;
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const STILL = new Set(['idle', 'walk', 'sleep', 'think', 'wait', 'type']);

let browser;
try {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${webPort}/`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  browser = await chromium.launch({ headless: true, channel: 'chrome' });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const members = () => page.evaluate(() => window.__world.members());
  const at = (x, z, y) => page.evaluate(([x, z, y]) => window.__world.screenOf(x, z, y), [x, z, y]);
  const open = async (scenario, layout) => {
    await page.goto(url(scenario, layout));
    await page.waitForFunction(() => window.__world && window.__world.members().length >= 4, null, { timeout: 20000 });
    const fold = page.locator('.chat-head').getByRole('button', { name: '닫기', exact: true });
    if (await fold.count()) await fold.click();
    await page.waitForTimeout(8000);
  };
  // 구성원을 집어 (x, z) 위에 오게 끌고 가 놓는다. 들린 몸은 위로 떠 있으므로 1.5 높이에서 잰 화면 거리만큼 옮긴다.
  const carry = async (who, target) => {
    const now = (await members()).find((m) => m.id === who.id);
    const grab = await at(now.x, now.z, 0.5);
    const from15 = await at(now.x, now.z, 1.5);
    const to15 = await at(target.x, target.z, 1.5);
    const drop = { x: grab.x + (to15.x - from15.x), y: grab.y + (to15.y - from15.y) };
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x + 5, grab.y - 5);
    await page.mouse.move(grab.x + 12, grab.y - 12, { steps: 3 });
    await page.mouse.move(drop.x, drop.y, { steps: 12 });
    await page.waitForTimeout(700);
    const tag = await page.locator('.carry-tag').textContent();
    await page.mouse.up();
    return tag ?? '';
  };

  // 맵마다 넣어 볼 기구: 헬스장은 데드리프트 단, 수영장은 레인 물 한가운데, 클라이밍은 첫 벽.
  const PICK = { gym: (e) => e.find((s) => s.name.startsWith('lift-a')), pool: (e) => e.find((s) => s.lap > 0), climb: (e) => e[0] };
  for (const layout of process.env.ONLY_REFUSE ? [] : ['gym', 'pool', 'climb']) {
    await open('idle', layout);
    const list = await members();
    const who = list[0];
    const spot = PICK[layout](await page.evaluate(() => window.__world.equipment()));
    if (!spot) {
      check(`${layout}: 기구 자리 찾기`, false);
      continue;
    }
    // 레인은 물길 가운데에 놓는다(출발 자리에서 떨어진 곳에 놓아도 그 레인에 들어가야 한다).
    const target = spot.lap > 0 ? { x: spot.x + Math.sin(spot.facing) * spot.lap * 0.5, z: spot.z + Math.cos(spot.facing) * spot.lap * 0.5 } : { x: spot.x, z: spot.z + 0.3 };
    const tag = await carry(who, target);
    check(`${layout}: 끌고 가는 동안 이름표가 운동을 알린다`, tag.includes('기억 정리 운동'), tag);
    await page.waitForTimeout(3500);
    let me = (await members()).find((m) => m.id === who.id);
    check(`${layout}: 「${spot.name}」 에서 운동`, !STILL.has(me.animation), `${fmt(me)} ${me.animation} · 말풍선 ${me.bubble}`);
    await page.screenshot({ path: join(out, `${layout}-workout.png`) });
    // 가짜 데몬은 10초 일하고 끝낸다. 그래도 25초는 운동한다.
    await page.waitForTimeout(12000);
    me = (await members()).find((m) => m.id === who.id);
    check(`${layout}: 일이 끝나도 한 세트(25초)는 채운다`, !STILL.has(me.animation), `${me.animation} · ${me.bubble}`);
    await page.waitForTimeout(11000);
    me = (await members()).find((m) => m.id === who.id);
    check(`${layout}: 끝나면 결과 한 줄을 말한다`, (me.bubble ?? '').includes('9→7'), `${me.bubble}`);
    await page.screenshot({ path: join(out, `${layout}-done.png`) });
    await page.waitForTimeout(6000);
    me = (await members()).find((m) => m.id === who.id);
    check(`${layout}: 쉬는 곳으로 돌아간다`, dist(me, spot) > 1.5, `${fmt(me)} ${me.animation}`);
  }

  // 일하는 세션은 받지 않는다.
  await open('work', 'gym');
  const crowd = await members();
  const busy = crowd[0];
  // 다른 세션이 있는 기구에 놓으면 합치기가 먼저다: 아무도 없는 기구를 고른다.
  const spot = (await page.evaluate(() => window.__world.equipment())).find((s) => s.lap === 0 && crowd.every((m) => dist(m, s) > 1.6));
  const tag = await carry(busy, { x: spot.x, z: spot.z + 0.3 });
  check('일하는 세션을 끌면 이름표가 운동은 끝난 뒤라고 알린다', tag.includes('일하는 중'), `${spot.name} · ${tag}`);
  await page.waitForTimeout(600);
  const me = (await members()).find((m) => m.id === busy.id);
  check('일하는 세션은 받지 않고 까닭을 말한다', (me.bubble ?? '').includes('일하는 중'), `${me.bubble}`);

  check('페이지 오류 없음', errors.length === 0, errors.join(' | '));
} finally {
  await browser?.close();
  for (const kid of kids) kid.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(failed ? `실패 ${failed}개 / ${results.length}개` : `모두 통과 ${results.length}개`);
process.exit(failed ? 1 : 0);
