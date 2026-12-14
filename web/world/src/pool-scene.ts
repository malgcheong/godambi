// 수영장 배치. 일하는 구성원은 레인을 헤엄쳐 오가고, 쉬는 구성원은 온수탕과 긴 의자에서 쉰다.
// 한가한 구성원은 물에서 나와 오른쪽 온수탕 둘레에서 기다린다.
// `?layout=pool` 로 본다.
//
//   뒤 벽:  긴 의자 · 킥판 선반 · 긴 의자 · [출입문]. 문 왼쪽은 낮은 창턱부터 휜 긴 창, 문 위는 짧은 창이다. 일정판은 왼쪽 벽에 있다.
//          ┌──────────────────────────────────────┬──────────────┐
//   왼     │  ┌────────────────────────────────┐  │              │
//   벽     │  │▣ 레인 4                         │  │              │
//          │  │▣ 레인 3                         │  │   ╭~~~~~╮    │
//          │  │▣ 레인 2                         │  │  (온수탕 )    │
//          │  │▣ 레인 1                         │  │              │
//          │  │ 노는 물                          │  │   ╰~~~~~╯    │
//          │  └────────────────────────────────┘  │              │
//          └──────────────────────────────────────┴──────────────┘
//
// 좌표는 scene-data.ts 의 설명과 같다: 오른쪽이 +x, 아래(카메라 쪽)가 +z. ▣ 는 출발대.
// 자리 배정표가 없다. 구성원이 몇이든 레인과 쉬는 자리를 앞 번호부터 하나씩 맡는다(sim.ts 의 claim).

import { CAFE } from './cafe-spec';
import type { FurnitureDef, SceneDef } from './scene-data';

const POOL: [number, number, number, number] = [-5.6, -3.3, 1.8, 2.7];
const LANES = 4;
const LANE_W = 1.2;
const LENGTH = POOL[2] - POOL[0];
// 물가에서 출발대까지(furniture-pool.ts 의 EDGE 와 같다).
const EDGE = 0.42;
// 카메라에 가까운 레인이 1번.
const laneZ = (n: number): number => POOL[1] + LANE_W * (LANES - n - 0.5);

// 출발대는 카메라에서 먼 왼쪽 끝에 둔다(가까운 쪽에 두면 벽 앞의 구성원을 가린다. 얼굴을 보이며 헤엄쳐 온다).
// 레인마다 두 자리: 먼저 출발대 쪽 넷이 차고, 그다음 반대쪽 끝에서 마주 오는 넷이 찬다.
const lanes: FurnitureDef[] = [
  ...Array.from({ length: LANES }, (_, n) => ({
    id: `lane-${n}`,
    kind: 'swimLane' as const,
    at: [POOL[0] - EDGE, laneZ(n)] as [number, number],
    rot: 90,
    variant: n,
    size: [LENGTH, LANE_W] as [number, number],
  })),
  ...Array.from({ length: LANES }, (_, n) => ({
    id: `lane-far-${n}`,
    kind: 'swimLaneFar' as const,
    at: [POOL[2] + EDGE, laneZ(n)] as [number, number],
    rot: -90,
    variant: n,
    size: [LENGTH, LANE_W] as [number, number],
  })),
];

// 2층 카페 창의 가운데(왼쪽 벽을 따라 잰 z).
const CAFE_AT = -1.3;

// 방 높이. 시험: `?wallh=` 로 바꿔 본다.
const WALL_H = Number(new URLSearchParams(location.search).get('wallh')) || 5.2;

export const POOL_SCENE: SceneDef = {
  room: {
    width: 15,
    depth: 10.4,
    wallHeight: WALL_H,
    wallThickness: 0.24,
    // 뒤 벽은 방 안으로 둥글게 휘어 넘어오고, 그 곡면에 창이 줄지어 있다. 해가 거기서 물과 타일 위로 내리쬔다.
    // 창은 두 종류다: 낮은 창턱부터 휘는 긴 창 넷과, 출입문 위에서 늦게 휘기 시작하는 짧은 창 하나. 벽 꼭대기는 한 줄로 만난다.
    windows: [
      ...[-5.4, -2.7, 0, 2.7].map((at) => ({ wall: 'back' as const, at, width: 2.3, bottom: 0.75, top: WALL_H, sun: true, style: 'ribbed' as const })),
      { wall: 'back', at: 5.4, width: 2.3, bottom: 2.25, top: WALL_H, sun: true, style: 'ribbed' },
      // 왼쪽 벽 2층: 카페가 들여다보이는 유리창(구멍만 뚫고, 틀과 방은 cafeLoft 가 그린다).
      { wall: 'left', at: CAFE_AT, width: CAFE.len, bottom: CAFE.sill, top: WALL_H - CAFE.head, sun: false, style: 'interior' },
    ],
    softSun: true,
    pool: { rect: POOL, depth: 0.62, lanes: LANES, laneWidth: LANE_W },
    // 밤: 물 위 큰 등 하나(그림자), 온수탕 쪽 따뜻한 등, 물가 앞쪽을 밝히는 등.
    lights: [
      { kind: 'spot', at: [-1.4, 0.8], y: 6.2, target: [-1.4, -0.3], angle: 1.3, penumbra: 1, color: 0xdff1ff, night: 15.6, distance: 14, shadow: true },
      { kind: 'spot', at: [4.95, 1.4], y: 4.6, target: [4.95, 0.2], angle: 1.3, penumbra: 1, color: 0xffc98a, night: 9.6, distance: 11 },
      { kind: 'point', at: [-1.4, 4.0], y: 2.4, color: 0xffd9a8, night: 3, distance: 7 },
      // 2층 카페의 따뜻한 등.
      { kind: 'point', at: [-8.5, -2.6], y: 4.4, color: 0xffc98a, night: 5, distance: 5.5 },
      { kind: 'point', at: [-8.5, -0.2], y: 4.4, color: 0xffd9a8, night: 4.5, distance: 5 },
    ],
  },
  furniture: [
    // ---------- 물 ----------
    ...lanes,
    { id: 'ladder-front', kind: 'poolLadder', at: [1.3, 2.7], rot: 180 },
    { id: 'ladder-back', kind: 'poolLadder', at: [1.2, -3.3] },

    // ---------- 쉬는 곳(오른쪽): 바닥에 파묻은 구불구불한 둥근 온수탕 ----------
    { id: 'hot-tub', kind: 'hotTub', at: [4.95, 0.35] },

    // ---------- 뒤 벽을 따라 ----------
    { id: 'bench-a', kind: 'bench', at: [-3.6, -4.92] },
    { id: 'board-rack', kind: 'boardRack', at: [0.9, -4.92] },
    { id: 'bench-b', kind: 'bench', at: [2.75, -4.92] },
    { id: 'entry-mat', kind: 'doormat', at: [4.7, -4.62], size: [1.2, 0.7] },
    { id: 'corner-plant', kind: 'plant', at: [7.05, -4.75], variant: 0, scale: 1.0 },
    { id: 'left-plant', kind: 'plant', at: [-7.05, -4.75], variant: 1, scale: 0.95 },

    // ---------- 왼쪽 벽 2층: 유리창 너머 카페 ----------
    { id: 'cafe-loft', kind: 'cafeLoft', at: [-7.5, CAFE_AT], rot: 90, size: [CAFE.len, WALL_H] },

    // ---------- 앞쪽 ----------
    { id: 'sunbed-a', kind: 'sunbed', at: [-0.95, 4.2] },
    { id: 'sunbed-b', kind: 'sunbed', at: [0.05, 4.2] },
    { id: 'front-plant', kind: 'plant', at: [-7.05, 4.75], variant: 2, scale: 0.9 },
    { id: 'right-plant', kind: 'plant', at: [7.05, 4.7], variant: 1, scale: 1.0 },
  ],
  wallItems: [
    { kind: 'door', wall: 'back', at: 4.7, y: 0, width: 1.0, height: 2.1 },
    // 아치 창 사이 벽등.
    { kind: 'sconce', wall: 'back', at: -4.05, y: 2.55 },
    { kind: 'sconce', wall: 'back', at: -1.35, y: 2.55 },
    { kind: 'sconce', wall: 'back', at: 1.35, y: 2.55 },
    // 일정판과 시계는 2층 카페 창 옆, 앞쪽 벽에 모았다.
    { kind: 'whiteboard', wall: 'left', at: 3.95, y: 1.5, width: 1.9, height: 1.0 },
    { kind: 'clock', wall: 'left', at: 3.95, y: 2.7 },
  ],
  spots: [
    // 한가할 때(일을 끝내고 기다릴 때): 물에서 나와 오른쪽 온수탕 둘레에 서 있다.
    // 탕에 들어가는 자리(뒤쪽 둘레와 왼쪽)와 출입문 길은 비워 둔다.
    { kind: 'lounge', name: 'deck-a', at: [2.55, 3.5], facing: 30 },
    { kind: 'lounge', name: 'deck-b', at: [3.9, 3.95], facing: 15 },
    { kind: 'lounge', name: 'deck-c', at: [6.95, 3.3], facing: -40 },
    { kind: 'lounge', name: 'deck-d', at: [5.4, 4.05], facing: 0 },
    { kind: 'lounge', name: 'deck-e', at: [2.6, -2.6], facing: 40 },
    { kind: 'lounge', name: 'deck-f', at: [6.7, -2.75], facing: -20 },
    { kind: 'lounge', name: 'deck-g', at: [5.75, -3.45], facing: -10 },
    { kind: 'lounge', name: 'deck-h', at: [6.6, 4.45], facing: -30 },
    // 쉴 자리가 차면 앞쪽 바닥에 수건을 깔고 앉는다.
    { kind: 'rest', name: 'towel-a', at: [-2.6, 4.2], facing: 20, seat: { height: 0.04 } },
    { kind: 'rest', name: 'towel-b', at: [2.3, 4.25], facing: 5, seat: { height: 0.04 } },
    { kind: 'rest', name: 'towel-c', at: [-5.4, 4.1], facing: 40, seat: { height: 0.04 } },
  ],
  entry: [4.7, -4.9],
  readAtDesk: true,
};
