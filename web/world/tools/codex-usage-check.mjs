// node tools/codex-usage-check.mjs /tmp/codex-usage-shots
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2];
if (!out) throw Error('출력 폴더가 필요합니다');
mkdirSync(out, { recursive: true });
const freePort = () => new Promise(resolve => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    server.close(() => resolve(port));
  });
});
const mockPort = await freePort();
const webPort = await freePort();
const children = [
  spawn('node', ['mock/mock-daemon.mjs'], { cwd: root, env: { ...process.env, MOCK_PORT: String(mockPort) }, stdio: 'ignore' }),
  spawn('node', ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], { cwd: root, stdio: 'ignore' }),
];
let browser;
try {
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${webPort}`)).ok) break; } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  browser = await chromium.launch({ headless: true, channel: 'chrome' });
  for (const size of [{ width: 1400, height: 900 }, { width: 390, height: 844 }]) {
    const page = await browser.newPage({ viewport: size });
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    let client;
    const limits = { primary: { used_percent: 8, window_minutes: 300, resets_at: 1795779525 }, secondary: { used_percent: 2, window_minutes: 10080, resets_at: 1795872317 } };
    await page.routeWebSocket(new RegExp(`:${mockPort}`), ws => {
      client = ws;
      const server = ws.connectToServer();
      ws.onMessage(raw => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'get_usage') ws.send(JSON.stringify({ type: 'usage', days: [] }));
        else server.send(raw);
      });
      server.onMessage(raw => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'hello') {
          msg.codex_rate_limit = limits;
          msg.rate_limit = { status: 'allowed', five_hour: 0.3, seven_day: 0.4, resets_at: null };
        }
        ws.send(JSON.stringify(msg));
      });
    });
    await page.goto(`http://127.0.0.1:${webPort}/?avatar=ghost&ws=ws://127.0.0.1:${mockPort}/?scenario=idle`);
    const gpt = page.locator('button.usage').filter({ hasText: 'ChatGPT' });
    const claude = page.locator('button.usage').filter({ hasText: 'Claude' });
    await gpt.waitFor();
    assert.match(await gpt.innerText(), /5시간\s+8%/);
    assert.match(await gpt.innerText(), /7일\s+2%/);
    assert.match(await claude.innerText(), /30%/);
    client.send(JSON.stringify({ type: 'codex_rate_limit', info: { primary: { used_percent: 100, window_minutes: 15, resets_at: null }, secondary: null } }));
    await page.waitForFunction(() => [...document.querySelectorAll('button.usage')].some(el => el.textContent.includes('15분')));
    assert.match(await gpt.innerText(), /15분\s+100%/);
    assert.equal(await gpt.evaluate(el => el.classList.contains('blocked')), true);
    assert.doesNotMatch(await gpt.innerText(), /7일/);
    assert.match(await claude.innerText(), /30%/);
    await page.reload();
    await gpt.waitFor();
    assert.match(await gpt.innerText(), /5시간\s+8%/);
    for (const button of [gpt, claude]) {
      const box = await button.boundingBox();
      assert(box.x >= 0 && box.x + box.width <= size.width, '사용량 버튼이 화면 안에 있어야 함');
    }
    await page.screenshot({ path: join(out, `${size.width}-top.png`) });
    await gpt.click();
    await page.getByText('ChatGPT 구독 사용률', { exact: true }).waitFor();
    await page.locator('.sheet').evaluate(async el => { await Promise.all(el.getAnimations().map(a => a.finished)); });
    await page.screenshot({ path: join(out, `${size.width}-usage.png`) });
    assert.equal(errors.length, 0, errors.join('\n'));
    console.log(`PASS ${size.width}px: 제공업체 분리·실시간 갱신·집계 기간·빈 값·재접속·상세 화면`);
    await page.close();
  }
} finally {
  await browser?.close();
  for (const child of children) child.kill();
}
