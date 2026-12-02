// 헬스장에만 있는 것: 러닝머신, 샌드백, 덤벨 자리, 인클라인 벤치, 데드리프트 단, 덤벨 선반, 원판 거치대, 거울, 매트, 정수기.
// 규칙은 furniture.ts 와 같다: 바닥 한가운데가 원점이고 「앞」은 +z 이다.
// 기구는 구성원(키 0.74) 몸집에 맞춘 장난감 크기다.

import * as THREE from 'three';
import type { CatalogEntry, LocalSpot } from './furniture';
import { withGroups } from './furniture';
import { PAL, ball, box, canvasTexture, cyl, mat, put, rbox, slab, torus } from './kit';
import type { FurnitureDef, GymFurnitureKind } from './scene-data';
import { propModel } from './props';

const WHITE = mat(PAL.white, { rough: 0.6 });
const STEEL = mat(PAL.steel, { rough: 0.3, metal: 0.45 });
const WOOD = mat(PAL.woodLight, { rough: 0.8 });
const RUBBER = mat(0x6d7684, { rough: 0.95 });
const PADDING = mat(0x4e5563, { rough: 0.9 });
const NONE: LocalSpot[] = [];

// 원판 색(무거운 것부터): 빨강 25, 파랑 20, 노랑 15, 초록 10. 반지름은 모두 같고(범퍼 원판) 두께만 다르다.
const PLATE = { red: 0xe57a68, blue: 0x5b86c9, yellow: 0xe9b44c, green: 0x66b383 } as const;
type PlateColor = keyof typeof PLATE;
const PLATE_R = 0.2;
const PLATE_T: Record<PlateColor, number> = { red: 0.065, blue: 0.055, yellow: 0.045, green: 0.035 };
const BAR_R = 0.016;
const SIDE: [number, number, number] = [0, 0, Math.PI / 2];

// 원판 하나: 축이 x 를 향한다. 가운데에 흰 테와 쇠 구멍 둘레가 있다.
function plate(parent: THREE.Object3D, color: PlateColor, x: number, y: number, z: number): void {
  const t = PLATE_T[color];
  put(parent, cyl(PLATE_R, PLATE_R, t, 24), mat(PLATE[color], { rough: 0.75 }), [x, y, z], { rot: SIDE });
  put(parent, cyl(PLATE_R * 0.52, PLATE_R * 0.52, t + 0.008, 20), WHITE, [x, y, z], { rot: SIDE, cast: false });
  put(parent, cyl(PLATE_R * 0.2, PLATE_R * 0.2, t + 0.016, 12), STEEL, [x, y, z], { rot: SIDE, cast: false });
}

// 바벨: 가운데가 (0, y, z), x 방향으로 놓인다. `sleeve` 는 한쪽 원판이 끼워지기 시작하는 곳(가운데에서 잰 거리).
function barbell(parent: THREE.Object3D, y: number, z: number, sleeve: number, plates: PlateColor[]): number {
  let x = sleeve;
  for (const side of [-1, 1]) {
    x = sleeve;
    put(parent, cyl(0.03, 0.03, 0.025, 12), STEEL, [side * (x - 0.0125), y, z], { rot: SIDE, cast: false });
    for (const color of plates) {
      const t = PLATE_T[color];
      plate(parent, color, side * (x + t / 2), y, z);
      x += t + 0.004;
    }
    // 조임쇠.
    put(parent, cyl(0.034, 0.034, 0.04, 12), STEEL, [side * (x + 0.02), y, z], { rot: SIDE, cast: false });
  }
  const length = (x + 0.1) * 2;
  put(parent, cyl(BAR_R, BAR_R, length, 10), STEEL, [0, y, z], { rot: SIDE });
  return length;
}

// 바벨은 고정 묶음(합쳐 굽는 쪽)이 아니라 살아 있는 묶음에 따로 둔다. 유령이 그 기구에서 바벨을 직접 들면
// 화면(main.ts)이 이 바벨을 숨긴다(userData.liftBar).
function liveBar(live: THREE.Group, y: number, z: number, sleeve: number, plates: PlateColor[]): void {
  const bar = new THREE.Group();
  bar.userData.liftBar = true;
  barbell(bar, y, z, sleeve, plates);
  live.add(bar);
}

// 유령이 손에 드는 바벨. 가운데가 원점이고 x 방향으로 놓인다.
export function makeBarbell(): THREE.Group {
  const g = new THREE.Group();
  barbell(g, 0, 0, 0.6, ['red', 'blue']);
  return g;
}

// ---------- 데드리프트 단 ----------
// 가운데는 나무, 원판이 떨어지는 양옆은 고무. 바벨은 앞쪽 바닥에 놓여 있고 구성원은 그 뒤에 선다.
export const PLATFORM = { w: 2.3, d: 1.35, h: 0.05, barZ: 0.26 };

function buildLiftPlatform(def: FurnitureDef, g: THREE.Group, live: THREE.Group): void {
  const { w, d, h, barZ } = PLATFORM;
  put(g, slab(w, d, h, 0.05), mat(def.color ?? 0x66b383, { rough: 0.6 }), [0, 0, 0]);
  put(g, slab(w - 0.08, d - 0.08, 0.012, 0.03), RUBBER, [0, h - 0.004, 0], { cast: false });
  put(g, slab(0.95, d - 0.08, 0.016, 0.03), WOOD, [0, h - 0.004, 0], { cast: false });
  for (const x of [-0.24, 0, 0.24]) put(g, box(0.006, 0.002, d - 0.14), mat(PAL.wood, { rough: 0.8 }), [x, h + 0.013, 0], { cast: false });
  liveBar(live, h + PLATE_R + 0.008, barZ, 0.6, ['red', 'red', 'yellow']);
  // 구석의 초크 그릇.
  put(g, cyl(0.1, 0.075, 0.07, 14), WHITE, [-w / 2 + 0.2, h + 0.04, -d / 2 + 0.2]);
  put(g, cyl(0.085, 0.085, 0.01, 14), mat(0xf4f1ea, { rough: 1 }), [-w / 2 + 0.2, h + 0.072, -d / 2 + 0.2], { cast: false });
}

// ---------- 러닝머신 ----------
// 원점은 발판 한가운데, +z 가 앞(계기판 쪽). 구성원은 발판 위에서 앞을 보고 뛴다. 벨트의 줄무늬가 뒤로 흐른다.
export const TREADMILL = { len: 1.2, w: 0.58, deck: 0.1, stand: -0.1 };

// 살아 움직이는 기구(화면이 프레임마다 부른다). drive 는 그 기구를 쓰는 구성원이 주는 값:
// 러닝머신은 뛰는 정도(0 ~ 1), 샌드백은 주먹이 닿는 순간의 세기(0 ~ 1). 아직 움직이는 중이면 true 를 돌려준다.
export interface GymProp {
  kind: 'treadmill' | 'bag';
  update(dt: number, drive: number): boolean;
}

function buildTreadmill(def: FurnitureDef, g: THREE.Group, live: THREE.Group): void {
  const frame = mat(def.color ?? 0x5b86c9, { rough: 0.45 });
  const dark = mat(0x3d434f, { rough: 0.85 });
  const { len, w, deck } = TREADMILL;
  put(g, slab(w + 0.34, len + 0.3, 0.025, 0.06), RUBBER, [0, 0, 0.02], { cast: false });
  // Tripo 모델이 있으면 몸체는 모델로, 벨트 줄무늬만 코드로 그린다.
  const model = propModel('treadmill', def.color ?? 0x5b86c9);
  if (model) {
    live.add(model);
    addBeltStripes(live, { width: 0.22, y: 0.119, z: -0.15, len: 0.74 });
    return;
  }
  // 발판: 양옆 테와 그 사이의 벨트, 앞뒤 굴림대.
  for (const x of [-w / 2 + 0.035, w / 2 - 0.035]) put(g, rbox(0.07, deck, len, 0.025), frame, [x, deck / 2 + 0.02, 0]);
  const beltW = w - 0.14;
  const beltLen = len - 0.26;
  const beltZ = -0.13 + 0.02;
  put(g, box(beltW, deck - 0.02, beltLen), dark, [0, deck / 2 + 0.02, beltZ]);
  put(g, cyl(deck / 2 - 0.005, deck / 2 - 0.005, beltW, 12), dark, [0, deck / 2 + 0.02, beltZ - beltLen / 2], { rot: SIDE });
  // 앞쪽 모터 덮개.
  put(g, rbox(w, 0.17, 0.26, 0.04), frame, [0, 0.105, len / 2 - 0.13]);
  // 기둥 둘(조금 뒤로 누웠다)과 계기판, 손잡이.
  // 계기판은 낮게 둔다(높으면 카메라에서 볼 때 뛰는 구성원의 얼굴을 가린다).
  const lean = -0.14;
  const postH = 0.28;
  const postZ = len / 2 - 0.1;
  const topY = 0.18 + postH;
  for (const x of [-w / 2 + 0.04, w / 2 - 0.04]) {
    put(g, rbox(0.045, postH, 0.045, 0.014), frame, [x, 0.18 + postH / 2, postZ + (lean * postH) / 2], { rot: [lean, 0, 0] });
    put(g, cyl(0.016, 0.016, 0.3, 8), STEEL, [x, topY - 0.05, postZ - 0.2], { rot: [Math.PI / 2 - 0.1, 0, 0] });
  }
  put(g, rbox(w - 0.02, 0.12, 0.05, 0.02), dark, [0, topY + 0.03, postZ - 0.045], { rot: [-0.7, 0, 0] });
  put(g, rbox(w - 0.2, 0.06, 0.012, 0.01, 1), mat(0x9fd0ea, { rough: 0.3 }), [0, topY + 0.035, postZ - 0.072], { rot: [-0.7, 0, 0], cast: false });
  addBeltStripes(live, { width: beltW - 0.05, y: deck + 0.0125, z: beltZ, len: beltLen });
}

// 벨트 줄무늬: 뛰는 사람이 있으면 뒤(−z)로 흐르고, 뒤 끝에서 사라져 앞에서 다시 나온다.
function addBeltStripes(live: THREE.Group, belt: { width: number; y: number; z: number; len: number }): void {
  const { z: beltZ, len: beltLen } = belt;
  const stripes: THREE.Mesh[] = [];
  const stripeMat = mat(0x8c93a1, { rough: 0.9 });
  const COUNT = 6;
  for (let i = 0; i < COUNT; i++) stripes.push(put(live, box(belt.width, 0.003, 0.014), stripeMat, [0, belt.y, 0], { cast: false }));
  let offset = 0;
  let speed = 0;
  const place = (): void => {
    stripes.forEach((stripe, i) => {
      const along = (((i / COUNT) * beltLen + offset) % beltLen + beltLen) % beltLen;
      stripe.position.z = beltZ + beltLen / 2 - along;
    });
  };
  place();
  const prop: GymProp = {
    kind: 'treadmill',
    update(dt, drive) {
      speed += (1.5 * drive - speed) * (1 - Math.exp(-dt * 3));
      if (speed < 0.01 && drive === 0) {
        speed = 0;
        return false;
      }
      offset += speed * dt;
      place();
      return true;
    },
  };
  live.userData.gymProp = prop;
}

// ---------- 샌드백 ----------
// 원점은 샌드백 바로 아래 바닥. 구성원은 −z 쪽에 서서 +z(샌드백)를 보고 친다. 기둥은 옆(+x)에 선다.
// R 은 샌드백 반지름, stand 는 서는 자리(가운데에서), hitY 는 주먹이 닿는 높이.
export const BAG = { r: 0.15, stand: 0.62, hitY: 0.46, top: 0.9, bottom: 0.22, pivot: 1.5 };

function buildPunchBag(def: FurnitureDef, g: THREE.Group, live: THREE.Group): void {
  const frame = mat(0x8f9db3, { rough: 0.5 });
  const { r, top, bottom, pivot } = BAG;
  const postX = 0.62;
  put(g, slab(1.5, 1.7, 0.025, 0.06), RUBBER, [0.2, 0, -0.2], { cast: false });
  // 받침과 기둥, 위로 뻗은 팔, 버팀대.
  put(g, rbox(0.5, 0.05, 0.6, 0.02), frame, [postX, 0.045, 0]);
  put(g, rbox(0.08, pivot + 0.03, 0.08, 0.02), frame, [postX, (pivot + 0.03) / 2 + 0.02, 0]);
  put(g, rbox(postX + 0.12, 0.07, 0.07, 0.02), frame, [postX / 2 - 0.02, pivot + 0.03, 0]);
  put(g, rbox(0.34, 0.05, 0.05, 0.015), frame, [postX - 0.13, pivot - 0.1, 0], { rot: [0, 0, Math.PI / 4] });
  // 매달린 것(쇠사슬과 샌드백)은 걸이를 축으로 흔들린다.
  const swing = new THREE.Group();
  swing.position.set(0, pivot, 0);
  live.add(swing);
  const leather = mat(def.color ?? 0xe2574c, { rough: 0.6 });
  const mid = (top + bottom) / 2 - pivot;
  // Tripo 모델이 있으면 자루를 모델로 그리고, 모델 꼭대기에서 걸이까지 사슬만 잇는다.
  const bagModel = propModel('punchBag', def.color ?? 0xe2574c);
  if (bagModel) {
    bagModel.position.y = bottom - 0.02 - pivot;
    swing.add(bagModel);
    const bagTop = bottom - 0.02 + 0.9 * 0.996 - 0.04;
    put(swing, cyl(0.008, 0.008, pivot - bagTop, 6), STEEL, [0, (bagTop - pivot) / 2, 0], { cast: false });
    put(swing, torus(0.022, 0.006, Math.PI * 2, 10), STEEL, [0, -0.02, 0], { cast: false });
  } else {
    put(swing, cyl(r, r, top - bottom, 20), leather, [0, mid, 0]);
    put(swing, ball(r, 20, 10), leather, [0, bottom - pivot, 0], { scale: [1, 0.35, 1] });
    put(swing, cyl(r * 0.45, r, 0.07, 20), leather, [0, top - pivot + 0.035, 0]);
    for (const y of [top - 0.1, bottom + 0.1]) put(swing, cyl(r + 0.004, r + 0.004, 0.035, 20), WHITE, [0, y - pivot, 0], { cast: false });
    put(swing, cyl(0.008, 0.008, pivot - top - 0.07, 6), STEEL, [0, (top + 0.07 - pivot) / 2, 0], { cast: false });
    put(swing, torus(0.022, 0.006, Math.PI * 2, 10), STEEL, [0, -0.02, 0], { cast: false });
  }
  // 맞으면 밀려났다가 되돌아오며 몇 번 흔들리다 멈춘다(덜 막힌 용수철).
  let angle = 0;
  let vel = 0;
  const prop: GymProp = {
    kind: 'bag',
    update(dt, drive) {
      const step = Math.min(dt, 1 / 30);
      vel += (30 * drive - 34 * angle - 2.6 * vel) * step;
      angle += vel * step;
      if (drive === 0 && Math.abs(angle) < 0.002 && Math.abs(vel) < 0.01) {
        angle = vel = 0;
        swing.rotation.x = 0;
        return false;
      }
      swing.rotation.x = -angle;
      return true;
    },
  };
  live.userData.gymProp = prop;
}

// ---------- 덤벨 자리 ----------
// 작은 매트와 그 앞 받침대의 덤벨 한 쌍. 구성원은 매트에 서서 덤벨을 한 팔씩 번갈아 들어 올린다(덤벨컬).
// 받침대의 덤벨은 누가 들고 있는 동안 숨는다(userData.liftBar. 바벨과 같다).
const DUMBBELL = { r: 0.048, head: 0.05, grip: 0.065, color: 0x5b86c9 };

// 덤벨 하나: 가운데가 원점이고 손잡이가 z 방향이다.
function heldDumbbell(parent: THREE.Object3D, color: number): void {
  const head = mat(color, { rough: 0.7 });
  put(parent, cyl(0.013, 0.013, DUMBBELL.grip * 2, 8), STEEL, [0, 0, 0], { rot: [Math.PI / 2, 0, 0], cast: false });
  for (const side of [-1, 1]) put(parent, cyl(DUMBBELL.r, DUMBBELL.r, DUMBBELL.head, 8), head, [0, 0, side * (DUMBBELL.grip + DUMBBELL.head / 2 - 0.005)], { rot: [Math.PI / 2, 0, 0] });
}

// 손에 드는 덤벨(유령·동물이 쓴다).
export function makeDumbbell(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'heldDumbbell';
  heldDumbbell(g, DUMBBELL.color);
  return g;
}

// 손에 끼는 권투 글러브. 가운데가 원점이고 +z 가 주먹 쪽이다. tip 은 가운데에서 주먹 끝까지의 거리.
export const GLOVE = { r: 0.068, tip: 0.075 };
export function makeGlove(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'glove';
  const red = mat(0xe2574c, { rough: 0.55 });
  put(g, ball(GLOVE.r, 16, 12), red, [0, 0, 0.007], { scale: [1, 0.95, 1.08] });
  put(g, ball(0.03, 10, 8), red, [0.05, -0.01, 0.01]);
  put(g, cyl(0.046, 0.05, 0.04, 14), WHITE, [0, 0, -0.06], { rot: [Math.PI / 2, 0, 0], cast: false });
  return g;
}

// ---------- 인클라인 벤치 ----------
// 원점은 앉는 판 한가운데, +z 가 발 쪽. 등판은 뒤(−z)로 비스듬히 누워 있다(lean: 선 자세에서 누운 각도).
// 구성원은 앉아서 등을 기대고 덤벨 둘을 위로 민다(인클라인 덤벨 프레스). 옆 바닥의 덤벨은 들고 있는 동안 숨는다.
export const INCLINE = { seatY: 0.25, lean: 0.62, back: 0.2 };

function buildInclineBench(def: FurnitureDef, g: THREE.Group, live: THREE.Group): void {
  const frame = mat(def.color ?? 0xea8a78, { rough: 0.45 });
  const { seatY, lean, back } = INCLINE;
  put(g, slab(1.5, 1.55, 0.025, 0.06), RUBBER, [-0.05, 0, -0.1], { cast: false });
  addBenchDumbbells(live);
  // Tripo 모델이 있으면 벤치 몸체를 모델로 그린다(앉는 판이 앞, 등판이 뒤).
  const model = propModel('inclineBench', def.color ?? 0xea8a78);
  if (model) {
    model.position.z = -0.3;
    live.add(model);
    return;
  }
  // 바닥 뼈대와 앞뒤 발.
  put(g, rbox(0.09, 0.05, 1.0, 0.02), frame, [0, 0.045, -0.22]);
  for (const z of [0.26, -0.7]) put(g, rbox(0.42, 0.045, 0.08, 0.018), frame, [0, 0.045, z]);
  // 앉는 판(앞이 조금 들렸다)과 그 기둥.
  put(g, rbox(0.07, seatY - 0.06, 0.07, 0.018), frame, [0, (seatY - 0.06) / 2 + 0.03, 0.12]);
  put(g, rbox(0.3, 0.07, 0.34, 0.03), PADDING, [0, seatY, 0.06], { rot: [-0.1, 0, 0] });
  // 등판: 앉는 판 뒤끝에서 비스듬히 올라간다. 뒤에서 기둥이 받친다.
  const len = 0.62;
  const footY = seatY + 0.02;
  const footZ = -back + 0.06;
  put(g, rbox(0.3, len, 0.07, 0.03), PADDING, [0, footY + (len / 2) * Math.cos(lean), footZ - (len / 2) * Math.sin(lean)], { rot: [-lean, 0, 0] });
  const propY = footY + len * 0.62 * Math.cos(lean) - 0.05;
  const propZ = footZ - len * 0.62 * Math.sin(lean) - 0.05;
  put(g, rbox(0.07, propY, 0.07, 0.018), frame, [0, propY / 2 + 0.02, propZ]);
}

// 벤치 옆 바닥에 내려놓은 덤벨 한 쌍.
function addBenchDumbbells(live: THREE.Group): void {
  const pair = new THREE.Group();
  pair.userData.liftBar = true;
  for (const z of [0.2, 0.42]) {
    const one = new THREE.Group();
    one.position.set(-0.42, 0.027 + DUMBBELL.r, z);
    one.rotation.y = Math.PI / 2 - 0.2;
    heldDumbbell(one, DUMBBELL.color);
    pair.add(one);
  }
  live.add(pair);
}

function buildCurlMat(def: FurnitureDef, g: THREE.Group, live: THREE.Group): void {
  put(g, slab(0.95, 0.9, 0.025, 0.06), mat(def.color ?? 0x8fc4bb, { rough: 1 }), [0, 0, 0.08], { cast: false });
  // 받침대: 덤벨이 굴러가지 않게 양옆을 받친 낮은 나무틀.
  const z = 0.4;
  put(g, rbox(0.62, 0.035, 0.26, 0.012), WOOD, [0, 0.04, z]);
  for (const x of [-0.31, 0, 0.31]) put(g, rbox(0.03, 0.06, 0.26, 0.01), WOOD, [x, 0.065, z]);
  const pair = new THREE.Group();
  pair.userData.liftBar = true;
  for (const x of [-0.155, 0.155]) {
    const one = new THREE.Group();
    one.position.set(x, 0.058 + DUMBBELL.r, z);
    heldDumbbell(one, DUMBBELL.color);
    pair.add(one);
  }
  live.add(pair);
}

// ---------- 덤벨 선반 ----------
function dumbbell(parent: THREE.Object3D, x: number, y: number, z: number, r: number, color: number, tilt: number): void {
  const pivot = new THREE.Group();
  pivot.position.set(x, y, z);
  pivot.rotation.x = tilt;
  const head = mat(color, { rough: 0.7 });
  put(pivot, cyl(0.014, 0.014, 0.2, 8), STEEL, [0, 0, 0], { rot: [Math.PI / 2, 0, 0], cast: false });
  for (const side of [-1, 1]) put(pivot, cyl(r, r, 0.075, 6), head, [0, 0, side * 0.1], { rot: [Math.PI / 2, 0, 0] });
  parent.add(pivot);
}

function buildDumbbellRack(def: FurnitureDef, g: THREE.Group): void {
  const w = def.size?.[0] ?? 2.4;
  const frame = mat(def.color ?? 0x8f9db3, { rough: 0.5 });
  for (const x of [-w / 2 + 0.06, w / 2 - 0.06]) {
    put(g, rbox(0.07, 0.62, 0.07, 0.018), frame, [x, 0.33, -0.12]);
    put(g, rbox(0.07, 0.05, 0.52, 0.018), frame, [x, 0.045, 0]);
    put(g, rbox(0.06, 0.05, 0.36, 0.014), frame, [x, 0.3, 0.04], { rot: [0.35, 0, 0] });
    put(g, rbox(0.06, 0.05, 0.36, 0.014), frame, [x, 0.56, -0.02], { rot: [0.35, 0, 0] });
  }
  // 비스듬한 두 단. 위는 가벼운 것, 아래는 무거운 것.
  const tiers: Array<{ y: number; z: number; sizes: number[]; colors: number[] }> = [
    { y: 0.56, z: -0.02, sizes: [0.045, 0.05, 0.055, 0.06, 0.065, 0.07], colors: [0xf2b6b0, 0xf2b6b0, 0xe9b44c, 0xe9b44c, 0x9ccb7e, 0x9ccb7e] },
    { y: 0.3, z: 0.04, sizes: [0.075, 0.08, 0.085, 0.09, 0.095], colors: [0x7fb8d8, 0x7fb8d8, 0x9b87c4, 0x9b87c4, 0xea8a78] },
  ];
  for (const tier of tiers) {
    put(g, rbox(w - 0.1, 0.03, 0.3, 0.012), frame, [0, tier.y, tier.z], { rot: [0.35, 0, 0] });
    const span = w - 0.5;
    tier.sizes.forEach((r, i) => {
      const x = -span / 2 + (span * i) / (tier.sizes.length - 1);
      dumbbell(g, x, tier.y + 0.02 + r, tier.z, r, tier.colors[i], 0.35);
    });
  }
}

// ---------- 원판 거치대 ----------
function buildPlateTree(g: THREE.Group): void {
  const frame = mat(0x8f9db3, { rough: 0.5 });
  put(g, rbox(0.56, 0.05, 0.09, 0.018), frame, [0, 0.045, 0]);
  put(g, rbox(0.09, 0.05, 0.5, 0.018), frame, [0, 0.045, 0]);
  put(g, rbox(0.07, 0.95, 0.07, 0.018), frame, [0, 0.5, 0]);
  const rows: Array<[number, PlateColor[]]> = [
    [0.28, ['red', 'red']],
    [0.72, ['blue', 'yellow']],
  ];
  for (const [y, colors] of rows) {
    put(g, cyl(0.016, 0.016, 0.56, 8), STEEL, [0, y, 0], { rot: SIDE, cast: false });
    for (const side of [-1, 1]) {
      let x = 0.06;
      for (const color of side > 0 ? colors : [...colors].reverse()) {
        const t = PLATE_T[color];
        plate(g, color, side * (x + t / 2), y, 0);
        x += t + 0.004;
      }
    }
  }
}

// ---------- 거울 ----------
// 벽에 세워 붙인 큰 거울. 진짜로 비추지는 않는다: 옅은 하늘빛 유리에 비스듬한 빛줄기를 그려 거울처럼 읽히게 한다.
let sharedGlass: THREE.MeshStandardMaterial | null = null;
function glassMaterial(): THREE.MeshStandardMaterial {
  if (sharedGlass) return sharedGlass;
  const map = canvasTexture(256, 256, (c, w, h) => {
    const grad = c.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#dcecf2');
    grad.addColorStop(0.6, '#c9dfe8');
    grad.addColorStop(1, '#b9cfd6');
    c.fillStyle = grad;
    c.fillRect(0, 0, w, h);
    c.fillStyle = 'rgba(255, 255, 255, 0.5)';
    for (const [x, wide] of [
      [40, 26],
      [84, 10],
      [176, 18],
    ]) {
      c.beginPath();
      c.moveTo(x, h);
      c.lineTo(x + wide, h);
      c.lineTo(x + wide + 90, 0);
      c.lineTo(x + 90, 0);
      c.closePath();
      c.fill();
    }
  });
  sharedGlass = new THREE.MeshStandardMaterial({ map, roughness: 0.18, metalness: 0.1 });
  return sharedGlass;
}

function buildMirror(def: FurnitureDef, g: THREE.Group): void {
  const [w, h] = def.size ?? [1.5, 1.6];
  const bottom = 0.22;
  // 얇은 흰 틀 하나에 통유리.
  put(g, rbox(w, h, 0.03, 0.012), WHITE, [0, bottom + h / 2, 0.015]);
  // 반사 무늬는 폭 1.8 마다 되풀이한다(넓은 거울에서 늘어나지 않게).
  const pane = new THREE.PlaneGeometry(w - 0.08, h - 0.08);
  const glass = glassMaterial();
  if (glass.map) glass.map.wrapS = THREE.RepeatWrapping;
  const uv = pane.attributes.uv as THREE.BufferAttribute;
  const repeat = Math.max(1, Math.round(w / 1.8));
  for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * repeat);
  put(g, pane, glass, [0, bottom + h / 2, 0.0315], { cast: false });
}

// ---------- 매트 ----------
function buildGymMat(def: FurnitureDef, g: THREE.Group): void {
  const [w, d] = def.size ?? [2, 2];
  put(g, slab(w, d, 0.02, 0.06), mat(def.color ?? 0x7fb8d8, { rough: 1 }), [0, 0, 0], { cast: false });
}

const YOGA = { w: 0.62, d: 1.5, h: 0.036 };
function buildYogaMat(def: FurnitureDef, g: THREE.Group): void {
  const color = def.color ?? 0x9b87c4;
  // 큰 스트레칭 매트(윗면 2cm) 위에 깔린다. 윗면 높이가 같으면 두 면이 겹쳐 우글거리므로 그보다 두껍게 한다.
  const top = YOGA.h;
  put(g, slab(YOGA.w, YOGA.d, top, 0.05), mat(color, { rough: 1 }), [0, 0, 0], { cast: false });
  put(g, slab(YOGA.w - 0.1, YOGA.d - 0.1, 0.004, 0.03), mat(new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.3).getHex(), { rough: 1 }), [0, top - 0.001, 0], { cast: false });
  // 발치에 말아 둔 수건과 물병.
  if ((def.variant ?? 0) % 2 === 0) {
    put(g, cyl(0.055, 0.055, 0.34, 12), mat(0xfdfbf5, { rough: 1 }), [0, top + 0.058, -YOGA.d / 2 + 0.12], { rot: SIDE });
  } else {
    put(g, cyl(0.035, 0.035, 0.16, 10), mat(0x7fb8d8, { rough: 0.3 }), [YOGA.w / 2 - 0.1, top + 0.083, -YOGA.d / 2 + 0.12]);
    put(g, cyl(0.02, 0.02, 0.04, 8), WHITE, [YOGA.w / 2 - 0.1, top + 0.183, -YOGA.d / 2 + 0.12], { cast: false });
  }
}

// ---------- 정수기 ----------
function buildWaterCooler(g: THREE.Group): void {
  const model = propModel('waterCooler');
  if (model) {
    g.add(model);
    return;
  }
  put(g, rbox(0.36, 0.86, 0.34, 0.04), WHITE, [0, 0.45, 0]);
  put(g, rbox(0.3, 0.2, 0.03, 0.012, 1), mat(0xdfe8e6, { rough: 0.6 }), [0, 0.62, 0.165], { cast: false });
  put(g, rbox(0.045, 0.05, 0.04, 0.01, 1), mat(0x5b86c9, { rough: 0.5 }), [-0.07, 0.66, 0.19], { cast: false });
  put(g, rbox(0.045, 0.05, 0.04, 0.01, 1), mat(0xea8a78, { rough: 0.5 }), [0.07, 0.66, 0.19], { cast: false });
  put(g, rbox(0.28, 0.02, 0.1, 0.008, 1), STEEL, [0, 0.52, 0.2], { cast: false });
  // 물통.
  const water = mat(0x9fd0ea, { rough: 0.15 });
  put(g, cyl(0.07, 0.11, 0.08, 16), water, [0, 0.92, 0]);
  put(g, cyl(0.145, 0.145, 0.3, 18), water, [0, 1.11, 0]);
  put(g, ball(0.145, 18, 10), water, [0, 1.26, 0], { scale: [1, 0.45, 1] });
  // 옆에 꽂힌 종이컵 줄.
  put(g, cyl(0.035, 0.03, 0.26, 10), mat(0xfdfbf5, { rough: 0.9 }), [0.215, 0.6, 0.06]);
}

// ---------- 케틀벨, 짐볼 ----------
function buildKettlebells(g: THREE.Group): void {
  const sizes: Array<[number, number]> = [
    [0.085, 0xf2b6b0],
    [0.1, 0xe9b44c],
    [0.115, 0x7fb8d8],
  ];
  sizes.forEach(([r, color], i) => {
    const x = -0.28 + i * 0.28;
    // Tripo 모델(폭 0.78)이 있으면 몸통 지름이 2r 이 되게 줄여 놓는다.
    const model = propModel('kettlebell', color, (2 * r) / 0.78);
    if (model) {
      model.position.x = x;
      model.rotation.y = 0.3 - i * 0.35;
      g.add(model);
      return;
    }
    const m = mat(color, { rough: 0.6 });
    put(g, ball(r, 16, 12), m, [x, r * 0.92, 0], { scale: [1, 0.92, 1] });
    put(g, torus(r * 0.62, 0.018, Math.PI, 12), m, [x, r * 1.6, 0]);
  });
}

function buildGymBall(def: FurnitureDef, g: THREE.Group): void {
  const r = 0.27 * (def.scale ?? 1);
  const color = def.color ?? 0x9b87c4;
  put(g, torus(r * 0.55, 0.03, Math.PI * 2, 18), WHITE, [0, 0.03, 0], { rot: [Math.PI / 2, 0, 0], cast: false });
  put(g, ball(r, 24, 16), mat(color, { rough: 0.45 }), [0, r + 0.02, 0]);
}

// 일하는 자리의 자세: 기구마다 그 운동을 한다(ghost.ts·model.ts 의 같은 이름 자세).
const INCLINE_PRESS = { think: 'incline', type: 'incline', read: 'incline' };
const DEADLIFT = { think: 'deadlift', type: 'deadlift', read: 'deadlift' };
const RUN = { think: 'run', type: 'run', read: 'run' };
const PUNCH = { think: 'punch', type: 'punch', read: 'punch' };
const CURL = { think: 'curl', type: 'curl', read: 'curl' };

export const GYM_CATALOG: Record<GymFurnitureKind, CatalogEntry> = {
  inclineBench: {
    footprint: () => [
      { x: 0, z: -0.2, w: 0.36, d: 1.05 },
      { x: -0.42, z: 0.31, w: 0.3, d: 0.5 },
    ],
    spots: () => [
      {
        kind: 'desk',
        at: [0.6, 0.35],
        facing: 0,
        seat: { at: [0, 0.04], height: INCLINE.seatY + 0.04, facing: 0, dangle: true },
        act: INCLINE_PRESS,
      },
    ],
    build: (def, ctx) => withGroups(def, ctx, (g, live) => buildInclineBench(def, g, live)),
  },
  liftPlatform: {
    // 바벨만 막는다(단 위로는 걸어 다닌다).
    footprint: () => [{ x: 0, z: PLATFORM.barZ, w: 1.75, d: 0.12 }],
    spots: () => [{ kind: 'desk', at: [0, -0.2], facing: 0, act: DEADLIFT }],
    build: (def, ctx) => withGroups(def, ctx, (g, live) => buildLiftPlatform(def, g, live)),
  },
  treadmill: {
    // 앞쪽(모터 덮개와 기둥)만 막는다. 뒤에서 발판으로 걸어 올라간다.
    footprint: () => [{ x: 0, z: TREADMILL.len / 2 - 0.12, w: TREADMILL.w, d: 0.3 }],
    spots: () => [{ kind: 'desk', at: [0, TREADMILL.stand], facing: 0, act: RUN }],
    build: (def, ctx) => withGroups(def, ctx, (g, live) => buildTreadmill(def, g, live)),
  },
  punchBag: {
    footprint: () => [
      { x: 0, z: 0, w: 0.32, d: 0.32 },
      { x: 0.62, z: 0, w: 0.5, d: 0.6 },
    ],
    spots: () => [{ kind: 'desk', at: [0, -BAG.stand], facing: 0, act: PUNCH }],
    build: (def, ctx) => withGroups(def, ctx, (g, live) => buildPunchBag(def, g, live)),
  },
  curlMat: {
    footprint: () => [{ x: 0, z: 0.4, w: 0.66, d: 0.28 }],
    spots: () => [{ kind: 'desk', at: [0, -0.02], facing: 0, act: CURL }],
    build: (def, ctx) => withGroups(def, ctx, (g, live) => buildCurlMat(def, g, live)),
  },
  dumbbellRack: {
    footprint: (def) => [{ x: 0, z: 0, w: def.size?.[0] ?? 2.4, d: 0.52 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildDumbbellRack(def, g)),
  },
  plateTree: {
    footprint: () => [{ x: 0, z: 0, w: 0.6, d: 0.45 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildPlateTree(g)),
  },
  gymMirror: {
    footprint: () => [],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildMirror(def, g)),
  },
  gymMat: {
    footprint: () => [],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildGymMat(def, g)),
  },
  // 쉬는 자리: 매트에 앉는다.
  yogaMat: {
    footprint: () => [],
    spots: () => [
      {
        kind: 'rest',
        at: [0, 0.1],
        facing: 0,
        seat: { at: [0, 0.1], height: YOGA.h + 0.004, facing: 0, dangle: false },
      },
    ],
    build: (def, ctx) => withGroups(def, ctx, (g) => buildYogaMat(def, g)),
  },
  waterCooler: {
    footprint: () => [{ x: 0, z: 0, w: 0.5, d: 0.36 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildWaterCooler(g)),
  },
  kettlebells: {
    footprint: () => [{ x: 0, z: 0, w: 0.85, d: 0.26 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildKettlebells(g)),
  },
  gymBall: {
    footprint: () => [{ x: 0, z: 0, w: 0.5, d: 0.5 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildGymBall(def, g)),
  },
};
