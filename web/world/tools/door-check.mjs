// 캐릭터를 출입문에 가져다 놓으면 지울까 묻고, 「삭제」 면 문 밖으로 나가 없어지고, 「취소」 면 제자리로 돌아가는지 본다.
// 가짜 데몬과 개발 서버를 빈 포트로 띄우고, 머리 없는 Chromium 으로 방을 연다.
//   node tools/door-check.mjs <출력 폴더>
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const out = process.argv[2];
if (!out) throw new Error('사용: node tools/door-check.mjs <출력 폴더>');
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
const ENTRY = { office: [1.45, -3.25], gym: [5.2, -3.9] };
const url = (layout) => {
  const q = new URLSearchParams({ time: '14', ws: `ws://127.0.0.1:${mockPort}/?scenario=idle` });
  q.set('layout', layout);
  return `http://127.0.0.1:${webPort}/?${q}`;
};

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
  const at = (x, z, y) => page.evaluate(([x, z, y]) => window.__world.screenOf(x, z, y), [x, z, y]);
  const open = async (layout) => {
    await page.goto(url(layout));
    await page.waitForFunction(() => window.__world && window.__world.members().length >= 2, null, { timeout: 20000 });
    const fold = page.locator('.chat-head').getByRole('button', { name: '닫기', exact: true });
    if (await fold.count()) await fold.click();
    await page.waitForTimeout(9000);
  };
  // `who` 를 집어 출입문 위로 가져가 잠깐 들고 있는다(놓지는 않는다). 그때 이름표 글을 돌려준다.
  const holdAtDoor = async (layout, who, name) => {
    const [ex, ez] = ENTRY[layout];
    const grab = await at(who.x, who.z, 0.5);
    const from15 = await at(who.x, who.z, 1.5);
    const door15 = await at(ex, ez, 1.5);
    const to = { x: grab.x + (door15.x - from15.x), y: grab.y + (door15.y - from15.y) };
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x + 5, grab.y - 5);
    await page.mouse.move(grab.x + 12, grab.y - 12, { steps: 3 });
    await page.mouse.move(to.x, to.y, { steps: 16 });
    // 끈 만큼만 옮기면 문 바로 옆에서 멈춰 문 위로 치지 않을 때가 있다. 커서를 문 위(화면 자리)까지 가져간다.
    await page.mouse.move(door15.x, door15.y, { steps: 8 });
    await page.waitForTimeout(900);
    const tag = await page.evaluate(() => {
      const el = document.querySelector('.carry-tag');
      return { text: el?.textContent ?? '', door: el?.classList.contains('on-door') ?? false };
    });
    if (name) await page.screenshot({ path: join(out, `${name}.png`) });
    return tag;
  };
  const dialog = () => page.getByRole('alertdialog');

  // ---------- 사무실: 문에 놓고 취소 → 제자리, 다시 놓고 삭제 → 문 밖으로 나가 없어짐 ----------
  await open('office');
  const list = await members();
  const who = list[1];
  let tag = await holdAtDoor('office', who, 'office-hold');
  check('문에 가져다 대면 이름표가 「문 밖으로 내보내기」', tag.door && tag.text.includes('문 밖으로'), tag.text);
  await page.mouse.up();
  await page.waitForTimeout(600);
  const title = (await dialog().count()) ? await dialog().getByRole('heading').first().textContent() : '';
  check('놓으면 지울까 묻는 창', (title ?? '').includes(who.name) && (title ?? '').includes('지울까요'), title ?? '(창 없음)');
  await page.screenshot({ path: join(out, 'office-ask.png') });
  await dialog().getByRole('button', { name: '취소' }).click();
  await page.waitForTimeout(3000);
  const back = (await members()).find((m) => m.id === who.id);
  check('취소하면 남아 있고 제자리로 돌아감', back && Math.hypot(back.x - who.x, back.z - who.z) < 0.1, back ? `(${back.x.toFixed(2)}, ${back.z.toFixed(2)})` : '없어짐');

  await holdAtDoor('office', back, null);
  await page.mouse.up();
  await page.waitForTimeout(600);
  await dialog().getByRole('button', { name: '삭제' }).click();
  // 문으로 나가는 모습을 몇 장 찍는다(출입문 둘레만).
  const door = await at(...ENTRY.office, 1.0);
  const clip = { x: Math.max(0, door.x - 160), y: Math.max(0, door.y - 170), width: 320, height: 300 };
  for (const ms of [150, 300, 300, 300, 300]) {
    await page.waitForTimeout(ms);
    await page.screenshot({ path: join(out, `office-exit-${Date.now() % 100000}.png`), clip });
  }
  await page.waitForTimeout(1500);
  const after = await members();
  check('삭제하면 목록과 방에서 빠짐', after.length === list.length - 1 && !after.some((m) => m.id === who.id), `${list.length} → ${after.length}`);
  check('창이 닫힘', (await dialog().count()) === 0);
  await page.screenshot({ path: join(out, 'office-after.png') });

  // ---------- 헬스장: 하나만 남을 때까지 지우고, 마지막 하나는 문에 대도 지우지 않는다 ----------
  await open('gym');
  for (let left = (await members()).length; left > 1; left--) {
    const one = (await members())[0];
    await holdAtDoor('gym', one, left === 3 ? "gym-hold" : null);
    await page.mouse.up();
    await page.waitForTimeout(600);
    await dialog().getByRole('button', { name: '삭제' }).click();
    await page.waitForTimeout(3000);
  }
  const lastList = await members();
  check('헬스장: 하나만 남음', lastList.length === 1, String(lastList.length));
  const last = lastList[0];
  tag = await holdAtDoor('gym', last, 'gym-last');
  check('마지막 하나는 「내보낼 수 없어요」', !tag.door && tag.text.includes('마지막'), tag.text);
  await page.mouse.up();
  await page.waitForTimeout(800);
  check('마지막 하나는 묻는 창이 안 뜸', (await dialog().count()) === 0);
  check('마지막 하나는 남아 있음', (await members()).length === 1);
  check('페이지 오류 없음', errors.length === 0, errors.join(' | '));
} finally {
  await browser?.close();
  for (const kid of kids) kid.kill();
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} 통과`);
process.exit(passed === results.length ? 0 : 1);
