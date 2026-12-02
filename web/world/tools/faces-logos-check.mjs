// 세션 얼굴·엔진 로고 확인: 세션 칩, 대화창 머리, 구성원 고치기의 AI 도구 고르기.
//   node tools/faces-logos-check.mjs <출력 폴더>
// 유령·동물 두 모습과 휴대폰 폭으로 열어, 칩·대화창에 얼굴 사진과 로고가 붙었는지 센다.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const out = process.argv[2];
if (!out) throw new Error('사용: node tools/faces-logos-check.mjs <출력 폴더>');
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
  const cases = [
    { name: 'ghost', avatar: 'ghost', size: { width: 1400, height: 900 } },
    { name: 'animal', avatar: 'animal', size: { width: 1400, height: 900 } },
    { name: 'phone', avatar: 'animal', size: { width: 390, height: 844 }, mobile: true },
  ];
  for (const c of cases) {
    const page = await (await browser.newContext({ viewport: c.size, isMobile: !!c.mobile, hasTouch: !!c.mobile })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${webPort}/?time=14&avatar=${c.avatar}&ws=ws://127.0.0.1:${mockPort}/?scenario=work`);
    await page.waitForFunction(() => window.__world && window.__world.members().length >= 4, null, { timeout: 20000 });
    await wait(5000);
    const chips = await page.locator('.dock .chip').count();
    const chipFaces = await page.locator('.dock .chip-face img').evaluateAll((els) => els.filter((e) => e.naturalWidth > 0).length);
    await page.screenshot({ path: join(out, `${c.name}-room.png`) });
    await page.locator('.dock .chip').first().click();
    await wait(2500);
    const tabFaces = await page.locator('.dock .chip-face img').count();
    const chatFace = await page.locator('.chat-face img').count();
    const chatLogo = await page.locator('.chat-engine img').evaluateAll((els) => els.filter((e) => e.naturalWidth > 0).length);
    await page.screenshot({ path: join(out, `${c.name}-chat.png`) });
    await page.locator('.chat-head').screenshot({ path: join(out, `${c.name}-chat-head.png`) });
    let pickLogos = -1;
    if (!c.mobile) {
      await page.getByRole('button', { name: '설정' }).first().click();
      await wait(1500);
      const trigger = page.getByRole('combobox', { name: 'AI 도구' });
      const triggerLogo = await page.locator('[role="dialog"] .engine-logo img').count();
      await page.screenshot({ path: join(out, `${c.name}-editor.png`) });
      await trigger.click();
      await wait(800);
      pickLogos = await page.locator('[role="listbox"] .engine-logo img').count();
      await page.screenshot({ path: join(out, `${c.name}-editor-open.png`) });
      console.log(`  고치기 창: 닫힌 칸 로고 ${triggerLogo}, 펼친 목록 로고 ${pickLogos}/2`);
    }
    console.log(`${c.name}: 칩 얼굴 ${chipFaces}/${chips}, 대화 연 뒤 칩 얼굴 ${tabFaces}, 대화창 얼굴 ${chatFace}/1, 대화창 로고 ${chatLogo}/1${errors.length ? `, 오류 ${errors.join(' | ')}` : ''}`);
    if (chips === 0 || chipFaces !== chips || chatFace !== 1 || chatLogo !== 1 || (pickLogos !== -1 && pickLogos < 2) || errors.length) failed = true;
    await page.close();
  }
} finally {
  await browser?.close();
  for (const kid of kids) kid.kill();
}
console.log(failed ? '실패' : '통과');
process.exit(failed ? 1 : 0);
