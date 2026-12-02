// 휴대폰 폭에서 붙인 사진(폴라로이드)이 입력 칸 글을 가리지 않는지 본다.
// 대화 칸: 폴라로이드 아랫변이 입력 칸 윗변보다 위. 시키기 칸: 폴라로이드가 화면 안.
// 가짜 데몬과 개발 서버를 빈 포트로 띄우고 머리 없는 Chromium(휴대폰 390×844)으로 연다.
//   node tools/attach-phone-check.mjs <출력 폴더> <그림 파일(png)>
//   브라우저는 PW_CHANNEL(기본 msedge, Mac 은 chrome).
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const [out, imagePath] = process.argv.slice(2);
if (!out || !imagePath) throw new Error('사용: node tools/attach-phone-check.mjs <출력 폴더> <그림 파일>');
mkdirSync(out, { recursive: true });
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const png = readFileSync(imagePath);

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
  spawn('node', ['mock/mock-daemon.mjs'], { cwd: root, env: { ...process.env, MOCK_PORT: String(mockPort), MOCK_TURN: '2' }, stdio: 'ignore' }),
  spawn('node', ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], { cwd: root, stdio: 'ignore' }),
];

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? '통과' : '실패'}  ${name}${detail ? ` — ${detail}` : ''}`);
};
const url = `http://127.0.0.1:${webPort}/?${new URLSearchParams({ time: '14', ws: `ws://127.0.0.1:${mockPort}/?scenario=idle` })}`;

let browser;
try {
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${webPort}/`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  browser = await chromium.launch({ headless: true, channel: process.env.PW_CHANNEL ?? 'msedge' });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await context.route('**/inbox/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: png }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.__world && window.__world.members().length >= 4, null, { timeout: 20000 });
  await page.waitForTimeout(1500);
  check('휴대폰 모드', (await page.locator('.ui.phone').count()) === 1);

  const pasteImage = (selector, name) =>
    page.evaluate(
      async ([selector, name, b64]) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const data = new DataTransfer();
        data.items.add(new File([bytes], name, { type: 'image/png' }));
        document.querySelector(selector).dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      },
      [selector, name, png.toString('base64')],
    );
  const rect = (selector) => page.$eval(selector, (el) => el.getBoundingClientRect().toJSON());
  // 폴라로이드 묶음의 아랫변(기울기·그림자까지 실제 그려진 끝).
  const trayBottom = (scope) => page.$$eval(`${scope} .polaroid`, (els) => Math.max(...els.map((e) => e.getBoundingClientRect().bottom)));

  // ---------- 1. 시키기 칸 ----------
  const bar = '.route-bar .chip-editor';
  await page.tap(bar);
  await page.keyboard.type('이거 봐줘 ');
  await pasteImage(bar, 'r.png');
  await page.waitForFunction((s) => document.querySelectorAll(`${s} .tok`).length === 1, bar);
  await page.waitForTimeout(400);
  const barBox = await rect('.route-bar');
  const barTray = await rect('.route-bar .polaroids');
  check('시키기 칸: 폴라로이드가 칸 위에(글과 안 겹침)', (await trayBottom('.route-bar')) <= barBox.top + 2, `사진 아래 ${Math.round(await trayBottom('.route-bar'))} · 칸 위 ${Math.round(barBox.top)}`);
  check('시키기 칸: 폴라로이드가 화면 안', barTray.top >= 0 && barTray.right <= 390, `top ${Math.round(barTray.top)} right ${Math.round(barTray.right)}`);
  await page.screenshot({ path: join(out, '1-route.png') });

  // ---------- 2. 구성원 대화 칸 ----------
  await page.locator('.chip').first().tap();
  await page.locator('.composer .chip-editor').waitFor({ timeout: 10000 });
  await page.waitForTimeout(800);
  const box = '.composer .chip-editor';
  await page.tap(box);
  await page.keyboard.type('첫 줄 글이 사진에 가려지면 안 돼요 ');
  await pasteImage(box, 'a.png');
  await page.waitForFunction((s) => document.querySelectorAll(`${s} .tok`).length === 1, box);
  await page.keyboard.type(' 그리고 둘째 사진 ');
  await pasteImage(box, 'b.png');
  await page.waitForFunction((s) => document.querySelectorAll(`${s} .tok`).length === 2, box);
  await page.waitForTimeout(400);
  const editor = await rect(box);
  const bottom = await trayBottom('.composer');
  check('대화 칸: 폴라로이드가 입력 칸 위에(글과 안 겹침)', bottom <= editor.top + 2, `사진 아래 ${Math.round(bottom)} · 칸 위 ${Math.round(editor.top)}`);
  const tray = await rect('.composer .polaroids');
  check('대화 칸: 폴라로이드가 화면 폭 안', tray.left >= 0 && tray.right <= 390, `left ${Math.round(tray.left)} right ${Math.round(tray.right)}`);
  const composer = await rect('.composer');
  check('대화 칸: 폴라로이드가 입력 묶음 안(위 대화를 안 가림)', tray.top >= composer.top, `사진 위 ${Math.round(tray.top)} · 묶음 위 ${Math.round(composer.top)}`);
  await page.screenshot({ path: join(out, '2-chat.png') });

  // 다섯 장이면 쌓아서 「+N」, 그래도 화면 폭 안.
  for (const name of ['c.png', 'd.png', 'e.png']) await pasteImage(box, name);
  await page.waitForFunction((s) => document.querySelectorAll(`${s} .tok`).length === 5, box);
  await page.waitForTimeout(400);
  const tray5 = await rect('.composer .polaroids');
  const more = await page.locator('.composer .polaroid-more').innerText().catch(() => '');
  check('대화 칸: 다섯 장이면 쌓고 +N, 화면 폭 안', more.startsWith('+') && tray5.right <= 392, `${more} right ${Math.round(tray5.right)}`);
  check('대화 칸: 다섯 장이어도 글과 안 겹침', (await trayBottom('.composer')) <= (await rect(box)).top + 2);
  await page.screenshot({ path: join(out, '3-chat-five.png') });

  check('페이지 오류 없음', errors.length === 0, errors.join(' | '));
} finally {
  await browser?.close();
  for (const kid of kids) kid.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} 통과`);
process.exit(failed ? 1 : 0);
