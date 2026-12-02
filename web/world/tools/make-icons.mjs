// 고담비 로고와 앱 아이콘을 한 곳에서 만든다.
//   node tools/make-icons.mjs [미리보기 PNG 경로]
// 그림 원본은 assets/brand/godambi-logo-sheet.png(청우가 준 로고 정리판)이다. 그림을 바꿀 때는 그 파일과 CROP 만 고치고 다시 돌린다.
// 만드는 파일:
//   assets/logo.svg            둥근 네모(모서리 투명) — README·배포 묶음
//   assets/logo-full.svg       꽉 찬 네모 — 다른 곳에서 모양을 씌울 때
//   assets/app.ico             Windows 실행 파일·작업 표시줄(16~256). 32 이하는 단순한 그림
//   web/world/public/icon.svg  브라우저 탭(favicon)
//   web/world/public/apple-touch-icon.png  iOS 홈 화면 180. 꽉 찬 네모·불투명(iOS 가 모서리를 깎는다)
//   web/world/public/icon-192.png, icon-512.png  웹 앱 아이콘(any)
//   web/world/public/icon-maskable-512.png       안드로이드 등 모양 씌우는 아이콘. 그림을 안전 영역(가운데 80%) 안으로 줄인다
//   packaging/macos/AppIcon.png  macOS 앱 아이콘 1024. Apple 격자대로 824 둥근 네모를 가운데 두고 둘레는 투명, 옅은 그림자.
//                                packaging/macos/make-app.sh 가 이것으로 .icns 를 만든다
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(web, '..', '..');
const preview = process.argv[2];

// 원본(청우가 준 그림):
//   assets/brand/godambi-app-icon.png   노랑 앱 아이콘 한 장(1254px). 큰 아이콘(48px 이상·홈 화면·README)에 쓴다.
//   assets/brand/godambi-logo-sheet.png 로고 정리판(1448x1086). 트레이 아이콘의 얼굴만 잘라 작은 아이콘(32px 이하·탭·원형)에 쓴다.
// 그림의 아이콘은 모서리가 둥글고 바깥이 바탕색이라, 모서리 안쪽만 둥글게 잘라 같은 노랑 위에 얹어 꽉 찬 네모를 만든다.
// 그림을 바꿀 때는 파일과 CROP 만 고치고 다시 돌린다.
const CROP = {
  // 파일, x, y, 너비, 높이(원본 픽셀), 원본 모서리 반지름, 모서리를 메울 노랑(아이콘 가장자리 색)
  app: { file: 'assets/brand/godambi-app-icon.png', x: 41, y: 40, w: 1168, h: 1171, r: 215, fill: '#fecb0d', inset: 6 },
  face: { file: 'assets/brand/godambi-logo-sheet.png', x: 884, y: 769, w: 143, h: 139, r: 26, fill: '#fdd33a', inset: 3 },
};

const browser = await chromium.launch();
const page = await browser.newPage();
// 잘라 낸 아이콘을 꽉 찬 네모(기본 512) 그림(data URL)으로 만든다.
const master = (crop, S = 512) =>
  page.evaluate(
    async ([src, c, S]) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const inset = c.inset; // 아이콘 가장자리의 옅은 그림자를 뺀다
      const sx = c.x + inset, sy = c.y + inset, sw = c.w - inset * 2, sh = c.h - inset * 2;
      const k = S / Math.min(sw, sh);
      const dw = sw * k, dh = sh * k, dx = (S - dw) / 2, dy = (S - dh) / 2;
      const canvas = new OffscreenCanvas(S, S);
      const g = canvas.getContext('2d');
      g.fillStyle = c.fill;
      g.fillRect(0, 0, S, S);
      g.save();
      g.beginPath();
      g.roundRect(dx, dy, dw, dh, (c.r + 2) * k);
      g.clip();
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
      g.restore();
      // 꽉 찬 네모라 투명이 필요 없다. SVG 에 넣을 때 가볍게 JPEG 로 담는다.
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.93 });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let bin = '';
      for (const b of bytes) bin += String.fromCharCode(b);
      return `data:image/jpeg;base64,${btoa(bin)}`;
    },
    [`data:image/png;base64,${readFileSync(join(repo, crop.file)).toString('base64')}`, crop, S],
  );
const APP = await master(CROP.app);
const FACE = await master(CROP.face);

const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${body}</svg>`;
const pic = (href, x = 0, y = 0, s = 512) => `<image href="${href}" x="${x}" y="${y}" width="${s}" height="${s}"/>`;
// 둥근 네모: iOS·macOS 아이콘처럼 모서리를 22% 깎고 가장자리에 16 여백.
const roundedOf = (href) => svg(`<defs><clipPath id="r"><rect x="16" y="16" width="480" height="480" rx="108"/></clipPath></defs><g clip-path="url(#r)">${pic(href, 16, 16, 480)}</g>`);
const rounded = () => roundedOf(APP);
const full = () => svg(pic(APP));
// 모양 씌우는 아이콘은 원 안(가운데 80%)만 보장된다. 팔이 잘리지 않게 얼굴 그림을 쓴다(얼굴은 가운데 80% 원 안에 든다).
const maskable = () => svg(pic(FACE));
// 작은 크기는 얼굴만, 여백 없이 꽉 채운다(16px 에서 1px 도 아깝다).
const tiny = () => svg(`<defs><clipPath id="t"><rect width="512" height="512" rx="96"/></clipPath></defs><g clip-path="url(#t)">${pic(FACE)}</g>`);

writeFileSync(join(repo, 'assets/logo.svg'), rounded());
writeFileSync(join(repo, 'assets/logo-full.svg'), full());
// 브라우저 탭은 16~32px 로 보여서 얼굴 그림을 쓴다.
writeFileSync(join(web, 'public/icon.svg'), tiny());

async function png(markup, size, { opaque = false } = {}) {
  await page.setViewportSize({ width: size, height: size });
  const url = `data:image/svg+xml;base64,${Buffer.from(markup).toString('base64')}`;
  await page.setContent(`<html><body style="margin:0;background:${opaque ? '#fff' : 'transparent'}"><img src="${url}" width="${size}" height="${size}" style="display:block"></body></html>`);
  await page.waitForFunction(() => document.images[0].complete);
  return page.screenshot({ omitBackground: !opaque, type: 'png' });
}

writeFileSync(join(web, 'public/apple-touch-icon.png'), await png(full(), 180, { opaque: true }));
writeFileSync(join(web, 'public/icon-192.png'), await png(full(), 192, { opaque: true }));
writeFileSync(join(web, 'public/icon-512.png'), await png(full(), 512, { opaque: true }));
writeFileSync(join(web, 'public/icon-maskable-512.png'), await png(maskable(), 512, { opaque: true }));

// macOS 앱 아이콘: 1024 바탕 가운데 824 둥근 네모(반지름 185), 아래로 옅은 그림자. 둘레는 투명.
const MAC = await master(CROP.app, 824);
const macIcon = await page.evaluate(async (src) => {
  const img = new Image();
  img.src = src;
  await img.decode();
  const canvas = new OffscreenCanvas(1024, 1024);
  const g = canvas.getContext('2d');
  const shape = () => {
    g.beginPath();
    g.roundRect(100, 100, 824, 824, 185);
  };
  g.save();
  g.shadowColor = 'rgba(0, 0, 0, 0.28)';
  g.shadowBlur = 24;
  g.shadowOffsetY = 10;
  shape();
  g.fillStyle = '#fecb0d';
  g.fill();
  g.restore();
  shape();
  g.clip();
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, 100, 100, 824, 824);
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return [...new Uint8Array(await blob.arrayBuffer())];
}, MAC);
writeFileSync(join(repo, 'packaging/macos/AppIcon.png'), Buffer.from(macIcon));

// ICO: 크기마다 PNG 를 그대로 담는다(Vista 이후 Windows 가 읽는다).
const icoSizes = [16, 24, 32, 48, 64, 128, 256];
const images = [];
for (const s of icoSizes) images.push(await png(s <= 32 ? tiny() : rounded(), s));
const head = Buffer.alloc(6 + 16 * images.length);
head.writeUInt16LE(0, 0);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(images.length, 4);
let offset = head.length;
images.forEach((img, i) => {
  const s = icoSizes[i];
  const at = 6 + 16 * i;
  head.writeUInt8(s >= 256 ? 0 : s, at);
  head.writeUInt8(s >= 256 ? 0 : s, at + 1);
  head.writeUInt16LE(1, at + 4);
  head.writeUInt16LE(32, at + 6);
  head.writeUInt32LE(img.length, at + 8);
  head.writeUInt32LE(offset, at + 12);
  offset += img.length;
});
writeFileSync(join(repo, 'assets/app.ico'), Buffer.concat([head, ...images]));

if (preview) {
  // 실제로 보이는 모습: iOS 홈 화면(모서리 깎기 + 이름), Windows 작업 표시줄(밝게·어둡게), 원 모양 마스크, 작은 크기.
  const b64 = (m) => `data:image/svg+xml;base64,${Buffer.from(m).toString('base64')}`;
  const tile = (bg, fg, label) => `<div style="background:${bg};padding:22px 26px;border-radius:18px;display:flex;flex-direction:column;align-items:center;gap:8px">
      <img src="${b64(full())}" width="120" style="border-radius:27px">
      <span style="color:${fg};font:600 15px -apple-system,sans-serif">${label}</span></div>`;
  const bar = (bg) => `<div style="background:${bg};padding:10px 18px;border-radius:10px;display:flex;gap:18px;align-items:center">
      ${[16, 24, 32, 48].map((s) => `<img src="${b64(s <= 32 ? tiny() : rounded())}" width="${s}" height="${s}">`).join('')}</div>`;
  await page.setViewportSize({ width: 900, height: 560 });
  await page.setContent(`<html><body style="margin:0;padding:24px;background:#eee;font:14px sans-serif;display:flex;flex-wrap:wrap;gap:20px;align-items:flex-start">
    ${tile('linear-gradient(#5b6fd6,#c26fb6)', '#fff', '고담비')}
    ${tile('#1c1c1e', '#fff', 'Go Dambi')}
    <div style="display:flex;flex-direction:column;gap:12px">${bar('#f3f3f3')}${bar('#202020')}</div>
    <img src="${b64(maskable())}" width="140" style="border-radius:50%">
    <img src="${b64(rounded())}" width="260">
  </body></html>`);
  await page.waitForTimeout(300);
  writeFileSync(preview, await page.screenshot({ type: 'png' }));
}
await browser.close();
