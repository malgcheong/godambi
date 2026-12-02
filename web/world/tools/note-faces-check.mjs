// 노트 배치도의 세션 얼굴 사진 확인: 가짜 데몬과 개발 서버를 빈 포트로 띄워 노트를 열고 찍는다.
//   node tools/note-faces-check.mjs <출력 폴더>
// 유령·동물 두 모습으로 찍고, 세션 카드마다 얼굴 사진이 붙었는지 센다.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const out = process.argv[2];
if (!out) throw new Error('사용: node tools/note-faces-check.mjs <출력 폴더>');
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
  spawn('npx', ['vite', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], { cwd: root, stdio: 'ignore' }),
];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = false;
let browser;
try {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${webPort}/`)).ok) break;
    } catch {}
    await wait(250);
  }
  browser = await chromium.launch({ headless: true, channel: 'chrome' });
  for (const avatar of ['ghost', 'animal']) {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => m.text().startsWith('[portrait]') && console.log(m.text()));
    await page.goto(`http://127.0.0.1:${webPort}/?time=14&avatar=${avatar}&ws=ws://127.0.0.1:${mockPort}/?scenario=work`);
    await page.waitForFunction(() => window.__world && window.__world.members().length >= 4, null, { timeout: 20000 });
    await wait(4000);
    await page.screenshot({ path: join(out, `${avatar}-room.png`) });
    await page.getByRole('radio', { name: '노트' }).click();
    await wait(2500);
    const cards = await page.locator('.nm-sess').count();
    const faces = await page.locator('.nm-sess .nm-face img').count();
    const tabs = await page.locator('.sheet-head [role=radio]').allInnerTexts();
    console.log(`${avatar}: 세션 카드 ${cards}, 얼굴 ${faces}, 보기 단추 ${JSON.stringify(tabs)}${errors.length ? `, 오류 ${errors.join(' | ')}` : ''}`);
    if (cards === 0 || faces !== cards || errors.length) failed = true;
    await page.screenshot({ path: join(out, `${avatar}.png`) });
    await page.locator('.nm-col[data-h="세션"]').screenshot({ path: join(out, `${avatar}-sessions.png`) });
    const srcs = await page.locator('.nm-sess .nm-face img').evaluateAll((els) => els.map((e) => e.src));
    srcs.forEach((src, i) => writeFileSync(join(out, `${avatar}-face${i + 1}.png`), Buffer.from(src.split(',')[1], 'base64')));
    await page.close();
  }
} finally {
  await browser?.close();
  for (const kid of kids) kid.kill();
}
console.log(failed ? '실패' : '통과');
process.exit(failed ? 1 : 0);
