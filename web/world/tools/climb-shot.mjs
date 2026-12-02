// 클라이밍장 갈무리. 가짜 데몬과 개발 서버를 빈 포트로 띄우고 방 전체와 벽·매트 가까이를 찍는다.
//   node tools/climb-shot.mjs <출력 폴더> [scenario=work] [추가 주소 매개변수]
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const out = process.argv[2];
if (!out) throw new Error('사용: node tools/climb-shot.mjs <출력 폴더> [scenario] [query]');
const scenario = process.argv[3] ?? 'work';
const extra = process.argv[4] ?? '';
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
  spawn('node', ['mock/mock-daemon.mjs'], { cwd: root, env: { ...process.env, MOCK_PORT: String(mockPort) }, stdio: 'ignore' }),
  spawn('npx', ['vite', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], { cwd: root, stdio: 'ignore' }),
];

let browser;
try {
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${webPort}/`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  browser = await chromium.launch({ headless: true });
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const q = new URLSearchParams({ time: '14', layout: 'climb', ui: '0', ws: `ws://127.0.0.1:${mockPort}/?scenario=${scenario}` });
  for (const [k, v] of new URLSearchParams(extra)) q.set(k, v);
  await page.goto(`http://127.0.0.1:${webPort}/?${q}`);
  await page.waitForFunction(() => window.__world && window.__world.members().length >= 4, null, { timeout: 30000 });
  await page.waitForTimeout(9000);
  await page.screenshot({ path: join(out, 'room.png') });
  const members = await page.evaluate(() => window.__world.members());
  console.log(JSON.stringify(members.map((m) => [m.id, m.animation, +m.x.toFixed(2), +m.z.toFixed(2)])));
  for (const m of members.slice(0, 6)) {
    await page.evaluate((id) => window.__world.focus(id, 3.2), m.id);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: join(out, `m-${m.id}.png`) });
  }
  // 한 사람을 따라가며 오르기 한 판(18초)을 1.5초마다 찍는다: CLIMB_FOLLOW=<id>
  const follow = process.env.CLIMB_FOLLOW;
  if (follow) {
    await page.evaluate(([id, zoom]) => window.__world.focus(id, zoom), [follow, Number(process.env.CLIMB_ZOOM ?? 2.6)]);
    for (let i = 0; i < 12; i++) {
      await page.waitForTimeout(1500);
      await page.screenshot({ path: join(out, `f-${follow}-${String(i).padStart(2, '0')}.png`) });
    }
  }
  if (errors.length) console.log('페이지 오류:', errors.join('\n'));
} finally {
  await browser?.close();
  for (const kid of kids) kid.kill();
}
