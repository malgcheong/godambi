// 남은 시간 표시를 본다: 어림 계산(eta.ts)을 바로 시험하고, 가짜 데몬으로 이름표의 남은 시간과 대화창 진행 줄을 띄워 본다.
//   node tools/eta-check.mjs <출력 폴더>
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const out = process.argv[2];
if (!out) throw new Error('사용: node tools/eta-check.mjs <출력 폴더>');
mkdirSync(out, { recursive: true });
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? '통과' : '실패'}  ${name}${detail ? ` — ${detail}` : ''}`);
};

// ── 1. 어림 계산 ──
const eta = await import(join(root, 'src/eta.ts'));
const base = { task_id: 3, running: true, paused: null, tools: 0, step: null, history: [] };
let now = 1000;
eta.noteProgress('a', { ...base, elapsed_ms: 20_000 }, now);
const first = eta.etaOf('a', now);
now += 30_000;
const later = eta.etaOf('a', now);
check('시계가 돌면 일한 시간이 는다', later.elapsed > first.elapsed + 29, `${first.elapsed} → ${later.elapsed}`);
check('어림하지 않은 세션은 이름표에 붙일 남은 시간이 없다', eta.countdown(later) === null);
eta.noteProgress('a', { ...base, elapsed_ms: 50_000, running: false, paused: 'permission' }, now);
const p1 = eta.etaOf('a', now);
const p2 = eta.etaOf('a', now + 60_000);
check('승인을 기다리는 동안은 시계가 멈춘다', p1.elapsed === p2.elapsed && eta.etaLine(p2).includes('승인 기다림'), eta.etaLine(p2));
eta.noteProgress('b', { ...base, task_id: 9, elapsed_ms: 0, step: { index: 1, total: 4, label: '읽기' } }, 0);
eta.noteProgress('b', { ...base, task_id: 9, elapsed_ms: 120_000, step: { index: 3, total: 4, label: '빌드' } }, 0);
const s = eta.etaOf('b', 0);
check('세션이 어림하지 않으면 남은 시간 글 없이 「N분째」만 보인다', s.left === null && !s.over && eta.etaLine(s) === '3/4 빌드 · 2분째', eta.etaLine(s));
// 세션 어림: 20초 일한 때 「8분 남음」이라고 적었다. 2분 일한 지금은 6분 20초 남았다.
const clock = new Date(2026, 10, 23, 13, 45, 40);
eta.noteProgress('c', { ...base, task_id: 11, elapsed_ms: 120_000, estimate: { left_secs: 480, at_ms: 20_000 } }, 0);
const c1 = eta.etaOf('c', 0);
check('세션이 어림하면 남은 시간과 끝날 시각이 나온다', Math.round(c1.left) === 380 && eta.etaLine(c1, clock) === '약 6분 남음 · 13:52쯤 끝', eta.etaLine(c1, clock));
check('이름표에는 「6:20」 으로 나온다', eta.countdown(c1) === '6:20', eta.countdown(c1));
const c2 = eta.etaOf('c', 60_000);
check('시계가 돌면 남은 시간이 줄어든다', Math.round(c2.left) === 320 && eta.countdown(c2) === '5:20' && eta.countdown(eta.etaOf('c', 60_400)) === '5:20' && eta.countdown(eta.etaOf('c', 61_000)) === '5:19', `${Math.round(c2.left)}초 · ${eta.countdown(c2)}`);
eta.noteProgress('c', { ...base, task_id: 11, elapsed_ms: 200_000, step: { index: 2, total: 4, label: '빌드' }, estimate: { left_secs: 480, at_ms: 20_000 } }, 0);
check('단계와 어림을 함께 적으면 둘 다 나온다', eta.etaLine(eta.etaOf('c', 0), clock) === '2/4 빌드 · 약 5분 남음 · 13:50쯤 끝', eta.etaLine(eta.etaOf('c', 0), clock));
eta.noteProgress('c', { ...base, task_id: 11, elapsed_ms: 200_000, running: false, paused: 'background', estimate: { left_secs: 480, at_ms: 20_000 } }, 0);
check('기다리는 동안은 끝날 시각을 적지 않는다', eta.etaLine(eta.etaOf('c', 0), clock) === '백그라운드 작업 기다림 · 약 5분 남음', eta.etaLine(eta.etaOf('c', 0), clock));
eta.noteProgress('c', { ...base, task_id: 11, elapsed_ms: 480_000, estimate: { left_secs: 20, at_ms: 470_000 } }, 0);
check('거의 다 됐으면 「곧 끝나요」', eta.etaLine(eta.etaOf('c', 0), clock) === '곧 끝나요', eta.etaLine(eta.etaOf('c', 0), clock));
eta.noteProgress('c', { ...base, task_id: 11, elapsed_ms: 620_000, estimate: { left_secs: 480, at_ms: 20_000 } }, 0);
const c3 = eta.etaOf('c', 0);
check('어림을 넘기면 「예상보다 길어요 · N분째」, 이름표에는 넘긴 만큼 「+2:00」', c3.over && eta.etaLine(c3, clock) === '예상보다 길어요 · 10분째' && eta.countdown(c3) === '+2:00', `${eta.etaLine(c3, clock)} · ${eta.countdown(c3)}`);
// 세션이 남은 시간을 고쳐 적으면 그 값을 따른다.
eta.noteProgress('c', { ...base, task_id: 11, elapsed_ms: 630_000, estimate: { left_secs: 600, at_ms: 630_000 } }, 0);
const c4 = eta.etaOf('c', 0);
check('어림을 고쳐 적으면 새 값으로 바뀐다', !c4.over && eta.etaLine(c4, clock) === '약 10분 남음 · 13:55쯤 끝' && eta.countdown(c4) === '10:00', `${eta.etaLine(c4, clock)} · ${eta.countdown(c4)}`);
check('시계 꼴: 42초 → 0:42, 한 시간 넘으면 1:05:12', eta.clockText(42) === '0:42' && eta.clockText(3912) === '1:05:12', `${eta.clockText(42)} · ${eta.clockText(3912)}`);
check('한 시간 넘게 남으면 끝날 시각을 5분 단위로 맞춘다', eta.endText(4000, clock) === '14:50쯤 끝', eta.endText(4000, clock));
eta.noteProgress('a', null);
check('일이 끝나면 진행이 없어진다', eta.etaOf('a') === null);

// ── 2. 화면 ──
const freePort = () =>
  new Promise((done) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
const mockPort = await freePort();
const latePort = await freePort();
const webPort = await freePort();
const kids = [
  spawn('node', ['mock/mock-daemon.mjs'], { cwd: root, env: { ...process.env, MOCK_PORT: String(mockPort), MOCK_ELAPSED: '45' }, stdio: 'ignore' }),
  // 어림(10초)을 이미 넘긴 세션들.
  spawn('node', ['mock/mock-daemon.mjs'], { cwd: root, env: { ...process.env, MOCK_PORT: String(latePort), MOCK_ELAPSED: '45', MOCK_LEFT: '10' }, stdio: 'ignore' }),
  spawn('npx', ['vite', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], { cwd: root, stdio: 'ignore' }),
];
const url = (scenario, port = mockPort) => `http://127.0.0.1:${webPort}/?${new URLSearchParams({ time: '14', ws: `ws://127.0.0.1:${port}/?scenario=${scenario}` })}`;

let browser;
try {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${webPort}/`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  browser = await chromium.launch({ headless: true });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const tags = () =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll('.actor .tag')).map((tag) => {
        const time = tag.querySelector('.tag-time');
        const shown = !!time && !time.hidden;
        return { name: tag.firstElementChild?.textContent ?? '', shown, text: shown ? time.textContent : '', cls: time?.className ?? '', title: tag.title, bars: document.querySelectorAll('.tag-prog, .prog-bar').length };
      }),
    );
  const secs = (text) => text.replace('+', '').split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
  const list = (rows) => rows.map((b) => `${b.name}:${b.shown ? b.text : '없음'}`).join(', ');

  await page.goto(url('work'));
  await page.waitForFunction(() => window.__world && window.__world.members().length >= 2, null, { timeout: 20000 });
  await page.waitForTimeout(6000);
  const one = await tags();
  const timed = one.filter((b) => b.shown);
  check('어림한 세션의 이름표에 남은 시간이 「분:초」 로 보인다', timed.length === 2 && timed.every((b) => /^\d+:\d\d$/.test(b.text)), list(one));
  await page.waitForTimeout(3000);
  const two = await tags();
  const drop = two.filter((b) => b.shown).map((b, i) => secs(timed[i].text) - secs(b.text));
  // 화면을 막 연 뒤에는 값이 몇 초 뒤처져 있다가 다음 소식에 바로잡힐 수 있어 위쪽 한계는 두지 않는다(1초씩 주는지는 아래에서 본다).
  check('3초 지나면 남은 시간이 줄어 있다', drop.length === 2 && drop.every((d) => d >= 2), `${list(two)} (줄어든 초 ${drop.join(', ')})`);
  // 초가 바뀔 때마다 한 번씩만 바뀐다(건너뛰거나 멈춰 있지 않는다).
  // 가짜 데몬의 첫째 사람은 9초마다 턴을 새로 시작해 시계가 다시 맞춰지므로, 한 가지 일을 계속하는 둘째 사람으로 잰다.
  const seen = await page.evaluate(
    () =>
      new Promise((done) => {
        const el = document.querySelectorAll('.actor .tag-time:not([hidden])')[1];
        const got = [el.textContent];
        const watch = new MutationObserver(() => got.push(el.textContent));
        watch.observe(el, { childList: true, characterData: true, subtree: true });
        setTimeout(() => (watch.disconnect(), done(got)), 5200);
      }),
  );
  const stepsOk = seen.length >= 5 && seen.length <= 7 && seen.every((t, i) => i === 0 || secs(seen[i - 1]) - secs(t) === 1);
  check('1초에 한 번씩, 1초씩 줄어든다', stepsOk, seen.join(' → '));
  check('막대는 어디에도 없다', two.every((b) => b.bars === 0), `막대 ${two[0]?.bars}개`);
  const line = page.locator('.chat-head .prog-line');
  const lineText = (await line.count()) ? await line.first().textContent() : '';
  check('대화창 머리에 진행 줄이 보인다(세션이 어림한 남은 시간)', /약 \d+분 남음 · \d+:\d\d쯤 끝/.test(lineText ?? ''), lineText ?? '(없음)');
  const plain = two.filter((b) => !b.shown && /^\d+(초|분)째$/.test(b.title));
  check('어림하지 않은 세션은 이름표에 시간이 없다(올려 두면 「N초째」)', plain.length >= 1, two.map((b) => `${b.name}:${b.shown ? b.text : '없음'}(${b.title})`).join(' | '));
  const stepped = two.find((b) => b.title.includes('2/4 빌드'));
  check('단계를 알려 준 세션은 올려 두면 단계가 나온다', !!stepped, two.map((b) => b.title).join(' | '));
  await page.screenshot({ path: join(out, 'work.png') });

  await page.goto(url('mixed'));
  await page.waitForFunction(() => window.__world && window.__world.members().length >= 2, null, { timeout: 20000 });
  await page.waitForTimeout(5000);
  const mixed = await tags();
  const waiting = mixed.find((b) => b.title.includes('승인 기다림'));
  const quiet = mixed.filter((b) => !b.shown && !b.title).length;
  check('한가하거나 꺼진 사람은 이름표에 아무것도 없다', quiet >= 2, mixed.map((b) => `${b.name}:${b.shown ? b.text : '없음'}(${b.title})`).join(' | '));
  if (waiting?.shown) {
    await page.waitForTimeout(2500);
    const again = (await tags()).find((b) => b.name === waiting.name);
    check('승인을 기다리는 동안은 멈춤 표시가 붙고 시간이 줄지 않는다', waiting.cls.includes('paused') && again.text === waiting.text, `${waiting.text} → ${again.text}`);
  } else {
    check('승인 대기는 올려 두면 「승인 기다림」', !!waiting, mixed.map((b) => b.title).join(' | '));
  }
  await page.screenshot({ path: join(out, 'mixed.png') });

  await page.goto(url('work', latePort));
  await page.waitForFunction(() => window.__world && window.__world.members().length >= 2, null, { timeout: 20000 });
  await page.waitForTimeout(5000);
  const late = (await tags()).filter((b) => b.shown);
  check('어림을 넘긴 세션은 넘긴 만큼 「+분:초」 로 붉게 보인다', late.length === 2 && late.every((b) => /^\+\d+:\d\d$/.test(b.text) && b.cls.includes('over')), list(late));
  await page.waitForTimeout(3000);
  const later2 = (await tags()).filter((b) => b.shown);
  // 화면을 막 연 뒤에는 값이 몇 초 뒤처져 있다가 다음 소식에 바로잡힐 수 있어 위쪽 한계는 두지 않는다.
  check('넘긴 시간은 늘어난다', secs(later2[1].text) - secs(late[1].text) >= 2, `${late[1].text} → ${later2[1].text}`);
  await page.screenshot({ path: join(out, 'late.png') });
  check('페이지 오류 없음', errors.length === 0, errors.slice(0, 3).join(' / '));
} finally {
  await browser?.close();
  for (const kid of kids) kid.kill();
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} 통과`);
process.exit(passed === results.length ? 0 : 1);
