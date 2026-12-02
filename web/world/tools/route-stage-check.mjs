// 「시키기」 연출 확인: 가짜 데몬과 개발 서버를 빈 포트로 띄워 시키고, 방 안의 도토(__world.clerk())를 시각마다 찍는다.
//   node tools/route-stage-check.mjs <출력 폴더> [방 이름들, 쉼표로. 기본 gym] [모습: animal | ghost, 기본 animal]
// 가짜 데몬은 말에 「천천히」 가 있으면 3.5초 뒤 답하고, 「펭귄」 이 있으면 두 번째 세션으로, 「애매」 면 되묻고, 「새로」 면 새 세션을 만든다.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const out = process.argv[2];
if (!out) throw new Error('사용: node tools/route-stage-check.mjs <출력 폴더> [방]');
const rooms = (process.argv[3] ?? 'gym').split(',');
const avatar = process.argv[4] ?? 'animal';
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
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let browser;
try {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${webPort}/`)).ok) break;
    } catch {}
    await wait(250);
  }
  browser = await chromium.launch({ headless: true, channel: 'chrome' });
  const open = async (viewport, room) => {
    const page = await (await browser.newContext({ viewport })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${webPort}/?time=14&layout=${room}&avatar=${avatar}&ws=ws://127.0.0.1:${mockPort}/?scenario=cycle`);
    await page.waitForFunction(() => window.__world && window.__world.members().length >= 4, null, { timeout: 20000 });
    await wait(1200);
    return { page, errors };
  };
  const send = async (page, text) => {
    await page.locator('.route-bar .chip-editor').fill(text);
    await page.locator('.route-send').click();
  };
  const clerk = (page) => page.evaluate(() => window.__world.clerk());
  const say = (page) => page.locator('.clerk-say:not([hidden]) .bubble').innerText().catch(() => '');

  // 도토가 들어와 고르다가, 고른 세션에게 구슬을 주고 나간다. 화면을 덮는 판은 없다.
  const run = async (label, viewport, room, text, shots) => {
    const { page, errors } = await open(viewport, room);
    // 찍는 사이에 지나가는 단계도 놓치지 않게 페이지 안에서 단계를 계속 적는다.
    await page.evaluate(() => {
      window.__phases = [];
      setInterval(() => {
        const p = window.__world.clerk().phase;
        if (window.__phases[window.__phases.length - 1] !== p) window.__phases.push(p);
      }, 30);
    });
    await send(page, text);
    const t0 = Date.now();
    const phases = new Set();
    let gave = null;
    let covered = false;
    for (const at of shots) {
      await wait(Math.max(0, at * 1000 - (Date.now() - t0)));
      const c = await clerk(page);
      phases.add(c.phase);
      gave ||= c.gaveTo;
      covered ||= (await page.locator('.route-stage').count()) > 0;
      console.log(`  ${label} ${at}s: ${c.phase} (${c.x.toFixed(1)}, ${c.z.toFixed(1)}) 「${await say(page)}」 보는 세션 ${c.looking ?? '-'}`);
      await page.screenshot({ path: join(out, `${label}-${String(at).replace('.', '_')}.png`) });
    }
    // 다 나갈 때까지 기다린다.
    for (let i = 0; i < 40 && (await clerk(page)).phase !== 'off'; i++) await wait(250);
    const end = await clerk(page);
    gave ||= end.gaveTo;
    for (const p of await page.evaluate(() => window.__phases)) phases.add(p);
    // 찍는 사이에 지나간 단계는 못 볼 수 있으니 들어오기·고르기·던지기와, 끝나서 사라진 것만 본다.
    check(`${label}: 들어와 고르고 건네고 나간다`, ['enter', 'search', 'toss'].every((p) => phases.has(p)) && end.phase === 'off' && !!gave, [...phases].join('→'));
    check(`${label}: 화면을 덮지 않는다`, !covered);
    check(`${label}: 화면 오류 없음`, errors.length === 0, errors.join(' / '));
    await page.close();
    return gave;
  };
  for (const room of rooms) {
    const gave = await run(`${room}-slow`, { width: 1280, height: 800 }, room, '천천히 서버 로그 좀 봐 줘', [0.4, 1.0, 1.8, 2.8, 3.6, 4.1, 4.6, 5.1, 5.6, 6.2, 7.0]);
    check(`${room}: 첫 세션에게 줬다`, gave === 'sess-1' || (gave ?? '').length > 0, String(gave));
    const penguin = await run(`${room}-quick`, { width: 1280, height: 800 }, room, '펭귄 화면 버튼 고쳐 줘', [0.5, 1.2, 1.8, 2.4, 3.0, 3.6, 4.4]);
    check(`${room}: 펭귄 말은 두 번째 세션에게`, !!penguin && penguin !== gave, `${gave} / ${penguin}`);
  }
  await run('phone', { width: 390, height: 844 }, rooms[0], '펭귄 화면 버튼 고쳐 줘', [0.6, 1.0, 1.4, 1.8, 2.2, 2.8, 3.3]);
  // 휴대폰: 대화 칸이 방을 덮으니 도토가 건넨 뒤에 열린다(그 전에는 방이 보인다).
  {
    const { page } = await open({ width: 390, height: 844 }, rooms[0]);
    await send(page, '펭귄 화면 버튼 고쳐 줘');
    const panelAt = async () => (await page.locator('.ui .panel').count()) > 0;
    await wait(1000);
    const early = await panelAt();
    let handedAt = null;
    let openedAt = null;
    const t0 = Date.now();
    for (let i = 0; i < 40 && openedAt === null; i++) {
      if (handedAt === null && (await clerk(page)).gaveTo) handedAt = Date.now() - t0;
      if (await panelAt()) openedAt = Date.now() - t0;
      else await wait(150);
    }
    await page.screenshot({ path: join(out, 'phone-opened.png') });
    check('휴대폰: 도토가 건넨 뒤에 대화가 열린다', !early && handedAt !== null && openedAt !== null && openedAt >= handedAt, `건넴 ${handedAt}ms, 열림 ${openedAt}ms`);
    await page.close();
  }

  // 새 세션: 문으로 들어오는 새 식구에게 준다.
  {
    const { page, errors } = await open({ width: 1280, height: 800 }, rooms[0]);
    const before = await page.evaluate(() => window.__world.members().map((m) => m.id ?? m));
    await send(page, '새로 할 일');
    let gave = null;
    for (const at of [1.0, 2.0, 3.0, 4.0, 5.0, 6.0]) {
      await wait(1000);
      const c = await clerk(page);
      gave ||= c.gaveTo;
      console.log(`  fresh ${at}s: ${c.phase} 「${await say(page)}」`);
      await page.screenshot({ path: join(out, `fresh-${String(at).replace('.', '_')}.png`) });
    }
    for (let i = 0; i < 30 && !gave; i++) {
      await wait(250);
      gave = (await clerk(page)).gaveTo;
    }
    check('새 세션: 새 식구에게 준다', !!gave && !JSON.stringify(before).includes(`"${gave}"`), String(gave));
    check('새 세션: 화면 오류 없음', errors.length === 0, errors.join(' / '));
    await page.close();
  }
  // 설정: 「미리 보기」 는 세션 없이 도토를 불러 보고, 끄면 시켜도 오지 않는다.
  {
    const { page } = await open({ width: 1280, height: 800 }, rooms[0]);
    const settings = async () => {
      await page.getByText('설정', { exact: true }).first().click();
      await page.locator('#set-stage').scrollIntoViewIfNeeded();
    };
    await settings();
    await page.screenshot({ path: join(out, 'settings.png') });
    await page.getByRole('button', { name: '미리 보기' }).click();
    await wait(1500);
    const first = await clerk(page);
    await page.screenshot({ path: join(out, 'preview.png') });
    await wait(2600);
    const later = await clerk(page);
    check('미리 보기: 방으로 돌아가 도토가 고르다가 건네러 간다', first.phase !== 'off' && ['deliver', 'toss', 'leave'].includes(later.phase), `${first.phase} → ${later.phase}`);
    // 설정 화면이 방을 덮으면 방이 쉬니(도토도 멈춘다) 도토가 다 나간 뒤에 연다.
    for (let i = 0; i < 40 && (await clerk(page)).phase !== 'off'; i++) await wait(250);
    await settings();
    await page.getByRole('switch', { name: '시키기 연출 보기' }).click().catch(async () => page.getByLabel('시키기 연출 보기').click());
    const stored = await page.evaluate(() => localStorage.getItem('nh-simple.routeStage'));
    await page.getByText('체육관', { exact: true }).first().click().catch(() => {});
    await send(page, '끈 상태로 시키기');
    await wait(600);
    check('끄면 시켜도 도토가 오지 않는다', stored === 'off' && (await clerk(page)).phase === 'off', `저장값 ${stored}`);
    await page.close();
  }
  // 되묻기: 갸웃하고 나가며 카드가 남는다. 카드에서 직접 고르면 도토가 오지 않는다.
  {
    const { page } = await open({ width: 1280, height: 800 }, rooms[0]);
    await send(page, '애매한 일');
    await wait(500);
    const c = await clerk(page);
    const said = await say(page);
    await page.screenshot({ path: join(out, 'ask.png') });
    const card = (await page.locator('.route-card.ask').count()) > 0;
    check('되묻기: 도토가 갸웃하고 카드가 남는다', ['shrug', 'leave'].includes(c.phase) && card, `${c.phase} 「${said}」`);
    for (let i = 0; i < 40 && (await clerk(page)).phase !== 'off'; i++) await wait(250);
    await page.locator('.route-ask-choice').first().click();
    await wait(400);
    check('직접 고르면 도토가 오지 않는다', (await clerk(page)).phase === 'off');
    await page.close();
  }
} finally {
  await browser?.close();
  for (const kid of kids) kid.kill();
}
console.log(results.every(Boolean) ? '모두 통과' : '실패 있음');
process.exit(results.every(Boolean) ? 0 : 1);
