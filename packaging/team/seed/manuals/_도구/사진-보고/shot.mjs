// 주소를 열어 화면을 사진(PNG)으로 찍는다. 「화면 고친 일 보고」 매뉴얼의 도구.
//
//   node shot.mjs <주소> <저장할.png> [--sel <CSS 선택자>] [--width 1280] [--height 800] [--wait 1500]
//
// 지금 폴더(프로젝트)에 playwright 나 playwright-core 가 깔려 있으면 그것으로 찍는다(--sel 로 한 부분만 찍을 수 있다).
// 없으면 깔려 있는 Chrome·Edge 를 창 없이 띄워 화면 전체를 찍는다(--sel 은 쓸 수 없다).
// 그 브라우저 창은 폭이 500 아래로 줄지 않는다. 그보다 좁게(휴대폰 폭 390 등) 찍을 때는 그 폭의 틀 안에 화면을 넣어 찍고 틀만 오려 낸다.
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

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

// 창 없는 브라우저 창이 줄어드는 가장 좁은 폭.
const MIN_WINDOW = 500;

// PNG 의 왼쪽 `keep` 픽셀만 남긴다. 줄마다 왼쪽·위쪽 값만 보고 푸는 형식이라, 오른쪽을 잘라 내는 것은 줄을 줄이기만 하면 된다.
function cropLeft(png, keep) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, tail]);
  };
  let at = 8;
  let header = null;
  const data = [];
  while (at < png.length) {
    const size = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + size);
    if (type === 'IHDR') header = Buffer.from(body);
    if (type === 'IDAT') data.push(body);
    at += 12 + size;
  }
  if (!header) return null;
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const bytes = { 2: 3, 6: 4 }[header[9]];
  // 8비트 RGB·RGBA, 한 번에 그리는 형식만 다룬다(Chrome 이 찍는 사진이 그렇다).
  if (!bytes || header[8] !== 8 || header[12] !== 0 || keep >= width) return null;
  const raw = zlib.inflateSync(Buffer.concat(data));
  const row = 1 + width * bytes;
  const cut = 1 + keep * bytes;
  const rows = [];
  for (let y = 0; y < height; y++) rows.push(raw.subarray(y * row, y * row + cut));
  header.writeUInt32BE(keep, 0);
  return Buffer.concat([png.subarray(0, 8), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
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
  // 창보다 좁은 폭: 그 폭의 틀(iframe)에 화면을 넣은 쪽지를 대신 연다. 틀 안의 화면은 자기 폭이 그 폭인 줄 안다.
  const narrow = width < MIN_WINDOW;
  let open = url;
  if (narrow) {
    const frame = path.join(profile, 'frame.html');
    const src = url.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    fs.writeFileSync(frame, `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#fff;overflow:hidden}iframe{display:block;border:0;width:${width}px;height:${height}px}</style><iframe src="${src}"></iframe>`);
    open = 'file://' + frame.replace(/\\/g, '/').replace(/^([A-Za-z]:)/, '/$1');
  }
  const run = spawnSync(exe, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--allow-file-access-from-files',
    `--user-data-dir=${profile}`, `--window-size=${Math.max(width, MIN_WINDOW)},${height}`, '--force-device-scale-factor=2',
    `--virtual-time-budget=${Math.max(wait, 1000)}`, `--screenshot=${file}`, open,
  ], { stdio: 'ignore', timeout: 60000 });
  fs.rmSync(profile, { recursive: true, force: true });
  if (run.status !== 0 || !fs.existsSync(file)) {
    console.error('사진을 찍지 못했어요.');
    process.exit(1);
  }
  if (narrow) {
    const cropped = cropLeft(fs.readFileSync(file), width * 2);
    if (cropped) fs.writeFileSync(file, cropped);
    else console.error(`사진을 폭 ${width} 으로 오려 내지 못했어요. 오른쪽에 빈 칸이 남아 있어요.`);
  }
}
console.log(`찍었어요: ${file}`);
