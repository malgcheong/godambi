// 볼더링 벽 종류와 단면. 벽 그리기(furniture-climb.ts)와 오르는 동작(ghost.ts)이 같은 단면을 쓴다.
// 단면 좌표는 [z, y]: z 는 방 벽면에서 방 쪽으로 나온 거리, y 는 바닥에서의 높이(m). 아래에서 위로 잇는다.
//
//   슬랩(slab)      밑동이 앞에 있고 위가 벽 쪽으로 눕는다(쉬운 벽).
//   직벽(vertical)  곧게 선다.
//   오버행(over)    위가 방 쪽으로 기울어 나온다.
//   루프(roof)      조금 기운 벽 위에 천장처럼 누운 판이 있고, 끝(립)을 넘어 위로 올라선다.

export type WallKind = 'slab' | 'vertical' | 'over' | 'roof';
export type Point = [number, number];

export const WALL_HEIGHT = 4.4;
// 낙하 매트 두께. 매트 위에 선 구성원은 이만큼 올라선다.
export const CRASH_MAT_H = 0.14;
// 행보드 앞의 낮은 철봉(동물 모델용): 봉 높이, 벽에서 떨어진 거리, 구성원이 서는 자리(벽에서).
export const LOW_BAR = { y: 0.8, z: 0.5, stand: 0.85 };

export const WALL_PROFILES: Record<WallKind, Point[]> = {
  slab: [
    [0.85, 0],
    [0.06, WALL_HEIGHT],
  ],
  vertical: [
    [0.06, 0],
    [0.06, WALL_HEIGHT],
  ],
  over: [
    [0.06, 0],
    [0.06, 0.5],
    [2.0, 4.0],
    [2.0, WALL_HEIGHT],
  ],
  roof: [
    [0.06, 0],
    [0.06, 0.4],
    [0.5, 2.3],
    [2.2, 2.3],
    [2.2, 3.0],
    [0.06, WALL_HEIGHT],
  ],
};

// 벽 앞에 서는 자리: 밑동에서 방 쪽으로 이만큼 떨어진 곳.
export const STAND_OFF = 1.0;
export const standZ = (kind: WallKind): number => WALL_PROFILES[kind][0][0] + STAND_OFF;

// 동작 이름(sim 의 Exercise). 직벽은 예전 이름 'climb' 를 그대로 쓴다.
export const CLIMB_ACT: Record<WallKind, 'climb' | 'climbSlab' | 'climbOver' | 'climbRoof'> = {
  slab: 'climbSlab',
  vertical: 'climb',
  over: 'climbOver',
  roof: 'climbRoof',
};

// 단면을 따라 길이 s 만큼 간 곳의 점과, 그곳 판이 수직에서 방 쪽으로 기운 각도(라디안, 오버행이 +).
// 꺾인 곳 앞뒤 blend(m) 안에서는 각도를 부드럽게 섞는다.
export interface WallPath {
  length: number;
  at(s: number): { z: number; y: number; tilt: number };
}

export function wallPath(kind: WallKind, blend = 0.35): WallPath {
  const pts = WALL_PROFILES[kind];
  const segs = pts.slice(1).map((b, i) => {
    const a = pts[i];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return { a, b, len, tilt: Math.atan2(b[0] - a[0], b[1] - a[1]) };
  });
  const length = segs.reduce((sum, seg) => sum + seg.len, 0);
  const find = (s: number): { seg: (typeof segs)[number]; r: number } => {
    let left = Math.min(Math.max(s, 0), length);
    for (const seg of segs) {
      if (left <= seg.len || seg === segs[segs.length - 1]) return { seg, r: seg.len ? Math.min(1, left / seg.len) : 0 };
      left -= seg.len;
    }
    return { seg: segs[0], r: 0 };
  };
  const tiltAt = (s: number): number => find(s).seg.tilt;
  return {
    length,
    at(s) {
      const { seg, r } = find(s);
      const z = seg.a[0] + (seg.b[0] - seg.a[0]) * r;
      const y = seg.a[1] + (seg.b[1] - seg.a[1]) * r;
      // 앞뒤 몇 점의 각도를 평균 내서 꺾인 곳을 둥글게 돈다.
      let sum = 0;
      const n = 5;
      for (let i = 0; i < n; i++) sum += tiltAt(s + blend * ((i / (n - 1)) * 2 - 1));
      return { z, y, tilt: sum / n };
    },
  };
}
