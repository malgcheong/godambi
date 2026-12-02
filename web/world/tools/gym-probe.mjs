// 헬스장 갈무리 + 동물 뼈 위치 재기. node tools/gym-probe.mjs <출력 폴더> [query]
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const out = process.argv[2];
const extra = process.argv[3] ?? '';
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
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const q = new URLSearchParams({ time: '14', layout: 'gym', ui: '0', avatar: 'animal', ws: `ws://127.0.0.1:${mockPort}/?scenario=work` });
  for (const [k, v] of new URLSearchParams(extra)) q.set(k, v);
  await page.goto(`http://127.0.0.1:${webPort}/?${q}`);
  await page.waitForFunction(() => window.__world && window.__world.members().length >= 4, null, { timeout: 30000 });
  await page.waitForTimeout(9000);
  await page.screenshot({ path: join(out, 'room.png') });
  const members = await page.evaluate(() => window.__world.members());
  console.log(JSON.stringify(members.map((m) => [m.id, m.animation])));
  const bones = await page.evaluate(() => {
    const res = {};
    for (const m of window.__world.members()) {
      const av = window.__world.avatar(m.id);
      if (!av) continue;
      av.root.updateWorldMatrix(true, true);
      const inv = av.root.matrixWorld.clone().invert();
      const r = {};
      for (const name of ['Spine01', 'Head', 'L_Upperarm', 'L_Forearm', 'L_Hand', 'L_Thigh', 'L_Calf']) {
        const b = av.root.getObjectByName(name);
        if (!b) continue;
        const e = b.matrixWorld.clone().premultiply(inv).elements;
        r[name] = [e[12], e[13], e[14]].map((v) => +(v / av.root.scale.x).toFixed(3));
      }
      res[m.id] = r;
    }
    return res;
  });
  console.log(JSON.stringify(bones, null, 1));
  const follow = process.env.FOLLOW;
  if (follow) {
    await page.evaluate(([id, z]) => window.__world.focus(id, z), [follow, Number(process.env.ZOOM ?? 3.4)]);
    const n = Number(process.env.FRAMES ?? 12);
    for (let i = 0; i < n; i++) {
      await page.waitForTimeout(Number(process.env.EVERY ?? 1250));
      await page.screenshot({ path: join(out, `f-${String(i).padStart(2, '0')}.png`) });
    }
  }
  if (errors.length) console.log('페이지 오류:', errors.join('\n'));
} finally {
  await browser?.close();
  for (const k of kids) k.kill();
}
