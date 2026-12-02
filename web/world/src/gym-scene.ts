// 헬스장 배치. 일하는 구성원은 기구(러닝머신, 샌드백, 데드리프트 단, 인클라인 벤치, 덤벨 자리)에 붙어 있고,
// 쉬는 구성원은 긴 의자와 스트레칭 매트에서 쉬고, 한가한 구성원도 그 둘레(오른쪽)에서 기다린다. `?layout=gym` 으로 본다.
//
//   뒤 벽:  거울 거울 거울(덤벨 선반·케틀벨) · 정수기 · 일정판(긴 의자) · [출입문]
//          ┌───────────────────────────────────────────┬──────────────┐
//   창     │        덤벨 자리 A  덤벨 자리 B               │  긴 의자       │
//   벽     │ 러닝머신 A    샌드백 A      데드리프트 단 A    │              │
//          │ 원판                                        │  스트레칭 매트   │
//          │ 러닝머신 B    샌드백 B      데드리프트 단 B    │  (요가 매트 셋) │
//          │      인클라인 벤치 A     인클라인 벤치 B        │              │
//          └───────────────────────────────────────────┴──────────────┘
//
// 좌표는 scene-data.ts 의 설명과 같다: 오른쪽이 +x, 아래(카메라 쪽)가 +z.
// 러닝머신과 샌드백 앞에 선 구성원은 오른쪽(+x)을, 단과 덤벨 자리는 앞(+z)을, 인클라인 벤치는 오른쪽(+x)을 본다(기대앉은 것이 옆에서 보인다).
// 스쿼트 랙과 벤치프레스는 뺐다: 동물은 머리가 크고 팔이 짧아 바를 어깨에 얹거나 가슴 위로 밀어 올리지 못한다.
// 자리 배정표가 없다. 기구 자리는 러닝머신 → 샌드백 → 단 → 인클라인 벤치 순서로 A 줄부터 차고(넷이면 네 운동이 다 보인다),
// 다섯째는 덤벨 자리 A 에 선다. 그 뒤로 B 줄이 같은 순서로 찬다.

import { PLATFORM, TREADMILL } from './furniture-gym';
import type { PadDef, SceneDef } from './scene-data';

const PLATFORMS: Array<[number, number]> = [
  [0.9, -1.7],
  [0.9, 1.45],
];
const platformPads: PadDef[] = PLATFORMS.map(([x, z]) => ({
  rect: [x - PLATFORM.w / 2, z - PLATFORM.d / 2, x + PLATFORM.w / 2, z + PLATFORM.d / 2],
  height: PLATFORM.h,
}));

// 러닝머신 발판(오른쪽을 보게 돌려 놓아 길이가 x 방향이다). 그 높이만큼 올라선다.
const TREADMILLS: Array<[number, number]> = [
  [-5.7, -1.75],
  [-5.7, 1.5],
];
const treadmillPads: PadDef[] = TREADMILLS.map(([x, z]) => ({
  rect: [x - TREADMILL.len / 2, z - TREADMILL.w / 2, x + TREADMILL.len / 2 - 0.26, z + TREADMILL.w / 2],
  height: TREADMILL.deck + 0.012,
}));

export const GYM_SCENE: SceneDef = {
  room: {
    width: 14,
    depth: 9,
    wallHeight: 2.8,
    wallThickness: 0.24,
    // 왼쪽 벽에 검은 철 틀의 큰 창 셋. 낮에는 이리로 해가 든다.
    windows: [-2.7, 0, 2.7].map((at) => ({ wall: 'left' as const, at, width: 2.2, bottom: 0.85, top: 2.45, sun: true, style: 'steel' as const })),
    // 기구가 있는 쪽은 고무 바닥, 쉬는 쪽은 나무 바닥 그대로.
    floors: [{ rect: [-7, -4.5, 3.1, 4.5], kind: 'rubber' }],
    pads: [...platformPads, ...treadmillPads],
    // 밤: 기구 줄마다 위에서 비추는 등(가운데 하나만 그림자), 쉬는 쪽은 따뜻한 등.
    lights: [
      { kind: 'spot', at: [-5.7, 0.6], y: 4.4, target: [-5.7, -0.1], angle: 1.3, penumbra: 1, color: 0xfff0dc, night: 9, distance: 11 },
      { kind: 'spot', at: [-1.0, 0.6], y: 4.6, target: [-1.0, -0.1], angle: 1.3, penumbra: 1, color: 0xfff0dc, night: 10.8, distance: 11.5, shadow: true },
      { kind: 'spot', at: [-2.8, 4.0], y: 4.0, target: [-2.8, 3.3], angle: 1.3, penumbra: 1, color: 0xfff0dc, night: 5.4, distance: 10 },
      { kind: 'spot', at: [5.1, 1.6], y: 4.2, target: [5.1, 0.8], angle: 1.3, penumbra: 1, color: 0xffc98a, night: 8.4, distance: 11 },
    ],
  },
  furniture: [
    // ---------- 기구(앞 번호부터 찬다) ----------
    { id: 'treadmill-a', kind: 'treadmill', at: TREADMILLS[0], rot: 90, color: 0x5b86c9 },
    { id: 'bag-a', kind: 'punchBag', at: [-2.5, -1.55], rot: 90, color: 0xe2574c },
    { id: 'lift-a', kind: 'liftPlatform', at: PLATFORMS[0], color: 0x66b383 },
    { id: 'incline-a', kind: 'inclineBench', at: [-4.3, 3.45], rot: 90, color: 0xea8a78 },
    { id: 'curl-a', kind: 'curlMat', at: [-4.5, -3.2], rot: 15, color: 0x8fc4bb },
    { id: 'treadmill-b', kind: 'treadmill', at: TREADMILLS[1], rot: 90, color: 0xe9b44c },
    { id: 'bag-b', kind: 'punchBag', at: [-2.5, 1.7], rot: 90, color: 0x5fa39b },
    { id: 'lift-b', kind: 'liftPlatform', at: PLATFORMS[1], color: 0x9b87c4 },
    { id: 'incline-b', kind: 'inclineBench', at: [-0.9, 3.45], rot: 90, color: 0x5fa39b },
    { id: 'curl-b', kind: 'curlMat', at: [-3.1, -3.2], rot: 5, color: 0xf2b6b0 },
    { id: 'plates', kind: 'plateTree', at: [-6.45, -0.1], rot: 90 },

    // ---------- 뒤 벽: 거울과 덤벨 ----------
    { id: 'mirror', kind: 'gymMirror', at: [-3.4, -4.5], size: [5.6, 1.7] },
    { id: 'dumbbells', kind: 'dumbbellRack', at: [-3.6, -4.12], size: [2.6, 0.5] },
    { id: 'kettlebells', kind: 'kettlebells', at: [-1.4, -4.2] },
    { id: 'left-plant', kind: 'plant', at: [-6.5, -4.05], variant: 0, scale: 0.95 },
    { id: 'cooler', kind: 'waterCooler', at: [0.55, -4.22] },
    { id: 'bench-a', kind: 'bench', at: [2.9, -4.08] },
    { id: 'entry-mat', kind: 'doormat', at: [5.2, -4.05], size: [1.2, 0.7] },
    { id: 'corner-plant', kind: 'plant', at: [6.55, -4.0], variant: 1, scale: 1.0 },

    // ---------- 쉬는 곳(오른쪽) ----------
    { id: 'bench-b', kind: 'bench', at: [5.2, -1.5] },
    { id: 'stretch-mat', kind: 'gymMat', at: [5.05, 1.9], size: [3.3, 3.6], color: 0x8fc4bb },
    { id: 'yoga-a', kind: 'yogaMat', at: [4.1, 1.5], rot: 35, color: 0x9b87c4, variant: 0 },
    { id: 'yoga-b', kind: 'yogaMat', at: [5.25, 2.45], rot: 50, color: 0xea8a78, variant: 1 },
    { id: 'yoga-c', kind: 'yogaMat', at: [6.0, 0.95], rot: 20, color: 0xe9b44c, variant: 2 },
    { id: 'ball-a', kind: 'gymBall', at: [6.5, -2.6], color: 0x9b87c4 },
    { id: 'ball-b', kind: 'gymBall', at: [6.45, 3.85], color: 0xea8a78, scale: 0.85 },

    // ---------- 앞쪽 ----------
    { id: 'front-plant', kind: 'plant', at: [-6.5, 4.0], variant: 2, scale: 0.9 },
    { id: 'mid-plant', kind: 'plant', at: [3.45, 4.0], variant: 1, scale: 0.85 },
  ],
  wallItems: [
    { kind: 'whiteboard', wall: 'back', at: 2.9, y: 1.6, width: 1.7, height: 0.95 },
    { kind: 'door', wall: 'back', at: 5.2, y: 0, width: 1.0, height: 2.1 },
    { kind: 'clock', wall: 'back', at: 0.55, y: 2.3 },
    { kind: 'sconce', wall: 'back', at: 1.6, y: 2.15 },
    { kind: 'sconce', wall: 'left', at: -1.35, y: 2.0 },
    { kind: 'sconce', wall: 'left', at: 1.35, y: 2.0 },
  ],
  spots: [
    // 기구가 모자랄 때: 케틀벨과 정수기 앞에 서서 일한다.
    { kind: 'desk', name: 'spare-a', at: [-1.4, -3.4], facing: 20 },
    { kind: 'desk', name: 'spare-b', at: [-0.2, -3.4], facing: 10 },
    // 한가할 때(일을 끝내고 기다릴 때): 기구에서 떨어진 오른쪽 쉬는 곳에 서 있다.
    // 긴 의자·요가 매트 자리와 출입문 길은 비워 둔다.
    { kind: 'lounge', name: 'floor-a', at: [3.7, -2.4], facing: 40 },
    { kind: 'lounge', name: 'floor-b', at: [3.6, -0.4], facing: 50 },
    { kind: 'lounge', name: 'floor-c', at: [6.5, -0.6], facing: -30 },
    { kind: 'lounge', name: 'floor-d', at: [5.3, 3.6], facing: 0 },
    { kind: 'lounge', name: 'floor-e', at: [6.6, 1.8], facing: -40 },
    { kind: 'lounge', name: 'floor-f', at: [4.6, -2.6], facing: 20 },
    { kind: 'lounge', name: 'floor-g', at: [4.9, 0.4], facing: 20 },
    { kind: 'lounge', name: 'floor-h', at: [5.75, -2.5], facing: -10 },
    // 긴 의자와 요가 매트가 차면 스트레칭 매트 바닥에 앉는다.
    { kind: 'rest', name: 'mat-a', at: [4.3, 3.2], facing: 30, seat: { height: 0.04 } },
    { kind: 'rest', name: 'mat-b', at: [6.2, 2.6], facing: 10, seat: { height: 0.04 } },
  ],
  entry: [5.2, -3.9],
  readAtDesk: true,
};
