// 주소를 열어 화면을 사진(PNG)으로 찍는다. 「화면 고친 일 보고」 매뉴얼의 도구.
//
//   node shot.mjs <주소> <저장할.png> [--sel <CSS 선택자>] [--width 1280] [--height 800] [--wait 1500]
//
// 지금 폴더(프로젝트)에 playwright 나 playwright-core 가 깔려 있으면 그것으로 찍는다(--sel 로 한 부분만 찍을 수 있다).
// 없으면 깔려 있는 Chrome·Edge 를 창 없이 띄워 화면 전체를 찍는다(--sel 은 쓸 수 없다).
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args.splice(i, 2)[1] : fallback;
};
const sel = opt('sel', '');
const width = Number(opt('width', 1280));
const height = Number(opt('height', 800));
const wait = Number(opt('wait', 1500));
const [target, out] = args;
if (!target || !out) {
  console.error('사용법: node shot.mjs <주소> <저장할.png> [--sel <CSS 선택자>] [--width 1280] [--height 800] [--wait 1500]');
  process.exit(2);
}
// 파일 경로를 주면 file:// 주소로 바꾼다.
const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(target) ? target : 'file://' + path.resolve(target).replace(/\\/g, '/').replace(/^([A-Za-z]:)/, '/$1');
const file = path.resolve(out);
fs.mkdirSync(path.dirname(file), { recursive: true });

function browserPath() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ];
  return candidates.find((p) => p && fs.existsSync(p));
}

function loadPlaywright() {
  const require = createRequire(path.join(process.cwd(), 'package.json'));
  for (const name of ['playwright', 'playwright-core']) {
    try {
      return require(name);
    } catch {}
  }
  return null;
}

const playwright = loadPlaywright();
const exe = browserPath();
if (playwright) {
  let browser;
  try {
    browser = await playwright.chromium.launch({ headless: true });
  } catch {
    if (!exe) {
      console.error('브라우저를 찾지 못했어요. Chrome 이나 Edge 를 깔거나 CHROME_PATH 에 실행 파일 경로를 넣어 주세요.');
      process.exit(1);
    }
    browser = await playwright.chromium.launch({ headless: true, executablePath: exe });
  }
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForTimeout(wait);
  if (sel) {
    const part = page.locator(sel).first();
    if ((await part.count()) === 0) {
      await browser.close();
      console.error(`선택자에 맞는 것이 화면에 없어요: ${sel}`);
      process.exit(1);
    }
    await part.screenshot({ path: file });
  } else {
    await page.screenshot({ path: file });
  }
  await browser.close();
} else {
  if (!exe) {
    console.error('브라우저를 찾지 못했어요. Chrome 이나 Edge 를 깔거나 CHROME_PATH 에 실행 파일 경로를 넣어 주세요.');
    process.exit(1);
  }
  if (sel) console.error('playwright 가 없어 --sel 은 건너뛰고 화면 전체를 찍어요.');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'shot-'));
  const run = spawnSync(exe, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profile}`, `--window-size=${width},${height}`, '--force-device-scale-factor=2',
    `--virtual-time-budget=${Math.max(wait, 1000)}`, `--screenshot=${file}`, url,
  ], { stdio: 'ignore', timeout: 60000 });
  fs.rmSync(profile, { recursive: true, force: true });
  if (run.status !== 0 || !fs.existsSync(file)) {
    console.error('사진을 찍지 못했어요.');
    process.exit(1);
  }
}
console.log(`찍었어요: ${file}`);
