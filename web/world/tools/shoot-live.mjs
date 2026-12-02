// 떠 있는 데몬이 내주는 월드를 그대로 열어 한 장 찍는다. 실제 데몬과 맞물리는지 확인할 때 쓴다.
// 사용: node tools/shoot-live.mjs <주소> <저장 경로> [대기 ms]
import { chromium } from 'playwright-core';

const [url, out, wait = '4000'] = process.argv.slice(2);
if (!url || !out) {
  console.error('사용: node tools/shoot-live.mjs <주소> <저장 경로> [대기 ms]');
  process.exit(1);
}

const browser = await chromium.launch({
  channel: 'msedge',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1.5 });
const problems = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') problems.push(msg.text());
});
page.on('pageerror', (error) => problems.push(String(error)));
await page.goto(url);
await page.waitForTimeout(Number(wait));
await page.screenshot({ path: out });
await browser.close();
console.log('저장:', out);
if (problems.length) console.log('페이지 오류:\n' + problems.join('\n'));
