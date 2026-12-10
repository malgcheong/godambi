// 수영장: 바닥에 판 웅덩이의 안벽과 바닥 타일, 레인 선, 레인 줄, 물, 가장자리 돌.
// 받침과 바닥에 구멍을 내는 것은 room.ts 가 한다(여기서는 구멍 모양만 만들어 준다).

import * as THREE from 'three';
import type { BuildCtx } from './furniture';
import { box, canvasTexture, cyl, mat, put, rbox } from './kit';
import type { PoolDef } from './scene-data';

// 물 윗면 높이(바닥보다 조금 낮다).
export const WATER_Y = -0.07;

type Rect = [number, number, number, number];

// 네모(방 좌표 [minX, minZ, maxX, maxZ])에 네모 구멍을 낸 모양. 눕혀서(rotateX(-90도)) 쓰므로 z 를 뒤집어 그린다.
// extra 는 더 낼 구멍(방 좌표 [x, z] 를 이은 테두리, 예: 온수탕).
export function holedShape(outer: Rect, hole: Rect, radius: number, extra: Array<Array<[number, number]>> = []): THREE.Shape {
  const [x0, z0, x1, z1] = outer;
  const r = radius;
  const shape = new THREE.Shape();
  shape.moveTo(x0 + r, -z1);
  shape.lineTo(x1 - r, -z1);
  if (r > 0) shape.quadraticCurveTo(x1, -z1, x1, -z1 + r);
  shape.lineTo(x1, -z0 - r);
  if (r > 0) shape.quadraticCurveTo(x1, -z0, x1 - r, -z0);
  shape.lineTo(x0 + r, -z0);
  if (r > 0) shape.quadraticCurveTo(x0, -z0, x0, -z0 - r);
  shape.lineTo(x0, -z1 + r);
  if (r > 0) shape.quadraticCurveTo(x0, -z1, x0 + r, -z1);
  const [hx0, hz0, hx1, hz1] = hole;
  const path = new THREE.Path();
  path.moveTo(hx0, -hz1);
  path.lineTo(hx0, -hz0);
  path.lineTo(hx1, -hz0);
  path.lineTo(hx1, -hz1);
  path.lineTo(hx0, -hz1);
  shape.holes.push(path);
  for (const pts of extra) shape.holes.push(new THREE.Path(pts.map(([x, z]) => new THREE.Vector2(x, -z))));
  return shape;
}

// 수영장 안쪽 타일: 옅은 물색 네모.
function basinTexture(): THREE.CanvasTexture {
  const texture = canvasTexture(128, 128, (c, w, h) => {
    c.fillStyle = '#c9ecf2';
    c.fillRect(0, 0, w, h);
    c.strokeStyle = '#e9f8fa';
    c.lineWidth = 5;
    for (let i = 0; i <= 4; i++) {
      c.beginPath();
      c.moveTo((i * w) / 4, 0);
      c.lineTo((i * w) / 4, h);
      c.moveTo(0, (i * h) / 4);
      c.lineTo(w, (i * h) / 4);
      c.stroke();
    }
  });
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

// 물결: 물 위에서 일렁이는 밝은 그물 무늬(온수탕도 쓴다).
// clear 를 주면 바탕이 그만큼 비쳐서 물결 선은 남고 바닥이 더 또렷이 보인다.
export function rippleTexture(clear = 0): THREE.CanvasTexture {
  const texture = canvasTexture(256, 256, (c, w, h) => {
    c.clearRect(0, 0, w, h);
    c.fillStyle = `rgba(111, 203, 230, ${1 - clear})`;
    c.fillRect(0, 0, w, h);
    c.strokeStyle = 'rgba(255, 255, 255, 0.5)';
    c.lineWidth = 3;
    c.lineCap = 'round';
    // 이어 붙여도 끊기지 않게, 가장자리를 넘는 선은 반대쪽에도 그린다.
    const cells = 4;
    const size = w / cells;
    const jitter = (i: number, j: number, k: number): number => Math.sin(i * 12.9898 + j * 78.233 + k * 37.719) * 43758.5453 % 1;
    const point = (i: number, j: number): [number, number] => {
      const a = ((i % cells) + cells) % cells;
      const b = ((j % cells) + cells) % cells;
      return [(i + 0.5 + 0.32 * jitter(a, b, 1)) * size, (j + 0.5 + 0.32 * jitter(a, b, 2)) * size];
    };
    for (let i = -1; i <= cells; i++) {
      for (let j = -1; j <= cells; j++) {
        const [x, y] = point(i, j);
        for (const [di, dj] of [[1, 0], [0, 1]] as const) {
          const [nx, ny] = point(i + di, j + dj);
          const mx = (x + nx) / 2 + (ny - y) * 0.22;
          const my = (y + ny) / 2 - (nx - x) * 0.22;
          c.beginPath();
          c.moveTo(x, y);
          c.quadraticCurveTo(mx, my, nx, ny);
          c.stroke();
        }
      }
    }
    void h;
  });
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

// 레인 줄: 굵은 부표와 가는 목이 번갈아 이어진 줄. 양 끝은 빨강, 가운데는 파랑·하양이 되풀이되고 한가운데는 노랑이다.
// 원기둥처럼 길이 방향이 y 다(눕혀서 쓴다).
function ropeGeometry(length: number): THREE.BufferGeometry {
  const pitch = 0.1;
  const count = Math.max(8, Math.round(length / pitch));
  const step = length / count;
  const big = 0.056;
  const neck = 0.026;
  const points: THREE.Vector2[] = [];
  const tint: THREE.Color[] = [];
  const red = new THREE.Color(0xe2574c);
  const blue = new THREE.Color(0x3f7fd0);
  const white = new THREE.Color(0xf7f7f2);
  const yellow = new THREE.Color(0xf2c230);
  const ends = Math.max(2, Math.round(count * 0.14));
  for (let i = 0; i < count; i++) {
    const y = -length / 2 + i * step;
    const fromEnd = Math.min(i, count - 1 - i);
    const mid = Math.abs(i - (count - 1) / 2) < 1.6;
    const color = fromEnd < ends ? red : mid ? yellow : Math.floor((i - ends) / 3) % 2 === 0 ? blue : white;
    // 부표 하나: 목 → 둥근 어깨 → 몸통 → 둥근 어깨 → 목.
    for (const [f, r] of [[0, neck], [0.1, neck], [0.2, big * 0.86], [0.3, big], [0.7, big], [0.8, big * 0.86], [0.9, neck]] as const) {
      points.push(new THREE.Vector2(r, y + f * step));
      tint.push(color);
    }
  }
  points.push(new THREE.Vector2(neck, length / 2));
  tint.push(tint[tint.length - 1]);
  const segments = 12;
  const geo = new THREE.LatheGeometry(points, segments);
  const colors = new Float32Array(points.length * (segments + 1) * 3);
  // LatheGeometry 는 둘레 한 칸마다 옆선의 점을 차례로 놓는다.
  for (let s = 0; s <= segments; s++) {
    for (let j = 0; j < points.length; j++) tint[j].toArray(colors, (s * points.length + j) * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

// 물높이 띠: 안벽 맨 위를 두르는 짙은 파랑 잔타일.
function bandTexture(): THREE.CanvasTexture {
  const texture = canvasTexture(64, 32, (c, w, h) => {
    c.fillStyle = '#2f6fb5';
    c.fillRect(0, 0, w, h);
    c.fillStyle = '#4a8fd0';
    for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) if ((i + j) % 2 === 0) c.fillRect((i * w) / 4, (j * h) / 2, w / 4, h / 2);
    c.strokeStyle = 'rgba(233, 248, 250, 0.7)';
    c.lineWidth = 1.5;
    for (let i = 0; i <= 4; i++) {
      c.beginPath();
      c.moveTo((i * w) / 4, 0);
      c.lineTo((i * w) / 4, h);
      c.stroke();
    }
    for (let j = 0; j <= 2; j++) {
      c.beginPath();
      c.moveTo(0, (j * h) / 2);
      c.lineTo(w, (j * h) / 2);
      c.stroke();
    }
  });
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

export function buildPool(pool: PoolDef, ctx: BuildCtx): void {
  const [x0, z0, x1, z1] = pool.rect;
  const L = x1 - x0;
  const Wd = z1 - z0;
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  const depth = pool.depth;
  const g = ctx.live;

  // ---------- 안벽과 바닥 ----------
  const tile = (w: number, h: number): THREE.MeshStandardMaterial => {
    const map = basinTexture();
    map.repeat.set(w / 1.2, h / 1.2);
    return new THREE.MeshStandardMaterial({ map, roughness: 0.35 });
  };
  const wallY = -depth / 2;
  put(g, new THREE.PlaneGeometry(L, depth), tile(L, depth), [cx, wallY, z0 + 0.003], { cast: false });
  put(g, new THREE.PlaneGeometry(L, depth), tile(L, depth), [cx, wallY, z1 - 0.003], { rot: [0, Math.PI, 0], cast: false });
  put(g, new THREE.PlaneGeometry(Wd, depth), tile(Wd, depth), [x0 + 0.003, wallY, cz], { rot: [0, Math.PI / 2, 0], cast: false });
  put(g, new THREE.PlaneGeometry(Wd, depth), tile(Wd, depth), [x1 - 0.003, wallY, cz], { rot: [0, -Math.PI / 2, 0], cast: false });
  put(g, new THREE.PlaneGeometry(L, Wd), tile(L, Wd), [cx, -depth + 0.002, cz], { rot: [-Math.PI / 2, 0, 0], cast: false });

  // ---------- 물높이 띠 ----------
  const bandH = 0.16;
  const band = (w: number): THREE.MeshStandardMaterial => {
    const map = bandTexture();
    map.repeat.set(w / 0.4, 1);
    return new THREE.MeshStandardMaterial({ map, roughness: 0.3 });
  };
  const bandY = -bandH / 2;
  put(g, new THREE.PlaneGeometry(L, bandH), band(L), [cx, bandY, z0 + 0.006], { cast: false });
  put(g, new THREE.PlaneGeometry(L, bandH), band(L), [cx, bandY, z1 - 0.006], { rot: [0, Math.PI, 0], cast: false });
  put(g, new THREE.PlaneGeometry(Wd, bandH), band(Wd), [x0 + 0.006, bandY, cz], { rot: [0, Math.PI / 2, 0], cast: false });
  put(g, new THREE.PlaneGeometry(Wd, bandH), band(Wd), [x1 - 0.006, bandY, cz], { rot: [0, -Math.PI / 2, 0], cast: false });

  // ---------- 레인 선(바닥), 벽의 십자 표시, 레인 줄(물 위) ----------
  const laneW = pool.laneWidth ?? Wd / pool.lanes;
  // 레인 뒤에 노는 물이 남으면 그 경계에도 줄을 친다.
  const lastRope = laneW * pool.lanes < Wd - 0.05 ? pool.lanes : pool.lanes - 1;
  const lineMat = mat(0x12409a, { rough: 0.45 });
  const lineW = 0.26;
  // 카메라가 비스듬히 내려다봐서 바닥은 화면에서 깊이만큼 앞쪽(+z)으로 밀려 보인다(33도·45도에서 깊이의 1.09배).
  // 레인 한가운데에 그으면 딱 레인 줄 밑에 깔려 안 보이므로, 밀리는 만큼 뒤로 당겨 레인 가운데쯤에 보이게 한다.
  const lineShift = Math.min(depth * 1.09, laneW / 2 - lineW / 2);
  for (let i = 0; i < pool.lanes; i++) {
    const z = z0 + laneW * (i + 0.5) - lineShift;
    // 바닥 선은 벽에서 조금 못 미쳐 T 자로 끝난다.
    put(g, box(L - 1.6, 0.006, lineW), lineMat, [cx, -depth + 0.006, z], { cast: false });
    for (const end of [x0 + 0.8, x1 - 0.8]) put(g, box(lineW, 0.006, 0.62), lineMat, [end, -depth + 0.006, z], { cast: false });
    // 양 끝 벽의 십자(턴 표시).
    for (const [wx, dir] of [[x0 + 0.008, 1], [x1 - 0.008, -1]] as const) {
      put(g, box(0.006, depth - bandH - 0.1, lineW), lineMat, [wx, -(depth + bandH) / 2 + 0.02, z], { cast: false });
      put(g, box(0.006, lineW * 0.8, 0.56), lineMat, [wx + dir * 0.001, -bandH - 0.16, z], { cast: false });
    }
  }
  const ropeMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42 });
  const steel = mat(0xc9d0d6, { rough: 0.3, metal: 0.6 });
  const ropeLen = L - 0.24;
  const ropeGeo = ropeGeometry(ropeLen);
  const ropes: THREE.Mesh[] = [];
  for (let i = 1; i <= lastRope; i++) {
    const z = z0 + laneW * i;
    const rope = put(g, ropeGeo, ropeMat, [cx, WATER_Y + 0.012, z], { rot: [0, 0, Math.PI / 2] });
    ropes.push(rope);
    // 벽에 거는 고리와 짧은 쇠줄.
    for (const [wx, dir] of [[x0, 1], [x1, -1]] as const) {
      put(g, cyl(0.012, 0.012, 0.13, 8), steel, [wx + dir * 0.065, WATER_Y + 0.02, z], { rot: [0, 0, Math.PI / 2], cast: false });
      put(g, box(0.02, 0.07, 0.07), steel, [wx + dir * 0.012, WATER_Y + 0.02, z], { cast: false });
    }
  }

  // ---------- 물 ----------
  const ripples = rippleTexture(0.4);
  ripples.repeat.set(L / 3.2, Wd / 3.2);
  const waterMat = new THREE.MeshStandardMaterial({
    map: ripples,
    color: 0xffffff,
    transparent: true,
    opacity: 0.62,
    roughness: 0.12,
    metalness: 0,
    depthWrite: false,
  });
  // 밤에는 물속 조명이 켜진 것처럼 물이 안에서 푸르게 빛난다.
  waterMat.emissive.set(0x3fb8e0);
  waterMat.emissiveMap = ripples;
  waterMat.emissiveIntensity = 0;
  ctx.fixtures.glows.push({ material: waterMat, day: 0, night: 0.55 });
  const water = put(g, new THREE.PlaneGeometry(L, Wd), waterMat, [cx, WATER_Y, cz], { rot: [-Math.PI / 2, 0, 0], cast: false });
  water.userData.noAO = true;
  water.renderOrder = 2;
  ctx.fixtures.tickers.push((time) => {
    ripples.offset.set(time * 0.035, Math.sin(time * 0.31) * 0.06);
    ropes.forEach((rope, i) => {
      rope.position.y = WATER_Y + 0.012 + 0.006 * Math.sin(time * 1.7 + i * 1.3);
    });
  });

  // ---------- 가장자리 돌 ----------
  const stone = mat(0xfaf8f2, { rough: 0.7 });
  const rim = 0.2;
  put(g, rbox(L + rim * 2, 0.035, rim, 0.015), stone, [cx, 0.0175, z0 - rim / 2]);
  put(g, rbox(L + rim * 2, 0.035, rim, 0.015), stone, [cx, 0.0175, z1 + rim / 2]);
  put(g, rbox(rim, 0.035, Wd, 0.015), stone, [x0 - rim / 2, 0.0175, cz]);
  put(g, rbox(rim, 0.035, Wd, 0.015), stone, [x1 + rim / 2, 0.0175, cz]);
}
