// 몸에 걸치는 것(초크백·땀 밴드 등) 가까이 찍기. 가짜 데몬과 개발 서버를 빈 포트로 띄운다.
//   node tools/chalk-shot.mjs <출력 폴더> <species> [scenario=rest] [zoom=7]   방은 LAYOUT=gym 처럼 바꾼다(기본 climb).
//   EXTRA='stroke=swimBack' 로 주소 매개변수를 더하고, FRAMES=8 이면 첫 구성원을 0.3초(FRAME_MS)마다 여러 장 찍는다. 헤엄처럼 움직이는 것은 EXTRA 에 slow=8 을 넣어 느리게 한다.
//   SCALE=3 이면 세 배 촘촘하게, CLIP=420x340 이면 화면 한가운데만 잘라 찍는다(작은 몸짓을 크게 볼 때).
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const [out, species, scenario = 'rest', zoom = '7'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const freePort = () => new Promise((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });
const mockPort = await freePort();
const webPort = await freePort();
const kids = [
  spawn('node', ['mock/mock-daemon.mjs'], { cwd: root, env: { ...process.env, MOCK_PORT: String(mockPort) }, stdio: 'ignore' }),
  spawn('npx', ['vite', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], { cwd: root, stdio: 'ignore' }),
];
let browser;
try {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`http://127.0.0.1:${webPort}/`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 250)); }
  browser = await chromium.launch({ headless: true });
  const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: Number(process.env.SCALE ?? 1) })).newPage();
  page.on('pageerror', (e) => console.log('페이지 오류', String(e)));
  const q = new URLSearchParams({ time: '14', layout: process.env.LAYOUT ?? 'climb', ui: '0', avatar: 'animal', species, ws: `ws://127.0.0.1:${mockPort}/?scenario=${scenario}` });
  for (const [k, v] of new URLSearchParams(process.env.EXTRA ?? '')) q.set(k, v);
  await page.goto(`http://127.0.0.1:${webPort}/?${q}`);
  await page.waitForFunction(() => window.__world && window.__world.members().length >= 4, null, { timeout: 30000 });
  await page.waitForTimeout(9000);
  const members = await page.evaluate(() => window.__world.members());
  console.log(JSON.stringify(members.map((m) => [m.id, m.animation])));
  const [cw, ch] = (process.env.CLIP ?? '').split('x').map(Number);
  const clip = cw && ch ? { x: 600 - cw / 2, y: 450 - ch / 2, width: cw, height: ch } : undefined;
  const frames = Number(process.env.FRAMES ?? 0);
  if (frames > 0) {
    // 움직이는 구성원을 따라가며 찍는다: 찍을 때마다 그 구성원이 화면 어디에 있는지 물어 그 둘레를 자른다.
    const id = process.env.FOLLOW ?? members[0].id;
    for (let i = 0; i < frames; i++) {
      await page.evaluate(([who, z]) => window.__world.focus(who, z), [id, Number(zoom)]);
      await page.waitForTimeout(Number(process.env.FRAME_MS ?? 300));
      const at = await page.evaluate((who) => {
        const seen = window.__world.probe(who);
        return { x: seen.head[0] / devicePixelRatio + 60, y: seen.head[1] / devicePixelRatio + 175, animation: seen.animation };
      }, id);
      const box = cw && ch ? { x: Math.max(0, Math.min(1200 - cw, at.x - cw / 2)), y: Math.max(0, Math.min(900 - ch, at.y - ch / 2)), width: cw, height: ch } : undefined;
      await page.screenshot({ path: join(out, `${species}-${scenario}-f${String(i).padStart(2, '0')}-${at.animation}.png`), clip: box });
    }
  }
  for (const m of frames > 0 ? [] : members.slice(0, 4)) {
    await page.evaluate(([id, z]) => window.__world.focus(id, z), [m.id, Number(zoom)]);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: join(out, `${species}-${scenario}-${m.id}.png`), clip });
  }
} finally {
  await browser?.close();
  for (const kid of kids) kid.kill();
}
