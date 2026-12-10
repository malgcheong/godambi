// 그림 한 장을 하늘 겹과 건물 겹으로 자른다. 밤 그림이면 창 불빛 겹과 창 자리도 뽑는다.
import { createRequire } from 'module';
import fs from 'fs';
const require = createRequire('/Users/sukyungmac/workspace_side/godambi/web/world/');
const { chromium } = require('playwright-core');
const [src, outDir, name, optsJson] = process.argv.slice(2);
const opts = JSON.parse(optsJson);
const b = await chromium.launch({ channel: 'chrome', headless: true });
const p = await b.newPage();
const data = 'data:image/png;base64,' + fs.readFileSync(src).toString('base64');
const result = await p.evaluate(async ({ data, opts }) => {
  const img = new Image();
  img.src = data;
  await img.decode();
  const W = 2048, H = Math.round((2048 * img.height) / img.width);
  const mk = () => { const c = document.createElement('canvas'); c.width = W; c.height = H; return c; };
  const base = mk();
  const bc = base.getContext('2d', { willReadFrequently: true });
  bc.imageSmoothingQuality = 'high';
  bc.drawImage(img, 0, 0, W, H);
  const px = bc.getImageData(0, 0, W, H).data;
  const at = (x, y) => (y * W + x) * 4;
  // 줄마다의 맑은 하늘색: 구름 없는 세로 띠에서 가운데값을 뽑고, 위아래로 다시 가운데값을 낸다.
  const [x0, x1, yh] = opts.clear.map((v, i) => Math.round(i < 2 ? (v * W) / img.width : (v * H) / img.height));
  const raw = [];
  const med = (a) => a.sort((m, n) => m - n)[a.length >> 1];
  for (let y = 0; y < H; y++) {
    const yy = Math.min(y, yh);
    raw.push([0, 1, 2].map((k) => { const a = []; for (let x = x0; x < x1; x++) a.push(px[at(x, yy) + k]); return med(a); }));
  }
  const ref = raw.map((_, y) => [0, 1, 2].map((k) => { const a = []; for (let d = -20; d <= 20; d++) a.push(raw[Math.max(0, Math.min(yh, y + d))][k]); return med(a); }));
  // 아래쪽은 마지막 기울기로 조금 더 잇는다.
  for (let y = yh + 1; y < H; y++) for (let k = 0; k < 3; k++) ref[y][k] = Math.max(0, Math.min(255, ref[yh][k] + ((ref[yh][k] - ref[yh - 60][k]) / 60) * Math.min(y - yh, 80)));
  const isSky = (x, y) => {
    const i = at(x, y), r = px[i], g = px[i + 1], bl = px[i + 2], f = ref[y];
    // 밤: 하늘·구름은 맑은 하늘색보다 어둡지 않다. 그보다 어두운 것(외곽선, 산)이 건물의 시작이다.
    if (opts.dark) return r + g + bl > f[0] + f[1] + f[2] - opts.dark;
    const d = Math.abs(r - f[0]) + Math.abs(g - f[1]) + Math.abs(bl - f[2]);
    if (d < opts.near) return true;
    // 구름: 하늘색보다 밝다(하늘에 흰색·살구색을 섞은 것).
    const m = opts.cloudSlack;
    if (r >= f[0] - m && g >= f[1] - m && bl >= f[2] - m - (opts.warm ?? 0) && bl > opts.minBlue) return true;
    if (opts.day && bl > 195 && r > 125 && g > 160 && bl - r < 115 && bl >= r - 45 && g >= r - 30) return true;
    return false;
  };
  // 세로줄마다 위에서 내려오다 처음 만나는 건물·산 자리.
  const line = new Int32Array(W);
  for (let x = 0; x < W; x++) {
    let y = 0;
    for (; y < H - 2; y++) if (!isSky(x, y) && !isSky(x, y + 1) && (opts.run < 3 || !isSky(x, y + 2))) break;
    line[x] = y;
  }
  // 한두 줄만 깊게 파인 틈은 이웃에 맞춘다(구름으로 잘못 본 흰 벽).
  for (let pass = 0; pass < 2; pass++) {
    const copy = Int32Array.from(line);
    for (let x = 0; x < W; x++) {
      let lo = H;
      for (let d = -opts.gap; d <= opts.gap; d++) { if (d === 0) continue; const v = copy[(x + d + W) % W]; }
      const left = Math.min(...Array.from({ length: opts.gap }, (_, d) => copy[Math.max(0, x - d - 1)]));
      const right = Math.min(...Array.from({ length: opts.gap }, (_, d) => copy[Math.min(W - 1, x + d + 1)]));
      line[x] = Math.min(copy[x], Math.max(left, right));
    }
  }
  // 건물 겹: 선 아래만 남긴다.
  const city = mk(); const cc = city.getContext('2d');
  const cd = cc.createImageData(W, H);
  const sky = mk(); const sc = sky.getContext('2d');
  const sd = sc.createImageData(W, H);
  const lights = mk(); const lc = lights.getContext('2d');
  const ld = lc.createImageData(W, H);
  const warm = new Uint8Array(W * H);
  // 불 켜진 창: 따뜻하고 밝은 점. 가장자리의 옅은 테두리까지 한 칸 넓힌다.
  if (opts.night) {
    const core = new Uint8Array(W * H);
    for (let x = 0; x < W; x++) for (let y = line[x]; y < H; y++) { const i = at(x, y); if (px[i] > 175 && px[i + 1] > 140 && px[i] - px[i + 2] > 38 && px[i + 1] - px[i + 2] > 8) core[y * W + x] = 1; }
    for (let x = 1; x < W - 1; x++) for (let y = Math.max(1, line[x]); y < H - 1; y++) {
      const q = y * W + x, i = q * 4;
      if (core[q] || ((core[q - 1] || core[q + 1] || core[q - W] || core[q + W]) && px[i] - px[i + 2] > 6 && px[i] > 110)) warm[q] = 1;
    }
  }
  const FEATHER = 26;
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) {
      const i = at(x, y);
      const inCity = y >= line[x];
      // 하늘 겹: 선 가까이부터 맑은 하늘색으로 바꾼다(건물에 걸친 구름은 흐리게 끊는다).
      const t = Math.max(0, Math.min(1, (y - (line[x] - FEATHER)) / FEATHER));
      // 선 위로 삐져나온 안테나 끝(하늘보다 어둡거나 붉은 점)은 하늘색으로 지운다.
      const stray = opts.dark && (px[i] + px[i + 1] + px[i + 2] < ref[y][0] + ref[y][1] + ref[y][2] - 20 || px[i] - px[i + 2] > 30 && px[i + 1] < 120);
      for (let k = 0; k < 3; k++) sd.data[i + k] = inCity || stray ? ref[y][k] : px[i + k] * (1 - t) + ref[y][k] * t;
      sd.data[i + 3] = 255;
      if (!inCity) continue;
      const r = px[i], g = px[i + 1], bl = px[i + 2];
      if (warm[y * W + x]) {
        ld.data[i] = r; ld.data[i + 1] = g; ld.data[i + 2] = bl; ld.data[i + 3] = 255;
        cd.data[i] = 34; cd.data[i + 1] = 42; cd.data[i + 2] = 78; cd.data[i + 3] = 255;
      } else {
        cd.data[i] = r; cd.data[i + 1] = g; cd.data[i + 2] = bl; cd.data[i + 3] = y === line[x] ? 150 : 255;
      }
    }
  }
  cc.putImageData(cd, 0, 0); sc.putImageData(sd, 0, 0); lc.putImageData(ld, 0, 0);
  // 불 켜진 창 덩어리.
  const cells = [];
  if (opts.night) {
    const seen = new Uint8Array(W * H);
    for (let s = 0; s < W * H; s++) {
      if (!warm[s] || seen[s]) continue;
      let minX = W, maxX = 0, minY = H, maxY = 0, n = 0;
      const stack = [s]; seen[s] = 1;
      while (stack.length) {
        const q = stack.pop(); const qx = q % W, qy = (q / W) | 0; n++;
        if (qx < minX) minX = qx; if (qx > maxX) maxX = qx; if (qy < minY) minY = qy; if (qy > maxY) maxY = qy;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = qx + dx, ny = qy + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const ni = ny * W + nx;
          if (warm[ni] && !seen[ni]) { seen[ni] = 1; stack.push(ni); }
        }
      }
      if (n >= 6 && maxX - minX < 90 && maxY - minY < 60) cells.push([minX, minY, maxX - minX + 1, maxY - minY + 1]);
    }
  }
  // 확인용: 건물 겹을 분홍 바탕에 얹은 그림.
  const dbg = mk(); const dc = dbg.getContext('2d');
  dc.fillStyle = '#ff00ff'; dc.fillRect(0, 0, W, H); dc.drawImage(city, 0, 0);
  const url = (c, type, q) => c.toDataURL(type, q);
  return { H, cells, sky: url(sky, 'image/webp', 0.9), city: url(city, 'image/webp', 0.92), lights: opts.night ? url(lights, 'image/webp', 0.95) : null, dbg: url(dbg, 'image/jpeg', 0.85), skyDbg: url(sky, 'image/jpeg', 0.85) };
}, { data, opts });
const save = (file, url) => fs.writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'));
save(`${outDir}/${name}-sky.webp`, result.sky);
save(`${outDir}/${name}-city.webp`, result.city);
if (result.lights) { save(`${outDir}/${name}-lights.webp`, result.lights); fs.writeFileSync(`${outDir}/${name}-cells.json`, JSON.stringify(result.cells)); }
save(`${outDir}/dbg-${name}-city.jpg`, result.dbg);
save(`${outDir}/dbg-${name}-sky.jpg`, result.skyDbg);
console.log(name, 'H', result.H, 'cells', result.cells.length);
await b.close();
