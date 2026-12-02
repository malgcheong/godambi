// 글 속 사진 표 확인: 입력 칸에 그림을 붙이면 커서 자리에 「사진 N」 표가 끼워지고,
// 보낸 글에는 [사진 N] 과 「첨부(사진 N): 경로」 줄이 같이 가며, 보낸 말풍선에도 표와 번호 사진이 보인다.
// 가짜 데몬과 개발 서버를 빈 포트로 띄우고 머리 없는 Chromium 으로 연다.
//   node tools/attach-check.mjs <출력 폴더> <그림 파일(png)>
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const [out, imagePath] = process.argv.slice(2);
if (!out || !imagePath) throw new Error('사용: node tools/attach-check.mjs <출력 폴더> <그림 파일>');
mkdirSync(out, { recursive: true });
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const png = readFileSync(imagePath);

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
  spawn('node', ['mock/mock-daemon.mjs'], { cwd: root, env: { ...process.env, MOCK_PORT: String(mockPort), MOCK_TURN: '2' }, stdio: 'ignore' }),
  spawn('node', ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], { cwd: root, stdio: 'ignore' }),
];

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? '통과' : '실패'}  ${name}${detail ? ` — ${detail}` : ''}`);
};
const url = (time) => `http://127.0.0.1:${webPort}/?${new URLSearchParams({ time, ws: `ws://127.0.0.1:${mockPort}/?scenario=idle` })}`;

let browser;
try {
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${webPort}/`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  browser = await chromium.launch({ headless: true, channel: process.env.PW_CHANNEL ?? 'msedge' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route('**/inbox/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: png }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const sent = [];
  page.on('websocket', (ws) =>
    ws.on('framesent', (frame) => {
      try {
        const msg = JSON.parse(String(frame.payload));
        if (msg.type === 'send_message' || msg.type === 'route') sent.push(msg);
      } catch {}
    }),
  );
  await page.goto(url('14'));
  await page.waitForFunction(() => window.__world && window.__world.members().length >= 4, null, { timeout: 20000 });
  await page.waitForTimeout(1500);

  const pasteImage = (selector, name) =>
    page.evaluate(
      async ([selector, name, b64]) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const data = new DataTransfer();
        data.items.add(new File([bytes], name, { type: 'image/png' }));
        document.querySelector(selector).dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      },
      [selector, name, png.toString('base64')],
    );
  const labels = (selector) => page.$$eval(`${selector} .tok b`, (els) => els.map((e) => e.textContent));

  // ---------- 1. 대화 입력 칸 ----------
  const box = '.composer .chip-editor';
  check('대화 입력 칸이 새 칸', (await page.locator(box).count()) === 1);
  await page.click(box);
  await page.keyboard.type('첫 화면 ');
  await pasteImage(box, 'a.png');
  await page.waitForFunction((s) => document.querySelectorAll(`${s} .tok`).length === 1, box);
  await page.keyboard.type('은 표가 깨지고 ');
  await pasteImage(box, 'b.png');
  await page.waitForFunction((s) => document.querySelectorAll(`${s} .tok`).length === 2, box);
  await page.keyboard.type('는 × 가 가려');
  check('붙인 차례대로 사진 1, 2', JSON.stringify(await labels(box)) === '["사진 1","사진 2"]', JSON.stringify(await labels(box)));
  const text1 = await page.locator(box).innerText();
  check('표가 커서 자리에 들어감', /^첫 화면 .*사진 1.*은 표가 깨지고 .*사진 2.*는 × 가 가려$/s.test(text1.replace(/×(?=\s*(은|는))/g, '')), JSON.stringify(text1));

  // 맨 앞에 하나 더 붙이면 그것이 사진 1 이 되고 나머지 번호가 밀린다.
  await page.keyboard.press('Control+Home');
  await pasteImage(box, 'c.png');
  await page.waitForFunction((s) => document.querySelectorAll(`${s} .tok`).length === 3, box);
  check('맨 앞에 붙이면 번호가 다시 매겨짐', JSON.stringify(await labels(box)) === '["사진 1","사진 2","사진 3"]', JSON.stringify(await labels(box)));
  const firstIsC = await page.$eval(`${box} .tok`, (el) => el.dataset.path.endsWith('_c.png'));
  check('맨 앞 표가 방금 붙인 그림', firstIsC);
  await page.screenshot({ path: join(out, '1-three.png') });

  // E안: 칸 윗변에 같은 번호의 폴라로이드, 글 속 표에는 작은 사진이 안 보인다.
  const caps = (selector) => page.$$eval(`${selector} .polaroid-cap`, (els) => els.map((e) => e.textContent));
  check('윗변 폴라로이드 3장, 같은 번호', JSON.stringify(await caps('.composer')) === '["사진 1","사진 2","사진 3"]', JSON.stringify(await caps('.composer')));
  check('글 속 표에 작은 사진이 안 보임', !(await page.locator(`${box} .tok img`).first().isVisible()));
  // 폴라로이드 × 로 빼면 글 속 표도 빠지고 번호가 당겨진다.
  await page.hover('.composer .polaroid >> nth=0');
  await page.click('.composer .polaroid >> nth=0 >> .polaroid-x');
  check('폴라로이드 × 로 빼면 표도 빠지고 번호가 당겨짐', JSON.stringify(await labels(box)) === '["사진 1","사진 2"]' && JSON.stringify(await caps('.composer')) === '["사진 1","사진 2"]', `${JSON.stringify(await labels(box))} ${JSON.stringify(await caps('.composer'))}`);
  check('뺀 것이 맨 앞 그림', !(await page.$$eval(`${box} .tok`, (els) => els.some((el) => el.dataset.path.endsWith('_c.png')))));

  // 표에 올리면 같은 번호 폴라로이드가, 폴라로이드에 올리면 같은 번호 표가 빛난다.
  await page.hover(`${box} .tok >> nth=1`);
  check('표에 올리면 폴라로이드가 빛남', (await page.getAttribute('.composer .polaroid.lit', 'data-label').catch(() => null)) === '사진 2');
  await page.screenshot({ path: join(out, '2-hover.png') });
  await page.hover('.composer .polaroid >> nth=0');
  check('폴라로이드에 올리면 표가 빛남', (await page.$eval(`${box} .tok.lit b`, (el) => el.textContent).catch(() => null)) === '사진 1');
  await page.screenshot({ path: join(out, '2-hover-polaroid.png') });
  await page.click('.composer .polaroid >> nth=0');
  check('폴라로이드를 누르면 크게 보기', await page.locator('.lightbox').isVisible());
  await page.keyboard.press('Escape');
  await page.mouse.move(5, 5);

  // Backspace 로 표를 지운다(글 끝으로 가서 표 바로 뒤에서).
  await page.click(box);
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' 사진 3 은 지울 것 ');
  await pasteImage(box, 'd.png');
  await page.waitForFunction((s) => document.querySelectorAll(`${s} .tok`).length === 3, box);
  await page.keyboard.press('Backspace'); // 표 뒤 빈칸
  await page.keyboard.press('Backspace'); // 표
  check('Backspace 로 표가 지워짐', (await page.locator(`${box} .tok`).count()) === 2, `${await page.locator(`${box} .tok`).count()}개`);
  for (let i = 0; i < ' 사진 3 은 지울 것 '.length; i++) await page.keyboard.press('Backspace');

  // 줄바꿈 후 보내기.
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('둘째 줄');
  // 한글 조합: 조합 중인 글자가 겹치거나 빠지지 않는다.
  const cdp = await context.newCDPSession(page);
  await page.keyboard.type(' ');
  await cdp.send('Input.imeSetComposition', { text: 'ㅎ', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.imeSetComposition', { text: '하', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.imeSetComposition', { text: '한', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.insertText', { text: '한' });
  await cdp.send('Input.imeSetComposition', { text: 'ㄱ', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.imeSetComposition', { text: '그', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.imeSetComposition', { text: '글', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.insertText', { text: '글' });
  const before = await page.locator(box).innerText();
  check('한글 조합 글자가 그대로', before.endsWith('둘째 줄 한글'), JSON.stringify(before.slice(-12)));
  await page.screenshot({ path: join(out, '3-before-send.png') });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  const msg = sent.find((m) => m.type === 'send_message');
  check('보낸 글에 표와 첨부 줄', !!msg && /^첫 화면 \[사진 1\] 은 표가 깨지고 \[사진 2\] 는 × 가 가려\n둘째 줄 한글\n\n첨부\(사진 1\): C:\/mock\/inbox\/.*_a\.png\n첨부\(사진 2\): C:\/mock\/inbox\/.*_b\.png$/.test(msg.text), JSON.stringify(msg?.text));
  check('보낸 뒤 칸이 비고 안내 글이 보임', (await page.locator(box).innerText()) === '' && (await page.$eval(box, (el) => el.childNodes.length)) === 0);
  const bubble = page.locator('.row.mine').last();
  await bubble.waitFor();
  check('말풍선 속 표 2개', (await bubble.locator('.bubble-mine .tok').count()) === 2);
  check('말풍선 아래 번호 사진 2장', JSON.stringify(await bubble.locator('.attach-no').allInnerTexts()) === '["1","2"]');
  check('말풍선에 경로 글이 안 보임', !(await bubble.locator('.bubble-mine').innerText()).includes('C:/mock'));
  await page.waitForTimeout(2500);
  await page.screenshot({ path: join(out, '4-sent.png') });
  await bubble.locator('.attach-photo').first().click();
  check('사진을 누르면 크게 보기', await page.locator('.lightbox').isVisible());
  await page.keyboard.press('Escape');

  // 사진만 보내기(글 없이).
  await page.click(box);
  await pasteImage(box, 'e.png');
  await page.waitForFunction((s) => document.querySelectorAll(`${s} .tok`).length === 1, box);
  check('사진만 있어도 보내기 단추가 켜짐', await page.locator('.send-pill').isEnabled());

  // ---------- 2. 「시키기」 칸 ----------
  const bar = '.route-bar .chip-editor';
  await page.click(bar);
  await page.keyboard.type('애매 ');
  await pasteImage(bar, 'f.png');
  await page.waitForFunction((s) => document.querySelectorAll(`${s} .tok`).length === 1, bar);
  // 표에서 붙여 넣은 파일이 대화 칸이 아니라 시키기 칸으로 갔는지.
  check('시키기 칸에 붙인 사진은 시키기 칸에', (await page.locator(`${box} .tok`).count()) === 1);
  await page.keyboard.type(' 이거 봐줘');
  check('시키기 칸 위에 폴라로이드', JSON.stringify(await caps('.route-bar')) === '["사진 1"]');
  const photoSize = (scope) => page.$eval(`${scope} .polaroid img`, (el) => `${el.offsetWidth}x${el.offsetHeight}`);
  const [chatSize, barSize] = [await photoSize('.composer'), await photoSize('.route-bar')];
  check('시키기 칸 사진이 대화 칸과 같은 크기', chatSize === barSize, `대화 ${chatSize} · 시키기 ${barSize}`);
  // 커진 폴라로이드가 화면 위로 잘리지 않는다.
  const barTop = await page.$eval('.route-bar .polaroids', (el) => el.getBoundingClientRect().top);
  check('시키기 칸 폴라로이드가 화면 안', barTop >= 0, `top ${Math.round(barTop)}`);
  await page.screenshot({ path: join(out, '5-route.png') });
  await page.keyboard.press('Enter');
  await page.locator('.route-card.ask').waitFor();
  const asked = await page.locator('.route-card.ask .route-card-text').innerText();
  check('묻는 카드에 경로 줄 대신 글', asked.startsWith('애매 [사진 1]'), JSON.stringify(asked));
  await page.click('.route-card.ask .route-close');
  await page.waitForFunction((s) => document.querySelectorAll(`${s} .tok`).length === 1, bar);
  check('돌려놓은 글도 표로 다시 보임', (await page.locator(bar).innerText()).includes('이거 봐줘'));

  // 많이 붙이면 넷째부터 쌓고 「+N」.
  await page.click(box);
  await page.keyboard.press('Control+End');
  for (const name of ['h.png', 'i.png', 'j.png', 'k.png']) {
    await pasteImage(box, name);
    await page.waitForTimeout(150);
  }
  await page.waitForFunction((s) => document.querySelectorAll(`${s} .tok`).length === 5, box);
  const openN = await page.locator('.composer .polaroids > .polaroid').count();
  const more = await page.locator('.composer .polaroid-more').innerText().catch(() => '');
  check('다섯 장이면 들어가는 만큼 펼치고 나머지는 쌓아 +N', openN >= 1 && more === `+${5 - openN}`, `펼침 ${openN}, ${more}`);
  const fits = await page.evaluate(() => {
    const panel = document.querySelector('.panel').getBoundingClientRect();
    return [...document.querySelectorAll('.composer .polaroids .polaroid, .composer .polaroid-more')].every((el) => el.getBoundingClientRect().right <= panel.right - 2);
  });
  check('폴라로이드가 대화 판 밖으로 잘리지 않음', fits);
  await page.screenshot({ path: join(out, '5b-many.png') });

  check('페이지 오류 없음', errors.length === 0, errors.join(' | '));

  // ---------- 3. 밤 화면 ----------
  await page.goto(url('22'));
  await page.waitForFunction(() => window.__world && window.__world.members().length >= 4, null, { timeout: 20000 });
  await page.waitForTimeout(1500);
  await page.click(box);
  await page.keyboard.type('밤에도 ');
  await pasteImage(box, 'g.png');
  await page.waitForFunction((s) => document.querySelectorAll(`${s} .tok`).length === 1, box);
  await page.keyboard.type(' 잘 보이나');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(2800);
  await page.screenshot({ path: join(out, '6-night.png') });
} finally {
  await browser?.close();
  for (const kid of kids) kid.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(failed ? `실패 ${failed} / ${results.length}` : `모두 통과 (${results.length})`);
process.exit(failed ? 1 : 0);
