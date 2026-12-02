// 자리 비운 사이 알림 확인(사용자 요청 11-26): 자리에 있을 때 온 알림은 8초 뒤 사라지고,
// 자리를 비운 사이(한동안 손 안 댐) 온 알림은 그동안 남아 「자리 비운 사이 · 시각」 이 붙으며, 돌아온 때부터 15초 뒤 사라진다.
// 가짜 데몬과 개발 서버를 빈 포트로 띄우고 머리 없는 Edge 로 연다.
//   node tools/away-toast-check.mjs <출력 폴더>
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const [out] = process.argv.slice(2);
if (!out) throw new Error('사용: node tools/away-toast-check.mjs <출력 폴더>');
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
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${webPort}/`)).ok) break;
    } catch {}
    await wait(250);
  }
  browser = await chromium.launch({ headless: true, channel: 'msedge' });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${webPort}/?${new URLSearchParams({ time: '14', ws: `ws://127.0.0.1:${mockPort}/?scenario=idle` })}`);
  await page.waitForFunction(() => window.__world && window.__world.members().length >= 4 && window.__presence, null, { timeout: 20000 });
  await page.waitForTimeout(1500);
  // 가짜 데몬이 처음에 띄운 알림은 치운다.
  await page.evaluate(() => document.querySelectorAll('.toast-close').forEach((b) => b.click()));
  const toast = (title) => page.evaluate((title) => window.__ui.notify({ tone: 'ok', title, body: '#7 시험 알림', memberId: null, taskId: null }), title);
  const titles = () => page.$$eval('.toast-main b', (els) => els.map((e) => e.textContent));
  const tags = () => page.locator('.toast-when').count();

  // 1. 자리에 있을 때: 꼬리표 없이 뜨고 8초 뒤 사라진다.
  await page.mouse.move(700, 450);
  await toast('있을 때 온 알림');
  await page.waitForTimeout(300);
  check('자리에 있을 때 알림이 뜸', (await titles()).includes('있을 때 온 알림'));
  check('자리에 있을 때는 꼬리표 없음', (await tags()) === 0);
  await wait(9000);
  check('자리에 있을 때 알림은 8초 뒤 사라짐', !(await titles()).includes('있을 때 온 알림'), JSON.stringify(await titles()));

  // 2. 자리를 비움: 알림이 남고 꼬리표가 붙는다.
  await page.evaluate(() => window.__presence.idle());
  check('손을 오래 안 대면 자리 비움', (await page.evaluate(() => window.__presence.present())) === false);
  for (const t of ['비운 사이 1', '비운 사이 2', '비운 사이 3']) await toast(t);
  await page.waitForTimeout(300);
  check('비운 사이 알림 3개 뜸', (await titles()).length === 3, JSON.stringify(await titles()));
  check('비운 사이 알림에 꼬리표', (await tags()) === 3);
  const tagText = await page.locator('.toast-when').first().innerText();
  check('꼬리표에 시각', /^자리 비운 사이 · \d{2}:\d{2}$/.test(tagText), tagText);
  await page.screenshot({ path: join(out, '1-away.png') });
  await wait(10000);
  check('자리 비운 동안 10초가 지나도 남음', (await titles()).length === 3, JSON.stringify(await titles()));

  // 3. 돌아옴: 꼬리표는 남고, 돌아온 때부터 15초 뒤 사라진다.
  await page.mouse.move(720, 460);
  await page.waitForTimeout(300);
  check('마우스를 움직이면 돌아옴', (await page.evaluate(() => window.__presence.present())) === true);
  await wait(9000);
  check('돌아오고 9초 뒤에도 남음(8초보다 길게)', (await titles()).length === 3 && (await tags()) === 3, JSON.stringify(await titles()));
  await page.screenshot({ path: join(out, '2-back.png') });
  await wait(7000);
  check('돌아오고 16초 뒤 사라짐', (await titles()).length === 0, JSON.stringify(await titles()));

  // 4. 여섯 개까지 쌓인다.
  await page.evaluate(() => window.__presence.idle());
  for (let i = 1; i <= 7; i++) await toast(`쌓임 ${i}`);
  await page.waitForTimeout(300);
  const many = await titles();
  check('여섯 개까지 남고 가장 오래된 것부터 빠짐', many.length === 6 && many[0] === '쌓임 2', JSON.stringify(many));
  const bottom = await page.$eval('.toasts', (el) => el.getBoundingClientRect().bottom);
  check('여섯 개가 화면 안', bottom <= 900, `bottom ${Math.round(bottom)}`);
  await page.screenshot({ path: join(out, '3-six.png') });
  check('페이지 오류 없음', errors.length === 0, errors.join(' | '));
} finally {
  await browser?.close();
  for (const kid of kids) kid.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(failed ? `실패 ${failed} / ${results.length}` : `모두 통과 ${results.length}`);
process.exit(failed ? 1 : 0);
