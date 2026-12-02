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
export function rippleTexture(): THREE.CanvasTexture {
  const texture = canvasTexture(256, 256, (c, w, h) => {
    c.fillStyle = '#6fcbe6';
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

// 레인 줄: 색 구슬을 꿴 줄(파랑·하양·빨강이 되풀이된다).
function ropeTexture(): THREE.CanvasTexture {
  // 원기둥은 길이 방향이 그림의 세로다.
  const texture = canvasTexture(8, 96, (c, w, h) => {
    const colors = ['#3f7fd0', '#f7f7f2', '#e2574c', '#f7f7f2'];
    colors.forEach((color, i) => {
      c.fillStyle = color;
      c.fillRect(0, (i * h) / colors.length, w, h / colors.length);
    });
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

  // ---------- 레인 선(바닥)과 레인 줄(물 위) ----------
  const laneW = pool.laneWidth ?? Wd / pool.lanes;
  // 레인 뒤에 노는 물이 남으면 그 경계에도 줄을 친다.
  const lastRope = laneW * pool.lanes < Wd - 0.05 ? pool.lanes : pool.lanes - 1;
  const lineMat = mat(0x2f6fb5, { rough: 0.5 });
  for (let i = 0; i < pool.lanes; i++) {
    const z = z0 + laneW * (i + 0.5);
    put(g, box(L - 2.0, 0.006, 0.14), lineMat, [cx, -depth + 0.006, z], { cast: false });
    for (const end of [x0 + 1.0, x1 - 1.0]) put(g, box(0.14, 0.006, 0.6), lineMat, [end, -depth + 0.006, z], { cast: false });
  }
  const ropeMap = ropeTexture();
  ropeMap.repeat.set(1, L / 1.6);
  const ropeMat = new THREE.MeshStandardMaterial({ map: ropeMap, roughness: 0.55 });
  const ropes: THREE.Mesh[] = [];
  for (let i = 1; i <= lastRope; i++) {
    const rope = put(g, cyl(0.04, 0.04, L - 0.1, 10), ropeMat, [cx, WATER_Y + 0.012, z0 + laneW * i], { rot: [0, 0, Math.PI / 2] });
    ropes.push(rope);
  }

  // ---------- 물 ----------
  const ripples = rippleTexture();
  ripples.repeat.set(L / 3.2, Wd / 3.2);
  const waterMat = new THREE.MeshStandardMaterial({
    map: ripples,
    color: 0xffffff,
    transparent: true,
    opacity: 0.58,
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
