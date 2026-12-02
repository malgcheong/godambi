// 설정 화면 그림 확인: AI 연결 카드 로고와 캐릭터 고르기 그림.
//   node tools/settings-images-check.mjs <출력 폴더>
// 유령·동물 두 모습으로 설정을 열어, 로고가 읽혔는지와 고르기 그림이 붙었는지 센다.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const out = process.argv[2];
if (!out) throw new Error('사용: node tools/settings-images-check.mjs <출력 폴더>');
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
    await page.goto(`http://127.0.0.1:${webPort}/?time=14&avatar=${avatar}&ws=ws://127.0.0.1:${mockPort}/?scenario=work`);
    await page.waitForFunction(() => window.__world && window.__world.members().length >= 4, null, { timeout: 20000 });
    await wait(4000);
    await page.getByRole('radio', { name: '설정' }).click();
    await wait(4000);
    const logos = await page.locator('.engine-logo img').evaluateAll((els) => els.map((e) => e.naturalWidth > 0));
    const kinds = await page.locator('.pick-kind img').count();
    const chips = await page.locator('.pick-chip').count();
    const chipPics = await page.locator('.pick-chip img').count();
    console.log(`${avatar}: 로고 ${logos.filter(Boolean).length}/${logos.length}, 모습 그림 ${kinds}/2, 동물 칸 그림 ${chipPics}/${chips}(자동 칸 포함)${errors.length ? `, 오류 ${errors.join(' | ')}` : ''}`);
    if (logos.length === 0 || !logos.every(Boolean) || kinds !== 2 || chipPics === 0 || errors.length) failed = true;
    await page.screenshot({ path: join(out, `${avatar}.png`) });
    const card = page.locator('.avatar-card');
    if (await card.count()) {
      await card.scrollIntoViewIfNeeded();
      await card.screenshot({ path: join(out, `${avatar}-character.png`) });
    }
    const engines = page.locator('.engine-card').first();
    await engines.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(out, `${avatar}-top.png`) });
    await page.close();
  }
} finally {
  await browser?.close();
  for (const kid of kids) kid.kill();
}
console.log(failed ? '실패' : '통과');
process.exit(failed ? 1 : 0);
