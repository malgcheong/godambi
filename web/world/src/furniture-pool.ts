// 수영장에만 있는 것: 레인(출발대와 헤엄치는 자리), 온수탕, 사다리, 킥판 선반, 긴 의자.
// 규칙은 furniture.ts 와 같다: 바닥 한가운데가 원점이고 「앞」은 +z 이다.

import * as THREE from 'three';
import type { BuildCtx, CatalogEntry, LocalRect, LocalSpot } from './furniture';
import { ACCENTS, withGroups } from './furniture';
import { PAL, ball, box, canvasTexture, cyl, mat, put, rbox, torus } from './kit';
import { WATER_Y, rippleTexture } from './pool';
import { SKIN, glintLight, skinTexture } from './skin';
import type { FurnitureDef, PoolFurnitureKind } from './scene-data';

// 그림 질감일 때는 물건도 벽·바닥과 같은 푸른 빛을 받은 색으로 칠하고, 그늘진 면이 잿빛으로 죽지 않게 푸르게 조금 밝힌다.
function tone(color: number, skin: number, rough: number, metal = 0): THREE.MeshStandardMaterial {
  if (!SKIN) return mat(color, { rough, metal });
  const made = new THREE.MeshStandardMaterial({ color: skin, roughness: rough, metalness: metal });
  made.emissive.set(0x8fb0e6);
  made.emissiveIntensity = 0.16;
  return made;
}
const WHITE = tone(PAL.white, 0xf1f5fc, 0.6);
const STEEL = tone(PAL.steel, 0xb9cbe6, 0.3, 0.3);
const WOOD = tone(PAL.woodLight, 0xf0cfa6, 0.8);
const LIP = tone(0xfbf3e4, 0xeaf1fb, 0.6);
const NONE: LocalSpot[] = [];
const LANE_COLORS = [...ACCENTS, 0x9b87c4, 0x5fa39b];

// 레인: 원점은 출발대(물가에서 조금 물러난 바닥 위), +z 가 헤엄쳐 나가는 쪽. size[0] 이 레인 길이다.
// 물가는 z = EDGE 에 있다.
const EDGE = 0.42;
// 반환점: 벽에서 몸 뿌리까지의 거리. 헤엄치는 몸은 뿌리에서 머리까지 가는 쪽으로 0.65 m 쯤 뻗어 있고,
// 레인 끝에서는 그 자리에서 돌아선다. 그래서 양쪽 끝 모두 뿌리가 머리 길이보다 벽에서 멀어야
// 돌아오는 길에 머리가 벽을 넘지 않는다(쟀을 때 유령 접영이 0.64 m 로 가장 길었다).
const TURN_GAP = 0.72;
// 일할 때는 모두 헤엄친다(생각 중에도 멈추지 않는다. 멈췄다 가기를 되풀이하면 어수선하다).
const SWIM = { think: 'swim', type: 'swim', read: 'swim' };

function numberTexture(n: number, color: number): THREE.CanvasTexture {
  return canvasTexture(64, 64, (c, w, h) => {
    c.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
    c.fillRect(0, 0, w, h);
    c.fillStyle = '#ffffff';
    c.font = 'bold 44px sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(String(n), w / 2, h / 2 + 3);
  });
}

function buildStartBlock(def: FurnitureDef, g: THREE.Group): void {
  const n = def.variant ?? 0;
  const color = LANE_COLORS[n % LANE_COLORS.length];
  put(g, cyl(0.07, 0.09, 0.3, 12), STEEL, [0, 0.15, 0]);
  // 물 쪽으로 살짝 기운 발판.
  put(g, rbox(0.5, 0.07, 0.56, 0.025), WHITE, [0, 0.335, 0.02], { rot: [0.14, 0, 0] });
  put(g, rbox(0.42, 0.012, 0.46, 0.005), mat(color, { rough: 0.9 }), [0, 0.373, 0.025], { rot: [0.14, 0, 0], cast: false });
  // 번호판(물 쪽에서 보인다).
  const plate = new THREE.MeshStandardMaterial({ map: numberTexture(n + 1, color), roughness: 0.6 });
  put(g, new THREE.PlaneGeometry(0.24, 0.24), plate, [0, 0.19, 0.105], { cast: false });
  put(g, box(0.26, 0.26, 0.02), WHITE, [0, 0.19, 0.092]);
}

// ---------- 온수탕 ----------
// 수영장처럼 바닥에 파묻은 구불구불한 둥근 탕. 원점은 탕 가운데, 안쪽 테두리는 가로 TUB_RX·세로 TUB_RZ 타원에 물결을 얹은 모양이다.
// 바닥 구멍은 room.ts 가 tubHole 로 낸다. 테두리 돌은 수영장 가장자리 돌과 같은 높이로 바닥에 얹힌다.
const TUB_RX = 1.35;
const TUB_RZ = 1.9;
// 테두리 돌 너비와 높이(수영장 가장자리 돌과 같다), 탕 깊이, 물 높이(수영장 물과 같다).
const TUB_RIM = 0.2;
const TUB_LIP = 0.035;
// 얕게 판다: 앉아 잠긴 몸의 아래쪽(다리)이 탕 바닥에 가려 물 너머로 비치지 않게.
const TUB_DEPTH = 0.3;
const TUB_WATER = WATER_Y;
// 앉는 자리 높이. 앉으면 수영장처럼 물에 가라앉으므로(soak), 수영장 물가 바닥 높이(0)에 두면
// 수영장에서 서 있는 것과 같은 깊이(어깨쯤)로 잠긴다. 바닥과 높이가 같아 드나들 때 뛰어넘지 않는다.
const TUB_SEAT = 0;
// 앉는 자리(가운데에서 본 각도, 도. 0 이 +x, 90 이 +z). 먼저 차는 자리부터 적는다.
// 카메라는 오른쪽 앞(+x+z)에서 비스듬히 내려다본다. 앞의 넷은 탕 뒤쪽 둘레(얼굴이 보인다)에
// 화면 가로로 고르게 흩어 이름표가 겹치지 않게 하고, 남는 둘은 앞쪽에 둔다. 오른쪽(-15~30도)은 벽이 가까워 비운다.
const TUB_SEATS = [135, -120, -60, -165, 45, 90];
const TUB_SAMPLES = 160;

// 안쪽 테두리까지의 배율: 둥근 꽃잎처럼 구불구불하다.
const tubWave = (a: number): number => 1 + 0.12 * Math.sin(3 * a + 0.6) + 0.075 * Math.sin(5 * a + 1.9);
// 각도 a 의 안쪽 테두리에서 k 배 한 점(로컬 [x, z]).
const tubPoint = (a: number, k = 1): [number, number] => [TUB_RX * k * tubWave(a) * Math.cos(a), TUB_RZ * k * tubWave(a) * Math.sin(a)];

// 안쪽 테두리와, 그 바깥으로 TUB_RIM 만큼 밀어 낸 바깥 테두리.
function tubOutlines(): { inner: Array<[number, number]>; outer: Array<[number, number]> } {
  const inner = Array.from({ length: TUB_SAMPLES }, (_, i) => tubPoint((i / TUB_SAMPLES) * Math.PI * 2));
  const outer = inner.map(([x, z], i) => {
    const [px, pz] = inner[(i + TUB_SAMPLES - 1) % TUB_SAMPLES];
    const [nx, nz] = inner[(i + 1) % TUB_SAMPLES];
    // 반시계로 도는 선의 바깥쪽 법선.
    let ox = nz - pz;
    let oz = -(nx - px);
    const len = Math.hypot(ox, oz) || 1;
    ox /= len;
    oz /= len;
    if (ox * x + oz * z < 0) {
      ox = -ox;
      oz = -oz;
    }
    return [x + ox * TUB_RIM, z + oz * TUB_RIM] as [number, number];
  });
  return { inner, outer };
}

// 눕혀 쓰는 모양: [x, z] 를 (x, -z) 로 그린다(rotateX(-90도) 하면 제자리에 온다).
const flatPts = (pts: Array<[number, number]>): THREE.Vector2[] => pts.map(([x, z]) => new THREE.Vector2(x, -z));

function insideOutline(pts: Array<[number, number]>, x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, zi] = pts[i];
    const [xj, zj] = pts[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

// 김은 흰색과 투명도만 필요하다. Canvas 의 반투명 그라데이션을 읽어 오면
// WebKit 에서 RGB 에 잔 색이 섞일 수 있어, 화소를 직접 만들어 색을 일정하게 둔다.
function softDot(): THREE.DataTexture {
  const size = 128;
  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const r = Math.hypot((x + 0.5) / size * 2 - 1, (y + 0.5) / size * 2 - 1);
      const alpha = r < 0.5 ? 1 - r * 1.1 : Math.max(0, (1 - r) * 0.9);
      const i = (y * size + x) * 4;
      pixels[i] = pixels[i + 1] = pixels[i + 2] = 255;
      pixels[i + 3] = Math.round(alpha * 255);
    }
  }
  const texture = new THREE.DataTexture(pixels, size, size);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

function buildHotTub(g: THREE.Group, live: THREE.Group, ctx: BuildCtx): void {
  const { inner, outer } = tubOutlines();
  const ring = new THREE.Shape(flatPts(outer));
  ring.holes.push(new THREE.Path(flatPts([...inner].reverse())));
  // 안벽: 바닥 구멍 안에 박은 청록 타일 벽(바닥 아래로 TUB_DEPTH 만큼).
  const wallGeo = new THREE.ExtrudeGeometry(ring, { depth: TUB_DEPTH, bevelEnabled: false, curveSegments: 4 });
  wallGeo.rotateX(-Math.PI / 2);
  put(g, wallGeo, mat(0x4fb3aa, { rough: 0.45 }), [0, -TUB_DEPTH, 0], { cast: false });
  // 테두리 돌: 수영장 가장자리 돌처럼 바닥에 얇게 얹은 크림색 돌.
  const lipGeo = new THREE.ExtrudeGeometry(ring, { depth: TUB_LIP - 0.02, bevelEnabled: true, bevelThickness: 0.01, bevelSize: 0.012, bevelSegments: 2, curveSegments: 4 });
  lipGeo.rotateX(-Math.PI / 2);
  put(g, lipGeo, LIP, [0, 0.01, 0]);
  // 탕 바닥.
  const floorGeo = new THREE.ShapeGeometry(new THREE.Shape(flatPts(inner)), 1);
  floorGeo.rotateX(-Math.PI / 2);
  // 그림 질감: 수영장 안쪽과 같은 타일 그림을 깐다(도형의 무늬 좌표가 미터라 그대로 되풀이 수가 된다).
  let floorMat = mat(0x86d3cc, { rough: 0.4 });
  if (SKIN) {
    const tiles = skinTexture('basin');
    tiles.repeat.set(1 / 2.4, 1 / 2.4);
    floorMat = new THREE.MeshStandardMaterial({ map: tiles, color: 0xd9fff2, roughness: 0.35 });
  }
  put(g, floorGeo, floorMat, [0, -TUB_DEPTH + 0.002, 0], { cast: false });

  // 물: 수영장 물결 그림을 따뜻한 청록으로 물들인다. 밤에는 안에서 빛난다.
  const ripples = SKIN ? skinTexture('water') : rippleTexture();
  ripples.repeat.set(SKIN ? 1 / 3.2 : 1 / 1.6, SKIN ? 1 / 3.2 : 1 / 1.6);
  const waterMat = new THREE.MeshStandardMaterial({
    map: ripples,
    color: SKIN ? 0xe6fff4 : 0xc8f3e6,
    transparent: true,
    opacity: SKIN ? 0.62 : 0.72,
    roughness: 0.1,
    depthWrite: false,
  });
  waterMat.emissive.set(0x58d0c2);
  waterMat.emissiveMap = ripples;
  waterMat.emissiveIntensity = 0;
  ctx.fixtures.glows.push({ material: waterMat, day: 0.08, night: 0.6 });
  const waterGeo = new THREE.ShapeGeometry(new THREE.Shape(flatPts(inner)), 1);
  waterGeo.rotateX(-Math.PI / 2);
  const water = put(live, waterGeo, waterMat, [0, TUB_WATER, 0], { cast: false });
  water.userData.noAO = true;
  water.renderOrder = 2;
  // 그림 질감: 수영장처럼 물 위에 햇빛 반짝임을 얹는다(밤에는 거의 꺼진다).
  const glints = SKIN ? glintLight() : null;
  if (glints) {
    glints.repeat.set(1 / 2.2, 1 / 2.2);
    const glintMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: glints, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    ctx.fixtures.glows.push({ material: glintMat, day: 1.5, night: 0.2 });
    const shine = put(live, waterGeo, glintMat, [0, TUB_WATER + 0.003, 0], { cast: false, receive: false });
    shine.userData.noAO = true;
    shine.renderOrder = 3;
  }

  // 보글보글: 물 위에 퍼지는 동그란 물결.
  const ringMat = (): THREE.MeshBasicMaterial => new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false });
  const bubbles = [
    [0.1, 0.2],
    [-0.45, -0.5],
    [0.5, -0.75],
    [0.35, 0.85],
  ].map(([x, z], i) => {
    const m = put(live, new THREE.RingGeometry(0.07, 0.1, 24), ringMat(), [x, TUB_WATER + 0.004, z], { rot: [-Math.PI / 2, 0, 0], cast: false });
    m.userData.noAO = true;
    m.renderOrder = 3;
    return { m, ph: i * 0.37 };
  });

  // 김: 물 위로 천천히 피어올라 흩어진다.
  const dot = softDot();
  const steam = Array.from({ length: 9 }, (_, i) => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: dot, color: 0xffffff, transparent: true, opacity: 0, depthWrite: false }));
    s.userData.noAO = true;
    s.renderOrder = 4;
    const [x, z] = tubPoint(i * 2.39, 0.55);
    s.position.set(x, TUB_WATER, z);
    live.add(s);
    return { s, x, z, ph: (i * 0.61) % 1 };
  });

  ctx.fixtures.tickers.push((time) => {
    ripples.offset.set(time * 0.05, Math.sin(time * 0.4) * 0.08);
    glints?.offset.set(-time * 0.02, time * 0.012);
    for (const { m, ph } of bubbles) {
      const u = (time * 0.55 + ph) % 1;
      m.scale.setScalar(1 + u * 2.6);
      (m.material as THREE.MeshBasicMaterial).opacity = 0.55 * (1 - u) * Math.min(1, u * 6);
    }
    for (const { s, x, z, ph } of steam) {
      const u = (time * 0.16 + ph) % 1;
      s.position.set(x + 0.18 * Math.sin(time * 0.5 + ph * 9) * u, TUB_WATER + 0.05 + u * 0.95, z);
      s.scale.setScalar(0.6 + u * 0.9);
      (s.material as THREE.SpriteMaterial).opacity = 0.6 * Math.sin(Math.PI * u);
    }
  });
}

// 바닥에 낼 구멍: 바깥 테두리를 방 좌표로 옮긴 것(room.ts 의 toRoom 과 같은 셈).
export function tubHole(def: FurnitureDef): Array<[number, number]> {
  const rot = ((def.rot ?? 0) * Math.PI) / 180;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  return tubOutlines().outer.map(([x, z]) => [def.at[0] + x * cos + z * sin, def.at[1] - x * sin + z * cos] as [number, number]);
}

// 길 찾기에서 막는 칸: 바깥 테두리를 0.25 m 줄 단위로 잘라 네모로 덮는다.
function tubFootprint(): LocalRect[] {
  const { outer } = tubOutlines();
  const rects: LocalRect[] = [];
  const step = 0.25;
  const xs = outer.map(([x]) => x);
  const zs = outer.map(([, z]) => z);
  for (let z = Math.min(...zs); z < Math.max(...zs); z += step) {
    const mid = z + step / 2;
    let lo = Infinity;
    let hi = -Infinity;
    for (let x = Math.min(...xs); x <= Math.max(...xs); x += 0.05) {
      if (insideOutline(outer, x, mid) || insideOutline(outer, x, z) || insideOutline(outer, x, z + step)) {
        lo = Math.min(lo, x);
        hi = Math.max(hi, x);
      }
    }
    if (hi > lo) rects.push({ x: (lo + hi) / 2, z: mid, w: hi - lo + 0.05, d: step });
  }
  return rects;
}

// 쉬는 자리: 탕 둘레 바깥에 섰다가 넘어 들어가 안쪽 가장자리에 앉아 가운데를 본다.
function tubSpots(): LocalSpot[] {
  return TUB_SEATS.map((deg) => {
    const a = (deg * Math.PI) / 180;
    const [sx, sz] = tubPoint(a, 0.72);
    const [ex, ez] = tubPoint(a, 1);
    const out = Math.hypot(ex, ez) || 1;
    const stand: [number, number] = [ex + (ex / out) * (TUB_RIM + 0.35), ez + (ez / out) * (TUB_RIM + 0.35)];
    const toCenter = (Math.atan2(-sx, -sz) * 180) / Math.PI;
    return {
      kind: 'rest' as const,
      at: stand,
      facing: toCenter,
      seat: { at: [sx, sz] as [number, number], height: TUB_SEAT, facing: toCenter, dangle: false, soak: true },
      act: { think: 'phone', type: 'phone', read: 'phone' },
    };
  });
}

// 사다리: 원점은 물가, +z 가 물 쪽.
function buildLadder(g: THREE.Group): void {
  for (const x of [-0.24, 0.24]) {
    put(g, torus(0.2, 0.024, Math.PI, 14), STEEL, [x, 0.42, 0], { rot: [0, Math.PI / 2, 0] });
    put(g, cyl(0.024, 0.024, 0.42, 8), STEEL, [x, 0.21, -0.2]);
    put(g, cyl(0.024, 0.024, 0.95, 8), STEEL, [x, -0.055, 0.2]);
  }
  for (const y of [-0.16, -0.36]) put(g, rbox(0.46, 0.03, 0.09, 0.01), WHITE, [0, y, 0.2], { cast: false });
}

// 킥판 선반: 낮은 선반에 색색 킥판을 세워 꽂고, 위에 수건을 쌓아 둔다.
function buildBoardRack(g: THREE.Group): void {
  const w = 1.3;
  put(g, rbox(w, 0.05, 0.42, 0.015), WOOD, [0, 0.07, 0]);
  put(g, rbox(w, 0.05, 0.42, 0.015), WOOD, [0, 0.72, 0]);
  for (const x of [-w / 2 + 0.025, w / 2 - 0.025]) put(g, rbox(0.05, 0.72, 0.42, 0.015), WOOD, [x, 0.38, 0]);
  const colors = [0x5b86c9, 0xea8a78, 0xe9b44c, 0x66b383, 0x9b87c4, 0xea8a78, 0x5b86c9];
  colors.forEach((color, i) => {
    put(g, rbox(0.07, 0.5, 0.32, 0.03), mat(color, { rough: 0.85 }), [-0.48 + i * 0.16, 0.35, 0.01], { rot: [0, 0, (i % 2 ? 1 : -1) * 0.05] });
  });
  [0xfdfbf5, 0x7fb8d8, 0xfdfbf5].forEach((color, i) => {
    put(g, rbox(0.42, 0.06, 0.3, 0.025), mat(color, { rough: 1 }), [-0.3, 0.775 + i * 0.06, 0], { cast: false });
  });
  put(g, torus(0.13, 0.045, Math.PI * 2, 14), mat(PAL.mustard, { rough: 0.5 }), [0.32, 0.79, 0], { rot: [Math.PI / 2, 0, 0] });
}

function buildBench(g: THREE.Group): void {
  for (const z of [-0.12, 0, 0.12]) put(g, rbox(1.5, 0.04, 0.1, 0.012), WOOD, [0, 0.4, z]);
  for (const x of [-0.6, 0.6]) {
    put(g, rbox(0.05, 0.38, 0.32, 0.012), WHITE, [x, 0.19, 0]);
  }
  // 걸쳐 둔 수건.
  put(g, rbox(0.3, 0.02, 0.4, 0.008), mat(0x7fb8d8, { rough: 1 }), [0.52, 0.43, 0], { cast: false });
}

// 2층 카페: 왼쪽 벽에서 튀어나온 발코니. 원점은 벽 아래 한가운데, x 는 벽을 따라, +z 가 방 안쪽이다.
// 기둥 없이 벽에서 받친다(아래 출발대 길을 막지 않는다). 앞쪽 끝에 나선 계단이 내려온다.
const LOFT = { len: 5.6, depth: 1.8, y: 2.7, stairR: 0.62, stairZ: 0.66 };
const MINT = 0x6fcfb0;

function signTexture(): THREE.CanvasTexture {
  return canvasTexture(512, 144, (c, w, h) => {
    c.fillStyle = '#fff8ea';
    c.fillRect(0, 0, w, h);
    c.strokeStyle = '#2f8f78';
    c.lineWidth = 8;
    c.strokeRect(8, 8, w - 16, h - 16);
    c.fillStyle = '#2f8f78';
    c.font = '700 74px ui-rounded, "Arial Rounded MT Bold", sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText('POOL CAFE', w / 2, h / 2 + 4);
  });
}

function menuTexture(): THREE.CanvasTexture {
  return canvasTexture(192, 256, (c, w, h) => {
    c.fillStyle = '#2f5a4c';
    c.fillRect(0, 0, w, h);
    c.fillStyle = '#f4ead2';
    c.font = '700 30px sans-serif';
    c.textAlign = 'center';
    c.fillText('MENU', w / 2, 44);
    c.fillStyle = 'rgba(244,234,210,0.85)';
    for (let i = 0; i < 5; i++) {
      c.fillRect(22, 78 + i * 34, 86 + ((i * 37) % 40), 7);
      c.fillRect(w - 52, 78 + i * 34, 30, 7);
    }
  });
}

function buildCafeLoft(g: THREE.Group): void {
  const { len: L, depth: D, y: Y } = LOFT;
  const deck = tone(PAL.wood, 0xe6c79c, 0.8);
  const dark = tone(PAL.woodDark, 0xc79a6c, 0.75);
  const mint = tone(MINT, 0x7fd8bd, 0.7);
  const glass = new THREE.MeshStandardMaterial({ color: 0xdff4ff, roughness: 0.15, transparent: true, opacity: 0.28, depthWrite: false });
  const bulb = new THREE.MeshStandardMaterial({ color: 0xfff0c4, emissive: 0xffd58a, emissiveIntensity: 1.4, roughness: 0.4 });

  // 바닥 판과 흰 테, 벽에서 받치는 버팀대.
  put(g, rbox(L, 0.12, D, 0.02), deck, [0, Y - 0.06, D / 2]);
  put(g, box(L + 0.06, 0.2, 0.05), WHITE, [0, Y - 0.1, D + 0.015]);
  for (const x of [-L / 2 - 0.015, L / 2 + 0.015]) put(g, box(0.05, 0.2, D + 0.04), WHITE, [x, Y - 0.1, D / 2]);
  for (let i = 0; i < 5; i++) {
    const x = -L / 2 + 0.3 + (i * (L - 0.6)) / 4;
    put(g, box(0.08, 1.5, 0.08), WHITE, [x, Y - 0.66, 0.53], { rot: [Math.PI / 4, 0, 0] });
  }

  // 난간: 가는 기둥, 손잡이, 유리. 손잡이를 따라 작은 전구를 단다.
  const railY = Y + 0.95;
  const posts = 7;
  for (let i = 0; i < posts; i++) {
    const x = -L / 2 + 0.03 + (i * (L - 0.06)) / (posts - 1);
    put(g, box(0.045, 0.95, 0.045), WHITE, [x, Y + 0.475, D - 0.03]);
  }
  put(g, rbox(L, 0.05, 0.07, 0.015), dark, [0, railY, D - 0.03]);
  put(g, box(L - 0.1, 0.72, 0.015), glass, [0, Y + 0.48, D - 0.03], { cast: false, receive: false });
  put(g, box(0.045, 0.95, 0.045), WHITE, [L / 2 - 0.03, Y + 0.475, 0.04]);
  put(g, rbox(0.07, 0.05, D, 0.015), dark, [L / 2 - 0.03, railY, D / 2]);
  put(g, box(0.015, 0.72, D - 0.1), glass, [L / 2 - 0.03, Y + 0.48, D / 2], { cast: false, receive: false });
  for (let i = 0; i < 15; i++) put(g, ball(0.038, 10, 8), bulb, [-L / 2 + 0.2 + (i * (L - 0.4)) / 14, railY + 0.07, D - 0.03], { cast: false, receive: false });

  // 카운터(뒤쪽 끝, 벽에 붙여): 나무 몸통, 흰 상판, 커피 기계, 컵, 빵 진열장.
  const cx = L / 2 - 1.15;
  put(g, rbox(1.9, 0.95, 0.55, 0.03), dark, [cx, Y + 0.475, 0.42]);
  for (let i = 0; i < 6; i++) put(g, box(0.02, 0.8, 0.012), deck, [cx - 0.8 + i * 0.32, Y + 0.47, 0.7], { cast: false });
  put(g, rbox(2.0, 0.05, 0.66, 0.02), WHITE, [cx, Y + 0.975, 0.42]);
  put(g, rbox(0.46, 0.36, 0.34, 0.04), STEEL, [cx + 0.55, Y + 1.18, 0.38]);
  put(g, rbox(0.3, 0.07, 0.2, 0.02), mat(PAL.charcoal, { rough: 0.5 }), [cx + 0.55, Y + 1.39, 0.38], { cast: false });
  for (let i = 0; i < 3; i++) put(g, cyl(0.045, 0.036, 0.09, 12), WHITE, [cx + 0.1 + i * 0.11, Y + 1.045, 0.5], { cast: false });
  put(g, rbox(0.56, 0.3, 0.36, 0.03), glass, [cx - 0.55, Y + 1.15, 0.42], { cast: false, receive: false });
  [PAL.mustard, PAL.coral, 0xf3d9a4, PAL.terracotta].forEach((color, i) => {
    put(g, ball(0.06, 10, 8), mat(color, { rough: 0.9 }), [cx - 0.72 + i * 0.115, Y + 1.06, 0.42], { cast: false, scale: [1, 0.7, 1] });
  });

  // 벽: 선반 두 줄에 병과 컵, 메뉴판, 간판, 줄무늬 차양.
  for (const [row, sy] of [Y + 1.55, Y + 1.95].entries()) {
    put(g, box(1.9, 0.04, 0.2), deck, [cx, sy, 0.12], { cast: false });
    for (let i = 0; i < 9; i++) {
      const color = [PAL.teal, PAL.mustard, 0xfdfbf5, PAL.coral, 0x7fb8d8][(i + row * 2) % 5];
      const tall = 0.14 + ((i * 7 + row * 3) % 4) * 0.035;
      put(g, cyl(0.045, 0.045, tall, 10), mat(color, { rough: 0.5 }), [cx - 0.8 + i * 0.2, sy + 0.02 + tall / 2, 0.12], { cast: false });
    }
  }
  const awnY = Y + 2.28;
  for (let i = 0; i < 10; i++) {
    put(g, box(0.22, 0.03, 1.0), i % 2 ? WHITE : mint, [cx - 0.99 + i * 0.22, awnY - 0.2, 0.47], { rot: [0.42, 0, 0] });
    put(g, box(0.22, 0.14, 0.02), i % 2 ? WHITE : mint, [cx - 0.99 + i * 0.22, awnY - 0.47, 0.93], { cast: false });
  }
  const menu = new THREE.MeshStandardMaterial({ map: menuTexture(), roughness: 0.9 });
  put(g, box(0.62, 0.84, 0.03), dark, [cx - 1.45, Y + 1.45, 0.03], { cast: false });
  put(g, new THREE.PlaneGeometry(0.54, 0.76), menu, [cx - 1.45, Y + 1.45, 0.05], { cast: false });
  const sign = new THREE.MeshStandardMaterial({ map: signTexture(), roughness: 0.8 });
  put(g, new THREE.PlaneGeometry(1.9, 0.53), sign, [-1.35, Y + 1.72, 0.03], { cast: false });

  // 둥근 테이블 둘과 색색 의자, 컵.
  const seats = [PAL.coral, PAL.mustard, MINT, 0x7fb8d8];
  [-2.05, -0.55].forEach((tx, t) => {
    const tz = 1.02;
    put(g, cyl(0.34, 0.34, 0.04, 24), WHITE, [tx, Y + 0.72, tz]);
    put(g, cyl(0.03, 0.03, 0.7, 8), STEEL, [tx, Y + 0.35, tz]);
    put(g, cyl(0.18, 0.2, 0.03, 16), STEEL, [tx, Y + 0.015, tz], { cast: false });
    put(g, cyl(0.045, 0.036, 0.09, 12), mat(seats[t], { rough: 0.5 }), [tx - 0.1, Y + 0.785, tz + 0.05], { cast: false });
    put(g, cyl(0.045, 0.036, 0.09, 12), WHITE, [tx + 0.13, Y + 0.785, tz - 0.08], { cast: false });
    [-1, 1].forEach((side, k) => {
      const sx = tx + side * 0.52;
      put(g, cyl(0.17, 0.17, 0.06, 18), mat(seats[(t * 2 + k) % 4], { rough: 0.8 }), [sx, Y + 0.46, tz + side * 0.12]);
      put(g, cyl(0.025, 0.025, 0.44, 8), STEEL, [sx, Y + 0.22, tz + side * 0.12], { cast: false });
    });
  });
  // 화분.
  put(g, cyl(0.15, 0.11, 0.26, 14), mat(PAL.terracotta, { rough: 0.9 }), [-L / 2 + 0.28, Y + 0.13, 1.5]);
  for (const [dx, dy, r] of [[0, 0.5, 0.2], [0.12, 0.38, 0.15], [-0.11, 0.4, 0.14]] as const) put(g, ball(r, 10, 8), mat(PAL.leaf, { rough: 0.9 }), [-L / 2 + 0.28 + dx, Y + dy, 1.5]);

  // 나선 계단(앞쪽 끝): 가운데 기둥을 돌아 발코니 끝으로 올라선다.
  const sx = -L / 2 - LOFT.stairR - 0.02;
  const sz = LOFT.stairZ;
  const steps = 13;
  put(g, cyl(0.05, 0.05, Y + 1.0, 10), STEEL, [sx, (Y + 1.0) / 2, sz]);
  put(g, ball(0.07, 10, 8), STEEL, [sx, Y + 1.0, sz], { cast: false });
  for (let i = 0; i < steps; i++) {
    const a = ((i - (steps - 1)) * (Math.PI * 1.7)) / (steps - 1);
    const y = (Y * (i + 1)) / steps;
    const r = LOFT.stairR / 2 + 0.03;
    put(g, box(LOFT.stairR, 0.04, 0.27), deck, [sx + Math.cos(a) * r, y - 0.02, sz - Math.sin(a) * r], { rot: [0, a, 0] });
    const px = sx + Math.cos(a) * (LOFT.stairR - 0.02);
    const pz = sz - Math.sin(a) * (LOFT.stairR - 0.02);
    put(g, cyl(0.012, 0.012, 0.85, 6), WHITE, [px, y + 0.42, pz], { cast: false });
    put(g, ball(0.03, 8, 6), dark, [px, y + 0.86, pz], { cast: false });
  }
}

// 선베드: 흰 틀에 민트 방석, 머리 쪽(+z)이 비스듬히 선다. 발치에 말아 둔 수건.
function buildSunbed(g: THREE.Group): void {
  const cushion = tone(MINT, 0x7fd8bd, 0.9);
  put(g, rbox(0.62, 0.05, 1.25, 0.015), WHITE, [0, 0.26, -0.3]);
  put(g, rbox(0.56, 0.07, 1.2, 0.03), cushion, [0, 0.32, -0.3], { cast: false });
  put(g, rbox(0.62, 0.05, 0.7, 0.015), WHITE, [0, 0.45, 0.6], { rot: [-0.62, 0, 0] });
  put(g, rbox(0.56, 0.07, 0.66, 0.03), cushion, [0, 0.5, 0.57], { rot: [-0.62, 0, 0], cast: false });
  for (const x of [-0.27, 0.27]) for (const z of [-0.82, 0.2, 0.78]) put(g, box(0.04, 0.26, 0.04), WHITE, [x, 0.13, z], { cast: false });
  put(g, cyl(0.07, 0.07, 0.4, 12), mat(0xfdfbf5, { rough: 1 }), [0, 0.42, -0.72], { rot: [0, 0, Math.PI / 2], cast: false });
}

// 레인의 헤엄 자리: 물가 벽 앞 반환점에서 반대쪽 벽 앞 반환점까지. 오른쪽으로 붙어 가서 마주 오는 이와 엇갈린다.
const LANE_SIDE = -0.2;
function laneSpots(def: FurnitureDef): LocalSpot[] {
  const length = def.size?.[0] ?? 8;
  return [{ kind: 'desk', at: [LANE_SIDE, EDGE + TURN_GAP], facing: 0, act: SWIM, lap: length - TURN_GAP * 2 }];
}

// 출발대가 있는 쪽 레인: 출발대 뒤에 섰다가 올라가 뛰어든다(sim.ts 의 lapState).
// 2번 레인(variant 1)은 출발만 되풀이해 연습하고, 나머지는 뛰어든 뒤 개인혼영을 한다.
// 거리는 서는 곳에서 잰 [옆, 앞]. 출발대 가운데는 앞으로 STAND 만큼, 물가는 STAND + EDGE.
const STAND = 0.55;
function startLaneSpots(def: FurnitureDef): LocalSpot[] {
  const length = def.size?.[0] ?? 8;
  return [
    {
      kind: 'desk',
      at: [0, -STAND],
      facing: 0,
      act: SWIM,
      lap: length - TURN_GAP * 2,
      start: {
        drill: (def.variant ?? 0) === 1,
        block: STAND - 0.02,
        // 물가에서 1 m 쯤 날아가 들어간다.
        entry: STAND + EDGE + 1.0,
        origin: [LANE_SIDE, STAND + EDGE + TURN_GAP],
        // 출발대 옆, 물가에서 조금 물러난 바닥.
        out: [-0.52, STAND + EDGE - 0.18],
      },
    },
  ];
}

export const POOL_CATALOG: Record<PoolFurnitureKind, CatalogEntry> = {
  swimLane: {
    footprint: () => [{ x: 0, z: 0, w: 0.5, d: 0.5 }],
    spots: startLaneSpots,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildStartBlock(def, g)),
  },
  // 같은 레인의 반대쪽 끝에서 마주 오는 자리. 출발대는 없다(자리만 있다).
  swimLaneFar: {
    footprint: () => [],
    spots: laneSpots,
    build: () => undefined,
  },
  hotTub: {
    footprint: tubFootprint,
    spots: tubSpots,
    build: (def, ctx) => withGroups(def, ctx, (g, live) => buildHotTub(g, live, ctx)),
  },
  poolLadder: {
    footprint: () => [{ x: 0, z: -0.2, w: 0.6, d: 0.12 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildLadder(g)),
  },
  boardRack: {
    footprint: () => [{ x: 0, z: 0, w: 1.3, d: 0.42 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildBoardRack(g)),
  },
  bench: {
    footprint: () => [{ x: 0, z: 0, w: 1.5, d: 0.36 }],
    spots: () =>
      [-0.36, 0.36].map((x) => ({
        kind: 'rest' as const,
        at: [x, 0.6] as [number, number],
        facing: 0,
        seat: { at: [x, 0.02] as [number, number], height: 0.42, facing: 0, dangle: true },
      })),
    build: (def, ctx) => withGroups(def, ctx, (g) => buildBench(g)),
  },
  cafeLoft: {
    // 바닥을 막는 것은 나선 계단뿐이다.
    footprint: () => [{ x: -LOFT.len / 2 - LOFT.stairR - 0.02, z: LOFT.stairZ, w: LOFT.stairR * 2, d: LOFT.stairR * 2 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildCafeLoft(g)),
  },
  sunbed: {
    footprint: () => [{ x: 0, z: 0, w: 0.62, d: 1.8 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildSunbed(g)),
  },
};
