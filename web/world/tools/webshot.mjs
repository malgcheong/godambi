// 웹 화면 전체(방 + 대화 + 식구들 + 편집)를 실제 데몬에 붙여 단계별로 찍는다.
//   node tools/webshot.mjs <페이지 주소> <출력 폴더> [단계 ...]
// 단계: first chat editor new night closed   (생략하면 first)
// chat 단계는 실제로 메시지를 보낸다(데몬이 claude 를 띄운다).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const [page_url, out, ...steps] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
// WEBSHOT_MOBILE=1 이면 휴대폰(아이폰 14 Pro 크기, 터치)으로 연다. WEBSHOT_WIDTH·WEBSHOT_HEIGHT 로 PC 창 크기를 바꾼다.
const MOBILE = process.env.WEBSHOT_MOBILE === '1';
const context = MOBILE
  ? await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true })
  : await browser.newContext({ viewport: { width: Number(process.env.WEBSHOT_WIDTH ?? 1440), height: Number(process.env.WEBSHOT_HEIGHT ?? 860) }, deviceScaleFactor: 1.5 });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));
page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });

const open = async (query = '') => {
  await page.goto(`${page_url}${query}`);
  await page.waitForFunction(() => window.__world && window.__world.members().length > 0);
  await page.waitForSelector('.chip');
  await page.waitForTimeout(2500);
};
const shot = (name) => page.screenshot({ path: join(out, `${name}.png`) });

for (const step of steps.length ? steps : ['first']) {
  if (step === 'first') {
    await open('?time=14');
    await shot('first');
  } else if (step === 'night') {
    await open('?time=22');
    await shot('night');
  } else if (step === 'chat') {
    await open('?time=14');
    // 마지막 식구(가장 싼 모델)에게 말을 건다.
    await page.locator('.chip:not(.add)').last().click();
    await page.locator('.composer .chip-editor').fill('마크다운으로 답해 줘: 제목 하나, 불릿 두 개, 짧은 코드 블록 하나. 주제는 사과.');
    await page.locator('.composer .chip-editor').press('Enter');
    await page.waitForTimeout(3500);
    await shot('chat-working');
    await page.waitForFunction(() => document.querySelector('.pill')?.textContent === '대기 중', null, { timeout: 180000 });
    await page.waitForTimeout(1200);
    await shot('chat-done');
  } else if (step === 'editor') {
    await open('?time=14');
    await page.locator('.chip:not(.add)').nth(1).click();
    await page.getByRole('button', { name: '편집' }).click();
    await page.waitForFunction(() => document.querySelector('.persona')?.value.length > 10);
    await shot('editor');
    await page.locator('.chat-scroll').evaluate((el) => (el.scrollTop = el.scrollHeight));
    await page.waitForTimeout(300);
    await shot('editor-bottom');
  } else if (step === 'new') {
    await open('?time=14');
    await page.locator('.chip.add').click();
    await page.waitForTimeout(500);
    await shot('new');
  } else if (step === 'board') {
    await open('?time=14');
    const idle = () =>
      page.waitForFunction(() => document.querySelector('.chat-head .pill')?.textContent === '대기 중', null, { timeout: 240000 });
    // 막내에게 툴을 쓰는 일 하나와 말만 하는 것 하나를 시킨다.
    await page.locator('.chip:not(.add)').last().click();
    const box = page.locator('.composer .chip-editor');
    await box.fill('이 폴더에 어떤 파일이나 폴더가 있는지 도구로 확인해서 이름 세 개만 알려 줘.');
    await box.press('Enter');
    await page.waitForTimeout(3000);
    await idle();
    await box.fill('고마워!');
    await box.press('Enter');
    await page.waitForTimeout(3000);
    await idle();
    // 팀장에게 넘기는 일을 시킨다.
    await page.locator('.chip:not(.add)').first().click();
    await box.fill(
      '시험이야. 지금 바로 dambi assign 으로 테스터(tester)에게 "1 더하기 1 이 얼마인지 한 줄로 답해 줘" 라고 일을 넘겨. 결과가 돌아오면 그 답을 나에게 한 줄로 보고해.',
    );
    await box.press('Enter');
    await page.getByRole('radio', { name: /업무/ }).click({ force: true });
    await page.waitForTimeout(6000);
    await shot('board-working');
    await page
      .waitForFunction(() => document.querySelectorAll('.task.busy, .task.warn').length === 0 && document.querySelectorAll('.task').length >= 2, null, {
        timeout: 300000,
      })
      .catch(() => errors.push('업무가 5분 안에 끝나지 않았어요'));
    await page.waitForTimeout(1500);
    await shot('board');
    await page.getByLabel(/말만 주고받은/).click({ force: true });
    await page.waitForTimeout(300);
    await shot('board-all');
    const withKids = page.locator('.task:has(.kid)').first();
    await ((await withKids.count()) ? withKids : page.locator('.task').first()).click();
    await page.waitForTimeout(500);
    await shot('board-detail');
  } else if (step === 'flow') {
    // 업무 흐름: 기존 기록의 흐름을 보고, 상세의 흐름 그림과 글 속 업무 번호를 눌러 본다.
    await open('?time=14');
    await page.getByRole('radio', { name: /업무/ }).click({ force: true });
    await page.waitForTimeout(800);
    await page.getByRole('radio', { name: '흐름' }).click({ force: true });
    await page.waitForTimeout(800);
    await shot('flow');
    const flows = await page.locator('.flow').count();
    if (flows === 0) errors.push('흐름이 하나도 없음');
    // 가장 긴 흐름의 마지막 업무를 연다.
    const biggest = await page.evaluate(() => {
      let best = -1;
      let size = 0;
      document.querySelectorAll('.flow').forEach((f, i) => {
        const n = f.querySelectorAll('.flow-node').length;
        if (n > size) { size = n; best = i; }
      });
      return best;
    });
    if (biggest >= 0) {
      await page.locator('.flow').nth(biggest).locator('.flow-node').last().click();
      await page.waitForTimeout(700);
      await shot('flow-detail');
      if ((await page.locator('.detail-flow .flow-node.current').count()) !== 1) errors.push('상세의 흐름 그림에 지금 업무 강조가 없음');
      const refs = await page.locator('.detail-grid .task-ref').count();
      if (refs > 0) {
        const target = await page.locator('.detail-grid .task-ref').first().getAttribute('data-task');
        await page.locator('.detail-grid .task-ref').first().click();
        await page.waitForTimeout(700);
        const title = await page.locator('.detail-title').textContent().catch(() => '');
        if (!title?.includes(`#${target}`)) errors.push(`글 속 #${target} 를 눌렀는데 그 업무가 안 열림 (${title})`);
        await shot('flow-ref');
      } else {
        errors.push('상세 글에 누를 수 있는 업무 번호가 없음(기록에 없을 수도 있음)');
      }
    }
    // 이어서 시키기: 막내에게 앞 업무에 이어서 시키면 새 업무가 그 업무와 이어진다.
    const last = await page.evaluate(() => Math.max(...[...document.querySelectorAll('.flow-node .task-id')].map((e) => Number(e.textContent.slice(1)))));
    await page.locator('.chip:not(.add)').last().click();
    const box = page.locator('.composer .chip-editor');
    await box.fill(`업무 #${last}「시험」에 이어서 "네" 라고만 한 줄로 답해 줘.`);
    await box.press('Enter');
    await page.waitForFunction(() => document.querySelector('.chat-head .pill')?.textContent === '대기 중', null, { timeout: 240000 }).catch(() => errors.push('막내 답이 4분 안에 안 끝남'));
    await page.getByRole('radio', { name: /업무/ }).click({ force: true });
    await page.waitForTimeout(800);
    // 앞에서 연 업무 상세가 다시 열려 있으면 닫는다.
    if (await page.locator('.detail-title').count()) await page.getByRole('button', { name: /흐름으로|보드로|원래 일로/ }).first().click();
    await page.waitForTimeout(400);
    await page.getByRole('radio', { name: '흐름' }).click({ force: true });
    await page.waitForTimeout(800);
    const linked = await page.locator('.flow-line.follow').count();
    if (linked === 0) errors.push('이어서 시킨 일이 흐름에 점선으로 이어지지 않음');
    await shot('flow-after');

    // 자동으로 잇기: 그냥 보낸 말은 바로 전 업무에 이어 붙고, 「새 업무」를 누르고 보낸 말은 새 흐름이 된다.
    const tasksOf = () => page.evaluate(() => window.__ui.tasks().filter((t) => t.to === 'tester').sort((a, b) => a.id - b.id));
    const waitIdle = () =>
      page.waitForFunction(() => document.querySelector('.chat-head .pill')?.textContent === '대기 중', null, { timeout: 240000 }).catch(() => errors.push('막내 답이 4분 안에 안 끝남'));
    if (await page.locator('.detail-title').count()) await page.getByRole('button', { name: /흐름으로|보드로|원래 일로/ }).first().click();
    await page.locator('.chip:not(.add)').last().click();
    await box.fill('"응" 이라고만 한 줄로 답해 줘.');
    await box.press('Enter');
    await page.waitForTimeout(1500);
    await waitIdle();
    let mine = await tasksOf();
    const plain = mine[mine.length - 1];
    if (plain.follows !== mine[mine.length - 2]?.id) errors.push(`그냥 보낸 말이 바로 전 업무에 안 이어짐: #${plain.id} follows=${plain.follows}`);
    await page.getByRole('button', { name: '새 업무' }).click();
    await page.waitForTimeout(300);
    await shot('flow-newtask-bar');
    await box.fill('"새" 라고만 한 줄로 답해 줘.');
    await box.press('Enter');
    await page.waitForTimeout(1500);
    await waitIdle();
    mine = await tasksOf();
    const fresh = mine[mine.length - 1];
    if (fresh.follows !== null) errors.push(`새 업무로 보낸 말이 이어 붙음: #${fresh.id} follows=${fresh.follows}`);
    if ((await page.locator('.notice', { hasText: '새 업무' }).count()) === 0) errors.push('대화에 새 업무 구분선이 없음');
    await shot('flow-newtask-chat');
    // 보드: 이어진 것은 카드 하나로.
    await page.getByRole('radio', { name: /업무/ }).click({ force: true });
    await page.waitForTimeout(600);
    if (await page.locator('.detail-title').count()) await page.getByRole('button', { name: /흐름으로|보드로|원래 일로/ }).first().click();
    await page.getByRole('radio', { name: '보드' }).click({ force: true });
    await page.waitForTimeout(600);
    if ((await page.locator('.flow-card').count()) === 0) errors.push('보드에 흐름 카드가 없음');
    await shot('flow-board');
    // 흐름에서 떼기.
    await page.evaluate((id) => window.__ui.showTask(id), plain.id);
    await page.waitForTimeout(700);
    await page.getByRole('button', { name: '흐름에서 떼기' }).click();
    await page.waitForTimeout(1200);
    mine = await tasksOf();
    if (mine.find((t) => t.id === plain.id)?.follows !== null) errors.push('흐름에서 떼기가 안 됨');
    await shot('flow-detached');
  } else if (step === 'manuals') {
    // 매뉴얼은 자동으로 생긴다: 만들기·고르기 단추가 없어야 하고, 있는 매뉴얼은 열어 고치고 치울 수 있다.
    await open('?time=14');
    if (await page.locator('.composer').getByRole('button', { name: '매뉴얼', exact: true }).count()) errors.push('채팅에 매뉴얼 고르기 단추가 남아 있음');
    await page.getByRole('radio', { name: '매뉴얼' }).click({ force: true });
    await page.waitForTimeout(500);
    if (await page.getByRole('button', { name: '새 매뉴얼', exact: true }).count()) errors.push('매뉴얼 화면에 「새 매뉴얼」 단추가 남아 있음');
    await shot('manuals');
    const first = page.locator('.manual-list .manual-row').first();
    if (!(await first.count())) {
      errors.push('매뉴얼이 하나도 없음');
    } else {
      const name = (await first.locator('.manual-name').textContent()) ?? '';
      await first.click();
      await page.waitForFunction(() => document.querySelector('.manual-body')?.value.length > 10);
      if (await page.getByRole('button', { name: /에게 시키기$/ }).count()) errors.push('「○○에게 시키기」 단추가 남아 있음');
      const desc = page.getByLabel('언제 쓰나');
      await desc.fill(((await desc.inputValue()) + ' (시험)').trim());
      await page.getByRole('button', { name: '저장' }).click();
      await page.waitForFunction(() => document.querySelector('.manual-note')?.textContent.startsWith('저장했어요'));
      await shot('manuals-saved');
      await page.getByRole('button', { name: '치우기', exact: true }).click();
      await page.getByRole('button', { name: '정말 치우기' }).click();
      await page.waitForTimeout(800);
      if (await page.locator('.manual-list .manual-row', { hasText: name }).count()) errors.push(`치운 매뉴얼이 목록에 남아 있음: ${name}`);
      await shot('manuals-removed');
    }
  } else if (step === 'reportdrag') {
    // 리포트를 끌어 채팅에 놓으면 입력 칸 맨 앞에 「이어서 시킬 글」이 붙는다. 「대화에 붙이기」 단추도 같다.
    await open('?time=14');
    await page.locator('.chip:not(.add)').first().click();
    const box = page.locator('.composer .chip-editor');
    await box.fill('뒤에 쓰던 말');
    await page.getByRole('radio', { name: '리포트' }).click({ force: true });
    await page.waitForSelector('.report-row');
    const row = page.locator('.report-row').first();
    const title = (await row.locator('.report-title').textContent()) ?? '';
    await row.dragTo(page.locator('.chat'));
    await page.waitForTimeout(500);
    const dropped = await box.innerText();
    if (!dropped.includes(`리포트 「${title}」`)) errors.push(`끌어 놓았는데 입력 칸에 리포트가 없음: ${dropped.slice(0, 80)}`);
    if (!dropped.endsWith('뒤에 쓰던 말')) errors.push('쓰던 말이 사라짐(앞에 붙어야 함)');
    await shot('reportdrag');
    await box.fill('');
    await row.click();
    await page.getByRole('button', { name: '대화에 붙이기' }).click();
    await page.waitForTimeout(500);
    const clicked = await box.innerText();
    if (!clicked.includes(`리포트 「${title}」`)) errors.push(`「대화에 붙이기」 뒤 입력 칸: ${clicked.slice(0, 80)}`);
    console.log('입력 칸:', clicked);
    await shot('reportdrag-button');
  } else if (step === 'dnd') {
    // 업무 카드 → 식구 칸, 파일(끌어 놓기·📎) → 받은 파일 폴더 + 경로, 고른 글 → 인용.
    const fs = await import('node:fs');
    await open('?time=14');
    const chips = page.locator('.chip:not(.add)');
    const box = page.locator('.composer .chip-editor');
    // 1) 업무 카드를 세 번째 식구 칸에 놓는다.
    await page.getByRole('radio', { name: /업무/ }).click({ force: true });
    await page.waitForSelector('.task');
    const card = page.locator('.task').first();
    const cardId = [...((await card.locator('.task-id').textContent()) ?? '').matchAll(/#(\d+)/g)].pop()?.[1]; // 흐름 카드는 마지막 단계
    await card.dragTo(chips.nth(2));
    await page.waitForTimeout(600);
    const afterTask = await box.innerText();
    if (!afterTask.startsWith(`업무 #${cardId}`)) errors.push(`업무 카드를 놓았는데: ${afterTask.slice(0, 80)}`);
    await shot('dnd-task');
    // 2) 파일을 채팅에 끌어 놓는다(합성 drop).
    await box.fill('');
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], '시험 캡처.png', { type: 'image/png' }));
      dt.items.add(new File(['a,b\n1,2\n'], 'qa.csv', { type: 'text/csv' }));
      const chat = document.querySelector('.chat');
      chat.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
      chat.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    // 붙인 파일은 입력 칸에 표(.tok)로 끼워지고, 경로는 표의 data-path 에 있다.
    await page.waitForFunction(() => document.querySelectorAll('.composer .chip-editor .tok').length >= 2, null, { timeout: 15000 }).catch(() => errors.push('파일 두 개를 놓았는데 입력 칸에 표가 다 안 붙음'));
    const afterFiles = await page.$$eval('.composer .chip-editor .tok', (els) => els.map((el) => el.dataset.path));
    for (const path of afterFiles) {
      if (!fs.existsSync(path.trim())) errors.push(`저장된 파일이 없음: ${path}`);
    }
    console.log('파일:', afterFiles.join(' | '));
    await shot('dnd-files');
    // 3) 📎 로 고르기.
    await box.fill('');
    await page.locator('.composer input[type=file]').setInputFiles({ name: 'log.txt', mimeType: 'text/plain', buffer: Buffer.from('error at line 3') });
    await page.waitForFunction(() => document.querySelector('.composer .chip-editor .tok') !== null, null, { timeout: 15000 }).catch(() => errors.push('📎 로 고른 파일이 표로 안 붙음'));
    // 4) 고른 글을 다른 식구 칸에 놓으면 인용.
    await box.fill('');
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.setData('text/plain', '첫 줄\n둘째 줄');
      const chip = document.querySelectorAll('.chip:not(.add)')[1];
      chip.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
      chip.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    await page.waitForTimeout(600);
    const quoted = await box.innerText();
    if (!quoted.startsWith('> 첫 줄\n> 둘째 줄')) errors.push(`글을 놓았는데: ${quoted.slice(0, 60)}`);
    await shot('dnd-quote');
  } else if (step === 'jump') {
    // 대화가 가장 긴 식구를 골라 맨 위로 올렸다가 「맨 아래로」를 누르고, 바닥까지 남은 거리를 잰다.
    await open('?time=14');
    const chips = page.locator('.chip:not(.add)');
    let best = { index: 0, height: 0 };
    for (let i = 0; i < (await chips.count()); i++) {
      await chips.nth(i).click();
      await page.waitForTimeout(700);
      const height = await page.locator('.chat-scroll').evaluate((el) => el.scrollHeight);
      if (height > best.height) best = { index: i, height };
    }
    await chips.nth(best.index).click();
    await page.waitForTimeout(800);
    console.error(`가장 긴 대화: ${best.index}번째 식구, scrollHeight ${best.height}, clientHeight ${await page.locator('.chat-scroll').evaluate((el) => el.clientHeight)}`);
    const gap = () => page.locator('.chat-scroll').evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
    const opened = await gap();
    console.error(`처음 열었을 때: 바닥까지 ${opened}px`);
    if (opened > 2) errors.push(`대화를 처음 열었는데 바닥까지 ${opened}px 남음`);
    for (let round = 0; round < 3; round++) {
      // 사람이 하듯 휠로 올린다.
      await page.locator('.chat-scroll').hover();
      for (let i = 0; i < 8; i++) await page.mouse.wheel(0, -1500);
      await page.waitForTimeout(500);
      await page.locator('.jump').click({ timeout: 5000 });
      await page.waitForTimeout(1200);
      const left = await gap();
      console.error(`jump round ${round}: 바닥까지 ${left}px (scrollHeight ${best.height})`);
      if (left > 2) errors.push(`맨 아래로를 눌렀는데 바닥까지 ${left}px 남음`);
    }
    await shot('jump');
  } else if (step === 'phone') {
    // 휴대폰: 처음 화면 → 식구 하나를 눌러 대화 → 업무 → 매뉴얼 → 편집.
    await open('?time=14');
    await shot('phone-1-first');
    console.error('식구 줄', JSON.stringify(await page.locator('.dock').evaluate((el) => ({ scrollLeft: el.scrollLeft, scrollWidth: el.scrollWidth, width: el.clientWidth, first: el.firstElementChild.getBoundingClientRect().left }))));
    await page.locator('.chip:not(.add)').first().click();
    await page.waitForTimeout(1200);
    await shot('phone-2-chat');
    await page.getByRole('button', { name: '닫기', exact: true }).click();
    await page.waitForTimeout(600);
    await page.getByRole('radio', { name: /업무/ }).click({ force: true });
    await page.waitForTimeout(900);
    await shot('phone-3-board');
    await page.getByRole('radio', { name: '매뉴얼' }).click({ force: true });
    await page.waitForTimeout(1200);
    await shot('phone-4-manuals');
    await page.getByRole('radio', { name: '방' }).click({ force: true });
    await page.waitForTimeout(600);
    await page.locator('.chip:not(.add)').nth(1).click();
    await page.waitForTimeout(600);
    await page.getByRole('button', { name: '편집' }).click();
    await page.waitForTimeout(1200);
    await shot('phone-5-editor');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 0) errors.push(`가로로 ${overflow}px 넘침`);
  } else if (step === 'follow') {
    // 업무 카드에서 「이어서 시키기」를 누르면 그 식구의 대화 입력 칸에 글이 채워지는지 본다(보내지는 않는다).
    await open('?time=14');
    await page.getByRole('radio', { name: /업무/ }).click({ force: true });
    await page.waitForTimeout(900);
    await page.locator('.task').first().click();
    await page.waitForTimeout(700);
    await page.getByRole('button', { name: '이어서 시키기' }).click();
    await page.waitForTimeout(800);
    const filled = await page.locator('.composer .chip-editor').innerText();
    const focused = await page.evaluate(() => document.activeElement?.tagName);
    console.error(`채워진 글: ${JSON.stringify(filled)} / 초점: ${focused}`);
    if (!/^업무 #\d+「.+」에 이어서 $/.test(filled)) errors.push(`입력 칸이 기대와 다름: ${filled}`);
    await shot('follow');
  } else if (step === 'reports') {
    // 업무 보드(팀장 칸) → 넘긴 일이 있는 카드 → 그 카드의 리포트 → 리포트 화면.
    await open('?time=14');
    const go = (name) => page.getByRole('radio', { name }).click({ force: true });
    await go(/업무/);
    await page.waitForTimeout(900);
    await shot('rep-1-board');
    await page.locator('.task', { hasText: '#22' }).first().click();
    await page.waitForTimeout(800);
    await shot('rep-2-detail');
    const links = await page.locator('.report-link').count();
    console.error(`리포트 링크 ${links}개`);
    if (links === 0) errors.push('카드에 리포트 링크가 없음');
    else {
      await page.locator('.report-link').first().click();
      await page.waitForTimeout(1200);
      await shot('rep-3-report');
    }
    await go('리포트');
    await page.waitForTimeout(600);
    if (MOBILE) {
      const back = page.getByRole('button', { name: '목록으로' });
      if (await back.count()) await back.click();
      await page.waitForTimeout(400);
    }
    await shot('rep-4-list');
  } else if (step === 'mouse') {
    // 가운데 단추로 끌면 방이 움직이고, 빈 곳을 왼쪽으로 눌러도 대화 판은 그대로다.
    await open('?time=14');
    const cam = () => page.evaluate(() => window.__world.stats().camera ?? null);
    const before = await page.evaluate(() => JSON.stringify(window.__world.debug?.() ?? null));
    const box = await page.locator('#stage').boundingBox();
    const sx = box.x + 220, sy = box.y + 160;
    const shotA = await page.screenshot({ clip: { x: 0, y: 0, width: 600, height: 400 } });
    await page.mouse.move(sx, sy);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(sx + 160, sy + 90, { steps: 8 });
    await page.mouse.up({ button: 'middle' });
    await page.waitForTimeout(700);
    const shotB = await page.screenshot({ clip: { x: 0, y: 0, width: 600, height: 400 } });
    const moved = !shotA.equals(shotB);
    console.error(`가운데 끌기로 화면이 바뀜: ${moved}, 대화 판 ${await page.locator('.panel').count()}개`);
    if (!moved) errors.push('가운데 단추로 끌어도 화면이 그대로');
    if ((await page.locator('.panel').count()) === 0) errors.push('가운데 끌기로 대화 판이 닫힘');
    await page.mouse.click(sx, sy);
    await page.waitForTimeout(600);
    const after = await page.locator('.panel').count();
    console.error(`빈 곳 왼쪽 클릭 뒤 대화 판 ${after}개`);
    if (after === 0) errors.push('빈 곳을 누르니 대화 판이 닫힘');
    // 업무 화면을 띄운 채 방이 보이는 가장자리(아래 식구 줄 위쪽)를 눌러도 업무 화면은 그대로다(닫기는 「사무실」 탭).
    await page.getByRole('radio', { name: /업무/ }).click({ force: true });
    await page.waitForTimeout(600);
    const sheet = await page.locator('.sheet').boundingBox();
    await page.mouse.click(sheet.x + 30, sheet.y + sheet.height + 12);
    await page.waitForTimeout(600);
    const left = await page.locator('.sheet').count();
    console.error(`업무 화면을 띄운 채 빈 곳 클릭 뒤 판 ${left}개`);
    if (left === 0) errors.push('빈 곳을 누르니 업무 화면이 닫힘');
    await shot('mouse');
  } else if (step === 'delete') {
    // 끝난 카드의 휴지통을 두 번 눌러 지우고, 새로 고쳐도 다시 나오지 않는지 본다(데이터 사본에서만).
    await open('?time=14');
    await page.getByRole('radio', { name: /업무/ }).click({ force: true });
    await page.waitForTimeout(900);
    const wrap = page.locator('.task-wrap:has(.task-delete)').last();
    const id = (await wrap.locator('.task-id').innerText()).trim();
    const before = await page.locator('.task-wrap').count();
    await wrap.hover();
    await wrap.locator('.task-delete').click();
    await page.waitForTimeout(200);
    await shot('delete-1-asking');
    const label = await wrap.locator('.task-delete').innerText();
    await wrap.locator('.task-delete').click();
    await page.waitForTimeout(800);
    const after = await page.locator('.task-wrap').count();
    await page.reload();
    await page.waitForFunction(() => window.__world && window.__world.members().length > 0);
    await page.waitForTimeout(1500);
    await page.getByRole('radio', { name: /업무/ }).click({ force: true });
    await page.waitForTimeout(900);
    const stillThere = await page.locator('.task-id', { hasText: new RegExp(`^${id.replace('#', '#')}$`) }).count();
    console.error(`지운 카드 ${id}: 확인 글 "${label}", 카드 ${before} → ${after}, 새로 고친 뒤 남은 것 ${stillThere}`);
    if (after !== before - 1 || stillThere !== 0) errors.push('카드가 지워지지 않음');
    await shot('delete-2-after');
  } else if (step === 'trash') {
    // 끝난 카드를 지우고 휴지통에서 되살린다(데이터 사본에서만).
    await open('?time=14');
    await page.getByRole('radio', { name: /업무/ }).click({ force: true });
    await page.waitForTimeout(900);
    const wrap = page.locator('.task-wrap:has(.task-delete)').last();
    const id = (await wrap.locator('.task-id').innerText()).trim();
    await wrap.hover();
    await wrap.locator('.task-delete').click();
    await wrap.locator('.task-delete').click();
    await page.waitForTimeout(800);
    await page.getByRole('radio', { name: '휴지통' }).click({ force: true });
    await page.waitForTimeout(900);
    const rows = await page.locator('.trash-row').count();
    const listed = await page.locator('.trash-title', { hasText: id }).count();
    await shot('trash-1-list');
    await page.locator('.trash-row', { hasText: id }).getByRole('button', { name: '복원' }).click();
    await page.waitForTimeout(900);
    const leftRows = await page.locator('.trash-row').count();
    await page.getByRole('radio', { name: '보드' }).click({ force: true });
    await page.waitForTimeout(700);
    const back = await page.locator('.task-id', { hasText: new RegExp(`^${id}$`) }).count();
    console.error(`휴지통: ${id} 지움 → 휴지통 ${rows}줄(그 카드 ${listed}) → 되살린 뒤 ${leftRows}줄, 보드에 다시 ${back}`);
    if (listed !== 1 || leftRows !== rows - 1 || back !== 1) errors.push('휴지통에서 되살리지 못함');
    await shot('trash-2-back');
  } else if (step === 'schedules') {
    // 예약을 만들고(평일 07:30), 요일 고르기로 바꿔 저장하고, 지운다. 보내기는 누르지 않는다(실제 식구에게 가므로).
    await open('?time=14');
    await page.getByRole('radio', { name: /업무/ }).click({ force: true });
    await page.waitForTimeout(700);
    await page.getByRole('radio', { name: /예약/ }).click({ force: true });
    await page.waitForTimeout(700);
    await page.getByRole('button', { name: '새 예약' }).click();
    await page.waitForTimeout(300);
    await page.locator('.schedule-edit input[type=time]').fill('07:30');
    await page.locator('.schedule-edit textarea').fill('어제 커밋을 훑고 오늘 할 일을 정리해 줘. (시험)');
    await shot('sched-1-new');
    await page.getByRole('button', { name: '저장' }).click();
    await page.waitForTimeout(900);
    if (MOBILE) await page.getByRole('button', { name: '목록으로' }).click();
    const made = await page.locator('.schedule-row').count();
    const when = made ? await page.locator('.schedule-when').first().innerText() : '';
    const meta = made ? await page.locator('.schedule-meta').first().innerText() : '';
    await shot('sched-2-saved');
    console.error(`예약: ${made}개, "${when}" / "${meta}"`);
    if (made !== 1 || !when.includes('07:30')) errors.push('예약이 저장되지 않음');
    if (made) {
      await page.locator('.schedule-pick').first().click();
      await page.waitForTimeout(300);
      await page.getByRole('button', { name: '지우기' }).click();
      await page.getByRole('button', { name: '정말 지우기' }).click();
      await page.waitForTimeout(800);
      const left = await page.locator('.schedule-row').count();
      console.error(`지운 뒤 예약 ${left}개`);
      if (left !== 0) errors.push('예약이 지워지지 않음');
    }
  } else if (step === 'usage') {
    await open('?time=14');
    await page.locator('button.usage').click();
    await page.waitForTimeout(1200);
    const bars = await page.locator('.bar-hit').count();
    const rows = await page.locator('.usage-table tbody tr').count();
    console.error(`사용량: 막대 ${bars}개, 식구 ${rows}줄, 합계 ${await page.locator('.stat-value').first().innerText()}`);
    if (bars !== 30) errors.push('사용량 막대가 30개가 아님');
    await page.getByRole('radio', { name: '30일' }).click({ force: true });
    await page.waitForTimeout(300);
    await page.locator('.bar-hit').nth(27).hover();
    await page.waitForTimeout(200);
    await shot('usage');
  } else if (step === 'toast') {
    await open('?time=14');
    await page.evaluate(() => window.__ui.notify({ tone: 'ok', title: '하늘 · 일을 끝냈어요', body: '#12 로그인 화면 고치기', memberId: null, taskId: null }));
    await page.evaluate(() => window.__ui.notify({ tone: 'bad', title: '이서준 · 일이 멈췄어요', body: '#13 배포 스크립트 점검\n실패: 권한이 없어요', memberId: null, taskId: null }));
    await page.waitForTimeout(500);
    const count = await page.locator('.toast').count();
    console.error(`알림 ${count}개, 종 단추 ${await page.locator('.bell').count()}개`);
    if (count !== 2) errors.push('알림이 2개가 아님');
    await shot('toast');
  } else if (step === 'poses') {
    // 쉬는 동안의 동작을 하나씩 고정해 가까이 찍는다.
    for (const rest of (process.env.WEBSHOT_POSES ?? 'watch,chat,stretch,play,read,phone').split(',')) {
      await open(`?time=14&rest=${rest}`);
      await page.evaluate(() => window.__world.focus('alice', 2.6));
      if (rest === 'stretch') {
        // 3.2초에 한 번 뻗으므로 0.8초 간격으로 넷을 찍는다.
        for (let k = 0; k < 4; k++) {
          await page.waitForTimeout(800);
          await shot(`pose-stretch-${k}`);
        }
        continue;
      }
      await page.waitForTimeout(1200);
      await shot(`pose-${rest}`);
    }
  } else if (step === 'closed') {
    await open('?time=22');
    await page.locator('.chat-head').getByRole('button', { name: '닫기', exact: true }).click();
    await page.waitForTimeout(1500);
    await shot('closed');
  }
}
const perf = await page.evaluate(() => {
  const s = window.__world.stats();
  return { quality: s.quality, calibration: s.calibration, activity: s.activity };
});
console.log(JSON.stringify({ perf, errors: errors.slice(0, 8) }));
await browser.close();
