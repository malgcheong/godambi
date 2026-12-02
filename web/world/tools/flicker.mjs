// 가만히 있는 장면에서 무엇이 떨려 보이는지 찾기: 캐릭터 둘레를 짧은 간격으로 여러 장 찍어
// 장면 사이의 차이를 숫자와 그림으로 남긴다.
//   node tools/flicker.mjs <출력 폴더> [장면=rest] [시각=22] [fx]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const [out, scenario = 'rest', time = '22', fx = ''] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const page = await (await browser.newContext({ viewport: { width: 920, height: 840 }, deviceScaleFactor: 1.5 })).newPage();
const ws = encodeURIComponent(`ws://127.0.0.1:47610/?scenario=${scenario}`);
await page.goto(`http://127.0.0.1:5180/?ws=${ws}&time=${time}&fx=${fx}`);
await page.waitForFunction(() => window.__world && window.__world.members().length > 0);
await page.waitForTimeout(8000);
const head = await page.evaluate(() => {
  const world = window.__world;
  const id = world.members()[0].id;
  world.select(id);
  return world.probe(id).head;
});
await page.waitForTimeout(1500);
const clip = { x: Math.max(0, head[0] - 110), y: Math.max(0, head[1] - 70), width: 220, height: 220 };
const shots = [];
for (let i = 0; i < 16; i++) {
  shots.push(await page.screenshot({ clip }));
  await page.waitForTimeout(110);
}
shots.forEach((buffer, i) => writeFileSync(join(out, `f${String(i).padStart(2, '0')}.png`), buffer));
console.log(JSON.stringify({ clip, count: shots.length, stats: await page.evaluate(() => window.__world.stats()) }));
await browser.close();
