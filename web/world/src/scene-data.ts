// 방 설명서. 여기 적힌 숫자만 바꾸면 실제 집 구조로 갈아 끼울 수 있다.
//
// 좌표: 방 한가운데가 (0, 0). x 는 오른쪽 뒤 벽을 따라, z 는 왼쪽 뒤 벽을 따라 간다(단위는 대략 미터).
// 카메라는 +x, +z 쪽 위에서 내려다보므로 x = -width/2 인 벽이 「왼쪽 뒤 벽」, z = -depth/2 인 벽이 「오른쪽 뒤 벽」이다.
// 각도는 도 단위이고 0 은 +z(카메라 왼쪽 앞), 90 은 +x(카메라 오른쪽 앞)를 본다.

export type WallName = 'left' | 'back';
export type SpotKind = 'desk' | 'rest' | 'lounge' | 'shelf';

export interface WindowDef {
  wall: WallName;
  // 벽을 따라 잰 창 가운데 위치(left 벽이면 z, back 벽이면 x).
  at: number;
  width: number;
  bottom: number;
  top: number;
  // 낮에 햇살이 들어오는 창인가. 해는 한쪽 벽으로만 든다(해가 드는 첫 창의 벽).
  sun: boolean;
  // 창 모양. 없으면 나무 창틀에 커튼(집). 'ribbed' 창이 난 벽은 창턱 높이부터 위쪽 전체가 방 안으로 둥글게 휘고, 창은 그 곡면에 난 흰 창살 유리가 된다(수영장).
  // 'steel' 은 곧은 벽에 난 검은 철 틀의 큰 창이다(헬스장).
  // 'interior' 는 바깥이 아니라 옆방이 들여다보이는 창이다. 벽에 구멍만 내고 틀·유리·방은 가구가 그린다.
  style?: 'ribbed' | 'steel' | 'interior';
}

// 방 안을 나누는 낮은 벽 한 토막. 가로나 세로로만 놓는다. 토막 사이의 빈 곳이 문이다.
export interface PartitionDef {
  from: [number, number];
  to: [number, number];
  height?: number;
}

// 나무 바닥 위에 덧까는 바닥(방마다 다른 바닥재).
export interface FloorDef {
  // [minX, minZ, maxX, maxZ]
  rect: [number, number, number, number];
  // 'rubber' 는 헬스장의 고무 바닥이다.
  kind: 'tile' | 'bath' | 'room' | 'rubber';
}

export interface RoomDef {
  width: number;
  depth: number;
  wallHeight: number;
  wallThickness: number;
  windows: WindowDef[];
  // 은은한 해: 해를 약하게 쓰고 바탕 빛을 조금 낮춘다. 바닥이 밝은 타일인 방에서 빛 조각이 보이게 할 때 쓴다.
  softSun?: boolean;
  partitions?: PartitionDef[];
  floors?: FloorDef[];
  // 바닥을 파서 만든 수영장. 있으면 바닥 전체가 타일이 된다.
  pool?: PoolDef;
  // 발이 올라서는 두꺼운 깔개(낙하 매트, 역도 단). 그 위에 있는 구성원은 그 높이만큼 올라서 그린다.
  // 그림은 가구가 그리고(같은 네모와 높이로), 여기에는 높이만 적는다.
  pads?: PadDef[];
  // 밤에 켜지는 천장 쪽 등. 지붕이 없어 등 자체는 그리지 않고 빛만 둔다(사무실 스탠드처럼 실내등 정도를 따른다).
  lights?: RoomLightDef[];
}

export interface RoomLightDef {
  // spot: 아래로 비추는 등(target 쪽), point: 둘레를 고르게 밝히는 등.
  kind: 'spot' | 'point';
  // 등의 자리 [x, z]와 높이.
  at: [number, number];
  y: number;
  color: number;
  // 밤(실내등이 다 켜졌을 때)의 밝기.
  night: number;
  distance: number;
  // spot 만: 비추는 곳 [x, z](바닥), 퍼지는 각(라디안), 가장자리 흐림.
  target?: [number, number];
  // 비추는 곳의 높이(벽을 비출 때). 없으면 바닥.
  targetY?: number;
  angle?: number;
  penumbra?: number;
  // 그림자를 만드는가. 방마다 하나만 쓴다(휴대폰에서 느려진다).
  shadow?: boolean;
}

export interface PadDef {
  // [minX, minZ, maxX, maxZ]
  rect: [number, number, number, number];
  height: number;
}

// 수영장: 바닥에 판 네모난 물웅덩이. 레인은 x 방향으로 길게 놓인다.
export interface PoolDef {
  // [minX, minZ, maxX, maxZ]
  rect: [number, number, number, number];
  depth: number;
  lanes: number;
  // 레인 하나의 너비. 뒤쪽(z 가 작은 쪽)부터 레인을 놓고, 남는 앞쪽은 레인 없이 노는 물이다. 없으면 전체를 레인으로 나눈다.
  laneWidth?: number;
}

// 집 배치에만 쓰는 가구(furniture-home.ts).
export type HomeFurnitureKind =
  | 'tv'
  | 'bed'
  | 'counter'
  | 'fridge'
  | 'diningTable'
  | 'toilet'
  | 'bathtub'
  | 'washbasin'
  | 'wardrobe'
  | 'playMat'
  | 'toyBox'
  | 'lowTable'
  | 'shoeRack'
  | 'washer';

// 사무실 배치에만 쓰는 가구(furniture-office.ts).
export type OfficeFurnitureKind = 'officeDesk' | 'pouf' | 'coffeeBar' | 'cabinet';

// 수영장 배치에만 쓰는 것(furniture-pool.ts).
export type PoolFurnitureKind = 'swimLane' | 'swimLaneFar' | 'hotTub' | 'poolLadder' | 'boardRack' | 'bench' | 'cafeLoft' | 'sunbed';

// 헬스장 배치에만 쓰는 것(furniture-gym.ts).
export type GymFurnitureKind =
  | 'inclineBench'
  | 'liftPlatform'
  | 'treadmill'
  | 'punchBag'
  | 'curlMat'
  | 'dumbbellRack'
  | 'plateTree'
  | 'gymMirror'
  | 'gymMat'
  | 'yogaMat'
  | 'waterCooler'
  | 'kettlebells'
  | 'gymBall';

// 클라이밍장 배치에만 쓰는 것(furniture-climb.ts).
export type ClimbFurnitureKind = 'climbWall' | 'crashMat' | 'chalkBucket' | 'shoeShelf' | 'hangboard' | 'brushCup';

export type FurnitureKind = BaseFurnitureKind | HomeFurnitureKind | OfficeFurnitureKind | PoolFurnitureKind | GymFurnitureKind | ClimbFurnitureKind;

export type BaseFurnitureKind =
  | 'desk'
  | 'sofa'
  | 'bookshelf'
  | 'coffeeTable'
  | 'rug'
  | 'plant'
  | 'floorLamp'
  | 'cat'
  | 'beanbag'
  | 'sideTable'
  | 'doormat';

export interface FurnitureDef {
  id: string;
  kind: FurnitureKind;
  at: [number, number];
  rot?: number;
  // 종류마다 뜻이 다른 선택값.
  device?: 'monitor' | 'laptop';
  // 책상 놓는 법. 'backToRoom' 은 벽을 보고 앉고(화면 정면, 뒷모습), 'faceRoom' 은 방을 보고 앉는다(얼굴이 보이고 화면은 책상 끝에 비스듬히).
  style?: 'backToRoom' | 'faceRoom';
  variant?: number;
  size?: [number, number];
  color?: number;
  scale?: number;
}

// sconce: 밤에 켜지는 벽등(체육관 방들).
export type WallItemKind = 'frame' | 'clock' | 'fairyLights' | 'wallShelf' | 'sconce' | OfficeWallItemKind;
// 사무실 벽에 거는 것(furniture-office.ts). 문은 `y` 가 문 아래끝(바닥)이다.
export type OfficeWallItemKind = 'whiteboard' | 'door' | 'pinboard';

export interface WallItemDef {
  kind: WallItemKind;
  wall: WallName;
  at: number;
  y: number;
  width?: number;
  height?: number;
  variant?: number;
}

// 가구에 딸리지 않은 자리(예: 러그 위에 서 있는 곳).
export interface FreeSpotDef {
  kind: SpotKind;
  at: [number, number];
  facing: number;
  // 자리 배정표에서 가리킬 이름.
  name?: string;
  // 그 자리에 앉는다면 엉덩이 높이(바닥에 앉으면 0 에 가깝다).
  seat?: { height: number };
}

// 누가 어디서 일하고 어디서 쉬는가. 자리 이름은 「가구 id:번호」 또는 따로 붙인 이름이다.
export interface PlacesDef {
  byId: Record<string, { work: string; rest: string }>;
  // 표에 없는 구성원이 순서대로 쓰는 자리.
  guestWork: string[];
  guestRest: string[];
}

export interface SceneDef {
  room: RoomDef;
  furniture: FurnitureDef[];
  wallItems: WallItemDef[];
  spots: FreeSpotDef[];
  // 없으면 구성원 순서대로 자리를 나눈다(방 하나짜리 배치).
  places?: PlacesDef;
  // 출입문 앞 한 점. 있으면 처음 화면이 뜬 뒤에 새로 생긴 구성원은 여기서 걸어 들어온다.
  entry?: [number, number];
  // 읽기 툴을 쓸 때도 책장으로 가지 않고 자기 책상에서 읽는다.
  readAtDesk?: boolean;
  // 꾸미기에서 고른 색. 없으면 기본 색.
  style?: RoomStyle;
}

export interface RoomStyle {
  // 나무 바닥에 곱해 입히는 색(흰색이면 원래 나뭇결 그대로).
  floor?: number;
  wall?: number;
}

// 예전 배치: 왼쪽 벽을 따라 책상 넷, 모두 벽을 보고 앉는다(일할 때 뒷모습만 보인다). `?layout=backs` 로 볼 수 있다.
export const HOME_BACKS: SceneDef = {
  room: {
    width: 8.6,
    depth: 6.9,
    wallHeight: 3.0,
    wallThickness: 0.24,
    windows: [
      { wall: 'left', at: -1.5, width: 2.15, bottom: 1.22, top: 2.48, sun: true },
      { wall: 'left', at: 1.6, width: 2.15, bottom: 1.22, top: 2.48, sun: true },
      { wall: 'back', at: 2.55, width: 2.2, bottom: 1.4, top: 2.48, sun: false },
    ],
  },
  furniture: [
    // 일하는 곳: 구성원 번호 순서대로 자기 책상.
    { id: 'desk-0', kind: 'desk', at: [-3.88, -2.27], rot: 90, device: 'monitor', variant: 0 },
    { id: 'desk-1', kind: 'desk', at: [-3.88, -0.72], rot: 90, device: 'laptop', variant: 1 },
    { id: 'desk-2', kind: 'desk', at: [-3.88, 0.83], rot: 90, device: 'monitor', variant: 2 },
    { id: 'desk-3', kind: 'desk', at: [-3.88, 2.38], rot: 90, device: 'laptop', variant: 3 },

    // 쉬는 곳.
    { id: 'rug', kind: 'rug', at: [2.3, -0.75], size: [3.8, 2.7], color: 0x5fa39b },
    { id: 'sofa', kind: 'sofa', at: [2.55, -2.93] },
    { id: 'coffee-table', kind: 'coffeeTable', at: [2.35, -0.75] },
    { id: 'shelf-a', kind: 'bookshelf', at: [-1.75, -3.25], variant: 0 },
    { id: 'shelf-b', kind: 'bookshelf', at: [-0.47, -3.25], variant: 1 },
    { id: 'floor-lamp', kind: 'floorLamp', at: [0.5, -3.08] },

    // 살아 있는 느낌을 주는 것들.
    { id: 'plant-corner', kind: 'plant', at: [-3.95, -3.12], variant: 0, scale: 1.05 },
    { id: 'plant-front', kind: 'plant', at: [3.7, 2.85], variant: 1, scale: 1.1 },
    { id: 'plant-mid', kind: 'plant', at: [-2.75, -3.15], variant: 2, scale: 0.85 },
    { id: 'beanbag', kind: 'beanbag', at: [0.25, 2.0], color: 0xe9b44c },
    { id: 'side-table', kind: 'sideTable', at: [1.15, 2.6] },
    { id: 'cat', kind: 'cat', at: [3.65, 1.25], rot: 35 },
    { id: 'doormat', kind: 'doormat', at: [-1.5, 3.02], size: [1.3, 0.7] },
  ],
  wallItems: [
    { kind: 'frame', wall: 'back', at: -3.5, y: 2.05, width: 0.5, height: 0.62, variant: 2 },
    { kind: 'frame', wall: 'back', at: -2.86, y: 2.2, width: 0.44, height: 0.44, variant: 1 },
    { kind: 'frame', wall: 'left', at: 0.05, y: 2.0, width: 0.4, height: 0.5, variant: 0 },
    { kind: 'clock', wall: 'back', at: 0.5, y: 2.45 },
    { kind: 'fairyLights', wall: 'back', at: 2.55, y: 2.8, width: 3.4 },
  ],
  spots: [
    // 한가할 때 러그 위에서 서성이는 자리.
    { kind: 'lounge', at: [1.05, -0.6], facing: 75 },
    { kind: 'lounge', at: [1.5, -1.72], facing: 40 },
    { kind: 'lounge', at: [2.8, -1.95], facing: 8 },
    { kind: 'lounge', at: [3.8, -0.45], facing: -20 },
  ],
};

// 기본 배치: 일곱 자리.
// 왼쪽 벽을 따라 책상 넷, 그 옆줄에 책상 셋(구성원 순서대로). 모두 카메라 왼쪽 앞을 보고 앉아 일하는 얼굴이 보인다.
// 소파에 네 자리, 빈백 둘레 바닥에 세 자리(뒤 순서의 아이들이 앉아 존다).
export const HOME: SceneDef = {
  room: {
    width: 10.6,
    depth: 6.9,
    wallHeight: 3.0,
    wallThickness: 0.24,
    windows: [
      { wall: 'left', at: -1.5, width: 2.15, bottom: 1.22, top: 2.48, sun: true },
      { wall: 'left', at: 1.6, width: 2.15, bottom: 1.22, top: 2.48, sun: true },
      { wall: 'back', at: 3.55, width: 2.2, bottom: 1.4, top: 2.48, sun: false },
    ],
  },
  furniture: [
    // 일하는 곳: 구성원 번호 순서대로 자기 책상.
    { id: 'desk-0', kind: 'desk', at: [-4.6, -2.15], rot: 180, style: 'faceRoom', device: 'monitor', variant: 0 },
    { id: 'desk-1', kind: 'desk', at: [-4.6, -0.5], rot: 180, style: 'faceRoom', device: 'laptop', variant: 1 },
    { id: 'desk-2', kind: 'desk', at: [-4.6, 1.15], rot: 180, style: 'faceRoom', device: 'monitor', variant: 2 },
    { id: 'desk-3', kind: 'desk', at: [-4.6, 2.8], rot: 180, style: 'faceRoom', device: 'laptop', variant: 3 },
    { id: 'desk-4', kind: 'desk', at: [-2.3, -1.3], rot: 180, style: 'faceRoom', device: 'laptop', variant: 4 },
    { id: 'desk-5', kind: 'desk', at: [-2.3, 0.35], rot: 180, style: 'faceRoom', device: 'monitor', variant: 5 },
    { id: 'desk-6', kind: 'desk', at: [-2.3, 2.0], rot: 180, style: 'faceRoom', device: 'laptop', variant: 6 },

    // 쉬는 곳.
    { id: 'rug', kind: 'rug', at: [3.3, -0.75], size: [3.8, 2.7], color: 0x5fa39b },
    { id: 'sofa', kind: 'sofa', at: [3.55, -2.93] },
    { id: 'coffee-table', kind: 'coffeeTable', at: [3.35, -0.75] },
    { id: 'shelf-a', kind: 'bookshelf', at: [-0.75, -3.25], variant: 0 },
    { id: 'shelf-b', kind: 'bookshelf', at: [0.53, -3.25], variant: 1 },
    { id: 'floor-lamp', kind: 'floorLamp', at: [1.5, -3.08] },

    // 살아 있는 느낌을 주는 것들.
    { id: 'plant-corner', kind: 'plant', at: [-5.05, -3.22], variant: 0, scale: 0.95 },
    { id: 'plant-front', kind: 'plant', at: [4.7, 2.85], variant: 1, scale: 1.1 },
    { id: 'plant-mid', kind: 'plant', at: [-0.2, 3.12], variant: 2, scale: 0.85 },
    { id: 'beanbag', kind: 'beanbag', at: [1.3, 2.05], color: 0xe9b44c },
    { id: 'side-table', kind: 'sideTable', at: [2.6, 2.75] },
    { id: 'cat', kind: 'cat', at: [4.65, 1.25], rot: 35 },
    { id: 'doormat', kind: 'doormat', at: [-3.4, 3.02], size: [1.3, 0.7] },
  ],
  wallItems: [
    { kind: 'frame', wall: 'back', at: -4.5, y: 2.05, width: 0.5, height: 0.62, variant: 2 },
    { kind: 'frame', wall: 'back', at: -3.86, y: 2.2, width: 0.44, height: 0.44, variant: 1 },
    { kind: 'frame', wall: 'left', at: 0.05, y: 2.0, width: 0.4, height: 0.5, variant: 0 },
    { kind: 'clock', wall: 'back', at: 1.5, y: 2.45 },
    { kind: 'fairyLights', wall: 'back', at: 3.55, y: 2.8, width: 3.4 },
  ],
  spots: [
    // 한가할 때 러그 위에서 서성이는 자리.
    { kind: 'lounge', at: [2.05, -0.6], facing: 75 },
    { kind: 'lounge', at: [2.5, -1.72], facing: 40 },
    { kind: 'lounge', at: [3.8, -1.95], facing: 8 },
    { kind: 'lounge', at: [4.8, -0.45], facing: -20 },
    { kind: 'lounge', at: [2.3, 0.4], facing: 60 },
    { kind: 'lounge', at: [3.5, 0.5], facing: 20 },
    { kind: 'lounge', at: [4.6, 0.4], facing: -30 },
    // 소파가 차면 빈백 둘레 바닥에서 쉰다.
    { kind: 'rest', at: [0.45, 1.25], facing: 35 },
    { kind: 'rest', at: [2.15, 1.3], facing: -15 },
    { kind: 'rest', at: [0.35, 2.75], facing: 70 },
  ],
};
