// 내려놓은 자리에 머무르기 + 운동 맵에서 한가할 때 쉬는 곳으로 가기 확인.
// 가짜 데몬과 개발 서버를 빈 포트로 띄우고, 머리 없는 Chromium 으로 방을 열어 구성원 자리를 읽는다.
//   node tools/drop-check.mjs <출력 폴더>
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const out = process.argv[2];
if (!out) throw new Error('사용: node tools/drop-check.mjs <출력 폴더>');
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
  spawn('node', ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], { cwd: root, stdio: 'ignore' }),
];

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? '통과' : '실패'}  ${name}${detail ? ` — ${detail}` : ''}`);
};
const url = (scenario, layout) => {
  const q = new URLSearchParams({ time: '14', ws: `ws://127.0.0.1:${mockPort}/?scenario=${scenario}` });
  if (layout) q.set('layout', layout);
  return `http://127.0.0.1:${webPort}/?${q}`;
};
const fmt = (p) => `(${p.x.toFixed(2)}, ${p.z.toFixed(2)})`;

let browser;
try {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${webPort}/`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  browser = await chromium.launch({ headless: true, channel: process.env.PW_CHANNEL ?? 'msedge' });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const members = () => page.evaluate(() => window.__world.members());
  const open = async (scenario, layout) => {
    await page.goto(url(scenario, layout));
    await page.waitForFunction(() => window.__world && window.__world.members().length >= 4, null, { timeout: 20000 });
    const fold = page.locator('.chat-head').getByRole('button', { name: '닫기', exact: true });
    if (await fold.count()) await fold.click();
    // 걸어가 자리를 잡을 때까지.
    await page.waitForTimeout(9000);
  };

  // ---------- 1. 운동 맵: 한가하면 오른쪽 쉬는 곳에서 기다린다 ----------
  const REST_X = { gym: 3.1, climb: 3.1, pool: 2.3 };
  for (const layout of ['gym', 'climb', 'pool']) {
    await open('idle', layout);
    const list = await members();
    const away = list.filter((m) => m.x < REST_X[layout]);
    check(`${layout}: 한가한 ${list.length}명 모두 쉬는 곳(x > ${REST_X[layout]})`, away.length === 0, list.map((m) => `${m.name}${fmt(m)} ${m.animation}`).join(' · '));
    const walking = list.filter((m) => m.animation === 'walk');
    check(`${layout}: 다 도착해 서 있음`, walking.length === 0, walking.map((m) => m.name).join(','));
    await page.screenshot({ path: join(out, `idle-${layout}.png`) });
  }

  // ---------- 2. 사무실: 집어서 빈 곳에 놓으면 그 자리에 머문다 ----------
  await open('idle', 'office');
  const before = await members();
  const who = before[0];
  const target = { x: who.x - 3.0, z: who.z + 1.2 };
  const at = (x, z, y) => page.evaluate(([x, z, y]) => window.__world.screenOf(x, z, y), [x, z, y]);
  const grabAt = await at(who.x, who.z, 0.5);
  const from15 = await at(who.x, who.z, 1.5);
  const to15 = await at(target.x, target.z, 1.5);
  const drop = { x: grabAt.x + (to15.x - from15.x), y: grabAt.y + (to15.y - from15.y) };
  const carry = async (to, release = 'up', wait = 2500, grab = null) => {
    const now = (await members()).find((m) => m.id === who.id);
    const p = grab ?? (await at(now.x, now.z, 0.5));
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.move(p.x + 5, p.y - 5);
    await page.mouse.move(p.x + 12, p.y - 12, { steps: 3 });
    await page.mouse.move(to.x, to.y, { steps: 12 });
    await page.waitForTimeout(700);
    if (release === 'escape') {
      await page.keyboard.press('Escape');
      await page.mouse.up();
    } else await page.mouse.up();
    await page.waitForTimeout(wait);
  };
  await page.screenshot({ path: join(out, 'office-before.png') });
  await carry(drop);
  let mine = (await members()).find((m) => m.id === who.id);
  const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  check('놓은 곳에 내려앉음', dist(mine, target) < 0.5, `처음 ${fmt(who)} → 놓은 곳 ${fmt(target)} → 지금 ${fmt(mine)} ${mine.animation}`);
  await page.screenshot({ path: join(out, 'office-dropped.png') });
  await page.waitForTimeout(5000);
  const later = (await members()).find((m) => m.id === who.id);
  check('몇 초 뒤에도 그 자리', dist(later, mine) < 0.05 && later.animation !== 'walk', `${fmt(later)} ${later.animation}`);

  // 다시 집어 다른 곳에 놓아도 그곳에 머문다.
  const target2 = { x: target.x + 1.0, z: target.z - 0.8 };
  const t2 = await at(target2.x, target2.z, 1.5);
  const m15 = await at(later.x, later.z, 1.5);
  const g2 = await at(later.x, later.z, 0.5);
  await carry({ x: g2.x + (t2.x - m15.x), y: g2.y + (t2.y - m15.y) });
  mine = (await members()).find((m) => m.id === who.id);
  check('한 번 더 옮겨도 그 자리', dist(mine, target2) < 0.5, `${fmt(target2)} → ${fmt(mine)}`);

  // Esc 로 그만두면 옮기지 않는다(내려놓았던 자리로 돌아간다).
  const p0 = await at(mine.x, mine.z, 1.5);
  await carry({ x: p0.x - 200, y: p0.y + 60 }, 'escape');
  const esc = (await members()).find((m) => m.id === who.id);
  check('Esc 로 그만두면 원래 있던 곳', dist(esc, mine) < 0.05, `${fmt(mine)} → ${fmt(esc)}`);

  // 일을 시작하면 자기 자리로 가고, 끝나면 원래 한가할 때 자리로 돌아간다(내려놓은 곳은 잊는다).
  await page.evaluate((id) => window.__world.setStatus(id, { state: 'thinking' }), who.id);
  await page.waitForTimeout(8000);
  const working = (await members()).find((m) => m.id === who.id);
  check('일을 시작하면 자리로 감', dist(working, mine) > 1 && working.animation !== 'walk', `${fmt(working)} ${working.animation}`);
  // 일하는 중에 옮기면 놓인 곳에 잠깐 서 있다가 자기 자리로 돌아가 하던 일을 잇는다.
  {
    const tw = await at(mine.x, mine.z, 1.5);
    const fw = await at(working.x, working.z, 1.5);
    // 앉아 일하는 캐릭터는 의자 자리가 서는 자리와 어긋나 있으니 머리 바로 아래(몸통)를 집는다.
    const head = await page.evaluate((id) => window.__world.probe(id).head, who.id);
    const gw = { x: head[0], y: head[1] + 25 };
    const dy = gw.y - fw.y;
    await carry({ x: tw.x + (gw.x - fw.x), y: tw.y + dy }, 'up', 0, gw);
    await page.screenshot({ path: join(out, 'work-dropped.png') });
    // 놓은 뒤 3초 동안 0.1초마다 본다: 놓인 곳에 섰다가 자기 자리로 걷기 시작해야 한다.
    const t0 = Date.now();
    const trace = [];
    while (Date.now() - t0 < 3000) {
      const m = (await members()).find((m) => m.id === who.id);
      trace.push({ t: Date.now() - t0, ...m });
      await page.waitForTimeout(100);
    }
    const first = trace[0];
    const walkAt = trace.find((m) => m.animation === 'walk')?.t ?? null;
    // 기다리는 시간(1.6초)은 느린 시험 환경에서 밀린 시간을 한꺼번에 흘려 짧게 재지므로 참고로만 남긴다.
    check('일하다 옮기면 놓인 곳으로 옮겨짐', dist(first, working) > 2 && walkAt !== null, `일하던 곳 ${fmt(working)} → 놓인 곳 ${fmt(first)} ${first.animation}, 걷기 시작 ${walkAt}ms(참고)`);
    await page.waitForTimeout(8000);
    const resumed = (await members()).find((m) => m.id === who.id);
    check('그다음 자기 자리로 돌아가 일을 이음', dist(resumed, working) < 0.05 && resumed.animation === working.animation, `일하던 곳 ${fmt(working)} ${working.animation} → ${fmt(resumed)} ${resumed.animation}`);
  }
  await page.evaluate((id) => window.__world.setStatus(id, { state: 'idle' }), who.id);
  await page.waitForTimeout(8000);
  const back = (await members()).find((m) => m.id === who.id);
  check('일이 끝나면 원래 한가할 때 자리', dist(back, who) < 0.05, `원래 ${fmt(who)} → ${fmt(back)}`);

  // ---------- 3. 휴대폰: 길게 누르면 집히고, 바로 끌면 화면만 옮겨진다 ----------
  const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const phone = await phoneCtx.newPage();
  phone.on('pageerror', (e) => errors.push(String(e)));
  const cdp = await phoneCtx.newCDPSession(phone);
  const touch = (type, p) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p.x, y: p.y }] : [] });
  // 사무실은 버튼에서 뺐지만 주소로는 열린다. 휴대폰에서 당겨 보이며 시작하는 방이라 화면 끌기를 여기서 본다.
  await phone.goto(url('idle', 'office'));
  await phone.waitForFunction(() => window.__world && window.__world.members().length >= 4, null, { timeout: 20000 });
  await phone.waitForTimeout(9000);
  const pm = () => phone.evaluate(() => window.__world.members());
  const ps = (x, z, y) => phone.evaluate(([x, z, y]) => window.__world.screenOf(x, z, y), [x, z, y]);
  const pick2 = async () => {
    // 화면 안에 몸이 보이는 구성원 하나.
    for (const m of await pm()) {
      const p = await ps(m.x, m.z, 0.5);
      if (p.x > 40 && p.x < 350 && p.y > 160 && p.y < 640) return { m, p };
    }
    return null;
  };
  let found = await pick2();
  check('휴대폰: 화면 안에 구성원이 보임', found !== null);
  if (found) {
    // 바로 끌기: 화면만 옮겨지고 캐릭터는 그대로.
    const { m, p } = found;
    await touch('touchStart', p);
    for (let i = 1; i <= 6; i++) {
      await touch('touchMove', { x: p.x + i * 12, y: p.y + i * 6 });
      await phone.waitForTimeout(30);
    }
    await touch('touchEnd');
    await phone.waitForTimeout(1500);
    const still = (await pm()).find((x) => x.id === m.id);
    const moved = await ps(m.x, m.z, 0.5);
    check('휴대폰: 바로 끌면 캐릭터는 그대로', dist(still, m) < 0.05, `${fmt(m)} → ${fmt(still)}`);
    check('휴대폰: 바로 끌면 화면이 옮겨짐', Math.hypot(moved.x - p.x, moved.y - p.y) > 20, `${p.x.toFixed(0)},${p.y.toFixed(0)} → ${moved.x.toFixed(0)},${moved.y.toFixed(0)}`);

    // 길게 눌렀다 끌기: 집혀서 놓은 곳에 머문다.
    found = await pick2();
    const { m: m2, p: p2 } = found;
    const goal = { x: m2.x - 1.2, z: m2.z + 1.0 };
    const a15 = await ps(m2.x, m2.z, 1.5);
    const b15 = await ps(goal.x, goal.z, 1.5);
    const to = { x: p2.x + (b15.x - a15.x), y: p2.y + (b15.y - a15.y) };
    await touch('touchStart', p2);
    await phone.waitForTimeout(700);
    const tagShown = await phone.locator('.carry-tag').isVisible();
    check('휴대폰: 길게 누르면 집힘(이름표가 뜸)', tagShown, tagShown ? await phone.locator('.carry-tag').innerText() : '');
    await phone.screenshot({ path: join(out, 'phone-hold.png') });
    for (let i = 1; i <= 10; i++) {
      await touch('touchMove', { x: p2.x + ((to.x - p2.x) * i) / 10, y: p2.y + ((to.y - p2.y) * i) / 10 });
      await phone.waitForTimeout(40);
    }
    await phone.waitForTimeout(500);
    await touch('touchEnd');
    await phone.waitForTimeout(2500);
    const placed = (await pm()).find((x) => x.id === m2.id);
    check('휴대폰: 길게 눌러 옮긴 곳에 머묾', dist(placed, goal) < 0.5, `${fmt(m2)} → 놓은 곳 ${fmt(goal)} → ${fmt(placed)}`);
    const sheet = await phone.locator('.chat-head').count();
    check('휴대폰: 옮긴 뒤 대화 판이 열리지 않음(누르기로 치지 않음)', sheet === 0, `대화 판 ${sheet}`);
    await phone.screenshot({ path: join(out, 'phone-dropped.png') });
  }
  await phoneCtx.close();

  check('페이지 오류 없음', errors.length === 0, errors.join(' | '));
} finally {
  await browser?.close();
  for (const kid of kids) kid.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(failed ? `실패 ${failed} / ${results.length}` : `모두 통과 (${results.length})`);
process.exit(failed ? 1 : 0);
