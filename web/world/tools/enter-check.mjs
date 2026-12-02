// 입력 칸 Enter 점검: 컴퓨터는 Enter 로 보내고, 손가락 기기(휴대폰)는 Enter 가 줄바꿈이다. 사용: node tools/enter-check.mjs "$PWD" <출력 폴더>
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const [root, out] = process.argv.slice(2);
const require = createRequire(join(root, 'package.json'));
const { chromium } = require('playwright-core');
mkdirSync(out, { recursive: true });
const freePort = () => new Promise((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });
const mockPort = await freePort(); const webPort = await freePort();
const kids = [
  spawn('node', ['mock/mock-daemon.mjs'], { cwd: root, env: { ...process.env, MOCK_PORT: String(mockPort) }, stdio: 'ignore' }),
  spawn('node', ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], { cwd: root, stdio: 'ignore' }),
];
let pass = 0, fail = 0;
const check = (name, ok, note = '') => { console.log(`${ok ? '통과' : '실패'}  ${name}${note ? ' — ' + note : ''}`); ok ? pass++ : fail++; };
let browser;
try {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`http://127.0.0.1:${webPort}/`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 250)); }
  browser = await chromium.launch({ headless: true, channel: process.env.PW_CHANNEL || undefined });
  const cases = [
    ['컴퓨터', { viewport: { width: 1400, height: 900 } }, false],
    ['휴대폰', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, true],
  ];
  for (const [label, options, touch] of cases) {
    const page = await (await browser.newContext(options)).newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
    const sent = [];
    page.on('websocket', (ws) => ws.on('framesent', (f) => { try { const m = JSON.parse(f.payload); if (/send_message|route/.test(m.type)) sent.push(m); } catch {} }));
    await page.goto(`http://127.0.0.1:${webPort}/?time=14&ws=${encodeURIComponent(`ws://127.0.0.1:${mockPort}/?scenario=work`)}`);
    await page.waitForFunction(() => window.__world && window.__world.members().length >= 2, null, { timeout: 30000 });
    await page.waitForTimeout(2500);
    check(`${label}: 손가락 기기 판별`, (await page.evaluate(() => matchMedia('(pointer: coarse)').matches)) === touch);
    for (const [where, selector] of [['공용 입력 줄', '.route-bar .chip-editor'], ['구성원 대화 칸', '.composer .chip-editor']]) {
      let area = page.locator(selector).first();
      if (!(await area.isVisible().catch(() => false)) && where === '구성원 대화 칸') {
        // 좁은 화면에서는 대화가 접혀 있다. 이름표를 눌러 연다.
        await page.locator('.actor .tag').first().click({ force: true }).catch(() => {});
        await page.waitForTimeout(800);
        area = page.locator(selector).first();
      }
      if (!(await area.isVisible().catch(() => false))) { check(`${label}·${where}: 입력 칸이 보임`, false); continue; }
      const before = sent.length;
      await area.click();
      await area.pressSequentially('첫줄');
      await area.press('Enter');
      await page.waitForTimeout(400);
      // 새 입력 칸은 글 끝 줄바꿈을 보이려고 <br> 을 하나 더 둔다. 칸이 세션에 보내는 글로 읽는다.
      const valueOf = async () => (await area.innerText()).replace(/\n\n$/, '\n');
      const afterEnter = await valueOf();
      const sentByEnter = sent.length > before;
      if (touch) {
        check(`${label}·${where}: Enter 는 보내지 않음`, !sentByEnter);
        check(`${label}·${where}: Enter 가 줄을 바꿈`, afterEnter === '첫줄\n', JSON.stringify(afterEnter));
        await area.pressSequentially('둘째줄');
        // 보내고 나면 휴대폰은 대화 판이 열리며 「시키기」 칸이 내려가므로 도움말은 먼저 본다.
        const hint = (await area.getAttribute('title')) ?? '';
        await page.screenshot({ path: join(out, `${label}-${where.replace(/ /g, '-')}.png`) });
        const button = page.locator(where === '공용 입력 줄' ? '.route-bar .route-send' : '.composer .send-pill').first();
        await button.click();
        await page.waitForTimeout(400);
        const last = sent[sent.length - 1];
        check(`${label}·${where}: 보내기 단추로 두 줄이 감`, sent.length > before && JSON.stringify(last).includes('첫줄\\n둘째줄'), JSON.stringify(last)?.slice(0, 120));
        check(`${label}·${where}: 도움말이 줄바꿈으로 안내`, /줄바꿈/.test(hint));
      } else {
        check(`${label}·${where}: Enter 로 보냄`, sentByEnter && afterEnter === '', JSON.stringify(afterEnter));
        await area.pressSequentially('가');
        await area.press('Shift+Enter');
        await page.waitForTimeout(200);
        check(`${label}·${where}: Shift+Enter 는 줄바꿈`, (await valueOf()) === '가\n', JSON.stringify(await area.innerText()));
        await area.fill('');
      }
      await page.waitForTimeout(600);
    }
    check(`${label}: 화면 오류 없음`, errors.length === 0, errors.join(' | ').slice(0, 200));
    await page.context().close();
  }
} finally {
  await browser?.close();
  for (const kid of kids) kid.kill();
}
console.log(`\n통과 ${pass}, 실패 ${fail}`);
process.exit(fail ? 1 : 0);
