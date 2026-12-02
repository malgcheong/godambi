// 방마다 하나씩 몸에 걸치는 것. 구성원을 색으로 구분한다(색은 구성원 색).
//   수영장: 수모   헬스장: 땀 밴드   클라이밍: 초크백(허리)   사무실: 꽃 머리핀
// 머리에 쓰는 것은 수모 파일 하나에서 만든다. 수모는 그 동물의 머리 곡면에 맞춰 만든 것이라(파일 좌표 = 동물 파일 좌표)
// 땀 밴드는 머리 겉면을 따라 두른 띠, 꽃은 수모 겉면 한 점에 붙인다. 초크백은 허리 겉면을 따라 벨트를 두르고 등 뒤 옆에 매단다.
// 파일이 없으면 아무것도 그리지 않는다.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export type Gear = 'cap' | 'band' | 'chalk' | 'flower';

// 머리가 아니라 허리뼈에 붙이는 것.
export const onWaist = (gear: Gear): boolean => gear === 'chalk';

// 방 이름(`?layout=` 값)에 맞는 것.
export function gearFor(layout: string): Gear | undefined {
  if (layout === 'office') return 'flower';
  if (layout === 'pool') return 'cap';
  if (layout === 'gym') return 'band';
  if (layout === 'climb') return 'chalk';
  return undefined;
}

// 수모 겉면: 이음매에서 갈라진 점을 하나로 합치고 점마다 바깥 방향(법선)을 구한 것.
const shapes = new Map<string, Promise<THREE.BufferGeometry | null>>();
function capShape(url: string): Promise<THREE.BufferGeometry | null> {
  let shape = shapes.get(url);
  if (!shape) {
    shape = new GLTFLoader().loadAsync(url).then(
      (gltf) => {
        let found: THREE.BufferGeometry | null = null;
        gltf.scene.updateWorldMatrix(true, true);
        gltf.scene.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (found || !mesh.isMesh) return;
          const geo = new THREE.BufferGeometry();
          geo.setAttribute('position', mesh.geometry.getAttribute('position').clone());
          if (mesh.geometry.index) geo.setIndex(mesh.geometry.index.clone());
          geo.applyMatrix4(mesh.matrixWorld);
          found = mergeVertices(geo, 1e-4);
          found.computeVertexNormals();
        });
        return found;
      },
      () => null,
    );
    shapes.set(url, shape);
  }
  return shape;
}

// 몸에 두르는 고리(땀 밴드, 초크백 벨트). 수모 파일은 구멍·겹친 변이 많아 삼각형을 오려 쓰면 가장자리가 들쭉날쭉하다.
// 그래서 머리 가운데를 축으로 둘레를 BINS 칸으로 나눠 칸마다 띠 높이와 그 높이의 겉면 반지름을 재고,
// 이웃과 고르게 편 뒤 그 둘레를 따라 매끈한 고리를 새로 짓는다.
//   pos: 잴 겉면의 점들(파일 좌표). base: 칸마다 띠의 기준 높이, 비우면 겉면의 가장 낮은 점(= 수모 아랫단).
//   from·to: 기준 높이에서 띠 아래·위까지, out: 겉면에서 띄우는 거리, thick: 띠 두께.
const BINS = 48;
const SEGMENTS = 96;
function ring(pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, center: THREE.Vector3, base: number[] | null, from: number, to: number, out: number, thick: number): THREE.BufferGeometry {
  const angleOf = (i: number) => (Math.atan2(pos.getZ(i) - center.z, pos.getX(i) - center.x) / (Math.PI * 2) + 1) % 1;
  const binOf = (i: number) => Math.floor(angleOf(i) * BINS) % BINS;
  const radius = (i: number) => Math.hypot(pos.getX(i) - center.x, pos.getZ(i) - center.z);
  let low = base;
  if (!low) {
    const found = new Array<number>(BINS).fill(Infinity);
    for (let i = 0; i < pos.count; i++) found[binOf(i)] = Math.min(found[binOf(i)], pos.getY(i));
    fillGaps(found);
    low = found;
  }
  const level = low;
  // 칸마다 띠 아래·위 높이에서의 반지름(그 높이 근처 점 가운데 가장 바깥).
  const rAt = (h: number) => {
    const r = new Array<number>(BINS).fill(-Infinity);
    for (let i = 0; i < pos.count; i++) {
      const b = binOf(i);
      if (Math.abs(pos.getY(i) - (level[b] + h)) < 0.012) r[b] = Math.max(r[b], radius(i));
    }
    fillGaps(r);
    return r;
  };
  const rLow = smooth(rAt(from));
  const rHigh = smooth(rAt(to));
  const heights = smooth(level);
  // 단면: 바깥 아래 → 바깥 위 → 안 위 → 안 아래 (모서리를 조금 굴린 여섯 점).
  const profile: Array<[number, number]> = [
    [0, 0.15],
    [0.25, 0],
    [0.75, 0],
    [1, 0.15],
    [1, 1],
    [0, 1],
  ];
  const ring: number[] = [];
  for (let s = 0; s <= SEGMENTS; s++) {
    const f = (s / SEGMENTS) * BINS - 0.5;
    const b0 = ((Math.floor(f) % BINS) + BINS) % BINS;
    const k = f - Math.floor(f);
    const lerp = (a: number[]) => a[b0] * (1 - k) + a[(b0 + 1) % BINS] * k;
    const theta = (s / SEGMENTS) * Math.PI * 2;
    const y0 = lerp(heights);
    const r0 = lerp(rLow);
    const r1 = lerp(rHigh);
    for (const [v, depth] of profile) {
      // v: 아래(0)~위(1), depth: 바깥(0)~안(1).
      const r = r0 + (r1 - r0) * v + out - thick * depth;
      const y = y0 + from + (to - from) * v;
      ring.push(center.x + Math.cos(theta) * r, y, center.z + Math.sin(theta) * r);
    }
  }
  const n = profile.length;
  const index: number[] = [];
  for (let s = 0; s < SEGMENTS; s++) {
    for (let p = 0; p < n; p++) {
      const a = s * n + p;
      const b = s * n + ((p + 1) % n);
      const c = (s + 1) * n + p;
      const d = (s + 1) * n + ((p + 1) % n);
      index.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(ring, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

// 값이 없는 칸은 양옆의 값 있는 칸 사이를 곧게 이어 채운다(꼬리를 뺀 자리처럼 넓게 빈 곳에 턱이 지지 않게).
function fillGaps(a: number[]): void {
  const n = a.length;
  const ok = a.findIndex((v) => Number.isFinite(v));
  if (ok < 0) {
    a.fill(0);
    return;
  }
  let last = ok;
  for (let k = 1; k <= n; k++) {
    const b = (ok + k) % n;
    if (!Number.isFinite(a[b])) continue;
    const gap = k - last + ok;
    const from = a[last % n];
    for (let g = 1; g < gap; g++) a[(last + g) % n] = from + ((a[b] - from) * g) / gap;
    last = ok + k;
  }
}

// 둘레를 따라 이웃과 고르게 편다(여러 번).
function smooth(a: number[], passes = 6): number[] {
  let cur = a.slice();
  for (let p = 0; p < passes; p++) cur = cur.map((v, b) => (cur[(b + cur.length - 1) % cur.length] + 2 * v + cur[(b + 1) % cur.length]) / 4);
  return cur;
}

// 꽃 머리핀: 꽃잎 다섯 장과 가운데 꽃술. 앞이 +z(머리 바깥).
function makeFlower(color: number): THREE.Group {
  const flower = new THREE.Group();
  const petalMat = new THREE.MeshStandardMaterial({ color, roughness: 0.55, emissive: color, emissiveIntensity: 0.08 });
  const petal = new THREE.SphereGeometry(1, 18, 12);
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2 + Math.PI / 2;
    const m = new THREE.Mesh(petal, petalMat);
    m.scale.set(0.046, 0.046, 0.02);
    m.position.set(Math.cos(a) * 0.05, Math.sin(a) * 0.05, 0);
    m.castShadow = true;
    flower.add(m);
  }
  // 꽃술은 노랑. 꽃잎이 노란 계열이면 묻히므로 흰색으로 바꾼다.
  const hsl = { h: 0, s: 0, l: 0 };
  new THREE.Color(color).getHSL(hsl);
  const yellowish = hsl.s > 0.25 && hsl.h > 0.08 && hsl.h < 0.2;
  const heart = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshStandardMaterial({ color: yellowish ? 0xfff8ec : 0xffd24a, roughness: 0.6 }));
  heart.scale.set(0.03, 0.03, 0.024);
  heart.position.z = 0.012;
  flower.add(heart);
  return flower;
}

// 초크백: 위가 열린 둥근 주머니. 원점은 주머니 윗단 가운데, 아래(-y)로 늘어진다. 안에는 흰 초크 가루.
const BAG_R = 0.074;
const BAG_H = 0.15;
function makeChalkBag(color: number): THREE.Group {
  const bag = new THREE.Group();
  const cloth = new THREE.MeshStandardMaterial({ color, roughness: 0.85, emissive: color, emissiveIntensity: 0.07 });
  // 옆모습: 바닥 가운데에서 둥글게 올라와 윗단에서 살짝 오므라든다.
  const side = [
    [0, -1],
    [0.45, -0.98],
    [0.8, -0.86],
    [0.97, -0.62],
    [1, -0.3],
    [0.96, 0],
  ].map(([r, y]) => new THREE.Vector2(r * BAG_R, y * BAG_H));
  const pouch = new THREE.Mesh(new THREE.LatheGeometry(side, 28), cloth);
  pouch.castShadow = true;
  // 윗단을 두른 테(조임 끈 자리)와 안에 든 초크.
  const cuff = new THREE.Mesh(new THREE.TorusGeometry(BAG_R * 0.96, 0.011, 10, 32), new THREE.MeshStandardMaterial({ color: 0x2f3338, roughness: 0.8 }));
  cuff.rotation.x = Math.PI / 2;
  const chalk = new THREE.Mesh(new THREE.SphereGeometry(BAG_R * 0.9, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xf6f3ec, roughness: 1 }));
  chalk.scale.y = 0.3;
  chalk.position.y = -0.012;
  bag.add(pouch, cuff, chalk);
  return bag;
}

// 머리핀 자리: 수모 겉면에서 머리 가운데로부터 `dir` 쪽으로 가장 멀리 나간 점과 그 법선.
function surfacePoint(geo: THREE.BufferGeometry, center: THREE.Vector3, dir: THREE.Vector3): { at: THREE.Vector3; normal: THREE.Vector3 } {
  const pos = geo.getAttribute('position');
  const nor = geo.getAttribute('normal');
  let best = 0;
  let score = -Infinity;
  const p = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i).sub(center).normalize();
    const s = p.dot(dir);
    if (s > score) {
      score = s;
      best = i;
    }
  }
  return { at: new THREE.Vector3().fromBufferAttribute(pos, best), normal: new THREE.Vector3().fromBufferAttribute(nor, best).normalize() };
}

// `gear` 를 파일 좌표에 놓은 묶음을 돌려준다(부르는 쪽이 머리뼈에 옮겨 붙인다). 모양은 파일을 읽은 뒤 채워진다.
// 땀 밴드 자리(파일 좌표): 이마 쪽 띠 가운데 높이. 뒤통수 쪽은 BAND_TILT 만큼 낮춘다.
const BAND_TILT = 0.025;
const BAND_HALF = 0.026;

// `head` 는 동물 몸의 겉면 점(파일 좌표). 땀 밴드는 수모가 아니라 머리 겉면에 맞춘다(수모는 옆으로 볼까지 내려와 있어 따라가면 챙처럼 벌어진다).
// `waist` 는 허리 높이 근처의 몸 겉면 점과 그 높이. 초크백 벨트를 여기에 두른다.
// 초크백 자리: 등 뒤(-x)에서 옆(+z)으로 조금 돌린 곳. 한가운데는 꼬리와 겹친다.
const BAG_DIR = new THREE.Vector3(-0.8, 0, 0.6).normalize();
const BELT_HALF = 0.02;
export function makeGear(
  gear: Gear,
  capUrl: string,
  headCenter: [number, number, number],
  color: number,
  head?: { pos: THREE.BufferAttribute; bandY: number },
  waist?: { pos: THREE.BufferAttribute; y: number; spine?: [number, number] },
): THREE.Group {
  const group = new THREE.Group();
  const center = new THREE.Vector3(...headCenter);
  if (gear === 'chalk') {
    if (waist && waist.pos.count > 0) group.add(...chalkSet(waist.pos, waist.y, color, waist.spine));
    return group;
  }
  void capShape(capUrl).then((geo) => {
    if (!geo) return;
    if (gear === 'cap') {
      const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.38, emissive: color, emissiveIntensity: 0.08 });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      group.add(mesh);
    } else if (gear === 'band') {
      if (!head) return;
      // 천이라 거칠게. 머리에 바로 감기므로 살짝만 띄운다.
      const level = Array.from({ length: BINS }, (_, b) => head.bandY - (BAND_TILT * (1 - Math.cos(((b + 0.5) / BINS) * Math.PI * 2))) / 2);
      const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.9, emissive: color, emissiveIntensity: 0.06 });
      const mesh = new THREE.Mesh(ring(head.pos, center, level, -BAND_HALF, BAND_HALF, 0.01, 0.03), mat);
      mesh.castShadow = true;
      group.add(mesh);
    } else {
      // 위·옆(왼쪽 귀 쪽)·조금 앞.
      const { at, normal } = surfacePoint(geo, center, new THREE.Vector3(0.25, 0.75, -0.6).normalize());
      const bow = makeFlower(color);
      bow.position.copy(at).addScaledVector(normal, 0.02);
      // 앞(+z)을 법선으로.
      const fwd = new THREE.Vector3(1, 0, 0);
      const xAxis = fwd.clone().addScaledVector(normal, -fwd.dot(normal)).normalize();
      const yAxis = new THREE.Vector3().crossVectors(normal, xAxis);
      bow.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, normal));
      group.add(bow);
    }
  });
  return group;
}

// 허리 벨트와 초크백(파일 좌표). 앞에서는 주머니가 안 보이므로 벨트도 구성원 색으로 한다.
// `spine` 은 허리뼈 자리. 몸통 가운데를 찾기 시작하는 곳이다.
function chalkSet(pos: THREE.BufferAttribute, y: number, color: number, spine?: [number, number]): THREE.Object3D[] {
  const atBelt = (i: number) => Math.abs(pos.getY(i) - y) <= 0.02;
  // 허리 가운데: 처음에는 허리뼈 자리(없으면 벨트 높이 점들의 x·z 범위 한가운데).
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    if (!atBelt(i)) continue;
    minX = Math.min(minX, pos.getX(i));
    maxX = Math.max(maxX, pos.getX(i));
    minZ = Math.min(minZ, pos.getZ(i));
    maxZ = Math.max(maxZ, pos.getZ(i));
  }
  if (!Number.isFinite(minX)) return [];
  const center = spine ? new THREE.Vector3(spine[0], y, spine[1]) : new THREE.Vector3((minX + maxX) / 2, y, (minZ + maxZ) / 2);
  // 몸통만 남긴다: 꼬리를 따라가면 벨트가 치마처럼 벌어지고, 굵은 꼬리가 허리 높이에서 몸통에 이어진 동물(레서판다)은
  // 가운데까지 꼬리 쪽으로 끌려가 벨트가 등 뒤에 뜬다. 그래서 둘레를 칸으로 나눠 칸마다 가장 먼 점을 재고,
  // 그 중간값(몸통 반지름)의 1.3배보다 멀리 나간 칸은 꼬리로 보고 뺀 뒤 남은 점들로 가운데를 다시 잡는다(세 번).
  const binOf = (i: number) => Math.floor((((Math.atan2(pos.getZ(i) - center.z, pos.getX(i) - center.x) / (Math.PI * 2)) % 1) + 1) * BINS) % BINS;
  const radius = (i: number) => Math.hypot(pos.getX(i) - center.x, pos.getZ(i) - center.z);
  let limit = Infinity;
  let far: number[] = [];
  for (let pass = 0; pass < 3; pass++) {
    far = new Array<number>(BINS).fill(0);
    for (let i = 0; i < pos.count; i++) if (atBelt(i)) far[binOf(i)] = Math.max(far[binOf(i)], radius(i));
    const seen = far.filter((r) => r > 0).sort((p, q) => p - q);
    limit = seen[Math.floor(seen.length / 2)] * 1.3;
    minX = minZ = Infinity;
    maxX = maxZ = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      if (!atBelt(i) || far[binOf(i)] > limit) continue;
      minX = Math.min(minX, pos.getX(i));
      maxX = Math.max(maxX, pos.getX(i));
      minZ = Math.min(minZ, pos.getZ(i));
      maxZ = Math.max(maxZ, pos.getZ(i));
    }
    if (!Number.isFinite(minX)) break;
    center.set((minX + maxX) / 2, y, (minZ + maxZ) / 2);
  }
  far = new Array<number>(BINS).fill(0);
  for (let i = 0; i < pos.count; i++) if (atBelt(i)) far[binOf(i)] = Math.max(far[binOf(i)], radius(i));
  const kept: number[] = [];
  for (let i = 0; i < pos.count; i++) if (far[binOf(i)] <= limit && radius(i) <= limit) kept.push(pos.getX(i), pos.getY(i), pos.getZ(i));
  const trunk = new THREE.Float32BufferAttribute(kept, 3);
  const level = new Array<number>(BINS).fill(y);
  const belt = new THREE.Mesh(ring(trunk, center, level, -BELT_HALF, BELT_HALF, 0.008, 0.02), new THREE.MeshStandardMaterial({ color, roughness: 0.85, emissive: color, emissiveIntensity: 0.07 }));
  belt.castShadow = true;
  // 주머니 자리: BAG_DIR 쪽 겉면에서 주머니 반지름만큼 바깥.
  let reach = 0;
  for (let i = 0; i < trunk.count; i++) {
    if (Math.abs(trunk.getY(i) - y) > 0.03) continue;
    const dx = trunk.getX(i) - center.x;
    const dz = trunk.getZ(i) - center.z;
    const len = Math.hypot(dx, dz);
    if (len > 0 && (dx * BAG_DIR.x + dz * BAG_DIR.z) / len > 0.96) reach = Math.max(reach, len);
  }
  const bag = makeChalkBag(color);
  bag.position.copy(center).addScaledVector(BAG_DIR, reach + BAG_R * 0.8);
  bag.position.y = y + BELT_HALF + 0.012;
  return [belt, bag];
}
