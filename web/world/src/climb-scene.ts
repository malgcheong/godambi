// 클라이밍장(볼더링) 배치. 일하는 구성원은 뒤 벽의 볼더링 벽 앞 매트 위에 서서 오를 길을 보고,
// 자리가 모자라면 왼쪽 벽의 행보드 앞에 선다. 쉬는 구성원은 오른쪽 긴 의자와 바닥에서 쉬고, 한가한 구성원도 그 둘레에서 기다린다. `?layout=climb` 으로 본다.
//
//   뒤 벽:  [슬랩 | 직벽 | 오버행 | 루프] · 신발장 · [출입문]
//          ┌──────────────────────────────────────┬──────────────┐
//          │ ▓▓▓▓▓▓▓▓▓▓▓ 낙하 매트 ▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓    │  긴 의자       │
//   왼     │                                       │              │
//   벽     │ 행보드 A        (초크 통)               │  긴 의자       │
//          │ 행보드 B                               │  쉬는 매트     │
//          └──────────────────────────────────────┴──────────────┘
//
// 좌표는 scene-data.ts 의 설명과 같다: 오른쪽이 +x, 아래(카메라 쪽)가 +z.
// 천장이 높다(다른 방은 2.8m, 여기는 4.7m). 볼더링 벽은 판마다 한 사람(넷), 행보드 둘. 여섯이 넘으면 매트 앞 바닥에 선다.

import { WALL_HEIGHT } from './climb-walls';
import { CLIMB_WALL, CRASH_MAT_H } from './furniture-climb';
import type { SceneDef } from './scene-data';

const WALL_X = -2.8;
const WALL_W = 8;
// 볼더링 벽 높이. 천장을 높게 잡아 벽이 위로 길게 보이게 한다.
const WALL_H = WALL_HEIGHT;
// 낙하 매트: 오버행·루프 끝(벽에서 2.2m)에서 뛰어내려도 매트 위에 떨어지게 3.4m 까지 깐다.
const MAT: [number, number, number, number] = [WALL_X - WALL_W / 2 + 0.05, -4.5 + CLIMB_WALL.depth - 0.05, WALL_X + WALL_W / 2 + 0.2, -4.5 + 3.4];

export const CLIMB_SCENE: SceneDef = {
  room: {
    width: 14,
    depth: 9,
    wallHeight: WALL_H + 0.3,
    wallThickness: 0.24,
    // 실내 암장이라 창이 없다. 창이 있던 왼쪽 벽 자리에는 화이트보드를 건다.
    windows: [],
    pads: [{ rect: MAT, height: CRASH_MAT_H }],
    // 밤: 암벽을 앞에서 비추는 등 셋(가운데만 그림자), 쉬는 쪽 따뜻한 등.
    lights: [
      { kind: 'spot', at: [-4.3, 2.6], y: 4.6, target: [-4.6, -4.3], targetY: 2.0, angle: 0.8, penumbra: 1, color: 0xfff3e2, night: 12, distance: 11 },
      { kind: 'spot', at: [-2.6, 2.8], y: 4.8, target: [-2.6, -4.3], targetY: 2.0, angle: 0.8, penumbra: 1, color: 0xfff3e2, night: 13, distance: 11, shadow: true },
      { kind: 'spot', at: [-0.2, 2.6], y: 4.6, target: [-0.2, -4.3], targetY: 2.0, angle: 0.8, penumbra: 1, color: 0xfff3e2, night: 12, distance: 11 },
      { kind: 'spot', at: [4.4, 1.8], y: 4.2, target: [4.4, 0.8], angle: 1.3, penumbra: 1, color: 0xffc98a, night: 7.8, distance: 11 },
    ],
  },
  furniture: [
    // ---------- 벽(앞 번호부터 찬다) ----------
    { id: 'boulder', kind: 'climbWall', at: [WALL_X, -4.5], size: [WALL_W, WALL_H] },
    { id: 'hang-a', kind: 'hangboard', at: [-7, 1.2], rot: 90, color: 0x66b383 },
    { id: 'hang-b', kind: 'hangboard', at: [-7, 2.9], rot: 90, color: 0xe9b44c },
    { id: 'crash', kind: 'crashMat', at: [(MAT[0] + MAT[2]) / 2, (MAT[1] + MAT[3]) / 2], size: [MAT[2] - MAT[0], MAT[3] - MAT[1]] },

    // ---------- 바닥 소품 ----------
    { id: 'chalk-a', kind: 'chalkBucket', at: [-3.2, -0.6], color: 0xea8a78 },
    { id: 'chalk-b', kind: 'chalkBucket', at: [0.2, -0.6], color: 0x5b86c9 },
    { id: 'brushes', kind: 'brushCup', at: [-5.6, -0.65] },

    // ---------- 뒤 벽 오른쪽 ----------
    { id: 'shoes', kind: 'shoeShelf', at: [2.75, -4.28], size: [1.5, 0.38] },
    { id: 'cooler-plant', kind: 'plant', at: [3.95, -4.05], variant: 0, scale: 0.9 },
    { id: 'entry-mat', kind: 'doormat', at: [5.2, -4.05], size: [1.2, 0.7] },
    { id: 'corner-plant', kind: 'plant', at: [6.55, -4.0], variant: 1, scale: 1.0 },

    // ---------- 쉬는 곳(오른쪽) ----------
    { id: 'bench-a', kind: 'bench', at: [5.2, -1.8] },
    { id: 'bench-b', kind: 'bench', at: [5.2, 0.6] },
    { id: 'rest-mat', kind: 'gymMat', at: [5.0, 2.85], size: [3.0, 2.2], color: 0xcfd9cc },
    { id: 'ball', kind: 'gymBall', at: [6.45, 3.9], color: 0xe9b44c, scale: 0.85 },

    // ---------- 앞쪽 ----------
    { id: 'front-plant', kind: 'plant', at: [-6.5, 4.0], variant: 2, scale: 0.9 },
    { id: 'mid-plant', kind: 'plant', at: [2.8, 4.0], variant: 1, scale: 0.85 },
  ],
  wallItems: [
    { kind: 'clock', wall: 'back', at: 3.95, y: 2.3 },
    { kind: 'sconce', wall: 'back', at: 2.6, y: 2.2 },
    { kind: 'sconce', wall: 'left', at: 1.2, y: 2.2 },
    { kind: 'door', wall: 'back', at: 5.2, y: 0, width: 1.0, height: 2.1 },
    { kind: 'whiteboard', wall: 'left', at: -1.6, y: 1.65, width: 1.6, height: 1.0 },
    { kind: 'frame', wall: 'left', at: 4.0, y: 1.9, width: 0.5, height: 0.62, variant: 1 },
  ],
  spots: [
    // 벽 자리가 모자랄 때: 매트 앞 바닥에서 벽을 올려다본다.
    { kind: 'desk', name: 'watch-a', at: [-4.6, -0.3], facing: 180 },
    { kind: 'desk', name: 'watch-b', at: [-1.2, -0.3], facing: 180 },
    // 한가할 때(일을 끝내고 기다릴 때): 벽에서 떨어진 오른쪽 쉬는 곳에 서 있다.
    // 긴 의자·매트 자리와 출입문 길은 비워 둔다.
    { kind: 'lounge', name: 'floor-a', at: [3.7, -2.6], facing: 40 },
    { kind: 'lounge', name: 'floor-b', at: [3.6, -0.5], facing: 50 },
    { kind: 'lounge', name: 'floor-c', at: [6.5, -0.5], facing: -30 },
    { kind: 'lounge', name: 'floor-d', at: [3.6, 1.5], facing: 40 },
    { kind: 'lounge', name: 'floor-e', at: [6.6, 1.5], facing: -40 },
    { kind: 'lounge', name: 'floor-f', at: [6.4, -2.7], facing: -30 },
    // 긴 의자가 차면 쉬는 매트 바닥에 앉는다.
    { kind: 'rest', name: 'mat-a', at: [4.3, 3.3], facing: 30, seat: { height: 0.04 } },
    { kind: 'rest', name: 'mat-b', at: [5.9, 2.6], facing: 10, seat: { height: 0.04 } },
  ],
  entry: [5.2, -3.9],
  readAtDesk: true,
};
