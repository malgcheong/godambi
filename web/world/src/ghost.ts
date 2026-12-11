// 둥근 유령 캐릭터. 모두 같은 모양이고 색만 다르다.
// 머리와 몸이 한 덩어리인 동그란 몸, 물결치는 치맛단, 점 두 개 눈, 볼 터치, 작은 팔 두 개.
// 수달 모델(model.ts)과 같은 겉면(root, hit, look.accent, busy, update, anchor)을 갖고 있어
// main.ts 가 둘을 바꿔 끼울 수 있다. 덩어리 수를 적게(그리기 여섯 번) 유지한다.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { CharacterInput } from './character';
import { Fullness } from './belly';
import { ball, capsule } from './kit';
import { rimLit } from './skin';
import type { Gear } from './gear';
import { BAG, GLOVE, makeBarbell, makeDumbbell, makeGlove } from './furniture-gym';
import type { Seat } from './room';
import { type Animation, BLOCK_TOP, GLIDE, OUT_SECS, START_AT, WALK_SPEED } from './sim';
import { CRASH_MAT_H, type WallKind, standZ, wallPath } from './climb-walls';

// main.ts 가 캐릭터에게 바라는 겉면. 사람 캐릭터(Character)도 그대로 맞는다.
export interface Avatar {
  readonly root: THREE.Object3D;
  readonly hit: THREE.Mesh;
  readonly look: { accent: number };
  busy: boolean;
  busyWhy: string;
  update(dt: number, time: number, input: CharacterInput): void;
  anchor(out: THREE.Vector3): THREE.Vector3;
  // 마우스를 올리면 커지고(없는 아바타는 무시), 누르면 한 번 통 튄다.
  setHover?(on: boolean): void;
  poke?(): void;
  // 일을 마쳤을 때 잠깐 반가운 표정을 짓는다(지원하는 모델만).
  celebrate?(): void;
  // 컨텍스트가 찬 정도(0~1)만큼 배가 불러오고, 압축되면 뿅 하고 빠진다(belly.ts).
  setFull?(amount: number): void;
  burp?(): void;
  // 들어 옮기기와 합치기(carry.ts)가 쓰는 자세와 효과. 없는 아바타는 위치만 옮겨진다.
  // `speed` 는 들려 움직이는 빠르기(m/s): 빠를수록 더 늘어나고 더 버둥거린다.
  carry?(mode: CarryMode | null, speed?: number): void;
  // 세로로 출렁이게 한 번 친다(음수면 납작해졌다가 튀어 오른다). 땅에 닿을 때, 받아먹을 때.
  bump?(amount: number): void;
  // 몸이 잠깐 이 색으로 빛났다가 돌아온다(합쳐진 세션의 색을 받아들일 때).
  flash?(color: number): void;
  // 머리 꼭대기(손이 잡는 곳)의 세계 좌표.
  top?(out: THREE.Vector3): THREE.Vector3;
  // 손에 바벨을 들고 있는가(그 기구에 놓인 바벨을 숨긴다).
  readonly holding?: boolean;
  // 헬스장 기구를 움직이는 값: 러닝머신에서 뛰는 정도(0 ~ 1)와 샌드백에 주먹이 닿는 순간의 세기(0 ~ 1).
  readonly gym?: { run: number; hit: number };
}

// 들어 옮기기·합치기 동안의 자세.
//   held: 머리를 잡혀 대롱대롱 매달려 버둥거린다(처음엔 깜짝 놀란다).
//   reach: 들린 채 받을 세션 위에 떠서 아래를 내려다보며 팔을 뻗는다.
//   beckon: (받을 세션) 위를 올려다보며 두 팔을 들어 받을 준비를 한다.
//   dive: 눈을 꼭 감고 두 팔을 머리 위로 모아 쏙 들어간다.
//   happy: (받은 세션) 눈웃음 짓고 통통 튀며 좋아한다.
//   toss · wave: 사람 체형 배달꾼(clerk.ts)이 구슬을 던지기 · 한 손 흔들며 나가기.
export type CarryMode = 'held' | 'reach' | 'beckon' | 'dive' | 'happy' | 'toss' | 'wave';

// 마우스를 올렸을 때 커지는 정도, 눌렀을 때 튀는 정도와 시간.
const HOVER_GROW = 0.28;
// 자리에 앉고 일어나는 데 드는 시간의 아래위 한계(초).
const SEAT_MIN_SECS = 0.25;
const SEAT_MAX_SECS = 1.2;
const POKE_GROW = 0.2;
const POKE_SECS = 0.32;

export interface GhostLook {
  // 몸 색.
  body: number;
  // 이름표와 선택 고리 색.
  accent: number;
  // 방마다 머리에 쓰는 것(동물 모델만, gear.ts). 색은 accent.
  gear?: Gear;
}

// 생김새가 없는 세션의 몸 색(순서대로). 앞 넷은 사람 캐릭터의 기본 옷 색과 같다.
export const GHOST_COLORS = [0x5b86c9, 0xea8a78, 0xe9b44c, 0x66b383, 0x9b87c4, 0x5fb3b0, 0xe58fb4, 0x8a9bd6, 0xd98a52, 0x8fbf6a];

// 몸 치수(바닥 = 치맛단 끝이 y = 0).
const RADIUS = 0.29;
const DOME_Y = 0.42;
const HEIGHT = DOME_Y + RADIUS;
// 몸 전체 배율. 소파에 넷이 나란히 앉아도 서로 덜 겹치게 조금 줄인다.
const SIZE = 0.9;
// 서 있을(떠 있을) 때 바닥에서 뜬 높이.
const HOVER = 0.13;
// 치맛단 물결 수와 높이.
const LOBES = 6;
const HEM_WAVE = 0.045;
// 이름표를 머리 꼭대기에서 띄우는 거리.
const LABEL_GAP = 0.2;
// 가만히 있는 동안 머리가 이름표 자리에서 이만큼 넘게 벗어나면 이름표를 다시 맞춘다.
const LABEL_SLACK = 0.18;

// ---------- 모양(유령끼리 함께 쓴다) ----------

// 유령 몸 하나의 생김새.
interface Shape {
  body: THREE.BufferGeometry;
  // 몸에 칠한 무늬. 있으면 몸 색은 흰색에 이 그림을 곱한다(유령은 없다).
  coat: THREE.Texture | null;
  // 치맛단이 빙글 도는지.
  spin: boolean;
  // 서 있을 때 떠 있는 높이.
  hover: number;
  // 머리 꼭대기 높이.
  height: number;
  eyeX: number;
  eyeY: number;
  eyeScale: number;
  // 몸 앞면의 한 점: 좌우 x, 높이 y 에서 겉면까지의 z.
  surfaceZ(x: number, y: number): number;
  // 눈·볼이 겉면을 따라 돌아앉는 각도. 없으면 겉면 기울기로 잰다.
  yawAt?(x: number): number;
  blush: [number, number] | null;
  mouthY: number | null;
  // 작은 팔: 어깨 자리, 그 안에서 덩어리 자리, 모양, 색(null 이면 몸 색).
  nub: { at: [number, number, number]; off: [number, number, number]; geo: THREE.BufferGeometry; color: number | null };
  // 팔을 내린 평소 각도에 더하는 값.
  nubRest: number;
}

let ghostShape: Shape | null = null;
// 생김새마다 한 번만 만드는 얼굴(눈, 볼).
const faces = new Map<Shape, { eyes: THREE.BufferGeometry; blush: THREE.BufferGeometry | null }>();
let mouthGeo: THREE.BufferGeometry | null = null;
let nubGeo: THREE.BufferGeometry | null = null;
let ringGeo: THREE.BufferGeometry | null = null;
let faceMats: { eyes: THREE.MeshStandardMaterial; blush: THREE.MeshStandardMaterial; mouth: THREE.MeshStandardMaterial } | null = null;

// 동그란 머리에서 곧게 내려와 살짝 퍼지는 몸, 아래는 안으로 말려 들어간다. 치맛단은 물결친다.
function makeBody(): THREE.BufferGeometry {
  const profile: THREE.Vector2[] = [
    new THREE.Vector2(0, 0.13),
    new THREE.Vector2(0.17, 0.1),
    new THREE.Vector2(0.27, 0.05),
    new THREE.Vector2(0.31, 0.0),
    new THREE.Vector2(0.318, 0.04),
    new THREE.Vector2(0.312, 0.13),
    new THREE.Vector2(0.302, 0.24),
    new THREE.Vector2(0.294, 0.34),
    new THREE.Vector2(RADIUS, DOME_Y),
  ];
  for (let i = 1; i <= 8; i++) {
    const a = (i / 8) * (Math.PI / 2);
    profile.push(new THREE.Vector2(i === 8 ? 0 : RADIUS * Math.cos(a), DOME_Y + RADIUS * Math.sin(a)));
  }
  const geo = new THREE.LatheGeometry(profile, LOBES * 6);
  // 치맛단 근처의 점을 둘레 방향 각도에 따라 오르내려 물결을 만든다.
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const r = Math.hypot(x, z);
    if (y > 0.16 || r < 1e-4) continue;
    const weight = Math.min(1, (0.16 - y) / 0.16) * Math.min(1, r / 0.25);
    const phi = Math.atan2(x, z);
    pos.setY(i, y + HEM_WAVE * Math.cos(LOBES * phi) * weight);
  }
  geo.computeVertexNormals();
  return geo;
}

// 몸 앞면(머리 쪽) 위의 한 점: 높이 y, 좌우 x 에서 표면까지의 z.
function surfaceZ(x: number, y: number): number {
  const r = y >= DOME_Y ? Math.sqrt(Math.max(0, RADIUS * RADIUS - (y - DOME_Y) ** 2)) : RADIUS + 0.004;
  return Math.sqrt(Math.max(0, r * r - x * x));
}

const EYE_Y = 0.47;
const EYE_X = 0.095;

// 얼굴에 붙이는 것이 겉면을 따라 돌아앉는 각도.
function yawOf(shape: Shape, x: number, y: number): number {
  if (shape.yawAt) return shape.yawAt(x);
  const e = 0.004;
  return Math.atan(-(shape.surfaceZ(x + e, y) - shape.surfaceZ(x - e, y)) / (2 * e));
}

// 눈 둘(검은 타원과 하얀 반짝임)을 한 덩어리로. 원점이 눈 높이라 세로로 줄이면 둘 다 제자리에서 감긴다.
function makeEyes(shape: Shape): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const paint = (geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry => {
    const c = new THREE.Color(color);
    const count = geo.attributes.position.count;
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) colors.set([c.r, c.g, c.b], i * 3);
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    return geo;
  };
  for (const side of [-1, 1]) {
    const k = shape.eyeScale;
    const x = side * shape.eyeX;
    const z = shape.surfaceZ(x, shape.eyeY) - 0.008;
    const yaw = yawOf(shape, x, shape.eyeY);
    const eye = new THREE.SphereGeometry(1, 12, 10);
    eye.scale(0.036 * k, 0.052 * k, 0.02);
    eye.rotateY(yaw);
    eye.translate(x, 0, z);
    parts.push(paint(eye, 0x2d2430));
    const shine = new THREE.SphereGeometry(0.011 * k, 8, 6);
    shine.translate(x + 0.012 * k, 0.018 * k, z + 0.016);
    parts.push(paint(shine, 0xffffff));
  }
  const merged = mergeGeometries(parts.map((g) => g.toNonIndexed()), false);
  for (const part of parts) part.dispose();
  if (!merged) throw new Error('유령 눈을 만들 수 없습니다');
  return merged;
}

function makeBlush(shape: Shape, at: [number, number]): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    const x = side * at[0];
    const y = at[1];
    const disc = new THREE.SphereGeometry(1, 10, 6);
    disc.scale(0.05, 0.026, 0.01);
    disc.rotateY(yawOf(shape, x, y));
    disc.translate(x, y, shape.surfaceZ(x, y) - 0.002);
    parts.push(disc.toNonIndexed());
    disc.dispose();
  }
  const merged = mergeGeometries(parts, false);
  if (!merged) throw new Error('유령 볼을 만들 수 없습니다');
  return merged;
}

function faceOf(shape: Shape): { eyes: THREE.BufferGeometry; blush: THREE.BufferGeometry | null } {
  let face = faces.get(shape);
  if (!face) {
    face = { eyes: makeEyes(shape), blush: shape.blush ? makeBlush(shape, shape.blush) : null };
    faces.set(shape, face);
  }
  return face;
}

function shared(): void {
  if (ghostShape) return;
  // 입: 작은 타원. 평소에는 납작한 선, 놀라거나 말할 때는 동그랗게 벌어진다.
  mouthGeo = new THREE.SphereGeometry(1, 10, 6);
  nubGeo = new THREE.SphereGeometry(0.07, 12, 8);
  nubGeo.scale(1, 0.8, 1);
  ghostShape = {
    body: makeBody(),
    coat: null,
    spin: true,
    hover: HOVER,
    height: HEIGHT,
    eyeX: EYE_X,
    eyeY: EYE_Y,
    eyeScale: 1,
    surfaceZ,
    yawAt: (x) => Math.asin(x / RADIUS),
    blush: [0.165, EYE_Y - 0.075],
    mouthY: EYE_Y - 0.095,
    nub: { at: [0.27, 0.27, 0.02], off: [0.05, -0.02, 0], geo: nubGeo, color: null },
    nubRest: 0,
  };
  ringGeo = new THREE.RingGeometry(0.34, 0.42, 48);
  faceMats = {
    eyes: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35 }),
    blush: new THREE.MeshStandardMaterial({ color: 0xf48f9a, roughness: 0.9, transparent: true, opacity: 0.75, depthWrite: false }),
    mouth: new THREE.MeshStandardMaterial({ color: 0x5a2f3a, roughness: 0.6 }),
  };
}

// ---------- 자세 ----------

// 자세 하나가 채우는 값들.
interface Params {
  // 떠 있는 높이에 더하는 값(m).
  lift: number;
  // 앞으로 숙임, 옆으로 기울임, 몸 돌림(라디안).
  pitch: number;
  roll: number;
  yaw: number;
  // 세로 배율(가로는 부피가 같도록 따라 바뀐다).
  squash: number;
  // 눈 뜬 정도(1 이 보통, 0 에 가까우면 감음, 1 보다 크면 놀라 동그래짐).
  eye: number;
  // 눈동자가 보는 쪽(-1 ~ 1, 왼쪽 위가 +).
  lookX: number;
  lookY: number;
  // 작은 팔: 들어 올린 각도(라디안)와 앞으로 내민 정도(-1 ~ 1).
  nubL: number;
  nubR: number;
  nubFwd: number;
  // 입 벌린 정도(0 ~ 1).
  mouth: number;
  // 치맛단이 도는 빠르기(물결이 흐르는 것처럼 보인다).
  spin: number;
  // 잿빛으로 바랜 정도(실패).
  gray: number;
  // 바라보는 쪽으로 미끄러져 나간 거리(m).
  glide: number;
  // 물속으로 더 가라앉힌 깊이(m, 잠영).
  dive: number;
  // 손에 든 바벨(헬스장): 보이는 정도(0 ~ 1), 바닥에서의 높이와 몸 앞쪽으로 떨어진 거리(m).
  // 바벨을 쥔 정도(0 ~ 1). 쥐면 두 손이 바벨로 가서 붙는다.
  grip: number;
  bar: number;
  barY: number;
  barZ: number;
  // 헬스장 기구를 움직이는 값: 러닝머신에서 뛰는 정도와 샌드백에 주먹이 닿는 순간의 세기(0 ~ 1).
  run: number;
  hit: number;
  // 손에 든 덤벨과 낀 글러브가 보이는 정도(0 ~ 1), 덤벨이 기운 각도(팔을 굽힌 만큼).
  db: number;
  glove: number;
  dbL: number;
  dbR: number;
  // 덤벨 손잡이를 좌우로 눕힌 정도(0 = 앞뒤, 1 = 좌우. 프레스는 좌우로 쥔다).
  dbTurn: number;
  // 손이 팔 자리를 떠나 한 점(뿌리 좌표, m)으로 가는 정도(0 ~ 1)와 그 점. 뛰기·치기·덤벨컬에서 손을 직접 움직인다.
  handL: number;
  handR: number;
  hLx: number;
  hLy: number;
  hLz: number;
  hRx: number;
  hRy: number;
  hRz: number;
}

const KEYS: Array<keyof Params> = ['lift', 'pitch', 'roll', 'yaw', 'squash', 'eye', 'lookX', 'lookY', 'nubL', 'nubR', 'nubFwd', 'mouth', 'spin', 'gray', 'glide', 'dive', 'grip', 'run', 'hit', 'db', 'glove', 'dbL', 'dbR', 'dbTurn', 'handL', 'handR'];
// 바벨 값은 따로 섞는다(바벨을 든 자세끼리만 평균을 낸다. 걷기와 섞일 때 바벨이 바닥으로 끌려 내려가지 않게).
const BAR_KEYS: Array<'barY' | 'barZ'> = ['barY', 'barZ'];
// 손이 갈 자리도 그 손을 움직이는 자세끼리만 평균을 낸다.
const HAND_L: Array<'hLx' | 'hLy' | 'hLz'> = ['hLx', 'hLy', 'hLz'];
const HAND_R: Array<'hRx' | 'hRy' | 'hRz'> = ['hRx', 'hRy', 'hRz'];

function rest(): Params {
  return { lift: 0, pitch: 0, roll: 0, yaw: 0, squash: 1, eye: 1, lookX: 0, lookY: 0, nubL: 0.25, nubR: 0.25, nubFwd: 0, mouth: 0, spin: 0.6, gray: 0, glide: 0, dive: 0, grip: 0, bar: 0, barY: 0, barZ: 0, run: 0, hit: 0, db: 0, glove: 0, dbL: 0, dbR: 0, dbTurn: 0, handL: 0, handR: 0, hLx: 0, hLy: 0, hLz: 0, hRx: 0, hRy: 0, hRz: 0 };
}

interface Ctx {
  t: number;
  ph: number;
  // 떠간 거리에 맞춰 도는 위상.
  walk: number;
  since: number;
  // 앉은 정도(0 ~ 1)와 앉은 자리 높이(바닥에서, 앉은 정도를 곱한 값).
  seat: number;
  seatY: number;
  // 바라보는 방향에서 카메라까지의 각도(왼쪽이 +).
  cam: number;
  // 앉은 자리에서 화면이 있는 쪽(왼쪽이 +). 정면이면 0.
  look: number;
  // 땅을 딛는 몸인지(동물). 떠다니지 않고 뒤뚱뒤뚱 걷는다.
  ground: boolean;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

function blink(t: number, ph: number): number {
  return (t + ph * 7) % 3.9 < 0.13 ? 0.08 : 1;
}

// 가끔 카메라 쪽을 흘끗 보는 정도(0 ~ 1).
function glance(c: Ctx, rate: number, sharp: number): number {
  return Math.max(0, Math.sin(c.t * rate + c.ph * 3)) ** sharp;
}

type PoseFn = (p: Params, c: Ctx) => void;

const smooth = (v: number): number => {
  const x = clamp(v, 0, 1);
  return x * x * (3 - 2 * x);
};

// ---- 운동 한 판의 흐름 ----
// 데드리프트와 인클라인 프레스는 「쉬기 → 다섯 번 들기 → 내려놓기」 를 되풀이한다. 같은 기구 둘이 한꺼번에 움직이지 않게 사람마다 박자를 어긋낸다.
const SET_SECS = 15;
const REPS = 5;
const REP_SECS = 2.2;
const SET_START = 2.6;
// 지금 몇 번째 들기의 어디쯤인가. working 이 0 이면 쉬는 중(바는 받침에 있다).
// depth 는 0(서 있음/팔 뻗음) ~ 1(가장 깊이 내려감).
function liftPhase(c: Ctx): { working: number; depth: number; rest: number } {
  return liftCycle(c.t + c.ph * 2.3);
}
// 시각 t 의 들기 한 세트 위치. 동물 모델(model.ts)도 같은 박자로 든다.
export function liftCycle(t: number): { working: number; depth: number; rest: number; approach: number } {
  const u = ((t % SET_SECS) + SET_SECS) % SET_SECS;
  const end = SET_START + REPS * REP_SECS;
  // 바를 잡고 들어 올리는 데 0.6초, 내려놓는 데 0.6초.
  const working = smooth((u - (SET_START - 0.6)) / 0.6) * (1 - smooth((u - end) / 0.6));
  let depth = 0;
  if (u > SET_START && u < end) {
    const r = ((u - SET_START) % REP_SECS) / REP_SECS;
    // 내려갈 때는 천천히, 올라올 때는 힘차게.
    depth = r < 0.55 ? smooth(r / 0.55) : 1 - smooth((r - 0.55) / 0.35);
  }
  // 다가가기: 드는 것보다 0.7초 먼저 시작하고 0.6초 늦게 끝난다(바를 잡으러 가고, 내려놓은 뒤 물러난다).
  const approach = smooth((u - (SET_START - 1.3)) / 0.7) * (1 - smooth((u - end - 0.6) / 0.6));
  return { working, depth, rest: 1 - working, approach };
}

// ---- 샌드백 한 판 ----
// 4.4초: 왼 잽 둘 → 돌아서기 → 오른 잽 둘 → 돌아서기. l·r 은 그 손을 내지른 정도(0 ~ 1), hit 은 닿는 순간의 세기.
// stance 는 서는 쪽(+1 이면 왼쪽이 앞). 동물은 옆으로 서서 앞쪽 발로만 친다(model.ts).
const PUNCH_SECS = 4.4;
const PUNCHES: Array<[number, 1 | -1]> = [
  [0.45, 1],
  [0.95, 1],
  [2.65, -1],
  [3.15, -1],
];
export function punchCycle(t: number): { l: number; r: number; hit: number; stance: number } {
  const u = ((t % PUNCH_SECS) + PUNCH_SECS) % PUNCH_SECS;
  let l = 0;
  let r = 0;
  let hit = 0;
  for (const [at, side] of PUNCHES) {
    const d = u - at;
    if (d < 0 || d > 0.42) continue;
    // 내지르기 0.1초, 거두기 0.28초.
    const ext = d < 0.1 ? smooth(d / 0.1) : 1 - smooth((d - 0.12) / 0.28);
    if (side > 0) l = Math.max(l, ext);
    else r = Math.max(r, ext);
    if (d > 0.07 && d < 0.15) hit = Math.sin(((d - 0.07) / 0.08) * Math.PI);
  }
  const stance = 1 - 2 * smooth((u - 1.5) / 0.7) + 2 * smooth((u - 3.7) / 0.7);
  return { l, r, hit, stance };
}

// ---- 덤벨컬 한 판 ----
// 4.8초: 왼팔을 들어 올렸다 내리고(2.4초), 오른팔을 들어 올렸다 내린다. 값은 팔을 굽힌 정도(0 ~ 1).
export function curlCycle(t: number): { l: number; r: number } {
  const u = ((t % 4.8) + 4.8) % 4.8;
  const one = (v: number): number => (v < 0 || v > 2.4 ? 0 : v < 0.9 ? smooth(v / 0.9) : v < 1.15 ? 1 : 1 - smooth((v - 1.15) / 1.0));
  return { l: one(u), r: one(u - 2.4) };
}
// 유령의 손이 쉬는 자리(뿌리 좌표)와 덤벨컬의 팔꿈치 높이·아래팔 길이, 다 굽힌 각도.
const HAND = { x: 0.3, y: 0.36 };
const CURL = { elbowY: 0.35, forearm: 0.15, max: 2.2 };

// 볼더링 한 판(초): 벽에 붙기 → 홀드를 잡아 가며 오르기 → 꼭대기에서 숨 고르기 → 뛰어내리기 → 착지 → 물러나 쉬기.
// gap 은 벽면에서 몸 가운데까지, mid 는 몸 밑동에서 몸 가운데까지의 거리, top 은 다 올랐을 때 몸 가운데 높이(m).
export const CLIMB = { secs: 18, stick: 1.2, up: 8.5, top: 1.8, fall: 0.68, land: 0.8, gap: 0.3, mid: 0.3, peak: 3.7 };

// 벽 단면 위의 한 곳에 몸을 붙였을 때의 밑동 위치(glide·lift)와 기울기. 몸은 판과 나란히 눕는다
// (오버행이면 뒤로 젖히고, 루프 밑에서는 등을 바닥으로 하고 눕고, 슬랩에서는 앞으로 기댄다).
export interface Hold {
  glide: number;
  lift: number;
  pitch: number;
}
export interface ClimbRoute {
  start: Hold;
  at(k: number): Hold;
}
// 몸 치수: gap 은 판에서 몸 가운데까지, mid 는 밑동에서 몸 가운데까지, hover 는 바닥에서 밑동까지 떠 있는 높이.
export interface ClimbBody {
  gap: number;
  mid: number;
  hover: number;
}
const ROUTES = new Map<string, ClimbRoute>();
// 벽 종류와 몸 치수에 맞는 오르는 길. 동물 모델(model.ts)도 같은 길을 제 치수로 쓴다.
export function climbRoute(kind: WallKind, body: ClimbBody = { gap: CLIMB.gap, mid: CLIMB.mid, hover: HOVER }): ClimbRoute {
  const key = `${kind}:${body.gap}:${body.mid}:${body.hover}`;
  const cached = ROUTES.get(key);
  if (cached) return cached;
  const path = wallPath(kind);
  const stand = standZ(kind);
  const place = (s: number): Hold => {
    const w = path.at(s);
    // 판에서 방 쪽으로 gap 만큼 나온 곳이 몸 가운데.
    const cz = w.z + body.gap * Math.cos(w.tilt);
    const cy = w.y - body.gap * Math.sin(w.tilt);
    const pitch = -0.9 * w.tilt - 0.08;
    return {
      glide: stand - cz - body.mid * Math.sin(pitch),
      lift: cy - body.mid * Math.cos(pitch) - body.hover - CRASH_MAT_H,
      pitch,
    };
  };
  // 오르기 시작(몸 가운데가 허리 높이)과 끝(peak 높이)이 단면 위 어디인지 찾는다.
  const find = (y: number, from = 0): number => {
    for (let s = from; s < path.length; s += 0.02) if (path.at(s).y >= y) return s;
    return path.length;
  };
  const s0 = find(0.55);
  const s1 = Math.max(s0 + 0.5, find(CLIMB.peak));
  const route: ClimbRoute = { start: place(s0), at: (k) => place(s0 + (s1 - s0) * k) };
  ROUTES.set(key, route);
  return route;
}

function climbOn(p: Params, c: Ctx, kind: WallKind): void {
  const C = CLIMB;
  const route = climbRoute(kind);
  const u = (c.t + c.ph * 3.1) % C.secs;
  const upAt = C.stick;
  const topAt = upAt + C.up;
  const fallAt = topAt + C.top;
  const landAt = fallAt + C.fall;
  const backAt = landAt + C.land;
  const top = route.at(1);
  // 뛰어내린 자리: 꼭대기 바로 밑에서 조금 뒤로.
  const landGlide = Math.min(route.start.glide, top.glide) - 0.15;
  p.eye = blink(c.t, c.ph);
  p.spin = 0.8;
  if (u < upAt) {
    // 벽에 다가가 홀드를 올려다본다.
    const k = smooth(u / upAt);
    p.glide = route.start.glide * k;
    p.lift = Math.max(0, route.start.lift) * k;
    p.pitch = route.start.pitch * k;
    p.lookY = 0.9 * k;
    p.nubL = p.nubR = 0.4 + 1.6 * k;
    p.nubFwd = 0.6 * k;
    return;
  }
  if (u < topAt) {
    // 여덟 동작: 한 번에 한 손씩 뻗어 잡고, 그 손 쪽으로 몸을 끌어올린다.
    const moves = 8;
    const f = ((u - upAt) / C.up) * moves;
    const n = Math.floor(f);
    const r = f - n;
    const pull = smooth((r - 0.35) / 0.5);
    const side = n % 2 === 0 ? 1 : -1;
    const at = route.at((n + pull) / moves);
    p.glide = at.glide;
    p.lift = at.lift;
    p.pitch = at.pitch;
    p.roll = side * 0.12 * Math.sin(r * Math.PI);
    p.squash = 1 + 0.05 * Math.sin(r * Math.PI);
    const reach = 2.75 - 0.5 * pull;
    p.nubL = side > 0 ? reach : 1.9 + 0.3 * pull;
    p.nubR = side > 0 ? 1.9 + 0.3 * pull : reach;
    p.nubFwd = 0.55;
    p.lookY = 0.95;
    p.lookX = side * 0.4;
    return;
  }
  if (u < fallAt) {
    // 꼭대기: 매달린 채 뒤(카메라 쪽)를 돌아보며 웃는다.
    const k = (u - topAt) / C.top;
    p.glide = top.glide;
    p.lift = top.lift + 0.03 * Math.sin(k * Math.PI * 2);
    p.pitch = top.pitch;
    p.yaw = clamp(c.cam, -1.2, 1.2) * 0.5 * Math.sin(k * Math.PI);
    p.lookX = clamp(c.cam, -1, 1) * 0.8 * Math.sin(k * Math.PI);
    p.nubL = p.nubR = 2.6;
    p.nubFwd = 0.5;
    p.mouth = 0.5 * Math.sin(k * Math.PI);
    p.lookY = 0.3;
    return;
  }
  if (u < landAt) {
    // 뛰어내린다: 떨어질수록 빨라지고, 몸을 곧게 세우며 벽에서 조금 떨어진다.
    const k = (u - fallAt) / C.fall;
    p.lift = top.lift * (1 - k * k);
    p.glide = top.glide + (landGlide - top.glide) * smooth(k);
    p.pitch = top.pitch * (1 - smooth(Math.min(1, k * 1.6)));
    p.squash = 1.08;
    p.nubL = p.nubR = 2.4;
    p.eye = 1.3;
    p.mouth = 0.7;
    p.spin = 3;
    return;
  }
  if (u < backAt) {
    // 착지: 납작하게 눌렸다가 퍼진다.
    const k = (u - landAt) / C.land;
    p.glide = landGlide;
    p.squash = 1 - 0.28 * Math.exp(-k * 5) * Math.cos(k * 9);
    p.nubL = p.nubR = 0.6 + 0.6 * Math.exp(-k * 4);
    p.eye = k < 0.3 ? 0.2 : blink(c.t, c.ph);
    p.mouth = 0.4 * Math.exp(-k * 3);
    return;
  }
  // 제자리로 물러나서 손을 털며 다음 길을 올려다본다.
  const k = smooth((u - backAt) / 1.2);
  p.glide = landGlide * (1 - k);
  p.lift = 0.015 * Math.sin(c.t * 1.6 + c.ph);
  p.lookY = 0.7;
  p.lookX = 0.4 * Math.sin(c.t * 0.5 + c.ph);
  p.nubL = 0.5 + 0.25 * Math.sin(c.t * 9 + c.ph);
  p.nubR = 0.5 + 0.25 * Math.sin(c.t * 9 + c.ph + 1.5);
  p.nubFwd = 0.5;
}

const POSES: Record<Animation, PoseFn> = {
  // 둥실둥실 떠서 두리번거린다.
  idle(p, c) {
    p.lift = 0.035 * Math.sin(c.t * 1.9 + c.ph);
    p.squash = 1 + 0.02 * Math.sin(c.t * 1.9 + c.ph + 1.2);
    p.roll = 0.05 * Math.sin(c.t * 0.7 + c.ph);
    p.lookX = 0.7 * Math.sin(c.t * 0.45 + c.ph * 2);
    p.lookY = 0.15 * Math.sin(c.t * 0.6 + c.ph);
    p.nubL = 0.3 + 0.12 * Math.sin(c.t * 1.9 + c.ph);
    p.nubR = 0.3 + 0.12 * Math.sin(c.t * 1.9 + c.ph + 0.5);
    p.eye = blink(c.t, c.ph);
  },
  // 미끄러지듯 떠간다: 앞으로 기울고, 가볍게 오르내리고, 팔은 뒤로 날린다.
  walk(p, c) {
    if (c.ground) {
      // 뒤뚱뒤뚱: 발을 디딜 때마다 좌우로 기울고 살짝 통통 튄다.
      const step = c.walk * 0.55;
      p.lift = 0.028 * Math.abs(Math.sin(step));
      p.roll = 0.15 * Math.sin(step);
      p.yaw = 0.08 * Math.sin(step);
      p.pitch = 0.06;
      p.squash = 1 + 0.025 * Math.cos(step * 2);
      p.nubL = 0.5 + 0.2 * Math.sin(step);
      p.nubR = 0.5 - 0.2 * Math.sin(step);
      p.lookY = 0.1;
      p.eye = blink(c.t, c.ph);
      return;
    }
    p.lift = 0.06 + 0.035 * Math.sin(c.walk * 0.55);
    p.pitch = 0.2;
    p.roll = 0.07 * Math.sin(c.walk * 0.275);
    p.squash = 1 + 0.03 * Math.sin(c.walk * 0.55 + 1.4);
    p.nubL = 0.55 + 0.15 * Math.sin(c.walk * 0.55);
    p.nubR = 0.55 + 0.15 * Math.sin(c.walk * 0.55 + 1);
    p.nubFwd = -0.7;
    p.lookY = 0.1;
    p.spin = 2.6;
    p.eye = blink(c.t, c.ph);
  },
  // 책상에서 빠르게 콩콩: 몰아서 치다가 잠깐 쉬기. 두 팔이 번갈아 자판을 두드리고 눈은 화면을 본다.
  type(p, c) {
    const burst = clamp(Math.sin(c.t * 0.9 + c.ph) * 2 + 1.2, 0, 1);
    p.lift = 0.014 * Math.abs(Math.sin(c.t * 13 + c.ph)) * burst;
    p.squash = 1 - 0.018 * Math.abs(Math.sin(c.t * 13 + c.ph)) * burst;
    p.pitch = 0.12;
    const g = glance(c, 0.31, 10);
    const toCam = clamp(c.cam, -1.2, 1.2);
    p.yaw = c.look * 0.45 * (1 - g) + toCam * 0.3 * g;
    p.lookX = clamp(c.look * 1.6, -1, 1) * (1 - g) + clamp(toCam, -1, 1) * g;
    p.lookY = -0.45 * (1 - g);
    p.nubFwd = 0.9;
    p.nubL = 0.65 + 0.28 * Math.max(0, Math.sin(c.t * 16 + c.ph)) * burst;
    p.nubR = 0.65 + 0.28 * Math.max(0, Math.sin(c.t * 16 + c.ph + 2.2)) * burst;
    p.spin = 0.4;
    p.eye = blink(c.t, c.ph);
  },
  // 천천히 고개를 갸웃: 한쪽으로 기울었다가 반대쪽으로. 눈은 위를 보고 한 팔은 턱에.
  think(p, c) {
    const tilt = Math.sin(c.t * 0.85 + c.ph);
    p.roll = 0.2 * tilt;
    p.lift = 0.018 * Math.sin(c.t * 1.2 + c.ph);
    p.pitch = -0.08;
    p.yaw = clamp(c.cam, -1.2, 1.2) * 0.3;
    p.lookX = 0.5 * Math.sin(c.t * 0.5 + c.ph) - tilt * 0.3;
    p.lookY = 0.75;
    p.nubR = 1.5 + 0.08 * Math.sin(c.t * 1.3 + c.ph);
    p.nubFwd = 0.75;
    p.nubL = 0.3;
    p.spin = 0.25;
    p.eye = blink(c.t, c.ph);
  },
  // 고개를 숙이고 눈으로 줄을 훑는다(화면이나 손에 든 것을 읽는다).
  read(p, c) {
    p.pitch = 0.17;
    p.lift = 0.014 * Math.sin(c.t * 1.4 + c.ph);
    p.yaw = c.look * 0.4;
    const line = ((c.t * 0.55 + c.ph) % 1) * 2 - 1;
    p.lookX = clamp(c.look * 1.2, -0.6, 0.6) + 0.45 * line;
    p.lookY = -0.6;
    p.nubFwd = 0.8;
    p.nubL = p.nubR = 0.7;
    p.spin = 0.3;
    p.eye = blink(c.t, c.ph) * 0.85;
  },
  // 서서 손을 바삐 움직인다(부엌 같은 곳에서 일하기).
  cook(p, c) {
    p.pitch = 0.16;
    p.lift = 0.02 * Math.sin(c.t * 2.4 + c.ph);
    p.roll = 0.04 * Math.sin(c.t * 1.2 + c.ph);
    p.lookY = -0.5;
    p.nubFwd = 0.85;
    p.nubL = 0.7 + 0.2 * Math.sin(c.t * 5.2 + c.ph);
    p.nubR = 0.7 + 0.2 * Math.sin(c.t * 5.2 + c.ph + Math.PI);
    p.spin = 0.5;
    p.eye = blink(c.t, c.ph);
  },
  // 두 팔을 모아 무언가를 내려다본다(휴대폰).
  phone(p, c) {
    const g = glance(c, 0.23, 10);
    p.pitch = 0.2 * (1 - g);
    p.lift = 0.012 * Math.sin(c.t * 1.3 + c.ph);
    p.yaw = clamp(c.cam, -1.1, 1.1) * 0.35 * g;
    p.lookY = -0.7 * (1 - g);
    p.lookX = clamp(c.cam, -1, 1) * g;
    p.nubFwd = 1;
    p.nubL = p.nubR = 0.95 + 0.05 * Math.sin(c.t * 9 + c.ph);
    p.spin = 0.3;
    p.eye = blink(c.t, c.ph);
  },
  // 뒤에서 도는 작업 기다리기: 일손을 놓고 몸을 뒤로 젖혀, 머리 위에서 도는 표시를 눈으로 빙글빙글 따라간다.
  // 몸도 그 박자로 좌우로 흔들리고 치맛단이 빠르게 돈다.
  wait(p, c) {
    const a = c.t * 2.1 + c.ph;
    p.pitch = -0.2;
    p.roll = 0.13 * Math.sin(a);
    p.lift = 0.03 + 0.02 * Math.sin(a * 2);
    p.lookX = 0.7 * Math.cos(a);
    p.lookY = 0.55 + 0.4 * Math.sin(a);
    p.nubL = p.nubR = 0.05;
    p.nubFwd = -0.5;
    p.spin = 2.2;
    p.eye = blink(c.t, c.ph);
  },
  // 편히 떠서 앞을 본다. 가끔 웃음이 터져 들썩인다.
  watch(p, c) {
    const laugh = Math.max(0, Math.sin(c.t * 0.21 + c.ph * 5)) ** 14;
    p.lift = 0.02 * Math.sin(c.t * 1.5 + c.ph) + 0.03 * laugh * Math.abs(Math.sin(c.t * 18));
    p.squash = 1 + 0.02 * Math.sin(c.t * 1.5 + c.ph) + 0.04 * laugh;
    p.pitch = -0.06 - 0.12 * laugh;
    p.lookX = 0.1 * Math.sin(c.t * 0.3 + c.ph);
    p.mouth = 0.6 * laugh;
    p.eye = laugh > 0.3 ? 0.35 : blink(c.t, c.ph);
    p.spin = 0.35;
  },
  // 옆 친구와 수다: 몸을 돌려 말하고, 말할 때 입이 열리고 팔을 흔든다. 듣는 동안에는 끄덕인다.
  chat(p, c) {
    const side = c.ph % 2 < 1 ? 1 : -1;
    const talking = Math.sin(c.t * 0.55 + c.ph) > -0.1;
    p.yaw = side * 0.5;
    p.lookX = side * 0.6;
    p.lift = 0.02 * Math.sin(c.t * 2 + c.ph);
    p.pitch = talking ? -0.03 + 0.04 * Math.sin(c.t * 4.3 + c.ph) : 0.07 + 0.07 * Math.max(0, Math.sin(c.t * 3.1 + c.ph));
    p.mouth = talking ? 0.35 + 0.35 * Math.sin(c.t * 9 + c.ph) : 0;
    p.nubR = talking ? 1.0 + 0.4 * Math.sin(c.t * 3.7 + c.ph) : 0.3;
    p.nubFwd = 0.4;
    p.eye = blink(c.t, c.ph);
  },
  // 기지개: 세로로 쭉 늘었다가 돌아온다. 두 팔이 위로.
  stretch(p, c) {
    const up = Math.sin(((c.since % 3.2) / 3.2) * Math.PI);
    p.squash = 1 + 0.16 * up;
    p.lift = 0.05 * up * (1 - c.seat * 0.6);
    p.pitch = -0.12 * up;
    p.nubL = p.nubR = 0.3 + 2.3 * up;
    p.eye = up > 0.5 ? 0.08 : blink(c.t, c.ph);
    p.mouth = 0.5 * up;
  },
  // 신나서 통통 튀고 몸을 흔든다.
  play(p, c) {
    const hop = Math.abs(Math.sin(c.t * 4.6 + c.ph));
    p.lift = 0.07 * hop;
    p.squash = 1 + 0.06 * (hop - 0.5);
    p.roll = 0.12 * Math.sin(c.t * 2.3 + c.ph);
    p.nubL = 0.6 + 0.5 * Math.sin(c.t * 9.2 + c.ph);
    p.nubR = 0.6 + 0.5 * Math.sin(c.t * 9.2 + c.ph + Math.PI);
    p.eye = 1.15;
    p.mouth = 0.4;
    p.spin = 1.4;
  },
  // 눈을 감고 천천히 숨 쉰다. 살짝 가라앉아 한쪽으로 기운다.
  sleep(p, c) {
    const breath = Math.sin(c.t * 1.1 + c.ph);
    const side = c.ph % 2 < 1 ? 1 : -1;
    p.squash = 1 + 0.045 * breath;
    p.lift = -0.05 - 0.01 * breath;
    p.roll = side * 0.16;
    p.pitch = 0.1;
    p.eye = 0.06;
    p.lookY = -0.3;
    p.nubL = p.nubR = 0.08;
    p.spin = 0.12;
  },
  // 승인을 기다린다: 깜짝 놀라 높이 뛰고, 그 뒤로 계속 통통 튄다. 눈은 동그랗게, 팔은 위로.
  alert(p, c) {
    const first = c.since < 0.45 ? Math.sin((c.since / 0.45) * Math.PI) * 0.26 : 0;
    const again = c.since > 0.45 ? 0.075 * Math.abs(Math.sin((c.since - 0.45) * 3.6)) : 0;
    p.lift = (first + again) * (1 - c.seat * 0.4);
    // 땅에 닿는 순간 살짝 납작해진다.
    const land = c.since > 0.45 ? 1 - Math.abs(Math.sin((c.since - 0.45) * 3.6)) : 0;
    p.squash = 1 - 0.07 * land ** 4 + 0.04 * (first / 0.26);
    p.roll = 0.08 * Math.sin(c.t * 24) * Math.exp(-c.since * 3);
    p.pitch = -0.12;
    p.yaw = clamp(c.cam, -1.2, 1.2) * 0.5;
    p.lookX = clamp(c.cam, -1, 1) * 0.6;
    p.eye = 1.35;
    p.mouth = 0.9;
    p.nubL = 2.2 + 0.25 * Math.sin(c.t * 8);
    p.nubR = 2.2 + 0.25 * Math.sin(c.t * 8 + Math.PI);
    p.spin = 1.2;
  },
  // 실패: 납작하게 퍼져 축 늘어지고, 색이 바래고, 눈이 반쯤 감긴다.
  down(p, c) {
    if (c.ground) {
      // 땅을 딛는 몸은 납작해지면 얼굴이 묻힌다. 조금만 꺼지고 고개를 푹 숙인다.
      p.squash = 0.86 + 0.012 * Math.sin(c.t * 1.2 + c.ph);
      // 앞으로 숙이면 발끝이 바닥 밑으로 내려가므로 그만큼 들어 준다.
      p.pitch = 0.16;
      p.roll = 0.08;
      p.lift = 0.03;
    } else {
      p.squash = 0.58 + 0.015 * Math.sin(c.t * 1.2 + c.ph);
      p.lift = -0.11 * (1 - c.seat * 0.5);
      p.pitch = 0.3;
      p.roll = 0.18;
    }
    p.eye = 0.22;
    p.lookY = -0.9;
    p.nubL = p.nubR = -0.15;
    p.nubFwd = 0.2;
    p.spin = 0;
    p.gray = 0.6;
  },
  // ---- 헤엄(수영장) ----
  // 물속을 걸어서 옮겨 갈 때: 엎드려 팔을 번갈아 젓는다(자유형과 같다).
  swim: (p, c) => POSES.swimFree(p, c),
  // 자유형: 엎드려 몸을 좌우로 굴리며 두 팔을 번갈아 크게 돌린다.
  swimFree(p, c) {
    const w = c.t * 5.2 + c.ph;
    p.pitch = 1.3;
    p.lift = 0.25 + 0.012 * Math.sin(w * 2);
    p.roll = 0.2 * Math.sin(w);
    p.nubL = 1.45 + 1.15 * Math.sin(w);
    p.nubR = 1.45 - 1.15 * Math.sin(w);
    p.nubFwd = -0.15;
    p.lookY = 0.8;
    p.mouth = Math.sin(w) > 0.7 ? 0.5 : 0;
    p.eye = blink(c.t, c.ph);
    p.spin = 2.2;
  },
  // 평영: 두 팔을 같이 옆으로 벌렸다 모으며, 벌릴 때 머리가 물 위로 솟는다.
  swimBreast(p, c) {
    const w = c.t * 3.4 + c.ph;
    const pull = Math.max(0, Math.sin(w));
    p.pitch = 1.3 - 0.22 * pull;
    p.lift = 0.25 + 0.06 * pull;
    p.squash = 1 + 0.06 * Math.max(0, -Math.sin(w));
    p.nubL = p.nubR = 0.5 + 1.2 * pull;
    p.nubFwd = 0.3 - 0.5 * pull;
    p.lookY = 0.8;
    p.mouth = pull > 0.6 ? 0.6 : 0;
    p.eye = blink(c.t, c.ph);
    p.spin = 1.2;
  },
  // 배영: 누워서 두 팔을 번갈아 머리 위로 넘긴다.
  swimBack(p, c) {
    const w = c.t * 4.4 + c.ph;
    p.pitch = -1.3;
    p.lift = 0.22 + 0.012 * Math.sin(w * 2);
    p.roll = 0.16 * Math.sin(w);
    p.nubL = 1.5 + 1.2 * Math.sin(w);
    p.nubR = 1.5 - 1.2 * Math.sin(w);
    p.nubFwd = 0.1;
    p.lookY = -0.5;
    p.eye = blink(c.t, c.ph);
    p.spin = 2.2;
  },
  // 접영: 두 팔을 한꺼번에 크게 돌리고, 온몸이 물결치듯 오르내린다.
  swimFly(p, c) {
    const w = c.t * 4.2 + c.ph;
    p.pitch = 1.28 + 0.2 * Math.sin(w - 0.9);
    p.lift = 0.25 + 0.07 * Math.sin(w);
    p.squash = 1 + 0.05 * Math.sin(w + 1.2);
    p.nubL = p.nubR = 1.5 + 1.3 * Math.sin(w);
    p.nubFwd = -0.2;
    p.lookY = 0.8;
    p.mouth = Math.sin(w) > 0.5 ? 0.6 : 0;
    p.eye = Math.sin(w) > 0.5 ? 1.12 : blink(c.t, c.ph);
    p.spin = 3;
  },
  // 출발대 출발(sim.ts 의 START_AT 과 같은 때): 출발대에 폴짝 올라서서 → 앞으로 숙여 두 손으로 출발대 앞끝을 잡고
  // 웅크린 채 멈춰 있다가(준비) → 두 팔을 머리 위로 모아 쭉 뻗으며 앞으로 날아 머리부터 물에 들어간다.
  swimStart(p, c) {
    const s = c.since;
    const up = clamp(s / START_AT.up, 0, 1);
    const set = smooth((s - START_AT.up) / 0.6);
    const fly = clamp((s - START_AT.set) / (START_AT.fly - START_AT.set), 0, 1);
    const k = smooth(fly);
    p.lift = BLOCK_TOP * smooth(up) + 0.12 * Math.sin(Math.PI * up);
    p.pitch = 0.8 * set;
    p.squash = 1 - 0.1 * set;
    p.nubL = p.nubR = 0.25 - 0.3 * set;
    p.nubFwd = 1.1 * set;
    p.lookY = -0.5 * set;
    p.eye = s > START_AT.up ? 1 : blink(c.t, c.ph);
    p.spin = 0;
    if (fly > 0) {
      // 위로 솟았다가 물에 닿는다(끝에서 헤엄 자세의 높이로 넘겨준다).
      p.lift = mix(BLOCK_TOP, 0.22, fly) + 0.3 * Math.sin(Math.PI * fly);
      p.pitch = mix(0.8, 1.45, k);
      p.squash = mix(0.9, 1.1, k);
      p.nubL = p.nubR = mix(-0.05, 2.9, smooth(fly * 2));
      p.nubFwd = mix(1.1, 0, k);
      p.lookY = mix(-0.5, 0.6, k);
      p.mouth = 0.3 * k;
    }
  },
  // 잠영(sim.ts 의 GLIDE 와 같은 때): 두 팔을 머리 위로 모아 뻗고 물속으로 미끄러지다가, 끝 무렵에 떠올라 물 위로 나온다.
  swimGlide(p, c) {
    const u = clamp(c.since / GLIDE.secs, 0, 1);
    const down = smooth(u / 0.2);
    const rise = smooth((u - GLIDE.rise) / (1 - GLIDE.rise));
    const w = c.since * 10;
    p.lift = 0.22 * (1 - down);
    p.dive = 0.22 * down * (1 - rise);
    p.pitch = mix(1.62, 1.5, down) - 0.2 * Math.sin(Math.PI * rise) - 0.15 * rise + 0.05 * Math.sin(w);
    p.squash = 1.1 + 0.03 * Math.sin(w);
    p.nubL = p.nubR = 2.9;
    p.nubFwd = 0;
    p.lookY = 0.6;
    p.eye = 1;
    p.spin = 3;
  },
  // 물에서 나오기(OUT_SECS): 벽으로 헤엄쳐 가 두 손으로 물가를 짚고, 몸을 밀어 올려 바닥에 올라선 뒤 몸을 턴다.
  swimOut(p, c) {
    const u = clamp(c.since / OUT_SECS, 0, 1);
    const push = smooth((u - 0.4) / 0.35);
    const stand = smooth((u - 0.75) / 0.25);
    p.pitch = mix(0.55, 0.25, push) * (1 - stand);
    p.lift = 0.14 * Math.sin(Math.PI * clamp((u - 0.4) / 0.45, 0, 1));
    p.nubL = p.nubR = mix(0.9, 0.15, push) + 0.1 * stand;
    p.nubFwd = mix(1.2, 0.5, push) * (1 - stand);
    p.squash = 1 + 0.06 * stand * Math.sin(c.t * 22);
    p.roll = 0.12 * stand * Math.sin(c.t * 18);
    p.lookY = 0.3 * (1 - push);
    p.eye = stand > 0.2 ? 0.08 : blink(c.t, c.ph);
    p.spin = 0;
  },
  // ---- 운동(클라이밍장·헬스장) ----
  // 볼더링: 벽 종류마다 단면을 따라 오른다(climbOn).
  climb(p, c) {
    climbOn(p, c, 'vertical');
  },
  climbSlab(p, c) {
    climbOn(p, c, 'slab');
  },
  climbOver(p, c) {
    climbOn(p, c, 'over');
  },
  climbRoof(p, c) {
    climbOn(p, c, 'roof');
  },
  // 행보드: 두 팔을 머리 위로 뻗어 매달리고, 다리처럼 늘어진 몸이 흔들린다. 가끔 턱걸이를 한다.
  hang(p, c) {
    const u = (c.t + c.ph * 1.9) % 12;
    // 매달리기 7초(그 가운데 턱걸이 셋), 내려와 쉬기 5초.
    const on = smooth(u / 0.7) * (1 - smooth((u - 7) / 0.6));
    const pullT = u - 2.2;
    const pull = pullT > 0 && pullT < 3.6 ? Math.max(0, Math.sin((pullT / 1.2) * Math.PI)) : 0;
    p.glide = 0.62 * on;
    p.lift = on * (0.62 + 0.22 * pull) + (1 - on) * 0.015 * Math.sin(c.t * 1.6 + c.ph);
    p.squash = 1 + 0.12 * on * (1 - pull);
    p.roll = 0.06 * on * Math.sin(c.t * 1.3 + c.ph);
    p.pitch = -0.08 * on;
    p.nubL = p.nubR = 0.4 + on * (2.4 - 0.6 * pull);
    p.nubFwd = 0.4 * on;
    p.lookY = 0.8 * on + 0.3;
    p.mouth = 0.3 * pull;
    p.eye = pull > 0.6 ? 0.25 : blink(c.t, c.ph);
    p.spin = 0.5;
  },
  // 데드리프트: 바닥의 바를 숙여 잡고, 몸을 펴며 허리까지 들어 올렸다가 내려놓는다.
  deadlift(p, c) {
    const { working, depth } = liftPhase(c);
    // 쉬는 동안과 내려갔을 때 바는 바닥(원판이 단에 닿는 높이), 다 일어서면 허리 높이.
    const down = 1 - working * (1 - depth);
    p.bar = 1;
    p.grip = smooth(working * 3);
    p.barZ = 0.46 - 0.2 * working * (1 - depth);
    p.barY = 0.208 + (1 - down) * 0.24;
    p.pitch = 0.55 * down * working + 0.08 * (1 - working);
    p.glide = 0.08 * working * down;
    p.squash = 1 - 0.12 * down * working;
    p.nubL = p.nubR = -0.1 * working + 0.3 * (1 - working);
    p.nubFwd = 0.9 * working + 0.3 * (1 - working);
    p.lookY = -0.3 * working + 0.2 * (1 - working);
    p.mouth = working * (1 - depth) > 0.85 ? 0.45 : 0;
    p.eye = blink(c.t, c.ph);
    p.spin = 0.4;
  },
  // 러닝머신: 몸을 앞으로 숙이고 통통 튀며 두 손을 앞뒤로 엇갈려 흔든다(발이 없어 치맛단이 빠르게 돈다).
  run(p, c) {
    const w = c.t * 10.5 + c.ph;
    const s = Math.sin(w);
    p.run = 1;
    p.pitch = 0.2;
    p.lift = 0.035 * Math.abs(Math.cos(w)) - 0.05;
    p.squash = 1 - 0.05 * Math.abs(s);
    p.roll = 0.06 * s;
    p.handL = p.handR = 1;
    p.hLx = HAND.x;
    p.hRx = -HAND.x;
    p.hLy = HAND.y + 0.03 + 0.05 * s;
    p.hRy = HAND.y + 0.03 - 0.05 * s;
    p.hLz = 0.1 + 0.15 * s;
    p.hRz = 0.1 - 0.15 * s;
    p.lookY = 0.1;
    p.mouth = 0.3 + 0.2 * Math.max(0, Math.sin(w * 0.5));
    p.eye = blink(c.t, c.ph);
    p.spin = 4;
  },
  // 샌드백: 글러브를 끼고 두 손을 얼굴 앞에 올린 채 통통 뛰다가, 한 손씩 곧게 내질러 친다.
  punch(p, c) {
    const { l, r, hit } = punchCycle(c.t + c.ph * 1.3);
    const ext = Math.max(l, r);
    p.hit = hit;
    p.glove = 1;
    // 몸이 둥글어 샌드백에 닿지 않게 한 걸음 물러서 있다(손은 떠 있어서 닿는다).
    p.glide = -0.1 + 0.07 * ext;
    p.lift = 0.02 * Math.abs(Math.sin(c.t * 6 + c.ph));
    p.pitch = 0.08 + 0.1 * ext;
    // 내지르는 쪽 어깨가 앞으로 나간다.
    p.yaw = 0.4 * (r - l);
    p.handL = p.handR = 1;
    const reach = BAG.stand - BAG.r - GLOVE.tip;
    // 쉬는 손은 얼굴을 가리지 않게 뺨 옆에 올려 둔다.
    const guardY = HAND.y + 0.02;
    const guardZ = 0.19 + p.glide;
    p.hLx = mix(0.24, 0.05, l);
    p.hRx = -mix(0.24, 0.05, r);
    p.hLy = mix(guardY, BAG.hitY, l);
    p.hRy = mix(guardY, BAG.hitY, r);
    p.hLz = mix(guardZ, reach, l);
    p.hRz = mix(guardZ, reach, r);
    p.lookY = 0.1;
    p.mouth = hit > 0.3 ? 0.5 : 0;
    p.eye = ext > 0.6 ? 0.55 : blink(c.t, c.ph);
    p.spin = 1.2;
  },
  // 덤벨컬: 덤벨을 든 두 손을 몸 옆에 내리고, 한 손씩 번갈아 어깨까지 말아 올린다.
  curl(p, c) {
    const { l, r } = curlCycle(c.t + c.ph * 1.7);
    const top = Math.max(l, r);
    p.db = 1;
    p.handL = p.handR = 1;
    p.dbL = CURL.max * l;
    p.dbR = CURL.max * r;
    p.hLx = HAND.x + 0.04;
    p.hRx = -HAND.x - 0.04;
    p.hLy = CURL.elbowY - CURL.forearm * Math.cos(p.dbL);
    p.hRy = CURL.elbowY - CURL.forearm * Math.cos(p.dbR);
    p.hLz = 0.05 + CURL.forearm * Math.sin(p.dbL);
    p.hRz = 0.05 + CURL.forearm * Math.sin(p.dbR);
    // 드는 쪽 반대로 몸이 조금 기울고, 드는 손을 본다.
    p.roll = 0.07 * (l - r);
    p.squash = 1 + 0.03 * top;
    p.lift = 0.012 * Math.sin(c.t * 1.6 + c.ph);
    p.lookX = 0.5 * (l - r);
    p.lookY = -0.2;
    p.mouth = top > 0.9 ? 0.4 : 0;
    p.eye = top > 0.92 ? 0.35 : blink(c.t, c.ph);
    p.spin = 0.5;
  },
  // 인클라인 덤벨 프레스: 비스듬한 등판에 기대앉아 덤벨 둘을 가슴 옆에서 위로 밀어 올린다. 쉬는 동안은 무릎에 내려 둔다.
  incline(p, c) {
    const { working, depth } = liftPhase(c);
    const press = working * (1 - depth);
    p.db = 1;
    // 등판만큼 누우면 치맛단 속이 보여서 조금만 기댄다.
    p.pitch = -0.32 * c.seat;
    p.handL = p.handR = 1;
    // 무릎 위(쉬기) → 가슴 옆(내림) → 머리 위(밀기).
    const x = mix(mix(0.2, 0.34, working), 0.22, press);
    p.hLx = x;
    p.hRx = -x;
    p.hLy = p.hRy = c.seatY + mix(mix(0.14, 0.33, working), 0.63, press);
    p.hLz = p.hRz = mix(mix(0.24, 0.02, working), -0.05, press);
    p.squash = 1 - 0.04 * working * depth;
    p.lookY = 0.4 * working;
    p.mouth = press > 0.85 ? 0.45 : 0;
    p.eye = blink(c.t, c.ph);
    p.spin = 0.4;
  },
  // 동물 고유 활동은 유령에게 오지 않지만, 혹시 오면 비슷한 자세로 대신한다.
  slide: (p, c) => POSES.idle(p, c),
  loaf: (p, c) => POSES.sleep(p, c),
  honey: (p, c) => POSES.phone(p, c),
  clam: (p, c) => POSES.play(p, c),
};

const ANIMATIONS = Object.keys(POSES) as Animation[];

// 들어 옮기기 자세. 평소 자세 위에 덮어씌운다. `s` 는 그 자세가 된 뒤 흐른 시간, `v` 는 움직이는 빠르기.
type CarryFn = (p: Params, c: Ctx, s: number, v: number) => void;
const CARRY_POSES: Record<CarryMode, CarryFn> = {
  // 사람 체형 전용 자세. 유령은 쓰지 않으니 비슷한 자세로 돌린다.
  toss: (p, c, s, v) => CARRY_POSES.happy(p, c, s, v),
  wave: (p, c, s, v) => CARRY_POSES.happy(p, c, s, v),
  held(p, c, s, v) {
    const startle = Math.exp(-s * 5);
    const fast = Math.min(1, v / 2.5);
    const kick = Math.sin(c.t * (13 + 6 * fast) + c.ph);
    // 머리를 잡혀 세로로 늘어난다. 빨리 옮길수록 더 늘어난다.
    p.squash = 1.1 + 0.2 * startle + 0.1 * fast;
    p.eye = 1.32 + 0.1 * startle;
    p.mouth = 0.45 + 0.4 * startle + 0.12 * Math.sin(c.t * 6.5 + c.ph);
    // 두 팔을 번갈아 파닥이고, 치맛단은 발버둥치듯 빨리 돈다.
    p.nubL = 1.6 + 0.55 * kick + 0.5 * startle;
    p.nubR = 1.6 - 0.55 * kick + 0.5 * startle;
    p.nubFwd = 0.25 * Math.sin(c.t * 9 + c.ph);
    p.roll = 0.07 * Math.sin(c.t * 8.5 + c.ph) * (0.6 + 0.4 * fast);
    p.lookY = -0.75;
    p.lookX = 0.5 * Math.sin(c.t * 2.1 + c.ph);
    p.spin = 4.5 + 3 * fast;
  },
  reach(p, c) {
    p.squash = 1.08 + 0.02 * Math.sin(c.t * 3 + c.ph);
    p.eye = 1.12;
    p.mouth = 0.3;
    p.lookY = -1;
    p.lookX = 0;
    p.nubFwd = 0.9;
    p.nubL = 0.7 + 0.15 * Math.sin(c.t * 5.5 + c.ph);
    p.nubR = 0.7 + 0.15 * Math.sin(c.t * 5.5 + c.ph + 1.3);
    p.spin = 1.6;
  },
  beckon(p, c, s) {
    const hop = Math.abs(Math.sin(c.t * 5.2 + c.ph));
    p.lift = 0.05 * hop * Math.min(1, s * 3);
    p.squash = 1 + 0.05 * (hop - 0.5);
    p.pitch = -0.22;
    p.lookY = 1;
    p.lookX = 0;
    p.eye = 1.25;
    p.mouth = 0.55;
    p.nubL = 2.2 + 0.3 * Math.sin(c.t * 9 + c.ph);
    p.nubR = 2.2 + 0.3 * Math.sin(c.t * 9 + c.ph + Math.PI);
    p.nubFwd = 0.3;
    p.spin = 1.4;
  },
  dive(p) {
    p.squash = 1.4;
    p.eye = 0.1;
    p.mouth = 0;
    p.lookY = 0;
    p.nubL = p.nubR = 2.85;
    p.nubFwd = 0;
    p.spin = 7;
  },
  happy(p, c, s) {
    const hop = Math.abs(Math.sin(s * 7.5));
    const fade = Math.max(0, 1 - s / 1.4);
    p.lift = 0.07 * hop * fade;
    p.squash = 1 + 0.06 * (hop - 0.5) * fade;
    p.roll = 0.1 * Math.sin(s * 6) * fade;
    p.eye = 0.3;
    p.mouth = 0.7;
    p.lookY = 0.2;
    p.nubL = 1.8 + 0.5 * Math.sin(c.t * 12 + c.ph);
    p.nubR = 1.8 + 0.5 * Math.sin(c.t * 12 + c.ph + Math.PI);
    p.spin = 2.5;
  },
};
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
// 바벨을 쥔 두 손 사이 거리의 절반(m)과 계산용 벡터.
const GRIP_HALF = 0.2;
const gripAt = new THREE.Vector3();
const handAt = new THREE.Vector3();

export class Ghost implements Avatar {
  readonly root = new THREE.Group();
  readonly hit: THREE.Mesh;
  readonly look: GhostLook;
  busy = false;

  private hovered = false;
  // 커진 정도(0~1, 부드럽게 따라감)와 튀기 남은 시간.
  private grow = 0;
  private pokeLeft = 0;

  setHover(on: boolean): void {
    this.hovered = on;
  }

  poke(): void {
    this.pokeLeft = POKE_SECS;
  }
  busyWhy = '';

  // ---- 들어 옮기기 ----
  // 지금 자세(null 이면 평소대로)와 덮어씌우는 정도(0~1, 부드럽게 따라감). 풀린 뒤에도 섞는 동안은 마지막 자세를 쓴다.
  private carryMode: CarryMode | null = null;
  private carryShown: CarryMode = 'held';
  private carryW = 0;
  private carrySince = 0;
  private carrySpeed = 0;
  // 세로 출렁임(용수철)과 색 번쩍임.
  private jig = 0;
  private jigVel = 0;
  private flashAmount = 0;
  private readonly flashColor = new THREE.Color();

  carry(mode: CarryMode | null, speed = 0): void {
    if (mode !== this.carryMode) {
      this.carryMode = mode;
      this.carrySince = 0;
      if (mode) this.carryShown = mode;
    }
    this.carrySpeed = speed;
  }

  setFull(amount: number): void {
    this.fullness.set(amount);
  }

  burp(): void {
    this.fullness.burp();
  }

  bump(amount: number): void {
    this.jigVel += amount * 14;
  }

  flash(color: number): void {
    this.flashColor.set(color);
    this.flashAmount = 1;
  }

  top(out: THREE.Vector3): THREE.Vector3 {
    this.float.getWorldPosition(out);
    out.y += this.shape.height * SIZE * this.params.squash * this.root.scale.y;
    return out;
  }

  // 떠 있는 몸 전체(기울기, 늘이기는 바닥 한가운데를 축으로 한다).
  private readonly float = new THREE.Group();
  private readonly shape: Shape;
  // 몸 말고 같이 바래는 재질과 그 본래 색.
  private readonly extraMats: Array<{ mat: THREE.MeshStandardMaterial; base: THREE.Color }> = [];
  private walking = 0;
  // 물에 잠긴 정도(0 ~ 1).
  private wet = 0;
  private readonly body: THREE.Mesh;
  private readonly belly: THREE.Mesh;
  private readonly fullness = new Fullness();
  private readonly eyes: THREE.Mesh;
  private readonly mouth: THREE.Mesh;
  private readonly nubL = new THREE.Group();
  private readonly nubR = new THREE.Group();
  private readonly bodyMat: THREE.MeshStandardMaterial;
  private readonly baseColor: THREE.Color;
  private readonly grayColor: THREE.Color;
  // 무늬가 칠해진 몸이 바랜 정도(셰이더가 읽는다).
  private readonly fade = { value: 0 };
  private readonly accent: THREE.Color;
  private readonly ring: THREE.Mesh;
  private readonly ringMat: THREE.MeshBasicMaterial;
  // 헬스장에서 손에 드는 바벨(처음 들 때 만든다).
  private barbell: THREE.Group | null = null;
  holding = false;
  // 손에 든 덤벨과 낀 글러브(왼쪽, 오른쪽. 처음 쓸 때 만든다).
  private readonly dumbbells: Array<THREE.Group | null> = [null, null];
  private readonly gloves: Array<THREE.Group | null> = [null, null];
  readonly gym = { run: 0, hit: 0 };

  private readonly weights = new Map<Animation, number>();
  private readonly params = rest();
  private readonly scratch = rest();
  private active: Animation = 'idle';
  private since = 0;
  // 바로 앞 동작과 그 동작의 시계. 섞여 사라지는 동안에도 시계가 이어져야 끝 자세에서 다음 동작으로 넘어간다
  // (0 으로 돌아가면 출발 → 잠영처럼 때를 따라가는 동작의 첫 자세가 잠깐 섞여 든다).
  private prev: Animation | null = null;
  private prevSince = 0;
  private walk = 0;
  private seatBlend = 0;
  private lastSeat: Seat | null = null;
  private facing = 0;
  private selectGlow = 0;
  private placed = false;
  private readonly ph: number;
  private readonly labelAt = new THREE.Vector3();
  private labelSet = false;

  constructor(look: GhostLook, index: number) {
    shared();
    this.look = look;
    this.ph = index * 1.7 + 0.4;
    for (const name of ANIMATIONS) this.weights.set(name, name === 'idle' ? 1 : 0);
    const shape = ghostShape as Shape;
    this.shape = shape;
    const face = faceOf(shape);
    // 무늬가 칠해진 몸은 흰색에 그림을 곱한다. 빛나는 색도 그림을 따른다.
    this.baseColor = new THREE.Color(shape.coat ? 0xffffff : look.body);
    this.grayColor = this.baseColor.clone().lerp(new THREE.Color(0x9a9aa6), 0.75);
    this.accent = new THREE.Color(look.accent);

    // 몸: 살짝 스스로 빛나서 밤에도 형태가 읽힌다.
    this.bodyMat = new THREE.MeshStandardMaterial({ color: this.baseColor, roughness: 0.55, emissive: this.baseColor, emissiveIntensity: 0.08, map: shape.coat, emissiveMap: shape.coat });
    if (shape.coat) {
      // 무늬가 칠해진 몸은 색을 곱해서는 바래지 않는다. 그림 색 자체의 물을 뺀다.
      this.bodyMat.onBeforeCompile = (shader) => {
        shader.uniforms.uFade = this.fade;
        shader.fragmentShader = `uniform float uFade;\n${shader.fragmentShader}`.replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11))) * 0.8 + vec3(0.13, 0.13, 0.16), uFade);`,
        );
      };
    }
    rimLit(this.bodyMat);
    this.root.add(this.float);
    this.body = new THREE.Mesh(shape.body, this.bodyMat);
    this.body.castShadow = true;
    this.body.receiveShadow = true;
    this.float.add(this.body);
    // 배: 몸 아래쪽 앞에 붙은 공. 홀쭉할 때는 몸 안에 숨어 있다.
    this.belly = new THREE.Mesh(ball(0.22, 24, 16), this.bodyMat);
    this.belly.position.set(0, 0.13, 0.05);
    this.belly.castShadow = true;
    this.belly.visible = false;
    this.float.add(this.belly);

    const mats = faceMats as NonNullable<typeof faceMats>;
    this.eyes = new THREE.Mesh(face.eyes, mats.eyes);
    this.eyes.position.y = shape.eyeY;
    this.float.add(this.eyes);
    if (face.blush) {
      const blush = new THREE.Mesh(face.blush, mats.blush);
      blush.renderOrder = 2;
      this.float.add(blush);
    }
    this.mouth = new THREE.Mesh(mouthGeo as THREE.BufferGeometry, mats.mouth);
    if (shape.mouthY === null) this.mouth.visible = false;
    else this.mouth.position.set(0, shape.mouthY, shape.surfaceZ(0, shape.mouthY) - 0.004);
    this.float.add(this.mouth);
    // 동물만의 덩어리(귀, 부리, 발, 꼬리).

    // 작은 팔: 어깨(몸 옆)를 축으로 돈다.
    for (const [nub, side] of [
      [this.nubL, 1],
      [this.nubR, -1],
    ] as const) {
      nub.position.set(side * shape.nub.at[0], shape.nub.at[1], shape.nub.at[2]);
      let nubMat = this.bodyMat;
      if (shape.nub.color !== null) {
        nubMat = this.extraMats.find((m) => m.base.getHex() === shape.nub.color)?.mat ?? rimLit(new THREE.MeshStandardMaterial({ color: shape.nub.color, roughness: 0.6, emissive: shape.nub.color, emissiveIntensity: 0.06 }));
        if (!this.extraMats.some((m) => m.mat === nubMat)) this.extraMats.push({ mat: nubMat, base: nubMat.color.clone() });
      }
      const mesh = new THREE.Mesh(shape.nub.geo, nubMat);
      mesh.position.set(side * shape.nub.off[0], shape.nub.off[1], shape.nub.off[2]);
      mesh.castShadow = true;
      nub.add(mesh);
      this.float.add(nub);
    }

    // 선택 고리.
    this.ringMat = new THREE.MeshBasicMaterial({ color: look.accent, transparent: true, opacity: 0, depthWrite: false, toneMapped: false });
    this.ring = new THREE.Mesh(ringGeo as THREE.BufferGeometry, this.ringMat);
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.userData.noAO = true;
    this.ring.renderOrder = 4;
    this.ring.visible = false;
    this.root.add(this.ring);

    this.hit = new THREE.Mesh(capsule(0.34, 0.3), new THREE.MeshBasicMaterial());
    this.hit.position.y = shape.height / 2;
    this.hit.visible = false;
    this.float.add(this.hit);
  }

  // 머리 위 한 점(이름표와 말풍선이 붙는 곳). 사람 캐릭터와 같은 규칙으로, 가만히 있을 때는 떨리지 않게 붙들어 둔다.
  anchor(out: THREE.Vector3): THREE.Vector3 {
    // 몸 한가운데에서 위로 잰다. 엎드리거나 누우면 몸이 낮아진 만큼 이름표도 내려오고, 몸이 뻗은 쪽으로 따라간다.
    this.float.updateWorldMatrix(true, false);
    out.set(0, this.shape.height * 0.55, 0).applyMatrix4(this.float.matrixWorld);
    const tilt = Math.abs(Math.sin(this.params.pitch));
    out.y += (this.shape.height * 0.45 * (1 - tilt) + 0.27 * tilt) * SIZE * Math.max(0.6, this.params.squash) + LABEL_GAP;
    // 미끄러져 나가는 동안에는 이름표도 따라간다.
    if (!this.labelSet || this.busy || Math.abs(this.params.glide) > 0.002 || out.distanceToSquared(this.labelAt) > LABEL_SLACK * LABEL_SLACK) {
      this.labelAt.copy(out);
      this.labelSet = true;
    }
    return out.copy(this.labelAt);
  }

  update(dt: number, time: number, input: CharacterInput): void {
    // ---- 마우스를 올리면 커지고, 누르면 통 ----
    this.grow += ((this.hovered ? 1 : 0) - this.grow) * Math.min(1, dt * 28);
    if (Math.abs((this.hovered ? 1 : 0) - this.grow) < 0.002) this.grow = this.hovered ? 1 : 0;
    this.pokeLeft = Math.max(0, this.pokeLeft - dt);
    const pokeT = 1 - this.pokeLeft / POKE_SECS;
    const bounce = this.pokeLeft > 0 ? Math.sin(pokeT * Math.PI) * POKE_GROW : 0;
    this.root.scale.setScalar(1 + HOVER_GROW * this.grow + bounce);
    // ---- 자세 섞기 ----
    if (input.animation !== this.active) {
      this.prev = this.active;
      this.prevSince = this.since;
      this.active = input.animation;
      this.since = 0;
    } else {
      this.since += dt;
    }
    this.prevSince += dt;
    const rate = 1 - Math.exp(-dt * 8);
    let total = 0;
    for (const name of ANIMATIONS) {
      const now = this.weights.get(name) ?? 0;
      const next = now + ((name === this.active ? 1 : 0) - now) * rate;
      this.weights.set(name, next);
      total += next;
    }

    // ---- 자리와 방향 ----
    // 손에 들려 있는 동안은 자리에서 일어난다(놓으면 다시 앉는다).
    const lifted = this.carryMode === 'held' || this.carryMode === 'reach' || this.carryMode === 'dive';
    const seat = lifted ? null : input.seat;
    if (seat) this.lastSeat = seat;
    const seatTarget = seat ? 1 : 0;
    const anchorSeat = this.lastSeat;
    // 서는 곳에서 자리까지 걷던 빠르기 그대로 이어 미끄러져 들어간다(멈칫했다가 휙 빨려 들어가지 않게).
    // 미끄러짐은 처음 빠르기가 걷는 빠르기와 같고 자리에 닿을 때 0 이 되는 곡선이라, 걸리는 시간은 거리의 두 배를 걷는 빠르기로 나눈 값이다.
    const seatGap = anchorSeat ? Math.hypot(anchorSeat.x - input.x, anchorSeat.z - input.z) : 0;
    const seatSecs = clamp((2 * seatGap) / WALK_SPEED, SEAT_MIN_SECS, SEAT_MAX_SECS);
    const seatRate = dt / seatSecs;
    this.seatBlend = seatTarget === 1 ? Math.min(1, this.seatBlend + seatRate) : Math.max(0, this.seatBlend - seatRate);
    const ease = this.seatBlend * this.seatBlend * (3 - 2 * this.seatBlend);
    const slide = 1 - (1 - this.seatBlend) * (1 - this.seatBlend);
    let x = input.x;
    let z = input.z;
    let hop = 0;
    let seatHeight = 0;
    if (anchorSeat && this.seatBlend > 0) {
      x = mix(input.x, anchorSeat.x, slide);
      z = mix(input.z, anchorSeat.z, slide);
      // 자리에 오르내릴 때 둥실 떠오른다.
      hop = Math.sin(this.seatBlend * Math.PI) * 0.16;
      seatHeight = anchorSeat.height;
    }
    const wantFacing = seat ? seat.facing : input.facing;
    if (!this.placed) {
      this.placed = true;
      this.facing = wantFacing;
      this.root.position.set(x, 0, z);
    }
    let turn = wantFacing - this.facing;
    turn = Math.atan2(Math.sin(turn), Math.cos(turn));
    this.facing += turn * (1 - Math.exp(-dt * 9));
    const moved = Math.hypot(x - this.root.position.x, z - this.root.position.z);
    this.walk += moved * 9.2;

    // ---- 값 계산 ----
    const leftX = Math.cos(this.facing);
    const leftZ = -Math.sin(this.facing);
    const cam = Math.atan2(leftX * input.cameraDir[0] + leftZ * input.cameraDir[1], Math.sin(this.facing) * input.cameraDir[0] + Math.cos(this.facing) * input.cameraDir[1]);
    const ctx: Ctx = { t: time, ph: this.ph, walk: this.walk, since: this.since, seat: ease, seatY: seatHeight * ease, cam, look: anchorSeat ? anchorSeat.look * ease : 0, ground: this.shape.hover === 0 };
    const p = this.params;
    for (const key of KEYS) p[key] = 0;
    p.bar = p.barY = p.barZ = 0;
    for (const key of HAND_L) p[key] = 0;
    for (const key of HAND_R) p[key] = 0;
    for (const name of ANIMATIONS) {
      const weight = (this.weights.get(name) ?? 0) / total;
      if (weight < 0.001) continue;
      const s = this.scratch;
      Object.assign(s, rest());
      ctx.since = name === this.prev ? this.prevSince : this.since;
      POSES[name](s, ctx);
      for (const key of KEYS) p[key] += s[key] * weight;
      if (s.bar > 0) {
        p.bar += s.bar * weight;
        for (const key of BAR_KEYS) p[key] += s[key] * s.bar * weight;
      }
      if (s.handL > 0) for (const key of HAND_L) p[key] += s[key] * s.handL * weight;
      if (s.handR > 0) for (const key of HAND_R) p[key] += s[key] * s.handR * weight;
    }
    ctx.since = this.since;
    if (p.bar > 0) for (const key of BAR_KEYS) p[key] /= p.bar;
    if (p.handL > 0) for (const key of HAND_L) p[key] /= p.handL;
    if (p.handR > 0) for (const key of HAND_R) p[key] /= p.handR;
    // 들어 옮기기 자세를 덮어씌운다(바뀔 때는 빠르게 섞는다).
    this.carrySince += dt;
    this.carryW += ((this.carryMode ? 1 : 0) - this.carryW) * (1 - Math.exp(-dt * 14));
    if (this.carryW < 0.002 && !this.carryMode) this.carryW = 0;
    if (this.carryW > 0) {
      const s = this.scratch;
      Object.assign(s, rest());
      CARRY_POSES[this.carryShown](s, ctx, this.carrySince, this.carrySpeed);
      for (const key of KEYS) p[key] = mix(p[key], s[key], this.carryW);
    }
    // 세로 출렁임: 덜 막힌 용수철이라 몇 번 출렁이다 멈춘다.
    this.jigVel += (-220 * this.jig - 11 * this.jigVel) * Math.min(dt, 1 / 30);
    this.jig += this.jigVel * Math.min(dt, 1 / 30);
    if (Math.abs(this.jig) < 5e-4 && Math.abs(this.jigVel) < 5e-3) this.jig = this.jigVel = 0;
    p.squash += clamp(this.jig, -0.45, 0.45);
    this.fullness.tick(dt);
    p.squash *= this.fullness.squash;
    const f = this.fullness.value;
    this.belly.visible = f > 0.01;
    if (this.belly.visible) {
      // 아래쪽이 옆과 앞으로 퍼진다(입보다 한참 아래라 주둥이처럼 보이지 않게).
      this.belly.position.set(0, 0.13, 0.05 + 0.1 * f);
      this.belly.scale.set(1.2 + 0.2 * f, 0.85 + 0.1 * f, 1 + 0.1 * f);
    }
    this.flashAmount = Math.max(0, this.flashAmount - dt * 1.4);

    // ---- 몸에 적용 ----
    this.root.position.set(x, 0, z);
    this.root.rotation.y = this.facing;
    // 서 있을 때는 바닥에서 떠 있고, 앉으면 자리 위에 내려앉는다(조금만 떠 있다).
    const ground = this.shape.hover === 0;
    if (ground && this.carryW < 0.5 && p.lift < 0.05) {
      // 땅을 딛는 몸은 둥실거리는 대신 숨 쉬듯 살짝 늘었다 준다.
      p.squash += 0.5 * p.lift;
      p.lift = Math.max(0, p.lift);
    }
    const base = mix(this.shape.hover * (1 - this.wet), seatHeight + 0.015, ease);
    // 물에 들어가면 가라앉는다: 서 있으면 어깨까지, 엎드리거나 누우면 몸이 반쯤 잠기게.
    this.wet += ((input.water ?? 0) - this.wet) * (1 - Math.exp(-dt * 6));
    if (this.wet < 0.002 && !input.water) this.wet = 0;
    const flat = clamp(Math.abs(p.pitch) / 1.2, 0, 1);
    const bob = 0.012 * Math.sin(time * 2.3 + this.ph) * (1 - flat);
    const sink = this.wet * (mix(0.52 * this.shape.height * SIZE, 0.33, flat) + bob);
    this.float.position.set(0, Math.max(ground ? 0 : 0.005, base + p.lift + hop) - sink - p.dive, p.glide);
    this.float.rotation.set(p.pitch, p.yaw, p.roll);
    const wide = 1 / Math.sqrt(Math.max(0.3, p.squash));
    this.float.scale.set(wide * SIZE, p.squash * SIZE, wide * SIZE);
    if (this.shape.spin) this.body.rotation.y += dt * p.spin;
    this.eyes.scale.set(Math.max(0.9, Math.min(1.25, p.eye)), Math.max(0.07, p.eye), 1);
    this.eyes.position.set(clamp(p.lookX, -1, 1) * 0.028, this.shape.eyeY + clamp(p.lookY, -1, 1) * 0.022, clamp(p.lookY, -1, 1) * -0.004);
    this.walking += ((this.active === 'walk' ? 1 : 0) - this.walking) * (1 - Math.exp(-dt * 8));
    const open = clamp(p.mouth, 0, 1);
    this.mouth.scale.set(0.024 + 0.008 * open, 0.006 + 0.03 * open, 0.008);
    // 바벨: 몸(늘이기·기울기)이 아니라 뿌리에 붙여 바닥 기준 높이에 둔다. 들려 옮겨지는 동안은 내려놓는다.
    const lifting = p.bar > 0.5 && this.carryW < 0.3;
    // 덤벨을 들고 있는 동안에도 받침대의 덤벨을 숨긴다.
    this.holding = lifting || (p.db > 0.5 && this.carryW < 0.3);
    this.gym.run = p.run;
    this.gym.hit = p.hit;
    const free = 1 - clamp(this.carryW * 3, 0, 1);
    if (lifting && !this.barbell) {
      this.barbell = makeBarbell();
      this.barbell.scale.setScalar(0.92);
      this.barbell.name = 'heldBarbell';
      this.root.add(this.barbell);
    }
    if (this.barbell) {
      this.barbell.visible = lifting;
      this.barbell.position.set(0, p.barY, p.barZ);
    }
    for (const [nub, raise, side] of [
      [this.nubL, p.nubL, 1],
      [this.nubR, p.nubR, -1],
    ] as const) {
      // 들어 올림은 옆으로(몸에서 멀어지게), 내밂은 앞으로.
      nub.rotation.set(-p.nubFwd * 0.9, 0, side * (raise + this.shape.nubRest));
      // 바벨을 쥐면 손이 팔 자리를 떠나 바벨에 가서 붙는다(팔이 없어 손이 닿지 않으면 바벨만 따로 떠 보인다).
      const hand = nub.children[0];
      if (!hand) continue;
      const off = this.shape.nub.off;
      hand.position.set(side * off[0], off[1], off[2]);
      if (lifting && this.barbell && p.grip > 0.001) {
        nub.updateWorldMatrix(true, false);
        gripAt.set(side * GRIP_HALF, this.barbell.position.y, this.barbell.position.z);
        nub.worldToLocal(this.root.localToWorld(gripAt));
        hand.position.lerp(gripAt, clamp(p.grip, 0, 1));
      }
      // 뛰기·치기·덤벨컬: 자세가 정한 자리로 손이 간다.
      const move = clamp(side > 0 ? p.handL : p.handR, 0, 1) * free;
      if (move > 0.001) {
        nub.updateWorldMatrix(true, false);
        if (side > 0) gripAt.set(p.hLx, p.hLy, p.hLz);
        else gripAt.set(p.hRx, p.hRy, p.hRz);
        nub.worldToLocal(this.root.localToWorld(gripAt));
        hand.position.lerp(gripAt, move);
      }
      // 글러브와 덤벨은 손을 따라간다. 뿌리에 붙여 두어 몸이 늘거나 기울어도 모양이 그대로다.
      const i = side > 0 ? 0 : 1;
      const glove = clamp(p.glove, 0, 1) * free;
      const db = clamp(p.db, 0, 1) * free;
      if (glove > 0.02 && !this.gloves[i]) this.root.add((this.gloves[i] = makeGlove()));
      if (db > 0.02 && !this.dumbbells[i]) this.root.add((this.dumbbells[i] = makeDumbbell()));
      const worn = this.gloves[i];
      const held = this.dumbbells[i];
      if (worn) worn.visible = glove > 0.02;
      if (held) held.visible = db > 0.02;
      if (glove > 0.02 || db > 0.02) {
        hand.updateWorldMatrix(true, false);
        this.root.worldToLocal(hand.getWorldPosition(handAt));
        if (worn?.visible) {
          worn.position.copy(handAt);
          worn.scale.setScalar(smooth(glove));
        }
        if (held?.visible) {
          held.position.copy(handAt);
          held.rotation.set(-(side > 0 ? p.dbL : p.dbR), (clamp(p.dbTurn, 0, 1) * Math.PI) / 2, 0);
          held.scale.setScalar(smooth(db));
        }
      }
    }

    // ---- 색(실패하면 바래고, 선택되면 강조색으로 빛난다) ----
    this.selectGlow += ((input.selected ? 1 : 0) - this.selectGlow) * (1 - Math.exp(-dt * 10));
    const glow = this.selectGlow;
    this.fade.value = clamp(p.gray, 0, 1) * 0.9;
    if (!this.shape.coat) this.bodyMat.color.copy(this.baseColor).lerp(this.grayColor, clamp(p.gray, 0, 1));
    else this.bodyMat.color.copy(this.baseColor);
    this.bodyMat.emissive.copy(this.baseColor).lerp(this.accent, glow);
    // 마우스를 올리면 몸도 살짝 밝아진다.
    this.bodyMat.emissiveIntensity = 0.08 * (1 - clamp(p.gray, 0, 1)) + 0.22 * glow + 0.12 * this.grow;
    for (const extra of this.extraMats) {
      extra.mat.color.copy(extra.base).lerp(this.grayColor, clamp(p.gray, 0, 1) * 0.8);
      extra.mat.emissive.copy(extra.mat.color);
      extra.mat.emissiveIntensity = 0.06 + 0.1 * this.grow;
    }
    if (this.flashAmount > 0) {
      // 받아들인 색으로 번쩍였다가 제 색으로 돌아온다.
      const f = this.flashAmount * this.flashAmount;
      this.bodyMat.color.lerp(this.flashColor, 0.55 * f);
      this.bodyMat.emissive.lerp(this.flashColor, f);
      this.bodyMat.emissiveIntensity += 0.7 * f;
    }
    this.ring.visible = glow > 0.01;
    if (this.ring.visible) {
      const onSoft = anchorSeat !== null && !anchorSeat.dangle;
      const scale = 1 + ease * (onSoft ? 0 : 0.3);
      this.ring.scale.set(scale, scale, 1);
      this.ring.position.y = 0.035 + (onSoft ? ease * (seatHeight + 0.02) : 0);
      this.ringMat.opacity = 0.95 * glow;
    }

    let blending = false;
    for (const name of ANIMATIONS) {
      const weight = (this.weights.get(name) ?? 0) / total;
      if (weight > 0.004 && weight < 0.996) blending = true;
    }
    this.busyWhy = this.fullness.busy
      ? '배부름'
      : this.carryMode !== null || this.carryW > 0 || this.jig !== 0 || this.flashAmount > 0
      ? '들어 옮기기'
      : blending
      ? '섞는 중'
      : this.active === 'walk'
        ? '걷기'
        : moved > 1e-4
          ? '이동'
          : Math.abs(turn) > 0.004
            ? '돌기'
            : Math.abs(this.seatBlend - seatTarget) > 1e-3
              ? '앉기'
              : Math.abs((input.selected ? 1 : 0) - glow) > 0.004
                ? '선택 표시'
                : this.active === 'alert' && this.since < 1.4
                  ? '놀람'
                  : this.pokeLeft > 0 || (this.grow > 0 && this.grow < 1)
                    ? '커지기'
                    : '';
    this.busy = this.busyWhy !== '';
  }
}
