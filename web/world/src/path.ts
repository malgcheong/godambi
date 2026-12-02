// 가구를 피해 걷는 길 찾기. 방을 작은 칸으로 나눠 A* 로 찾고, 꺾임을 펴서 자연스럽게 만든다.

export interface Rect {
  // 중심(방 좌표).
  x: number;
  z: number;
  // 가로(local x)와 세로(local z) 크기.
  w: number;
  d: number;
  // 위에서 본 회전(라디안).
  rot: number;
}

export type Point = [number, number];

const SQRT2 = Math.SQRT2;

export class NavGrid {
  readonly cols: number;
  readonly rows: number;
  private readonly blocked: Uint8Array;

  constructor(
    private readonly minX: number,
    private readonly minZ: number,
    width: number,
    depth: number,
    readonly cell: number,
  ) {
    this.cols = Math.max(1, Math.round(width / cell));
    this.rows = Math.max(1, Math.round(depth / cell));
    this.blocked = new Uint8Array(this.cols * this.rows);
  }

  // 막힌 칸까지 똑같은 사본(한 사람만 더 막고 싶을 때. 도토는 물에 들어가지 않는다).
  clone(): NavGrid {
    const copy = new NavGrid(this.minX, this.minZ, this.cols * this.cell, this.rows * this.cell, this.cell);
    copy.blocked.set(this.blocked);
    return copy;
  }

  // 가구 바닥 모양만큼 칸을 막는다. `margin` 은 사람 몸 두께만큼 넓히는 여유.
  block(rect: Rect, margin: number): void {
    const cos = Math.cos(rect.rot);
    const sin = Math.sin(rect.rot);
    const hw = rect.w / 2 + margin;
    const hd = rect.d / 2 + margin;
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const [px, pz] = this.center(c, r);
        const dx = px - rect.x;
        const dz = pz - rect.z;
        // 방 좌표를 가구 기준 좌표로 되돌린다.
        const lx = dx * cos - dz * sin;
        const lz = dx * sin + dz * cos;
        if (Math.abs(lx) <= hw && Math.abs(lz) <= hd) this.blocked[r * this.cols + c] = 1;
      }
    }
  }

  center(c: number, r: number): Point {
    return [this.minX + (c + 0.5) * this.cell, this.minZ + (r + 0.5) * this.cell];
  }

  // 설 수 있는 곳이면 그대로, 가구나 벽 안이면 가장 가까운 빈 칸 가운데로 옮긴 점.
  snap(x: number, z: number): Point {
    const half = this.cell / 2;
    x = Math.min(this.minX + this.cols * this.cell - half, Math.max(this.minX + half, x));
    z = Math.min(this.minZ + this.rows * this.cell - half, Math.max(this.minZ + half, z));
    const cell = this.cellAt(x, z);
    if (this.free(...cell)) return [x, z];
    const near = this.nearestFree(...cell);
    return near ? this.center(...near) : [x, z];
  }

  cellAt(x: number, z: number): [number, number] {
    const c = Math.min(this.cols - 1, Math.max(0, Math.floor((x - this.minX) / this.cell)));
    const r = Math.min(this.rows - 1, Math.max(0, Math.floor((z - this.minZ) / this.cell)));
    return [c, r];
  }

  private free(c: number, r: number): boolean {
    return c >= 0 && r >= 0 && c < this.cols && r < this.rows && this.blocked[r * this.cols + c] === 0;
  }

  // 막힌 칸이면 가장 가까운 빈 칸으로 옮긴다.
  private nearestFree(c: number, r: number): [number, number] | null {
    if (this.free(c, r)) return [c, r];
    const limit = Math.max(this.cols, this.rows);
    for (let ring = 1; ring < limit; ring++) {
      let best: [number, number] | null = null;
      let bestDist = Infinity;
      for (let dr = -ring; dr <= ring; dr++) {
        for (let dc = -ring; dc <= ring; dc++) {
          if (Math.max(Math.abs(dc), Math.abs(dr)) !== ring) continue;
          if (!this.free(c + dc, r + dr)) continue;
          const dist = dc * dc + dr * dr;
          if (dist < bestDist) {
            bestDist = dist;
            best = [c + dc, r + dr];
          }
        }
      }
      if (best) return best;
    }
    return null;
  }

  // 두 점 사이를 곧장 걸어도 가구에 닿지 않는가.
  clear(a: Point, b: Point): boolean {
    const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.max(1, Math.ceil(dist / (this.cell * 0.4)));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const [c, r] = this.cellAt(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
      if (!this.free(c, r)) return false;
    }
    return true;
  }

  // `from` 에서 `to` 까지 걸어갈 경유점들(마지막이 `to`). 길이 없으면 null.
  findPath(from: Point, to: Point): { points: Point[]; length: number } | null {
    const start = this.nearestFree(...this.cellAt(from[0], from[1]));
    const goal = this.nearestFree(...this.cellAt(to[0], to[1]));
    if (!start || !goal) return null;
    const cols = this.cols;
    const total = cols * this.rows;
    const startIdx = start[1] * cols + start[0];
    const goalIdx = goal[1] * cols + goal[0];

    const g = new Float32Array(total).fill(Infinity);
    const f = new Float32Array(total).fill(Infinity);
    const parent = new Int32Array(total).fill(-1);
    const state = new Uint8Array(total); // 0 안 봄, 1 열림, 2 닫힘
    const open: number[] = [startIdx];
    const heuristic = (idx: number): number => {
      const dc = Math.abs((idx % cols) - goal[0]);
      const dr = Math.abs(Math.floor(idx / cols) - goal[1]);
      return Math.max(dc, dr) + (SQRT2 - 1) * Math.min(dc, dr);
    };
    g[startIdx] = 0;
    f[startIdx] = heuristic(startIdx);
    state[startIdx] = 1;

    let found = false;
    while (open.length > 0) {
      let bestAt = 0;
      for (let i = 1; i < open.length; i++) if (f[open[i]] < f[open[bestAt]]) bestAt = i;
      const current = open[bestAt];
      open[bestAt] = open[open.length - 1];
      open.pop();
      if (current === goalIdx) {
        found = true;
        break;
      }
      state[current] = 2;
      const cc = current % cols;
      const cr = Math.floor(current / cols);
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (dc === 0 && dr === 0) continue;
          const nc = cc + dc;
          const nr = cr + dr;
          if (!this.free(nc, nr)) continue;
          // 모서리를 비집고 대각선으로 지나가지 않는다.
          if (dc !== 0 && dr !== 0 && (!this.free(cc + dc, cr) || !this.free(cc, cr + dr))) continue;
          const next = nr * cols + nc;
          if (state[next] === 2) continue;
          const cost = g[current] + (dc !== 0 && dr !== 0 ? SQRT2 : 1);
          if (cost < g[next]) {
            g[next] = cost;
            f[next] = cost + heuristic(next);
            parent[next] = current;
            if (state[next] === 0) {
              state[next] = 1;
              open.push(next);
            }
          }
        }
      }
    }
    if (!found) return null;

    const cells: Point[] = [];
    for (let at = goalIdx; at !== -1; at = parent[at]) cells.push(this.center(at % cols, Math.floor(at / cols)));
    cells.reverse();

    // 칸 한가운데들 사이에서 꺾임을 편다(곧장 갈 수 있으면 중간 칸을 건너뛴다).
    const smooth: Point[] = [cells[0]];
    let anchor = 0;
    while (anchor < cells.length - 1) {
      let reach = anchor + 1;
      for (let probe = cells.length - 1; probe > anchor + 1; probe--) {
        if (this.clear(cells[anchor], cells[probe])) {
          reach = probe;
          break;
        }
      }
      smooth.push(cells[reach]);
      anchor = reach;
    }

    // 실제 출발점과 자리 좌표는 가구 바로 옆이라 칸으로는 막혀 보일 수 있다.
    // 그래서 양 끝은 칸 경로에 그대로 잇되, 곧장 갈 수 있을 때만 끝 칸을 생략한다.
    const points: Point[] = smooth.slice();
    if (points.length >= 2 && this.clear(from, points[1])) points.shift();
    if (points.length >= 2 && this.clear(points[points.length - 2], to)) points.pop();
    if (points.length === 1 && this.clear(from, to)) points.pop();
    points.push(to);

    let length = 0;
    let prev = from;
    for (const point of points) {
      length += Math.hypot(point[0] - prev[0], point[1] - prev[1]);
      prev = point;
    }
    return { points, length };
  }
}
