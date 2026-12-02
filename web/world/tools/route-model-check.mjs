// 「시키기」 모델 고르기 확인: 가짜 데몬과 개발 서버를 빈 포트로 띄워, 모델을 고르고 시켜서 데몬으로 가는 말과 띠 글을 본다.
//   node tools/route-model-check.mjs <출력 폴더>
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const out = process.argv[2];
if (!out) throw new Error('사용: node tools/route-model-check.mjs <출력 폴더>');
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
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// 폰에서 대화 판을 닫는다(닫기·뒤로 단추).
const back = async (page) => {
  const btn = page.locator('.chat-back, .panel-close, [aria-label="닫기"], [aria-label="뒤로"]').first();
  await btn.click({ timeout: 3000 }).catch(() => page.keyboard.press('Escape'));
  await wait(400);
};
let browser;
try {
  await wait(2500);
  browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
  for (const [label, viewport] of [['desk', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]]) {
    const page = await (await browser.newContext({ viewport })).newPage();
    // 「시키기」 연출은 이 시험과 상관없어 끈다(장면이 칸을 덮는다).
    await page.addInitScript(() => localStorage.setItem('nh-simple.routeStage', 'off'));
    const sent = [];
    page.on('websocket', (ws) => ws.on('framesent', (f) => { try { const m = JSON.parse(f.payload); if (m.type === 'route') sent.push(m); } catch {} }));
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${webPort}/?time=14&ws=ws://127.0.0.1:${mockPort}/?scenario=cycle`);
    await page.waitForFunction(() => window.__world && window.__world.members().length >= 4, null, { timeout: 20000 });
    await wait(800);
    const pick = page.locator('.route-model select');
    check(`${label}: 시키기 옆에 모델 고르기가 「자동」 으로 있다`, (await pick.inputValue()) === '' && (await page.locator('.route-model-text').innerText()) === '자동');
    // 자동으로 시키면 model 을 보내지 않는다.
    await page.locator('.route-bar .chip-editor').fill('자동으로 시키기');
    await page.locator('.route-send').click();
    await wait(900);
    check(`${label}: 자동이면 model 없이 보낸다`, sent.length === 1 && !('model' in sent[0]), JSON.stringify(sent[0]));
    // 폰은 보내면 대화가 화면을 덮는다. 뒤로 가서 「시키기」 칸으로 돌아온다.
    if (label === 'phone') {
      await page.screenshot({ path: join(out, 'phone-after-send.png') });
      await back(page);
    }
    // 고르고 시킨다.
    await pick.selectOption('claude:opus');
    await wait(100);
    await page.screenshot({ path: join(out, `${label}-picked.png`) });
    check(`${label}: 고르면 이름이 보인다`, (await page.locator('.route-model-text').innerText()) === 'Opus');
    await page.locator('.route-bar .chip-editor').fill('펭귄 모델 골라서 시키기');
    await page.locator('.route-send').click();
    await wait(900);
    check(`${label}: 고른 모델을 붙여 보낸다`, sent[1]?.model?.engine === 'claude' && sent[1]?.model?.model === 'opus', JSON.stringify(sent[1]));
    const note = await page.locator('.route-note-line').first().innerText().catch(() => '(없음)');
    check(`${label}: 띠에 직접 고른 모델이 보인다`, note.includes('모델 직접 고름'), note.replace(/\n/g, ' '));
    await page.screenshot({ path: join(out, `${label}-routed.png`) });
    if (label === 'phone') await back(page);
    check(`${label}: 보낸 뒤 「자동」 으로 돌아간다`, (await pick.inputValue()) === '');
    // 되묻기 카드에서 고르면 처음 고른 모델이 그대로 간다.
    await pick.selectOption('claude:sonnet');
    await page.locator('.route-bar .chip-editor').fill('애매한 일');
    await page.locator('.route-send').click();
    await wait(900);
    await page.locator('.route-ask-choice').first().click();
    await wait(900);
    check(`${label}: 되묻기에서 골라도 모델이 따라간다`, sent[3]?.target && sent[3]?.model?.model === 'sonnet', JSON.stringify(sent[3]));
    check(`${label}: 화면 오류 없음`, errors.length === 0, errors.join(' / '));
    await page.close();
  }
} finally {
  await browser?.close();
  for (const kid of kids) kid.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(failed ? `${failed}개 실패` : `모두 통과(${results.length}개)`);
process.exit(failed ? 1 : 0);
