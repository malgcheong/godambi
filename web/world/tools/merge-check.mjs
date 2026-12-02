// 세션 합치기 확인: 빈 데이터 폴더로 데몬을 띄우고, 세션을 몇 개 만든 뒤 화면에서 직접 합쳐 본다.
//   node tools/merge-check.mjs <godambi-daemon 실행 파일> <출력 폴더>
// claude 는 띄우지 않는다(세션을 만들고 합치기만 한다). 먼저 `npm run build` 를 해 둬야 한다.
//   1. 칩 끌어 놓기: 다른 주제 「세션C」 를 「세션A」 칩 위에 놓는다 → 확인 카드(다른 주제 경고) → 합치기 → 예약이 따라옴.
//   2. 「합치기」 단추: 갈래 「세션A 2」 에서 「세션A」 를 고른다 → 「반대로」 → 합치기 → 갈래가 원래 세션이 됨.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const [daemonBin, out] = process.argv.slice(2);
if (!daemonBin || !out) throw new Error('사용: node tools/merge-check.mjs <godambi-daemon> <출력 폴더>');
mkdirSync(out, { recursive: true });
const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');

const port = await new Promise((done) => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => done(port));
  });
});
const data = mkdtempSync(join(tmpdir(), 'nh-merge-check-'));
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

// 데몬에 붙는 작은 손님: 보내고, 원하는 답이 올 때까지 기다린다.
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
const dir = (id) => join(data, 'members', id);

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
  ws.send({ type: 'fork', member_id: 's1' });
  const forked = await ws.wait((m) => m.type === 'forked');
  ws.send({ type: 'save_schedule', schedule: { id: null, member_id: 's3', text: '매일 보기', time: '09:00', weekdays: [], once: null, enabled: true } });
  await ws.wait((m) => m.type === 'schedules');
  check('세션 4개(갈래 포함)와 예약을 만듦', forked.name === '세션A 2', `갈래 ${forked.member_id} 「${forked.name}」`);

  browser = await chromium.launch({ headless: true });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: 1 })).newPage();
  globalThis.__page = page;
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${port}/?time=14`);
  await page.waitForSelector('.chip:not(.add)');
  await page.waitForTimeout(1500);
  const chip = (name) => page.locator('.chip:not(.add)').filter({ has: page.locator('.chip-name', { hasText: new RegExp(`^${name}$`) }) });

  // 1. 칩 끌어 놓기. 대화 판이 열려 있으면 칩이 위쪽 탭 줄로 올라가 끝이 잘리므로 판을 접어 아래 줄에 다 보이게 한다.
  const fold = page.locator('.chat-head').getByRole('button', { name: '닫기', exact: true });
  if (await fold.count()) await fold.click();
  await page.waitForTimeout(500);
  console.log('칩:', (await page.locator('.chip:not(.add) .chip-name').allInnerTexts()).join(', '), '끌 수 있음:', await chip('세션C').getAttribute('draggable'));
  await chip('세션C').dragTo(chip('세션A'));
  const dialog = page.getByRole('dialog');
  await dialog.getByText('「세션C」 를 「세션A」 로 합칠까요?').waitFor();
  await dialog.getByText('서로 다른 주제예요').waitFor();
  await page.waitForTimeout(500); // 카드가 나타나는 움직임이 끝난 뒤에 찍는다.
  await page.screenshot({ path: join(out, '1-drag-card.png') });
  check('칩을 끌어 놓으면 확인 카드가 뜨고 다른 주제라고 알림', true);
  await dialog.getByRole('button', { name: '합치기', exact: true }).click();
  await chip('세션C').waitFor({ state: 'detached' });
  await page.getByText('세션을 합쳤어요').first().waitFor();
  await page.screenshot({ path: join(out, '2-drag-done.png') });
  ws.send({ type: 'list_schedules' });
  const schedules = await ws.wait((m) => m.type === 'schedules');
  const folded = existsSync(join(dir('s1'), 'FOLDED_IN')) ? readFileSync(join(dir('s1'), 'FOLDED_IN'), 'utf8') : '';
  check('세션C 가 닫히고 세션A 가 묶음을 받음', folded.includes('### 합친 세션 「세션C」'), folded.split('\n')[1] ?? '');
  check('세션C 의 예약이 세션A 로 옮겨짐', schedules.schedules.every((s) => s.member_id === 's1'), JSON.stringify(schedules.schedules.map((s) => s.member_id)));

  // 2. 「합치기」 단추 → 받을 세션 고르기 → 반대로 → 합치기.
  await chip('세션A 2').click();
  await page.locator('.chat-head').getByRole('button', { name: '합치기' }).click();
  await page.getByText('「세션A 2」 를 어디로 합칠까요?').waitFor();
  await page.waitForTimeout(500); // 카드가 나타나는 움직임이 끝난 뒤에 찍는다.
  await page.screenshot({ path: join(out, '3-pick.png') });
  await page.locator('.merge-choice', { hasText: '세션A' }).filter({ hasNotText: '세션A 2' }).first().click();
  await dialog.getByText('「세션A 2」 를 「세션A」 로 합칠까요?').waitFor();
  await dialog.getByRole('button', { name: '합치기', exact: true }).and(page.locator(':not([disabled])')).waitFor();
  const warned = await dialog.getByText('서로 다른 주제예요').count();
  check('같은 주제끼리는 경고가 없음', warned === 0);
  await dialog.getByRole('button', { name: '반대로' }).click();
  await dialog.getByText('「세션A」 를 「세션A 2」 로 합칠까요?').waitFor();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(out, '4-flipped.png') });
  await dialog.getByRole('button', { name: '합치기', exact: true }).click();
  await chip('세션A').waitFor({ state: 'detached' });
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(out, '5-flip-done.png') });
  const fork = forked.member_id;
  const persona = readFileSync(join(dir(fork), 'PERSONA.md'), 'utf8');
  const carried = readFileSync(join(dir(fork), 'FOLDED_IN'), 'utf8');
  check('갈래가 원래 세션이 됨(FORK_OF 없음, 갈래 지침 뗌)', !existsSync(join(dir(fork), 'FORK_OF')) && !persona.includes('너는 갈래다'));
  check('앞서 받아 둔 묶음(세션C)도 같이 넘어감', carried.includes('「세션A」') && carried.includes('「세션C」'));
  const names = await page.locator('.chip:not(.add) .chip-name').allInnerTexts();
  check('남은 세션 칩', names.join(',') === '세션B,세션A 2' || names.join(',') === '세션A 2,세션B', names.join(', '));

  // 3. 방에서 캐릭터를 집어 다른 캐릭터 위에 놓기. 이름표 아래를 훑어 마우스가 몸에 닿는 자리(커서가 바뀜)를 찾는다.
  if (await fold.count()) await fold.click();
  await page.waitForTimeout(800);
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
  const b = await body('세션B');
  const a2 = await body('세션A 2');
  const carry = async (finish) => {
    await page.mouse.move(b.x, b.y);
    await page.mouse.down();
    await page.mouse.move((b.x + a2.x) / 2, (b.y + a2.y) / 2, { steps: 8 });
    await page.mouse.move(a2.x, a2.y, { steps: 8 });
    await finish();
  };
  // Esc 를 누르면 놓아도 합치지 않는다.
  await carry(async () => {
    await page.keyboard.press('Escape');
    await page.mouse.up();
  });
  await page.waitForTimeout(400);
  check('캐릭터를 옮기다 Esc 를 누르면 그만둠', (await dialog.count()) === 0 && !(await page.locator('.carry-tag').isVisible()));
  await carry(async () => {
    const tag = page.locator('.carry-tag');
    const shown = (await tag.isVisible()) ? await tag.innerText() : '(이름표 없음)';
    await page.screenshot({ path: join(out, '6-carry.png') });
    check('캐릭터를 끌면 이름표가 따라오고 받을 세션을 알려 줌', shown === '「세션B」 → 「세션A 2」 로 합치기', shown);
    await page.mouse.up();
  });
  await dialog.getByText('「세션B」 를 「세션A 2」 로 합칠까요?').waitFor();
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(out, '7-carry-card.png') });
  check('다른 캐릭터 위에 놓으면 확인 카드가 뜸', true);
  await dialog.getByRole('button', { name: '취소' }).click();
  // 받을 세션 위에 떠 있던 캐릭터가 제자리로 날아가 내려앉을 때까지 기다린다.
  await page.waitForTimeout(1500);
  check('취소하면 둘 다 그대로', (await chip('세션B').count()) === 1 && (await chip('세션A 2').count()) === 1);
  // 캐릭터를 그냥 누르는 것(고르기)은 그대로 된다.
  await page.mouse.click(b.x, b.y);
  await page.locator('.chat-head').getByText('세션B').first().waitFor();
  check('캐릭터를 그냥 누르면 예전처럼 그 대화가 열림', true);
  check('화면 오류 없음', errors.length === 0, errors.join(' | '));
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
