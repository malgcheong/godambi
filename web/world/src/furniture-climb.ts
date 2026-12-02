// 클라이밍장에만 있는 것: 볼더링 벽, 낙하 매트, 초크 통, 신발장, 행보드, 솔 꽂이.
// 규칙은 furniture.ts 와 같다: 바닥 한가운데가 원점이고 「앞」은 +z 이다.
// 벽에 붙는 것(climbWall, hangboard)은 원점이 벽면 위에 있고 +z 가 방 안쪽이다.

import * as THREE from 'three';
import type { CatalogEntry, LocalSpot } from './furniture';
import { withGroups } from './furniture';
import { CLIMB_ACT, CRASH_MAT_H, LOW_BAR, WALL_HEIGHT, WALL_PROFILES, standZ } from './climb-walls';
import type { WallKind } from './climb-walls';
import { PAL, cyl, facet, mat, put, rbox, seeded, slab } from './kit';
import type { ClimbFurnitureKind, FurnitureDef } from './scene-data';

const WHITE = mat(PAL.white, { rough: 0.6 });
const WOOD = mat(PAL.woodLight, { rough: 0.8 });
const CHALK = mat(0xf4f1ea, { rough: 1 });
const NONE: LocalSpot[] = [];

// 홀드 색(문제 색). 같은 색끼리 한 문제다.
const HOLD_COLORS = [0xea8a78, 0x5b86c9, 0xe9b44c, 0x66b383, 0x9b87c4, 0xf2b6b0];

// ---------- 볼더링 벽 ----------
// 판 넷을 이어 붙인다: 슬랩 · 직벽 · 오버행 · 루프(climb-walls.ts 의 단면). 판마다 단면을 따라 합판을 꺾어 대고,
// 옆은 합판으로 막고, 꼭대기는 덮개로 덮는다. size 는 [벽 폭, 높이]. 판마다 홀드를 흩뿌린다.
// depth 는 사람 키 높이까지 벽이 차지하는 바닥 띠의 기본 깊이다(낙하 매트가 여기서 시작한다).
export const CLIMB_WALL = { depth: 0.5 };

interface Panel {
  w: number;
  kind: WallKind;
  color: number;
}

// 판 모양을 이 순서로 되풀이한다. 카메라가 오른쪽 앞에서 보므로, 기울기가 옆모습으로만 드러나는 오버행을
// 오른쪽 끝에 둔다(루프는 밑면과 끝이 앞에서도 보인다).
const PATTERN: Array<Omit<Panel, 'w'>> = [
  { kind: 'slab', color: 0xd9cbb2 },
  { kind: 'vertical', color: 0xc7d6dd },
  { kind: 'roof', color: 0xd4d0e4 },
  { kind: 'over', color: 0xe4d3b8 },
];

function panels(width: number, start = 0): Panel[] {
  const count = Math.max(2, Math.round(width / 2));
  return Array.from({ length: count }, (_, i) => ({ ...PATTERN[(start + i) % PATTERN.length], w: width / count }));
}

// 판이 사람 키 높이(1.2m)까지 방 쪽으로 나온 가장 먼 거리. 이 띠는 걸어 다니지 못한다.
function footDepth(kind: WallKind): number {
  const pts = WALL_PROFILES[kind];
  let deepest = CLIMB_WALL.depth;
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]];
    if (a[1] > 1.2) break;
    const r = Math.min(1, (1.2 - a[1]) / Math.max(1e-6, b[1] - a[1]));
    deepest = Math.max(deepest, a[0] + 0.05, a[0] + (b[0] - a[0]) * r + 0.05);
  }
  return deepest;
}

// 판 옆을 막는 합판: 단면 안쪽(벽면까지)을 채운 납작한 판.
function sidePlate(kind: WallKind): THREE.BufferGeometry {
  const pts = WALL_PROFILES[kind];
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  for (const [z, y] of pts) shape.lineTo(z, y);
  shape.lineTo(0, pts[pts.length - 1][1]);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.03, bevelEnabled: false });
  // 모양의 x 를 방 쪽(+z)으로 돌린다. 두께는 -x 쪽으로 난다.
  geo.rotateY(-Math.PI / 2);
  return geo;
}

function buildClimbWall(def: FurnitureDef, g: THREE.Group): void {
  const width = def.size?.[0] ?? 8;
  const random = seeded(4242 + (def.variant ?? 0));
  const dots = mat(0x8a8577, { rough: 1 });
  const side = mat(0xc9b08a, { rough: 0.85 });
  let x = -width / 2;
  for (const panel of panels(width, def.variant ?? 0)) {
    const cx = x + panel.w / 2;
    const pts = WALL_PROFILES[panel.kind];
    const board = mat(panel.color, { rough: 0.85 });
    const segs = pts.slice(1).map((b, i) => ({ a: pts[i], b, len: Math.hypot(b[0] - pts[i][0], b[1] - pts[i][1]) }));
    const total = segs.reduce((sum, s) => sum + s.len, 0);
    // 가장 긴 판에 큰 볼륨을 단다.
    const longest = segs.reduce((best, s) => (s.len > best.len ? s : best), segs[0]);
    for (const seg of segs) {
      const tilt = Math.atan2(seg.b[0] - seg.a[0], seg.b[1] - seg.a[1]);
      const pivot = new THREE.Group();
      pivot.position.set(cx, seg.a[1], seg.a[0]);
      pivot.rotation.x = tilt;
      // 판: 합판 두께 4cm. 겉면이 단면 선 위에 오도록 뒤로 반만큼 민다.
      put(pivot, rbox(panel.w - 0.02, seg.len + 0.02, 0.04, 0.01), board, [0, seg.len / 2, -0.02]);
      for (let i = 0; i < Math.floor(panel.w * seg.len * 1.6); i++) {
        put(pivot, cyl(0.008, 0.008, 0.004, 6), dots, [(random() - 0.5) * (panel.w - 0.1), 0.05 + random() * (seg.len - 0.1), 0.002], { rot: [Math.PI / 2, 0, 0], cast: false });
      }
      // 홀드: 찌그러진 덩어리. 바닥 가까이는 큰 것(발판), 위로 갈수록 작다.
      const count = Math.floor(panel.w * 2.1 * seg.len);
      for (let i = 0; i < count; i++) {
        const along = 0.08 + random() * Math.max(0.01, seg.len - 0.16);
        const high = (seg.a[1] + ((seg.b[1] - seg.a[1]) * along) / seg.len) / WALL_HEIGHT;
        const r = 0.035 + random() * 0.05 * (1.2 - high);
        const color = HOLD_COLORS[Math.floor(random() * HOLD_COLORS.length)];
        put(pivot, facet(1, 0), mat(color, { rough: 0.7 }), [(random() - 0.5) * (panel.w - 0.12), along, r * 0.35], {
          scale: [r * (1 + random() * 0.6), r, r * 0.55],
          rot: [0, 0, random() * Math.PI],
        });
      }
      if (seg === longest && total > 1) {
        const v = 0.18 + random() * 0.08;
        put(pivot, facet(1, 0), mat(0x7fb8d8, { rough: 0.6 }), [(random() - 0.5) * panel.w * 0.5, seg.len * (0.4 + random() * 0.3), 0.02], { scale: [v * 1.4, v, v * 0.6] });
      }
      g.add(pivot);
    }
    // 양옆 합판(이웃 판과 2cm 띄워 겹쳐 깜빡이지 않게).
    const plate = sidePlate(panel.kind);
    put(g, plate, side, [x + 0.04, 0, 0]);
    put(g, plate, side, [x + panel.w - 0.01, 0, 0]);
    // 꼭대기 덮개: 벽면에서 단면 끝까지.
    const [topZ, topY] = pts[pts.length - 1];
    const deck = Math.max(0.3, topZ + 0.04);
    put(g, rbox(panel.w, 0.06, deck, 0.01), WHITE, [cx, topY + 0.03, deck / 2]);
    x += panel.w;
  }
}

// ---------- 낙하 매트 ----------
// 두꺼운 매트를 이어 깐다. 이음매에 줄이 보인다. 구성원은 그 높이만큼 올라선다(scene 의 pads 와 같은 크기).
export { CRASH_MAT_H };

function buildCrashMat(def: FurnitureDef, g: THREE.Group): void {
  const [w, d] = def.size ?? [7, 1.8];
  const color = def.color ?? 0x4e6d9a;
  put(g, slab(w, d, CRASH_MAT_H, 0.06), mat(color, { rough: 0.95 }), [0, 0, 0]);
  const seam = mat(new THREE.Color(color).multiplyScalar(0.75).getHex(), { rough: 1 });
  const pieces = Math.max(2, Math.round(w / 1.8));
  for (let i = 1; i < pieces; i++) {
    put(g, rbox(0.025, 0.004, d - 0.06, 0.002), seam, [-w / 2 + (w * i) / pieces, CRASH_MAT_H + 0.001, 0], { cast: false });
  }
}

// ---------- 초크 통 ----------
function buildChalkBucket(def: FurnitureDef, g: THREE.Group): void {
  const color = def.color ?? 0xea8a78;
  put(g, cyl(0.15, 0.12, 0.26, 18), mat(color, { rough: 0.8 }), [0, 0.13, 0]);
  put(g, cyl(0.135, 0.135, 0.01, 18), CHALK, [0, 0.255, 0], { cast: false });
  put(g, cyl(0.02, 0.02, 0.06, 8), mat(0x4e5563, { rough: 0.9 }), [0.15, 0.2, 0], { rot: [0, 0, Math.PI / 2], cast: false });
}

// ---------- 신발장 ----------
// 세 칸 선반에 암벽화가 짝지어 놓여 있다.
function buildShoeShelf(def: FurnitureDef, g: THREE.Group): void {
  const w = def.size?.[0] ?? 1.4;
  const d = 0.36;
  for (const sx of [-w / 2 + 0.02, w / 2 - 0.02]) put(g, rbox(0.04, 0.9, d, 0.01), WOOD, [sx, 0.45, 0]);
  const random = seeded(77);
  const shoeColors = [0xea8a78, 0x5b86c9, 0xe9b44c, 0x66b383, 0x4e5563, 0x9b87c4];
  for (const y of [0.04, 0.34, 0.64, 0.88]) put(g, rbox(w, 0.03, d, 0.008), WOOD, [0, y, 0]);
  for (const y of [0.055, 0.355, 0.655]) {
    for (let i = 0; i < Math.floor(w / 0.3); i++) {
      if (random() < 0.25) continue;
      const m = mat(shoeColors[Math.floor(random() * shoeColors.length)], { rough: 0.7 });
      const x = -w / 2 + 0.17 + i * 0.3;
      for (const dx of [-0.045, 0.045]) put(g, rbox(0.07, 0.07, 0.22, 0.03), m, [x + dx, y + 0.05, 0.02]);
    }
  }
}

// ---------- 행보드 ----------
// 벽에 붙인 손가락 매달기 판. 홈이 파인 나무판이 머리 위에 있고, 아래에 발 디딤 상자가 놓여 있다.
// 동물 모델은 키가 작고 팔이 짧아 판에 닿지 않는다. 그때는 디딤 상자 대신 낮은 철봉을 세운다.
// 둘 다 살아 있는 묶음에 두고 화면(main.ts)이 캐릭터 모습에 맞는 쪽만 보인다(userData.avatarOnly).
function buildHangboard(def: FurnitureDef, g: THREE.Group, live: THREE.Group): void {
  put(g, rbox(0.9, 0.5, 0.03, 0.01), mat(0xd9cbb2, { rough: 0.85 }), [0, 1.75, 0.015]);
  put(g, rbox(0.7, 0.16, 0.08, 0.03), WOOD, [0, 1.85, 0.07]);
  for (const x of [-0.2, 0, 0.2]) put(g, rbox(0.12, 0.025, 0.05, 0.01), mat(PAL.wood, { rough: 0.8 }), [x, 1.78, 0.1], { cast: false });
  const color = mat(def.color ?? 0x66b383, { rough: 0.8 });
  const step = new THREE.Group();
  step.userData.avatarOnly = 'ghost';
  put(step, rbox(0.5, 0.22, 0.36, 0.03), color, [0, 0.11, 0.35]);
  live.add(step);
  // 낮은 철봉: 기둥 둘과 넓적한 발, 그 사이의 쇠 봉.
  const bar = new THREE.Group();
  bar.userData.avatarOnly = 'animal';
  const steel = mat(0xc9ced6, { rough: 0.35, metal: 0.6 });
  const half = 0.4;
  for (const x of [-half, half]) {
    put(bar, rbox(0.14, 0.03, 0.42, 0.012), color, [x, 0.015, LOW_BAR.z]);
    put(bar, cyl(0.026, 0.026, LOW_BAR.y + 0.05, 12), color, [x, (LOW_BAR.y + 0.05) / 2, LOW_BAR.z]);
    put(bar, cyl(0.032, 0.032, 0.03, 12), steel, [x, LOW_BAR.y + 0.06, LOW_BAR.z], { cast: false });
  }
  put(bar, cyl(0.018, 0.018, half * 2, 10), steel, [0, LOW_BAR.y, LOW_BAR.z], { rot: [0, 0, Math.PI / 2] });
  live.add(bar);
}

// ---------- 솔 꽂이 ----------
function buildBrushCup(g: THREE.Group): void {
  put(g, cyl(0.07, 0.06, 0.16, 12), WHITE, [0, 0.08, 0]);
  const colors = [0xe9b44c, 0x5b86c9, 0xea8a78];
  colors.forEach((color, i) => {
    const a = (i / colors.length) * Math.PI * 2;
    put(g, cyl(0.012, 0.012, 0.28, 6), mat(color, { rough: 0.7 }), [Math.cos(a) * 0.025, 0.2, Math.sin(a) * 0.025], { rot: [Math.sin(a) * 0.2, 0, Math.cos(a) * 0.2], cast: false });
  });
}

// 벽 앞에서 오를 길을 보고 올라갔다 뛰어내린다. 벽 종류마다 동작이 다르다(ghost.ts 의 climb·climbSlab·climbOver·climbRoof).
// 행보드에서는 매달린다(hang).
const route = (kind: WallKind) => {
  const act = CLIMB_ACT[kind];
  return { think: act, type: act, read: act };
};
const HANG = { think: 'hang', type: 'hang', read: 'hang' };

export const CLIMB_CATALOG: Record<ClimbFurnitureKind, CatalogEntry> = {
  climbWall: {
    // 판이 사람 키 높이까지 차지하는 띠만 막는다. 오버행·루프 밑과 매트 위로는 걸어 다닌다.
    footprint: (def) => {
      const width = def.size?.[0] ?? 8;
      let x = -width / 2;
      return panels(width, def.variant ?? 0).map((panel) => {
        const d = footDepth(panel.kind);
        const rect = { x: x + panel.w / 2, z: d / 2, w: panel.w, d };
        x += panel.w;
        return rect;
      });
    },
    // 판 하나에 한 사람씩, 벽을 보고 선다.
    spots: (def) => {
      const width = def.size?.[0] ?? 8;
      let x = -width / 2;
      return panels(width, def.variant ?? 0).map((panel) => {
        const at: [number, number] = [x + panel.w / 2, standZ(panel.kind)];
        x += panel.w;
        return { kind: 'desk', at, facing: 180, act: route(panel.kind) };
      });
    },
    build: (def, ctx) => withGroups(def, ctx, (g) => buildClimbWall(def, g)),
  },
  crashMat: {
    footprint: () => [],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildCrashMat(def, g)),
  },
  chalkBucket: {
    footprint: () => [{ x: 0, z: 0, w: 0.32, d: 0.32 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildChalkBucket(def, g)),
  },
  shoeShelf: {
    footprint: (def) => [{ x: 0, z: 0, w: def.size?.[0] ?? 1.4, d: 0.38 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildShoeShelf(def, g)),
  },
  hangboard: {
    // 낮은 철봉의 기둥까지 막는다.
    footprint: () => [{ x: 0, z: 0.35, w: 0.94, d: 0.36 }],
    spots: () => [{ kind: 'desk', at: [0, LOW_BAR.stand], facing: 180, act: HANG }],
    build: (def, ctx) => withGroups(def, ctx, (g, live) => buildHangboard(def, g, live)),
  },
  brushCup: {
    footprint: () => [{ x: 0, z: 0, w: 0.16, d: 0.16 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildBrushCup(g)),
  },
};
