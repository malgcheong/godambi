// 세션 설정 창(M1: 세션 색 머리 + 캐릭터 미리보기 + 현재 값 타일) 모양 확인.
//   node tools/settings-check.mjs <출력 폴더>
// 가짜 데몬으로 첫 세션의 설정 창을 열고, 승인·색·말풍선을 바꿔 보며 밝은·어두운·휴대폰 폭으로 찍는다.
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
  spawn('node', ['mock/mock-daemon.mjs'], { cwd: root, env: { ...process.env, MOCK_PORT: String(mockPort), }, stdio: 'ignore' }),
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
    await wait(2000);
    await page.getByRole('button', { name: '설정' }).first().click();
    await wait(2500);
    const tiles = await page.locator('.st-dlg .st-tile').count();
    const face = await page.locator('.st-pet img').evaluateAll((els) => els.filter((e) => e.naturalWidth > 0).length);
    await page.screenshot({ path: join(out, `${c.name}-blue.png`) });
    // 승인 타일을 「묻지 않고 허용」 으로 바꾸면 주황 타일이 된다.
    // 타일을 누르면 고르는 판이 펼쳐진다. 모델 판과 폴더 판을 찍어 둔다.
    await page.locator('.st-tile', { hasText: '모델' }).click();
    await wait(300);
    const modelRows = await page.locator('.st-pick .st-pick-row').count();
    await page.screenshot({ path: join(out, `${c.name}-pick-model.png`) });
    // 작업 폴더: 맨 위(/)로 가서 Users → me → projects → godambi 로 눌러 들어가 「이 폴더로 정하기」.
    await page.locator('.st-tile', { hasText: '작업 폴더' }).click();
    await wait(400);
    await page.locator('.st-crumb button', { hasText: '/' }).first().click();
    for (const name of ['Users', 'me', 'projects']) {
      await page.locator('.st-dir', { hasText: name }).first().click();
      await wait(250);
    }
    const folderRows = await page.locator('.st-dir').count();
    await page.screenshot({ path: join(out, `${c.name}-pick-cwd.png`) });
    await page.locator('.st-dir', { hasText: 'godambi' }).click();
    await wait(250);
    await page.getByRole('button', { name: '이 폴더로 정하기' }).click();
    const folderSet = (await page.locator('.st-tile', { hasText: '작업 폴더' }).textContent()).includes('godambi');
    // 승인 판에서 「묻지 않고 허용」 을 고르면 판이 닫히고 주황 타일이 된다.
    await page.locator('.st-tile', { hasText: '승인' }).click();
    await wait(300);
    await page.screenshot({ path: join(out, `${c.name}-pick-approval.png`) });
    await page.locator('.st-pick-row', { hasText: '묻지 않고 허용' }).click();
    const risk = await page.locator('.st-tile.risk').count();
    const closed = (await page.locator('.st-pick').count()) === 0;
    // 밝은 색(노랑)을 고르면 머리 글씨가 먹색으로 바뀐다.
    await page.locator('.st-swatch[aria-label="#e9b44c"]').click();
    await wait(300);
    const light = await page.locator('.st-dlg.light').count();
    const ink = await page.locator('.st-name').evaluate((e) => getComputedStyle(e).color);
    await page.screenshot({ path: join(out, `${c.name}-yellow.png`) });
    await page.locator('.st-swatch[aria-label="#66b383"]').click();
    await page.locator('.ed-fold summary', { hasText: '말풍선' }).click();
    await page.locator('.ed-bubbles input').nth(1).fill('시안 그리는 중…');
    await wait(300);
    const bubble = await page.locator('.st-bubble').textContent().catch(() => null);
    await page.screenshot({ path: join(out, `${c.name}-green.png`) });
    await page.locator('.settings-body').evaluate((e) => { const s = e.closest('.astryx-layout-content') || e.parentElement; s.scrollTop = 99999; });
    await wait(300);
    await page.screenshot({ path: join(out, `${c.name}-bottom.png`) });
    const ok = modelRows >= 2 && folderRows === 4 && folderSet && closed && tiles === 4 && face === 1 && risk === 1 && light === 1 && ink === 'rgb(43, 37, 48)' && bubble === '시안 그리는 중…' && !errors.length;
    console.log(`${c.name}: 모델 줄 ${modelRows}, 폴더 줄 ${folderRows}/4, 폴더 정함 ${folderSet}, 고른 뒤 닫힘 ${closed}, 타일 ${tiles}/4, 얼굴 ${face}/1, 위험 타일 ${risk}/1, 밝은 색 ${light}/1 글씨 ${ink}, 말풍선 ${bubble}${errors.length ? `, 오류 ${errors.join(' | ')}` : ''}`);
    if (!ok) failed = true;
    await page.close();
  }
} finally {
  await browser?.close();
  for (const kid of kids) kid.kill();
}
console.log(failed ? '실패' : '통과');
process.exit(failed ? 1 : 0);
