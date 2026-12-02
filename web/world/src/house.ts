// 우리 집 배치. 실제 평면도를 따라 방을 나눴다(발코니는 뺐고, 바깥 윤곽은 네모로 맞췄다).
//
//            ┌────────┬──────────────┬──────┬──────┐
//            │        │ 주방 / 식당   │ 욕실 │드레스룸│
//     ┌──────┤ 놀이방  │              │      │      │
//  ┌──┤ 현관 │(알파룸) │              ├──────┴──────┤
//  │욕│      └────────┤              │             │
//  │실├───────────────┘              │    안방      │
//  │  │   복도                거실    │             │
//  ├──┴─────┬────────┤               │             │
//  │ 작업방  │ 작은방 │               │             │
//  └────────┴────────┴───────────────┴─────────────┘
//
// 좌표는 scene-data.ts 의 설명과 같다: 그림의 오른쪽이 +x, 아래쪽이 +z. 카메라는 오른쪽 아래에서 본다.

import type { SceneDef } from './scene-data';

// 방 사이 벽의 높이. 낮게 잘라서 방 안이 다 보이게 한다.
const LOW = 0.72;

export const HOUSE: SceneDef = {
  room: {
    width: 15,
    depth: 7.6,
    wallHeight: 2.8,
    wallThickness: 0.24,
    windows: [
      // 작업방 창(해가 든다).
      { wall: 'left', at: 2.75, width: 1.5, bottom: 1.15, top: 2.3, sun: true },
      // 놀이방, 주방, 안방 욕실.
      { wall: 'back', at: -1.95, width: 1.5, bottom: 1.2, top: 2.3, sun: false },
      { wall: 'back', at: 1.3, width: 1.9, bottom: 1.35, top: 2.3, sun: false },
      { wall: 'back', at: 4.5, width: 0.8, bottom: 1.5, top: 2.2, sun: false },
    ],
    partitions: [
      // 복도 끝 욕실과 그 위 다용도실.
      { from: [-7.5, -1.5], to: [-5.5, -1.5], height: LOW },
      { from: [-5.5, -3.8], to: [-5.5, -0.2], height: LOW },
      { from: [-5.5, 0.7], to: [-5.5, 1.05], height: LOW },
      // 현관과 복도 사이(가운데가 트여 있다), 현관과 놀이방 사이.
      { from: [-5.5, -0.4], to: [-4.9, -0.4], height: LOW },
      { from: [-3.9, -0.4], to: [-3.3, -0.4], height: LOW },
      { from: [-3.3, -3.8], to: [-3.3, -0.4], height: LOW },
      // 놀이방: 아래 벽(오른쪽 끝에 문)과 주방 쪽 벽.
      { from: [-3.3, -0.4], to: [-1.6, -0.4], height: LOW },
      { from: [-0.6, -3.8], to: [-0.6, -0.4], height: LOW },
      // 복도 아래 벽: 작업방 문, 작은방 문.
      { from: [-7.5, 1.05], to: [-5.3, 1.05], height: LOW },
      { from: [-4.3, 1.05], to: [-2.9, 1.05], height: LOW },
      { from: [-1.9, 1.05], to: [-1.2, 1.05], height: LOW },
      // 작업방과 작은방 사이, 작은방과 거실 사이.
      { from: [-4.2, 1.05], to: [-4.2, 3.8], height: LOW },
      { from: [-1.2, 1.05], to: [-1.2, 3.8], height: LOW },
      // 거실·주방과 오른쪽 방들 사이(안방 문).
      { from: [3.6, -3.8], to: [3.6, -0.2], height: LOW },
      { from: [3.6, 0.7], to: [3.6, 3.8], height: LOW },
      // 안방 위 벽(욕실 문, 드레스룸 문)과 둘 사이.
      { from: [3.6, -0.4], to: [4.1, -0.4], height: LOW },
      { from: [5.1, -0.4], to: [5.8, -0.4], height: LOW },
      { from: [6.8, -0.4], to: [7.5, -0.4], height: LOW },
      { from: [5.4, -3.8], to: [5.4, -0.4], height: LOW },
    ],
    floors: [
      { rect: [-7.5, -1.5, -5.5, 1.05], kind: 'bath' },
      { rect: [-7.5, -3.8, -5.5, -1.5], kind: 'tile' },
      { rect: [-5.5, -3.8, -3.3, -0.4], kind: 'tile' },
      { rect: [3.6, -3.8, 5.4, -0.4], kind: 'bath' },
      { rect: [-3.3, -3.8, -0.6, -0.4], kind: 'room' },
      { rect: [-7.5, 1.05, -4.2, 3.8], kind: 'room' },
      { rect: [-4.2, 1.05, -1.2, 3.8], kind: 'room' },
      { rect: [3.6, -0.4, 7.5, 3.8], kind: 'room' },
      { rect: [5.4, -3.8, 7.5, -0.4], kind: 'room' },
    ],
  },
  furniture: [
    // ---------- 주방 / 식당 ----------
    { id: 'counter-sink', kind: 'counter', at: [1.15, -3.47], size: [3.1, 0.62], variant: 1 },
    { id: 'counter-stove', kind: 'counter', at: [-0.27, -2.05], rot: 90, size: [2.2, 0.62], variant: 2 },
    { id: 'fridge', kind: 'fridge', at: [3.14, -3.4] },
    // 조리대: 거실 쪽을 보고 서서 일한다(얼굴이 보인다).
    { id: 'island', kind: 'counter', at: [0.95, -2.0], size: [1.4, 0.8], variant: 3 },
    { id: 'dining', kind: 'diningTable', at: [2.72, -0.85] },
    // 냉장고 옆 구석의 화분.
    { id: 'kitchen-plant', kind: 'plant', at: [3.32, -2.55], variant: 2, scale: 0.8 },

    // ---------- 거실 ----------
    { id: 'living-rug', kind: 'rug', at: [1.45, 2.35], size: [3.9, 2.3], color: 0x5fa39b },
    { id: 'sofa', kind: 'sofa', at: [1.5, 0.72] },
    { id: 'coffee-table', kind: 'coffeeTable', at: [1.5, 2.25] },
    // TV 는 옆벽 앞에 둔다. 소파에 앉은 얼굴과 TV 화면이 둘 다 보이게 하려면 마주 놓을 수 없다.
    { id: 'tv', kind: 'tv', at: [-0.92, 2.45], rot: 90 },
    // 안방 문 앞을 막지 않게 소파 끝 옆에 둔다.
    { id: 'living-lamp', kind: 'floorLamp', at: [3.3, 1.6] },
    { id: 'living-plant', kind: 'plant', at: [3.2, 3.45], variant: 1, scale: 1.1 },
    { id: 'cat', kind: 'cat', at: [2.95, 3.1], rot: 35 },
    // TV 옆 구석의 키 큰 화분.
    { id: 'tv-plant', kind: 'plant', at: [-0.88, 3.5], variant: 0, scale: 0.95 },

    // ---------- 안방 ----------
    { id: 'master-rug', kind: 'rug', at: [6.3, 2.3], size: [1.5, 2.2], color: 0xe6b9a0 },
    { id: 'master-bed', kind: 'bed', at: [4.75, 2.3], rot: 90, size: [1.75, 2.1], color: 0x8fb3d9, variant: 1 },
    { id: 'master-stand', kind: 'sideTable', at: [3.95, 0.98] },
    { id: 'master-plant', kind: 'plant', at: [7.1, 0.1], variant: 0, scale: 0.9 },

    // ---------- 안방 욕실, 드레스룸 ----------
    { id: 'ensuite-toilet', kind: 'toilet', at: [4.05, -3.38] },
    { id: 'ensuite-basin', kind: 'washbasin', at: [4.95, -3.5] },
    { id: 'ensuite-tub', kind: 'bathtub', at: [4.5, -1.2], size: [1.5, 0.75] },
    { id: 'dress-a', kind: 'wardrobe', at: [6.45, -3.48], size: [1.8, 0.56] },
    { id: 'dress-mat', kind: 'doormat', at: [6.45, -1.7], size: [1.3, 0.8] },

    // ---------- 놀이방(알파룸) ----------
    { id: 'play-mat', kind: 'playMat', at: [-1.95, -2.0], size: [2.1, 2.1] },
    { id: 'play-table', kind: 'lowTable', at: [-1.75, -1.85] },
    { id: 'toy-box', kind: 'toyBox', at: [-2.95, -3.42] },
    { id: 'toy-shelf', kind: 'bookshelf', at: [-1.35, -3.6], variant: 1 },
    { id: 'play-beanbag', kind: 'beanbag', at: [-2.8, -1.1], color: 0xe9b44c },

    // ---------- 현관, 다용도실, 복도 끝 욕실 ----------
    { id: 'entry-mat', kind: 'doormat', at: [-4.4, -3.2], size: [1.3, 0.7] },
    { id: 'shoe-rack', kind: 'shoeRack', at: [-5.2, -2.3], rot: 90 },
    { id: 'entry-plant', kind: 'plant', at: [-3.65, -3.45], variant: 2, scale: 0.85 },
    { id: 'washer', kind: 'washer', at: [-7.1, -3.42] },
    { id: 'bath-tub', kind: 'bathtub', at: [-6.5, -1.08], size: [1.6, 0.72] },
    { id: 'bath-toilet', kind: 'toilet', at: [-7.12, 0.55], rot: 90 },
    { id: 'bath-basin', kind: 'washbasin', at: [-7.22, -0.35], rot: 90 },
    { id: 'hall-runner', kind: 'doormat', at: [-3.3, 0.33], size: [3.4, 0.8] },

    // ---------- 큰누나 작업방 ----------
    { id: 'study-rug', kind: 'rug', at: [-5.6, 2.7], size: [1.9, 1.5], color: 0xd98a72 },
    { id: 'study-desk', kind: 'desk', at: [-6.55, 3.0], rot: 180, style: 'faceRoom', device: 'monitor', variant: 0 },
    { id: 'study-shelf', kind: 'bookshelf', at: [-7.25, 1.75], rot: 90, variant: 0 },
    { id: 'study-plant', kind: 'plant', at: [-4.6, 3.45], variant: 0, scale: 0.85 },

    // ---------- 작은방 ----------
    { id: 'small-bed', kind: 'bed', at: [-3.1, 2.75], rot: 90, size: [1.2, 2.0], color: 0xe9b44c },
    { id: 'small-wardrobe', kind: 'wardrobe', at: [-1.52, 1.75], rot: -90, size: [1.1, 0.5] },
    // 작은방: 침대 옆 협탁과 바닥 깔개, 창 없는 구석의 화분.
    { id: 'small-rug', kind: 'rug', at: [-2.05, 3.0], size: [1.0, 1.3], color: 0xb7c98f },
    { id: 'small-stand', kind: 'sideTable', at: [-3.8, 1.42] },
    { id: 'small-plant', kind: 'plant', at: [-1.55, 3.45], variant: 1, scale: 0.75 },
  ],
  wallItems: [
    { kind: 'frame', wall: 'back', at: -2.95, y: 2.0, width: 0.5, height: 0.62, variant: 2 },
    { kind: 'fairyLights', wall: 'back', at: -1.95, y: 2.62, width: 2.3 },
    { kind: 'clock', wall: 'back', at: 2.55, y: 2.45 },
    { kind: 'frame', wall: 'left', at: 1.55, y: 1.95, width: 0.4, height: 0.5, variant: 0 },
    { kind: 'frame', wall: 'back', at: -4.4, y: 1.9, width: 0.44, height: 0.44, variant: 1 },
    // 다용도실 세탁기 위 선반, 주방 가스레인지 위 선반.
    { kind: 'wallShelf', wall: 'back', at: -6.35, y: 1.75, width: 0.9 },
    { kind: 'wallShelf', wall: 'back', at: -0.05, y: 1.8, width: 0.6 },
  ],
  spots: [
    // 거실 러그 위에 앉아 쉬는 자리(TV 쪽을 비스듬히 본다).
    { kind: 'rest', name: 'floor-a', at: [0.35, 2.05], facing: -50, seat: { height: 0.04 } },
    { kind: 'rest', name: 'floor-b', at: [0.75, 3.05], facing: -40, seat: { height: 0.04 } },
    { kind: 'rest', name: 'floor-c', at: [2.3, 3.2], facing: -55, seat: { height: 0.04 } },
    { kind: 'rest', name: 'floor-d', at: [2.75, 2.05], facing: -60, seat: { height: 0.04 } },
  ],
  places: {
    // 특정 구성원 id 에 묶지 않는다. 들어온 순서대로 아래 자리를 쓴다(일하는 자리[i] ↔ 쉬는 자리[i]).
    byId: {},
    // 부엌 아일랜드, 공부 책상, 소파(휴대폰으로 일함), 놀이 탁자 둘, 안방 침대 둘, 그다음 소파 끝자리와 식탁.
    guestWork: ['island:0', 'study-desk:0', 'sofa:2', 'play-table:0', 'play-table:1', 'master-bed:0', 'master-bed:1', 'sofa:3', 'dining:0', 'dining:1'],
    guestRest: ['sofa:0', 'sofa:1', 'sofa:2', 'floor-a', 'floor-b', 'floor-c', 'floor-d', 'sofa:3', 'dining:0', 'dining:1'],
  },
};
