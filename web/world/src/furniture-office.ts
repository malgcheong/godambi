// 사무실에만 있는 가구와 벽에 거는 것: 모니터 책상과 바퀴 의자, 푹신한 등받이 없는 의자, 커피 바, 서랍장,
// 화이트보드, 출입문, 메모판. 규칙은 furniture.ts 와 같다: 바닥 한가운데가 원점이고 「앞」은 +z 이다.

import * as THREE from 'three';
import type { BuildCtx, CatalogEntry, LocalSpot } from './furniture';
import { ACCENTS, withGroups } from './furniture';
import { DEG, PAL, ball, box, canvasTexture, cyl, facet, glowMat, lathe, mat, put, rbox, seeded, torus } from './kit';
import type { FurnitureDef, OfficeFurnitureKind, OfficeWallItemKind, WallItemDef } from './scene-data';
import { DeskScreen } from './screen';

const WOOD = mat(PAL.wood);
const WOOD_LIGHT = mat(PAL.woodLight);
const WHITE = mat(PAL.white, { rough: 0.6 });
const CHARCOAL = mat(PAL.charcoal, { rough: 0.55 });
const STEEL = mat(PAL.steel, { rough: 0.45, metal: 0.2 });
const DESK_TOP = mat(0xf5efe4, { rough: 0.6 });
const DESK_EDGE = mat(PAL.woodLight, { rough: 0.7 });
const LEG = mat(0x5a5f6b, { rough: 0.5, metal: 0.15 });
const CHAIR = mat(0x4f5a70, { rough: 0.9 });
const CHAIR_DARK = mat(0x3a3f4a, { rough: 0.6 });
const NONE: LocalSpot[] = [];

// 책상 번호별 강조색. 앞 넷은 집 책상과 같고, 뒤로 갈수록 다른 색을 섞는다.
const OFFICE_ACCENTS = [...ACCENTS, 0x9b87c4, 0x5fa39b, 0xd98a72, 0x7d99be, 0xc9a24c, 0x8fb08a];

// 책상 높이와 의자 방석 윗면 높이. 앉는 자리(seat.height)는 방석 윗면이다.
const TOP = 0.66;
const SEAT_TOP = 0.45;
// 책상 기준 좌표에서 의자가 놓이는 곳(+z 가 앉는 쪽).
const CHAIR_Z = 0.7;

function pastel(color: number, amount: number): number {
  return new THREE.Color(color).lerp(new THREE.Color(0xffffff), amount).getHex();
}

function mug(parent: THREE.Object3D, x: number, y: number, z: number, color: number): void {
  const material = mat(color, { rough: 0.5 });
  put(parent, cyl(0.045, 0.038, 0.085, 14), material, [x, y + 0.043, z]);
  put(parent, torus(0.026, 0.008, Math.PI, 8), material, [x + 0.047, y + 0.043, z], { rot: [0, 0, -Math.PI / 2], cast: false });
  put(parent, cyl(0.038, 0.038, 0.004, 14), mat(0x7a4b32, { rough: 0.3 }), [x, y + 0.081, z], { cast: false });
}

// 작은 화분(책상, 선반 위 소품). 흙 윗면 높이를 돌려준다.
function smallPot(parent: THREE.Object3D, x: number, y: number, z: number, color: number): number {
  const profile: Array<[number, number]> = [
    [0, 0],
    [0.045, 0],
    [0.06, 0.08],
    [0.066, 0.08],
    [0.066, 0.095],
    [0, 0.095],
  ];
  put(parent, lathe('office-pot-s', profile, 14), mat(color, { rough: 0.9 }), [x, y, z]);
  return y + 0.095;
}

function sprout(parent: THREE.Object3D, x: number, y: number, z: number, potColor: number): void {
  const top = smallPot(parent, x, y, z, potColor);
  const leafMat = mat(PAL.leaf, { rough: 0.9, flat: true });
  const leafLight = mat(PAL.leafLight, { rough: 0.9, flat: true });
  for (let i = 0; i < 5; i++) {
    const a = i * 1.26;
    put(parent, facet(1, 1), i % 2 ? leafMat : leafLight, [x + Math.sin(a) * 0.03, top + 0.035, z + Math.cos(a) * 0.03], { scale: [0.042, 0.03, 0.042] });
  }
  put(parent, facet(1, 1), leafLight, [x, top + 0.07, z], { scale: [0.036, 0.034, 0.036] });
}

function paperStack(parent: THREE.Object3D, x: number, y: number, z: number, seed: number): void {
  const random = seeded(seed);
  let top = y;
  for (let i = 0; i < 3; i++) {
    const h = 0.03 + random() * 0.015;
    const color = PAL.books[Math.floor(random() * PAL.books.length)];
    put(parent, box(0.22 + random() * 0.05, h, 0.16 + random() * 0.03), mat(color, { rough: 0.9 }), [x, top + h / 2, z], {
      rot: [0, (random() - 0.5) * 0.5, 0],
      cast: false,
    });
    top += h;
  }
}

// 바퀴 달린 사무용 의자. 앉는 사람은 +z 쪽에 등을 대고 -z(책상)를 본다.
function officeChair(g: THREE.Group, z: number, accent: number): void {
  // 다리 다섯과 바퀴.
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.3;
    put(g, rbox(0.05, 0.035, 0.26, 0.012, 1), CHAIR_DARK, [Math.sin(a) * 0.13, 0.06, z + Math.cos(a) * 0.13], { rot: [0, a, 0] });
    put(g, ball(0.03, 8, 6), CHAIR_DARK, [Math.sin(a) * 0.25, 0.03, z + Math.cos(a) * 0.25], { cast: false });
  }
  put(g, cyl(0.028, 0.032, 0.32, 10), STEEL, [0, 0.23, z]);
  put(g, cyl(0.12, 0.09, 0.04, 14), CHAIR_DARK, [0, 0.38, z]);
  // 방석과 등받이(등받이는 책상 주인 색 띠를 두른다).
  put(g, rbox(0.5, 0.075, 0.48, 0.035), CHAIR, [0, SEAT_TOP - 0.035, z]);
  put(g, rbox(0.04, 0.3, 0.04, 0.012, 1), CHAIR_DARK, [0, SEAT_TOP + 0.1, z + 0.32], { rot: [-0.1, 0, 0] });
  put(g, rbox(0.46, 0.34, 0.07, 0.04), CHAIR, [0, SEAT_TOP + 0.33, z + 0.35], { rot: [-0.1, 0, 0] });
  put(g, rbox(0.47, 0.05, 0.075, 0.02, 1), mat(accent, { rough: 0.8 }), [0, SEAT_TOP + 0.47, z + 0.365], { rot: [-0.1, 0, 0], cast: false });
}

// 모니터 책상. 주인은 방(카메라) 쪽을 보고 앉고, 모니터는 책상 벽 쪽 끝에 비스듬히 세워
// 주인도 카메라도 화면을 볼 수 있게 한다(집의 'faceRoom' 책상과 같은 배치).
function buildOfficeDesk(def: FurnitureDef, ctx: BuildCtx, g: THREE.Group, live: THREE.Group): void {
  const slot = def.variant ?? 0;
  const accent = OFFICE_ACCENTS[slot % OFFICE_ACCENTS.length];

  // 상판(밝은 판에 나무 테두리), 철제 다리, 앞가림판.
  put(g, rbox(1.38, 0.035, 0.76, 0.015), DESK_EDGE, [0, TOP - 0.05, 0]);
  put(g, rbox(1.36, 0.03, 0.74, 0.012), DESK_TOP, [0, TOP - 0.015, 0]);
  for (const x of [-0.62, 0.62]) {
    put(g, rbox(0.05, TOP - 0.07, 0.05, 0.015, 1), LEG, [x, (TOP - 0.07) / 2, -0.3]);
    put(g, rbox(0.05, TOP - 0.07, 0.05, 0.015, 1), LEG, [x, (TOP - 0.07) / 2, 0.3]);
    put(g, rbox(0.05, 0.04, 0.66, 0.015, 1), LEG, [x, 0.02, 0], { cast: false });
  }
  put(g, rbox(1.2, 0.3, 0.03, 0.012, 1), mat(pastel(accent, 0.55), { rough: 0.95 }), [0, TOP - 0.24, -0.3]);
  // 서랍장(카메라에서 먼 쪽 끝 아래).
  put(g, rbox(0.36, 0.5, 0.56, 0.03), WHITE, [0.4, 0.27, 0]);
  for (const y of [0.42, 0.24]) {
    put(g, rbox(0.3, 0.14, 0.02, 0.01, 1), mat(0xf3ede2, { rough: 0.6 }), [0.4, y, 0.285], { cast: false });
    put(g, rbox(0.1, 0.018, 0.02, 0.006, 1), STEEL, [0.4, y + 0.03, 0.3], { cast: false });
  }

  // 모니터(책상 끝에 비스듬히).
  const screen = new DeskScreen(`#${accent.toString(16).padStart(6, '0')}`, slot + 1);
  ctx.fixtures.screens[slot] = screen;
  const gear = new THREE.Group();
  const gearLive = new THREE.Group();
  for (const node of [gear, gearLive]) {
    node.position.set(0.42, 0, -0.06);
    node.rotation.y = -80 * DEG;
  }
  g.add(gear);
  live.add(gearLive);
  const bw = 0.7;
  const bh = 0.45;
  const cy = TOP + 0.15 + bh / 2;
  put(gear, rbox(0.26, 0.02, 0.18, 0.01, 1), CHARCOAL, [0, TOP + 0.01, 0.01]);
  put(gear, rbox(0.06, 0.22, 0.04, 0.015, 1), CHARCOAL, [0, TOP + 0.12, -0.02]);
  put(gear, rbox(bw, bh, 0.05, 0.03), CHARCOAL, [0, cy, 0]);
  const panel = put(gearLive, new THREE.PlaneGeometry(bw - 0.07, bh - 0.07), screen.material, [0, cy + 0.004, 0.027], { cast: false, receive: false });
  panel.userData.noAO = true;
  put(gearLive, cyl(0.03, 0.03, 0.008, 12), screen.badge, [0, cy, -0.027], { rot: [Math.PI / 2, 0, 0], cast: false });
  // 화면 빛이 책상 위에 번지는 모습.
  const pool = put(live, new THREE.PlaneGeometry(0.95, 0.72), screen.pool, [0.02, TOP + 0.012, 0.06], { rot: [-Math.PI / 2, 0, 0], cast: false, receive: false });
  pool.userData.noAO = true;
  pool.renderOrder = 3;

  // 자판과 마우스.
  put(g, rbox(0.44, 0.025, 0.15, 0.01, 1), WHITE, [-0.1, TOP + 0.012, 0.22], { rot: [0, -0.12, 0], cast: false });
  put(g, rbox(0.06, 0.025, 0.09, 0.012, 1), WHITE, [-0.42, TOP + 0.012, 0.24], { cast: false });

  // 몇몇 책상에만 스탠드(밤에 켜진다). 빛의 수를 줄이려고 전부 두지 않는다.
  const lamp = slot % 4 === 1;
  if (lamp) {
    const lampX = -0.52;
    const lampZ = -0.2;
    const lampMat = mat(accent, { rough: 0.5 });
    put(g, cyl(0.075, 0.085, 0.025, 12), lampMat, [lampX, TOP + 0.012, lampZ]);
    put(g, cyl(0.012, 0.012, 0.34, 6), lampMat, [lampX + 0.035, TOP + 0.19, lampZ], { rot: [0, 0, -0.22], cast: false });
    const head = new THREE.Group();
    head.position.set(lampX + 0.09, TOP + 0.37, lampZ + 0.02);
    head.rotation.set(0.25, 0, -0.75);
    put(head, cyl(0.04, 0.1, 0.12, 14, true), new THREE.MeshStandardMaterial({ color: accent, roughness: 0.5, side: THREE.DoubleSide }), [0, 0, 0]);
    g.add(head);
    const bulbMat = glowMat(0xfff2d6, 0xffc978, 0);
    const liveHead = new THREE.Group();
    liveHead.position.copy(head.position);
    liveHead.rotation.copy(head.rotation);
    put(liveHead, ball(0.035, 10, 8), bulbMat, [0, -0.015, 0], { cast: false, receive: false });
    live.add(liveHead);
    ctx.fixtures.glows.push({ material: bulbMat, day: 0, night: 1.7 });
    const light = new THREE.PointLight(0xffc98a, 0, 2.6, 2);
    light.position.set(lampX + 0.22, TOP + 0.3, lampZ + 0.12);
    live.add(light);
    ctx.fixtures.lamps.push({ light, night: 1.0, shadow: false });
  }

  // 소품(책상마다 조금씩 다르게).
  mug(g, -0.5, TOP, 0.08, accent);
  const kind = slot % 4;
  if (kind === 0) paperStack(g, -0.48, TOP, -0.2, 11 + slot);
  else if (kind === 2) sprout(g, -0.52, TOP, -0.2, PAL.cream);
  else if (kind === 3) {
    put(g, cyl(0.045, 0.04, 0.1, 12), mat(PAL.teal, { rough: 0.6 }), [-0.5, TOP + 0.05, -0.2]);
    put(g, cyl(0.007, 0.007, 0.15, 5), mat(PAL.mustard), [-0.51, TOP + 0.12, -0.2], { rot: [0.2, 0, 0.15], cast: false });
    put(g, cyl(0.007, 0.007, 0.14, 5), mat(PAL.coral), [-0.49, TOP + 0.12, -0.19], { rot: [-0.15, 0, -0.2], cast: false });
  }
  // 모니터 옆에 붙인 메모지 한 장.
  put(g, box(0.07, 0.07, 0.004), mat([PAL.mustard, PAL.pink, 0x9be0c8][slot % 3], { rough: 0.9 }), [0.1, TOP + 0.45, -0.38], { rot: [0, -80 * DEG, 0.12], cast: false });

  officeChair(g, CHAIR_Z, accent);
}

// 등받이 없는 둥근 방석 의자(쉼터에서 앉는 곳).
function buildPouf(def: FurnitureDef, g: THREE.Group): void {
  const color = def.color ?? PAL.mustard;
  const profile: Array<[number, number]> = [
    [0, 0],
    [0.24, 0.005],
    [0.29, 0.06],
    [0.3, 0.2],
    [0.27, 0.3],
    [0.2, 0.34],
    [0, 0.345],
  ];
  put(g, lathe('pouf', profile, 24), mat(color, { rough: 1 }), [0, 0, 0]);
  // 가운데 단추와 바느질 띠.
  put(g, torus(0.29, 0.012, Math.PI * 2, 24), mat(pastel(color, 0.35), { rough: 1 }), [0, 0.13, 0], { rot: [Math.PI / 2, 0, 0], cast: false });
  put(g, ball(0.028, 8, 6), mat(pastel(color, 0.35), { rough: 1 }), [0, 0.345, 0], { cast: false });
}

// 커피 바: 낮은 수납장 위에 커피 머신, 컵, 과일 그릇.
function buildCoffeeBar(def: FurnitureDef, g: THREE.Group, ctx: BuildCtx, live: THREE.Group): void {
  const [w, d] = def.size ?? [1.8, 0.6];
  const top = 0.9;
  put(g, rbox(w, top - 0.1, d - 0.04, 0.03), WHITE, [0, (top - 0.1) / 2 + 0.06, 0]);
  put(g, box(w - 0.06, 0.06, d - 0.12), CHARCOAL, [0, 0.03, 0], { cast: false });
  put(g, rbox(w + 0.04, 0.05, d + 0.03, 0.02), WOOD_LIGHT, [0, top - 0.025, 0]);
  const doors = Math.max(2, Math.round(w / 0.55));
  for (let i = 0; i < doors; i++) {
    const x = -w / 2 + (w / doors) * (i + 0.5);
    put(g, rbox(w / doors - 0.04, top - 0.26, 0.02, 0.012, 1), mat(0xdfe8e6, { rough: 0.6 }), [x, top / 2 + 0.01, d / 2 - 0.012], { cast: false });
    put(g, rbox(0.1, 0.018, 0.02, 0.006, 1), STEEL, [x, top - 0.2, d / 2 + 0.006], { cast: false });
  }
  // 커피 머신.
  const mx = -w / 2 + 0.35;
  put(g, rbox(0.34, 0.42, 0.32, 0.04), CHARCOAL, [mx, top + 0.21, -0.04]);
  put(g, rbox(0.3, 0.06, 0.12, 0.02, 1), STEEL, [mx, top + 0.33, 0.13], { cast: false });
  put(g, rbox(0.24, 0.02, 0.14, 0.008, 1), STEEL, [mx, top + 0.01, 0.13], { cast: false });
  mug(g, mx, top + 0.02, 0.15, PAL.cream);
  // 머신의 작은 불빛(밤에 더 잘 보인다).
  const led = glowMat(0x9be0c8, 0x6fe0b0, 0.4);
  put(live, ball(0.016, 8, 6), led, [mx + 0.11, top + 0.3, 0.12], { cast: false, receive: false });
  ctx.fixtures.glows.push({ material: led, day: 0.4, night: 1.6 });
  // 컵 줄과 과일 그릇.
  for (let i = 0; i < 3; i++) mug(g, -0.05 + i * 0.13, top, -0.12, [PAL.coral, PAL.mustard, PAL.teal][i]);
  const bowl: Array<[number, number]> = [
    [0, 0],
    [0.08, 0],
    [0.15, 0.06],
    [0.16, 0.08],
    [0, 0.07],
  ];
  put(g, lathe('fruit-bowl', bowl, 18), mat(PAL.teal, { rough: 0.4 }), [w / 2 - 0.3, top, 0.02]);
  const fruit: Array<[number, number, number, number]> = [
    [-0.05, 0.02, 0xe2574c, 0.05],
    [0.05, -0.02, 0xf0a83c, 0.05],
    [0.0, 0.06, 0x9ccb7e, 0.045],
  ];
  for (const [x, z, color, r] of fruit) put(g, ball(r, 10, 8), mat(color, { rough: 0.5 }), [w / 2 - 0.3 + x, top + 0.09, 0.02 + z], { cast: false });
}

// 낮은 서랍장(복합기나 화분을 올려 둔다).
function buildCabinet(def: FurnitureDef, g: THREE.Group): void {
  const [w, d] = def.size ?? [0.9, 0.5];
  const h = 0.72;
  put(g, rbox(w, h, d, 0.03), mat(0xe6ddd0, { rough: 0.7 }), [0, h / 2, 0]);
  for (let i = 0; i < 3; i++) {
    const y = 0.14 + i * 0.22;
    put(g, rbox(w - 0.08, 0.19, 0.02, 0.01, 1), mat(0xf3ede2, { rough: 0.6 }), [0, y, d / 2], { cast: false });
    put(g, rbox(0.14, 0.018, 0.02, 0.006, 1), STEEL, [0, y + 0.05, d / 2 + 0.012], { cast: false });
  }
  if ((def.variant ?? 0) === 0) {
    // 복합기.
    put(g, rbox(w - 0.12, 0.26, d - 0.06, 0.03), mat(0xf4f2ee, { rough: 0.5 }), [0, h + 0.13, 0]);
    put(g, rbox(w - 0.2, 0.03, d - 0.16, 0.01, 1), CHARCOAL, [0, h + 0.275, -0.02], { cast: false });
    put(g, box(0.24, 0.012, 0.3), WHITE, [0.05, h + 0.11, d / 2 - 0.08], { cast: false });
    put(g, ball(0.015, 8, 6), mat(PAL.leafLight), [w / 2 - 0.12, h + 0.22, d / 2 - 0.03], { cast: false });
  } else {
    paperStack(g, -0.18, h, 0, 41);
    sprout(g, 0.22, h, 0, PAL.terracotta);
  }
}

export const OFFICE_CATALOG: Record<OfficeFurnitureKind, CatalogEntry> = {
  officeDesk: {
    footprint: () => [
      { x: 0, z: 0, w: 1.38, d: 0.76 },
      { x: 0, z: CHAIR_Z + 0.05, w: 0.54, d: 0.6 },
    ],
    // 책상 옆(방 쪽 끝)에 섰다가 의자에 올라앉는다. 화면은 오른쪽 앞(벽 쪽 끝)에 있다.
    spots: () => [
      {
        kind: 'desk',
        at: [-0.98, CHAIR_Z + 0.06],
        facing: 90,
        seat: { at: [0, CHAIR_Z], height: SEAT_TOP, facing: 180, dangle: true, look: -32 },
      },
    ],
    build: (def, ctx) => withGroups(def, ctx, (g, live) => buildOfficeDesk(def, ctx, g, live)),
  },
  pouf: {
    footprint: () => [{ x: 0, z: 0, w: 0.58, d: 0.58 }],
    spots: () => [
      {
        kind: 'rest',
        at: [0, 0.62],
        facing: 0,
        seat: { at: [0, 0], height: 0.345, facing: 0, dangle: false },
      },
    ],
    build: (def, ctx) => withGroups(def, ctx, (g) => buildPouf(def, g)),
  },
  coffeeBar: {
    footprint: (def) => {
      const [w, d] = def.size ?? [1.8, 0.6];
      return [{ x: 0, z: 0, w, d }];
    },
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g, live) => buildCoffeeBar(def, g, ctx, live)),
  },
  cabinet: {
    footprint: (def) => {
      const [w, d] = def.size ?? [0.9, 0.5];
      return [{ x: 0, z: 0, w, d }];
    },
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildCabinet(def, g)),
  },
};

// ---------- 벽에 거는 것 ----------
// 기준 좌표: 원점은 벽면 위 한 점, x 는 벽을 따라, y 는 위, +z 는 방 안쪽.

const OFFICE_WALL_KINDS: readonly OfficeWallItemKind[] = ['whiteboard', 'door', 'pinboard'];

export function isOfficeWallItem(def: WallItemDef): def is WallItemDef & { kind: OfficeWallItemKind } {
  return (OFFICE_WALL_KINDS as readonly string[]).includes(def.kind);
}

// 화이트보드 그림: 손글씨 같은 상자와 화살표, 붙임쪽지, 작은 막대그래프.
function boardTexture(w: number, h: number): THREE.CanvasTexture {
  const px = 512;
  const py = Math.round((px * h) / w);
  return canvasTexture(px, py, (c, cw, ch) => {
    c.fillStyle = '#fbfcfd';
    c.fillRect(0, 0, cw, ch);
    c.lineCap = 'round';
    c.lineJoin = 'round';
    const random = seeded(808);
    // 흐름 상자 셋과 화살표.
    const boxes: Array<[number, number, string]> = [
      [0.08, 0.16, '#4f7fb8'],
      [0.32, 0.36, '#4fa371'],
      [0.08, 0.58, '#e57a68'],
    ];
    c.lineWidth = 4;
    for (const [bx, by, color] of boxes) {
      c.strokeStyle = color;
      c.beginPath();
      c.roundRect(bx * cw, by * ch, cw * 0.17, ch * 0.16, 8);
      c.stroke();
      c.strokeStyle = 'rgba(60,64,75,0.55)';
      c.lineWidth = 3;
      for (let i = 0; i < 2; i++) {
        c.beginPath();
        c.moveTo(bx * cw + 12, by * ch + 18 + i * 14);
        c.lineTo(bx * cw + 12 + cw * (0.06 + random() * 0.07), by * ch + 18 + i * 14);
        c.stroke();
      }
      c.lineWidth = 4;
    }
    c.strokeStyle = '#3c404b';
    c.lineWidth = 3;
    const arrow = (x0: number, y0: number, x1: number, y1: number): void => {
      c.beginPath();
      c.moveTo(x0 * cw, y0 * ch);
      c.quadraticCurveTo(((x0 + x1) / 2) * cw, Math.min(y0, y1) * ch - 10, x1 * cw, y1 * ch);
      c.stroke();
      const a = Math.atan2((y1 - y0) * ch, (x1 - x0) * cw);
      c.beginPath();
      c.moveTo(x1 * cw, y1 * ch);
      c.lineTo(x1 * cw - 12 * Math.cos(a - 0.5), y1 * ch - 12 * Math.sin(a - 0.5));
      c.moveTo(x1 * cw, y1 * ch);
      c.lineTo(x1 * cw - 12 * Math.cos(a + 0.5), y1 * ch - 12 * Math.sin(a + 0.5));
      c.stroke();
    };
    arrow(0.25, 0.24, 0.32, 0.42);
    arrow(0.32, 0.5, 0.25, 0.64);
    // 막대그래프.
    const gx = 0.6 * cw;
    const gy = 0.78 * ch;
    c.strokeStyle = '#3c404b';
    c.beginPath();
    c.moveTo(gx, gy - ch * 0.5);
    c.lineTo(gx, gy);
    c.lineTo(gx + cw * 0.3, gy);
    c.stroke();
    const bars = [0.18, 0.3, 0.24, 0.4];
    bars.forEach((bh, i) => {
      c.fillStyle = ['#7d99be', '#e9b44c', '#8fb08a', '#ea8a78'][i];
      c.fillRect(gx + 12 + i * cw * 0.07, gy - bh * ch, cw * 0.045, bh * ch - 2);
    });
    // 붙임쪽지.
    const notes: Array<[number, number, string, number]> = [
      [0.48, 0.1, '#f6d58a', -0.06],
      [0.56, 0.12, '#f3a6a0', 0.05],
      [0.86, 0.1, '#9be0c8', 0.03],
    ];
    for (const [nx, ny, color, rot] of notes) {
      c.save();
      c.translate(nx * cw, ny * ch);
      c.rotate(rot);
      c.fillStyle = 'rgba(0,0,0,0.08)';
      c.fillRect(3, 4, cw * 0.075, cw * 0.075);
      c.fillStyle = color;
      c.fillRect(0, 0, cw * 0.075, cw * 0.075);
      c.restore();
    }
  });
}

function corkTexture(): THREE.CanvasTexture {
  return canvasTexture(256, 192, (c, w, h) => {
    c.fillStyle = '#d2a679';
    c.fillRect(0, 0, w, h);
    const random = seeded(55);
    for (let i = 0; i < 900; i++) {
      c.fillStyle = random() < 0.5 ? 'rgba(120,80,40,0.18)' : 'rgba(255,230,190,0.18)';
      c.fillRect(random() * w, random() * h, 2, 2);
    }
    const papers: Array<[number, number, number, number, string, string]> = [
      [20, 18, 70, 86, '#fbf7f0', '#e57a68'],
      [104, 30, 60, 60, '#f6d58a', '#4f7fb8'],
      [178, 16, 58, 76, '#fbf7f0', '#4fa371'],
      [60, 116, 84, 58, '#cfe3f2', '#d99a2b'],
      [164, 108, 66, 66, '#f3a6a0', '#3c404b'],
    ];
    for (const [x, y, pw, ph, paper, pin] of papers) {
      c.fillStyle = 'rgba(0,0,0,0.12)';
      c.fillRect(x + 3, y + 3, pw, ph);
      c.fillStyle = paper;
      c.fillRect(x, y, pw, ph);
      c.fillStyle = 'rgba(60,64,75,0.4)';
      for (let k = 0; k < 3; k++) c.fillRect(x + 8, y + 18 + k * 12, pw * (0.4 + random() * 0.4), 3);
      c.fillStyle = pin;
      c.beginPath();
      c.arc(x + pw / 2, y + 6, 5, 0, Math.PI * 2);
      c.fill();
    }
  });
}

export function buildOfficeWallItem(def: WallItemDef, ctx: BuildCtx, g: THREE.Group, live: THREE.Group): void {
  if (def.kind === 'whiteboard') {
    const w = def.width ?? 2;
    const h = def.height ?? 1.1;
    put(g, rbox(w + 0.06, h + 0.06, 0.04, 0.015), STEEL, [0, 0, 0.02]);
    const board = new THREE.MeshStandardMaterial({ map: boardTexture(w, h), roughness: 0.35 });
    put(g, new THREE.PlaneGeometry(w - 0.02, h - 0.02), board, [0, 0, 0.0415], { cast: false });
    // 받침대와 보드마커.
    put(g, rbox(w * 0.6, 0.03, 0.08, 0.01, 1), STEEL, [0, -h / 2 - 0.02, 0.06]);
    const markers = [0x3c404b, 0x4f7fb8, 0xe2574c, 0x4fa371];
    markers.forEach((color, i) => {
      put(g, cyl(0.012, 0.012, 0.12, 6), mat(color, { rough: 0.5 }), [-0.25 + i * 0.09, -h / 2 + 0.008, 0.07], { rot: [0, 0, Math.PI / 2], cast: false });
    });
    put(g, rbox(0.12, 0.05, 0.05, 0.01, 1), mat(0x8f9db3, { rough: 0.9 }), [0.2, -h / 2 + 0.015, 0.07], { cast: false });
  } else if (def.kind === 'door') {
    // 출입문: y 가 문 아래끝이다. 나무 문틀, 둥근 창이 난 문짝, 손잡이, 위에 작은 비상구 표지.
    const w = def.width ?? 1.0;
    const h = def.height ?? 2.1;
    const trim = mat(PAL.wallTrim, { rough: 0.7 });
    put(g, rbox(0.1, h + 0.08, 0.08, 0.02), trim, [-w / 2 - 0.05, h / 2, 0.04]);
    put(g, rbox(0.1, h + 0.08, 0.08, 0.02), trim, [w / 2 + 0.05, h / 2, 0.04]);
    put(g, rbox(w + 0.2, 0.1, 0.08, 0.02), trim, [0, h + 0.05, 0.04]);
    // 문 너머 복도. 문이 열릴 때만 보인다(닫혀 있으면 문짝이 가린다).
    const hall = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xe9dcc6, emissiveIntensity: 0.55, roughness: 1 });
    put(live, new THREE.PlaneGeometry(w, h), hall, [0, h / 2, 0.004], { cast: false, receive: false });
    ctx.fixtures.glows.push({ material: hall, day: 0.6, night: 0.3 });
    // 문짝은 왼쪽(손잡이 반대쪽) 경첩 축에 매달아 돌린다. 합치지 않고 따로 둔다.
    const hinge = new THREE.Group();
    hinge.position.set(-w / 2 + 0.01, 0, 0.03);
    live.add(hinge);
    ctx.fixtures.doors.push(hinge);
    const cx = w / 2 - 0.01;
    const leaf = mat(0x7fa79a, { rough: 0.7 });
    put(hinge, rbox(w - 0.02, h - 0.02, 0.05, 0.02), leaf, [cx, h / 2, 0]);
    // 문짝의 판넬 홈(안팎 두 면).
    const groove = mat(0x6f978a, { rough: 0.7 });
    put(hinge, rbox(w - 0.26, 0.6, 0.02, 0.015, 1), groove, [cx, 0.5, 0.03], { cast: false });
    // 둥근 유리창(밖이 밝게 비친다).
    put(hinge, torus(0.16, 0.025, Math.PI * 2, 24), trim, [cx, h * 0.7, 0.03], { cast: false });
    const glass = new THREE.MeshStandardMaterial({ color: 0xcfe6f2, emissive: 0xbfe0f5, emissiveIntensity: 0.25, roughness: 0.2, side: THREE.DoubleSide });
    put(hinge, new THREE.CircleGeometry(0.16, 24), glass, [cx, h * 0.7, 0.028], { cast: false, receive: false });
    ctx.fixtures.glows.push({ material: glass, day: 0.35, night: 0.05 });
    // 손잡이(안팎 양쪽).
    for (const side of [1, -1]) {
      put(hinge, ball(0.035, 10, 8), STEEL, [cx + w / 2 - 0.12, h * 0.47, side * 0.06], { cast: false });
      put(hinge, rbox(0.12, 0.025, 0.03, 0.01, 1), STEEL, [cx + w / 2 - 0.17, h * 0.47, side * 0.08], { cast: false });
    }
    // 문 위 초록 표지(밤에 은은하게 빛난다).
    const sign = glowMat(0x56b77f, 0x3fcf7f, 0.2);
    put(live, rbox(0.34, 0.13, 0.03, 0.01, 1), sign, [0, h + 0.27, 0.03], { cast: false, receive: false });
    ctx.fixtures.glows.push({ material: sign, day: 0.2, night: 1.1 });
    put(g, rbox(0.16, 0.04, 0.01, 0.005, 1), WHITE, [0, h + 0.27, 0.05], { cast: false });
  } else {
    // 메모판(코르크).
    const w = def.width ?? 0.9;
    const h = def.height ?? 0.65;
    put(g, rbox(w + 0.05, h + 0.05, 0.035, 0.012), WOOD, [0, 0, 0.018]);
    const cork = new THREE.MeshStandardMaterial({ map: corkTexture(), roughness: 0.95 });
    put(g, new THREE.PlaneGeometry(w - 0.03, h - 0.03), cork, [0, 0, 0.0365], { cast: false });
  }
}
