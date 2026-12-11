// 밖(Tripo)에서 만든 모델 파일(GLB, 뼈대 포함)을 구성원으로 그린다. 꾸미기에서 「동물」 을 고르면 수달.
// 움직임은 파일에 든 것을 쓰지 않고 뼈를 직접 돌려 만든다.
// 모델은 팔을 옆으로 벌린 자세(T자)로 만들어져 있다. 쉬는 자세(팔 내림)와 곧은 꼬리는 여기서 뼈를 미리 돌려 만든다.

import * as THREE from 'three';
import { type Gear, makeGear, onWaist } from './gear';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { Fullness } from './belly';
import { rimLit } from './skin';
import type { CharacterInput } from './character';
import { type Avatar, type CarryMode, CLIMB, type GhostLook, climbRoute, curlCycle, liftCycle, punchCycle } from './ghost';
import { LOW_BAR, type WallKind } from './climb-walls';
import { BAG, GLOVE, INCLINE, makeBarbell, makeDumbbell, makeGlove } from './furniture-gym';
import type { Seat } from './room';
import { BLOCK_TOP, GLIDE, OUT_SECS, START_AT } from './sim';

// 서 있을 때 키(방 단위).
const HEIGHT = 0.74;
const IDENTITY = new THREE.Quaternion();
const LABEL_GAP = 0.2;
const HOVER_GROW = 0.28;
const POKE_GROW = 0.2;
const POKE_SECS = 0.32;

// 모델 파일마다 다른 값. 눈은 그림으로 구워져 있어 감지 못하므로, 눈알 자리에 눈꺼풀을 덧씌운다.
// 동물 종류마다 하나씩 둔다(animals.ts 의 MODELS). 파일에 없는 뼈는 건너뛰므로 꼬리 없는 동물도 그린다.
export interface ModelSpec {
  url: string;
  // 눈알 가운데(파일 좌표)와 반지름. 비우면 눈꺼풀을 붙이지 않는다(눈 감기가 안 보인다).
  eyes: Array<[number, number, number]>;
  eyeRadius: number;
  // 얼굴 변형에 맞춰 입·눈 부분의 색만 바꾸는 투명 그림.
  expressions?: { mouthMap: string; eyesMap: string };
  // 머리 가운데(파일 좌표). 눈이 바라보는 방향을 잰다.
  headCenter: [number, number, number];
  // 수모 파일. 이 모델의 머리 곡면에 맞춰 만든 것이라 파일 좌표 그대로 머리뼈에 붙인다. null 이면 머리에 아무것도 쓰지 않는다.
  // 방마다 쓰는 것(땀 밴드·꽃 머리핀)도 이 파일에서 만든다(gear.ts).
  cap: string | null;
  // 땀 밴드 가운데 높이(파일 좌표, 이마 쪽). 귀 위로 지나가게 잡는다.
  bandY: number;
  // 허리 높이(파일 좌표). 클라이밍 초크백 벨트를 여기에 두른다.
  waistY: number;
  // 서 있을 때 어깨(팔 뿌리) 높이(방 단위, 바닥에서). 바벨을 어디에 들지 정한다.
  shoulder: number;
  // 쉬는 자세: 벌린 팔을 내리는 각도와 앞으로 내미는 각도.
  // twist: 팔을 제 축으로 트는 각도. 손바닥이 그려진 모델에서, 내린 손의 손바닥이 앞이 아니라 몸 쪽을 보게 한다.
  armRest: { down: number; fwd: number; twist?: number };
  // 가만히 서 있을 때 팔을 쉬는 자세에서 더 움직이는 값(팔이 긴 동물). arm: 뒤로(+), out: 몸 쪽으로 붙이기(-), bend: 팔꿈치 굽히기.
  // 팔이 길면 곧게 내린 팔이 몸에서 떠 막대처럼 보여서, 몸 옆에 붙여 느슨하게 늘어뜨린다. 서 있는 자세(idle·watch·chat·think)만 쓴다.
  armHang?: { arm: number; out: number; bend: number };
  // 꼬리 뼈 이름(뿌리부터). 꼬리가 없으면 빈 목록. tailYaw 는 옆으로 휜 꼬리를 곧게 펴는 각도.
  tail: string[];
  tailYaw: number;
  // 팔이 짧고 뻣뻣한 날개다(펭귄). 팔을 굽히거나 머리 위로 넘기는 동작을 날개에 맞게 바꾼다.
  wing?: boolean;
  // 배영에서 팔을 머리 위로 넘기지 않고 옆으로 낮게 돌려 넘기는 정도(0 ~ 1, 날개는 늘 1). 팔이 짧은 동물은 곧게 넘기면
  // 얼굴 옆에 막대처럼 서고 가슴을 가로질러 보인다.
  backSweep?: number;
  // 그림에 구워진 눈이 작은 점이면, 그 자리에 반짝이는 검은 눈알을 이 반지름(파일 좌표)으로 덧붙인다. 눈꺼풀도 이 크기를 덮는다.
  eyeBall?: number;
  // 꼬리가 몸 축을 따라 곧게 뻗지 않고 아래로 내려와 옆으로 휜 모양이다(레서판다). 헤엄치며 몸을 굴리면 꼬리가 위로 휘둘려
  // 솟으므로, 물에 엎드리거나 누우면 꼬리 마디를 물과 나란히 몸 뒤쪽으로 곧게 편다.
  tailStraight?: boolean;
  // 사람 체형이다(팔다리가 길다). 걸을 때 뒤뚱거림을 줄이고 팔꿈치를 굽혀 흔들며, 걸음 박자를 늦춘다.
  human?: boolean;
  // 다른 동물보다 크게 그리는 배율(기본 1). 키 HEIGHT 에 곱한다. shoulder 는 배율을 곱하기 전 값으로 적는다.
  size?: number;
  // 엎드리거나 누워 헤엄칠 때 더 가라앉는 깊이(방 단위, 기본 0). 몸통이 두꺼운 동물은 배율만큼만 잠기면 등이 물 위로 솟는다.
  swimSink?: number;
  // 눈꺼풀 색을 집을 털 자리(파일 좌표). 비우면 눈 바로 위에서 집는다. 눈 위에 흰 눈썹 무늬가 있으면 다른 자리를 적는다.
  lidFur?: [number, number, number];
  // 꼬리에 고리 무늬를 칠한다(레서판다). 그림에 구워진 꼬리 무늬가 옅고 뿌리 쪽은 살이 늘어나 얼룩져 보여서, 꼬리 뼈를 따라
  // 잰 길이로 바탕·고리·끝 색을 그림 위에 덮는다(뿌리 얼룩도 바탕색으로 덮인다). rings 는 고리 수, strength 는 고리 색을 바탕에 섞는 정도(1 이면 band 그대로).
  tailRings?: { rings: number; base: number; band: number; tip: number; strength: number };
  // 겉면 앞쪽만 그린다(모델 파일은 양면). 엎드려 꼬리를 펴면 꼬리 뿌리 살이 접혀 그 안쪽 면이 짙은 찢어진 자국처럼 보인다.
  oneSided?: boolean;
}

export const OTTER: ModelSpec = {
  url: '/otter-rig7.glb',
  eyes: [
    [0.338, 0.794, -0.155],
    [0.338, 0.794, 0.155],
  ],
  eyeRadius: 0.042,
  headCenter: [0.17, 0.78, 0],
  cap: '/otter-cap8.glb',
  bandY: 0.925,
  waistY: 0.26,
  shoulder: 0.33,
  armRest: { down: 1.3, fwd: 0.4 },
  tail: ['Tail01', 'Tail02', 'Tail03', 'Tail04'],
  tailYaw: 0.62,
};

// 펭귄. 꼬리가 없다. 수모는 수달 수모를 펭귄 머리에 맞춘 파일을 쓴다.
// TODO(펭귄 실제 값): 아래 숫자는 자리만 채운 값이다. 모델을 만든 쪽이 잰 값으로 바꾼다.
//   eyes / eyeRadius / headCenter: penguin-rig1.glb 파일 좌표(앞이 +x). 눈 값을 모르는 동안은 눈꺼풀을 붙이지 않는다.
//   armRest: 날개를 내리는 각도.
export const PENGUIN: ModelSpec = {
  url: '/penguin-rig1.glb',
  // 모델 자체에서 두 눈 높이·간격이 조금 다르다(재서 넣은 값).
  eyes: [
    [0.239, 0.702, -0.12],
    [0.242, 0.698, 0.105],
  ],
  eyeRadius: 0.018,
  headCenter: [-0.02, 0.79, 0],
  cap: '/penguin-cap1.glb',
  bandY: 0.84,
  waistY: 0.33,
  shoulder: 0.38,
  armRest: { down: 1.3, fwd: 0.1 },
  tail: [],
  tailYaw: 0,
  wing: true,
};

// 레서판다. 꼬리가 등 뒤에서 한쪽 옆으로 둥글게 휘어 바닥 가까이 놓인다(꼬리뼈 넷은 꼬리 겉면을 따라 잡았다).
// 수모는 큰 귀를 감싸 덮어 귀 자리가 볼록 솟는다. 값은 redpanda-rig1.glb 에서 잰 것(파일 좌표, 앞이 +x).
// rig3 은 rig1 의 팔을 어깨 바깥에서 60% 로 줄인 것이다(팔 말고는 rig1 과 같아 다른 값은 그대로 쓴다).
export const RED_PANDA: ModelSpec = {
  url: '/redpanda-rig3.glb',
  eyes: [
    [0.364, 0.677, -0.089],
    [0.366, 0.677, 0.082],
  ],
  eyeRadius: 0.013,
  headCenter: [0.14, 0.72, 0],
  cap: '/redpanda-cap1.glb',
  bandY: 0.79,
  waistY: 0.24,
  shoulder: 0.33,
  armRest: { down: 1.3, fwd: 0.3 },
  armHang: { arm: 0.15, out: -0.25, bend: 0.3 },
  tail: ['Tail01', 'Tail02', 'Tail03', 'Tail04'],
  // 옆으로 휜 꼬리를 펴지 않는다. 뿌리 마디 하나만 옆으로 크게 돌리면 엉덩이와 이어진 살이 비틀려 꼬리 뿌리 아래가 뾰족하게 튀어나온다.
  tailYaw: 0,
  tailStraight: true,
  backSweep: 1,
  eyeBall: 0.037,
  tailRings: { rings: 4, base: 0xb84a21, band: 0xebba7e, tip: 0x5a2414, strength: 0.6 },
  oneSided: true,
};

// 북극곰. 어깨·가슴이 두툼한 곰이다(머리는 키의 4분의 1쯤으로 다른 동물보다 작다). 엉덩이의 짧은 꼬리는 몸통을 따른다(꼬리뼈 없음).
// 눈은 모델에 빚어져 있다(eyeBall 없음). 값은 polarbear-rig3.glb 에서 잰 것(파일 좌표, 앞이 +x).
export const POLAR_BEAR: ModelSpec = {
  url: '/polarbear-rig3.glb',
  eyes: [
    [0.13, 0.807, -0.046],
    [0.13, 0.807, 0.046],
  ],
  eyeRadius: 0.016,
  headCenter: [0.03, 0.77, 0],
  cap: '/polarbear-cap3.glb',
  bandY: 0.845,
  waistY: 0.42,
  shoulder: 0.5,
  armRest: { down: 1.3, fwd: 0.3 },
  armHang: { arm: 0.28, out: -0.3, bend: 0.12 },
  tail: [],
  tailYaw: 0,
  size: 1.35,
  swimSink: 0.06,
};

// 로고를 바탕으로 새로 생성한 담비 N1. 작은 미소 표면으로 평소에는 입을 닫고,
// 반가움·완료 때는 원본의 활짝 웃는 입을 쓴다. tools/dambi/expressions.py 참조.
export const DAMBI: ModelSpec = {
  url: '/dambi-rig9.glb',
  eyes: [],
  eyeRadius: 0.056,
  expressions: { mouthMap: '/dambi-mouth.png', eyesMap: '/dambi-eyes.png' },
  lidFur: [0.30, 0.83, -0.08],
  headCenter: [0.1, 0.73, -0.08],
  cap: '/dambi-cap4.glb',
  bandY: 0.84,
  waistY: 0.28,
  shoulder: 0.33,
  // rig9 는 팔을 몸에서 떼어 옆으로 곧게 뻗은 자세로 다시 놓았다(tools/dambi/free-arms.py). 다른 동물처럼 내린다.
  // twist: 내린 손의 발바닥이 앞이 아니라 옆구리를 보게 튼다.
  armRest: { down: 1.15, fwd: 0.3, twist: 1.5 },
  tail: [],
  tailYaw: 0,
  backSweep: 1,
};

const loads = new Map<string, Promise<GLTF>>();
// 모델 파일을 미리 받아 둔다(시키기 연출이 처음 뜰 때 동물이 늦게 나타나지 않게).
export function preloadModel(url: string): Promise<unknown> {
  return load(url).catch(() => undefined);
}
function load(url: string): Promise<GLTF> {
  let p = loads.get(url);
  if (!p) {
    p = new GLTFLoader().loadAsync(url);
    loads.set(url, p);
  }
  return p;
}

interface Joint {
  bone: THREE.Bone;
  rest: THREE.Quaternion;
  // 쉬는 자세에서 부모의 방향(몸 좌표). 몸 좌표 축으로 돌리려고 쓴다.
  parent: THREE.Quaternion;
  parentInv: THREE.Quaternion;
}

// 한 장면의 자세. 각도는 몸 좌표(앞 = +z, 위 = +y, 왼쪽 = +x) 기준.
interface Pose {
  // 몸 전체: 띄우기, 앞으로 밀기, 숙이기(+앞), 옆으로 기울기, 세로 배율.
  lift: number;
  glide: number;
  pitch: number;
  roll: number;
  // 물속으로 더 가라앉힌 깊이(m, 잠영).
  dive: number;
  // 몸통 긴 축(발 → 머리)으로 굴리기. 엎드려 있으면 +가 왼쪽 어깨를 물 위로 올린다(헤엄의 롤링).
  twist: number;
  squash: number;
  // 허리와 머리(+앞으로 숙임), 머리 돌리기와 갸웃.
  spine: number;
  nod: number;
  yaw: number;
  tilt: number;
  // 팔: 앞뒤(−앞, −π 면 머리 위), 옆으로 벌리기(+밖), 팔꿈치 굽히기(+굽힘).
  armL: number;
  armR: number;
  outL: number;
  outR: number;
  bendL: number;
  bendR: number;
  // 꼬리: 들기(+위), 옆으로 흔들기.
  tail: number;
  wag: number;
  // 다리: 앞뒤(−앞).
  legL: number;
  legR: number;
  // 눈 감기(0 뜸 ~ 1 감음)와 색 바램.
  eye: number;
  gray: number;
  // 손에 든 바벨(헬스장): 보이는 정도(0 ~ 1), 바닥에서의 높이와 몸 앞쪽으로 떨어진 거리(뿌리 기준, m).
  bar: number;
  barY: number;
  barZ: number;
  // 앞발을 바벨 자리(barY·barZ)로 뻗는 정도와, 바벨이 앞발에 쥐인 정도(0 ~ 1). 쥐면 바벨이 앞발을 따라간다.
  reach: number;
  grip: number;
  // 팔을 길이 쪽으로 늘이는 정도(0 = 그대로). 팔이 짧아 벤치프레스에서 바를 밀어 올린 티가 나지 않아, 밀 때 만화처럼 조금 늘인다.
  stretch: number;
  // 헬스장 기구를 움직이는 값: 러닝머신에서 뛰는 정도와 샌드백에 글러브가 닿는 순간의 세기(0 ~ 1).
  run: number;
  hit: number;
  // 앞발에 든 덤벨과 낀 글러브가 보이는 정도(0 ~ 1).
  db: number;
  glove: number;
  // 덤벨 손잡이를 좌우로 눕힌 정도(0 = 아래팔과 직각으로 앞뒤, 1 = 좌우. 프레스는 좌우로 쥔다).
  dbTurn: number;
  // 잽을 내지른 정도(0 ~ 1). 다 뻗은 순간에 글러브 끝이 샌드백에 닿는지 재는 데 쓴다.
  jab: number;
}
const KEYS: Array<keyof Pose> = ['dive', 'lift', 'glide', 'pitch', 'roll', 'twist', 'squash', 'spine', 'nod', 'yaw', 'tilt', 'armL', 'armR', 'outL', 'outR', 'bendL', 'bendR', 'tail', 'wag', 'legL', 'legR', 'eye', 'gray', 'bar', 'reach', 'grip', 'stretch', 'run', 'hit', 'db', 'glove', 'dbTurn', 'jab'];
// 바벨 자리는 따로 섞는다(바벨을 든 자세끼리만 평균을 낸다. 걷기·쉬기와 섞일 때 바벨이 바닥으로 끌려 내려가지 않게).
const BAR_KEYS: Array<'barY' | 'barZ'> = ['barY', 'barZ'];
const rest = (): Pose => ({ dive: 0, lift: 0, glide: 0, pitch: 0, roll: 0, twist: 0, squash: 1, spine: 0, nod: 0, yaw: 0, tilt: 0, armL: 0, armR: 0, outL: 0, outR: 0, bendL: 0, bendR: 0, tail: 0, wag: 0, legL: 0, legR: 0, eye: 0, gray: 0, bar: 0, barY: 0, barZ: 0, reach: 0, grip: 0, stretch: 0, run: 0, hit: 0, db: 0, glove: 0, dbTurn: 0, jab: 0 });

interface Ctx {
  t: number;
  // 이 자세가 된 뒤 흐른 시간.
  since: number;
  // 앉은 정도(0~1).
  seat: number;
  // 카메라가 몸 앞에서 벗어난 각도.
  cam: number;
  // 어깨 높이(ModelSpec.shoulder)와 앉은 자리 높이(바닥에서, 앉은 정도를 곱한 값).
  shoulder: number;
  seatY: number;
  // 팔 길이(어깨에서 앞발 바닥까지, 모델에서 잰 값).
  arm: number;
  // 구성원마다 다른 박자 어긋남(같은 벽 둘이 한꺼번에 움직이지 않게).
  ph: number;
  // 샌드백 앞에 서는 거리의 보정(m). 다 뻗은 글러브 끝이 샌드백 겉에 닿게 아바타가 재서 맞춘다.
  punchFix: number;
  // 팔이 짧고 뻣뻣한 날개인 정도(펭귄 1, 그 밖 0).
  wing: number;
  // 배영에서 팔을 옆으로 돌려 넘기는 정도(ModelSpec.backSweep, 날개는 1).
  sweep: number;
  // 서 있을 때 팔을 늘어뜨리는 값(ModelSpec.armHang). 없는 동물은 모두 0.
  hang: { arm: number; out: number; bend: number };
  // 걷는 정도(0~1). 걸을 때는 팔을 앞뒤로 흔드니 뒤로 뺀 값을 푼다.
  stride: number;
  // 걸음 박자(라디안)와 사람 체형인지(1/0). 들어 옮기기 자세가 걸음을 이어 갈 때 쓴다.
  walk: number;
  human: number;
}

// 사람 체형의 걸음: 다리를 크게 엇갈리고, 팔은 팔꿈치를 굽혀 반대로 흔든다(arms 0 이면 다리만). 몸은 조금만 흔든다.
function humanGait(p: Pose, c: Ctx, arms = 1): void {
  const s = Math.sin(c.walk);
  const st = c.stride;
  p.lift += Math.abs(Math.cos(c.walk)) * 0.028 * st;
  p.roll += s * 0.03 * st;
  p.pitch += 0.05 * st;
  p.legL += -s * 0.55 * st;
  p.legR += s * 0.55 * st;
  if (!arms) return;
  p.armL += s * 0.5 * st;
  p.armR += -s * 0.5 * st;
  p.bendL += (0.3 + 0.4 * Math.max(0, -s)) * st;
  p.bendR += (0.3 + 0.4 * Math.max(0, s)) * st;
}

const NO_HANG = { arm: 0, out: 0, bend: 0 };

// 서 있는 자세의 팔: 몸 옆에 붙여 느슨하게 늘어뜨린다. 앉거나 걸으면 팔을 뒤로 빼지 않는다(등받이에 박히고, 걸음의 팔 흔들기가 뒤로 쏠린다).
// keep 은 그 팔이 늘어져 있는 정도(1 = 그대로, 0 = 다른 동작이 다 가져감).
function hangArm(p: Pose, c: Ctx, side: 'L' | 'R', keep = 1): void {
  const arm = c.hang.arm * (1 - c.seat) * (1 - c.stride) * keep;
  const out = c.hang.out * keep;
  const bend = c.hang.bend * keep;
  if (side === 'L') {
    p.armL += arm;
    p.outL += out;
    p.bendL += bend;
  } else {
    p.armR += arm;
    p.outR += out;
    p.bendR += bend;
  }
}

type Kind = 'idle' | 'sleep' | 'work' | 'play' | 'hold' | 'chat' | 'watch' | 'think' | 'wait' | 'alert' | 'down' | 'stretch' | 'clam' | 'swimFree' | 'swimBreast' | 'swimBack' | 'swimFly' | 'swimStart' | 'swimGlide' | 'swimOut' | 'incline' | 'deadlift' | 'climb' | 'climbSlab' | 'climbOver' | 'climbRoof' | 'hang' | 'run' | 'punch' | 'curl';
const KINDS: Kind[] = ['swimFree', 'swimBreast', 'swimBack', 'swimFly', 'swimStart', 'swimGlide', 'swimOut', 'idle', 'sleep', 'work', 'play', 'hold', 'chat', 'watch', 'think', 'wait', 'alert', 'down', 'stretch', 'clam', 'incline', 'deadlift', 'climb', 'climbSlab', 'climbOver', 'climbRoof', 'hang', 'run', 'punch', 'curl'];

function kindOf(animation: string): Kind {
  switch (animation) {
    case 'sleep':
      return 'sleep';
    case 'type':
    case 'cook':
      return 'work';
    case 'play':
      return 'play';
    case 'read':
    case 'phone':
      return 'hold';
    case 'chat':
      return 'chat';
    case 'watch':
      return 'watch';
    case 'think':
      return 'think';
    case 'wait':
      return 'wait';
    case 'alert':
      return 'alert';
    case 'down':
      return 'down';
    case 'stretch':
      return 'stretch';
    case 'hang':
      return 'hang';
    case 'climb':
    case 'climbSlab':
    case 'climbOver':
    case 'climbRoof':
      return animation;
    case 'clam':
      return 'clam';
    case 'incline':
    case 'deadlift':
    case 'run':
    case 'punch':
    case 'curl':
      return animation;
    case 'swim':
    case 'swimFree':
      return 'swimFree';
    case 'swimBreast':
      return 'swimBreast';
    case 'swimBack':
      return 'swimBack';
    case 'swimFly':
      return 'swimFly';
    case 'swimStart':
    case 'swimGlide':
    case 'swimOut':
      return animation;
    default:
      return 'idle';
  }
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

// 팔을 몸 좌표의 한 방향으로 뻗는다. out = 바깥(왼팔이면 왼쪽), up = 머리 쪽, front = 배 쪽.
// 어깨는 옆으로 벌려서 머리 위로 올라간다(앞으로 돌려 올리면 넓은 머리에 걸린다).
function aim(p: Pose, side: 'L' | 'R', out: number, up: number, front: number, bend: number): void {
  const n = Math.hypot(out, up, front) || 1;
  const arm = -Math.asin(clamp(front / n, -1, 1));
  const open = Math.atan2(Math.max(0.02, out), -up);
  if (side === 'L') {
    p.armL = arm;
    p.outL = open;
    p.bendL = bend;
  } else {
    p.armR = arm;
    p.outR = open;
    p.bendR = bend;
  }
}

// 세 자세 사이의 팔: 쉬기(a = 0) → 뻗기(a = 1, w = 0) → 들기(w = 1). 값은 aim 의 [out, up, front, bend].
type Aim = [number, number, number, number];
function aim3(p: Pose, a: number, w: number, restAim: Aim, reachAim: Aim, workAim: Aim): void {
  const v = restAim.map((r, i) => {
    const reached = r + (reachAim[i] - r) * a;
    return reached + (workAim[i] - reached) * w;
  }) as Aim;
  aim(p, 'L', ...v);
  aim(p, 'R', ...v);
}

// 젓기 한 바퀴(u = 0~1)의 빠르기: 앞으로 뻗은 자리(u = 0)에서 머물렀다가 물을 잡고, 밀어내는 끝에서 가장 빠르다.
function strokeAngle(u: number, hold: number): number {
  const f = u - Math.floor(u);
  return Math.PI * 2 * f - hold * Math.sin(Math.PI * 2 * f);
}

// 자유형·접영의 팔: 머리 앞으로 뻗기(입수) → 팔꿈치를 세워 물 잡기 → 배 밑으로 당기기 → 허벅지 옆까지 밀기 →
// 팔꿈치를 높이 들어 물 위 옆으로 되돌리기.
function crawlArm(p: Pose, side: 'L' | 'R', u: number, wide = 0): void {
  const a = strokeAngle(u, 0.42);
  const s = Math.sin(a);
  const under = Math.max(0, s);
  const over = Math.max(0, -s);
  aim(p, side, 0.42 + wide + 0.2 * under + (0.75 + wide) * over, Math.cos(a), 0.95 * under - 0.5 * over, 1.0 * under + 0.9 * over);
}

// 배영의 팔: 머리 위로 곧게 넣기(입수) → 옆으로 벌리며 팔꿈치를 굽혀 물 잡기 → 허벅지까지 밀기 →
// 곧게 편 팔을 하늘로 들어 넘기기.
// 날개나 짧은 팔(wing = 1)은 머리 위로 넘기면 배 위를 가로질러 보인다: 굽히지 않고 옆으로 크게 벌려
// 물 위를 낮게 돌려 넘긴다(위에서 봐도 젓는 팔이 몸 밖으로 보인다).
function backArm(p: Pose, side: 'L' | 'R', u: number, wing = 0): void {
  const a = strokeAngle(u, 0.3);
  const s = Math.sin(a);
  const under = Math.max(0, s);
  const over = Math.max(0, -s);
  aim(
    p,
    side,
    0.42 + 0.55 * under - 0.12 * over + wing * (0.5 + 0.55 * over),
    Math.cos(a),
    -0.6 * under * (1 - 0.6 * wing) + (1.0 - 0.6 * wing) * over,
    1.0 * under * (1 - wing),
  );
}

const POSES: Record<Kind, (p: Pose, c: Ctx) => void> = {
  idle(p, c) {
    p.yaw = Math.sin(c.t * 0.43) * 0.14;
    p.tilt = Math.sin(c.t * 0.7) * 0.05;
    hangArm(p, c, 'L');
    hangArm(p, c, 'R');
  },
  // 졸기: 고개를 떨구고 느리게 숨 쉰다. 가끔 고개가 더 떨어졌다가 올라온다.
  sleep(p, c) {
    const breathe = Math.sin(c.t * 1.4);
    const dip = Math.max(0, Math.sin(c.t * 0.5)) ** 6;
    p.spine = 0.2 + 0.02 * breathe;
    p.nod = 0.36 + 0.03 * breathe + 0.14 * dip;
    p.tilt = 0.1;
    p.pitch = 0.1 * c.seat;
    p.squash = 1 + 0.012 * breathe;
    p.armL = p.armR = -0.2;
    p.eye = 1;
  },
  // 일하기: 두 팔을 앞으로 내밀어 번갈아 두드린다.
  work(p, c) {
    const tap = Math.sin(c.t * 11);
    p.spine = 0.1;
    p.nod = 0.12 + 0.02 * Math.sin(c.t * 2.3);
    p.armL = -0.62 + 0.12 * tap;
    p.armR = -0.62 - 0.12 * tap;
    p.outL = p.outR = 0.4;
    p.yaw = Math.sin(c.t * 0.9) * 0.05;
  },
  // 놀기: 앞에 놓인 것을 두 손으로 번갈아 톡톡 치며 몸을 들썩인다.
  play(p, c) {
    const pat = Math.sin(c.t * 6);
    p.spine = 0.14;
    p.nod = 0.2;
    p.armL = -0.7 + 0.35 * Math.max(0, pat);
    p.armR = -0.7 + 0.35 * Math.max(0, -pat);
    p.outL = p.outR = 0.45;
    p.lift = 0.015 * Math.abs(pat);
    p.roll = 0.05 * Math.sin(c.t * 3);
    p.tilt = 0.08 * Math.sin(c.t * 3);
  },
  // 읽기, 휴대폰: 두 팔을 모아 들고 고개를 숙여 들여다본다.
  hold(p, c) {
    p.spine = 0.06;
    p.nod = 0.22 + 0.02 * Math.sin(c.t * 1.1);
    p.armL = p.armR = -0.72;
    p.outL = p.outR = 0.38;
    p.tilt = 0.04 * Math.sin(c.t * 0.6);
  },
  // 이야기: 고개를 끄덕이고 갸웃거리며 한 팔을 가끔 든다.
  chat(p, c) {
    p.nod = 0.06 * Math.sin(c.t * 3.1);
    p.tilt = 0.13 * Math.sin(c.t * 1.6);
    p.yaw = 0.18 * Math.sin(c.t * 0.8);
    const wave = Math.max(0, Math.sin(c.t * 0.9));
    p.armR = -0.6 * wave;
    p.outR = 0.45 * wave + 0.1 * wave * Math.sin(c.t * 7);
    hangArm(p, c, 'L');
    hangArm(p, c, 'R', 1 - wave);
  },
  // 보기: 고개를 조금 들고 가만히 본다.
  watch(p, c) {
    p.nod = -0.08;
    p.tilt = 0.04 * Math.sin(c.t * 0.5);
    p.spine = -0.03;
    hangArm(p, c, 'L');
    hangArm(p, c, 'R');
  },
  // 생각: 고개를 갸웃하고 한 손을 턱 쪽으로 올린다.
  think(p, c) {
    p.nod = -0.1;
    p.tilt = 0.2 + 0.03 * Math.sin(c.t * 1.2);
    p.yaw = 0.15 * Math.sin(c.t * 0.5);
    p.armR = -0.72;
    p.outR = 0.42;
    p.lift = 0.006 * Math.sin(c.t * 2.2);
    hangArm(p, c, 'L');
  },
  // 뒤에서 도는 작업 기다리기: 일손을 놓고 몸을 뒤로 젖혀, 머리 위에서 도는 표시를 고개로 빙글빙글 따라간다.
  // 두 팔은 내려놓고 몸은 그 박자로 좌우로 흔들린다. 꼬리도 따라 흔든다.
  wait(p, c) {
    const a = c.t * 2.1;
    p.spine = -0.08;
    p.pitch = -0.06 * (1 - c.seat);
    p.nod = -0.26 + 0.13 * Math.sin(a);
    p.yaw = 0.36 * Math.cos(a);
    p.tilt = 0.1 * Math.cos(a);
    p.roll = 0.07 * Math.sin(a);
    p.armL = 0.12 + 0.06 * Math.sin(a);
    p.armR = 0.12 - 0.06 * Math.sin(a);
    p.outL = p.outR = 0.1;
    p.tail = 0.15;
    p.wag = 0.3 * Math.sin(a);
  },
  // 놀람(허락 기다림): 펄쩍 뛰고 두 팔을 벌려 흔들며 화면 쪽을 본다.
  alert(p, c) {
    const first = c.since < 0.45 ? Math.sin((c.since / 0.45) * Math.PI) * 0.22 : 0;
    const again = c.since > 0.45 ? 0.06 * Math.abs(Math.sin((c.since - 0.45) * 3.6)) : 0;
    p.lift = (first + again) * (1 - c.seat * 0.4);
    p.squash = 1 + 0.05 * (first / 0.22);
    p.nod = -0.16;
    p.yaw = clamp(c.cam, -1, 1) * 0.5;
    p.outL = 0.75 + 0.2 * Math.sin(c.t * 8);
    p.outR = 0.75 + 0.2 * Math.sin(c.t * 8 + Math.PI);
    p.armL = p.armR = -0.2;
  },
  // 실패: 어깨와 고개를 푹 떨구고 색이 바랜다.
  down(p, c) {
    p.spine = 0.26;
    p.nod = 0.42 + 0.015 * Math.sin(c.t * 1.2);
    p.tilt = 0.12;
    p.squash = 0.95 + 0.008 * Math.sin(c.t * 1.2);
    p.armL = p.armR = -0.1;
    p.outL = p.outR = -0.08;
    p.eye = 0.55;
    p.gray = 1;
  },
  // 기지개: 두 팔을 옆으로 쭉 벌리고 몸을 뒤로 젖힌다.
  stretch(p, c) {
    const u = Math.sin(clamp(c.since / 3.2, 0, 1) * Math.PI);
    p.outL = p.outR = 0.9 * u;
    p.armL = p.armR = 0.15 * u;
    p.spine = -0.14 * u;
    p.nod = -0.22 * u;
    p.squash = 1 + 0.05 * u;
    p.eye = u > 0.5 ? 1 : 0;
  },
  // 수달 고유 활동: 뒤로 비스듬히 기대앉아 배를 두 앞발로 번갈아 톡톡 두드린다.
  // (완전히 누우면 화면 쪽으로 몸 밑바닥이 보여서 반쯤만 기댄다.)
  clam(p, c) {
    const knock = Math.sin(c.t * 5);
    p.pitch = -0.42 + 0.03 * Math.sin(c.t * 1.3);
    p.roll = 0.06 * Math.sin(c.t * 0.9);
    p.lift = 0.02;
    p.glide = 0.08;
    p.nod = 0.34 + 0.05 * Math.max(0, knock);
    p.tilt = 0.08 * Math.sin(c.t * 0.8);
    p.armL = -0.7 + 0.3 * Math.max(0, knock);
    p.armR = -0.7 + 0.3 * Math.max(0, -knock);
    p.outL = p.outR = 0.42;
    p.legL = -0.25 + 0.12 * Math.sin(c.t * 1.7);
    p.legR = -0.25 + 0.12 * Math.sin(c.t * 1.7 + 2);
  },
  // ---- 헤엄(수영장) ----
  // 자유형: 엎드려 두 팔을 번갈아 젓는다. 몸통이 긴 축으로 굴러(롤링) 되돌리는 팔의 어깨가 물 위로 나오고,
  // 뻗은 팔의 어깨는 물속으로 내려가 물을 잡는다. 머리는 따라 구르지 않고 앞을 본다. 발은 팔 한 바퀴에 여섯 번 찬다.
  swimFree(p, c) {
    const u = (c.t * 3.9) / (Math.PI * 2);
    const w = u * Math.PI * 2;
    p.pitch = 1.15;
    p.lift = 0.01 * Math.sin(w * 2);
    p.twist = -0.55 * Math.sin(w - 0.25);
    p.nod = -0.7;
    p.yaw = -0.8 * p.twist;
    crawlArm(p, 'L', u);
    crawlArm(p, 'R', u + 0.5);
    p.legL = 0.3 * Math.sin(w * 3);
    p.legR = -0.3 * Math.sin(w * 3);
    p.wag = 0.18 * Math.sin(w);
  },
  // 평영: 두 팔을 앞으로 모아 뻗었다가 옆으로 벌려 당기고 두 발을 같이 찬다. 당길 때 머리가 물 위로 솟는다.
  swimBreast(p, c) {
    const w = c.t * 3.4;
    const pull = Math.max(0, Math.sin(w));
    const kick = Math.max(0, Math.sin(w - 1.6));
    p.pitch = 1.22 - 0.2 * pull;
    p.lift = 0.05 * pull;
    p.nod = -0.65 - 0.15 * pull;
    p.armL = p.armR = -2.5 + 1.6 * pull;
    p.outL = p.outR = 0.55 + 0.75 * Math.sin(pull * Math.PI);
    p.bendL = p.bendR = 0.5 * pull;
    p.legL = p.legR = -0.3 + 0.55 * kick;
    p.squash = 1 + 0.04 * kick;
  },
  // 배영: 누워서 두 팔을 번갈아 머리 위로 넘겨 젓는다. 넘기는 팔의 어깨가 물 위로 나오게 몸통이 구르고,
  // 머리는 가만히 하늘을 본다.
  swimBack(p, c) {
    const u = (c.t * 3.6) / (Math.PI * 2);
    const w = u * Math.PI * 2;
    p.pitch = -1.36;
    p.lift = 0.01 * Math.sin(w * 2);
    p.twist = 0.5 * Math.sin(w - 0.2);
    p.nod = 0.3;
    p.yaw = -0.9 * p.twist;
    backArm(p, 'L', u, c.sweep);
    backArm(p, 'R', u + 0.5, c.sweep);
    // 날개 달린 몸은 발이 앞으로 나와 있어 누우면 물 밖으로 곧게 선다: 다리를 등 쪽으로 눕혀 물속에서 찬다.
    const legBase = -0.1 + 0.95 * c.wing;
    p.legL = legBase + (0.28 - 0.08 * c.wing) * Math.sin(w * 3);
    p.legR = legBase - (0.28 - 0.08 * c.wing) * Math.sin(w * 3);
    p.wag = 0.15 * Math.sin(w);
  },
  // 접영: 두 팔을 한꺼번에 앞으로 넘겨 젓고, 온몸이 물결치듯 오르내리며 두 발과 꼬리를 모아 찬다.
  swimFly(p, c) {
    const w = c.t * 3.8;
    p.pitch = 1.15 + 0.2 * Math.sin(w - 0.9);
    p.lift = 0.06 * Math.sin(w);
    p.spine = 0.14 * Math.sin(w - 0.5);
    p.nod = -0.65 - 0.2 * Math.sin(w);
    crawlArm(p, 'L', w / (Math.PI * 2) + 0.5, 0.2);
    crawlArm(p, 'R', w / (Math.PI * 2) + 0.5, 0.2);
    p.legL = p.legR = 0.38 * Math.sin(w - 1.8);
    p.tail = 0.5 * Math.sin(w - 2.2);
  },
  // 출발대 출발(sim.ts 의 START_AT 과 같은 때): 출발대에 폴짝 올라서서 → 허리를 숙여 두 앞발로 출발대 앞끝을 잡고,
  // 한 발은 앞끝에 한 발은 뒤로 빼 웅크린다(크라우칭 스타트) → 멈춰 있다가 두 팔을 머리 위로 모아 뻗으며
  // 앞으로 날아 머리부터 물에 들어간다.
  swimStart(p, c) {
    const s = c.since;
    const up = clamp(s / START_AT.up, 0, 1);
    const set = smooth((s - START_AT.up) / 0.6);
    const fly = clamp((s - START_AT.set) / (START_AT.fly - START_AT.set), 0, 1);
    const k = smooth(fly);
    p.lift = BLOCK_TOP * smooth(up) + 0.1 * Math.sin(Math.PI * up);
    p.pitch = 0.85 * set;
    p.nod = -0.35 * set;
    p.spine = 0.15 * set;
    aim(p, 'L', 0.18, -1, 0.75 * set + 0.05, 0.15);
    aim(p, 'R', 0.18, -1, 0.75 * set + 0.05, 0.15);
    // 숙인 몸에서도 다리는 바닥을 딛게 앞으로 돌린다. 뒷발은 덜 돌려 뒤로 빠져 보인다.
    p.legL = -0.85 * set;
    p.legR = -0.35 * set;
    p.squash = 1 - 0.06 * set;
    if (fly > 0) {
      p.lift = mix(BLOCK_TOP, 0, fly) + 0.3 * Math.sin(Math.PI * fly);
      p.pitch = mix(0.85, 1.45, k);
      p.nod = mix(-0.35, 0.1, k);
      p.spine = mix(0.15, 0, k);
      const reach = smooth(fly * 2);
      aim(p, 'L', mix(0.18, 0.06, reach), mix(-1, 1, reach), mix(0.8, 0.15, reach), mix(0.15, 0, reach));
      aim(p, 'R', mix(0.18, 0.06, reach), mix(-1, 1, reach), mix(0.8, 0.15, reach), mix(0.15, 0, reach));
      p.legL = mix(-0.85, 0.15, k);
      p.legR = mix(-0.35, 0.15, k);
      p.squash = mix(0.94, 1.05, k);
      p.tail = 0.3 * k;
    }
  },
  // 잠영(sim.ts 의 GLIDE 와 같은 때): 머리부터 들어가 물속으로 가라앉으며 두 팔을 머리 위로 모아 곧게 뻗고,
  // 두 발과 꼬리를 모아 물결치듯 찬다(돌핀킥). 끝 무렵에 머리를 들어 비스듬히 떠올라 물 위로 나온다(브레이크아웃).
  swimGlide(p, c) {
    const u = clamp(c.since / GLIDE.secs, 0, 1);
    const down = smooth(u / 0.2);
    const rise = smooth((u - GLIDE.rise) / (1 - GLIDE.rise));
    const w = c.since * 10;
    // 찰수록 약해지다가 떠오를 때 다시 세게 찬다.
    const kick = 0.55 + 0.45 * rise;
    p.dive = 0.26 * down * (1 - rise);
    p.pitch = mix(1.66, 1.5, down) - 0.22 * Math.sin(Math.PI * rise) - 0.2 * rise + 0.04 * kick * Math.sin(w - 0.4);
    p.nod = mix(0.1, -0.45, rise);
    p.spine = 0.1 * kick * Math.sin(w - 0.8);
    aim(p, 'L', 0.06, 1, 0.15, 0);
    aim(p, 'R', 0.06, 1, 0.15, 0);
    p.legL = p.legR = 0.15 + 0.32 * kick * Math.sin(w - 1.8);
    p.tail = 0.3 + 0.45 * kick * Math.sin(w - 2.3);
    p.squash = 1.05;
  },
  // 물에서 나오기(OUT_SECS): 벽으로 헤엄쳐 가 두 앞발로 물가를 짚고, 몸을 밀어 올려 한 발씩 바닥에 올라선 뒤
  // 몸을 부르르 턴다.
  swimOut(p, c) {
    const u = clamp(c.since / OUT_SECS, 0, 1);
    const push = smooth((u - 0.4) / 0.35);
    const stand = smooth((u - 0.75) / 0.25);
    p.pitch = mix(0.5, 0.35, push) * (1 - stand);
    p.lift = 0.12 * Math.sin(Math.PI * clamp((u - 0.4) / 0.45, 0, 1));
    p.nod = -0.3 * (1 - stand);
    const reach = 1 - push;
    aim(p, 'L', mix(0.3, 0.3, push), mix(0.2, -1, push), mix(1, 0.35, push) * (1 - stand), 0.2 * reach);
    aim(p, 'R', mix(0.3, 0.3, push), mix(0.2, -1, push), mix(1, 0.35, push) * (1 - stand), 0.2 * reach);
    // 올라설 때 앞발(왼발)부터 무릎을 들어 바닥에 올린다.
    p.legL = -0.9 * Math.sin(Math.PI * clamp((u - 0.55) / 0.35, 0, 1));
    p.legR = 0.2 * push * (1 - stand);
    const shake = stand * Math.max(0, 1 - (u - 0.75) / 0.25 * 0.3);
    p.roll = 0.1 * shake * Math.sin(c.t * 20);
    p.wag = 0.4 * shake * Math.sin(c.t * 20);
    p.eye = stand > 0.2 ? 1 : 0;
  },
  // ---- 3대 운동(헬스장) ----
  // 바벨 쉬는 자리(바닥)는 유령과 같다(ghost.ts 의 deadlift). 기구의 바벨은 그동안 숨는다.
  // 한 세트: 다가가 앞발을 바벨에 대고(approach) → 쥐고 든다(working) → 제자리에 내려놓고 → 물러난다.
  // barY·barZ 는 바벨이 가야 할 자리고, 앞발이 그 자리로 뻗는다(reach). 쥔 뒤에는 바벨이 앞발을 따라간다(grip).
  // 인클라인 덤벨 프레스: 비스듬한 등판에 기대앉아 덤벨 둘을 가슴 옆에서 위로 밀어 올린다. 쉬는 동안은 무릎에 내려 둔다.
  // 팔이 짧아 몸 앞쪽으로는 덤벨이 얼굴을 넘지 못한다. 기대앉으면 「위」 가 몸의 머리 쪽과 배 쪽 사이라, 그쪽으로 밀면 덤벨이 머리 옆으로 올라간다.
  incline(p, c) {
    const { working, depth } = liftCycle(c.t + c.ph * 2.3);
    const press = working * (1 - depth);
    const lean = (INCLINE.lean - 0.1) * c.seat;
    p.db = 1;
    p.pitch = -lean;
    // 머리는 앞을 보고, 꼬리는 등판을 뚫지 않게 옆으로 감는다.
    p.nod = 0.3 * c.seat;
    p.wag = 1.3 * c.seat;
    // 무릎 위(쉬기) → 팔꿈치를 내려 굽힌 가슴 옆(내림) → 머리 옆 위로 곧게(밀기. 얼굴을 가리지 않게 조금 벌린다). 덤벨은 세로로 쥔다(가로로 쥐면 턱 앞에서 바벨 하나처럼 이어져 보인다).
    aim3(p, working, press, [0.3, -0.6, 0.8, 0.6], [0.55, -0.55, 0.3, 1.7], [0.75, Math.cos(lean), Math.sin(lean) * 0.6, 0]);
    // 다 밀었을 때 팔을 조금 늘인다(팔이 짧아 덤벨이 오르내리는 폭이 작다).
    p.stretch = 0.3 * press;
    p.eye = press > 0.9 ? 1 : 0;
  },
  // 데드리프트: 엉덩이를 빼고 숙여 바닥의 바를 잡고, 허리를 펴며 팔을 늘어뜨린 높이까지 끌어올린다.
  deadlift(p, c) {
    const { working, depth, approach } = liftCycle(c.t);
    // 숙인 정도: 다가가서 숙이고, 드는 동안은 일어섰다 숙였다 한다.
    const up = working * (1 - depth);
    const bend = approach * (1 - up);
    // 다 일어서도 조금 숙인 채로 둔다(팔이 짧아 곧게 서면 바가 배에 묻힌다).
    // 팔이 짧은 동물은 바닥의 바에 닿게 더 깊이 숙이고 더 다가선다.
    const short = clamp((0.2 - c.arm) / 0.06, 0, 1);
    p.pitch = (0.6 + 0.25 * short) * bend + 0.14 * up;
    p.glide = (0.1 + 0.07 * short) * bend;
    p.squash = 1 - 0.1 * bend;
    p.legL = p.legR = -0.35 * bend;
    p.nod = -0.35 * bend;
    p.tail = 0.4 * bend;
    aim(p, 'L', 0.28, -1, 0.35 + 0.5 * bend, 0);
    aim(p, 'R', 0.28, -1, 0.35 + 0.5 * bend, 0);
    // 쉬는 동안과 내려갔을 때 바는 바닥(원판이 단에 닿는 높이), 다 일어서면 늘어뜨린 앞발 높이.
    const top = Math.max(0.24, c.shoulder - c.arm * 0.85);
    p.bar = 1;
    p.reach = approach;
    p.grip = smooth(working * 3);
    p.barZ = 0.46 - (0.46 - 0.26) * up;
    p.barY = 0.208 + up * (top - 0.208);
    p.eye = up > 0.9 ? 1 : 0;
  },
  // 러닝머신: 몸을 조금 숙이고 짧은 다리와 굽힌 팔을 엇갈려 흔들며 통통 튄다.
  run(p, c) {
    const w = c.t * 10 + c.ph;
    const s = Math.sin(w);
    p.run = 1;
    p.pitch = 0.16;
    p.lift = 0.045 * Math.abs(Math.cos(w));
    p.roll = 0.05 * s;
    p.tilt = 0.04 * s;
    p.legL = -0.15 - 0.65 * s;
    p.legR = -0.15 + 0.65 * s;
    p.armL = -0.25 + 0.6 * s;
    p.armR = -0.25 - 0.6 * s;
    p.outL = p.outR = 0.35;
    p.bendL = p.bendR = 1.3;
    p.nod = -0.14;
    p.tail = 0.25;
    p.wag = 0.25 * s;
  },
  // 샌드백: 팔이 짧아 앞발이 얼굴보다 앞으로 나오지 않는다(정면으로 치면 얼굴이 먼저 닿는다).
  // 그래서 권투 자세처럼 옆으로 서서 앞쪽 발로 잽을 날린다. 잽 둘을 치고 나면 돌아서서 반대쪽 발로 친다.
  punch(p, c) {
    const { l, r, hit, stance } = punchCycle(c.t + c.ph * 1.3);
    const ext = Math.max(l, r);
    p.hit = hit;
    p.glove = 1;
    p.twist = -PUNCH_TURN * stance;
    // 머리는 샌드백을 본다.
    p.yaw = 0.7 * stance;
    // 팔을 다 뻗었을 때 글러브 끝이 샌드백 겉에 닿을 만큼 다가선다. 치지 않을 때는 조금 물러나 있다.
    // 처음 어림은 수달·펭귄에서 잰 값에 맞춘 것이다(팔이 긴 펭귄은 날개가 비스듬히 뻗어 오히려 덜 닿는다).
    // 남는 차이와 다른 동물은 아바타가 잰 보정(punchFix)으로 맞춘다.
    const reach = PUNCH_REACH - 0.21 * c.arm;
    p.jab = ext;
    p.glide = BAG.stand - BAG.r - reach + c.punchFix - 0.06 * (1 - ext);
    p.roll = -0.1 * ext * stance;
    p.lift = 0.018 * Math.abs(Math.sin(c.t * 6 + c.ph));
    // 두 앞발은 턱 앞에 올려 두고(가드), 치는 발만 옆으로 곧게 뻗는다.
    for (const [side, e] of [
      ['L', l],
      ['R', r],
    ] as const) {
      aim(p, side, mix(0.45, 1, e), mix(0.55, 0.12, e), mix(0.6, 0.02, e), mix(1.7, 0, e));
    }
    p.tail = 0.2;
    p.wag = 0.3 * stance;
    p.eye = hit > 0.5 ? 1 : 0;
  },
  // 덤벨컬: 덤벨을 쥔 두 앞발을 몸 옆에 내리고, 한 팔씩 번갈아 팔꿈치를 굽혀 올린다.
  curl(p, c) {
    const { l, r } = curlCycle(c.t + c.ph * 1.7);
    const top = Math.max(l, r);
    p.db = 1;
    p.armL = -0.1 - 0.6 * l;
    p.armR = -0.1 - 0.6 * r;
    p.outL = p.outR = 0.22;
    p.bendL = 2.0 * l;
    p.bendR = 2.0 * r;
    // 드는 쪽 반대로 몸이 조금 기울고, 드는 앞발을 본다.
    p.roll = 0.05 * (l - r);
    p.yaw = 0.3 * (l - r);
    p.nod = 0.08 * top;
    p.squash = 1 + 0.02 * top;
    p.eye = top > 0.93 ? 1 : 0;
  },
  // ---- 볼더링(클라이밍장) ----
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
  // 낮은 철봉 턱걸이(행보드 자리). 판은 머리 위 1.78 m 라 닿지 않아서, 기구가 동물용 낮은 봉을 세운다(furniture-climb.ts).
  // 12초 한 판: 봉을 잡고 매달리기 → 턱걸이 셋 → 내려와 앞발 털기.
  hang(p, c) {
    const u = (c.t + c.ph * 1.9) % 12;
    const on = smooth(u / 0.7) * (1 - smooth((u - 7) / 0.6));
    const pullT = u - 1.6;
    const pull = pullT > 0 && pullT < 4.8 ? 0.5 - 0.5 * Math.cos((pullT / 1.6) * Math.PI * 2) : 0;
    // 매달리면 앞발이 봉에, 당기면 어깨가 봉 높이까지 올라온다.
    const low = LOW_BAR.y - c.shoulder - HANG_REACH;
    const high = LOW_BAR.y - c.shoulder - 0.04;
    p.glide = HANG_GLIDE * on;
    p.lift = on * (low + (high - low) * pull);
    p.roll = 0.04 * on * (1 - pull) * Math.sin(c.t * 1.4 + c.ph);
    p.pitch = -0.06 * on * pull;
    p.nod = -0.3 * on + 0.12 * on * pull - 0.2 * (1 - on);
    aim(p, 'L', 0.36, -1 + 2 * on, 0.55 * on + 0.2, on * (0.1 + 1.25 * pull) + (1 - on) * 0.4);
    aim(p, 'R', 0.36, -1 + 2 * on, 0.55 * on + 0.2, on * (0.1 + 1.25 * pull) + (1 - on) * 0.4);
    // 당길 때 다리를 앞으로 모으고 꼬리로 균형을 잡는다.
    p.legL = p.legR = -0.55 * on * pull - 0.08 * on;
    p.tail = 0.35 * on * pull;
    p.wag = 0.2 * on * Math.sin(c.t * 1.4 + c.ph);
    p.eye = pull > 0.88 ? 1 : 0;
    if (on < 0.02 && u > 7.6) {
      p.armL = -0.55 + 0.12 * Math.sin(c.t * 9);
      p.armR = -0.55 + 0.12 * Math.sin(c.t * 9 + 1.5);
      p.outL = p.outR = 0.4;
      p.bendL = p.bendR = 0.5;
    }
  },
};
// 샌드백 앞에서 몸을 돌리는 각도, 몸 가운데에서 다 뻗은 글러브 끝까지의 거리(어림), 앞발에서 글러브 가운데까지의 거리.
const PUNCH_TURN = 1.25;
const PUNCH_REACH = 0.45;
const GLOVE_AT = 0.035;
// 매달렸을 때 어깨에서 봉까지의 높이와, 봉 쪽으로 다가서는 거리.
const HANG_REACH = 0.2;
const HANG_GLIDE = LOW_BAR.stand - LOW_BAR.z - 0.2;

// 볼더링: 유령과 같은 길·박자(ghost.ts 의 CLIMB·climbRoute)를 제 몸 치수로 오른다.
// 벽에 붙기 → 한 손씩 뻗어 잡고 반대쪽 다리로 밀어 오르기 → 꼭대기에서 돌아보기 → 뛰어내리기 → 착지 → 물러나 손 털기.
const CLIMB_BODY = { gap: 0.2, mid: HEIGHT * 0.5, hover: 0 };
function climbOn(p: Pose, c: Ctx, kind: WallKind): void {
  const C = CLIMB;
  const route = climbRoute(kind, CLIMB_BODY);
  const u = (c.t + c.ph * 3.1) % C.secs;
  const upAt = C.stick;
  const topAt = upAt + C.up;
  const fallAt = topAt + C.top;
  const landAt = fallAt + C.fall;
  const backAt = landAt + C.land;
  const top = route.at(1);
  const landGlide = Math.min(route.start.glide, top.glide) - 0.15;
  if (u < upAt) {
    // 벽에 다가가 두 앞발을 올려 첫 홀드를 잡는다.
    const k = smooth(u / upAt);
    p.glide = route.start.glide * k;
    p.lift = Math.max(0, route.start.lift) * k;
    p.pitch = route.start.pitch * k;
    p.nod = -0.3 * k;
    aim(p, 'L', 0.4, -1 + 2 * k, 0.5 * k, 0.3 * k);
    aim(p, 'R', 0.4, -1 + 2 * k, 0.5 * k, 0.3 * k);
    return;
  }
  if (u < topAt) {
    // 여덟 동작: 한 손을 뻗어 잡고, 반대쪽 다리를 올려 디딘 뒤 몸을 끌어올린다.
    const moves = 8;
    const f = ((u - upAt) / C.up) * moves;
    const n = Math.floor(f);
    const r = f - n;
    const pull = smooth((r - 0.35) / 0.5);
    const left = n % 2 === 0;
    const at = route.at((n + pull) / moves);
    p.glide = at.glide;
    p.lift = at.lift;
    p.pitch = at.pitch;
    const side = left ? 1 : -1;
    p.roll = side * 0.1 * Math.sin(r * Math.PI);
    p.twist = side * 0.12 * Math.sin(r * Math.PI);
    p.nod = -0.38;
    p.yaw = side * 0.22;
    // 뻗는 팔은 곧게 위로, 버티는 팔은 당길수록 굽는다.
    aim(p, left ? 'L' : 'R', 0.38, 1, 0.45, 0.15 + 0.5 * pull);
    aim(p, left ? 'R' : 'L', 0.5, 0.75 - 0.35 * pull, 0.55, 0.5 + 0.7 * pull);
    // 뻗는 손 반대쪽 다리를 올려 딛고, 당기면서 편다.
    const step = -0.75 * (1 - pull);
    p.legL = left ? -0.1 : step;
    p.legR = left ? step : -0.1;
    p.wag = side * 0.25 * (1 - pull);
    return;
  }
  if (u < fallAt) {
    // 꼭대기: 두 손으로 매달린 채 뒤(카메라 쪽)를 돌아본다.
    const k = (u - topAt) / C.top;
    const look = Math.sin(k * Math.PI);
    p.glide = top.glide;
    p.lift = top.lift + 0.02 * Math.sin(k * Math.PI * 2);
    p.pitch = top.pitch;
    p.nod = -0.2;
    p.yaw = clamp(c.cam, -1.2, 1.2) * 0.9 * look;
    p.tilt = 0.12 * look;
    aim(p, 'L', 0.42, 1, 0.45, 0.35);
    aim(p, 'R', 0.42, 1, 0.45, 0.35);
    p.legL = p.legR = -0.3;
    p.wag = 0.35 * Math.sin(k * Math.PI * 4);
    return;
  }
  if (u < landAt) {
    // 뛰어내린다: 팔다리를 벌리고 몸을 세우며 떨어진다.
    const k = (u - fallAt) / C.fall;
    p.lift = top.lift * (1 - k * k);
    p.glide = top.glide + (landGlide - top.glide) * smooth(k);
    p.pitch = top.pitch * (1 - smooth(Math.min(1, k * 1.6)));
    p.squash = 1.06;
    p.outL = p.outR = 1.0;
    p.armL = p.armR = -0.2;
    p.legL = -0.3;
    p.legR = 0.2;
    p.tail = 0.5;
    return;
  }
  if (u < backAt) {
    // 착지: 납작하게 눌렸다가 퍼진다.
    const k = (u - landAt) / C.land;
    const hit = Math.exp(-k * 5);
    p.glide = landGlide;
    p.squash = 1 - 0.22 * hit * Math.cos(k * 9);
    p.outL = p.outR = 0.3 + 0.6 * Math.exp(-k * 4);
    p.legL = p.legR = -0.3 * hit;
    p.nod = 0.2 * hit;
    p.eye = k < 0.3 ? 1 : 0;
    return;
  }
  // 제자리로 물러나서 앞발을 털며 다음 길을 올려다본다.
  const k = smooth((u - backAt) / 1.2);
  p.glide = landGlide * (1 - k);
  p.nod = -0.28;
  p.yaw = 0.2 * Math.sin(c.t * 0.5 + c.ph);
  p.armL = -0.55 + 0.12 * Math.sin(c.t * 9);
  p.armR = -0.55 + 0.12 * Math.sin(c.t * 9 + 1.5);
  p.outL = p.outR = 0.4;
  p.bendL = p.bendR = 0.5;
}
const smooth = (v: number): number => {
  const x = clamp(v, 0, 1);
  return x * x * (3 - 2 * x);
};

// 들어 옮기기 자세. 평소 자세 위에 덮어씌운다. `s` 는 그 자세가 된 뒤 흐른 시간, `v` 는 움직이는 빠르기.
const CARRY_POSES: Record<CarryMode, (p: Pose, c: Ctx, s: number, v: number) => void> = {
  // 머리를 잡혀 매달려 팔다리를 버둥거린다.
  held(p, c, s, v) {
    const startle = Math.exp(-s * 5);
    const fast = Math.min(1, v / 2.5);
    const kick = Math.sin(c.t * (13 + 6 * fast));
    p.squash = 1.08 + 0.14 * startle + 0.08 * fast;
    p.outL = 0.7 + 0.3 * kick + 0.2 * startle;
    p.outR = 0.7 - 0.3 * kick + 0.2 * startle;
    p.legL = 0.35 * kick;
    p.legR = -0.35 * kick;
    p.nod = 0.15;
    p.roll = 0.07 * Math.sin(c.t * 8.5) * (0.6 + 0.4 * fast);
    p.yaw = 0.3 * Math.sin(c.t * 2.1);
  },
  // 들린 채 받을 세션을 내려다보며 두 팔을 앞으로 뻗는다.
  reach(p, c) {
    p.squash = 1.06 + 0.02 * Math.sin(c.t * 3);
    p.nod = 0.4;
    p.armL = -0.72 + 0.08 * Math.sin(c.t * 5.5);
    p.armR = -0.72 + 0.08 * Math.sin(c.t * 5.5 + 1.3);
    p.outL = p.outR = 0.45;
    p.legL = p.legR = 0.15;
  },
  // (받을 세션) 위를 올려다보며 두 팔을 벌려 들고 통통 뛴다.
  beckon(p, c, s) {
    const hop = Math.abs(Math.sin(c.t * 5.2));
    p.lift = 0.05 * hop * Math.min(1, s * 3);
    p.squash = 1 + 0.05 * (hop - 0.5);
    p.spine = -0.1;
    p.nod = -0.4;
    p.outL = 0.95 + 0.15 * Math.sin(c.t * 9);
    p.outR = 0.95 + 0.15 * Math.sin(c.t * 9 + Math.PI);
  },
  // 눈을 꼭 감고 몸을 길게 늘여 쏙 들어간다.
  dive(p) {
    p.squash = 1.3;
    p.nod = 0.3;
    p.armL = p.armR = -0.3;
    p.outL = p.outR = -0.1;
    p.eye = 1;
  },
  // (받은 세션) 눈웃음 짓고 통통 튀며 좋아한다.
  happy(p, c, s) {
    const hop = Math.abs(Math.sin(s * 7.5));
    const fade = Math.max(0, 1 - s / 1.4);
    p.lift = 0.07 * hop * fade;
    p.squash = 1 + 0.06 * (hop - 0.5) * fade;
    p.roll = 0.1 * Math.sin(s * 6) * fade;
    p.nod = -0.1;
    p.outL = 0.7 + 0.25 * Math.sin(c.t * 12);
    p.outR = 0.7 + 0.25 * Math.sin(c.t * 12 + Math.PI);
    p.eye = 1;
  },
  // (사람 체형 배달꾼) 두 팔을 뒤로 뺐다가 위로 휘둘러 머리 위 구슬을 던지고, 팔을 천천히 내린다. 처음 0.22초가 뒤로 빼는 시간이다(clerk.ts 의 TOSS_WINDUP).
  toss(p, _c, s) {
    const wind = clamp(s / 0.2, 0, 1);
    const u = clamp((s - 0.2) / 0.16, 0, 1);
    const fling = u * u * (3 - 2 * u);
    const d = clamp((s - 0.85) / 0.5, 0, 1);
    const keep = 1 - d * d * (3 - 2 * d);
    const hop = Math.sin(Math.PI * clamp((s - 0.2) / 0.4, 0, 1));
    p.lift = 0.045 * hop;
    p.pitch = (-0.06 * wind * (1 - fling) + 0.1 * fling) * keep;
    p.nod = -0.15 * fling * keep;
    p.armL = p.armR = mix(0.5 * wind, -2.2, fling) * keep;
    p.outL = p.outR = 0.25 * fling * keep;
    p.bendL = p.bendR = mix(0.5 * wind, 0.1, fling) * keep;
  },
  // (사람 체형 배달꾼) 한 손을 들어 흔들며 걸어 나간다.
  wave(p, c, s) {
    humanGait(p, c, 1);
    const up = clamp(s / 0.2, 0, 1);
    p.armR = -0.15 * up;
    p.outR = (1.75 + 0.28 * Math.sin(c.t * 11)) * up;
    p.bendR = 0.45 * up;
    p.tilt = 0.08 * up;
    p.nod = -0.06 * up;
  },
};

const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);
const v = new THREE.Vector3();
const q = new THREE.Quaternion();
const q2 = new THREE.Quaternion();
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const v1 = new THREE.Vector3();
const mainAxis = (at: THREE.Vector3): number => (Math.abs(at.x) >= Math.abs(at.y) && Math.abs(at.x) >= Math.abs(at.z) ? 0 : Math.abs(at.y) >= Math.abs(at.z) ? 1 : 2);
const v2 = new THREE.Vector3();
// 든 바벨이 내려갈 수 있는 가장 낮은 높이(원판이 바닥에 닿는 높이).
const BAR_FLOOR = 0.2;

// 배가 부를 때 굵어지는 뼈와 그 몫. 그 위의 뼈는 같은 만큼 줄여 가슴·머리·팔 크기를 지킨다.
const BELLY: Array<[string, number]> = [
  ['Waist', 1],
  ['Spine02', -1],
];

// 꼬리 고리 무늬용 꼭짓점 값(aTail)을 붙인다: x = 꼬리 뿌리에서 끝까지 어디쯤인가(0 ~ 1), y = 꼬리 뼈에 묶인 정도.
// 묶는 자세(bind) 기준으로 꼬리 뼈 머리들과 가장 먼 꼬리 꼭짓점을 이은 꺾은선에 꼭짓점을 내려 잰다.
// 같은 모델을 쓰는 구성원은 형태(geometry)를 나눠 쓰므로 한 번만 잰다.
function markTail(mesh: THREE.SkinnedMesh, names: string[]): void {
  const geo = mesh.geometry;
  if (geo.getAttribute('aTail')) return;
  const bones = mesh.skeleton.bones;
  const slots = names.map((name) => bones.findIndex((b) => b.name === name)).filter((i) => i >= 0);
  if (slots.length < 2) return;
  const pos = geo.getAttribute('position');
  const idx = geo.getAttribute('skinIndex');
  const wgt = geo.getAttribute('skinWeight');
  const tailSet = new Set(slots);
  const heads = slots.map((slot) => new THREE.Vector3().setFromMatrixPosition(mesh.skeleton.boneInverses[slot].clone().invert()));
  const at = new Float32Array(pos.count * 2);
  const p = new THREE.Vector3();
  const weightOf = (i: number): number => {
    let w = 0;
    for (let k = 0; k < 4; k++) if (tailSet.has(idx.getComponent(i, k))) w += wgt.getComponent(i, k);
    return w;
  };
  // 꼬리 끝: 꼬리에 거의 다 묶인 꼭짓점 가운데 마지막 뼈 머리에서 가장 먼 점.
  const last = heads[heads.length - 1];
  let tip: THREE.Vector3 | null = null;
  let far = 0;
  for (let i = 0; i < pos.count; i++) {
    if (weightOf(i) < 0.9) continue;
    p.fromBufferAttribute(pos, i).applyMatrix4(mesh.bindMatrix);
    const d = p.distanceTo(last);
    if (d > far) {
      far = d;
      tip = p.clone();
    }
  }
  const line = tip ? [...heads, tip] : heads;
  const lengths = line.slice(1).map((q, k) => q.distanceTo(line[k]));
  const total = lengths.reduce((a, b) => a + b, 0);
  const seg = new THREE.Vector3();
  const rel = new THREE.Vector3();
  // 1) 마디마다 그 마디 선분에 내린 자리를 묶인 정도로 섞어 대강의 길이 값을 잰다. 꼬리 뼈가 겉면을 따라 잡혀 있어
  //    가장 가까운 선분을 고르면 뿌리 쪽에서 값이 들쭉날쭉하다.
  const starts = lengths.map((_, k) => lengths.slice(0, k).reduce((a, b) => a + b, 0));
  const rough = new Float32Array(pos.count).fill(-1);
  const weights = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const w = weightOf(i);
    if (w <= 0) continue;
    weights[i] = w;
    p.fromBufferAttribute(pos, i).applyMatrix4(mesh.bindMatrix);
    let sum = 0;
    for (let j = 0; j < 4; j++) {
      const k = slots.indexOf(idx.getComponent(i, j));
      const wk = wgt.getComponent(i, j);
      if (k < 0 || wk <= 0 || k >= lengths.length) continue;
      seg.subVectors(line[k + 1], line[k]);
      const u = clamp(rel.subVectors(p, line[k]).dot(seg) / Math.max(1e-9, seg.lengthSq()), 0, 1);
      sum += wk * (starts[k] + u * lengths[k]);
    }
    rough[i] = total > 0 ? sum / w / total : 0;
  }
  // 2) 꼬리 뿌리(꼬리에 반쯤 묶인 뿌리 쪽 고리)에서 겉면을 따라 걸어간 거리(최단 거리)를 잰다. 꼬리는 관이라
  //    뿌리 고리에서 같은 거리인 점들이 꼬리를 한 바퀴 두르는 고리가 된다(뼈 자리에 기대지 않아 휜 꼬리에서도 매끈하다).
  //    겉면은 조각난 채 같은 자리에 겹친 점이 있을 수 있어, 자리가 같은 점은 한 점으로 본다.
  const key = new Map<string, number>();
  const node = new Int32Array(pos.count);
  const where: THREE.Vector3[] = [];
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    const k = `${p.x.toFixed(5)},${p.y.toFixed(5)},${p.z.toFixed(5)}`;
    let n = key.get(k);
    if (n === undefined) {
      n = where.length;
      key.set(k, n);
      where.push(p.clone().applyMatrix4(mesh.bindMatrix));
    }
    node[i] = n;
  }
  const near: Array<Map<number, number>> = where.map(() => new Map());
  const index = geo.getIndex();
  const tri = index ? index.count : pos.count;
  const corner = (c: number): number => node[index ? index.getX(c) : c];
  for (let t = 0; t + 2 < tri; t += 3) {
    const v = [corner(t), corner(t + 1), corner(t + 2)];
    for (let e = 0; e < 3; e++) {
      const a = v[e];
      const b = v[(e + 1) % 3];
      if (a === b) continue;
      const d = where[a].distanceTo(where[b]);
      near[a].set(b, d);
      near[b].set(a, d);
    }
  }
  const walk = (seeds: number[]): Float64Array => {
    const dist = new Float64Array(where.length).fill(Infinity);
    const heap: Array<[number, number]> = [];
    const push = (d: number, n: number): void => {
      heap.push([d, n]);
      let i = heap.length - 1;
      while (i > 0) {
        const up = (i - 1) >> 1;
        if (heap[up][0] <= heap[i][0]) break;
        [heap[up], heap[i]] = [heap[i], heap[up]];
        i = up;
      }
    };
    const pop = (): [number, number] => {
      const top = heap[0];
      const last = heap.pop()!;
      if (heap.length > 0) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          const l = i * 2 + 1;
          const r = l + 1;
          let m = i;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === i) break;
          [heap[m], heap[i]] = [heap[i], heap[m]];
          i = m;
        }
      }
      return top;
    };
    for (const n of seeds) {
      dist[n] = 0;
      push(0, n);
    }
    while (heap.length > 0) {
      const [d, n] = pop();
      if (d > dist[n]) continue;
      for (const [m, step] of near[n]) {
        const nd = d + step;
        if (nd < dist[m]) {
          dist[m] = nd;
          push(nd, m);
        }
      }
    }
    return dist;
  };
  // 뿌리 고리에서 가장 먼 꼬리 점 = 꼬리 끝. 뿌리 고리는 꼬리를 비스듬히 두르고 있어 거기서 재면 고리가 V 자로 꺾인다.
  // 끝 한 점에서 재면 끝 둘레만 둥글고, 거기서 꼬리 굵기만큼 지나면 꼬리를 곧게 두르는 고리가 된다(끝은 끝 색으로 덮는다).
  const roots = [...new Set(Array.from({ length: pos.count }, (_, i) => i).filter((i) => weights[i] > 0.35 && weights[i] < 0.65 && rough[i] < 0.35).map((i) => node[i]))];
  if (roots.length === 0) return;
  const fromRoot = walk(roots);
  let tipNode = -1;
  for (let i = 0; i < pos.count; i++) {
    if (weights[i] > 0.9 && Number.isFinite(fromRoot[node[i]]) && (tipNode < 0 || fromRoot[node[i]] > fromRoot[tipNode])) tipNode = node[i];
  }
  if (tipNode < 0) return;
  const fromTip = walk([tipNode]);
  // 뿌리 고리까지 끝에서 잰 거리(고리 점들의 가운데 값)를 꼬리 길이로 본다.
  const rootD = roots.map((n) => fromTip[n]).filter(Number.isFinite).sort((a, b) => a - b);
  const length = rootD[Math.floor(rootD.length / 2)] ?? 0;
  if (length <= 0) return;
  // 꼬리 뿌리 둘레의 몸 살(꼬리 뼈에 안 묶인 점)도 조금 덮는다. 엎드려 꼬리를 펴면 쉴 때 꼬리에 가려 있던 짙은 털 그림이
  // 늘어나 찢어진 자국처럼 드러난다.
  const cover = length * 0.15;
  for (let i = 0; i < pos.count; i++) {
    if (weights[i] > 0) continue;
    const d = fromRoot[node[i]];
    if (d < cover) {
      at[i * 2] = 0;
      at[i * 2 + 1] = 0.45 * (1 - d / cover);
    }
  }
  for (let i = 0; i < pos.count; i++) {
    if (weights[i] <= 0) continue;
    const d = fromTip[node[i]];
    at[i * 2] = Number.isFinite(d) ? clamp(1 - d / length, 0, 1) : 0;
    at[i * 2 + 1] = weights[i];
  }
  geo.setAttribute('aTail', new THREE.BufferAttribute(at, 2));
}

// 헤엄칠 때 편 꼬리를 아래로 늘어뜨리는 기울기(수평 1 에 대한 높이).
const TAIL_DROOP = 0.3;
// 헤엄칠 때 꼬리 마디를 뿌리부터 펴는 정도(나머지 마디는 끝까지 편다). 꺾임을 여러 마디에 나눠야
// 엉덩이에서 꼬리가 막대처럼 툭 튀어나오지 않고 이음매 살이 뾰족하게 접히지 않는다.
const TAIL_AIM = [0.3, 0.55];

export class ModelAvatar implements Avatar {
  readonly root = new THREE.Group();
  readonly hit: THREE.Mesh;
  readonly look: { accent: number };
  private readonly gear: Gear | undefined;
  private readonly armPreL = new THREE.Quaternion();
  private readonly armPreR = new THREE.Quaternion();
  private readonly tailPre = new THREE.Quaternion();
  busy = false;
  busyWhy = '';
  // 바벨을 들고 있는가(main.ts 가 그동안 기구의 바벨을 숨긴다).
  holding = false;
  private barbell: THREE.Group | null = null;
  // 앞발에 든 덤벨과 낀 글러브(왼쪽, 오른쪽. 처음 쓸 때 만든다).
  private readonly dumbbells: Array<THREE.Group | null> = [null, null];
  private readonly gloves: Array<THREE.Group | null> = [null, null];
  readonly gym = { run: 0, hit: 0 };
  private punchFix = 0;
  // 두 앞발 바닥(아래팔뼈에 붙인 표시점).
  private readonly paws: THREE.Object3D[] = [];
  // 팔 길이(어깨에서 앞발 바닥까지, 뿌리 좌표). 처음 그릴 때 잰다.
  private armLen = 0.14;
  private armMeasured = false;
  private readonly armAxes: Array<{ bone: THREE.Bone; axis: number }> = [];
  // 몸 좌표: 앞 = +z, 위 = +y, 왼쪽 = +x.
  private readonly body = new THREE.Group();
  private readonly joints = new Map<string, Joint>();
  // 배가 부를 때 굵어지는 뼈: 뼈 좌표의 어느 축이 몸의 위쪽인가.
  private readonly bellyBones: Array<{ bone: THREE.Bone; up: number; sign: number }> = [];
  // 눈꺼풀. 덧붙인 눈알이 있으면 감을 때 눈알(open)을 숨기고 감은 눈(closed: 그림 눈을 덮는 털 조각과 「‿」 선)을 보인다.
  private readonly smileCovers: THREE.MeshStandardMaterial[] = [];
  private readonly mouthMorphs: Array<{ mesh: THREE.Mesh; index: number }> = [];
  private readonly eyeMorphs: Array<{ mesh: THREE.Mesh; index: number }> = [];
  private readonly smileUniform = { value: 0 };
  private readonly eyeUniform = { value: 0 };
  private smile = 0;
  private happyLeft = 0;
  private readonly lids: Array<{ lid: THREE.Group; open?: THREE.Group; closed?: THREE.Group }> = [];
  private get size(): number {
    return this.spec.size ?? 1;
  }
  private readonly mats: THREE.MeshStandardMaterial[] = [];
  private readonly fade = { value: 0 };
  // 번쩍임 색과 세기(그림 색을 덮어야 해서 셰이더에서 섞는다).
  private readonly flashUniform = { value: new THREE.Vector4(1, 1, 1, 0) };
  // 시험용: 자세 값을 직접 덮어쓴다.
  override: Partial<Pose> | null = null;
  // 시험용: 어떤 동작의 어느 순간 자세를 계산해 준다(override 에 넣어 멈춘 그림으로 본다).
  poseOf(animation: string, t: number): Pose {
    const s = rest();
    POSES[kindOf(animation)](s, { t, since: t, seat: 0, cam: 0, shoulder: this.spec.shoulder * this.size, seatY: 0, arm: this.armLen, ph: 0, punchFix: this.punchFix, wing: this.spec.wing ? 1 : 0, sweep: this.spec.wing ? 1 : this.spec.backSweep ?? 0, hang: this.spec.armHang ?? NO_HANG, stride: 0, walk: 0, human: this.spec.human ? 1 : 0 });
    return s;
  }
  private readonly fullness = new Fullness();
  private readonly weights = new Map<Kind, number>();
  private readonly pose = rest();
  private readonly scratch = rest();
  private active: Kind = 'idle';
  private since = 0;
  // 바로 앞 동작과 그 동작의 시계. 섞여 사라지는 동안에도 시계가 이어져야 끝 자세에서 다음 동작으로 넘어간다
  // (0 으로 돌아가면 출발 → 잠영처럼 때를 따라가는 동작의 첫 자세가 잠깐 섞여 든다).
  private prev: Kind | null = null;
  private prevSince = 0;
  private facing = 0;
  private placed = false;
  private walk = 0;
  // 물에 잠긴 정도(0 ~ 1).
  private wet = 0;
  private stride = 0;
  private seatBlend = 0;
  private lastSeat: Seat | null = null;
  private readonly ring: THREE.Mesh;
  private readonly ringMat: THREE.MeshBasicMaterial;
  private selectGlow = 0;
  private readonly ph: number;

  private hovered = false;
  private grow = 0;
  private pokeLeft = 0;
  private carryMode: CarryMode | null = null;
  private carryShown: CarryMode = 'held';
  private carryW = 0;
  private carrySince = 0;
  private carrySpeed = 0;
  private jig = 0;
  private jigVel = 0;
  private flashAmount = 0;
  private readonly flashColor = new THREE.Color();

  // `failed` 는 모델 파일을 읽지 못했을 때 부른다(main.ts 가 다른 동물이나 유령으로 바꿔 그린다).
  constructor(private readonly spec: ModelSpec, look: GhostLook, index: number, failed?: () => void) {
    this.look = { accent: look.accent };
    this.gear = look.gear;
    const fwd = new THREE.Quaternion().setFromAxisAngle(X, -spec.armRest.fwd);
    const twist = new THREE.Quaternion().setFromAxisAngle(X, spec.armRest.twist ?? 0);
    this.armPreL.setFromAxisAngle(Z, -spec.armRest.down).premultiply(fwd).multiply(twist);
    this.armPreR.setFromAxisAngle(Z, spec.armRest.down).premultiply(fwd).multiply(twist);
    this.tailPre.setFromAxisAngle(Y, spec.tailYaw);
    this.ph = index * 1.7 + 0.4;
    for (const kind of KINDS) this.weights.set(kind, kind === 'idle' ? 1 : 0);
    this.root.add(this.body);
    // 누르는 범위. 몸(body)에 붙여야 의자·소파에 앉아 몸이 올라가도 같이 올라간다(root 에 두면 바닥에 남아 배만 눌렸다).
    // 귀·팔까지 덮게 몸보다 조금 크게.
    this.hit = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 0.3), new THREE.MeshBasicMaterial());
    this.hit.position.y = (HEIGHT * (spec.size ?? 1)) / 2;
    this.hit.scale.setScalar(spec.size ?? 1);
    this.hit.visible = false;
    this.body.add(this.hit);
    this.ringMat = new THREE.MeshBasicMaterial({ color: look.accent, transparent: true, opacity: 0.85 });
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.3, 0.35, 40), this.ringMat);
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = 0.012;
    this.ring.visible = false;
    this.root.add(this.ring);
    load(spec.url).then(
      (gltf) => {
        try {
          this.attach(gltf);
        } catch (e) {
          console.warn(`모델 ${spec.url} 을 붙이지 못했어요`, e);
          failed?.();
        }
      },
      (e) => {
        console.warn(`모델 ${spec.url} 을 읽지 못했어요`, e);
        failed?.();
      },
    );
  }

  setHover(on: boolean): void {
    this.hovered = on;
  }

  celebrate(): void {
    if (this.smileCovers.length) {
      this.happyLeft = 2.8;
      this.pokeLeft = POKE_SECS;
    }
  }

  poke(): void {
    this.celebrate();
    this.pokeLeft = POKE_SECS;
  }

  setFull(amount: number): void {
    this.fullness.set(amount);
  }

  burp(): void {
    this.fullness.burp();
  }

  carry(mode: CarryMode | null, speed = 0): void {
    if (mode !== this.carryMode) {
      this.carryMode = mode;
      this.carrySince = 0;
      if (mode) this.carryShown = mode;
    }
    this.carrySpeed = speed;
  }

  bump(amount: number): void {
    this.jigVel += amount * 14;
  }

  flash(color: number): void {
    this.flashColor.set(color);
    this.flashAmount = 1;
  }

  private attach(gltf: GLTF): void {
    const spec = this.spec;
    const model = cloneSkinned(gltf.scene);
    // 파일은 앞이 +x. 앞이 +z 가 되게 돌리고 키를 맞춘다.
    const box = new THREE.Box3().setFromObject(model);
    const scale = (HEIGHT * this.size) / (box.max.y - box.min.y);
    const holder = new THREE.Group();
    holder.rotation.y = -Math.PI / 2;
    holder.scale.setScalar(scale);
    model.updateWorldMatrix(true, true);
    const hip = new THREE.Vector3();
    model.getObjectByName('Hip')?.getWorldPosition(hip);
    model.position.set(-hip.x - 0.04, -box.min.y, -hip.z);
    holder.add(model);
    this.body.add(holder);
    let skin: THREE.Mesh | null = null;
    model.traverse((o) => {
      o.castShadow = true;
      o.receiveShadow = true;
      o.frustumCulled = false;
      const mesh = o as THREE.Mesh;
      // 표정 값은 구성원마다 독립시켜 다른 담비에게 번지지 않게 한다.
      if (mesh.morphTargetInfluences) mesh.morphTargetInfluences = [...mesh.morphTargetInfluences];
      const mouthIndex = mesh.morphTargetDictionary?.MouthClosed;
      if (mouthIndex !== undefined && mesh.morphTargetInfluences) this.mouthMorphs.push({ mesh, index: mouthIndex });
      const eyeIndex = mesh.morphTargetDictionary?.EyesClosed;
      if (eyeIndex !== undefined && mesh.morphTargetInfluences) this.eyeMorphs.push({ mesh, index: eyeIndex });
      const shared = mesh.material as THREE.MeshStandardMaterial | undefined;
      if (!shared?.isMeshStandardMaterial) return;
      // 재질은 구성원마다 따로 둔다(색 바램과 번쩍임이 다른 수달에 번지지 않게).
      const mat = shared.clone();
      mat.metalness = 0;
      mat.roughness = 0.75;
      if (spec.oneSided) mat.side = THREE.FrontSide;
      mat.emissive.set(0xffffff);
      mat.emissiveMap = mat.map;
      mat.emissiveIntensity = 0.06;
      rimLit(mat);
      const faceMaps = mesh.name === 'SmileCover' ? undefined : spec.expressions;
      if (mesh.name === 'SmileCover') {
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mat.transparent = true;
        mat.depthWrite = false;
        mat.opacity = this.smile;
        mesh.renderOrder = 1;
        this.smileCovers.push(mat);
      }
      const rings = spec.tailRings;
      mat.customProgramCacheKey = () => JSON.stringify([rings, faceMaps]);
      mat.onBeforeCompile = (shader) => {
        if (faceMaps) {
          shader.uniforms.uMouthMap = { value: expressionTexture(faceMaps.mouthMap) };
          shader.uniforms.uEyesMap = { value: expressionTexture(faceMaps.eyesMap) };
          shader.uniforms.uSmallSmile = this.smileUniform;
          shader.uniforms.uEyesClosed = this.eyeUniform;
        }
        shader.uniforms.uFade = this.fade;
        shader.uniforms.uFlash = this.flashUniform;
        // 꼬리 고리 무늬: aTail = (꼬리 뿌리에서 끝까지 0 ~ 1, 꼬리 뼈에 묶인 정도). 꼬리 밖은 (0, 0) 이라 그대로 둔다.
        let ringCode = '';
        if (rings) {
          const c = (hex: number): string => {
            const col = new THREE.Color(hex);
            return `vec3(${col.r.toFixed(4)}, ${col.g.toFixed(4)}, ${col.b.toFixed(4)})`;
          };
          shader.vertexShader = `attribute vec2 aTail;\nvarying vec2 vTail;\n${shader.vertexShader}`.replace(
            '#include <begin_vertex>',
            '#include <begin_vertex>\n          vTail = aTail;',
          );
          ringCode = `
          {
            float ts = vTail.x;
            float tw = smoothstep(0.02, 0.35, vTail.y);
            // 뿌리(ts 0)는 바탕색에서 시작한다.
            float f = fract(ts * ${rings.rings.toFixed(1)} - 0.3);
            // 고리 경계는 넓게 흐리고, 고리 색은 바탕 쪽으로 덜 밝게 섞는다.
            float band = smoothstep(0.0, 0.22, f) * (1.0 - smoothstep(0.3, 0.56, f));
            vec3 ringCol = mix(${c(rings.base)}, ${c(rings.band)}, band * ${rings.strength.toFixed(2)});
            ringCol = mix(ringCol, ${c(rings.tip)}, smoothstep(0.8, 0.97, ts));
            // 그림의 밝고 어두운 결(털 결·그늘)은 조금 남긴다.
            float shade = clamp(dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11)) / 0.55, 0.8, 1.12);
            diffuseColor.rgb = mix(diffuseColor.rgb, ringCol * shade, tw);
          }`;
        }
        shader.fragmentShader = `${faceMaps ? 'uniform sampler2D uMouthMap; uniform sampler2D uEyesMap; uniform float uSmallSmile; uniform float uEyesClosed;\n' : ''}uniform float uFade;\nuniform vec4 uFlash;\n${rings ? 'varying vec2 vTail;\n' : ''}${shader.fragmentShader}`
          .replace(
            '#include <map_fragment>',
            `#include <map_fragment>${ringCode}${faceMaps ? `
          vec4 mouthColor = texture2D(uMouthMap, vMapUv);
          vec4 eyeColor = texture2D(uEyesMap, vMapUv);
          diffuseColor.rgb = mix(diffuseColor.rgb, mouthColor.rgb, mouthColor.a * uSmallSmile);
          diffuseColor.rgb = mix(diffuseColor.rgb, eyeColor.rgb, eyeColor.a * uEyesClosed);` : ''}
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11))) * 0.8 + vec3(0.13, 0.13, 0.16), uFade);
          diffuseColor.rgb = mix(diffuseColor.rgb, uFlash.rgb, 0.5 * uFlash.a);`,
          )
          .replace(
            '#include <emissivemap_fragment>',
            `#include <emissivemap_fragment>
          ${faceMaps ? 'totalEmissiveRadiance = diffuseColor.rgb * emissive;' : ''}
          totalEmissiveRadiance += uFlash.rgb * (0.6 * uFlash.a);`,
          );
      };
      mesh.material = mat;
      this.mats.push(mat);
      if ((mesh as THREE.SkinnedMesh).isSkinnedMesh && mesh.name !== 'SmileCover') skin = mesh;
    });
    if (spec.tailRings && skin) markTail(skin as THREE.SkinnedMesh, spec.tail);
    // 쉬는 자세를 적어 둔다. 몸 좌표는 this.body 기준.
    const saved = this.root.matrixWorld.clone();
    this.root.updateWorldMatrix(true, true);
    const bodyQ = new THREE.Quaternion();
    this.body.getWorldQuaternion(bodyQ);
    const bodyInv = bodyQ.clone().invert();
    model.traverse((o) => {
      const bone = o as THREE.Bone;
      if (!bone.isBone || !bone.parent) return;
      const parent = new THREE.Quaternion();
      bone.parent.getWorldQuaternion(parent).premultiply(bodyInv);
      this.joints.set(bone.name, { bone, rest: bone.quaternion.clone(), parent, parentInv: parent.clone().invert() });
    });
    // 배: 뼈 좌표의 세 축 가운데 몸의 위쪽과 가장 가까운 축은 덜 늘린다.
    for (const [name, sign] of BELLY) {
      const j = this.joints.get(name);
      if (!j) continue;
      const world = j.parent.clone().multiply(j.rest);
      let up = 0;
      let best = 0;
      for (const [i, axis] of [X, Y, Z].entries()) {
        const d = Math.abs(axis.clone().applyQuaternion(world).y);
        if (d > best) {
          best = d;
          up = i;
        }
      }
      this.bellyBones.push({ bone: j.bone, up, sign });
    }
    // 앞발 바닥: 모델에 손뼈가 없어서, 아래팔뼈에 가장 세게 묶인 꼭짓점 가운데 팔꿈치에서 먼 쪽 무리의 한가운데를 잰다.
    // 바벨은 이 두 점을 따라간다(update 의 바벨 부분). 뼈 좌표로 재므로 모델이 지금 어디에 놓여 있든 같은 값이 나온다.
    const skinMesh = skin as THREE.SkinnedMesh | null;
    if (skinMesh) {
      const pos = skinMesh.geometry.getAttribute('position');
      const idx = skinMesh.geometry.getAttribute('skinIndex');
      const wgt = skinMesh.geometry.getAttribute('skinWeight');
      for (const name of ['L_Forearm', 'R_Forearm']) {
        const bone = this.joints.get(name)?.bone;
        const slot = bone ? skinMesh.skeleton.bones.indexOf(bone) : -1;
        if (!bone || slot < 0) continue;
        const toBone = skinMesh.skeleton.boneInverses[slot].clone().multiply(skinMesh.bindMatrix);
        const far: THREE.Vector3[] = [];
        for (let i = 0; i < pos.count; i++) {
          let best = 0;
          let bestW = -1;
          for (let k = 0; k < 4; k++) {
            const w = wgt.getComponent(i, k);
            if (w > bestW) {
              bestW = w;
              best = idx.getComponent(i, k);
            }
          }
          if (best === slot) far.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(toBone));
        }
        if (far.length === 0) continue;
        far.sort((a, b) => b.lengthSq() - a.lengthSq());
        const tip = new THREE.Vector3();
        const take = Math.max(1, Math.floor(far.length * 0.3));
        for (let i = 0; i < take; i++) tip.add(far[i]);
        tip.multiplyScalar(1 / take);
        const paw = new THREE.Object3D();
        paw.name = name === 'L_Forearm' ? 'L_Paw' : 'R_Paw';
        paw.position.copy(tip);
        bone.add(paw);
        this.paws.push(paw);
        // 팔을 늘일 축: 뼈 좌표에서 다음 마디(아래팔·앞발 바닥)가 놓인 쪽.
        const upper = bone.parent as THREE.Bone | null;
        if (upper?.isBone) this.armAxes.push({ bone: upper, axis: mainAxis(bone.position) });
        this.armAxes.push({ bone, axis: mainAxis(paw.position) });
      }
    }
    // 눈꺼풀: 눈알보다 조금 큰 반구를 머리뼈에 붙여 위에서 앞으로 돌려 덮는다. 테두리의 어두운 선이 감은 눈의 선이 된다.
    const head = this.joints.get('Head')?.bone;
    const skinned = skin as THREE.Mesh | null;
    if (head && skinned) {
      const hq = new THREE.Quaternion();
      head.getWorldQuaternion(hq);
      const unit = new THREE.Vector3();
      head.getWorldScale(unit);
      const center = model.localToWorld(new THREE.Vector3(...spec.headCenter));
      const lineMat = new THREE.MeshBasicMaterial({ color: 0x2a1c16 });
      // 덧붙이는 눈알: 짙은 갈색 알(조금 세로로 긴 타원)을 얼굴에 거의 묻어 납작한 그림 눈처럼 보이게 하고(수달 눈에 맞춤),
      // 왼쪽 위에 작은 빛 한 점만 찍는다. 많이 튀어나오면 테두리 선이 둘러 구슬을 붙인 것처럼 보인다.
      const ball = spec.eyeBall ? spec.eyeBall * scale : 0;
      const ballMat = ball ? new THREE.MeshStandardMaterial({ color: 0x241815, roughness: 0.42, metalness: 0 }) : null;
      const shineMat = ball ? new THREE.MeshBasicMaterial({ color: 0xffffff }) : null;
      // 덧붙인 눈알이 있으면 눈꺼풀은 그림 눈만 덮으면 된다(조금 넉넉히).
      const r = spec.eyeRadius * scale * (ball ? 1.3 : 1.1);
      const pos = skinned.geometry.getAttribute('position');
      const uv = skinned.geometry.getAttribute('uv');
      const v = new THREE.Vector3();
      for (const at of spec.eyes) {
        const eye = model.localToWorld(new THREE.Vector3(...at));
        // 눈꺼풀 색: 눈 바로 위 털의 그림 자리를 찾아 반구 전체가 그 한 점의 색을 쓰게 한다(몸과 같은 재질이라 바램·번쩍임도 같이 된다).
        // 눈알을 덧붙였으면 눈알 위쪽 바깥(그림 눈의 어두운 테가 닿지 않는 자리)에서 고른다.
        const rise = spec.eyeBall ? spec.eyeBall * 1.4 : spec.eyeRadius * 2.1;
        const furAt = spec.lidFur ?? [at[0] - spec.eyeRadius * 0.4, at[1] + rise, at[2]];
        const above = skinned.worldToLocal(model.localToWorld(new THREE.Vector3(...furAt)));
        let near = 0;
        let nearD = Infinity;
        for (let i = 0; i < pos.count; i++) {
          const dd = v.fromBufferAttribute(pos, i).distanceToSquared(above);
          if (dd < nearD) {
            nearD = dd;
            near = i;
          }
        }
        const domeGeo = new THREE.SphereGeometry(r, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2);
        const domeUv = domeGeo.getAttribute('uv');
        for (let i = 0; i < domeUv.count; i++) domeUv.setXY(i, uv.getX(near), uv.getY(near));
        // 눈이 바라보는 쪽(머리 가운데에서 눈으로)을 앞으로 삼는 틀.
        const out = eye.clone().sub(center).applyQuaternion(bodyInv);
        const frame = new THREE.Group();
        frame.position.copy(head.worldToLocal(eye.clone()));
        frame.quaternion.copy(hq.clone().invert().multiply(bodyQ));
        frame.scale.setScalar(1 / unit.x);
        const yaw = new THREE.Group();
        yaw.rotation.y = Math.atan2(out.x, out.z);
        frame.add(yaw);
        let open: THREE.Group | undefined;
        let closed: THREE.Group | undefined;
        if (ballMat && shineMat) {
          open = new THREE.Group();
          closed = new THREE.Group();
          yaw.add(open, closed);
          const eyeball = new THREE.Mesh(new THREE.SphereGeometry(ball, 24, 16), ballMat);
          const flat = 0.45;
          eyeball.position.z = -0.25 * ball;
          eyeball.scale.set(1, 1.15, flat);
          eyeball.castShadow = false;
          open.add(eyeball);
          for (const [x, y, size] of [[-0.32, 0.4, 0.2]]) {
            const dot = new THREE.Mesh(new THREE.SphereGeometry(ball * size, 12, 8), shineMat);
            const dir = new THREE.Vector3(x, y, 0);
            dir.z = Math.sqrt(Math.max(0, 1 - dir.lengthSq()));
            dot.position.set(dir.x * ball, dir.y * ball * 1.15, eyeball.position.z + dir.z * ball * flat);
            dot.scale.set(1, 1, 0.35);
            open.add(dot);
          }
          // 털 조각은 그림 눈(구워진 반짝임까지)을 다 덮게 눈알만큼 넓고 납작하게.
          const patch = new THREE.Mesh(domeGeo, skinned.material as THREE.Material);
          patch.rotation.x = Math.PI / 2;
          const wide = Math.max(1, (ball * 0.95) / r);
          patch.scale.set(wide, wide, 0.35);
          // 감은 눈 선: 아래로 처진 짧은 호(가운데가 맨 아래).
          const arc = Math.PI * 0.75;
          const line = new THREE.Mesh(new THREE.TorusGeometry(ball * 0.72, ball * 0.11, 6, 18, arc), lineMat);
          line.rotation.z = -Math.PI / 2 - arc / 2;
          line.position.set(0, ball * 0.3, ball * 0.12);
          closed.add(patch, line);
          closed.visible = false;
        }
        const lid = new THREE.Group();
        const dome = new THREE.Mesh(domeGeo, (skinned.material as THREE.Material));
        dome.castShadow = false;
        const rim = new THREE.Mesh(new THREE.TorusGeometry(r, r * 0.11, 6, 28), lineMat);
        rim.rotation.x = Math.PI / 2;
        lid.add(dome, rim);
        lid.visible = false;
        if (!open) yaw.add(lid);
        head.add(frame);
        this.lids.push({ lid, open, closed });
      }
    }
    // 방마다 걸치는 것: 파일 좌표에서 자리를 잡은 뒤 머리뼈(초크백은 허리뼈)에 옮겨 붙인다.
    const holdBone = this.gear && onWaist(this.gear) ? this.joints.get('Spine01')?.bone : head;
    if (holdBone && this.gear && spec.cap) {
      const rig = new THREE.Group();
      rig.add(
        makeGear(
          this.gear,
          spec.cap,
          spec.headCenter,
          this.look.accent,
          skinned ? { pos: surfaceNear(skinned, model, spec.bandY), bandY: spec.bandY } : undefined,
          skinned ? { pos: surfaceNear(skinned, model, spec.waistY), y: spec.waistY, spine: spineAt(model, holdBone) } : undefined,
        ),
      );
      model.add(rig);
      rig.updateWorldMatrix(true, true);
      holdBone.attach(rig);
    }
    this.root.matrixWorld.copy(saved);
  }

  // 앞발 바닥의 자리(뿌리 좌표).
  private pawAt(side: 0 | 1, out: THREE.Vector3): THREE.Vector3 {
    this.paws[side].getWorldPosition(out);
    return this.root.worldToLocal(out);
  }

  private setArm(side: 0 | 1, arm: number, open: number, bend: number): void {
    if (side === 0) {
      this.turn('L_Upperarm', arm, 0, open, this.armPreL);
      this.turn('L_Forearm', -bend, 0, 0, this.armPreL, true);
    } else {
      this.turn('R_Upperarm', arm, 0, -open, this.armPreR);
      this.turn('R_Forearm', -bend, 0, 0, this.armPreR, true);
    }
  }

  // 한쪽 앞발 바닥이 바벨(좌우로 놓인 막대라 높이 ty 와 앞뒤 tz 만 맞추면 된다)에 닿게 팔 각도를 고친다.
  // 자세가 준 각도에서 시작해 조금씩만 고치므로(감쇠 최소제곱) 팔 모양은 자세가 정한 것과 비슷하게 남는다.
  // 닿지 않는 거리면 가장 가까이 뻗는다.
  private reachArm(side: 0 | 1, p: Pose, ty: number, tz: number, weight: number): void {
    const start: [number, number, number] = side === 0 ? [p.armL, p.outL, p.bendL] : [p.armR, p.outR, p.bendR];
    const a: [number, number, number] = [start[0], start[1], start[2]];
    const h = 0.03;
    for (let iter = 0; iter < 4; iter++) {
      this.setArm(side, a[0], a[1], a[2]);
      const at = this.pawAt(side, v1);
      const y0 = at.y;
      const z0 = at.z;
      const ey = y0 - ty;
      const ez = z0 - tz;
      if (Math.hypot(ey, ez) < 0.004) break;
      const jy = [0, 0, 0];
      const jz = [0, 0, 0];
      for (let k = 0; k < 3; k++) {
        a[k] += h;
        this.setArm(side, a[0], a[1], a[2]);
        const moved = this.pawAt(side, v1);
        jy[k] = (moved.y - y0) / h;
        jz[k] = (moved.z - z0) / h;
        a[k] -= h;
      }
      // dθ = −Jᵀ (J Jᵀ + λ)⁻¹ e
      const m00 = jy[0] * jy[0] + jy[1] * jy[1] + jy[2] * jy[2] + 0.0015;
      const m11 = jz[0] * jz[0] + jz[1] * jz[1] + jz[2] * jz[2] + 0.0015;
      const m01 = jy[0] * jz[0] + jy[1] * jz[1] + jy[2] * jz[2];
      const det = m00 * m11 - m01 * m01;
      const sy = (m11 * ey - m01 * ez) / det;
      const sz = (m00 * ez - m01 * ey) / det;
      for (let k = 0; k < 3; k++) a[k] -= clamp(jy[k] * sy + jz[k] * sz, -0.5, 0.5);
      a[0] = clamp(a[0], -1.55, 1.55);
      a[1] = clamp(a[1], 0.03, 3.1);
      a[2] = clamp(a[2], 0, 2.1);
    }
    for (let k = 0; k < 3; k++) a[k] = mix(start[k], a[k], weight);
    this.setArm(side, a[0], a[1], a[2]);
  }


  // pre 는 쉬는 자세를 만드는 미리 돌림이다. 그 뼈 자신이면 먼저 돌리고(carry = false),
  // 그 아래 뼈면 미리 돌림을 따라간 축으로 돌린다(carry = true).
  private turn(name: string, rx: number, ry = 0, rz = 0, pre?: THREE.Quaternion, carry = false): void {
    const j = this.joints.get(name);
    if (!j) return;
    q.setFromAxisAngle(X, rx);
    if (ry) q.premultiply(q2.setFromAxisAngle(Y, ry));
    if (rz) q.premultiply(q2.setFromAxisAngle(Z, rz));
    if (pre) {
      q.multiply(pre);
      if (carry) q.premultiply(q2.copy(pre).invert());
    }
    j.bone.quaternion.copy(j.parentInv).multiply(q).multiply(j.parent).multiply(j.rest);
  }

  // 꼬리 마디를 뿌리부터 차례로, 몸 뒤쪽(물과 나란히, 흔들기만큼 옆으로)을 향하게 amount(0 ~ 1)만큼 돌린다.
  private straightenTail(amount: number, side: number): void {
    if (amount < 0.01) return;
    const bones = this.spec.tail.map((name) => this.joints.get(name)?.bone).filter((b): b is THREE.Bone => !!b);
    if (bones.length < 2) return;
    this.root.updateWorldMatrix(true, true);
    // 뒤쪽 = 몸의 발 쪽을 물과 나란히 눕힌 방향. 등 쪽으로 잡으면 누웠을 때 머리 쪽이 되어 꼬리가 몸 밑으로 들어가고,
    // 몸통이 굴러도(롤링) 발 쪽은 흔들리지 않는다.
    const back = new THREE.Vector3(0, -1, 0).transformDirection(this.body.matrixWorld).setY(0);
    if (back.lengthSq() < 1e-6) return;
    back.normalize().applyAxisAngle(Y, side * 0.2);
    // 물과 나란히 펴면 꼬리가 엉덩이 높이에서 막대처럼 떠 보인다(화면 아래쪽으로 헤엄칠 때는 머리 뒤로 솟아 보인다).
    // 끝이 수면에 닿게 조금 아래로 늘어뜨린다.
    back.setY(-TAIL_DROOP).normalize();
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const aim = new THREE.Quaternion();
    const world = new THREE.Quaternion();
    const parentQ = new THREE.Quaternion();
    for (let i = 0; i < bones.length - 1; i++) {
      const bone = bones[i];
      bone.getWorldPosition(a);
      bones[i + 1].getWorldPosition(b);
      const dir = b.sub(a);
      if (dir.lengthSq() < 1e-10) continue;
      aim.setFromUnitVectors(dir.normalize(), back);
      // 뿌리 마디는 덜 돌려 꺾임을 다음 마디와 나눈다. 쉴 때 아래로 내려온 꼬리를 뿌리에서 한 번에 뒤로 꺾으면
      // 엉덩이 위 살이 접혀 짙은 주름이 생긴다.
      aim.slerp(IDENTITY, 1 - amount * (TAIL_AIM[i] ?? 1));
      bone.getWorldQuaternion(world).premultiply(aim);
      bone.parent!.getWorldQuaternion(parentQ);
      bone.quaternion.copy(parentQ.invert().multiply(world));
      bone.updateWorldMatrix(false, true);
    }
  }

  anchor(out: THREE.Vector3): THREE.Vector3 {
    if (this.wet > 0.01) {
      // 물에서는 엎드리거나 누워 몸이 앞뒤로 길게 놓인다. 이름표가 몸 한가운데 위를 따라가게 한다.
      this.body.updateWorldMatrix(true, false);
      out.set(0, HEIGHT * this.size * 0.55, 0).applyMatrix4(this.body.matrixWorld);
      const tilt = Math.abs(Math.sin(this.pose.pitch));
      return out.setY(out.y + HEIGHT * this.size * 0.45 * (1 - tilt) + 0.24 * tilt + LABEL_GAP);
    }
    this.top(out).setY(out.y + LABEL_GAP);
    // 벽을 오르는 동안은 몸이 벽 쪽으로 나가 기울어 있다. 이름표가 몸을 따라가게 한다(멀리 나갈수록 몸 쪽으로 섞는다).
    const away = clamp((Math.abs(this.pose.glide) - 0.05) / 0.25, 0, 1);
    if (away > 0) {
      this.body.updateWorldMatrix(true, false);
      v.set(0, HEIGHT * this.size * 0.55, 0).applyMatrix4(this.body.matrixWorld);
      const tilt = Math.abs(Math.sin(this.pose.pitch));
      v.setY(v.y + HEIGHT * this.size * 0.45 * (1 - tilt) + 0.3 * tilt + LABEL_GAP);
      out.lerp(v, away);
    }
    return out;
  }

  top(out: THREE.Vector3): THREE.Vector3 {
    return out.set(this.root.position.x, this.root.position.y + (this.body.position.y + HEIGHT * this.size * this.body.scale.y) * this.root.scale.y, this.root.position.z);
  }

  update(dt: number, time: number, input: CharacterInput): void {
    // ---- 마우스를 올리면 커지고, 누르면 통 튄다 ----
    this.grow += ((this.hovered ? 1 : 0) - this.grow) * Math.min(1, dt * 14);
    if (Math.abs((this.hovered ? 1 : 0) - this.grow) < 0.002) this.grow = this.hovered ? 1 : 0;
    this.pokeLeft = Math.max(0, this.pokeLeft - dt);
    const bounce = this.pokeLeft > 0 ? Math.sin((1 - this.pokeLeft / POKE_SECS) * Math.PI) * POKE_GROW : 0;
    this.root.scale.setScalar(1 + HOVER_GROW * this.grow + bounce);

    // ---- 자세 고르기 ----
    const kind = kindOf(input.animation);
    if (kind !== this.active) {
      this.prev = this.active;
      this.prevSince = this.since;
      this.active = kind;
      this.since = 0;
    }
    this.since += dt;
    this.prevSince += dt;
    const k = 1 - Math.exp(-dt * 7);
    let total = 0;
    for (const name of KINDS) {
      const now = this.weights.get(name) ?? 0;
      const next = now + ((name === this.active ? 1 : 0) - now) * k;
      this.weights.set(name, next);
      total += next;
    }

    // ---- 자리와 방향 ----
    // 손에 들려 있는 동안은 자리에서 일어난다(놓으면 다시 앉는다).
    const lifted = this.carryMode === 'held' || this.carryMode === 'reach' || this.carryMode === 'dive';
    const seat = lifted ? null : input.seat;
    if (seat) this.lastSeat = seat;
    const seatTarget = seat ? 1 : 0;
    const rate = dt * 3.2;
    this.seatBlend = seat ? Math.min(1, this.seatBlend + rate) : Math.max(0, this.seatBlend - rate);
    const ease = this.seatBlend * this.seatBlend * (3 - 2 * this.seatBlend);
    let x = input.x;
    let z = input.z;
    let seatLift = 0;
    if (this.lastSeat && ease > 0) {
      x = mix(input.x, this.lastSeat.x, ease);
      z = mix(input.z, this.lastSeat.z, ease);
      seatLift = this.lastSeat.height * ease + Math.sin(this.seatBlend * Math.PI) * 0.16;
    }
    const want = seat ? seat.facing : input.facing;
    if (!this.placed) {
      this.placed = true;
      this.facing = want;
      this.root.position.set(x, 0, z);
    }
    let d = want - this.facing;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    const turned = d * (1 - Math.exp(-dt * 9));
    this.facing += turned;
    const moved = Math.hypot(x - this.root.position.x, z - this.root.position.z);
    this.walk += moved * (this.spec.human ? 7 : 11);
    // 출발대에서 날아가거나 물에서 올라서는 동안은 걷는 몸짓을 하지 않는다.
    const walking = dt > 0 && moved / dt > 0.05 && !seat && kind !== 'swimStart' && kind !== 'swimGlide' && kind !== 'swimOut' ? 1 : 0;
    this.stride += (walking - this.stride) * Math.min(1, dt * 8);
    if (this.stride < 0.002 && !walking) this.stride = 0;
    this.root.position.set(x, 0, z);
    this.root.rotation.set(0, this.facing, 0);

    // ---- 자세 섞기 ----
    const leftX = Math.cos(this.facing);
    const leftZ = -Math.sin(this.facing);
    const cam = Math.atan2(leftX * input.cameraDir[0] + leftZ * input.cameraDir[1], Math.sin(this.facing) * input.cameraDir[0] + Math.cos(this.facing) * input.cameraDir[1]);
    const t = time + this.ph;
    const ctx: Ctx = { t, since: this.since, seat: ease, cam, shoulder: this.spec.shoulder * this.size, seatY: this.lastSeat ? this.lastSeat.height * ease : 0, arm: this.armLen, ph: this.ph, punchFix: this.punchFix, wing: this.spec.wing ? 1 : 0, sweep: this.spec.wing ? 1 : this.spec.backSweep ?? 0, hang: this.spec.armHang ?? NO_HANG, stride: this.stride, walk: this.walk, human: this.spec.human ? 1 : 0 };
    const p = this.pose;
    for (const key of KEYS) p[key] = 0;
    p.barY = p.barZ = 0;
    let blending = false;
    for (const name of KINDS) {
      const weight = (this.weights.get(name) ?? 0) / total;
      if (weight < 0.002) continue;
      if (weight < 0.996) blending = true;
      const s = this.scratch;
      Object.assign(s, rest());
      ctx.since = name === this.prev ? this.prevSince : this.since;
      POSES[name](s, ctx);
      for (const key of KEYS) p[key] += s[key] * weight;
      if (s.bar > 0) for (const key of BAR_KEYS) p[key] += s[key] * s.bar * weight;
    }
    ctx.since = this.since;
    if (p.bar > 0) for (const key of BAR_KEYS) p[key] /= p.bar;
    // 숨쉬기와 눈 깜빡임(눈을 뜨고 있을 때만).
    const breathe = Math.sin(t * 2.2);
    p.squash += 0.014 * breathe * (1 - p.eye);
    const blink = (t * 0.37 + this.ph) % 1 < 0.022 || (t * 0.23) % 1 < 0.016 ? 1 : 0;
    p.eye = Math.max(p.eye, blink);
    // 걷기: 좌우로 뒤뚱거리며 통통 튀고, 팔다리를 엇갈려 흔든다.
    // 물에 들어가 있으면 걷는 몸짓을 하지 않는다(헤엄 자세가 대신한다). 대신 팔을 벌려 물을 젓는다.
    this.wet += ((input.water ?? 0) - this.wet) * (1 - Math.exp(-dt * 6));
    if (this.wet < 0.002 && !input.water) this.wet = 0;
    const flat = clamp(Math.abs(p.pitch) / 1.1, 0, 1);
    const tread = this.wet * (1 - flat);
    p.outL += tread * (0.75 + 0.25 * Math.sin(t * 4.2));
    p.outR += tread * (0.75 + 0.25 * Math.sin(t * 4.2 + 0.6));
    const s = Math.sin(this.walk);
    const st = this.stride * (1 - this.wet);
    p.yaw *= 1 - st;
    if (this.spec.human) humanGait(p, { ...ctx, stride: st });
    else {
      p.lift += Math.abs(Math.cos(this.walk)) * 0.035 * st;
      p.roll += s * 0.11 * st;
      p.tilt += s * 0.05 * st;
      p.legL += -s * 0.45 * st;
      p.legR += s * 0.45 * st;
      p.armL += s * 0.4 * st;
      p.armR += -s * 0.4 * st;
    }
    // 앉기: 다리를 앞으로 조금 뻗고 살짝 뒤로 기댄다. 누워 있을 때는 빼 준다.
    const lying = clamp(-p.pitch / 0.8, 0, 1);
    p.legL += -0.5 * ease * (1 - lying);
    p.legR += -0.5 * ease * (1 - lying);
    p.pitch += -0.1 * ease * (1 - lying);

    // 들어 옮기기 자세를 덮어씌운다(바뀔 때는 빠르게 섞는다).
    this.carrySince += dt;
    this.carryW += ((this.carryMode ? 1 : 0) - this.carryW) * (1 - Math.exp(-dt * 14));
    if (this.carryW < 0.002 && !this.carryMode) this.carryW = 0;
    if (this.carryW > 0) {
      const c = this.scratch;
      Object.assign(c, rest());
      CARRY_POSES[this.carryShown](c, ctx, this.carrySince, this.carrySpeed);
      for (const key of KEYS) p[key] = mix(p[key], c[key], this.carryW);
    }
    if (this.override) Object.assign(p, this.override);
    // 세로 출렁임: 덜 막힌 용수철이라 몇 번 출렁이다 멈춘다.
    const step = Math.min(dt, 1 / 30);
    this.jigVel += (-220 * this.jig - 11 * this.jigVel) * step;
    this.jig += this.jigVel * step;
    if (Math.abs(this.jig) < 5e-4 && Math.abs(this.jigVel) < 5e-3) this.jig = this.jigVel = 0;
    p.squash += clamp(this.jig, -0.45, 0.45);
    this.fullness.tick(dt);
    p.squash *= this.fullness.squash;

    // ---- 몸에 적용 ----
    const wide = 1 / Math.sqrt(Math.max(0.3, p.squash));
    // 물에서는 가라앉는다: 서 있으면 어깨까지, 엎드리거나 누우면 몸이 반쯤 잠기게.
    const lay = clamp(Math.abs(p.pitch) / 1.1, 0, 1);
    // 깊이는 몸 크기를 따른다(큰 동물이 같은 깊이만 잠기면 수면에 얹힌 것처럼 보인다).
    const sink = this.wet * (mix(0.42, 0.15, lay) * this.size + (this.spec.swimSink ?? 0) * lay + 0.012 * Math.sin(t * 2.3) * (1 - lay));
    this.body.position.set(0, Math.max(0, seatLift + p.lift) - sink - p.dive, p.glide);
    this.body.rotation.set(p.pitch, p.twist - s * 0.1 * st, p.roll);
    this.body.scale.set(wide, p.squash, wide);
    this.turn('L_Thigh', p.legL);
    this.turn('R_Thigh', p.legR);
    for (const { bone, axis } of this.armAxes) {
      bone.scale.setScalar(1);
      if (p.stretch > 0.001) bone.scale.setComponent(axis, 1 + p.stretch);
    }
    this.turn('L_Upperarm', p.armL, 0, p.outL, this.armPreL);
    this.turn('R_Upperarm', p.armR, 0, -p.outR, this.armPreR);
    this.turn('L_Forearm', -p.bendL, 0, 0, this.armPreL, true);
    this.turn('R_Forearm', -p.bendR, 0, 0, this.armPreR, true);
    // 꼬리: 몸이 엎드리거나 누워도 꼬리는 바닥·물과 나란히 남게 몸 기울기만큼 되돌리고, 늘 살랑살랑 흔든다.
    // 의자에 앉으면 등받이를 뚫지 않게 옆으로 감는다.
    const level = clamp(-p.pitch, -1.45, 1.45);
    const tailSide = p.wag + 0.07 * Math.sin(t * 1.7) + 1.5 * ease * (1 - lying);
    this.spec.tail.forEach((bone, i) => {
      const n = i + 1;
      this.turn(bone, (n === 1 ? level : 0) + p.tail / 4, (tailSide / 4) * (0.6 + 0.2 * n), 0, this.tailPre, n > 1);
    });
    if (this.spec.tailStraight) this.straightenTail(this.wet * lay, tailSide);
    this.turn('Spine01', p.spine);
    this.turn('Head', p.nod, p.yaw, p.tilt);
    // 바벨: 몸(늘이기·기울기)이 아니라 뿌리에 붙여 바닥 기준 높이에 둔다. 들려 옮겨지는 동안은 내려놓는다.
    const lifting = p.bar > 0.5 && this.carryW < 0.3;
    // 덤벨을 들고 있는 동안에도 받침대의 덤벨을 숨긴다.
    this.holding = lifting || (p.db > 0.5 && this.carryW < 0.3);
    this.gym.run = p.run;
    this.gym.hit = p.hit;
    if (lifting && !this.barbell) {
      this.barbell = makeBarbell();
      this.barbell.scale.setScalar(0.92);
      this.barbell.name = 'heldBarbell';
      this.root.add(this.barbell);
    }
    if (!this.armMeasured && this.paws.length === 2 && p.stretch < 0.001) {
      const paw = this.paws[0];
      const elbow = paw.parent;
      const shoulder = elbow?.parent;
      if (elbow && shoulder) {
        const at = this.pawAt(0, v1).clone();
        const mid = this.root.worldToLocal(elbow.getWorldPosition(v2)).clone();
        const top = this.root.worldToLocal(shoulder.getWorldPosition(v2));
        this.armLen = top.distanceTo(mid) + mid.distanceTo(at);
        this.armMeasured = true;
      }
    }
    // 앞발을 바벨 자리로 뻗고, 쥔 바벨은 두 앞발 한가운데를 따라간다(바벨과 앞발이 따로 놀지 않게).
    let barX = 0;
    let barY = p.barY;
    let barZ = p.barZ;
    if (lifting && this.paws.length === 2) {
      if (p.reach > 0.01) {
        this.reachArm(0, p, p.barY, p.barZ, p.reach);
        this.reachArm(1, p, p.barY, p.barZ, p.reach);
      }
      if (p.grip > 0.001) {
        const l = this.pawAt(0, v1);
        const r = this.pawAt(1, v2);
        barX = mix(0, (l.x + r.x) / 2, p.grip);
        barY = mix(barY, (l.y + r.y) / 2, p.grip);
        barZ = mix(barZ, (l.z + r.z) / 2, p.grip);
      }
    }
    if (this.barbell) {
      this.barbell.visible = lifting;
      // 원판이 바닥을 뚫지 않게 한다.
      this.barbell.position.set(barX, Math.max(barY, BAR_FLOOR), barZ);
    }
    // 글러브와 덤벨은 앞발을 따라간다. 뿌리에 붙여 두어 몸이 늘거나 기울어도 모양이 그대로다.
    const free = 1 - clamp(this.carryW * 3, 0, 1);
    const glove = clamp(p.glove, 0, 1) * free;
    const db = clamp(p.db, 0, 1) * free;
    let bagGap = Infinity;
    if (this.paws.length === 2) {
      for (const side of [0, 1] as const) {
        if (glove > 0.02 && !this.gloves[side]) this.root.add((this.gloves[side] = makeGlove()));
        if (db > 0.02 && !this.dumbbells[side]) this.root.add((this.dumbbells[side] = makeDumbbell()));
        const worn = this.gloves[side];
        const held = this.dumbbells[side];
        if (worn) worn.visible = glove > 0.02;
        if (held) held.visible = db > 0.02;
        const elbow = this.paws[side].parent;
        if (!elbow || !(worn?.visible || held?.visible)) continue;
        const at = this.pawAt(side, v1);
        // 아래팔이 뻗은 방향(팔꿈치 → 앞발).
        const dir = this.root.worldToLocal(elbow.getWorldPosition(v2)).sub(at).negate().normalize();
        if (worn?.visible) {
          worn.position.copy(at).addScaledVector(dir, GLOVE_AT);
          worn.quaternion.setFromUnitVectors(Z, dir);
          worn.scale.setScalar(smooth(glove));
          // 샌드백(뿌리에서 앞으로 BAG.stand, 둥근 기둥) 겉에서 글러브 끝까지의 틈. 더 가까운 쪽이 치는 손이다.
          bagGap = Math.min(bagGap, Math.hypot(worn.position.x, BAG.stand - worn.position.z) - BAG.r - GLOVE.tip);
        }
        if (held?.visible) {
          held.position.copy(at).addScaledVector(dir, 0.012);
          // 손잡이는 아래팔과 직각이다: 팔을 내리면 앞뒤로 눕고, 굽혀 올리면 선다.
          const turn = clamp(p.dbTurn, 0, 1);
          held.rotation.set(-Math.atan2(dir.z, -dir.y) * (1 - turn), (turn * Math.PI) / 2, 0);
          held.scale.setScalar(0.85 * smooth(db));
        }
      }
    }
    // 다 뻗은 순간 치는 글러브 끝이 샌드백 겉에서 벗어난 만큼 서는 거리를 고친다.
    // 자세가 준 거리 그대로 서 있을 때만 잰다(시험용 덮어쓰기나 다른 동작과 섞이는 동안은 고친 값이 반영되지 않아 쌓이기만 한다).
    if (p.jab > 0.97 && glove > 0.99 && !this.override && bagGap < 0.3) this.punchFix = clamp(this.punchFix + bagGap * 0.6, -0.15, 0.15);
    // 배: 허리뼈를 굵게 하고 그 위 뼈는 같은 만큼 되돌린다.
    const full = this.fullness.value;
    for (const b of this.bellyBones) {
      const side = 1 + 0.42 * full;
      const up = 1 + 0.08 * full;
      const sx = b.up === 0 ? up : side;
      const sy = b.up === 1 ? up : side;
      const sz = b.up === 2 ? up : side;
      if (b.sign > 0) b.bone.scale.set(sx, sy, sz);
      else b.bone.scale.set(1 / sx, 1 / sy, 1 / sz);
    }
    // 졸음은 기쁨보다 우선한다. 일반적인 눈 깜빡임은 입 표정을 바꾸지 않는다.
    this.happyLeft = Math.max(0, this.happyLeft - dt);
    // Preserve the original sculpted smile in every state; do not show the painted cover.
    const smileTarget = 0;
    this.smile += (smileTarget - this.smile) * (1 - Math.exp(-dt * 10));
    if (Math.abs(this.smile - smileTarget) < 0.001) this.smile = smileTarget;
    // 눈꺼풀: 뒤로 젖혀 숨겨 두었다가 앞으로 돌려 덮는다.
    const shut = clamp(p.eye, 0, 1);
    for (const { mesh, index } of this.mouthMorphs) mesh.morphTargetInfluences![index] = this.smile;
    for (const mat of this.smileCovers) mat.opacity = this.smile;
    this.smileUniform.value = this.smile;
    this.eyeUniform.value = shut;
    for (const { mesh, index } of this.eyeMorphs) mesh.morphTargetInfluences![index] = shut;
    for (const { lid, open, closed } of this.lids) {
      if (open && closed) {
        open.visible = shut < 0.5;
        closed.visible = !open.visible;
        continue;
      }
      lid.visible = shut > 0.03;
      lid.rotation.x = mix(-0.6, 1.25, shut);
    }
    // 색: 실패하면 물이 빠지고, 고르거나 마우스를 올리면 조금 밝아지고, 합쳐지면 받은 색으로 번쩍인다.
    this.selectGlow += ((input.selected ? 1 : 0) - this.selectGlow) * (1 - Math.exp(-dt * 10));
    const glow = this.selectGlow;
    const gray = clamp(p.gray, 0, 1);
    this.fade.value = gray * 0.9;
    this.flashAmount = Math.max(0, this.flashAmount - dt * 1.4);
    const f = this.flashAmount * this.flashAmount;
    for (const mat of this.mats) mat.emissiveIntensity = 0.06 * (1 - gray) + 0.12 * glow + 0.1 * this.grow;
    this.flashUniform.value.set(this.flashColor.r, this.flashColor.g, this.flashColor.b, f);
    this.ring.visible = glow > 0.01;
    this.ringMat.opacity = 0.9 * glow;
    this.ring.position.y = 0.012 + (this.lastSeat ? ease * (this.lastSeat.height + 0.02) : 0);

    this.busyWhy = this.fullness.busy
      ? '배부름'
      : this.carryMode !== null || this.carryW > 0 || this.jig !== 0 || this.flashAmount > 0
        ? '들어 옮기기'
        : blending
          ? '섞는 중'
          : moved > 1e-4 || st > 0
            ? '걷기'
            : Math.abs(turned) > 0.004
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
    if (this.smileCovers.length && (this.happyLeft > 0 || Math.abs(this.smile - smileTarget) > 0.001)) this.busyWhy = '표정';
    this.busy = this.busyWhy !== '';
  }
}

// 높이 `bandY` 근처의 몸 겉면 점을 파일 좌표로(움직이기 전 자세).
// 뼈의 자리(모델 좌표)의 x·z. 초크백 벨트가 몸통 가운데를 찾기 시작하는 곳.
function spineAt(model: THREE.Object3D, bone: THREE.Object3D): [number, number] {
  const at = model.worldToLocal(bone.getWorldPosition(new THREE.Vector3()));
  return [at.x, at.z];
}

function surfaceNear(skinned: THREE.Mesh, model: THREE.Object3D, bandY: number): THREE.BufferAttribute {
  const toModel = model.matrixWorld.clone().invert().multiply(skinned.matrixWorld);
  const pos = skinned.geometry.getAttribute('position');
  const v = new THREE.Vector3();
  const out: number[] = [];
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(toModel);
    if (Math.abs(v.y - bandY) < 0.08) out.push(v.x, v.y, v.z);
  }
  return new THREE.Float32BufferAttribute(out, 3);
}

// 그림은 공유하고, 표정의 세기는 구성원마다 따로 둔다.
const expressionTextures = new Map<string, THREE.Texture>();
function expressionTexture(url: string): THREE.Texture {
  let map = expressionTextures.get(url);
  if (!map) {
    map = new THREE.TextureLoader().load(url);
    map.flipY = false;
    map.colorSpace = THREE.SRGBColorSpace;
    expressionTextures.set(url, map);
  }
  return map;
}
