// 사무실 배치(간단판). 가족 대신 일감마다 하나씩 생기는 세션이 들어와 일하는 탁 트인 한 층.
//
//   뒤 벽:  창 · 화이트보드 · 창 · [출입문] · 책장 · 커피 바 · 창
//          ┌─────────────────────────────┬──────────────────┐
//          │  책상 책상 책상  (뒷줄)         │ 책장  커피바        │
//   왼     │                             │      소파           │
//   벽     │  책상 책상 책상  (가운데 줄)     │  방석  탁자  러그     │
//   창     │                             │                    │
//          │  책상 책상 책상  (앞줄)         │  방석   방석        │
//          └─────────────────────────────┴──────────────────┘
//
// 좌표는 scene-data.ts 의 설명과 같다: 오른쪽이 +x, 아래(카메라 쪽)가 +z.
// 자리 배정표가 없다. 세션이 몇 개든 책상, 쉼터 자리를 앞 번호부터 하나씩 맡는다(sim.ts 의 claim).
// 책상은 앞줄부터 번호를 매긴다: 세션이 적을 때 카메라에 가까운 줄부터 찬다.

import type { FurnitureDef, SceneDef } from './scene-data';

// 책상 격자: 세 줄 세 칸. 모두 방(카메라) 쪽을 보고 앉는다.
const DESK_COLS = [-5.0, -2.8, -0.6];
const DESK_ROWS = [2.35, 0.15, -2.05];

const desks: FurnitureDef[] = DESK_ROWS.flatMap((z, row) =>
  DESK_COLS.map((x, col) => ({
    id: `desk-${row * DESK_COLS.length + col}`,
    kind: 'officeDesk' as const,
    at: [x, z] as [number, number],
    rot: 180,
    variant: row * DESK_COLS.length + col,
  })),
);

export const OFFICE: SceneDef = {
  room: {
    width: 14,
    depth: 8,
    wallHeight: 2.8,
    wallThickness: 0.24,
    windows: [
      // 왼쪽 벽: 해가 드는 큰 창 둘.
      { wall: 'left', at: -1.0, width: 1.9, bottom: 1.0, top: 2.35, sun: true },
      { wall: 'left', at: 2.1, width: 1.9, bottom: 1.0, top: 2.35, sun: true },
      // 뒤 벽: 책상 위 창 둘과 쉼터 구석의 작은 창.
      { wall: 'back', at: -5.0, width: 1.5, bottom: 1.2, top: 2.35, sun: false },
      { wall: 'back', at: -0.6, width: 1.5, bottom: 1.2, top: 2.35, sun: false },
      { wall: 'back', at: 6.35, width: 0.9, bottom: 1.25, top: 2.25, sun: false },
    ],
    floors: [
      // 쉼터는 따뜻한 색 바닥으로 나눠 보인다.
      { rect: [1.95, -4, 7, 4], kind: 'room' },
    ],
  },
  furniture: [
    // ---------- 일하는 곳 ----------
    ...desks,

    // ---------- 쉼터 ----------
    { id: 'lounge-rug', kind: 'rug', at: [4.7, 0.95], size: [4.0, 2.9], color: 0x5fa39b },
    { id: 'sofa', kind: 'sofa', at: [4.7, -1.3] },
    { id: 'coffee-table', kind: 'coffeeTable', at: [4.7, 0.75] },
    { id: 'pouf-a', kind: 'pouf', at: [2.85, 0.75], rot: 80, color: 0xe9b44c },
    { id: 'pouf-b', kind: 'pouf', at: [3.25, 2.55], rot: 35, color: 0xea8a78 },
    { id: 'pouf-c', kind: 'pouf', at: [6.35, 2.55], rot: -30, color: 0x9b87c4 },
    { id: 'lounge-lamp', kind: 'floorLamp', at: [6.68, -1.25] },
    { id: 'lounge-plant', kind: 'plant', at: [2.55, -1.35], variant: 1, scale: 0.9 },
    { id: 'side-table', kind: 'sideTable', at: [6.55, 0.6] },

    // ---------- 뒤 벽을 따라 ----------
    { id: 'entry-mat', kind: 'doormat', at: [1.45, -3.42], size: [1.2, 0.7] },
    { id: 'entry-plant', kind: 'plant', at: [0.55, -3.6], variant: 2, scale: 0.85 },
    { id: 'shelf', kind: 'bookshelf', at: [3.05, -3.72], variant: 0 },
    { id: 'coffee-bar', kind: 'coffeeBar', at: [5.05, -3.65], size: [1.9, 0.6] },
    { id: 'corner-plant', kind: 'plant', at: [6.6, -3.55], variant: 0, scale: 0.95 },
    { id: 'copier', kind: 'cabinet', at: [-6.5, -3.5], rot: 90, size: [0.9, 0.55], variant: 0 },

    // ---------- 왼쪽 벽과 앞쪽 ----------
    { id: 'left-cabinet', kind: 'cabinet', at: [-6.65, 0.55], rot: 90, size: [0.9, 0.5], variant: 1 },
    { id: 'front-plant', kind: 'plant', at: [-6.55, 3.5], variant: 1, scale: 0.8 },
    { id: 'tall-plant', kind: 'plant', at: [1.3, 3.45], variant: 0, scale: 0.85 },
  ],
  wallItems: [
    { kind: 'whiteboard', wall: 'back', at: -2.8, y: 1.5, width: 2.1, height: 1.05 },
    { kind: 'door', wall: 'back', at: 1.45, y: 0, width: 1.0, height: 2.1 },
    { kind: 'clock', wall: 'left', at: 0.55, y: 2.35 },
    { kind: 'pinboard', wall: 'left', at: 0.55, y: 1.45, width: 0.9, height: 0.62 },
    { kind: 'wallShelf', wall: 'back', at: 5.05, y: 1.7, width: 1.1 },
    { kind: 'frame', wall: 'back', at: 4.05, y: 2.25, width: 0.4, height: 0.5, variant: 0 },
    { kind: 'fairyLights', wall: 'back', at: 4.7, y: 2.65, width: 3.6 },
  ],
  spots: [
    // 책상이 모자랄 때: 화이트보드 앞에 서서 일한다.
    { kind: 'desk', name: 'board-a', at: [-3.55, -3.45], facing: 150 },
    { kind: 'desk', name: 'board-b', at: [-1.95, -3.45], facing: 160 },
    // 한가할 때 떠 있는 자리: 탁자 둘레와 커피 바 앞.
    { kind: 'lounge', name: 'idle-a', at: [3.75, -0.1], facing: 60 },
    { kind: 'lounge', name: 'idle-b', at: [5.75, -0.1], facing: -20 },
    { kind: 'lounge', name: 'idle-c', at: [3.85, 3.2], facing: 30 },
    { kind: 'lounge', name: 'idle-d', at: [5.05, 3.35], facing: 10 },
    { kind: 'lounge', name: 'idle-e', at: [4.6, -2.75], facing: 25 },
    { kind: 'lounge', name: 'idle-f', at: [5.6, -2.75], facing: 0 },
    { kind: 'lounge', name: 'idle-g', at: [2.35, -2.65], facing: 45 },
    { kind: 'lounge', name: 'idle-h', at: [6.45, -0.35], facing: -30 },
    { kind: 'lounge', name: 'idle-i', at: [2.45, 1.75], facing: 60 },
    { kind: 'lounge', name: 'idle-j', at: [6.2, 3.45], facing: -20 },
    // 소파와 방석이 차면 러그 위 바닥에서 쉰다(탁자 앞).
    { kind: 'rest', name: 'floor-a', at: [4.3, 2.05], facing: 15, seat: { height: 0.04 } },
    { kind: 'rest', name: 'floor-b', at: [6.2, 1.3], facing: -25, seat: { height: 0.04 } },
    { kind: 'rest', name: 'floor-c', at: [2.3, 3.3], facing: 40, seat: { height: 0.04 } },
  ],
  entry: [1.45, -3.25],
  readAtDesk: true,
};
