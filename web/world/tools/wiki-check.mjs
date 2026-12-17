// 노트의 위키 탭 확인: 이미 떠 있는 데몬 주소를 받아 위키를 열고, 다른 장으로 가는 링크를 눌러 본다.
//   node tools/wiki-check.mjs <데몬 화면 주소> <출력 폴더>
// 위키가 하나 이상 있는 데이터 폴더로 띄운 데몬이어야 한다(운영 데몬 말고 시험 포트).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const [url, out] = process.argv.slice(2);
if (!url || !out) throw new Error('사용: node tools/wiki-check.mjs <데몬 화면 주소> <출력 폴더>');
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let failed = false;
try {
  for (const [name, viewport] of [['wide', { width: 1400, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    const page = await (await browser.newContext({ viewport, hasTouch: name === 'phone' })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(url);
    await wait(4000);
    await page.screenshot({ path: join(out, `${name}-0-first.png`) });
    await page.getByRole('radio', { name: '노트' }).click();
    await wait(1200);
    await page.getByRole('radio', { name: '위키' }).click();
    await wait(1500);
    const rows = await page.locator('.wiki-group .manual-row').allInnerTexts();
    const title = await page.locator('.wiki-read h1').first().innerText().catch(() => '');
    await page.screenshot({ path: join(out, `${name}-1-index.png`) });
    await page.locator('.wiki-read .page-link').first().click();
    await wait(1200);
    const next = await page.locator('.wiki-read h1').first().innerText().catch(() => '');
    const wide = await page.locator('.wiki-read').evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    await page.screenshot({ path: join(out, `${name}-2-page.png`) });
    console.log(`${name}: 장 ${JSON.stringify(rows)}, 첫 장 「${title}」 → 링크 뒤 「${next}」, 옆으로 넘침 ${wide}${errors.length ? `, 오류 ${errors.join(' | ')}` : ''}`);
    if (rows.length < 2 || !title || !next || next === title || errors.length) failed = true;
    await page.close();
  }
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
