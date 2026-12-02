// 처음 열 때 잡는 대화: 일하는 세션이 있으면 그 세션(맨 앞이 아니어도), 없으면 맨 앞 세션.
// 사용: node tools/first-chat-check.mjs <출력 폴더>
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const out = process.argv[2];
if (!out) throw new Error('사용: node tools/first-chat-check.mjs <출력 폴더>');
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
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? '통과' : '실패'}  ${name}${detail ? ` — ${detail}` : ''}`);
};
const browser = await chromium.launch({ channel: 'chrome' });
try {
  await new Promise((r) => setTimeout(r, 2500));
  for (const [scenario, want, why] of [
    ['later-busy', '형', '세 번째 세션만 일하면 그 대화'],
    ['work', '아빠', '맨 앞 세션이 일하면 맨 앞(첫 일하는 세션)'],
    ['idle', '아빠', '아무도 일하지 않으면 맨 앞'],
  ]) {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${webPort}/?${new URLSearchParams({ time: '14', ws: `ws://127.0.0.1:${mockPort}/?scenario=${scenario}` })}`);
    await page.waitForTimeout(3000);
    const head = (await page.locator('.chat-head').first().innerText().catch(() => '')).split('\n')[0];
    check(`${scenario}: ${why}`, head.includes(want), `대화창 머리 「${head}」`);
    check(`${scenario}: 페이지 오류 없음`, errors.length === 0, errors.join(' / '));
    await page.screenshot({ path: join(out, `${scenario}.png`) });
    await page.close();
  }
} finally {
  await browser.close();
  for (const k of kids) k.kill();
}
const failed = results.filter((r) => !r).length;
console.log(failed ? `실패 ${failed}개 / ${results.length}개` : `모두 통과 ${results.length}개`);
process.exit(failed ? 1 : 0);
