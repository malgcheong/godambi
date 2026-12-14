// 수영장: 바닥에 판 웅덩이의 안벽과 바닥 타일, 레인 선, 레인 줄, 물, 가장자리 돌.
// 받침과 바닥에 구멍을 내는 것은 room.ts 가 한다(여기서는 구멍 모양만 만들어 준다).

import * as THREE from 'three';
import type { BuildCtx } from './furniture';
import { box, canvasTexture, cyl, mat, put, rbox } from './kit';
import type { PoolDef } from './scene-data';
import { SKIN, glintLight, skinTexture } from './skin';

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
  const big = 0.044;
  const neck = 0.02;
  const points: THREE.Vector2[] = [];
  const tint: THREE.Color[] = [];
  const red = new THREE.Color(0xd9766c);
  const blue = new THREE.Color(0x6f9fd2);
  const white = new THREE.Color(0xf7f7f2);
  const yellow = new THREE.Color(0xe9cf7a);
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

// 배영 깃발: 줄에 매달린 세모 깃발들. 줄은 z 방향이고 깃발은 아래로 늘어진다(원점은 줄 한가운데).
function flagGeometry(length: number): THREE.BufferGeometry {
  const pitch = 0.3;
  const count = Math.max(4, Math.floor(length / pitch));
  const w = 0.2;
  const h = 0.2;
  const palette = [new THREE.Color(0x2f5fb8), new THREE.Color(0xffffff), new THREE.Color(0x8cc8f0)];
  const pos: number[] = [];
  const col: number[] = [];
  for (let i = 0; i < count; i++) {
    const z = -((count - 1) * pitch) / 2 + i * pitch;
    pos.push(0, 0, z - w / 2, 0, 0, z + w / 2, 0, -h, z);
    const color = palette[i % palette.length];
    for (let k = 0; k < 3; k++) col.push(color.r, color.g, color.b);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  // 얇은 천이라 어느 쪽에서 봐도 바닥처럼 고르게 밝도록 법선을 위로 둔다.
  const up = new Float32Array(pos.length);
  for (let i = 1; i < up.length; i += 3) up[i] = 1;
  geo.setAttribute('normal', new THREE.BufferAttribute(up, 3));
  return geo;
}

// 수준 입간판에 쓰는 이름(카메라에 가까운 레인부터).
const LEVELS = ['초급', '중급', '상급', '마스터'];

// 입간판의 검은 판: 흰 글자를 위에서 아래로 한 자씩 쓴다.
function levelTexture(name: string): THREE.CanvasTexture {
  return canvasTexture(136, 216, (c, w, h) => {
    c.fillStyle = '#14161b';
    c.fillRect(0, 0, w, h);
    c.fillStyle = '#ffffff';
    const chars = [...name];
    const size = chars.length > 2 ? 64 : 88;
    c.font = `900 ${size}px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    const step = chars.length > 2 ? 66 : 96;
    chars.forEach((ch, i) => c.fillText(ch, w / 2, h / 2 + (i - (chars.length - 1) / 2) * step + 4));
  });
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
    // 그림 질감은 한 장에 잔타일이 8칸씩 들어 있다.
    const map = SKIN ? skinTexture('basin') : basinTexture();
    map.repeat.set(SKIN ? w / 2.4 : w / 1.2, SKIN ? h / 2.4 : h / 1.2);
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
  const lineMat = mat(0x14171c, { rough: 0.45 });
  // 레인 뒤에 남는 물(자유 수영 칸)에도 바닥 선을 긋는다.
  const strips = Math.max(pool.lanes, Math.floor((Wd + 0.05) / laneW));
  const lineW = 0.2;
  // 바닥 레인 선은 물 바로 위에 짙은 청록 막으로 옅게 그린다(새까맣고 굵으면 헤엄치는 구성원보다 눈에 띈다). 바닥에 그으면 물빛에 물들어 청록이 되고,
  // 비스듬히 내려다보는 카메라 탓에 화면에서는 레인 줄 밑으로 밀려 가려진다(카메라가 고정이라 물 위에 그려도 바닥 선으로 보인다).
  const inkMat = new THREE.MeshBasicMaterial({ color: 0x0a3442, transparent: true, opacity: 0.5, depthWrite: false, toneMapped: false });
  const ink = (w: number, d: number, x: number, z: number): void => {
    const mesh = put(g, new THREE.PlaneGeometry(w, d), inkMat, [x, WATER_Y + 0.002, z], { rot: [-Math.PI / 2, 0, 0], cast: false, receive: false });
    mesh.renderOrder = 3;
    mesh.userData.noAO = true;
  };
  for (let i = 0; i < strips; i++) {
    const z = z0 + laneW * (i + 0.5);
    // 선은 벽에서 조금 못 미쳐 T 자로 끝난다. 가로 막대는 긴 선과 겹치지 않게 양쪽 날개만 그린다(겹치면 더 짙어진다).
    ink(L - 1.6, lineW, cx, z);
    for (const end of [x0 + 0.8, x1 - 0.8]) {
      for (const side of [-1, 1]) ink(lineW, (0.62 - lineW) / 2, end, z + (side * (0.62 + lineW)) / 4);
    }
    // 양 끝 벽의 십자(턴 표시).
    for (const [wx, dir] of [[x0 + 0.008, 1], [x1 - 0.008, -1]] as const) {
      put(g, box(0.006, depth - bandH - 0.1, lineW), lineMat, [wx, -(depth + bandH) / 2 + 0.02, z], { cast: false });
      put(g, box(0.006, lineW * 0.8, 0.56), lineMat, [wx + dir * 0.001, -bandH - 0.16, z], { cast: false });
    }
  }
  const ropeMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42 });
  const steel = mat(SKIN ? 0xb9cbe6 : 0xc9d0d6, { rough: 0.3, metal: SKIN ? 0.3 : 0.6 });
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
  const ripples = SKIN ? skinTexture('water') : rippleTexture(0.4);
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
  ctx.fixtures.sheens.push(waterMat);
  const water = put(g, new THREE.PlaneGeometry(L, Wd), waterMat, [cx, WATER_Y, cz], { rot: [-Math.PI / 2, 0, 0], cast: false });
  water.userData.noAO = true;
  water.renderOrder = 2;
  // 그림 질감: 물 위에 햇빛 반짝임을 얹는다(밤에는 거의 꺼진다).
  const glints = SKIN ? glintLight() : null;
  if (glints) {
    glints.repeat.set(L / 3, Wd / 3);
    const glintMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: glints, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    ctx.fixtures.glows.push({ material: glintMat, day: 1.5, night: 0.2 });
    const shine = put(g, new THREE.PlaneGeometry(L, Wd), glintMat, [cx, WATER_Y + 0.004, cz], { rot: [-Math.PI / 2, 0, 0], cast: false, receive: false });
    shine.userData.noAO = true;
    shine.renderOrder = 3;
  }
  ctx.fixtures.tickers.push((time) => {
    ripples.offset.set(time * 0.035, Math.sin(time * 0.31) * 0.06);
    glints?.offset.set(-time * 0.02, time * 0.012);
    ropes.forEach((rope, i) => {
      rope.position.y = WATER_Y + 0.012 + 0.006 * Math.sin(time * 1.7 + i * 1.3);
    });
  });

  // ---------- 배영 깃발 줄 ----------
  // 양 끝 벽에서 조금 들어온 자리에 물을 가로질러 건다(배영할 때 벽이 가까웠음을 안다).
  const flagY = 1.15;
  const poleZ = [z0 - 0.3, z1 + 0.3];
  // 기둥은 가늘고 옅게: 안에서 볼 때 가까운 기둥이 수면과 이름표를 검게 가로지르지 않게 한다.
  const pole = mat(0xa9b8c4, { rough: 0.45, metal: 0.1 });
  const flagMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide });
  const flagGeo = flagGeometry(poleZ[1] - poleZ[0] - 0.2);
  for (const fx of [x0 + 1.5, x1 - 1.5]) {
    for (const pz of poleZ) {
      put(g, cyl(0.011, 0.013, flagY + 0.06, 10), pole, [fx, (flagY + 0.06) / 2, pz], { cast: false });
      put(g, cyl(0.055, 0.065, 0.02, 12), pole, [fx, 0.01, pz], { cast: false });
    }
    put(g, cyl(0.005, 0.005, poleZ[1] - poleZ[0], 6), pole, [fx, flagY, (poleZ[0] + poleZ[1]) / 2], { rot: [Math.PI / 2, 0, 0], cast: false });
    put(g, flagGeo, flagMat, [fx, flagY, (poleZ[0] + poleZ[1]) / 2], { cast: false });
  }

  // ---------- 수준 입간판 ----------
  // 레인 끝 물가에 세우는 노란 접이식 입간판(검은 판에 흰 글자를 세로로 쓴다). 카메라에 가까운 레인부터 초급이다.
  // 들어가는 자리(레인 한가운데)를 피해 레인 뒤쪽 가장자리에 둔다.
  if (pool.lanes === LEVELS.length) {
    const yellow = mat(0xf4b41a, { rough: 0.6 });
    const boardH = 0.78;
    const lean = 0.2;
    LEVELS.forEach((name, n) => {
      const z = z0 + laneW * (pool.lanes - n - 0.5) - 0.42;
      const sign = new THREE.Group();
      sign.position.set(x1 + 0.5, 0, z);
      // 한 면은 수영장 바깥을, 다른 면은 물 쪽을 본다.
      sign.rotation.y = Math.PI / 2;
      sign.scale.setScalar(0.6);
      g.add(sign);
      const plate = new THREE.MeshStandardMaterial({ map: levelTexture(name), roughness: 0.7 });
      for (const side of [1, -1]) {
        // 두 판이 꼭대기에서 만나 아래로 벌어진다.
        const leaf = new THREE.Group();
        leaf.position.set(0, (boardH / 2) * Math.cos(lean), side * (boardH / 2) * Math.sin(lean));
        leaf.rotation.x = -side * lean;
        sign.add(leaf);
        put(leaf, rbox(0.46, boardH, 0.026, 0.01), yellow, [0, 0, 0]);
        // 글자판은 두 판 바깥 면에 모두 붙여 물가 양쪽에서 읽힌다.
        put(leaf, new THREE.PlaneGeometry(0.34, 0.54), plate, [0, 0.04, side * 0.0145], { rot: [0, side === 1 ? 0 : Math.PI, 0], cast: false });
      }
    });
  }

  // ---------- 가장자리 돌 ----------
  const stone = mat(SKIN ? 0xeaf1fb : 0xfaf8f2, { rough: 0.7 });
  const rim = 0.2;
  put(g, rbox(L + rim * 2, 0.035, rim, 0.015), stone, [cx, 0.0175, z0 - rim / 2]);
  put(g, rbox(L + rim * 2, 0.035, rim, 0.015), stone, [cx, 0.0175, z1 + rim / 2]);
  put(g, rbox(rim, 0.035, Wd, 0.015), stone, [x0 - rim / 2, 0.0175, cz]);
  put(g, rbox(rim, 0.035, Wd, 0.015), stone, [x1 + rim / 2, 0.0175, cz]);
}
