// 대화 사이 알림(오류·모델 변경·압축) 모양 확인.
//   node tools/notice-check.mjs <출력 폴더>
// 가짜 데몬이 실제와 같은 알림 글 7개를 넣는다(MOCK_NOTICES). 같은 오류 두 개가 하나로 합쳐지는지,
// 모델 변경에 도구 로고가 붙는지, 「자세히」 를 누르면 원문과 링크가 나오는지 밝은·어두운·휴대폰 폭으로 본다.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const out = process.argv[2];
if (!out) throw new Error('사용: node tools/notice-check.mjs <출력 폴더>');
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
  spawn('node', ['mock/mock-daemon.mjs'], { cwd: root, env: { ...process.env, MOCK_PORT: String(mockPort), MOCK_NOTICES: '1' }, stdio: 'ignore' }),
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
    { name: 'light', time: 14, size: { width: 1400, height: 900 } },
    { name: 'dark', time: 23, size: { width: 1400, height: 900 } },
    { name: 'phone', time: 14, size: { width: 390, height: 844 }, mobile: true },
  ];
  for (const c of cases) {
    const page = await (await browser.newContext({ viewport: c.size, isMobile: !!c.mobile, hasTouch: !!c.mobile })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${webPort}/?time=${c.time}&avatar=animal&ws=ws://127.0.0.1:${mockPort}/?scenario=idle`);
    await page.waitForFunction(() => window.__world && window.__world.members().length >= 4, null, { timeout: 20000 });
    await wait(4000);
    await page.locator('.dock .chip').first().click();
    await wait(2500);
    const notices = await page.locator('.notice').count();
    const limit = await page.locator('.notice', { hasText: '사용 한도에 걸렸어요' }).count();
    const logos = await page.locator('.notice .engine-logo img').evaluateAll((els) => els.filter((e) => e.naturalWidth > 0).length);
    await page.screenshot({ path: join(out, `${c.name}-closed.png`) });
    await page.locator('.notice.fold summary').first().click();
    await wait(400);
    const links = await page.locator('.notice.fold[open] .notice-link').count();
    await page.screenshot({ path: join(out, `${c.name}-open.png`) });
    // 넣은 7개 가운데 같은 한도 오류 둘이 하나로 합쳐져 6개, 한도 요약 1개, 로고는 엔진이 바뀐 것 2 + 같은 엔진 1.
    console.log(`${c.name}: 알림 ${notices}/6, 한도 요약 ${limit}/1, 로고 ${logos}/3, 펼친 링크 ${links}/2${errors.length ? `, 오류 ${errors.join(' | ')}` : ''}`);
    if (notices !== 6 || limit !== 1 || logos !== 3 || links !== 2 || errors.length) failed = true;
    await page.close();
  }
} finally {
  await browser?.close();
  for (const kid of kids) kid.kill();
}
console.log(failed ? '실패' : '통과');
process.exit(failed ? 1 : 0);
