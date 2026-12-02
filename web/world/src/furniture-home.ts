// 집에만 있는 가구: TV, 침대, 주방, 욕실, 놀이방, 현관.
// 규칙은 furniture.ts 와 같다: 바닥 한가운데가 원점이고 「앞」은 +z 이다.

import * as THREE from 'three';
import type { BuildCtx, CatalogEntry, LocalSpot } from './furniture';
import { withGroups } from './furniture';
import { PAL, ball, box, cyl, mat, put, rbox, slab, torus } from './kit';
import type { FurnitureDef, HomeFurnitureKind } from './scene-data';

const WOOD = mat(PAL.wood);
const WOOD_DARK = mat(PAL.woodDark);
const WOOD_LIGHT = mat(PAL.woodLight);
const WHITE = mat(PAL.white, { rough: 0.5 });
const CERAMIC = mat(0xfdfcf8, { rough: 0.25 });
const CHARCOAL = mat(PAL.charcoal, { rough: 0.55 });
const STEEL = mat(PAL.steel, { rough: 0.4, metal: 0.25 });
const WATER = mat(0xa9d4e6, { rough: 0.15 });
const NONE: LocalSpot[] = [];

// 부드러운 자리(소파, 침대, 바닥)에서는 책상 자세 대신 휴대폰이나 태블릿을 본다.
export const SOFT_WORK = { think: 'phone', type: 'phone', read: 'phone' } as const;

function buildTv(ctx: BuildCtx, g: THREE.Group, live: THREE.Group): void {
  // 낮은 장.
  put(g, rbox(1.9, 0.36, 0.42, 0.04), WOOD, [0, 0.24, 0]);
  for (const x of [-0.8, 0.8]) put(g, box(0.07, 0.07, 0.3), WOOD_DARK, [x, 0.035, 0], { cast: false });
  for (const x of [-0.47, 0.47]) put(g, rbox(0.86, 0.26, 0.03, 0.012, 1), WOOD_LIGHT, [x, 0.24, 0.212], { cast: false });
  // 화면.
  put(g, rbox(0.55, 0.03, 0.24, 0.01, 1), CHARCOAL, [0, 0.435, 0]);
  put(g, rbox(0.1, 0.14, 0.05, 0.01, 1), CHARCOAL, [0, 0.5, -0.03]);
  put(g, rbox(1.56, 0.9, 0.06, 0.025), CHARCOAL, [0, 1.02, 0]);
  const screen = new THREE.MeshStandardMaterial({ color: 0x0c0f16, emissive: 0x000000, emissiveIntensity: 1, roughness: 0.35 });
  put(live, new THREE.PlaneGeometry(1.48, 0.82), screen, [0, 1.02, 0.032], { cast: false, receive: false });
  // 화면 앞 바닥에 번지는 빛(밤에 잘 보인다).
  const spill = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
  const pool = put(live, new THREE.CircleGeometry(1.25, 28), spill, [0, 0.012, 1.25], { rot: [-Math.PI / 2, 0, 0], cast: false, receive: false, scale: [1, 0.8, 1] });
  pool.userData.noAO = true;
  // 소품.
  put(g, rbox(0.2, 0.05, 0.14, 0.01, 1), CHARCOAL, [0.7, 0.445, 0.05], { cast: false });
  put(g, cyl(0.05, 0.06, 0.16, 12), mat(PAL.terracotta), [-0.72, 0.5, 0.02]);

  const color = new THREE.Color();
  let level = 0;
  ctx.fixtures.tickers.push((time, dt) => {
    level += ((ctx.fixtures.flags.tv ? 1 : 0) - level) * Math.min(1, dt * 3);
    // 장면이 바뀌듯 색이 천천히 흐르고 가끔 번쩍인다.
    const hue = (time * 0.035 + 0.55 + 0.08 * Math.sin(time * 0.9)) % 1;
    const flick = 0.82 + 0.18 * Math.sin(time * 2.3) * Math.sin(time * 0.7);
    color.setHSL(hue, 0.38, 0.5 * flick);
    screen.emissive.copy(color).multiplyScalar(level * 1.15);
    spill.color.copy(color).multiplyScalar(level * 0.22);
    pool.visible = level > 0.02;
  });
}

function buildBed(def: FurnitureDef, g: THREE.Group): void {
  const [w, d] = def.size ?? [1.7, 2.1];
  const blanket = mat(def.color ?? PAL.sofa, { rough: 1 });
  // 틀, 매트리스, 머리판(머리 쪽이 -z).
  put(g, rbox(w + 0.08, 0.26, d + 0.06, 0.05), WOOD, [0, 0.16, 0]);
  put(g, rbox(w, 0.2, d - 0.04, 0.08), mat(PAL.white, { rough: 1 }), [0, 0.37, 0.01]);
  put(g, rbox(w + 0.1, 0.85, 0.1, 0.045), WOOD_DARK, [0, 0.46, -d / 2 - 0.02]);
  // 이불은 발 쪽 3분의 2 를 덮는다.
  put(g, rbox(w + 0.04, 0.1, d * 0.62, 0.05), blanket, [0, 0.46, d * 0.19]);
  put(g, rbox(w + 0.04, 0.06, 0.2, 0.03), mat(PAL.cream, { rough: 1 }), [0, 0.5, -d * 0.115]);
  // 베개.
  const pillows = w > 1.4 ? [-w * 0.24, w * 0.24] : [0];
  for (const x of pillows) put(g, rbox(Math.min(0.62, w * 0.42), 0.13, 0.38, 0.06), mat(PAL.cream, { rough: 1 }), [x, 0.52, -d / 2 + 0.3], { rot: [0.12, 0, 0] });
}

function buildCounter(def: FurnitureDef, g: THREE.Group): void {
  const [w, d] = def.size ?? [2, 0.62];
  const kind = def.variant ?? 0;
  const TOP = 0.86;
  const island = kind === 3;
  put(g, rbox(w, TOP - 0.1, d - 0.04, 0.03), island ? WOOD : WHITE, [0, (TOP - 0.1) / 2 + 0.06, 0]);
  put(g, box(w - 0.06, 0.06, d - 0.12), CHARCOAL, [0, 0.03, 0], { cast: false });
  put(g, rbox(w + 0.04, 0.05, d + 0.03, 0.02), island ? WOOD_LIGHT : mat(0xe9e2d6, { rough: 0.35 }), [0, TOP - 0.025, 0]);
  // 문짝과 손잡이(앞면).
  const doors = Math.max(2, Math.round(w / 0.55));
  for (let i = 0; i < doors; i++) {
    const x = -w / 2 + (w / doors) * (i + 0.5);
    put(g, rbox(w / doors - 0.04, TOP - 0.24, 0.02, 0.012, 1), island ? WOOD_LIGHT : mat(0xf3ede2, { rough: 0.6 }), [x, TOP / 2 + 0.01, d / 2 - 0.012], { cast: false });
    put(g, rbox(0.1, 0.018, 0.02, 0.006, 1), STEEL, [x, TOP - 0.2, d / 2 + 0.006], { cast: false });
  }
  if (kind === 1) {
    // 개수대와 수도꼭지.
    put(g, rbox(0.62, 0.02, 0.4, 0.01, 1), STEEL, [0.3, TOP + 0.002, 0.02], { cast: false });
    put(g, rbox(0.52, 0.03, 0.3, 0.02, 1), mat(0x9aa3ad, { rough: 0.3, metal: 0.3 }), [0.3, TOP - 0.004, 0.03], { cast: false });
    put(g, cyl(0.018, 0.018, 0.24, 8), STEEL, [0.3, TOP + 0.12, -0.2]);
    put(g, cyl(0.015, 0.015, 0.16, 8), STEEL, [0.3, TOP + 0.23, -0.13], { rot: [Math.PI / 2, 0, 0], cast: false });
    // 식기 건조대와 화분.
    put(g, rbox(0.4, 0.12, 0.3, 0.02, 1), WOOD_LIGHT, [-0.55, TOP + 0.06, 0]);
    for (let i = 0; i < 3; i++) put(g, cyl(0.11, 0.11, 0.012, 16), CERAMIC, [-0.66 + i * 0.1, TOP + 0.2, 0], { rot: [0, 0, Math.PI / 2 - 0.2], cast: false });
    put(g, cyl(0.07, 0.055, 0.12, 12), mat(PAL.terracotta), [-w / 2 + 0.22, TOP + 0.06, -0.1]);
    put(g, ball(0.1, 10, 8), mat(PAL.leaf), [-w / 2 + 0.22, TOP + 0.2, -0.1]);
  } else if (kind === 2) {
    // 가스레인지와 냄비, 주전자.
    put(g, rbox(0.72, 0.02, 0.48, 0.01, 1), CHARCOAL, [0, TOP + 0.002, 0], { cast: false });
    for (const x of [-0.18, 0.18]) put(g, torus(0.09, 0.012, Math.PI * 2, 16), mat(0x22252c), [x, TOP + 0.02, 0], { rot: [Math.PI / 2, 0, 0], cast: false });
    put(g, cyl(0.13, 0.12, 0.13, 16), mat(PAL.coral, { rough: 0.4 }), [-0.18, TOP + 0.09, 0]);
    put(g, cyl(0.135, 0.135, 0.015, 16), mat(PAL.coral, { rough: 0.4 }), [-0.18, TOP + 0.165, 0], { cast: false });
    put(g, ball(0.022, 8, 6), CHARCOAL, [-0.18, TOP + 0.19, 0], { cast: false });
    put(g, ball(0.1, 14, 10), STEEL, [0.62, TOP + 0.09, 0.02], { scale: [1, 0.85, 1] });
    put(g, rbox(0.3, 0.26, 0.24, 0.03), WHITE, [-0.75, TOP + 0.13, -0.05]);
  } else if (kind === 3) {
    // 조리대 위: 도마, 채소 그릇, 믹싱볼.
    put(g, rbox(0.42, 0.025, 0.28, 0.01, 1), WOOD_DARK, [-0.1, TOP + 0.012, -0.08], { rot: [0, 0.15, 0], cast: false });
    put(g, ball(0.045, 10, 8), mat(0xe2574c, { rough: 0.5 }), [-0.2, TOP + 0.06, -0.1]);
    put(g, rbox(0.14, 0.035, 0.035, 0.015, 1), mat(0xf08a3c, { rough: 0.6 }), [-0.02, TOP + 0.04, -0.05], { rot: [0, 0.6, 0], cast: false });
    put(g, cyl(0.15, 0.09, 0.1, 18), CERAMIC, [0.48, TOP + 0.05, 0.1]);
    put(g, ball(0.11, 12, 8), mat(PAL.leafLight, { rough: 0.9 }), [0.48, TOP + 0.1, 0.1], { scale: [1, 0.5, 1], cast: false });
    put(g, cyl(0.06, 0.05, 0.14, 12), mat(PAL.mustard, { rough: 0.5 }), [-0.62, TOP + 0.07, 0.15]);
  }
}

function buildFridge(g: THREE.Group): void {
  const body = mat(0xdfe4ea, { rough: 0.35, metal: 0.15 });
  put(g, rbox(0.8, 1.86, 0.72, 0.05), body, [0, 0.93, 0]);
  put(g, box(0.78, 0.012, 0.02), CHARCOAL, [0, 1.18, 0.36], { cast: false });
  for (const [y, h] of [[1.5, 0.36], [0.62, 0.6]] as const) put(g, rbox(0.03, h, 0.035, 0.012, 1), STEEL, [-0.3, y, 0.375], { cast: false });
  // 문에 붙여 둔 그림과 자석.
  put(g, box(0.16, 0.2, 0.006), mat(PAL.cream), [0.12, 1.5, 0.364], { rot: [0, 0, 0.08], cast: false });
  for (const [x, y, c] of [[0.12, 1.61, PAL.coral], [0.26, 1.42, PAL.mustard], [-0.02, 1.38, PAL.teal]] as const) {
    put(g, cyl(0.02, 0.02, 0.01, 8), mat(c), [x, y, 0.368], { rot: [Math.PI / 2, 0, 0], cast: false });
  }
}

function buildDiningTable(g: THREE.Group): void {
  put(g, cyl(0.62, 0.62, 0.05, 32), WOOD_LIGHT, [0, 0.72, 0]);
  put(g, cyl(0.06, 0.08, 0.68, 12), WOOD_DARK, [0, 0.35, 0]);
  put(g, cyl(0.3, 0.34, 0.04, 20), WOOD_DARK, [0, 0.02, 0]);
  // 과일 그릇.
  put(g, cyl(0.16, 0.1, 0.07, 18), CERAMIC, [0, 0.78, 0]);
  for (const [x, z, c] of [[-0.05, 0.02, 0xe2574c], [0.06, -0.03, PAL.mustard], [0.01, 0.07, 0x8fbf5a]] as const) put(g, ball(0.05, 10, 8), mat(c, { rough: 0.5 }), [x, 0.84, z], { cast: false });
  // 의자 넷.
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + Math.PI / 4;
    const chair = new THREE.Group();
    chair.position.set(Math.sin(a) * 0.86, 0, Math.cos(a) * 0.86);
    chair.rotation.y = a + Math.PI;
    put(chair, rbox(0.4, 0.05, 0.4, 0.02, 1), WOOD, [0, 0.42, 0]);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) put(chair, cyl(0.02, 0.018, 0.42, 6), WOOD_DARK, [sx * 0.16, 0.21, sz * 0.16], { cast: false });
    put(chair, rbox(0.4, 0.34, 0.04, 0.02, 1), WOOD, [0, 0.66, -0.19], { rot: [-0.08, 0, 0] });
    g.add(chair);
  }
}

function buildToilet(g: THREE.Group): void {
  put(g, rbox(0.36, 0.34, 0.2, 0.05), CERAMIC, [0, 0.55, -0.2]);
  put(g, rbox(0.38, 0.03, 0.22, 0.012, 1), CERAMIC, [0, 0.735, -0.2], { cast: false });
  put(g, cyl(0.17, 0.12, 0.36, 18), CERAMIC, [0, 0.18, 0.06], { scale: [1, 1, 1.25] });
  put(g, cyl(0.19, 0.19, 0.035, 20), CERAMIC, [0, 0.375, 0.06], { scale: [1, 1, 1.22], cast: false });
  put(g, rbox(0.05, 0.02, 0.03, 0.008, 1), STEEL, [0.14, 0.7, -0.09], { cast: false });
}

function buildBathtub(def: FurnitureDef, g: THREE.Group): void {
  const [w, d] = def.size ?? [1.6, 0.75];
  put(g, rbox(w, 0.52, d, 0.12), CERAMIC, [0, 0.26, 0]);
  put(g, rbox(w - 0.16, 0.02, d - 0.16, 0.008, 1), WATER, [0, 0.5, 0], { cast: false });
  put(g, cyl(0.02, 0.02, 0.14, 8), STEEL, [-w / 2 + 0.14, 0.6, 0]);
  put(g, cyl(0.016, 0.016, 0.1, 8), STEEL, [-w / 2 + 0.18, 0.66, 0], { rot: [0, 0, Math.PI / 2], cast: false });
  // 오리.
  put(g, ball(0.05, 10, 8), mat(PAL.mustard, { rough: 0.5 }), [0.2, 0.54, 0.05], { cast: false });
  put(g, ball(0.032, 10, 8), mat(PAL.mustard, { rough: 0.5 }), [0.235, 0.59, 0.05], { cast: false });
}

function buildWashbasin(g: THREE.Group): void {
  put(g, rbox(0.72, 0.7, 0.44, 0.03), WHITE, [0, 0.4, 0]);
  put(g, rbox(0.76, 0.05, 0.48, 0.02), CERAMIC, [0, 0.775, 0]);
  put(g, cyl(0.16, 0.12, 0.03, 18), mat(0xcfd8e0, { rough: 0.25 }), [0, 0.795, 0.04], { cast: false });
  put(g, cyl(0.014, 0.014, 0.16, 8), STEEL, [0, 0.88, -0.14]);
  // 거울(벽이 낮아도 서 있게 뒤판에 붙인다).
  put(g, rbox(0.62, 0.78, 0.04, 0.02), WOOD_LIGHT, [0, 1.42, -0.2]);
  put(g, new THREE.PlaneGeometry(0.54, 0.7), mat(0xbcd3e2, { rough: 0.1, metal: 0.4 }), [0, 1.42, -0.178], { cast: false });
  put(g, rbox(0.06, 0.26, 0.04, 0.012, 1), WOOD_LIGHT, [0, 0.92, -0.2], { cast: false });
}

function buildWardrobe(def: FurnitureDef, g: THREE.Group): void {
  const [w, d] = def.size ?? [1.6, 0.56];
  put(g, rbox(w, 1.92, d, 0.04), WOOD, [0, 0.98, 0]);
  const doors = Math.max(2, Math.round(w / 0.55));
  for (let i = 0; i < doors; i++) {
    const x = -w / 2 + (w / doors) * (i + 0.5);
    put(g, rbox(w / doors - 0.03, 1.78, 0.02, 0.012, 1), WOOD_LIGHT, [x, 0.99, d / 2 + 0.002], { cast: false });
    const side = i % 2 === 0 ? 1 : -1;
    put(g, rbox(0.02, 0.16, 0.025, 0.008, 1), WOOD_DARK, [x + side * (w / doors / 2 - 0.07), 1.0, d / 2 + 0.02], { cast: false });
  }
  put(g, box(w - 0.06, 0.06, d - 0.08), WOOD_DARK, [0, 0.03, 0], { cast: false });
}

function buildPlayMat(def: FurnitureDef, g: THREE.Group): void {
  const [w, d] = def.size ?? [2.1, 2.1];
  const colors = [0xf4b5a8, 0xf6dc9a, 0xa9d8c4, 0xa9c8ec, 0xf6dc9a, 0xf4b5a8, 0xa9d8c4, 0xa9c8ec, 0xf4b5a8];
  for (let i = 0; i < 9; i++) {
    const x = -w / 2 + (w / 3) * ((i % 3) + 0.5);
    const z = -d / 2 + (d / 3) * (Math.floor(i / 3) + 0.5);
    put(g, slab(w / 3 - 0.02, d / 3 - 0.02, 0.03, 0.05), mat(colors[i], { rough: 1 }), [x, 0.001, z], { cast: false });
  }
}

function buildToyBox(g: THREE.Group): void {
  put(g, rbox(0.66, 0.36, 0.46, 0.05), mat(PAL.teal, { rough: 0.9 }), [0, 0.18, 0]);
  put(g, box(0.58, 0.02, 0.38), mat(PAL.tealDark), [0, 0.35, 0], { cast: false });
  for (const [x, z, r, c] of [[-0.16, 0.02, 0.11, 0xe2574c], [0.1, -0.06, 0.09, PAL.mustard], [0.18, 0.1, 0.07, 0x7fb2e5]] as const) put(g, ball(r, 12, 8), mat(c, { rough: 0.6 }), [x, 0.38 + r * 0.5, z]);
  // 옆에 쌓아 둔 블록.
  const blocks: Array<[number, number, number, number]> = [[0.62, 0.06, 0.1, 0xe2574c], [0.76, 0.06, 0.08, 0x7fb2e5], [0.69, 0.18, 0.09, PAL.mustard], [0.66, 0.3, 0.1, 0x8fbf5a]];
  for (const [x, y, z, c] of blocks) put(g, rbox(0.12, 0.12, 0.12, 0.02, 1), mat(c, { rough: 0.7 }), [x, y, z], { rot: [0, x * 3, 0] });
}

function buildLowTable(g: THREE.Group): void {
  put(g, cyl(0.42, 0.42, 0.04, 28), WOOD_LIGHT, [0, 0.3, 0]);
  for (let i = 0; i < 3; i++) {
    const a = (i * Math.PI * 2) / 3;
    put(g, cyl(0.03, 0.025, 0.28, 8), WOOD_DARK, [Math.sin(a) * 0.28, 0.14, Math.cos(a) * 0.28], { cast: false });
  }
  // 그림 그리던 종이와 크레용.
  put(g, box(0.26, 0.004, 0.2), mat(PAL.white), [0.08, 0.323, 0.06], { rot: [0, 0.3, 0], cast: false });
  for (const [x, c] of [[-0.14, 0xe2574c], [-0.1, 0x7fb2e5], [-0.06, PAL.mustard]] as const) put(g, cyl(0.01, 0.01, 0.09, 6), mat(c), [x, 0.33, -0.1], { rot: [Math.PI / 2, 0, x * 4], cast: false });
  // 방석 둘.
  put(g, cyl(0.24, 0.24, 0.05, 20), mat(PAL.coral, { rough: 1 }), [-0.68, 0.025, 0], { cast: false });
  put(g, cyl(0.24, 0.24, 0.05, 20), mat(0x7fb2e5, { rough: 1 }), [0, 0.025, -0.68], { cast: false });
}

function buildShoeRack(g: THREE.Group): void {
  put(g, rbox(1.0, 0.5, 0.32, 0.03), WOOD, [0, 0.27, 0]);
  put(g, rbox(1.04, 0.04, 0.36, 0.015, 1), WOOD_LIGHT, [0, 0.53, 0]);
  for (const [x, c] of [[-0.3, 0xe2574c], [-0.08, PAL.charcoal], [0.18, PAL.mustard]] as const) {
    put(g, rbox(0.09, 0.06, 0.22, 0.03, 1), mat(c, { rough: 0.8 }), [x, 0.03, 0.34], { cast: false });
    put(g, rbox(0.09, 0.06, 0.22, 0.03, 1), mat(c, { rough: 0.8 }), [x + 0.11, 0.03, 0.36], { rot: [0, 0.2, 0], cast: false });
  }
}

function buildWasher(g: THREE.Group): void {
  put(g, rbox(0.64, 0.86, 0.6, 0.04), WHITE, [0, 0.45, 0]);
  put(g, torus(0.19, 0.03, Math.PI * 2, 20), STEEL, [0, 0.42, 0.3], { cast: false });
  put(g, cyl(0.17, 0.17, 0.02, 20), mat(0x6f8fb3, { rough: 0.2 }), [0, 0.42, 0.3], { rot: [Math.PI / 2, 0, 0], cast: false });
  put(g, rbox(0.36, 0.3, 0.28, 0.03), mat(PAL.linen, { rough: 1 }), [0.02, 1.03, 0]);
}

export const HOME_CATALOG: Record<HomeFurnitureKind, CatalogEntry> = {
  tv: {
    footprint: () => [{ x: 0, z: 0, w: 1.9, d: 0.42 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g, live) => buildTv(ctx, g, live)),
  },
  bed: {
    footprint: (def) => {
      const [w, d] = def.size ?? [1.7, 2.1];
      return [{ x: 0, z: -0.03, w: w + 0.1, d: d + 0.12 }];
    },
    // variant 1 이면 머리맡에 둘이 기대앉아 태블릿을 본다.
    spots: (def) => {
      if (def.variant !== 1) return NONE;
      const [w, d] = def.size ?? [1.7, 2.1];
      return [-1, 1].map((side) => ({
        kind: 'desk' as const,
        at: [side * (w / 2 + 0.42), -d / 2 + 0.75] as [number, number],
        facing: -side * 90,
        seat: { at: [side * w * 0.22, -d / 2 + 0.62] as [number, number], height: 0.5, facing: 0, dangle: false },
        act: SOFT_WORK,
      }));
    },
    build: (def, ctx) => withGroups(def, ctx, (g) => buildBed(def, g)),
  },
  counter: {
    footprint: (def) => {
      const [w, d] = def.size ?? [2, 0.62];
      return [{ x: 0, z: 0, w, d }];
    },
    // 조리대(variant 3)는 뒤에 서서 방 쪽을 보고 일한다.
    spots: (def) =>
      def.variant === 3
        ? [{ kind: 'desk', at: [0, -((def.size?.[1] ?? 0.8) / 2 + 0.3)], facing: 0, act: { think: 'cook', type: 'cook' } }]
        : NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildCounter(def, g)),
  },
  fridge: {
    footprint: () => [{ x: 0, z: 0, w: 0.8, d: 0.72 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildFridge(g)),
  },
  diningTable: {
    // 의자는 빼고 식탁만 길을 막는다(의자까지 막으면 조리대 뒤로 드나들 틈이 없어진다).
    footprint: () => [{ x: 0, z: 0, w: 0.96, d: 0.96 }],
    // 손님 자리 둘(의자에 앉는다).
    spots: () =>
      [0, 1].map((i) => {
        const a = (i === 0 ? 1 : 7) * (Math.PI / 4);
        const out: [number, number] = [Math.sin(a) * 1.25, Math.cos(a) * 1.25];
        const seat: [number, number] = [Math.sin(a) * 0.86, Math.cos(a) * 0.86];
        return {
          kind: 'desk' as const,
          at: out,
          facing: (a * 180) / Math.PI + 180,
          seat: { at: seat, height: 0.47, facing: (a * 180) / Math.PI + 180, dangle: true },
          act: SOFT_WORK,
        };
      }),
    build: (def, ctx) => withGroups(def, ctx, (g) => buildDiningTable(g)),
  },
  toilet: {
    footprint: () => [{ x: 0, z: -0.05, w: 0.44, d: 0.62 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildToilet(g)),
  },
  bathtub: {
    footprint: (def) => {
      const [w, d] = def.size ?? [1.6, 0.75];
      return [{ x: 0, z: 0, w, d }];
    },
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildBathtub(def, g)),
  },
  washbasin: {
    footprint: () => [{ x: 0, z: 0, w: 0.76, d: 0.48 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildWashbasin(g)),
  },
  wardrobe: {
    footprint: (def) => {
      const [w, d] = def.size ?? [1.6, 0.56];
      return [{ x: 0, z: 0, w, d }];
    },
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildWardrobe(def, g)),
  },
  playMat: {
    footprint: () => [],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildPlayMat(def, g)),
  },
  toyBox: {
    footprint: () => [
      { x: 0, z: 0, w: 0.66, d: 0.46 },
      { x: 0.68, z: 0.09, w: 0.3, d: 0.26 },
    ],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildToyBox(g)),
  },
  lowTable: {
    footprint: () => [{ x: 0, z: 0, w: 0.7, d: 0.7 }],
    // 방석 둘에 앉아 태블릿을 본다. 둘 다 얼굴이 카메라 쪽에서 보이는 방향이다.
    spots: () => [
      { kind: 'desk', at: [-1.05, 0.35], facing: 90, seat: { at: [-0.68, 0], height: 0.07, facing: 90, dangle: false }, act: SOFT_WORK },
      { kind: 'desk', at: [0.4, -1.05], facing: 0, seat: { at: [0, -0.68], height: 0.07, facing: 0, dangle: false }, act: SOFT_WORK },
    ],
    build: (def, ctx) => withGroups(def, ctx, (g) => buildLowTable(g)),
  },
  shoeRack: {
    footprint: () => [{ x: 0, z: 0.05, w: 1.04, d: 0.5 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildShoeRack(g)),
  },
  washer: {
    footprint: () => [{ x: 0, z: 0, w: 0.64, d: 0.6 }],
    spots: () => NONE,
    build: (def, ctx) => withGroups(def, ctx, (g) => buildWasher(g)),
  },
};
