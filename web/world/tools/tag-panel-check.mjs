// 이름표 고르기와 대화 판 끌어 닫기 확인(사용자 요청 11-26).
//   1. 방 캐릭터 머리 위 이름표를 눌러도 그 사람이 골라진다.
//   2. 대화 판 왼쪽 손잡이를 가장 좁은 폭보다 더 끌면 판이 밀려 나가고, 충분히 밀고 놓으면 닫힌다.
//      덜 밀고 놓으면 제자리로 돌아오고, 닫았다 다시 열면 끌기 전 폭으로 연다.
// 가짜 데몬과 개발 서버를 빈 포트로 띄우고 머리 없는 Edge 로 연다.
//   node tools/tag-panel-check.mjs <출력 폴더>
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const [out] = process.argv.slice(2);
if (!out) throw new Error('사용: node tools/tag-panel-check.mjs <출력 폴더>');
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
const GAP = 14;
const MIN = 360;

let browser;
try {
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${webPort}/`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  browser = await chromium.launch({ headless: true, channel: 'msedge' });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${webPort}/?${new URLSearchParams({ time: '14', ws: `ws://127.0.0.1:${mockPort}/?scenario=idle` })}`);
  await page.waitForFunction(() => window.__world && window.__world.members().length >= 4, null, { timeout: 20000 });
  // 들어오는 걸음이 끝나고 이름표가 자리 잡을 때까지.
  await page.waitForTimeout(4000);

  // ---------- 1. 이름표 누르기 ----------
  const tags = () =>
    page.$$eval('#overlay .actor', (els) =>
      els.map((el) => {
        const tag = el.querySelector('.tag');
        const r = tag.getBoundingClientRect();
        return { name: tag.firstElementChild.textContent, selected: el.classList.contains('selected'), x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width };
      }),
    );
  const chatName = () => page.$eval('.chat-name', (el) => el.textContent).catch(() => null);
  const all = (await tags()).filter((t) => t.w > 0 && t.x > 0 && t.x < 1440 - 600 && t.y > 60 && t.y < 860);
  check('방에 보이는 이름표', all.length >= 2, `${all.length}개`);
  let picks = 0;
  for (const target of all.filter((t) => !t.selected).slice(0, 3)) {
    // 그 사이 이름표가 움직였을 수 있으니 누르기 직전에 다시 잰다.
    const now = (await tags()).find((t) => t.name === target.name);
    await page.mouse.click(now.x, now.y);
    await page.waitForTimeout(400);
    const sel = (await tags()).find((t) => t.selected);
    const ok = sel?.name === target.name && (await chatName())?.includes(target.name);
    check(`「${target.name}」 이름표를 누르면 골라짐`, ok, `고른 사람=${sel?.name} 대화 판=${await chatName()}`);
    if (ok) picks++;
  }
  check('이름표 고르기 하나 이상 확인', picks >= 1);
  await page.screenshot({ path: join(out, '1-tag-picked.png') });

  // ---------- 2. 대화 판 끌어 닫기 ----------
  const panelBox = () => page.$eval('.panel', (el) => ({ w: el.getBoundingClientRect().width, t: el.style.transform, o: el.style.opacity, close: el.classList.contains('pull-close') })).catch(() => null);
  const handle = async () => {
    const r = await page.$eval('.panel-resize', (el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    });
    return r;
  };
  // 먼저 넓게 둔다(끌기 전 폭).
  let h = await handle();
  await page.mouse.move(h.x, h.y);
  await page.mouse.down();
  await page.mouse.move(1440 - GAP - 560, h.y, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(200);
  const wide = (await panelBox()).w;
  check('끌어서 폭 560 정도로', Math.abs(wide - 560) <= 4, `${wide}`);

  // 덜 밀고 놓기: 최소폭보다 60 더.
  h = await handle();
  await page.mouse.move(h.x, h.y);
  await page.mouse.down();
  await page.mouse.move(1440 - GAP - (MIN - 60), h.y, { steps: 10 });
  await page.waitForTimeout(100);
  let p = await panelBox();
  check('최소폭 넘어 끌면 판이 밀려 나감', p.t === 'translateX(60px)' && !p.close, JSON.stringify(p));
  await page.screenshot({ path: join(out, '2-pull-60.png') });
  await page.mouse.up();
  await page.waitForTimeout(200);
  p = await panelBox();
  check('덜 밀고 놓으면 판이 남고 제자리', p !== null && p.t === '' && p.o === '' && Math.abs(p.w - MIN) <= 4, JSON.stringify(p));

  // 다시 넓혀 두고(닫았다 열 때 이 폭으로 돌아와야 한다) 충분히 밀기: 최소폭보다 150 더.
  h = await handle();
  await page.mouse.move(h.x, h.y);
  await page.mouse.down();
  await page.mouse.move(1440 - GAP - 560, h.y, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(200);
  h = await handle();
  await page.mouse.move(h.x, h.y);
  await page.mouse.down();
  await page.mouse.move(1440 - GAP - (MIN - 150), h.y, { steps: 12 });
  await page.waitForTimeout(100);
  p = await panelBox();
  const hint = await page.$eval('.panel-resize', (el) => getComputedStyle(el, '::before').content).catch(() => '');
  check('충분히 밀면 「놓으면 닫혀요」', p.close && hint.includes('놓으면 닫혀요'), `${JSON.stringify(p)} ${hint}`);
  await page.screenshot({ path: join(out, '3-pull-150.png') });
  await page.mouse.up();
  await page.waitForTimeout(400);
  check('놓으면 판이 닫힘', (await page.locator('.panel').count()) === 0);
  await page.screenshot({ path: join(out, '4-closed.png') });

  // 다시 열면 끌기 전 폭(360 이 아니라).
  const again = (await tags()).find((t) => t.selected) ?? (await tags())[0];
  await page.mouse.click(again.x, again.y);
  await page.waitForTimeout(600);
  p = await panelBox();
  check('다시 열면 끌기 전 폭', p !== null && Math.abs(p.w - wide) <= 4, `${p?.w} (끌기 전 ${wide})`);
  const saved = await page.evaluate(() => localStorage.getItem('nh-simple.panelWidth'));
  check('닫힐 때 좁은 폭을 저장하지 않음', Math.abs(Number(saved) - wide) <= 4, `${saved}`);

  check('페이지 오류 없음', errors.length === 0, errors.join(' | '));
} finally {
  await browser?.close();
  for (const kid of kids) kid.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(failed ? `실패 ${failed} / ${results.length}` : `모두 통과 ${results.length}`);
process.exit(failed ? 1 : 0);
