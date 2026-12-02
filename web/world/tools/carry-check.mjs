// 캐릭터 들어 옮기기·합치기 움직임 확인: 빈 데이터 폴더로 데몬을 띄우고, 세션 셋을 만든 뒤
// 방에서 캐릭터를 집어 옮기고 놓고 합치면서 장면을 연달아 찍는다. 찍은 것은 한 장(contact.png)으로도 모은다.
//   node tools/carry-check.mjs <godambi-daemon 실행 파일> <출력 폴더>
// claude 는 띄우지 않는다. 먼저 `npm run build` 를 해 둬야 한다.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const [daemonBin, out] = process.argv.slice(2);
if (!daemonBin || !out) throw new Error('사용: node tools/carry-check.mjs <godambi-daemon> <출력 폴더>');
mkdirSync(out, { recursive: true });
const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');

const port = await new Promise((done) => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => done(port));
  });
});
const data = mkdtempSync(join(tmpdir(), 'nh-carry-check-'));
mkdirSync(join(data, 'workspace'));
const daemon = spawn(daemonBin, ['--data-dir', data, '--port', String(port), '--web-dir', dist], { stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
daemon.stdout.on('data', (b) => (log += b));
daemon.stderr.on('data', (b) => (log += b));

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? '통과' : '실패'}  ${name}${detail ? ` — ${detail}` : ''}`);
};

async function client() {
  for (let i = 0; i < 100; i++) {
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}`);
      await new Promise((ok, bad) => ((ws.onopen = ok), (ws.onerror = bad)));
      const inbox = [];
      ws.onmessage = (e) => inbox.push(JSON.parse(e.data));
      return {
        send: (msg) => ws.send(JSON.stringify(msg)),
        async wait(pred, ms = 5000) {
          const end = Date.now() + ms;
          while (Date.now() < end) {
            const at = inbox.findIndex(pred);
            if (at >= 0) return inbox.splice(0, at + 1).pop();
            await new Promise((r) => setTimeout(r, 50));
          }
          throw new Error('답이 오지 않았어요');
        },
        close: () => ws.close(),
      };
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error(`데몬에 붙지 못했어요\n${log}`);
}

const color = (c) => ({ skin: c, hair: c, hair_style: 'short', top: c, bottom: c, shoes: c, long_sleeves: false, glasses: false, height: 1 });
const member = (id, name, role, c) => ({
  id, name, role, cwd: join(data, 'workspace'), model: null, approval: 'ask', look: color(c), bubbles: {}, persona: null,
});

const frames = [];
// 움직임을 느리게(?slow=) 틀어 한 장씩 찍는다. 기다리는 시간도 그만큼 늘린다.
const SLOW = Number(process.env.SLOW) || 3;
const wait = (page, ms) => page.waitForTimeout(ms * SLOW);
let browser;
try {
  const ws = await client();
  ws.wait((m) => m.type === 'hello');
  for (const [id, name, role, c] of [
    ['s1', '세션A', '화면 고치기', '#5b86c9'],
    ['s2', '세션B', '데이터 정리', '#e57a68'],
    ['s3', '세션C', '화면 손보기', '#4fa371'],
  ]) {
    ws.send({ type: 'save_member', member: member(id, name, role, c) });
    await ws.wait((m) => m.type === 'hello' && m.members.some((x) => x.id === id));
  }

  browser = await chromium.launch({ headless: true });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 })).newPage();
  globalThis.__page = page;
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.text().startsWith('[carry]')) console.log('   ', m.text()); });
  await page.goto(`http://127.0.0.1:${port}/?time=14&slow=${SLOW}`);
  await page.waitForSelector('.chip:not(.add)');
  await page.waitForTimeout(2500);
  const fold = page.locator('.chat-head').getByRole('button', { name: '닫기', exact: true });
  if (await fold.count()) await fold.click();
  await page.waitForTimeout(600);

  // 소파와 빈 바닥이 다 들어오는 자리만 잘라 찍는다.
  const clip = { x: 300, y: 300, width: 760, height: 380 };
  const shot = async (name, label) => {
    const path = join(out, `${String(frames.length).padStart(2, '0')}-${name}.png`);
    await page.screenshot({ path, clip });
    frames.push({ path, label });
  };
  const body = async (name) => {
    const box = await page.locator('#overlay .actor .tag', { hasText: new RegExp(`^${name}$`) }).boundingBox();
    if (!box) throw new Error(`「${name}」 이름표가 없어요`);
    const x = box.x + box.width / 2;
    for (let dy = 10; dy <= 120; dy += 6) {
      await page.mouse.move(x, box.y + box.height + dy);
      await page.waitForTimeout(30);
      if (await page.locator('#stage.hover').count()) return { x, y: box.y + box.height + dy };
    }
    throw new Error(`「${name}」 몸을 찾지 못했어요`);
  };
  // 이름표의 화면 자리(캐릭터가 들렸는지 보려고).
  const tagY = async (name) => (await page.locator('#overlay .actor .tag', { hasText: new RegExp(`^${name}$`) }).boundingBox())?.y ?? NaN;

  const b = await body('세션B');
  const a = await body('세션A');
  await page.mouse.move(10, 10);
  await wait(page, 400);
  await shot('start', '처음');
  let restY = await tagY('세션B');

  // 1. 집어 들고 빈 곳으로 휘두르기 → 놓기(그 아래에 떨어져 내려앉고 거기 머문다).
  await page.mouse.move(b.x, b.y);
  await page.mouse.down();
  await page.mouse.move(b.x + 4, b.y - 4);
  await page.mouse.move(b.x + 10, b.y - 12, { steps: 3 });
  await wait(page, 120);
  await shot('grab', '집는 순간(깜짝 놀라 늘어남)');
  await wait(page, 350);
  const liftedY = await tagY('세션B');
  check('집으면 캐릭터가 들려 올라감', liftedY < restY - 15, `이름표 ${restY.toFixed(0)} → ${liftedY.toFixed(0)}px`);
  await shot('lifted', '들려서 대롱대롱');
  const empty = { x: 360, y: 520 };
  await page.mouse.move(empty.x, empty.y, { steps: 6 });
  await shot('swing', '빨리 옮기면 반대쪽으로 처짐');
  await wait(page, 160);
  await shot('swing-back', '흔들리며 돌아옴');
  await wait(page, 500);
  const carriedTag = await page.locator('#overlay .actor .tag', { hasText: /^세션B$/ }).boundingBox();
  check('들린 캐릭터가 손을 따라옴', carriedTag && Math.hypot(carriedTag.x + carriedTag.width / 2 - empty.x, carriedTag.y - empty.y) < 140, carriedTag ? `이름표 ${carriedTag.x.toFixed(0)},${carriedTag.y.toFixed(0)} / 손 ${empty.x},${empty.y}` : '');
  await shot('hang', '빈 곳 위에 매달려 버둥거림');
  await page.mouse.up();
  await wait(page, 160);
  await shot('drop', '놓으면 그 아래로 떨어짐');
  await wait(page, 260);
  await shot('land', '내려앉으며 출렁');
  await wait(page, 900);
  const landed = await page.locator('#overlay .actor .tag', { hasText: /^세션B$/ }).boundingBox();
  const landX = landed ? landed.x + landed.width / 2 : NaN;
  check('놓으면 그 자리에 내려앉음(제자리로 돌아가지 않음)', landed && Math.abs(landX - empty.x) < 80 && landed.y > carriedTag.y + 15, landed ? `이름표 ${landX.toFixed(0)},${landed.y.toFixed(0)} / 놓은 곳 ${empty.x}` : '');
  check('빈 곳에 놓으면 카드가 뜨지 않음', (await page.getByRole('dialog').count()) === 0);
  // 이제부터는 내려놓은 자리가 세션B 의 자리다.
  await page.mouse.move(10, 10);
  await wait(page, 300);
  Object.assign(b, await body('세션B'));
  await page.mouse.move(10, 10);
  await wait(page, 300);
  restY = await tagY('세션B');

  // 2. 세션A 위로 가져가기 → 아래를 내려다보고, 세션A 는 올려다보며 팔을 듦 → 놓으면 카드가 뜨는 동안 그 위에 떠 있음.
  await page.mouse.move(b.x, b.y);
  await page.mouse.down();
  await page.mouse.move(b.x + 10, b.y - 10, { steps: 3 });
  await page.mouse.move(a.x, a.y, { steps: 10 });
  await wait(page, 700);
  await shot('over', '받을 세션 위: 내려다봄 / 받을 세션은 올려다보며 팔 듦');
  const tag = await page.locator('.carry-tag').innerText();
  check('세션A 위에서는 이름표가 받을 세션을 알려 줌', tag === '「세션B」 → 「세션A」 로 합치기', tag);
  await page.mouse.up();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('「세션B」 를 「세션A」 로 합칠까요?').waitFor();
  await wait(page, 700);
  await shot('parked', '확인 카드가 떠 있는 동안 위에 떠서 기다림');
  const parkedY = await tagY('세션B');
  check('카드가 떠 있는 동안 받을 세션 위에 떠 있음', parkedY < restY - 25, `${restY.toFixed(0)} → ${parkedY.toFixed(0)}px`);

  // 3. 취소 → 내려놓았던 자리로.
  await dialog.getByRole('button', { name: '취소' }).click();
  await wait(page, 250);
  await shot('cancel', '취소하면 제자리로 돌아감');
  await wait(page, 1100);
  const cancelY = await tagY('세션B');
  check('취소하면 있던 자리로 돌아옴', Math.abs(cancelY - restY) < 12, `${restY.toFixed(0)} → ${cancelY.toFixed(0)}px`);

  // 4. 다시 올려놓고 합치기 → 빨려 들어가는 움직임을 잘게 찍는다.
  await page.mouse.move(b.x, b.y);
  await page.mouse.down();
  await page.mouse.move(b.x + 10, b.y - 10, { steps: 3 });
  await page.mouse.move(a.x, a.y, { steps: 10 });
  await wait(page, 400);
  await page.mouse.up();
  await dialog.getByText('「세션B」 를 「세션A」 로 합칠까요?').waitFor();
  await dialog.getByRole('button', { name: '합치기', exact: true }).and(page.locator(':not([disabled])')).waitFor();
  await wait(page, 500);
  await dialog.getByRole('button', { name: '합치기', exact: true }).click();
  for (let i = 0; i < 10; i++) {
    await shot(`merge-${i}`, `합치기 ${i}`);
    await page.waitForTimeout(110);
  }
  await wait(page, 1500);
  await shot('after', '합친 뒤');
  await page.mouse.move(10, 10);
  const names = await page.locator('#overlay .actor .tag').allInnerTexts();
  check('세션B 가 사라지고 둘이 남음', names.length === 2 && !names.includes('세션B'), names.join(', '));
  check('화면 오류 없음', errors.length === 0, errors.join(' | '));

  // 찍은 것을 한 장으로 모은다.
  const cells = frames
    .map((f) => `<figure><img src="data:image/png;base64,${readFileSync(f.path).toString('base64')}"><figcaption>${f.label}</figcaption></figure>`)
    .join('');
  const html = `<html><head><meta charset="utf-8"></head><body style="margin:0;background:#222;display:grid;grid-template-columns:repeat(3,1fr);gap:6px;padding:6px;font:14px sans-serif;color:#eee">${cells}<style>img{width:100%;display:block}figure{margin:0}figcaption{padding:3px 2px}</style></body></html>`;
  writeFileSync(join(out, 'contact.html'), html);
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(`file://${join(out, 'contact.html')}`);
  await page.screenshot({ path: join(out, 'contact.png'), fullPage: true });
  ws.close();
} catch (e) {
  check('실행', false, String(e?.stack ?? e));
  await globalThis.__page?.screenshot({ path: join(out, 'fail.png') }).catch(() => {});
} finally {
  await browser?.close();
  daemon.kill();
  rmSync(data, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `실패 ${failed}개 / ${results.length}개` : `모두 통과 (${results.length}개)`);
process.exit(failed ? 1 : 0);
