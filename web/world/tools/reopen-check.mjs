// 대화 다시 열기 단추 확인: 노란 단추에 앞의 네 구성원이 어깨동무한 단체 사진이 붙는다(사용자 요청 11-26).
// 동물 모습과 유령 모습 둘 다 찍는다. 가짜 데몬과 개발 서버를 빈 포트로 띄우고 머리 없는 Edge 로 연다.
//   node tools/reopen-check.mjs <출력 폴더>
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const [out] = process.argv.slice(2);
if (!out) throw new Error('사용: node tools/reopen-check.mjs <출력 폴더>');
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

let browser;
try {
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${webPort}/`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  browser = await chromium.launch({ headless: true, channel: 'msedge' });
  for (const [avatar, time] of [['animal', '14'], ['ghost', '14'], ['animal', '22']]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${webPort}/?${new URLSearchParams({ time, avatar, ws: `ws://127.0.0.1:${mockPort}/?scenario=idle` })}`);
    await page.waitForFunction(() => window.__world && window.__world.members().length >= 4, null, { timeout: 20000 });
    await page.waitForTimeout(3000);
    await page.click('.chat-head button[aria-label="닫기"]');
    await page.locator('.reopen').waitFor();
    await page.waitForSelector('.reopen-photo', { timeout: 15000 }).catch(() => null);
    const info = await page.$eval('.reopen', (el) => ({
      bg: getComputedStyle(el).backgroundColor,
      photo: el.querySelector('img')?.getAttribute('src') ?? null,
      w: el.querySelector('img')?.naturalWidth ?? 0,
    }));
    check(`${avatar}/${time}: 단추가 노랑`, info.bg === 'rgb(255, 226, 122)' || info.bg === 'rgb(242, 201, 76)', info.bg);
    check(`${avatar}/${time}: 단체 사진이 붙음`, !!info.photo && info.w > 0, `${info.w}px`);
    if (info.photo) writeFileSync(join(out, `group-${avatar}-${time}.png`), Buffer.from(info.photo.split(',')[1], 'base64'));
    await page.screenshot({ path: join(out, `reopen-${avatar}-${time}.png`) });
    const box = await page.locator('.reopen').boundingBox();
    await page.screenshot({ path: join(out, `reopen-${avatar}-${time}-crop.png`), clip: { x: box.x - 20, y: Math.max(0, box.y - 20), width: box.width + 40, height: box.height + 40 } });
    await page.click('.reopen');
    check(`${avatar}/${time}: 누르면 대화 판이 열림`, (await page.locator('.panel').count()) === 1);
    check(`${avatar}/${time}: 페이지 오류 없음`, errors.length === 0, errors.join(' | '));
    await page.close();
  }
  // 리포트·노트를 보다가 누르면 보던 판은 그대로 있고 대화만 옆에 열린다(사용자 지적 11-26).
  for (const tab of ['리포트', '노트']) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`http://127.0.0.1:${webPort}/?${new URLSearchParams({ time: '14', ws: `ws://127.0.0.1:${mockPort}/?scenario=idle` })}`);
    await page.waitForFunction(() => window.__world && window.__world.members().length >= 4, null, { timeout: 20000 });
    await page.click('.chat-head button[aria-label="닫기"]');
    await page.locator('.top-row').getByText(tab, { exact: true }).click();
    await page.locator('.sheet').waitFor();
    await page.click('.reopen');
    await page.locator('.panel').waitFor();
    await page.waitForTimeout(600);
    const sheet = await page.locator('.sheet').boundingBox();
    const panel = await page.locator('.panel').boundingBox();
    check(`${tab}: 누른 뒤에도 판이 남음`, !!sheet);
    check(`${tab}: 판과 대화가 겹치지 않음`, !!sheet && !!panel && sheet.x + sheet.width <= panel.x, sheet && panel ? `판 오른쪽 ${Math.round(sheet.x + sheet.width)} · 대화 왼쪽 ${Math.round(panel.x)}` : '');
    await page.screenshot({ path: join(out, `reopen-keep-${tab}.png`) });
    await page.close();
  }
} finally {
  await browser?.close();
  for (const kid of kids) kid.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(failed ? `실패 ${failed} / ${results.length}` : `모두 통과 ${results.length}`);
process.exit(failed ? 1 : 0);
