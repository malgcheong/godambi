// 헬스장 바벨 점검: 쥔 바벨이 손(앞발)에 붙어 있는가, 기구에 놓인 바벨이 겹쳐 보이지 않는가.
// 사용: node tools/bar-check.mjs "$PWD" <출력 폴더>
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const [root, out] = process.argv.slice(2);
const require = createRequire(join(root, 'package.json'));
const { chromium } = require('playwright-core');
mkdirSync(out, { recursive: true });
const freePort = () => new Promise((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });
const mockPort = await freePort(); const webPort = await freePort();
const kids = [
  spawn('node', ['mock/mock-daemon.mjs'], { cwd: root, env: { ...process.env, MOCK_PORT: String(mockPort) }, stdio: 'ignore' }),
  spawn('npx', ['vite', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], { cwd: root, stdio: 'ignore' }),
];
let pass = 0, fail = 0;
const check = (name, ok, note = '') => { console.log(`${ok ? '통과' : '실패'}  ${name}${note ? ' — ' + note : ''}`); ok ? pass++ : fail++; };
let browser;
try {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`http://127.0.0.1:${webPort}/`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 250)); }
  browser = await chromium.launch({ headless: true });
  // 모습(유령·동물)과 동물 종류마다 한 세트(15초)를 지켜본다.
  for (const [label, avatar, species] of [['유령', 'ghost', ''], ['수달', 'animal', 'otter'], ['펭귄', 'animal', 'penguin']]) {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
    const q = new URLSearchParams({ time: '14', layout: 'gym', ui: '0', avatar, ws: `ws://127.0.0.1:${mockPort}/?scenario=work` });
    if (species) q.set('species', species);
    await page.goto(`http://127.0.0.1:${webPort}/?${q}`);
    await page.waitForFunction(() => window.__world && window.__world.members().length >= 4, null, { timeout: 30000 });
    await page.waitForTimeout(9000);
    const stats = {};
    for (let i = 0; i < 110; i++) {
      const rows = await page.evaluate(() => window.__world.members().map((m) => {
        const av = window.__world.avatar(m.id);
        const bar = av?.root.getObjectByName('heldBarbell');
        if (!av || !bar || !bar.visible) return null;
        av.root.updateWorldMatrix(true, true);
        const inv = av.root.matrixWorld.clone().invert();
        const local = (o) => { const e = o.matrixWorld.clone().premultiply(inv).elements; return [e[12], e[13], e[14]]; };
        // 손: 동물은 앞발 바닥 표시점, 유령은 두 손 덩어리.
        const hands = av.paws?.length === 2 ? av.paws.map(local) : [av.nubL, av.nubR].map((n) => local(n.children[0]));
        const grip = (av.pose ?? av.params).grip;
        const gap = Math.max(...hands.map((h) => Math.hypot(h[1] - bar.position.y, h[2] - bar.position.z)));
        // 이 사람 곁의 기구 바벨이 보이는가.
        let scene = av.root; while (scene.parent) scene = scene.parent;
        let twin = 0;
        const box = new (bar.position.constructor)();
        scene.traverse((o) => { if (o.userData.liftBar && o.visible) { o.getWorldPosition(box); const c = o.children[0]; if (c) c.getWorldPosition(box); if (Math.hypot(box.x - av.root.position.x, box.z - av.root.position.z) < 0.9) twin++; } });
        return { id: m.id, anim: m.animation, grip, gap, barY: bar.position.y, twin };
      }));
      for (const r of rows) {
        if (!r) continue;
        const s = (stats[r.id] ??= { anim: r.anim, gripped: 0, worst: 0, lo: Infinity, hi: -Infinity, twin: 0 });
        s.twin += r.twin;
        if (r.grip > 0.99) { s.gripped++; s.worst = Math.max(s.worst, r.gap); s.lo = Math.min(s.lo, r.barY); s.hi = Math.max(s.hi, r.barY); }
      }
      await page.waitForTimeout(150);
    }
    const seen = new Set();
    for (const s of Object.values(stats)) {
      if (seen.has(s.anim) || s.gripped < 20) continue;
      seen.add(s.anim);
      check(`${label}·${s.anim}: 쥔 바벨이 손에 붙어 있음`, s.worst < 0.02, `가장 벌어진 틈 ${(s.worst * 100).toFixed(1)}cm`);
      check(`${label}·${s.anim}: 바벨이 눈에 띄게 오르내림`, s.hi - s.lo > 0.05, `${((s.hi - s.lo) * 100).toFixed(0)}cm`);
      check(`${label}·${s.anim}: 기구의 바벨이 겹쳐 보이지 않음`, s.twin === 0);
    }
    // 바벨을 드는 운동은 지금 배치에 데드리프트뿐이다(스쿼트·벤치프레스는 뺐다).
    check(`${label}: 데드리프트를 봄`, seen.has('deadlift'), [...seen].join(', '));
    check(`${label}: 화면 오류 없음`, errors.length === 0, errors.join(' | ').slice(0, 200));
    await page.screenshot({ path: join(out, `${label}.png`) });
    await page.context().close();
  }
} finally {
  await browser?.close();
  for (const kid of kids) kid.kill();
}
console.log(`\n통과 ${pass}, 실패 ${fail}`);
process.exit(fail ? 1 : 0);
