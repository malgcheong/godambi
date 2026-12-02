// 한가할 때와 바쁠 때의 비용 재기: 실제로 그린 프레임 수, 메인 스레드가 바빴던 시간, (선택) Edge 프로세스 CPU.
//   node tools/measure.mjs            네 장면 x 두 화면 크기
// 환경 변수: SHOT_URL(페이지 주소), SHOT_WS(가짜 데몬 주소), MEASURE_SECS(잴 시간, 기본 10), MEASURE_CPU=0(프로세스 CPU 생략)
import { execSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const PAGE = process.env.SHOT_URL ?? 'http://127.0.0.1:5180/';
const WS = process.env.SHOT_WS ?? 'ws://127.0.0.1:47610';
const SECS = Number(process.env.MEASURE_SECS ?? 10);
const WITH_CPU = process.env.MEASURE_CPU !== '0';
const CASES = [
  ['(a) 모두 잠', 'rest'],
  ['(b) 모두 한가함', 'idle'],
  ['(c) 한 명 걷기', 'onewalk'],
  ['(d) 넷이 일함', 'work'],
];
const SIZES = [
  [1280, 860, 1.5],
  [1920, 1290, 1.5],
];

// 이 실행이 띄운 Edge 프로세스들(사용자 폴더 이름으로 찾는다)의 누적 CPU 시간(초).
function cpuSeconds(marker) {
  const script = `$t=0; Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${marker}*' } | ForEach-Object { $t += $_.KernelModeTime + $_.UserModeTime }; $t`;
  const out = execSync(`powershell -NoProfile -Command "${script.replace(/"/g, '\\"')}"`).toString().trim();
  return Number(out) / 1e7;
}

for (const [width, height, scale] of SIZES) {
  const dir = mkdtempSync(join(tmpdir(), 'nh-measure-'));
  const marker = dir.split(/[\/]/).pop();
  const context = await chromium.launchPersistentContext(dir, {
    channel: 'msedge',
    headless: true,
    args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
    viewport: { width, height },
    deviceScaleFactor: scale,
  });
  console.log(`\n== ${width}x${height} @${scale} ==`);
  for (const [label, scenario] of CASES) {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    await page.goto(`${PAGE}?time=14&ws=${encodeURIComponent(`${WS}/?scenario=${scenario}`)}${process.env.SHOT_FX ? `&fx=${process.env.SHOT_FX}` : ''}`);
    await page.waitForFunction(() => window.__world && window.__world.members().length > 0);
    await page.waitForTimeout(7000);
    const busy = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration').value;
    // 그린 프레임 수: 페이지가 세어 주면 그것을, 아니면(예전 판은 rAF 마다 그렸다) rAF 횟수를 쓴다.
    await page.evaluate(() => {
      window.__rafCount = 0;
      const count = () => { window.__rafCount++; window.__rafHandle = requestAnimationFrame(count); };
      if (!(window.__world.stats)) count();
    });
    const frames = () => page.evaluate(() => (window.__world.stats ? window.__world.stats().rendered : window.__rafCount));
    const f0 = await frames();
    const b0 = await busy();
    const c0 = WITH_CPU && scenario === 'rest' ? cpuSeconds(marker) : null;
    const t0 = Date.now();
    await page.waitForTimeout(SECS * 1000);
    const secs = (Date.now() - t0) / 1000;
    const f1 = await frames();
    const b1 = await busy();
    const c1 = c0 !== null ? cpuSeconds(marker) : null;
    const extra = await page.evaluate(() => (window.__world.stats ? JSON.stringify(window.__world.stats()) : ''));
    console.log(
      `${label.padEnd(12)} 그린 프레임 ${((f1 - f0) / secs).toFixed(1)}/s  메인 스레드 ${(((b1 - b0) / secs) * 100).toFixed(1)}%` +
        (c1 !== null ? `  Edge 프로세스 CPU ${(((c1 - c0) / secs) * 100).toFixed(1)}% (한 코어 기준)` : '') +
        (extra ? `  ${extra}` : ''),
    );
    await page.close();
  }
  await context.close();
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* 잠긴 파일은 둔다 */ }
}
