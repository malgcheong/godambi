// 가구 목록(카탈로그): 종류마다 바닥 모양, 딸린 자리, 만드는 법을 갖는다.
// 모든 가구는 자기 기준 좌표로 만든다: 바닥 한가운데가 원점이고 「앞」은 +z 이다.

import * as THREE from 'three';
import { DEG, PAL, ball, box, canvasTexture, cyl, facet, glowMat, lathe, mat, put, rbox, seeded, slab, torus } from './kit';
import type { BaseFurnitureKind, FurnitureDef, SpotKind, WallItemDef } from './scene-data';
import { DeskScreen } from './screen';
import { propModel } from './props';

// 가구 기준 좌표로 적은 자리.
export interface LocalSpot {
  kind: SpotKind;
  // 걸어와서 서는 곳.
  at: [number, number];
  facing: number;
  // 앉는 자리라면 엉덩이가 놓일 곳과 높이.
  // soak: 물에 몸을 담그는 자리(온수탕). 수영장 물처럼 가라앉아 어깨쯤까지 잠긴다.
  seat?: { at: [number, number]; height: number; facing: number; dangle: boolean; look?: number; soak?: boolean };
  // 이 자리에서는 일하는 자세를 다른 동작으로 바꾼다(예: 소파에서는 타자 대신 휴대폰).
  act?: SpotAct;
  // 헤엄쳐 오가는 레인이라면 한쪽 끝에서 반대쪽 끝까지의 거리(바라보는 쪽으로).
  lap?: number;
  // 출발대에서 뛰어들어 시작하는 레인이라면 그 모양.
  start?: SwimStart;
}

// 출발대 출발(furniture-pool.ts 가 정하고 sim.ts 가 쓴다). 거리는 모두 서는 곳(at)에서
// 바라보는 쪽(fwd)과 자리의 +x 쪽(side)으로 잰다. [side, fwd].
export interface SwimStart {
  // 출발만 되풀이해 연습한다(뛰어들어 조금 헤엄치고, 물에서 나와 다시 출발대로 간다).
  drill: boolean;
  // 출발대 위 발 디딜 곳(fwd).
  block: number;
  // 물에 들어가는 곳(fwd).
  entry: number;
  // 레인 왕복의 시작점(물가 벽 앞 반환점).
  origin: [number, number];
  // 연습 뒤 물에서 올라서는 곳(출발대 옆 바닥).
  out: [number, number];
}

export type SpotAct = Partial<Record<'think' | 'wait' | 'type' | 'read', string>>;

export interface LocalRect {
  x: number;
  z: number;
  w: number;
  d: number;
}

// 낮밤에 따라 밝기를 바꾸는 빛나는 재질.
export interface Glow {
  material: THREE.MeshStandardMaterial;
  day: number;
  night: number;
}

export interface LampLight {
  light: THREE.PointLight | THREE.SpotLight;
  night: number;
  shadow: boolean;
}

// 방을 다 짓고 나서 바깥에서 만질 수 있는 것들.
export interface Fixtures {
  screens: DeskScreen[];
  glows: Glow[];
  // 노을의 낮은 빛이 거울처럼 번쩍이지 않게, 노을에만 거칠게 만들 매끈한 면(물).
  sheens: THREE.MeshStandardMaterial[];
  lamps: LampLight[];
  // 매 프레임 불러 줄 것(고양이 숨쉬기, 시계 바늘 등).
  tickers: Array<(time: number, dt: number) => void>;
  // 바깥에서 켜고 끄는 것(TV).
  flags: { tv: boolean };
  // 출입문 문짝(경첩 축). rotation.y 를 음수로 돌리면 방 안쪽으로 열린다.
  doors: THREE.Object3D[];
}

export interface BuildCtx {
  // 움직이지 않는 덩어리. 나중에 한데 합쳐진다.
  fixed: THREE.Group;
  // 움직이거나 밝기가 바뀌는 덩어리.
  live: THREE.Group;
  fixtures: Fixtures;
}

export interface CatalogEntry {
  footprint(def: FurnitureDef): LocalRect[];
  spots(def: FurnitureDef): LocalSpot[];
  build(def: FurnitureDef, ctx: BuildCtx): void;
}

// 구성원 번호별 강조색(책상 소품, 화면 글줄 색에 쓴다). 캐릭터 옷 색과 맞춘다.
export const ACCENTS = [0x5b86c9, 0xea8a78, 0xe9b44c, 0x66b383];

const WOOD = mat(PAL.wood);
const WOOD_DARK = mat(PAL.woodDark);
const WOOD_LIGHT = mat(PAL.woodLight);
const WHITE = mat(PAL.white, { rough: 0.6 });
const CHARCOAL = mat(PAL.charcoal, { rough: 0.55 });
const STEEL = mat(PAL.steel, { rough: 0.45, metal: 0.2 });
// 책상 등갓은 안쪽도 보이므로 양면으로 그린다.
const SHADE_MATS = ACCENTS.map((color) => new THREE.MeshStandardMaterial({ color, roughness: 0.5, side: THREE.DoubleSide }));

function mug(parent: THREE.Object3D, x: number, y: number, z: number, color: number): void {
  const material = mat(color, { rough: 0.5 });
  put(parent, cyl(0.048, 0.04, 0.09, 16), material, [x, y + 0.045, z]);
  put(parent, torus(0.028, 0.009, Math.PI, 10), material, [x + 0.05, y + 0.045, z], { rot: [0, 0, -Math.PI / 2] });
  put(parent, cyl(0.04, 0.04, 0.004, 16), mat(0x7a4b32, { rough: 0.3 }), [x, y + 0.085, z], { cast: false });
}

function bookStack(parent: THREE.Object3D, x: number, y: number, z: number, seed: number, count = 3): number {
  const random = seeded(seed);
  let top = y;
  for (let i = 0; i < count; i++) {
    const w = 0.24 + random() * 0.06;
    const h = 0.035 + random() * 0.02;
    const color = PAL.books[Math.floor(random() * PAL.books.length)];
    put(parent, box(w, h, 0.17 + random() * 0.03), mat(color, { rough: 0.9 }), [x, top + h / 2, z], {
      rot: [0, (random() - 0.5) * 0.5, 0],
      cast: false,
    });
    top += h;
  }
  return top;
}

// 화분과 흙. 흙 윗면 높이를 돌려준다.
function pot(parent: THREE.Object3D, x: number, z: number, radius: number, height: number, color: number, y = 0): number {
  const r = radius;
  const h = height;
  const profile: Array<[number, number]> = [
    [0, 0],
    [r * 0.72, 0],
    [r * 0.95, h * 0.82],
    [r * 1.06, h * 0.82],
    [r * 1.06, h],
    [r * 0.84, h],
    [r * 0.84, h * 0.9],
    [0, h * 0.9],
  ];
  put(parent, lathe(`pot|${r}|${h}`, profile, 20), mat(color, { rough: 0.9 }), [x, y, z]);
  put(parent, cyl(r * 0.84, r * 0.84, 0.01, 16), mat(PAL.soil, { rough: 1 }), [x, y + h * 0.9, z], { cast: false });
  return y + h * 0.9;
}

function leafBall(parent: THREE.Object3D, pos: [number, number, number], r: number, color: number, squash = 0.85): void {
  put(parent, facet(1, 1), mat(color, { rough: 0.9, flat: true }), pos, {
    scale: [r, r * squash, r],
    rot: [pos[0] * 3, pos[2] * 5, pos[1] * 2],
  });
}

// 길쭉한 잎 하나. 뿌리에서 바깥으로 뻗는다.
function leaf(parent: THREE.Object3D, root: [number, number, number], yaw: number, tilt: number, len: number, wid: number, color: number): void {
  const pivot = new THREE.Group();
  pivot.position.set(root[0], root[1], root[2]);
  pivot.rotation.set(0, yaw, 0);
  const arm = new THREE.Group();
  arm.rotation.x = tilt;
  pivot.add(arm);
  put(arm, facet(1, 1), mat(color, { rough: 0.85, flat: true }), [0, len * 0.55, 0], { scale: [wid, len * 0.5, wid * 0.22] });
  parent.add(pivot);
}

function buildPlant(def: FurnitureDef, g: THREE.Group): void {
  const variant = def.variant ?? 0;
  // Tripo 모델이 있으면 그것을 쓴다(0 고무나무, 1 덤불, 2 산세베리아).
  const model = propModel((['plantTall', 'plant', 'plantSnake'] as const)[variant] ?? 'plant');
  if (model) {
    g.add(model);
    return;
  }
  if (variant === 0) {
    // 키 큰 떡갈고무나무.
    const top = pot(g, 0, 0, 0.21, 0.36, PAL.terracotta);
    put(g, cyl(0.022, 0.03, 1.05, 8), mat(PAL.woodDeep), [0, top + 0.52, 0], { rot: [0, 0, 0.05] });
    const random = seeded(31);
    for (let i = 0; i < 11; i++) {
      const t = i / 10;
      const yaw = i * 2.4;
      const y = top + 0.3 + t * 0.85;
      const reach = 0.02 + (1 - t) * 0.03;
      const color = [PAL.leaf, PAL.leafDark, PAL.leafLight][i % 3];
      leaf(g, [Math.sin(yaw) * reach, y, Math.cos(yaw) * reach], yaw, 1.0 - t * 0.55 + random() * 0.15, 0.34 - t * 0.1, 0.15 - t * 0.03, color);
    }
  } else if (variant === 1) {
    // 둥글게 부푼 덤불.
    const top = pot(g, 0, 0, 0.25, 0.4, PAL.terracotta);
    const blobs: Array<[number, number, number, number, number]> = [
      [0, 0.3, 0, 0.34, PAL.leaf],
      [0.2, 0.42, 0.08, 0.24, PAL.leafLight],
      [-0.2, 0.4, -0.05, 0.25, PAL.leafDark],
      [0.02, 0.58, -0.12, 0.23, PAL.leaf],
      [-0.08, 0.5, 0.2, 0.21, PAL.leafLight],
      [0.18, 0.24, -0.2, 0.2, PAL.leafDark],
      [-0.02, 0.76, 0.03, 0.17, PAL.leafLight],
    ];
    for (const [x, y, z, r, color] of blobs) leafBall(g, [x, top + y, z], r, color);
  } else {
    // 꼿꼿한 산세베리아.
    const top = pot(g, 0, 0, 0.2, 0.3, PAL.cream);
    const random = seeded(77);
    for (let i = 0; i < 7; i++) {
      const yaw = i * 0.9 + random();
      const len = 0.5 + random() * 0.35;
      const color = [PAL.leafDark, PAL.leaf, PAL.leafDark, PAL.leafLight][i % 4];
      leaf(g, [Math.sin(yaw) * 0.05, top - 0.02, Math.cos(yaw) * 0.05], yaw, 0.12 + random() * 0.22, len, 0.085, color);
    }
  }
}

// 작은 다육이 화분(책상, 선반 위 소품).
function succulent(parent: THREE.Object3D, x: number, y: number, z: number, potColor: number): void {
  const top = pot(parent, x, z, 0.06, 0.09, potColor, y);
  for (let i = 0; i < 5; i++) {
    const a = i * 1.26;
    leafBall(parent, [x + Math.sin(a) * 0.03, top + 0.04, z + Math.cos(a) * 0.03], 0.045, i % 2 ? PAL.leaf : PAL.leafLight, 0.7);
  }
  leafBall(parent, [x, top + 0.075, z], 0.04, PAL.leafLight, 0.8);
}

function buildDesk(def: FurnitureDef, ctx: BuildCtx, g: THREE.Group, live: THREE.Group): void {
  const slot = def.variant ?? 0;
  const accent = ACCENTS[slot % ACCENTS.length];
  const TOP = 0.66;

  // 상판, 옆판, 서랍.
  put(g, rbox(1.32, 0.07, 0.72, 0.03), WOOD_LIGHT, [0, TOP - 0.035, 0]);
  put(g, rbox(0.07, TOP - 0.07, 0.6, 0.02, 1), WOOD, [-0.59, (TOP - 0.07) / 2, 0]);
  put(g, rbox(0.38, TOP - 0.13, 0.62, 0.03), WOOD, [0.42, (TOP - 0.13) / 2 + 0.06, 0]);
  for (const x of [0.28, 0.56]) {
    for (const z of [0.24, -0.24]) put(g, box(0.06, 0.06, 0.06), WOOD_DARK, [x, 0.03, z], { cast: false });
  }
  for (const y of [0.47, 0.25]) {
    put(g, rbox(0.32, 0.19, 0.03, 0.012, 1), WOOD_LIGHT, [0.42, y, 0.315], { cast: false });
    put(g, ball(0.022, 8, 6), mat(accent, { rough: 0.5 }), [0.42, y, 0.34], { cast: false });
  }

  // 화면: 모니터나 노트북.
  // 'faceRoom' 책상은 주인이 방(카메라) 쪽을 보고 앉는다. 화면을 정면에 두면 뒷면만 보이므로,
  // 책상 벽 쪽 끝에 비스듬히 세워 주인도 카메라도 화면을 볼 수 있게 한다.
  const open = def.style === 'faceRoom';
  const isMonitor = (def.device ?? 'monitor') === 'monitor';
  const screen = new DeskScreen(`#${accent.toString(16).padStart(6, '0')}`, slot + 1);
  ctx.fixtures.screens[slot] = screen;
  const gear = new THREE.Group();
  const gearLive = new THREE.Group();
  for (const node of [gear, gearLive]) {
    if (open) {
      node.position.set(isMonitor ? 0.42 : 0.47, 0, -0.03);
      node.rotation.y = -80 * DEG;
    } else {
      node.position.set(0, 0, isMonitor ? -0.2 : -0.1);
    }
  }
  g.add(gear);
  live.add(gearLive);
  if (isMonitor) {
    const bw = open ? 0.72 : 0.88;
    const bh = open ? 0.47 : 0.55;
    const cy = TOP + 0.155 + bh / 2;
    put(gear, cyl(0.13, 0.15, 0.025, 16), CHARCOAL, [0, TOP + 0.0125, 0.01]);
    put(gear, rbox(0.06, 0.22, 0.05, 0.015, 1), CHARCOAL, [0, TOP + 0.12, -0.01]);
    put(gear, rbox(bw, bh, 0.06, 0.035), CHARCOAL, [0, cy, 0]);
    const panel = put(gearLive, new THREE.PlaneGeometry(bw - 0.08, bh - 0.08), screen.material, [0, cy + 0.005, 0.032], { cast: false, receive: false });
    panel.userData.noAO = true;
    put(gearLive, cyl(0.035, 0.035, 0.008, 14), screen.badge, [0, cy, -0.032], { rot: [Math.PI / 2, 0, 0], cast: false });
  } else {
    put(gear, rbox(0.64, 0.035, 0.42, 0.015, 1), STEEL, [0, TOP + 0.0175, 0.2]);
    put(gear, box(0.5, 0.006, 0.2), mat(0xaab1bd, { rough: 0.5 }), [0, TOP + 0.037, 0.17], { cast: false });
    for (const node of [gear, gearLive]) {
      const hinge = new THREE.Group();
      hinge.position.set(0, TOP + 0.035, 0);
      hinge.rotation.x = -0.26;
      if (node === gear) {
        put(hinge, rbox(0.64, 0.43, 0.03, 0.014, 1), STEEL, [0, 0.215, 0]);
      } else {
        const panel = put(hinge, new THREE.PlaneGeometry(0.58, 0.36), screen.material, [0, 0.22, 0.0165], { cast: false, receive: false });
        panel.userData.noAO = true;
        put(hinge, cyl(0.04, 0.04, 0.006, 14), screen.badge, [0, 0.23, -0.017], { rot: [Math.PI / 2, 0, 0], cast: false });
      }
      node.add(hinge);
    }
  }
  if (isMonitor || open) {
    put(g, rbox(0.44, 0.03, 0.15, 0.012, 1), WHITE, [open ? -0.12 : -0.02, TOP + 0.015, 0.23], { cast: false });
    put(g, rbox(0.07, 0.03, 0.1, 0.014, 1), WHITE, [open ? -0.44 : 0.31, TOP + 0.015, 0.23], { cast: false });
  }
  // 화면 빛이 책상 위에 번지는 모습.
  const pool = put(live, new THREE.PlaneGeometry(open ? 0.95 : 1.15, open ? 0.72 : 0.8), screen.pool, [open ? 0.02 : 0, TOP + 0.045, open ? 0.06 : 0.12], {
    rot: [-Math.PI / 2, 0, 0],
    cast: false,
    receive: false,
  });
  pool.userData.noAO = true;
  pool.renderOrder = 3;

  // 책상 등: 밤에 켜진다.
  const lampX = -0.5;
  const lampZ = -0.24;
  const lampMat = mat(accent, { rough: 0.5 });
  put(g, cyl(0.085, 0.095, 0.03, 14), lampMat, [lampX, TOP + 0.015, lampZ]);
  put(g, cyl(0.014, 0.014, 0.36, 6), lampMat, [lampX + 0.04, TOP + 0.2, lampZ], { rot: [0, 0, -0.22], cast: false });
  const head = new THREE.Group();
  head.position.set(lampX + 0.1, TOP + 0.39, lampZ + 0.02);
  head.rotation.set(0.25, 0, -0.75);
  put(head, cyl(0.045, 0.115, 0.13, 16, true), SHADE_MATS[slot % SHADE_MATS.length], [0, 0, 0]);
  put(head, cyl(0.045, 0.045, 0.01, 10), lampMat, [0, 0.065, 0], { cast: false });
  g.add(head);
  const bulbMat = glowMat(0xfff2d6, 0xffc978, 0);
  const liveHead = new THREE.Group();
  liveHead.position.copy(head.position);
  liveHead.rotation.copy(head.rotation);
  put(liveHead, ball(0.04, 10, 8), bulbMat, [0, -0.015, 0], { cast: false, receive: false });
  live.add(liveHead);
  ctx.fixtures.glows.push({ material: bulbMat, day: 0, night: 1.7 });
  const lampLight = new THREE.PointLight(0xffc98a, 0, 2.2, 2);
  lampLight.position.set(lampX + 0.22, TOP + 0.3, lampZ + 0.12);
  live.add(lampLight);
  ctx.fixtures.lamps.push({ light: lampLight, night: 0.9, shadow: false });

  // 소품(화면을 책상 끝에 세운 책상에서는 자리를 비켜 준다).
  mug(g, open ? -0.46 : 0.5, TOP, open ? 0.08 : 0.14, accent);
  const props = new THREE.Group();
  if (open) props.position.set(-0.64, 0, -0.04);
  g.add(props);
  if (slot % 4 === 0) {
    bookStack(props, 0.46, TOP, -0.17, 11);
  } else if (slot % 4 === 1) {
    succulent(props, 0.5, TOP, -0.2, PAL.cream);
  } else if (slot % 4 === 2) {
    put(props, rbox(0.2, 0.25, 0.025, 0.01, 1), WOOD_DARK, [0.48, TOP + 0.125, -0.22], { rot: [-0.18, -0.25, 0] });
    put(props, box(0.15, 0.2, 0.01), mat(PAL.pink, { rough: 0.9 }), [0.483, TOP + 0.128, -0.207], { rot: [-0.18, -0.25, 0], cast: false });
  } else {
    put(props, cyl(0.05, 0.045, 0.11, 12), mat(PAL.teal, { rough: 0.6 }), [0.52, TOP + 0.055, -0.2]);
    put(props, cyl(0.008, 0.008, 0.16, 5), mat(PAL.mustard), [0.51, TOP + 0.13, -0.2], { rot: [0.2, 0, 0.15], cast: false });
    put(props, cyl(0.008, 0.008, 0.15, 5), mat(PAL.coral), [0.535, TOP + 0.13, -0.19], { rot: [-0.15, 0, -0.2], cast: false });
    bookStack(props, 0.36, TOP, -0.2, 23, 2);
  }

  // 의자: 나무 다리에 폭신한 방석. 등받이는 책상 주인의 색이다.
  const CZ = 0.68;
  const cushion = mat(PAL.cream, { rough: 0.95 });
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      put(g, cyl(0.026, 0.02, 0.34, 8), WOOD_DARK, [sx * 0.19, 0.17, CZ + sz * 0.17], { rot: [sz * 0.1, 0, sx * -0.1] });
    }
    put(g, rbox(0.04, 0.34, 0.045, 0.015, 1), WOOD_DARK, [sx * 0.19, 0.52, CZ + 0.225], { rot: [0.08, 0, 0] });
  }
  put(g, rbox(0.5, 0.05, 0.48, 0.02, 1), WOOD_DARK, [0, 0.335, CZ]);
  put(g, rbox(0.46, 0.08, 0.44, 0.04), cushion, [0, 0.385, CZ]);
  put(g, rbox(0.48, 0.2, 0.075, 0.036), mat(accent, { rough: 0.95 }), [0, 0.63, CZ + 0.24], { rot: [0.08, 0, 0] });
}

function buildSofa(g: THREE.Group): void {
  const body = mat(PAL.sofa, { rough: 0.95 });
  const dark = mat(PAL.sofaDark, { rough: 0.95 });
  for (const x of [-1.5, 1.5]) {
    for (const z of [-0.36, 0.36]) put(g, cyl(0.045, 0.035, 0.08, 10), WOOD_DARK, [x, 0.04, z]);
  }
  put(g, rbox(3.4, 0.27, 0.95, 0.09), dark, [0, 0.21, 0]);
  put(g, rbox(3.4, 0.64, 0.27, 0.11), body, [0, 0.62, -0.34]);
  for (const x of [-1.57, 1.57]) put(g, rbox(0.27, 0.54, 0.95, 0.12), body, [x, 0.43, 0]);
  for (let i = 0; i < 4; i++) {
    const x = -1.08 + i * 0.72;
    put(g, rbox(0.7, 0.17, 0.7, 0.07), body, [x, 0.4, 0.1]);
    put(g, rbox(0.68, 0.4, 0.17, 0.08), body, [x, 0.7, -0.17], { rot: [-0.14, 0, 0] });
  }
  // 팔걸이 옆에 끼워 둔 쿠션 둘.
  put(g, rbox(0.3, 0.3, 0.12, 0.06), mat(PAL.mustard, { rough: 0.95 }), [-1.4, 0.64, 0.02], { rot: [-0.1, 0.5, 0.25] });
  put(g, rbox(0.3, 0.3, 0.12, 0.06), mat(PAL.coral, { rough: 0.95 }), [1.4, 0.64, 0.02], { rot: [-0.1, -0.5, -0.25] });
}

function buildBookshelf(def: FurnitureDef, g: THREE.Group): void {
  const W = 1.25;
  const H = 2.05;
  const D = 0.36;
  put(g, box(W - 0.06, H - 0.1, 0.03), mat(PAL.woodDeep), [0, H / 2, -D / 2 + 0.02]);
  for (const x of [-W / 2 + 0.03, W / 2 - 0.03]) put(g, rbox(0.06, H, D, 0.02, 1), WOOD, [x, H / 2, 0]);
  put(g, rbox(W + 0.06, 0.07, D + 0.04, 0.025), WOOD, [0, H, 0]);
  put(g, rbox(W, 0.12, D, 0.02), WOOD, [0, 0.06, 0]);
  const shelves = [0.12, 0.6, 1.08, 1.56];
  const random = seeded(101 + (def.variant ?? 0) * 37);
  shelves.forEach((y, row) => {
    if (row > 0) put(g, box(W - 0.1, 0.04, D - 0.03), WOOD, [0, y, 0], { cast: false });
    const floor = row > 0 ? y + 0.02 : y;
    let x = -W / 2 + 0.09;
    const end = W / 2 - 0.09;
    // 줄마다 한 번쯤 책 대신 소품을 놓는다.
    const ornamentAt = -0.35 + random() * 0.6;
    let ornamentDone = false;
    while (x < end - 0.05) {
      if (!ornamentDone && x > ornamentAt) {
        ornamentDone = true;
        const kind = Math.floor(random() * 3);
        if (kind === 0) {
          succulent(g, x + 0.08, floor, 0.02, row % 2 ? PAL.cream : PAL.terracotta);
        } else if (kind === 1) {
          bookStack(g, x + 0.13, floor, 0.02, row * 7 + 3, 3);
          x += 0.1;
        } else {
          put(g, ball(0.075, 14, 10), mat(row % 2 ? PAL.teal : PAL.mustard, { rough: 0.6 }), [x + 0.08, floor + 0.11, 0.02]);
          put(g, cyl(0.04, 0.05, 0.035, 12), WOOD_DARK, [x + 0.08, floor + 0.0175, 0.02]);
        }
        x += 0.2;
        continue;
      }
      const w = 0.05 + random() * 0.055;
      if (x + w > end) break;
      const h = 0.25 + random() * 0.14;
      const d = 0.2 + random() * 0.05;
      const color = PAL.books[Math.floor(random() * PAL.books.length)];
      const lean = random() < 0.12 ? 0.18 : 0;
      put(g, box(w, h, d), mat(color, { rough: 0.9 }), [x + w / 2 + lean * h * 0.5, floor + h / 2, 0.03], { rot: [0, 0, -lean], cast: false });
      x += w + 0.006 + lean * h;
      if (random() < 0.1) x += 0.05;
    }
  });
  // 책장 꼭대기 위 소품.
  if ((def.variant ?? 0) === 0) {
    succulent(g, -0.3, H + 0.035, 0, PAL.terracotta);
    bookStack(g, 0.25, H + 0.035, 0, 5, 2);
  } else {
    const top = pot(g, 0.25, 0, 0.1, 0.14, PAL.cream, H + 0.035);
    for (let i = 0; i < 6; i++) leaf(g, [0.25, top, 0], i * 1.05, 0.75, 0.3, 0.07, i % 2 ? PAL.leaf : PAL.leafLight);
    put(g, ball(0.09, 14, 10), mat(PAL.coral, { rough: 0.6 }), [-0.3, H + 0.125, 0]);
  }
}

function buildCoffeeTable(g: THREE.Group): void {
  const topProfile: Array<[number, number]> = [
    [0, 0],
    [0.56, 0],
    [0.6, 0.025],
    [0.6, 0.045],
    [0.56, 0.07],
    [0, 0.07],
  ];
  put(g, lathe('coffee-top', topProfile, 36), WOOD_LIGHT, [0, 0.31, 0]);
  for (let i = 0; i < 3; i++) {
    const a = i * ((Math.PI * 2) / 3) + 0.5;
    put(g, cyl(0.04, 0.03, 0.33, 10), WOOD_DARK, [Math.sin(a) * 0.36, 0.16, Math.cos(a) * 0.36], {
      rot: [Math.cos(a) * 0.18, 0, -Math.sin(a) * 0.18],
    });
  }
  const top = bookStack(g, -0.2, 0.38, -0.08, 9, 2);
  mug(g, -0.2, top, -0.08, PAL.cream);
  mug(g, 0.22, 0.38, 0.2, PAL.coral);
  // 작은 꽃병.
  const vase: Array<[number, number]> = [
    [0, 0],
    [0.045, 0],
    [0.07, 0.06],
    [0.03, 0.15],
    [0.04, 0.17],
    [0, 0.17],
  ];
  put(g, lathe('vase', vase, 16), mat(PAL.teal, { rough: 0.4 }), [0.18, 0.38, -0.22]);
  put(g, cyl(0.006, 0.006, 0.2, 5), mat(PAL.leafDark), [0.18, 0.62, -0.22], { rot: [0.1, 0, 0.1] });
  leafBall(g, [0.19, 0.74, -0.2], 0.05, PAL.mustard);
  put(g, cyl(0.006, 0.006, 0.16, 5), mat(PAL.leafDark), [0.16, 0.6, -0.24], { rot: [-0.25, 0, -0.3] });
  leafBall(g, [0.13, 0.69, -0.26], 0.045, PAL.coral);
}

function buildRug(def: FurnitureDef, g: THREE.Group): void {
  const [w, d] = def.size ?? [4, 3];
  const color = def.color ?? PAL.teal;
  const base = new THREE.Color(color);
  const dark = base.clone().multiplyScalar(0.8).getHex();
  put(g, slab(w, d, 0.03, 0.3), mat(PAL.linen, { rough: 1 }), [0, 0.001, 0], { cast: false });
  put(g, slab(w - 0.22, d - 0.22, 0.035, 0.24), mat(dark, { rough: 1 }), [0, 0.001, 0], { cast: false });
  put(g, slab(w - 0.5, d - 0.5, 0.04, 0.16), mat(color, { rough: 1 }), [0, 0.001, 0], { cast: false });
  // 잔 물방울 무늬.
  const light = base.clone().lerp(new THREE.Color(0xffffff), 0.28).getHex();
  const cols = Math.max(2, Math.round((w - 1) / 0.62));
  const rows = Math.max(2, Math.round((d - 1) / 0.62));
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      if ((r + c) % 2) continue;
      const x = -(w - 1) / 2 + (c * (w - 1)) / cols;
      const z = -(d - 1) / 2 + (r * (d - 1)) / rows;
      put(g, cyl(0.07, 0.07, 0.006, 12), mat(light, { rough: 1 }), [x, 0.043, z], { cast: false });
    }
  }
  // 양 끝 술.
  for (const side of [-1, 1]) {
    for (let i = 0; i < 16; i++) {
      const z = -d / 2 + 0.3 + (i * (d - 0.6)) / 15;
      put(g, box(0.1, 0.02, 0.035), mat(PAL.cream, { rough: 1 }), [side * (w / 2 + 0.04), 0.011, z], { cast: false });
    }
  }
}

function buildFloorLamp(ctx: BuildCtx, g: THREE.Group, live: THREE.Group): void {
  put(g, cyl(0.2, 0.23, 0.04, 20), CHARCOAL, [0, 0.02, 0]);
  put(g, cyl(0.02, 0.02, 1.4, 8), CHARCOAL, [0, 0.74, 0]);
  const shadeMat = new THREE.MeshStandardMaterial({
    color: 0xf7ead0,
    emissive: 0xffb866,
    emissiveIntensity: 0,
    roughness: 0.9,
    side: THREE.DoubleSide,
  });
  const shade = put(live, cyl(0.19, 0.3, 0.38, 24, true), shadeMat, [0, 1.56, 0], { cast: false });
  shade.userData.noAO = true;
  ctx.fixtures.glows.push({ material: shadeMat, day: 0, night: 0.6 });

  // 아래로 퍼지는 빛(그림자를 만든다). 실제 전구보다 높은 곳에서 비춰 그림자가 길게 늘어지지 않게 한다.
  const down = new THREE.SpotLight(0xffc27e, 0, 9, 1.12, 0.7, 1.1);
  down.position.set(0.1, 2.25, 0.35);
  down.target.position.set(0.3, 0, 1.2);
  down.shadow.mapSize.set(1024, 1024);
  down.shadow.radius = 6;
  down.shadow.bias = -0.0015;
  down.shadow.normalBias = 0.04;
  down.shadow.camera.near = 0.5;
  down.shadow.camera.far = 9;
  live.add(down, down.target);
  ctx.fixtures.lamps.push({ light: down, night: 19, shadow: true });

  // 갓 둘레의 벽과 책장을 은은하게 물들이는 빛(그림자 없음).
  const wash = new THREE.PointLight(0xffb870, 0, 3.6, 1.6);
  wash.position.set(0, 1.5, 0.25);
  live.add(wash);
  ctx.fixtures.lamps.push({ light: wash, night: 1.5, shadow: false });
}

function buildCat(ctx: BuildCtx, g: THREE.Group, live: THREE.Group): void {
  // 방석.
  const bed: Array<[number, number]> = [
    [0, 0],
    [0.36, 0],
    [0.4, 0.04],
    [0.4, 0.09],
    [0.34, 0.13],
    [0.27, 0.09],
    [0, 0.07],
  ];
  put(g, lathe('cat-bed', bed, 28), mat(PAL.coral, { rough: 1 }), [0, 0, 0]);

  // 몸을 둥글게 말고 자는 고양이.
  const fur = mat(PAL.catOrange, { rough: 0.95 });
  const cream = mat(PAL.catCream, { rough: 0.95 });
  const cat = new THREE.Group();
  cat.position.y = 0.07;
  const body = put(cat, ball(0.2, 20, 14), fur, [0, 0.11, 0], { scale: [1.2, 0.62, 0.95] });
  put(cat, ball(0.12, 14, 10), cream, [0.02, 0.07, 0.1], { scale: [1.3, 0.5, 0.8] });
  const headGroup = new THREE.Group();
  headGroup.position.set(0.19, 0.13, 0.11);
  headGroup.rotation.set(0.1, 0.5, 0.15);
  put(headGroup, ball(0.105, 16, 12), fur, [0, 0, 0], { scale: [1.05, 0.9, 1] });
  for (const side of [-1, 1]) {
    put(headGroup, new THREE.ConeGeometry(0.04, 0.07, 4), fur, [side * 0.06, 0.085, -0.01], { rot: [0, 0.78, side * -0.2] });
    // 감은 눈.
    put(headGroup, torus(0.02, 0.005, Math.PI, 8), mat(0x5a3a2a), [side * 0.042, 0.005, 0.098], { rot: [0.15, 0, Math.PI], cast: false });
  }
  put(headGroup, ball(0.012, 8, 6), mat(PAL.pink), [0, -0.02, 0.105], { cast: false });
  put(headGroup, ball(0.05, 10, 8), cream, [0, -0.035, 0.07], { scale: [1.1, 0.7, 0.9] });
  cat.add(headGroup);
  // 몸을 감싼 꼬리.
  const tail = put(cat, torus(0.2, 0.036, Math.PI * 1.05, 20), fur, [0, 0.05, 0.02], { rot: [Math.PI / 2, 0, 2.5] });
  // 등줄무늬.
  for (let i = 0; i < 3; i++) {
    put(cat, torus(0.15 - Math.abs(i - 1) * 0.02, 0.014, Math.PI * 0.6, 10), mat(0xd98a45, { rough: 0.95 }), [-0.12 + i * 0.1, 0.105, 0], {
      rot: [0, Math.PI / 2, Math.PI * 0.2],
      scale: [1, 0.72, 1],
      cast: false,
    });
  }
  live.add(cat);
  ctx.fixtures.tickers.push((time) => {
    const breath = Math.sin(time * 1.5);
    body.scale.set(1.2 + breath * 0.012, 0.62 + breath * 0.022, 0.95 + breath * 0.012);
    // 가끔 꼬리 끝을 까딱인다.
    const twitch = Math.max(0, Math.sin(time * 0.7)) ** 12;
    tail.rotation.z = 2.5 + twitch * 0.12 * Math.sin(time * 9);
  });
}

function buildBeanbag(def: FurnitureDef, g: THREE.Group): void {
  const profile: Array<[number, number]> = [
    [0, 0],
    [0.4, 0.01],
    [0.5, 0.1],
    [0.5, 0.22],
    [0.4, 0.38],
    [0.24, 0.46],
    [0.1, 0.44],
    [0, 0.4],
  ];
  put(g, lathe('beanbag', profile, 28), mat(def.color ?? PAL.mustard, { rough: 1 }), [0, 0, 0], { scale: [1, 1, 0.92] });
  // 위에 얹어 둔 읽다 만 책.
  put(g, rbox(0.26, 0.03, 0.19, 0.008), mat(PAL.teal, { rough: 0.9 }), [0.02, 0.44, 0.02], { rot: [0.08, 0.5, 0.05] });
}

function buildSideTable(g: THREE.Group): void {
  put(g, cyl(0.27, 0.27, 0.04, 28), WOOD_LIGHT, [0, 0.46, 0]);
  put(g, cyl(0.03, 0.03, 0.42, 10), WOOD_DARK, [0, 0.23, 0]);
  put(g, cyl(0.16, 0.18, 0.03, 20), WOOD_DARK, [0, 0.015, 0]);
  const top = pot(g, -0.04, -0.04, 0.09, 0.13, PAL.cream, 0.48);
  for (let i = 0; i < 6; i++) leaf(g, [-0.04, top, -0.04], i * 1.05 + 0.3, 0.55 + (i % 2) * 0.25, 0.26, 0.06, i % 2 ? PAL.leaf : PAL.leafDark);
  mug(g, 0.13, 0.48, 0.1, PAL.mustard);
}

function buildDoormat(def: FurnitureDef, g: THREE.Group): void {
  const [w, d] = def.size ?? [1.2, 0.7];
  put(g, slab(w, d, 0.03, 0.08), mat(PAL.woodDark, { rough: 1 }), [0, 0.001, 0], { cast: false });
  put(g, slab(w - 0.16, d - 0.16, 0.034, 0.05), mat(PAL.coral, { rough: 1 }), [0, 0.001, 0], { cast: false });
  put(g, slab(w - 0.4, d - 0.4, 0.038, 0.03), mat(PAL.linen, { rough: 1 }), [0, 0.001, 0], { cast: false });
}

const NONE: LocalSpot[] = [];

export const CATALOG: Record<BaseFurnitureKind, CatalogEntry> = {
  desk: {
    footprint: () => [
      { x: 0, z: 0, w: 1.32, d: 0.72 },
      { x: 0, z: 0.7, w: 0.5, d: 0.56 },
    ],
    spots: (def) => [
      def.style === 'faceRoom'
        ? {
            // 책상의 방 쪽 끝 옆에 서 있다가 의자에 올라앉는다. 화면은 오른쪽 앞(벽 쪽 끝)에 있다.
            kind: 'desk',
            at: [-0.95, 0.72],
            facing: 90,
            seat: { at: [0, 0.6], height: 0.41, facing: 180, dangle: true, look: -32 },
          }
        : {
            kind: 'desk',
            at: [-0.64, 0.84],
            facing: 90,
            seat: { at: [0, 0.6], height: 0.41, facing: 180, dangle: true },
          },
    ],
    build: (def, ctx) => withGroups(def, ctx, (g, live) => buildDesk(def, ctx, g, live)),
  },
  sofa: {
    footprint: () => [{ x: 0, z: 0, w: 3.4, d: 0.95 }],
    spots: () =>
      [0, 1, 2, 3].map((i) => ({
        kind: 'rest' as const,
        at: [-1.08 + i * 0.72, 0.92] as [number, number],
        facing: 0,
        seat: { at: [-1.08 + i * 0.72, 0.12] as [number, number], height: 0.485, facing: 0, dangle: false },
        // 소파에서 일할 때는 휴대폰을 본다.
        act: { think: 'phone', type: 'phone', read: 'phone' },
      })),
    build: (def, ctx) => withGroups(def, ctx, (g) => buildSofa(g)),
  },
  bookshelf: {
    footprint: () => [{ x: 0, z: 0, w: 1.25, d: 0.36 }],
    // 책을 꺼내 들고 방 쪽으로 돌아서서 읽는다.
    spots: () => [
      { kind: 'shelf', at: [-0.3, 0.72], facing: 55 },
      { kind: 'shelf', at: [0.32, 0.8], facing: 25 },
    ],
    build: (def, ctx) => withGroups(def, ctx, (g) => buildBookshelf(def, g)),
  },
  coffeeTable: {
    footprint: () => [{ x: 0, z: 0, w: 1.05, d: 1.05 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildCoffeeTable(g)),
  },
  rug: {
    footprint: () => [],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildRug(def, g)),
  },
  plant: {
    footprint: () => [{ x: 0, z: 0, w: 0.4, d: 0.4 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildPlant(def, g)),
  },
  floorLamp: {
    footprint: () => [{ x: 0, z: 0, w: 0.36, d: 0.36 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g, live) => buildFloorLamp(ctx, g, live)),
  },
  cat: {
    footprint: () => [{ x: 0, z: 0, w: 0.7, d: 0.7 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g, live) => buildCat(ctx, g, live)),
  },
  beanbag: {
    footprint: () => [{ x: 0, z: 0, w: 0.9, d: 0.85 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildBeanbag(def, g)),
  },
  sideTable: {
    footprint: () => [{ x: 0, z: 0, w: 0.5, d: 0.5 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildSideTable(g)),
  },
  doormat: {
    footprint: () => [],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildDoormat(def, g)),
  },
};

// 가구 하나 몫의 묶음 둘(고정, 움직임)을 같은 자리와 방향에 놓고 채운다.
export function withGroups(def: FurnitureDef, ctx: BuildCtx, fill: (g: THREE.Group, live: THREE.Group) => void): void {
  const g = new THREE.Group();
  const live = new THREE.Group();
  for (const group of [g, live]) {
    group.position.set(def.at[0], 0, def.at[1]);
    group.rotation.y = (def.rot ?? 0) * DEG;
    if (def.scale !== undefined && def.kind === 'plant') group.scale.setScalar(def.scale);
  }
  fill(g, live);
  ctx.fixed.add(g);
  ctx.live.add(live);
}

// ---------- 벽에 거는 것 ----------
// 기준 좌표: 원점은 벽면 위 한 점, x 는 벽을 따라, y 는 위, +z 는 방 안쪽.

function drawPicture(variant: number): THREE.CanvasTexture {
  return canvasTexture(256, 256, (c, w, h) => {
    c.fillStyle = '#fbf6ec';
    c.fillRect(0, 0, w, h);
    const m = 26;
    c.save();
    c.beginPath();
    c.rect(m, m, w - m * 2, h - m * 2);
    c.clip();
    if (variant === 0) {
      // 해와 언덕.
      c.fillStyle = '#f8dcae';
      c.fillRect(0, 0, w, h);
      c.fillStyle = '#f0a05a';
      c.beginPath();
      c.arc(w * 0.62, h * 0.42, 34, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = '#8fbf8a';
      c.beginPath();
      c.ellipse(w * 0.3, h * 0.95, 150, 80, 0, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = '#5f9f7a';
      c.beginPath();
      c.ellipse(w * 0.85, h * 1.0, 130, 70, 0, 0, Math.PI * 2);
      c.fill();
    } else if (variant === 1) {
      // 겹친 아치.
      c.fillStyle = '#f3e3cf';
      c.fillRect(0, 0, w, h);
      const colors = ['#e58a78', '#e9b44c', '#5fa39b'];
      colors.forEach((color, i) => {
        c.strokeStyle = color;
        c.lineWidth = 20;
        c.beginPath();
        c.arc(w / 2, h * 0.8, 86 - i * 28, Math.PI, 0);
        c.stroke();
      });
    } else {
      // 잎사귀 하나.
      c.fillStyle = '#e7efe0';
      c.fillRect(0, 0, w, h);
      c.translate(w / 2, h * 0.62);
      c.strokeStyle = '#4e8f5b';
      c.lineWidth = 6;
      c.beginPath();
      c.moveTo(0, 70);
      c.lineTo(0, -70);
      c.stroke();
      c.fillStyle = '#6fae6c';
      for (let i = 0; i < 5; i++) {
        for (const side of [-1, 1]) {
          c.save();
          c.translate(0, 40 - i * 26);
          c.rotate(side * -0.9);
          c.beginPath();
          c.ellipse(side * 24, 0, 28 - i * 3, 10, 0, 0, Math.PI * 2);
          c.fill();
          c.restore();
        }
      }
    }
    c.restore();
  });
}

// 디지털 벽시계의 숫자 판. 일곱 칸 숫자를 직접 그린다(글꼴에 기대지 않는다).
const LED_ON = '#ff2d1f';
const LED_OFF = '#2b0705';
const LED_SEGMENTS = ['abcdef', 'bc', 'abged', 'abgcd', 'fgbc', 'afgcd', 'afgecd', 'abc', 'abcdefg', 'abcdfg'];

// 숫자 하나. (x, y) 는 왼쪽 위, w·h 는 크기. digit 이 null 이면 꺼진 칸만 그린다.
function ledDigit(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, digit: number | null): void {
  const t = Math.max(3, w * 0.2);
  const half = h / 2;
  const gap = t * 0.18;
  // 가로 칸(가운데가 (cx, cy))과 세로 칸(가운데가 (cx, cy)).
  const across = (cx: number, cy: number): void => {
    const l = w - t - gap * 2;
    c.beginPath();
    c.moveTo(cx - l / 2, cy);
    c.lineTo(cx - l / 2 + t / 2, cy - t / 2);
    c.lineTo(cx + l / 2 - t / 2, cy - t / 2);
    c.lineTo(cx + l / 2, cy);
    c.lineTo(cx + l / 2 - t / 2, cy + t / 2);
    c.lineTo(cx - l / 2 + t / 2, cy + t / 2);
    c.closePath();
    c.fill();
  };
  const down = (cx: number, cy: number): void => {
    const l = half - t / 2 - gap * 2;
    c.beginPath();
    c.moveTo(cx, cy - l / 2);
    c.lineTo(cx + t / 2, cy - l / 2 + t / 2);
    c.lineTo(cx + t / 2, cy + l / 2 - t / 2);
    c.lineTo(cx, cy + l / 2);
    c.lineTo(cx - t / 2, cy + l / 2 - t / 2);
    c.lineTo(cx - t / 2, cy - l / 2 + t / 2);
    c.closePath();
    c.fill();
  };
  const left = x + t / 2;
  const right = x + w - t / 2;
  const mid = x + w / 2;
  const top = y + t / 2;
  const bottom = y + h - t / 2;
  const draw: Record<string, () => void> = {
    a: () => across(mid, top),
    g: () => across(mid, y + half),
    d: () => across(mid, bottom),
    f: () => down(left, y + half / 2 + t / 4),
    b: () => down(right, y + half / 2 + t / 4),
    e: () => down(left, y + half + half / 2 - t / 4),
    c: () => down(right, y + half + half / 2 - t / 4),
  };
  const lit = digit === null ? '' : LED_SEGMENTS[digit];
  for (const pass of [false, true]) {
    c.fillStyle = pass ? LED_ON : LED_OFF;
    c.shadowColor = pass ? 'rgba(255, 40, 20, 0.9)' : 'transparent';
    c.shadowBlur = pass ? t * 1.1 : 0;
    for (const name of 'abcdefg') {
      if (lit.includes(name) === pass) draw[name]();
    }
  }
  c.shadowBlur = 0;
}

function drawLedClock(c: CanvasRenderingContext2D, hour24: number, minute: number, today: Date): void {
  const w = c.canvas.width;
  const h = c.canvas.height;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.fillStyle = '#000';
  c.fillRect(0, 0, w, h);
  const label = (text: string, x: number, y: number, size: number, color: string): void => {
    c.font = `600 ${size}px sans-serif`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillStyle = color;
    c.fillText(text, x, y);
  };
  const DIM = '#5d5d63';
  const PALE = '#c9c9cf';

  // 위: 날짜.
  const month = today.getMonth() + 1;
  const day = today.getDate();
  const dw = 22;
  const dh = 38;
  const dy = 22;
  let x = 250;
  const pair = (n: number): void => {
    ledDigit(c, x, dy, dw, dh, n >= 10 ? Math.floor(n / 10) : null);
    ledDigit(c, x + dw + 7, dy, dw, dh, n % 10);
    x += dw * 2 + 7;
  };
  pair(month);
  label('월', x + 20, dy + dh / 2 + 4, 24, PALE);
  x += 46;
  pair(day);
  label('일', x + 20, dy + dh / 2 + 4, 24, PALE);

  // 가운데: 오전·오후와 시각. 숫자는 살짝 눕힌다.
  const pm = hour24 >= 12;
  const hour = hour24 % 12 === 0 ? 12 : hour24 % 12;
  label('오전', 52, 118, 26, pm ? DIM : LED_ON);
  label('오후', 52, 170, 26, pm ? LED_ON : DIM);
  const bw = 78;
  const bh = 132;
  const by = 78;
  c.save();
  c.transform(1, 0, -0.07, 1, (by + bh / 2) * 0.07, 0);
  ledDigit(c, 104, by, bw, bh, hour >= 10 ? 1 : null);
  ledDigit(c, 104 + bw + 16, by, bw, bh, hour % 10);
  c.fillStyle = LED_ON;
  c.shadowColor = 'rgba(255, 40, 20, 0.9)';
  c.shadowBlur = 14;
  c.fillRect(293, by + bh * 0.3 - 8, 16, 16);
  c.fillRect(293, by + bh * 0.7 - 8, 16, 16);
  c.shadowBlur = 0;
  ledDigit(c, 322, by, bw, bh, Math.floor(minute / 10));
  ledDigit(c, 322 + bw + 16, by, bw, bh, minute % 10);
  c.restore();

  // 아래: 요일. 오늘만 켜진다.
  const names = ['일', '월', '화', '수', '목', '금', '토'];
  names.forEach((name, i) => {
    const on = i === today.getDay();
    label(name, 110 + i * 56, 250, 26, on ? '#49e06a' : DIM);
  });
}

export function buildWallItem(def: WallItemDef, ctx: BuildCtx, g: THREE.Group, live: THREE.Group): void {
  if (def.kind === 'mural') {
    // 타일 벽화: 받은 그림 한 장을 얇은 흰 테 안에 붙인다.
    const w = def.width ?? 6;
    const h = def.height ?? 2;
    put(g, rbox(w + 0.1, h + 0.1, 0.03, 0.012), mat(0xf1efe8, { rough: 0.6 }), [0, 0, 0.015], { cast: false });
    const map = new THREE.TextureLoader().load('./paint/mural-wave.jpg');
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 8;
    put(g, new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map, roughness: 0.55 }), [0, 0, 0.0315], { cast: false });
    return;
  }
  if (def.kind === 'frame') {
    const w = def.width ?? 0.5;
    const h = def.height ?? 0.6;
    put(g, rbox(w, h, 0.05, 0.015), WOOD_DARK, [0, 0, 0.03]);
    const picture = new THREE.MeshStandardMaterial({ map: drawPicture(def.variant ?? 0), roughness: 0.9 });
    put(g, new THREE.PlaneGeometry(w - 0.07, h - 0.07), picture, [0, 0, 0.0565], { cast: false });
  } else if (def.kind === 'clock') {
    // 디지털 벽시계: 은색 테 안의 검은 판에 빨간 숫자가 뜬다. 숫자는 분이 바뀔 때만 다시 그린다.
    const w = 1.08;
    const h = 0.62;
    put(g, rbox(w, h, 0.045, 0.02), STEEL, [0, 0, 0.0225]);
    put(g, rbox(w - 0.03, h - 0.03, 0.01, 0.004), mat(0x0c0c0f, { rough: 0.3 }), [0, 0, 0.046], { cast: false });
    const face = canvasTexture(512, 288, () => undefined);
    const faceMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: face, roughness: 0.35 });
    const plane = put(live, new THREE.PlaneGeometry(w - 0.05, h - 0.05), faceMat, [0, 0, 0.0515], { cast: false, receive: false });
    plane.userData.noAO = true;
    let shown = '';
    const redraw = (): void => {
      const hours = worldHours();
      const today = new Date();
      const total = Math.floor(hours * 60 + 1e-6);
      const key = `${total}|${today.getDate()}`;
      if (key === shown) return;
      shown = key;
      const c = (face.image as HTMLCanvasElement).getContext('2d');
      if (!c) return;
      drawLedClock(c, Math.floor(total / 60) % 24, total % 60, today);
      face.needsUpdate = true;
    };
    redraw();
    ctx.fixtures.tickers.push(redraw);
  } else if (def.kind === 'fairyLights') {
    const span = def.width ?? 3;
    const sag = 0.2;
    const points: THREE.Vector3[] = [];
    const swags = 3;
    for (let i = 0; i <= 48; i++) {
      const t = i / 48;
      const local = (t * swags) % 1;
      const drop = Math.sin(local * Math.PI) * sag;
      points.push(new THREE.Vector3((t - 0.5) * span, -drop, 0.05));
    }
    const curve = new THREE.CatmullRomCurve3(points);
    put(g, new THREE.TubeGeometry(curve, 80, 0.006, 5), mat(0x6b5a4a), [0, 0, 0], { cast: false });
    for (let i = 0; i <= swags; i++) {
      put(g, ball(0.02, 8, 6), WOOD_DARK, [(i / swags - 0.5) * span, 0, 0.04], { cast: false });
    }
    const bulb = glowMat(0xfff0cf, 0xffc46b, 0.25);
    ctx.fixtures.glows.push({ material: bulb, day: 0.25, night: 3.6 });
    const count = 19;
    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) / count;
      const point = curve.getPoint(t);
      const mesh = put(live, ball(0.032, 10, 8), bulb, [point.x, point.y - 0.035, point.z], { cast: false, receive: false });
      mesh.userData.noAO = true;
    }
  } else if (def.kind === 'sconce' && def.variant === 1) {
    // 선형 벽등: 가는 금속 받침에 길쭉한 젖빛 등. 낮에는 흰 막대로, 밤에는 따뜻한 빛줄기로 보인다.
    const h = def.height ?? 1.0;
    const brass = mat(0xc8a467, { rough: 0.35, metal: 0.6 });
    put(g, rbox(0.085, h + 0.1, 0.022, 0.01), mat(0xe9e6dc, { rough: 0.5 }), [0, 0, 0.011], { cast: false });
    for (const side of [-1, 1]) put(g, rbox(0.075, 0.05, 0.07, 0.012), brass, [0, side * (h / 2 + 0.005), 0.04], { cast: false });
    const tubeMat = new THREE.MeshStandardMaterial({ color: 0xfffaf0, emissive: 0xffd39a, emissiveIntensity: 0.15, roughness: 0.4 });
    const tube = put(live, rbox(0.05, h - 0.04, 0.05, 0.024), tubeMat, [0, 0, 0.045], { cast: false, receive: false });
    tube.userData.noAO = true;
    ctx.fixtures.glows.push({ material: tubeMat, day: 0.15, night: 2.2 });
    const light = new THREE.PointLight(0xffbf7a, 0, 4.5, 1);
    light.position.set(0, -0.15, 1.0);
    live.add(light);
    ctx.fixtures.lamps.push({ light, night: 0.9, shadow: false });
  } else if (def.kind === 'sconce') {
    // 벽등: 벽에 붙은 받침 위로 반원통 갓. 밤에는 갓이 빛나고 둘레 벽과 바닥을 데운다.
    put(g, rbox(0.12, 0.2, 0.03, 0.01), CHARCOAL, [0, 0, 0.015]);
    put(g, cyl(0.014, 0.014, 0.12, 8), CHARCOAL, [0, -0.02, 0.08], { rot: [Math.PI / 2, 0, 0] });
    const shadeMat = new THREE.MeshStandardMaterial({ color: 0xfff1d8, emissive: 0xffc27a, emissiveIntensity: 0, roughness: 0.8, side: THREE.DoubleSide });
    const shade = put(live, cyl(0.1, 0.075, 0.2, 18, true), shadeMat, [0, 0.02, 0.13], { cast: false });
    shade.userData.noAO = true;
    ctx.fixtures.glows.push({ material: shadeMat, day: 0, night: 1.4 });
    // 빛은 벽에서 떼어 둔다. 벽에 붙이면 벽에 밝은 동그라미가 찍혀 층져 보인다.
    const light = new THREE.PointLight(0xffbf7a, 0, 4.5, 1);
    light.position.set(0, -0.15, 1.0);
    live.add(light);
    ctx.fixtures.lamps.push({ light, night: 0.9, shadow: false });
  } else {
    // 벽 선반: 작은 화분 하나.
    const w = def.width ?? 0.8;
    put(g, rbox(w, 0.04, 0.2, 0.012), WOOD, [0, 0, 0.1]);
    succulent(g, -w * 0.2, 0.02, 0.1, PAL.terracotta);
    bookStack(g, w * 0.18, 0.02, 0.1, 13, 2);
  }
}

// 방 안 시계가 가리키는 시각(시 단위 소수). 낮밤 조절과 같은 값을 쓴다.
let hoursSource: () => number = () => {
  const now = new Date();
  return now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600;
};

export function setHoursSource(source: () => number): void {
  hoursSource = source;
}

export function worldHours(): number {
  return hoursSource();
}

