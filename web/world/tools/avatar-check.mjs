// 캐릭터(유령·동물) 고르기 점검: 설정의 캐릭터 구역·저장 요청·새로 읽은 뒤 모습. 사용: node tools/avatar-check.mjs "$PWD" <출력 폴더>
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
  spawn('npx', ['vite', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], { cwd: root, stdio: 'ignore' }),
];
let pass = 0, fail = 0;
const check = (name, ok, note = '') => { console.log(`${ok ? '통과' : '실패'}  ${name}${note ? ' — ' + note : ''}`); ok ? pass++ : fail++; };
let browser;
try {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`http://127.0.0.1:${webPort}/`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 250)); }
  browser = await chromium.launch({ headless: true });
  for (const [label, viewport, layout] of [['넓은 화면·수영장', { width: 1400, height: 900 }, 'pool'], ['휴대폰·클라이밍', { width: 390, height: 844 }, 'climb']]) {
    const ctx = await browser.newContext({ viewport });
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
    // 저장된 배치: 처음에는 가구 하나짜리 사무실 배치(가구가 보존되는지 본다).
    let roomJson = { version: 1, base: 'office', furniture: [{ id: 'keep-me', kind: 'plant', at: [1, 1] }], style: { floor: 0x112233 }, avatar: 'ghost' };
    await page.route('**/room.json', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(roomJson) }));
    const sent = [];
    page.on('websocket', (ws) => ws.on('framesent', (f) => { try { const m = JSON.parse(f.payload); if (m.type === 'save_room' || m.type === 'save_member') sent.push(m); } catch {} }));
    await page.addInitScript((layout) => localStorage.setItem('nh.room', layout), layout);
    const url = `http://127.0.0.1:${webPort}/?time=14&ws=${encodeURIComponent(`ws://127.0.0.1:${mockPort}/?scenario=work`)}`;
    await page.goto(url);
    await page.waitForFunction(() => window.__world && window.__world.members().length >= 4, null, { timeout: 30000 });
    await page.waitForTimeout(2500);
    check(`${label}: 위쪽 줄에 캐릭터 단추가 없음`, (await page.locator('button.avatar-open').count()) === 0);
    await page.screenshot({ path: join(out, `${layout}-1-방.png`) });
    const openSettings = async () => { await page.locator('.views').getByText('설정', { exact: true }).click(); await page.waitForTimeout(600); };
    await openSettings();
    await page.locator('.set-nav').getByText('캐릭터', { exact: true }).click();
    await page.waitForTimeout(800);
    check(`${label}: 설정에 캐릭터 구역이 보임`, await page.locator('.avatar-card').isVisible());
    await page.screenshot({ path: join(out, `${layout}-2-설정.png`) });
    check(`${label}: 동물 종류 고르기가 구성원 수만큼`, (await page.locator('.decor-species-row').count()) === 4);
    await page.locator('.avatar-card').getByText('동물', { exact: true }).first().click();
    await page.waitForTimeout(1200);
    const save = sent.find((m) => m.type === 'save_room');
    const body = save ? JSON.parse(save.layout) : null;
    check(`${label}: 동물을 고르면 저장 요청이 감`, body?.avatar === 'animal');
    check(`${label}: 저장된 가구와 색을 그대로 둠`, body?.furniture?.length === 1 && body.furniture[0].id === 'keep-me' && body.style?.floor === 0x112233, JSON.stringify(body?.furniture?.map((f) => f.id)));
    // 동물 종류 고르기는 바로 저장.
    await page.locator('.decor-species-row select').first().selectOption('penguin').catch(() => {});
    await page.waitForTimeout(500);
    check(`${label}: 동물 종류를 고르면 구성원 저장이 감`, sent.some((m) => m.type === 'save_member' && m.member?.look?.species === 'penguin'));
    // 데몬이 room_saved 를 보낸 것처럼 저장본으로 새로 읽는다.
    if (body) roomJson = body;
    await page.reload();
    await page.waitForFunction(() => window.__world && window.__world.members().length >= 4, null, { timeout: 30000 });
    await page.waitForTimeout(5000);
    await openSettings();
    const drawn = await page.locator('.decor-species-row option[value=""]').first().textContent();
    check(`${label}: 새로 읽은 뒤 동물로 그림`, /\(/.test(drawn ?? ''), drawn ?? '');
    await page.screenshot({ path: join(out, `${layout}-3-동물.png`) });
    check(`${label}: 페이지 오류 없음`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
} finally { await browser?.close(); for (const kid of kids) kid.kill(); }
console.log(fail === 0 ? `모두 통과 (${pass})` : `실패 ${fail} / ${pass + fail}`);
