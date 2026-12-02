// 떨림과 끊김 재기: 앱에 끼운 크기(약 1380x1260 실제 픽셀, 배율 1.5)에서
// 한 구성원의 머리 화면 좌표와 실제로 그린 프레임 수, 화질 조절 내역, 프레임 하나의 비용을 잰다.
//   node tools/probe.mjs [장면=rest] [시각=22] [fx...]
// 개발 서버(5180)와 가짜 데몬(47610)이 떠 있어야 한다.
import { chromium } from 'playwright-core';

const [scenario = 'rest', time = '22', ...variants] = process.argv.slice(2);
const SECS = Number(process.env.PROBE_SECS ?? 8);
const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const context = await browser.newContext({ viewport: { width: 920, height: 840 }, deviceScaleFactor: 1.5 });

for (const fx of variants.length ? variants : ['']) {
  const page = await context.newPage();
  const ws = encodeURIComponent(`ws://127.0.0.1:47610/?scenario=${scenario}`);
  await page.goto(`http://127.0.0.1:5180/?ws=${ws}&time=${time}&fx=${fx}`);
  await page.waitForFunction(() => window.__world && window.__world.members().length > 0);
  await page.waitForTimeout(8000);

  const result = await page.evaluate(async (secs) => {
    const world = window.__world;
    const id = world.members()[0].id;
    const samples = [];
    const rendered0 = world.stats().rendered;
    const t0 = performance.now();
    await new Promise((resolve) => {
      const tick = (now) => {
        const p = world.probe(id);
        samples.push([now - t0, p.head[0], p.head[1], p.root[0], p.root[1], p.root[2], p.camera[3]]);
        if (now - t0 < secs * 1000) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
    const stats = world.stats();
    const span = (i) => Math.max(...samples.map((s) => s[i])) - Math.min(...samples.map((s) => s[i]));
    // 머리 높이가 방향을 바꾼 횟수 → 초당 왕복 수.
    let turns = 0;
    let dir = 0;
    for (let i = 1; i < samples.length; i++) {
      const d = Math.sign(samples[i][2] - samples[i - 1][2]);
      if (d !== 0 && d !== dir) {
        if (dir !== 0) turns++;
        dir = d;
      }
    }
    // 연속한 두 표본 사이의 가장 큰 움직임(실제 픽셀).
    let jump = 0;
    for (let i = 1; i < samples.length; i++) jump = Math.max(jump, Math.abs(samples[i][2] - samples[i - 1][2]));
    const elapsed = samples.at(-1)[0] / 1000;
    return {
      animation: world.probe(id).animation,
      screenHz: Math.round(samples.length / elapsed),
      renderedPerSec: Math.round(((stats.rendered - rendered0) / elapsed) * 10) / 10,
      activity: stats.activity,
      reason: stats.reason,
      quality: stats.quality,
      governor: stats.governor,
      headXSpanPx: Math.round(span(1) * 1.5 * 100) / 100,
      headYSpanPx: Math.round(span(2) * 1.5 * 100) / 100,
      headYMaxStepPx: Math.round(jump * 1.5 * 100) / 100,
      headYCyclesPerSec: Math.round((turns / 2 / elapsed) * 100) / 100,
      rootSpan: [span(3), span(4), span(5)].map((v) => Math.round(v * 10000) / 10000),
      zoomSpan: span(6),
    };
  }, SECS);
  const cost = await page.evaluate(() => {
    window.__world.bench(8);
    return Math.round(window.__world.bench(40) * 10) / 10;
  });
  const gpu = await page.evaluate(() => window.__world.rendererInfo().gpu);
  console.log(`\n== 장면 ${scenario}, 시각 ${time}, fx=${fx || '(기본)'} ==`);
  console.log(JSON.stringify({ ...result, frameCostMs: cost, gpu }, null, 1));
  await page.close();
}
await browser.close();
