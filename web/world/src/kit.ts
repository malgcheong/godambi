// 장난감 같은 둥근 덩어리를 쌓기 위한 공용 도구: 재질, 모양, 배치, 한데 묶기.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const DEG = Math.PI / 180;

// 차분하게 맞춘 색 묶음. 가구와 벽은 여기 있는 색만 쓴다.
export const PAL = {
  wall: 0xfbf5ea,
  wallCap: 0xdfc9ad,
  wallTrim: 0xfffaf0,
  floorBase: 0xe3bf8c,
  base: 0xa9805f,
  wood: 0xd9a66c,
  woodDark: 0xb07a4b,
  woodDeep: 0x8a5d3b,
  woodLight: 0xeccb9b,
  cream: 0xf7efe2,
  linen: 0xefe4d0,
  white: 0xfbf7f0,
  charcoal: 0x3c404b,
  slate: 0x8f9db3,
  steel: 0xc9ced6,
  sofa: 0x7f9fc6,
  sofaDark: 0x6a8ab3,
  teal: 0x5fa39b,
  tealDark: 0x4b8a83,
  mustard: 0xe9b44c,
  coral: 0xea8a78,
  terracotta: 0xd07a55,
  terracottaDark: 0xb5633f,
  leaf: 0x6fae6c,
  leafDark: 0x4e8f5b,
  leafLight: 0x9ccb7e,
  soil: 0x6b4a36,
  catOrange: 0xeea45a,
  catCream: 0xf8e2c2,
  pink: 0xf2b6b0,
  books: [0xd98474, 0x7d99be, 0xe2b356, 0x8fb08a, 0xa08fae, 0xf2e6cf, 0xcf8052, 0x5c9a94],
} as const;

interface MatOpts {
  rough?: number;
  metal?: number;
  flat?: boolean;
}

const matCache = new Map<string, THREE.MeshStandardMaterial>();

// 같은 색과 성질이면 같은 재질을 돌려쓴다(나중에 한 덩어리로 묶기 위해서다).
export function mat(color: number, opts: MatOpts = {}): THREE.MeshStandardMaterial {
  const rough = opts.rough ?? 0.82;
  const metal = opts.metal ?? 0;
  const flat = opts.flat ?? false;
  const key = `${color}|${rough}|${metal}|${flat}`;
  let found = matCache.get(key);
  if (!found) {
    found = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, flatShading: flat });
    found.userData.cacheKey = key;
    matCache.set(key, found);
  }
  return found;
}

// 스스로 빛나는 재질. 밝기는 낮밤에 따라 바깥에서 바꾼다.
export function glowMat(color: number, emissive: number, intensity: number): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color,
    emissive,
    emissiveIntensity: intensity,
    roughness: 0.6,
  });
}

const geoCache = new Map<string, THREE.BufferGeometry>();

function cached(key: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry {
  let found = geoCache.get(key);
  if (!found) {
    found = make();
    geoCache.set(key, found);
  }
  return found;
}

// 모서리가 둥근 상자. 작은 소품은 `seg` 를 1 로 낮춰 삼각형을 아낀다.
export function rbox(w: number, h: number, d: number, r = 0.04, seg = 2): THREE.BufferGeometry {
  const radius = Math.min(r, w / 2 - 1e-4, h / 2 - 1e-4, d / 2 - 1e-4);
  return cached(`rb|${w}|${h}|${d}|${radius}|${seg}`, () => new RoundedBoxGeometry(w, h, d, seg, radius));
}

export function box(w: number, h: number, d: number): THREE.BufferGeometry {
  return cached(`b|${w}|${h}|${d}`, () => new THREE.BoxGeometry(w, h, d));
}

export function cyl(rTop: number, rBottom: number, h: number, seg = 20, open = false): THREE.BufferGeometry {
  return cached(`c|${rTop}|${rBottom}|${h}|${seg}|${open}`, () => new THREE.CylinderGeometry(rTop, rBottom, h, seg, 1, open));
}

export function ball(r: number, w = 20, h = 14): THREE.BufferGeometry {
  return cached(`s|${r}|${w}|${h}`, () => new THREE.SphereGeometry(r, w, h));
}

// 각진 면이 드러나는 덩어리(잎, 덤불에 쓴다).
export function facet(r: number, detail = 1): THREE.BufferGeometry {
  return cached(`i|${r}|${detail}`, () => new THREE.IcosahedronGeometry(r, detail));
}

export function capsule(r: number, len: number): THREE.BufferGeometry {
  return cached(`cp|${r}|${len}`, () => new THREE.CapsuleGeometry(r, len, 6, 14));
}

export function torus(r: number, tube: number, arc = Math.PI * 2, seg = 24): THREE.BufferGeometry {
  return cached(`t|${r}|${tube}|${arc}|${seg}`, () => new THREE.TorusGeometry(r, tube, 8, seg, arc));
}

// 위에서 보면 모서리가 둥근 납작한 판(러그, 상판, 매트).
export function slab(w: number, d: number, h: number, r: number): THREE.BufferGeometry {
  return cached(`sl|${w}|${d}|${h}|${r}`, () => {
    const rr = Math.min(r, w / 2, d / 2);
    const shape = new THREE.Shape();
    const x = -w / 2;
    const y = -d / 2;
    shape.moveTo(x + rr, y);
    shape.lineTo(x + w - rr, y);
    shape.absarc(x + w - rr, y + rr, rr, -Math.PI / 2, 0, false);
    shape.lineTo(x + w, y + d - rr);
    shape.absarc(x + w - rr, y + d - rr, rr, 0, Math.PI / 2, false);
    shape.lineTo(x + rr, y + d);
    shape.absarc(x + rr, y + d - rr, rr, Math.PI / 2, Math.PI, false);
    shape.lineTo(x, y + rr);
    shape.absarc(x + rr, y + rr, rr, Math.PI, Math.PI * 1.5, false);
    const bevel = Math.min(0.012, h / 3);
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: h - bevel * 2,
      bevelEnabled: true,
      bevelSize: bevel,
      bevelThickness: bevel,
      bevelSegments: 2,
      curveSegments: 10,
    });
    // 눕혀서 위로 두께가 생기게 하고, 바닥이 y = 0 에 오게 한다.
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, bevel, 0);
    return geo;
  });
}

// 회전체(화분, 전등갓, 몸통처럼 물레로 빚은 모양).
export function lathe(key: string, profile: Array<[number, number]>, seg = 24): THREE.BufferGeometry {
  return cached(`l|${key}|${seg}`, () => {
    const geo = new THREE.LatheGeometry(
      profile.map(([r, y]) => new THREE.Vector2(r, y)),
      seg,
    );
    geo.computeVertexNormals();
    return geo;
  });
}

export interface PutOpts {
  rot?: [number, number, number];
  scale?: [number, number, number] | number;
  cast?: boolean;
  receive?: boolean;
}

// 부모 안에 덩어리 하나를 놓는다.
export function put(
  parent: THREE.Object3D,
  geo: THREE.BufferGeometry,
  material: THREE.Material,
  pos: [number, number, number],
  opts: PutOpts = {},
): THREE.Mesh {
  const mesh = new THREE.Mesh(geo, material);
  mesh.position.set(pos[0], pos[1], pos[2]);
  if (opts.rot) mesh.rotation.set(opts.rot[0], opts.rot[1], opts.rot[2]);
  if (opts.scale !== undefined) {
    if (typeof opts.scale === 'number') mesh.scale.setScalar(opts.scale);
    else mesh.scale.set(opts.scale[0], opts.scale[1], opts.scale[2]);
  }
  mesh.castShadow = opts.cast ?? true;
  mesh.receiveShadow = opts.receive ?? true;
  parent.add(mesh);
  return mesh;
}

// 같은 씨앗이면 늘 같은 순서로 나오는 난수(책 배치가 새로 고칠 때마다 바뀌지 않게).
export function seeded(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0xffffffff;
  };
}

const bakedMats = new Map<boolean, THREE.MeshStandardMaterial>();

function sharedBaked(flat: boolean): THREE.MeshStandardMaterial {
  let found = bakedMats.get(flat);
  if (!found) {
    found = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.84, flatShading: flat });
    bakedMats.set(flat, found);
  }
  return found;
}

// 색 하나로만 이루어진 평범한 재질인가(그렇다면 꼭짓점 색으로 바꿔도 모습이 같다).
function bakeable(material: THREE.Material): THREE.MeshStandardMaterial | null {
  const standard = material as THREE.MeshStandardMaterial;
  if (!standard.isMeshStandardMaterial) return null;
  if (standard.map || standard.emissiveMap || standard.transparent || standard.side !== THREE.FrontSide) return null;
  if (standard.emissiveIntensity > 0 && standard.emissive.getHex() !== 0) return null;
  if (!matCache.has(matKeyOf(standard))) return null;
  return standard;
}

function matKeyOf(material: THREE.MeshStandardMaterial): string {
  return (material.userData.cacheKey as string | undefined) ?? '';
}

// 움직이지 않는 덩어리들을 재질별로 한 덩어리씩으로 합친다. 그리는 횟수가 크게 준다.
export function mergeStatic(root: THREE.Object3D): THREE.Group {
  root.updateMatrixWorld(true);
  interface Bucket {
    material: THREE.Material;
    cast: boolean;
    receive: boolean;
    geos: THREE.BufferGeometry[];
  }
  const buckets = new Map<string, Bucket>();
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || Array.isArray(mesh.material)) return;
    // 무늬 없는 단색 재질은 색을 꼭짓점에 구워 공용 재질 하나로 그린다.
    const plain = bakeable(mesh.material);
    const material = plain ? sharedBaked(plain.flatShading) : mesh.material;
    const key = `${material.uuid}|${mesh.castShadow}|${mesh.receiveShadow}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { material, cast: mesh.castShadow, receive: mesh.receiveShadow, geos: [] };
      buckets.set(key, bucket);
    }
    const source = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
    // 합치려면 가진 속성이 모두 같아야 한다: 위치, 법선, uv(와 구운 색)만 남긴다.
    for (const name of Object.keys(source.attributes)) {
      if (name !== 'position' && name !== 'normal' && name !== 'uv') source.deleteAttribute(name);
    }
    if (plain) {
      const count = source.attributes.position.count;
      const colors = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) colors.set([plain.color.r, plain.color.g, plain.color.b], i * 3);
      source.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    }
    if (!source.attributes.normal) source.computeVertexNormals();
    if (!source.attributes.uv) {
      const count = source.attributes.position.count;
      source.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    }
    source.applyMatrix4(mesh.matrixWorld);
    bucket.geos.push(source);
  });

  const merged = new THREE.Group();
  merged.name = 'static';
  for (const bucket of buckets.values()) {
    const geo = mergeGeometries(bucket.geos, false);
    for (const part of bucket.geos) part.dispose();
    if (!geo) continue;
    const mesh = new THREE.Mesh(geo, bucket.material);
    mesh.castShadow = bucket.cast;
    mesh.receiveShadow = bucket.receive;
    merged.add(mesh);
  }
  return merged;
}

// 캔버스에 그린 그림을 색 질감으로 쓴다.
export function canvasTexture(
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D 캔버스를 만들 수 없습니다');
  draw(ctx, width, height);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

export function hex(color: number): string {
  return `#${color.toString(16).padStart(6, '0')}`;
}

// 색을 밝게(양수) 또는 어둡게(음수) 한 CSS 색.
export function shade(color: number, amount: number): string {
  const c = new THREE.Color(color);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  c.setHSL(hsl.h, hsl.s, Math.min(1, Math.max(0, hsl.l + amount)));
  return `#${c.getHexString()}`;
}
