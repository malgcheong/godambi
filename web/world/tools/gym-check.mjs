// 헬스장 새 운동 점검: 러닝머신 벨트가 뛰는 동안만 흐르는가, 글러브가 샌드백에 닿고 샌드백이 흔들리는가,
// 덤벨이 손(앞발)에 붙어 오르내리는가(덤벨컬은 한 팔씩, 인클라인 프레스는 두 팔 함께), 내려놓은 덤벨이 겹쳐 보이지 않는가.
// 사용: node tools/gym-check.mjs "$PWD" <출력 폴더>
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const [root, out] = process.argv.slice(2);
const require = createRequire(join(root, 'package.json'));
const { chromium } = require('playwright-core');
mkdirSync(out, { recursive: true });
const freePort = () => new Promise((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });
const mockPort = await freePort(); const webPort = await freePort();
// 다섯 명으로 돈다(넷째가 인클라인 벤치, 다섯째가 덤벨 자리에 선다).
const membersFile = join(out, 'members.json');
writeFileSync(membersFile, JSON.stringify(['dad:아빠', 'mom:엄마', 'hyung:형', 'maknae:막내', 'nuna:누나'].map((m) => ({ id: m.split(':')[0], name: m.split(':')[1], role: '개발', cwd: 'D:/work' }))));
const kids = [
  spawn('node', ['mock/mock-daemon.mjs'], { cwd: root, env: { ...process.env, MOCK_PORT: String(mockPort), MOCK_MEMBERS: membersFile }, stdio: 'ignore' }),
  spawn('npx', ['vite', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], { cwd: root, stdio: 'ignore' }),
];
let pass = 0, fail = 0;
const check = (name, ok, note = '') => { console.log(`${ok ? '통과' : '실패'}  ${name}${note ? ' — ' + note : ''}`); ok ? pass++ : fail++; };
// 샌드백 반지름과 글러브 끝까지의 거리(furniture-gym.ts 의 BAG.r, GLOVE.tip).
const BAG_R = 0.15, GLOVE_TIP = 0.075;
let browser;
try {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`http://127.0.0.1:${webPort}/`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 250)); }
  browser = await chromium.launch({ headless: true });
  for (const [label, avatar, species] of [['유령', 'ghost', ''], ['수달', 'animal', 'otter'], ['펭귄', 'animal', 'penguin']]) {
    const page = await (await browser.newContext({ viewport: { width: 900, height: 600 } })).newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
    const q = new URLSearchParams({ time: '14', layout: 'gym', ui: '0', avatar, ws: `ws://127.0.0.1:${mockPort}/?scenario=work` });
    if (species) q.set('species', species);
    await page.goto(`http://127.0.0.1:${webPort}/?${q}`);
    await page.waitForFunction(() => window.__world && window.__world.members().length >= 5, null, { timeout: 30000 });
    // 가짜 데몬의 다섯째는 쉬고 있으므로 일하게 바꾼다. 다섯 사람이 모두 제 기구에 닿을 때까지 기다린다.
    await page.evaluate(() => window.__world.setStatus('nuna', { state: 'thinking' }));
    await page.waitForFunction(() => ['run', 'punch', 'curl', 'deadlift', 'incline'].every((a) => window.__world.members().some((m) => m.animation === a)), null, { timeout: 40000 });
    await page.waitForTimeout(2500);
    // 한 번에 여러 프레임을 화면 안에서 잰다(밖에서 한 장씩 물으면 닿는 순간을 놓친다).
    const s = await page.evaluate(async ([BAG_R, GLOVE_TIP]) => {
      const members = window.__world.members();
      const av = (anim) => window.__world.avatar(members.find((m) => m.animation === anim).id);
      const runner = av('run'), boxer = av('punch'), curler = av('curl'), presser = av('incline');
      let scene = runner.root; while (scene.parent) scene = scene.parent;
      const V = runner.root.position.constructor;
      const world = (o) => o.getWorldPosition(new V());
      const props = []; const pairs = [];
      scene.traverse((o) => { if (o.userData.gymProp) props.push(o); if (o.userData.liftBar) pairs.push(o); });
      const near = (list, who) => list.slice().sort((a, b) => world(a).distanceTo(who.root.position) - world(b).distanceTo(who.root.position));
      const mills = near(props.filter((o) => o.userData.gymProp.kind === 'treadmill'), runner);
      const bag = near(props.filter((o) => o.userData.gymProp.kind === 'bag'), boxer)[0];
      const swing = bag.children.find((c) => c.isGroup);
      // 덤벨 받침대: 덤벨컬 하는 사람 곁의 것과, 아무도 없는 다른 자리의 것.
      const rests = pairs.filter((o) => o.children.length === 2 && o.children[0].isGroup);
      const mine = near(rests, curler)[0], spare = near(rests, curler)[1];
      const pressRest = near(rests, presser)[0];
      const stripeZ = (mill) => mill.children[0].position.z;
      const hands = (who) => (who.paws?.length === 2 ? who.paws : [who.nubL.children[0], who.nubR.children[0]]);
      const res = { frames: 0, deep: 0, moved: 0, idleMoved: 0, hits: 0, bestGap: 9, worstGap: 0, swing: 0, dbGap: 0, dbLo: [9, 9], dbHi: [-9, -9], twin: 0, spareShown: true, gloves: 0, dumbbells: 0, alone: 0, both: 0, pr: { n: 0, gap: 0, lo: [9, 9], hi: [-9, -9], twin: 0, apart: 0 } };
      let last = stripeZ(mills[0]); const idleStart = stripeZ(mills[1]);
      let peak = 0, peakGap = 9;
      const started = performance.now();
      await new Promise((done) => {
        const tick = () => {
          res.frames++;
          const z = stripeZ(mills[0]); if (Math.abs(z - last) > 1e-4) res.moved++; last = z;
          // 닿는 순간(hit 이 가장 클 때)의 글러브 끝과 샌드백 겉 사이 틈. 샌드백 축에서 글러브 가운데까지의 수평 거리로 잰다.
          const gloves = boxer.root.children.filter((c) => c.name === 'glove' && c.visible);
          res.gloves = Math.max(res.gloves, gloves.length);
          const hit = boxer.gym.hit;
          if (hit > 0.05 && gloves.length) {
            const axis = world(bag);
            const gap = Math.min(...gloves.map((g) => { const p = world(g); return Math.hypot(p.x - axis.x, p.z - axis.z) - BAG_R - GLOVE_TIP; }));
            if (hit > peak) { peak = hit; peakGap = gap; }
          } else if (peak > 0) {
            res.hits++; res.bestGap = Math.min(res.bestGap, Math.abs(peakGap)); res.worstGap = Math.max(res.worstGap, Math.abs(peakGap)); res.deep = Math.min(res.deep, peakGap); peak = 0; peakGap = 9;
          }
          res.swing = Math.max(res.swing, Math.abs(swing.rotation.x));
          const bells = curler.root.children.filter((c) => c.name === 'heldDumbbell' && c.visible);
          res.dumbbells = Math.max(res.dumbbells, bells.length);
          if (bells.length === 2) {
            const hs = hands(curler).map(world);
            bells.forEach((b, i) => {
              const p = world(b);
              res.dbGap = Math.max(res.dbGap, Math.min(...hs.map((h) => h.distanceTo(p))));
              res.dbLo[i] = Math.min(res.dbLo[i], p.y); res.dbHi[i] = Math.max(res.dbHi[i], p.y);
            });
            // 한 팔씩: 두 덤벨이 함께 높이 올라가 있는 때가 없어야 한다.
            const up = bells.map((b, i) => world(b).y - res.dbLo[i] > 0.04);
            if (up[0] && up[1]) res.both++; else if (up[0] || up[1]) res.alone++;
            if (mine.visible) res.twin++;
          }
          // 인클라인 프레스: 두 덤벨이 손에 붙어 함께 오르내린다.
          const pb = presser.root.children.filter((c) => c.name === 'heldDumbbell' && c.visible);
          res.pr.n = Math.max(res.pr.n, pb.length);
          if (pb.length === 2) {
            const hs = hands(presser).map(world);
            const ys = pb.map((b, i) => {
              const p = world(b);
              res.pr.gap = Math.max(res.pr.gap, Math.min(...hs.map((h) => h.distanceTo(p))));
              res.pr.lo[i] = Math.min(res.pr.lo[i], p.y); res.pr.hi[i] = Math.max(res.pr.hi[i], p.y);
              return p.y;
            });
            res.pr.apart = Math.max(res.pr.apart, Math.abs(ys[0] - ys[1]));
            if (pressRest.visible) res.pr.twin++;
          }
          if (!spare.visible) res.spareShown = false;
          if (performance.now() - started > 22000) done(); else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      res.idleMoved = Math.abs(stripeZ(mills[1]) - idleStart);
      return res;
    }, [BAG_R, GLOVE_TIP]);
    check(`${label}·러닝머신: 뛰는 동안 벨트가 흐름`, s.moved > s.frames * 0.9, `${s.frames}프레임 중 ${s.moved}`);
    check(`${label}·러닝머신: 아무도 없는 쪽 벨트는 멈춰 있음`, s.idleMoved < 1e-4);
    check(`${label}·샌드백: 글러브 둘을 낌`, s.gloves === 2);
    // 시험 환경은 느려서(초당 몇 프레임) 닿는 0.08초를 놓치기도 한다. 잰 것 가운데 가장 잘 닿은 순간과 가장 깊이 파고든 순간을 본다.
    check(`${label}·샌드백: 22초에 주먹을 네 번 넘게 봄`, s.hits >= 4, `${s.hits}번`);
    check(`${label}·샌드백: 닿는 순간 글러브 끝이 샌드백 겉에 있음`, s.bestGap < 0.02 && s.deep > -0.03, `가장 가까운 틈 ${(s.bestGap * 100).toFixed(1)}cm, 가장 깊이 ${(-s.deep * 100).toFixed(1)}cm`);
    check(`${label}·샌드백: 맞으면 흔들림`, s.swing > 0.08, `${((s.swing * 180) / Math.PI).toFixed(0)}도`);
    check(`${label}·덤벨: 두 손에 하나씩 듦`, s.dumbbells === 2);
    check(`${label}·덤벨: 손에 붙어 있음`, s.dbGap < 0.03, `가장 벌어진 틈 ${(s.dbGap * 100).toFixed(1)}cm`);
    check(`${label}·덤벨: 양쪽 다 눈에 띄게 오르내림`, Math.min(s.dbHi[0] - s.dbLo[0], s.dbHi[1] - s.dbLo[1]) > 0.07, `${((s.dbHi[0] - s.dbLo[0]) * 100).toFixed(0)}cm, ${((s.dbHi[1] - s.dbLo[1]) * 100).toFixed(0)}cm`);
    check(`${label}·덤벨: 한 팔씩 번갈아 듦`, s.alone > s.frames * 0.3 && s.both < s.alone * 0.05, `한 팔 ${s.alone}프레임, 두 팔 ${s.both}프레임`);
    check(`${label}·덤벨: 받침대의 덤벨이 겹쳐 보이지 않음`, s.twin === 0);
    check(`${label}·덤벨: 빈 자리의 덤벨은 받침대에 있음`, s.spareShown);
    check(`${label}·인클라인: 두 손에 덤벨을 하나씩 듦`, s.pr.n === 2);
    check(`${label}·인클라인: 덤벨이 손에 붙어 있음`, s.pr.gap < 0.03, `가장 벌어진 틈 ${(s.pr.gap * 100).toFixed(1)}cm`);
    check(`${label}·인클라인: 덤벨이 눈에 띄게 오르내림`, Math.min(s.pr.hi[0] - s.pr.lo[0], s.pr.hi[1] - s.pr.lo[1]) > 0.07, `${((s.pr.hi[0] - s.pr.lo[0]) * 100).toFixed(0)}cm, ${((s.pr.hi[1] - s.pr.lo[1]) * 100).toFixed(0)}cm`);
    check(`${label}·인클라인: 두 팔이 함께 움직임`, s.pr.apart < 0.04, `높이 차 최대 ${(s.pr.apart * 100).toFixed(1)}cm`);
    check(`${label}·인클라인: 바닥의 덤벨이 겹쳐 보이지 않음`, s.pr.twin === 0);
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
