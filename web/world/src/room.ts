// 방 짓기: 바닥과 잘라 낸 두 벽, 창, 가구, 빛. 방 설명서(scene-data)만 보고 짓는다.

import * as THREE from 'three';
import type { Mood } from './daylight';
import { CATALOG, buildWallItem, type BuildCtx, type CatalogEntry, type Fixtures, type SpotAct, type SwimStart } from './furniture';
import { HOME_CATALOG } from './furniture-home';
import { OFFICE_CATALOG, buildOfficeWallItem, isOfficeWallItem } from './furniture-office';
import { POOL_CATALOG, tubHole } from './furniture-pool';
import { GYM_CATALOG } from './furniture-gym';
import { CLIMB_CATALOG } from './furniture-climb';
import { buildPool, holedShape } from './pool';
import { SKIN, tone, poolLight, skinTexture, skinWall, wetFloor } from './skin';
import { DEG, PAL, box, canvasTexture, cyl, ball, mat, mergeStatic, put, rbox, seeded } from './kit';
import { NavGrid } from './path';
import type { FurnitureKind, PartitionDef, SceneDef, SpotKind, WallName, WindowDef } from './scene-data';

export const ALL_FURNITURE: Record<FurnitureKind, CatalogEntry> = { ...CATALOG, ...HOME_CATALOG, ...OFFICE_CATALOG, ...POOL_CATALOG, ...GYM_CATALOG, ...CLIMB_CATALOG };

export interface Seat {
  x: number;
  z: number;
  height: number;
  facing: number;
  // 다리를 아래로 늘어뜨리고 앉는 자리인가(의자). 아니면 다리를 뻗고 앉는다(소파).
  dangle: boolean;
  // 앉았을 때 화면이 있는 쪽(라디안, 왼쪽이 +). 정면이면 0.
  look: number;
  // 물에 몸을 담그는 자리(온수탕).
  soak?: boolean;
}

// 방 좌표로 옮긴 자리.
export interface Spot {
  kind: SpotKind;
  slot: number;
  x: number;
  z: number;
  // 바라보는 방향(라디안, 0 은 +z).
  facing: number;
  seat: Seat | null;
  // 자리 배정표에서 가리키는 이름(가구 id:번호, 또는 따로 붙인 이름).
  name: string;
  // 이 자리에서 일하는 자세를 바꿔 치는 표.
  act: SpotAct | null;
  // 이 자리에 딸린 화면의 번호(책상). 없으면 null.
  screen: number | null;
  // 헤엄쳐 오가는 거리(레인). 아니면 0.
  lap: number;
  // 출발대에서 뛰어들어 시작하는 레인이면 그 모양.
  start: SwimStart | null;
}

export interface Room {
  group: THREE.Group;
  fixtures: Fixtures;
  nav: NavGrid;
  spots: Record<SpotKind, Spot[]>;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number; height: number };
  // 해가 드는 창이 난 벽. 안에서 볼 때 이 벽을 마주 본다.
  face: WallName;
  // 안에서 보기: 위에서 볼 때는 없는 천장과 맞은편 벽을 채운다.
  setInside(on: boolean): void;
  applyMood(mood: Mood): void;
  setShadowDetail(scale: number): void;
  tick(time: number, dt: number): void;
  // 누를 수 있는 물건(보이지 않는 판). userData.action 에 할 일이 들어 있다.
  clickables: THREE.Object3D[];
}

// 눌렀을 때 화면에 보낼 일. 화이트보드는 리포트를 연다.
const WALL_ACTIONS: Record<string, string> = { whiteboard: 'reports' };
// 누르는 판은 그리지 않고 광선 검사에만 쓴다(정적 물건은 하나로 합쳐져서 따로 집을 수 없다).
const HIT_MATERIAL = new THREE.MeshBasicMaterial({ visible: false });

// 햇빛만 가리는 보이지 않는 가림막이 사는 층.
const SUN_BLOCKER_LAYER = 1;
// 은은한 해(softSun): 밝은 타일 방에서 빛 조각이 하얗게 넘치지 않게 해를 이만큼만 쓴다.
const SOFT_SUN_GAIN = 0.85;
// 한낮의 해 세기(daylight.ts 의 DAY). 노을처럼 이보다 센 만큼은 오히려 덜어 낸다: 넓은 빛 조각이 주황으로 떡지지 않게.
const SOFT_SUN_NOON = 7;
// 은은한 해가 드는 방은 바탕 빛을 낮춰 빛 조각과 그늘의 차이를 낸다.
const SOFT_SUN_SHADE = 0.82;
const WHITE = new THREE.Color(0xffffff);
// 밤 건물로 바꿔 끼는 때(밤 그림 덮임 정도 0~1)와 그 길이, 그 전까지 노을 건물을 물들이는 색.
const CITY_SWAP_AT = 0.35;
const CITY_SWAP_SPAN = 0.07;
const CITY_DIM = new THREE.Color(0x5a5a8c);
// 수영장: 물이 하얗게 뜨지 않게 해를 낮추는 비율, 노을에 해를 덜어 내는 비율.
const POOL_SUN_GAIN = 0.55;
const DUSK_SUN_CUT = 0.55;
// 휜 벽(ribbed 창이 난 벽): 벽 꼭대기가 방 안으로 넘어오는 거리, 꼭대기가 기우는 각, 휜 창살의 굵기, 유리 둘레 흰 틀의 폭, 끝 창 바깥 기둥의 폭.
// 끝까지 눕히면(90도) 내려다볼 때 벽 윗등이 유리를 가린다. 그래서 반쯤만 기울인다.
// 창틀이 벽면보다 나온 두께. 너무 얇으면 테두리 선이 점선처럼 끊겨 보인다.
const FRAME_OUT = 0.03;
const VAULT = { depth: 0.95, sweep: 0.74, bar: 0.05, frame: 0.07, pier: 0.2 };

function plankTexture(): THREE.CanvasTexture {
  const texture = canvasTexture(1024, 1024, (c, w, h) => {
    const random = seeded(4242);
    const rows = 10;
    const rowH = h / rows;
    const base = new THREE.Color(PAL.floorBase);
    for (let r = 0; r < rows; r++) {
      let x = -random() * 300;
      while (x < w) {
        const len = 260 + random() * 260;
        const tone = base.clone();
        const hsl = { h: 0, s: 0, l: 0 };
        tone.getHSL(hsl);
        tone.setHSL(hsl.h + (random() - 0.5) * 0.012, hsl.s * (0.92 + random() * 0.16), hsl.l + (random() - 0.5) * 0.07);
        c.fillStyle = `#${tone.getHexString()}`;
        c.fillRect(x, r * rowH, len, rowH);
        // 은은한 나뭇결.
        c.strokeStyle = 'rgba(120, 70, 30, 0.07)';
        c.lineWidth = 2;
        for (let i = 0; i < 3; i++) {
          const y = r * rowH + 14 + random() * (rowH - 28);
          c.beginPath();
          c.moveTo(x + 10, y);
          c.bezierCurveTo(x + len * 0.3, y + (random() - 0.5) * 10, x + len * 0.7, y + (random() - 0.5) * 10, x + len - 10, y);
          c.stroke();
        }
        // 널 끝 이음매.
        c.fillStyle = 'rgba(110, 66, 30, 0.28)';
        c.fillRect(x + len - 2, r * rowH, 3, rowH);
        x += len;
      }
      // 널 사이 골과 살짝 밝은 모서리.
      c.fillStyle = 'rgba(110, 66, 30, 0.3)';
      c.fillRect(0, r * rowH, w, 3);
      c.fillStyle = 'rgba(255, 240, 210, 0.16)';
      c.fillRect(0, r * rowH + 3, w, 2);
    }
  });
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

// 창밖 풍경: 하늘색 하늘과 구름, 세 겹으로 선 빌딩 숲. 옆으로 이어 붙는 긴 그림이라 창마다 다른 자리가 보인다.
// 하늘(sky)·빌딩(city)·밤 불빛(lights) 세 겹이다. 하늘과 빌딩은 시각에 따라 바깥에서 색을 곱하고, 불빛은 밤에만 겹친다.
// 하늘 겹만 옆으로 밀어 구름이 흐르고, 밤에는 불빛 겹의 창이 가끔 켜지고 꺼진다.
// 구름이 흐르는 빠르기(그림 폭을 1 로 본 초당 거리)와 불빛이 바뀌는 간격(초).
const CLOUD_DRIFT = 0.006;
// 창밖 하늘 그림 한 파일에 옆으로 이어 붙인 그림 수와, 천창 하늘 그림 한 파일의 가로·세로 그림 수.
const SKY_PANELS = 2;
const ZENITH_TILES = 2;
const FLICKER_EVERY = 0.8;

interface LitCell {
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  on: boolean;
}

interface SkySet {
  sky: THREE.CanvasTexture;
  // 바탕이 비치는 빌딩 그림.
  city: THREE.CanvasTexture;
  lights: THREE.CanvasTexture;
  // 불 켜질 수 있는 창 칸들.
  cells: LitCell[];
}

let sharedSky: SkySet | null = null;

// 창밖은 받은 그림을 겹으로 잘라 쓴다(주소에 ?sky=code 를 붙이면 코드로 그린 그림). 낮 그림과 밤 그림이 따로라 밤에는 밤 그림을 덮는다.
const SKY_IMG = new URLSearchParams(location.search).get('sky') !== 'code';
// 둥근 창과 오른쪽 벽 창은 창살 없는 통유리다. `?bars=1` 이면 예전처럼 창살을 넣는다.
const BARS = new URLSearchParams(location.search).get('bars') === '1';

interface PhotoCell {
  x: number;
  y: number;
  w: number;
  h: number;
  on: boolean;
}

interface PhotoSky {
  daySky: THREE.Texture;
  dayCity: THREE.Texture;
  nightSky: THREE.Texture;
  nightCity: THREE.Texture;
  // 노을 그림은 하늘과 건물을 나누지 않은 한 장이다.
  duskSky: THREE.Texture;
  duskCity: THREE.Texture;
  lights: THREE.CanvasTexture;
  // 불 켜진 창 덩어리와, 다시 켤 때 베껴 올 원래 불빛 그림.
  cells: PhotoCell[];
  lit: HTMLImageElement | null;
}

let sharedPhoto: PhotoSky | null = null;

function photoSky(): PhotoSky {
  if (sharedPhoto) return sharedPhoto;
  const loader = new THREE.TextureLoader();
  const tune = <T extends THREE.Texture>(texture: T): T => {
    texture.colorSpace = THREE.SRGBColorSpace;
    // 그림 양 끝이 이어지지 않아, 뒤집어 가며 이어 붙인다.
    texture.wrapS = THREE.MirroredRepeatWrapping;
    texture.anisotropy = 8;
    return texture;
  };
  const load = (name: string): THREE.Texture => tune(loader.load(`./sky/${name}.webp`));
  // 하늘 그림은 구름이 서로 다른 그림 SKY_PANELS 장을 옆으로 이은 것이고 양 끝이 이어진다. 뒤집지 않고 되풀이한다(뒤집으면 이음매에서 같은 구름이 마주 보고 선다).
  const loadSky = (name: string): THREE.Texture => {
    const texture = load(name);
    texture.wrapS = THREE.RepeatWrapping;
    texture.repeat.x = 1 / SKY_PANELS;
    return texture;
  };
  const canvas = document.createElement('canvas');
  canvas.width = 2048;
  canvas.height = 683;
  const set: PhotoSky = { daySky: loadSky('day-sky'), dayCity: load('day-city'), nightSky: loadSky('night-sky'), nightCity: load('night-city'), duskSky: loadSky('dusk-sky'), duskCity: load('dusk-city'), lights: tune(new THREE.CanvasTexture(canvas)), cells: [], lit: null };
  const lit = new Image();
  lit.onload = () => {
    canvas.getContext('2d')?.drawImage(lit, 0, 0);
    set.lights.needsUpdate = true;
    set.lit = lit;
  };
  lit.src = './sky/night-lights.webp';
  fetch('./sky/night-cells.json')
    .then((r) => r.json())
    .then((cells: number[][]) => {
      set.cells = cells.map(([x, y, w, h]) => ({ x, y, w, h, on: true }));
    })
    .catch(() => undefined);
  sharedPhoto = set;
  return set;
}

// 받은 밤 그림에서 창 몇 덩이를 끄거나 다시 켠다.
function flickerPhoto(set: PhotoSky, count: number): void {
  const c = (set.lights.image as HTMLCanvasElement).getContext('2d');
  if (!c || !set.lit || set.cells.length === 0) return;
  for (let i = 0; i < count; i++) {
    const cell = set.cells[Math.floor(Math.random() * set.cells.length)];
    cell.on = !cell.on;
    c.clearRect(cell.x, cell.y, cell.w, cell.h);
    if (cell.on) c.drawImage(set.lit, cell.x, cell.y, cell.w, cell.h, cell.x, cell.y, cell.w, cell.h);
  }
  set.lights.needsUpdate = true;
}

// 밤하늘의 별: 검은 바탕에 흰 점을 찍은 그림 한 장을 되풀이해 밤하늘 그림 위에 더한다. 도시 하늘이라 대부분 흐리고 밝은 별은 몇 개뿐이다.
let sharedStars: THREE.CanvasTexture | null = null;

function starField(): THREE.CanvasTexture {
  if (sharedStars) return sharedStars;
  const SIZE = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const c = canvas.getContext('2d')!;
  c.fillStyle = '#000';
  c.fillRect(0, 0, SIZE, SIZE);
  // 볼 때마다 같은 자리에 뜨게 씨앗을 고정한다.
  let seed = 20261217;
  const rand = (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const tints = ['255,255,255', '214,228,255', '255,240,214'];
  for (let i = 0; i < STAR_COUNT; i++) {
    const x = rand() * SIZE;
    const y = rand() * SIZE;
    // 밝기는 세제곱으로 눌러 대부분 흐리게 한다.
    const mag = rand() ** 2.6;
    const r = 1.5 + 2.4 * mag;
    const tint = tints[Math.floor(rand() * tints.length)];
    // 가장자리에 걸친 별은 맞은편에도 그려 되풀이 이음매에서 잘리지 않게 한다.
    for (const dx of [-SIZE, 0, SIZE]) {
      for (const dy of [-SIZE, 0, SIZE]) {
        const px = x + dx;
        const py = y + dy;
        if (px < -r || px > SIZE + r || py < -r || py > SIZE + r) continue;
        const g = c.createRadialGradient(px, py, 0, px, py, r);
        g.addColorStop(0, `rgba(${tint},${(0.5 + 0.5 * mag).toFixed(3)})`);
        g.addColorStop(0.35, `rgba(${tint},${(0.24 + 0.3 * mag).toFixed(3)})`);
        g.addColorStop(1, `rgba(${tint},0)`);
        c.fillStyle = g;
        c.fillRect(px - r, py - r, r * 2, r * 2);
      }
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 8;
  sharedStars = texture;
  return texture;
}

// 별 그림 한 장에 찍는 별 수와, 창밖 하늘에서 그 한 장이 덮는 길이(m).
const STAR_COUNT = 230;
const STAR_TILE = 3.6;

// 창밖을 가끔 지나가는 먼 비행기. 낮 그림은 흰 몸통과 비행운, 밤 그림은 날개 끝 불빛과 붉은 등이다. 기수는 그림의 오른쪽이다.
const PLANE_PX = { w: 768, h: 64 };
let sharedPlane: { day: HTMLCanvasElement; night: HTMLCanvasElement } | null = null;

function planeArt(): { day: HTMLCanvasElement; night: HTMLCanvasElement } {
  if (sharedPlane) return sharedPlane;
  const make = (): [HTMLCanvasElement, CanvasRenderingContext2D] => {
    const canvas = document.createElement('canvas');
    canvas.width = PLANE_PX.w;
    canvas.height = PLANE_PX.h;
    return [canvas, canvas.getContext('2d')!];
  };
  const [day, d] = make();
  const mid = PLANE_PX.h / 2;
  // 몸통은 그림 오른쪽 끝의 100px, 그 뒤로는 비행운이다. 가장자리 1px 은 비워 둔다(그림 밖은 가장자리 색으로 채워지므로).
  const nose = PLANE_PX.w - 6;
  const tail = nose - 100;
  const trail = d.createLinearGradient(8, 0, tail, 0);
  trail.addColorStop(0, 'rgba(255,255,255,0)');
  trail.addColorStop(0.55, 'rgba(255,255,255,0.22)');
  trail.addColorStop(1, 'rgba(255,255,255,0.6)');
  d.strokeStyle = trail;
  d.lineCap = 'round';
  for (const dy of [-3, 3]) {
    d.lineWidth = 3.5;
    d.beginPath();
    d.moveTo(8, mid + dy * 2.2);
    d.lineTo(tail + 30, mid + dy);
    d.stroke();
  }
  // 꼬리 날개.
  d.fillStyle = '#dfe6ee';
  d.beginPath();
  d.moveTo(tail + 2, mid - 2);
  d.lineTo(tail - 4, mid - 24);
  d.lineTo(tail + 12, mid - 24);
  d.lineTo(tail + 30, mid - 4);
  d.closePath();
  d.fill();
  // 몸통.
  d.fillStyle = '#f7f9fb';
  d.beginPath();
  d.moveTo(tail, mid - 3);
  d.quadraticCurveTo(tail + 40, mid - 9, nose - 16, mid - 8);
  d.quadraticCurveTo(nose, mid - 5, nose, mid + 1);
  d.quadraticCurveTo(nose - 6, mid + 8, nose - 22, mid + 8);
  d.quadraticCurveTo(tail + 40, mid + 8, tail, mid + 1);
  d.closePath();
  d.fill();
  // 배 쪽 그늘과 날개.
  d.fillStyle = 'rgba(120,138,160,0.55)';
  d.fillRect(tail + 14, mid + 4, 66, 3);
  d.fillStyle = '#9fb0c2';
  d.beginPath();
  d.moveTo(tail + 46, mid + 3);
  d.lineTo(tail + 26, mid + 17);
  d.lineTo(tail + 40, mid + 17);
  d.lineTo(tail + 68, mid + 3);
  d.closePath();
  d.fill();

  const [night, n] = make();
  const dot = (x: number, y: number, r: number, color: string): void => {
    const g = n.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(${color},1)`);
    g.addColorStop(0.3, `rgba(${color},0.55)`);
    g.addColorStop(1, `rgba(${color},0)`);
    n.fillStyle = g;
    n.fillRect(x - r, y - r, r * 2, r * 2);
  };
  dot(tail + 44, mid + 12, 11, '255,250,235');
  dot(tail + 6, mid - 14, 9, '255,70,60');
  dot(nose - 26, mid + 4, 8, '255,255,255');
  sharedPlane = { day, night };
  return sharedPlane;
}

// 천창으로 올려다보는 비행기. 아래에서 본 모양(몸통과 뒤로 젖힌 날개)이고 엔진 둘에서 비행운이 나온다. 기수는 그림의 오른쪽이다.
const PLANE_TOP_PX = { w: 1024, h: 128 };
let sharedPlaneTop: { day: HTMLCanvasElement; night: HTMLCanvasElement } | null = null;

function planeTopArt(): { day: HTMLCanvasElement; night: HTMLCanvasElement } {
  if (sharedPlaneTop) return sharedPlaneTop;
  const make = (): [HTMLCanvasElement, CanvasRenderingContext2D] => {
    const canvas = document.createElement('canvas');
    canvas.width = PLANE_TOP_PX.w;
    canvas.height = PLANE_TOP_PX.h;
    return [canvas, canvas.getContext('2d')!];
  };
  const [day, d] = make();
  const mid = PLANE_TOP_PX.h / 2;
  const nose = PLANE_TOP_PX.w - 6;
  const tail = nose - 96;
  const trail = d.createLinearGradient(10, 0, tail + 40, 0);
  trail.addColorStop(0, 'rgba(255,255,255,0)');
  trail.addColorStop(0.5, 'rgba(255,255,255,0.2)');
  trail.addColorStop(1, 'rgba(255,255,255,0.62)');
  d.strokeStyle = trail;
  d.lineCap = 'round';
  // 비행운은 뒤로 갈수록 퍼지고 굵어진다.
  for (const side of [-1, 1]) {
    for (let i = 0; i < 6; i++) {
      d.lineWidth = 3 + i * 1.6;
      d.globalAlpha = i === 0 ? 1 : 0.22;
      d.beginPath();
      d.moveTo(10 + (5 - i) * 150, mid + side * (13 + (i * 2.2)));
      d.lineTo(tail + 40, mid + side * 13);
      d.stroke();
    }
  }
  d.globalAlpha = 1;
  // 날개와 꼬리 날개.
  d.fillStyle = '#e3e9f0';
  for (const side of [-1, 1]) {
    d.beginPath();
    d.moveTo(tail + 62, mid + side * 4);
    d.lineTo(tail + 26, mid + side * 46);
    d.lineTo(tail + 36, mid + side * 46);
    d.lineTo(tail + 46, mid + side * 4);
    d.closePath();
    d.fill();
    d.beginPath();
    d.moveTo(tail + 16, mid + side * 3);
    d.lineTo(tail, mid + side * 19);
    d.lineTo(tail + 7, mid + side * 19);
    d.lineTo(tail + 4, mid + side * 3);
    d.closePath();
    d.fill();
  }
  // 몸통.
  d.fillStyle = '#f8fafc';
  d.beginPath();
  d.moveTo(tail, mid);
  d.quadraticCurveTo(tail + 20, mid - 6, tail + 50, mid - 6);
  d.lineTo(nose - 14, mid - 6);
  d.quadraticCurveTo(nose, mid - 5, nose, mid);
  d.quadraticCurveTo(nose, mid + 5, nose - 14, mid + 6);
  d.lineTo(tail + 50, mid + 6);
  d.quadraticCurveTo(tail + 20, mid + 6, tail, mid);
  d.closePath();
  d.fill();
  // 엔진.
  d.fillStyle = '#aab8c8';
  for (const side of [-1, 1]) d.fillRect(tail + 44, mid + side * 13 - 3, 14, 6);

  const [night, n] = make();
  const dot = (x: number, y: number, r: number, color: string): void => {
    const g = n.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(${color},1)`);
    g.addColorStop(0.3, `rgba(${color},0.55)`);
    g.addColorStop(1, `rgba(${color},0)`);
    n.fillStyle = g;
    n.fillRect(x - r, y - r, r * 2, r * 2);
  };
  // 왼쪽 날개 끝은 붉은 등, 오른쪽은 초록 등, 배와 꼬리는 흰 등.
  dot(tail + 30, mid - 44, 13, '255,70,60');
  dot(tail + 30, mid + 44, 13, '70,255,130');
  dot(tail + 50, mid, 15, '255,250,235');
  dot(tail + 2, mid, 9, '255,255,255');
  sharedPlaneTop = { day, night };
  return sharedPlaneTop;
}

// 천창 비행기 그림(비행운 포함)의 길이(farSkyUv 의 q 단위. 큰 구름 하나가 0.2 쯤), 하늘을 다 지나가는 데 걸리는 시간(초).
const PLANE_TOP_LEN = 0.36;
const PLANE_TOP_CROSS = 60;

// 비행기 그림(비행운 포함)의 길이(m), 창밖을 다 지나가는 데 걸리는 시간(초), 한 대가 지나간 뒤 다음 비행기까지의 간격(초, 이 사이에서 고른다).
const PLANE_LEN = 2.4;
const PLANE_CROSS = 42;
const PLANE_GAP: [number, number] = [18, 70];
// 비행기가 나는 높이(그림 세로 0~1). 건물 꼭대기(남산타워 0.62)보다 위다.
const PLANE_V: [number, number] = [0.7, 0.9];

interface Flight {
  material: THREE.MeshBasicMaterial;
  day: THREE.CanvasTexture;
  night: THREE.CanvasTexture;
  // 벽의 그림 한 장 길이(m).
  span: number;
  // 다음 비행기가 뜰 때까지 남은 시간. 날고 있으면 0 이하.
  wait: number;
  // 지나간 정도(0~1), 방향, 높이.
  t: number;
  dir: 1 | -1;
  v: number;
}

// 그림 한 장이 덮는 벽 길이(창 높이가 SKY_SPAN_H 일 때)와 그때의 창 높이.
const SKY_SPAN_W = 6.4;
const SKY_SPAN_H = 3;
// 받은 그림의 가로:세로.
const PHOTO_ASPECT = 3;
// 받은 그림에서 남산타워가 선 가로 자리(0~1).
const TOWER_U = 0.16;
// 그림에서 가장 높은 빌딩 머리(높이의 0.7)보다 위, 하늘만 있는 부분의 시작.
const SKY_ONLY_V = 0.72;
// 불 켜진 창 둘레의 번짐(그림 픽셀).
const LIGHT_HALO = 2;

interface Tower {
  x: number;
  w: number;
  h: number;
  layer: 0 | 1 | 2;
  color: string;
  glass: boolean;
  roof: number;
  cols: number;
  rows: number;
  lit: boolean[];
}

// 지붕 위로 솟은 것(안테나, 단 쌓은 머리)의 높이.
function crown(t: Tower): number {
  return t.roof === 1 ? 34 : t.roof === 5 ? 62 : 4;
}

function skyline(w: number, h: number): Tower[] {
  const random = seeded(20261210);
  const palettes = [
    ['#a6cbea', '#9cc3e6', '#aed0ec'],
    ['#6a96c8', '#779fcb', '#7f98b8', '#c4a79a', '#5f8dc2'],
    ['#3a639c', '#4875ad', '#526f96', '#c8926a', '#30568e', '#d8b486', '#5b84b8'],
  ];
  const towers: Tower[] = [];
  for (const layer of [0, 1, 2] as const) {
    let x = -random() * 40;
    while (x < w) {
      const tall = random() < (layer === 2 ? 0.28 : 0.22);
      const bw = (layer === 0 ? 60 : layer === 1 ? 84 : 110) * (0.75 + random() * 0.6) * (tall ? 0.8 : 1);
      // 하늘이 넉넉히 보이게 낮게 깔고, 몇 채만 높이 솟는다.
      const base = layer === 0 ? 0.3 : layer === 1 ? 0.22 : 0.15;
      const bh = h * (base + random() * 0.1 + (tall ? (layer === 0 ? 0.08 + random() * 0.14 : 0.1 + random() * 0.18) : 0));
      const glass = layer > 0 && random() < 0.35;
      const colors = palettes[layer];
      const cols = Math.max(3, Math.round(bw / (layer === 2 ? 19 : 17)));
      const rows = Math.max(3, Math.round(bh / (layer === 2 ? 19 : 17)));
      towers.push({
        x,
        w: bw,
        h: bh,
        layer,
        color: glass ? (layer === 2 ? '#3f8fc8' : '#7db6de') : colors[Math.floor(random() * colors.length)],
        glass,
        roof: tall && layer > 0 && random() < 0.5 ? 5 : Math.floor(random() * 5),
        cols,
        rows,
        lit: Array.from({ length: cols * rows }, () => random() < (layer === 2 ? 0.4 : 0.28)),
      });
      x += bw * (layer === 2 ? 1.0 + random() * 0.7 : 0.8 + random() * 0.4);
    }
  }
  return towers;
}

function skyTexture(): SkySet {
  if (sharedSky) return sharedSky;
  const W = 2048;
  const Hh = 640;
  const towers = skyline(W, Hh);
  // 가장자리를 넘는 것은 반대쪽에도 그려 옆으로 이어 붙게 한다.
  const wrapped = (t: Tower, draw: (x: number) => void): void => {
    draw(t.x);
    if (t.x + t.w > W) draw(t.x - W);
    if (t.x < 0) draw(t.x + W);
  };
  const sky = canvasTexture(W, Hh, (c, w, h) => {
    const g = c.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#3f93e2');
    g.addColorStop(0.4, '#79bdf0');
    g.addColorStop(0.72, '#c2e3f8');
    g.addColorStop(1, '#e9f5fb');
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
    const random = seeded(771);
    // 높은 하늘의 엷은 새털구름.
    for (let i = 0; i < 11; i++) {
      const x = random() * w;
      const y = 30 + random() * 250;
      const len = 110 + random() * 190;
      c.fillStyle = `rgba(255, 255, 255, ${0.16 + random() * 0.2})`;
      for (const ox of [-w, 0, w]) {
        c.beginPath();
        c.ellipse(x + ox, y, len, 3 + random() * 5, -0.04, 0, Math.PI * 2);
        c.ellipse(x + ox + len * 0.5, y + 9, len * 0.6, 3, -0.04, 0, Math.PI * 2);
        c.fill();
      }
    }
    // 뭉게구름: 여러 덩이가 봉긋하게 모이고 바닥은 평평하다. 아래쪽에 옅은 그늘, 위쪽에 밝은 머리.
    const cloud = (x: number, y: number, s: number, alpha = 1): void => {
      const n = 5 + Math.floor(random() * 3);
      const parts: Array<[number, number, number]> = [];
      for (let i = 0; i < n; i++) {
        const k = i / (n - 1);
        const arch = Math.sin(k * Math.PI);
        parts.push([k * 150, -arch * (12 + random() * 18), 15 + arch * (12 + random() * 11)]);
      }
      for (const ox of [-w, 0, w]) {
        for (const [shade, dy, grow] of [
          [`rgba(160, 198, 232, ${0.9 * alpha})`, 7 * s, 0],
          [`rgba(236, 246, 253, ${alpha})`, 0, 0],
          [`rgba(255, 255, 255, ${alpha})`, -5 * s, -4],
        ] as const) {
          c.save();
          c.beginPath();
          c.rect(0, 0, w, y + dy + 15 * s);
          c.clip();
          c.fillStyle = shade;
          c.beginPath();
          for (const [dx, up, r] of parts) {
            c.moveTo(x + ox + dx * s + (r + grow) * s, y + up * s + dy);
            c.arc(x + ox + dx * s, y + up * s + dy, (r + grow) * s, 0, Math.PI * 2);
          }
          c.fill();
          c.restore();
        }
      }
    };
    // 멀리 낮게 깔린 작은 구름(빌딩 뒤로 반쯤 가린다).
    for (const [x, y, s] of [[260, 372, 0.8], [760, 400, 0.65], [1180, 356, 0.9], [1560, 410, 0.7], [1900, 380, 0.6]]) cloud(x, y, s, 0.72);
    for (const [x, y, s] of [[90, 210, 1.7], [470, 120, 1.15], [800, 290, 1.5], [1130, 150, 1.0], [1400, 250, 1.9], [1760, 110, 1.3], [1930, 300, 1.1]]) cloud(x, y, s);
  });
  const city = canvasTexture(W, Hh, (c, w, h) => {
    c.clearRect(0, 0, w, h);
    towers.forEach((t, index) => {
      wrapped(t, (x) => {
        const top = h - t.h;
        // 몸통: 유리 건물은 위가 밝은 그러데이션, 나머지는 한 색.
        if (t.glass) {
          const gg = c.createLinearGradient(0, top, 0, h);
          gg.addColorStop(0, t.layer === 2 ? '#8fcdf0' : '#b4daf2');
          gg.addColorStop(1, t.color);
          c.fillStyle = gg;
        } else {
          c.fillStyle = t.color;
        }
        c.fillRect(x, top, t.w, t.h);
        // 지붕: 단, 물탱크, 안테나, 비스듬한 머리, 단 쌓은 머리.
        c.fillStyle = t.color;
        if (t.roof === 0) c.fillRect(x + t.w * 0.2, top - 10, t.w * 0.6, 10);
        if (t.roof === 1) {
          c.fillRect(x + t.w * 0.25, top - 8, t.w * 0.5, 8);
          c.fillRect(x + t.w * 0.48, top - 34, 3, 26);
        }
        if (t.roof === 2) {
          c.beginPath();
          c.moveTo(x, top);
          c.lineTo(x + t.w, top - 16);
          c.lineTo(x + t.w, top);
          c.fill();
        }
        if (t.roof === 3 && t.layer > 0) c.fillRect(x + t.w * 0.12, top - 12, t.w * 0.22, 12);
        if (t.roof === 5) {
          c.fillRect(x + t.w * 0.16, top - 20, t.w * 0.68, 20);
          c.fillRect(x + t.w * 0.32, top - 36, t.w * 0.36, 16);
          c.fillRect(x + t.w * 0.5 - 1.5, top - 62, 3, 26);
        }
        if (t.layer === 0) return;
        // 해를 받는 왼쪽은 밝게, 오른쪽은 그늘지게 해 두께가 느껴지게 한다.
        c.fillStyle = 'rgba(255, 255, 255, 0.13)';
        c.fillRect(x, top, t.w * 0.1, t.h);
        c.fillStyle = 'rgba(20, 44, 84, 0.18)';
        c.fillRect(x + t.w * 0.74, top, t.w * 0.26, t.h);
        // 창: 유리 건물은 가로 띠와 비친 하늘, 나머지는 격자.
        const mx = t.w * 0.12;
        const cw = (t.w - mx * 2) / t.cols;
        const rh = (t.h - 10) / t.rows;
        if (t.glass) {
          c.fillStyle = 'rgba(20, 60, 110, 0.26)';
          for (let r = 0; r < t.rows; r++) c.fillRect(x + 3, top + 6 + r * rh, t.w - 6, 2.5);
          c.fillStyle = 'rgba(20, 60, 110, 0.14)';
          for (let k = 1; k < t.cols; k++) c.fillRect(x + mx + k * cw, top + 4, 1.5, t.h);
          c.fillStyle = 'rgba(255, 255, 255, 0.22)';
          c.beginPath();
          c.moveTo(x + t.w * 0.16, top);
          c.lineTo(x + t.w * 0.36, top);
          c.lineTo(x + t.w * 0.2, top + t.h);
          c.lineTo(x, top + t.h);
          c.fill();
        } else {
          for (let r = 0; r < t.rows; r++) {
            for (let k = 0; k < t.cols; k++) {
              c.fillStyle = t.lit[r * t.cols + k] ? 'rgba(214, 238, 255, 0.3)' : 'rgba(12, 34, 78, 0.4)';
              c.fillRect(x + mx + k * cw + cw * 0.14, top + 10 + r * rh, cw * 0.72, rh * 0.56);
            }
          }
        }
        // 지붕 선.
        c.fillStyle = 'rgba(255, 255, 255, 0.34)';
        c.fillRect(x, top, t.w, 2);
      });
      // 겹 사이에 옅은 안개를 빌딩 위에만 깔아 뒤 건물이 멀어 보이게 한다.
      if (t.layer < 2 && towers[index + 1]?.layer !== t.layer) {
        const haze = c.createLinearGradient(0, h * 0.5, 0, h);
        haze.addColorStop(0, 'rgba(214, 236, 250, 0)');
        haze.addColorStop(1, 'rgba(214, 236, 250, 0.3)');
        c.globalCompositeOperation = 'source-atop';
        c.fillStyle = haze;
        c.fillRect(0, h * 0.5, w, h * 0.5);
        c.globalCompositeOperation = 'source-over';
      }
    });
  });
  const cells: LitCell[] = [];
  const lights = canvasTexture(W, Hh, (c, w, h) => {
    c.clearRect(0, 0, w, h);
    // 별: 빌딩 머리 위 하늘에만.
    const random = seeded(909);
    const roofline = (px: number): number => {
      let top = h;
      for (const t of towers) for (const ox of [-w, 0, w]) if (px >= t.x + ox - 8 && px <= t.x + ox + t.w + 8) top = Math.min(top, h - t.h - crown(t) - 14);
      return top;
    };
    for (let i = 0; i < 230; i++) {
      const sx = random() * w;
      const sy = random() * h * 0.86;
      const r = random() < 0.12 ? 3.6 + random() * 1.6 : 1.6 + random() * 1.6;
      const alpha = 0.45 + random() * 0.55;
      if (sy > roofline(sx)) continue;
      c.fillStyle = `rgba(${random() < 0.3 ? '255, 236, 200' : '236, 244, 255'}, ${alpha})`;
      c.beginPath();
      c.arc(sx, sy, r, 0, Math.PI * 2);
      c.fill();
    }
    for (const t of towers) {
      if (t.layer === 0) continue;
      wrapped(t, (x) => {
        const top = h - t.h;
        const mx = t.w * 0.12;
        const cw = (t.w - mx * 2) / t.cols;
        const rh = (t.h - 10) / t.rows;
        const warm = t.layer === 2 ? ['#ffd27a', '#ffe3a6', '#ffbd6e'] : ['#e8b86a', '#f0cc8c', '#dca25c'];
        for (let r = 0; r < t.rows; r++) {
          for (let k = 0; k < t.cols; k++) {
            const pick = (r * 7 + k * 3 + Math.round(t.x)) % 7;
            const cell: LitCell = { x: x + mx + k * cw + cw * 0.14, y: top + 10 + r * rh, w: cw * 0.72, h: rh * 0.56, color: pick === 0 ? '#bfe3ff' : warm[pick % 3], on: t.lit[r * t.cols + k] };
            if (x === t.x) cells.push(cell);
            if (cell.on) paintCell(c, cell, 0);
          }
        }
        // 높은 건물 꼭대기의 빨간 등.
        if (t.h > h * 0.36) {
          const cy = top - crown(t);
          c.fillStyle = 'rgba(255, 90, 74, 0.3)';
          c.beginPath();
          c.arc(x + t.w * 0.5, cy, 8, 0, Math.PI * 2);
          c.fill();
          c.fillStyle = '#ff5a4a';
          c.beginPath();
          c.arc(x + t.w * 0.5, cy, 3.5, 0, Math.PI * 2);
          c.fill();
        }
      });
    }
  });
  for (const texture of [sky, lights, city]) texture.wrapS = THREE.RepeatWrapping;
  sharedSky = { sky, lights, city, cells };
  return sharedSky;
}

// 불 켜진 창 한 칸: 옅게 번진 빛 위에 창을 그린다.
function paintCell(c: CanvasRenderingContext2D, cell: LitCell, ox: number): void {
  c.fillStyle = cell.color;
  c.globalAlpha = 0.22;
  c.fillRect(cell.x + ox - LIGHT_HALO, cell.y - LIGHT_HALO, cell.w + LIGHT_HALO * 2, cell.h + LIGHT_HALO * 2);
  c.globalAlpha = 1;
  c.fillRect(cell.x + ox, cell.y, cell.w, cell.h);
}

// 밤 불빛 그림에서 창 몇 칸을 켜거나 끈다.
function flickerLights(set: SkySet, count: number): void {
  const canvas = set.lights.image as HTMLCanvasElement;
  const c = canvas.getContext('2d');
  if (!c || set.cells.length === 0) return;
  const pad = LIGHT_HALO + 0.5;
  for (let i = 0; i < count; i++) {
    const cell = set.cells[Math.floor(Math.random() * set.cells.length)];
    cell.on = !cell.on;
    for (const ox of [0, canvas.width, -canvas.width]) {
      c.clearRect(cell.x + ox - pad, cell.y - pad, cell.w + pad * 2, cell.h + pad * 2);
      if (cell.on) paintCell(c, cell, ox);
    }
  }
  set.lights.needsUpdate = true;
}

// 디오라마 받침 아래에 깔리는 부드러운 그림자.
function padTexture(): THREE.CanvasTexture {
  return canvasTexture(256, 256, (c, w, h) => {
    const g = c.createRadialGradient(w / 2, h / 2, w * 0.18, w / 2, h / 2, w * 0.5);
    g.addColorStop(0, 'rgba(60, 35, 20, 0.5)');
    g.addColorStop(0.6, 'rgba(60, 35, 20, 0.2)');
    g.addColorStop(1, 'rgba(60, 35, 20, 0)');
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
  });
}

// 네모 타일 무늬(욕실, 현관).
function tileTexture(base: string, line: string): THREE.CanvasTexture {
  const texture = canvasTexture(128, 128, (c, w, h) => {
    c.fillStyle = base;
    c.fillRect(0, 0, w, h);
    c.fillStyle = line;
    c.fillRect(0, 0, w / 2, h / 2);
    c.fillRect(w / 2, h / 2, w / 2, h / 2);
  });
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

// 물가 바닥(수영장): 무늬 없는 밝은 타일. 줄눈만 옅게 보인다.
function deckTexture(): THREE.CanvasTexture {
  const texture = canvasTexture(128, 128, (c, w, h) => {
    c.fillStyle = '#eef0ec';
    c.fillRect(0, 0, w, h);
    c.fillStyle = '#dde2df';
    c.fillRect(0, 0, w, 3);
    c.fillRect(0, 0, 3, h);
  });
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

// 고무 바닥(헬스장): 맞물려 깐 네모 매트. 이음매가 옅게 보이고 색 알갱이가 점점이 박혀 있다.
function rubberTexture(): THREE.CanvasTexture {
  const texture = canvasTexture(256, 256, (c, w, h) => {
    c.fillStyle = '#aab6bd';
    c.fillRect(0, 0, w, h);
    const random = seeded(977);
    const flecks = ['#c9d3d8', '#8f9ea8', '#e6c98f', '#9cc4bd', '#e3a79b'];
    for (let i = 0; i < 520; i++) {
      c.fillStyle = flecks[Math.floor(random() * flecks.length)];
      c.globalAlpha = 0.5 + random() * 0.4;
      c.fillRect(random() * w, random() * h, 2 + random() * 2, 2 + random() * 2);
    }
    c.globalAlpha = 1;
    c.strokeStyle = 'rgba(70, 86, 96, 0.35)';
    c.lineWidth = 3;
    c.strokeRect(0, 0, w, h);
    c.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    c.lineWidth = 2;
    c.strokeRect(3, 3, w - 6, h - 6);
  });
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

interface WallFrame {
  group: THREE.Group;
  live: THREE.Group;
  // 방 좌표의 「벽을 따라 잰 위치」를 벽 기준 x 로 바꾼다.
  along(at: number): number;
  from: number;
  to: number;
}

// 낮은 벽 한 토막의 상자(가운데, 크기).
const PT = 0.12;
function partitionBox(part: PartitionDef): { cx: number; cz: number; w: number; d: number; h: number } {
  const h = part.height ?? 0.75;
  const alongX = Math.abs(part.to[0] - part.from[0]) >= Math.abs(part.to[1] - part.from[1]);
  const length = alongX ? Math.abs(part.to[0] - part.from[0]) : Math.abs(part.to[1] - part.from[1]);
  return {
    cx: (part.from[0] + part.to[0]) / 2,
    cz: (part.from[1] + part.to[1]) / 2,
    w: alongX ? length + PT : PT,
    d: alongX ? PT : length + PT,
    h,
  };
}

// 그리지 않고 길과 자리만 계산한다. 방을 지을 때와, 꾸미는 중에 길이 막혔는지 볼 때 쓴다.
export function layoutRoom(scene: SceneDef): { nav: NavGrid; spots: Record<SpotKind, Spot[]> } {
  const { width: W, depth: D } = scene.room;
  const nav = new NavGrid(-W / 2, -D / 2, W, D, 0.2);
  for (const part of scene.room.partitions ?? []) {
    const { cx, cz, w, d } = partitionBox(part);
    nav.block({ x: cx, z: cz, w, d, rot: 0 }, 0.16);
  }
  const spots: Record<SpotKind, Spot[]> = { desk: [], rest: [], lounge: [], shelf: [] };
  for (const def of scene.furniture) {
    const entry = ALL_FURNITURE[def.kind];
    const rot = (def.rot ?? 0) * DEG;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const toRoom = (x: number, z: number): [number, number] => [def.at[0] + x * cos + z * sin, def.at[1] - x * sin + z * cos];
    const scale = def.kind === 'plant' ? (def.scale ?? 1) : 1;
    for (const rect of entry.footprint(def)) {
      const [x, z] = toRoom(rect.x, rect.z);
      nav.block({ x, z, w: rect.w * scale, d: rect.d * scale, rot }, 0.14);
    }
    entry.spots(def).forEach((local, order) => {
      const [x, z] = toRoom(local.at[0], local.at[1]);
      let seat: Seat | null = null;
      if (local.seat) {
        const [sx, sz] = toRoom(local.seat.at[0], local.seat.at[1]);
        seat = { x: sx, z: sz, height: local.seat.height, facing: local.seat.facing * DEG + rot, dangle: local.seat.dangle, look: (local.seat.look ?? 0) * DEG, soak: local.seat.soak };
      }
      const list = spots[local.kind];
      list.push({
        kind: local.kind,
        slot: list.length,
        x,
        z,
        facing: local.facing * DEG + rot,
        seat,
        name: `${def.id}:${order}`,
        act: local.act ?? null,
        // 책상의 화면은 책상 번호(variant) 칸에 들어 있다.
        screen: def.kind === 'desk' || def.kind === 'officeDesk' ? (def.variant ?? 0) : null,
        lap: local.lap ?? 0,
        start: local.start ?? null,
      });
    });
  }
  scene.spots.forEach((free, order) => {
    const list = spots[free.kind];
    const facing = free.facing * DEG;
    const seat: Seat | null = free.seat ? { x: free.at[0], z: free.at[1], height: free.seat.height, facing, dangle: false, look: 0 } : null;
    list.push({ kind: free.kind, slot: list.length, x: free.at[0], z: free.at[1], facing, seat, name: free.name ?? `free:${order}`, act: null, screen: null, lap: 0, start: null });
  });
  return { nav, spots };
}

export function buildRoom(scene: SceneDef): Room {
  const TONE = tone();
  const { width: W, depth: D, wallHeight: H, wallThickness: T } = scene.room;
  const group = new THREE.Group();
  const fixed = new THREE.Group();
  const live = new THREE.Group();
  const fixtures: Fixtures = { screens: [], glows: [], sheens: [], lamps: [], tickers: [], flags: { tv: false }, doors: [] };
  const ctx: BuildCtx = { fixed, live, fixtures };
  // 빛을 등져 어둡게 죽는 면을 스스로 조금 밝히는 재질들(밝기는 applyMood 가 낮밤에 맞춘다).
  const lifts: Array<{ material: THREE.MeshStandardMaterial; gain: number }> = [];

  // ---------- 받침과 바닥 ----------
  const pool = scene.room.pool;
  let floorMat: THREE.MeshStandardMaterial;
  let floor: THREE.Mesh;
  // 받침 밑면 깊이(그림자 판을 그 아래에 깐다).
  let baseBottom = -0.52;
  // 수영장의 받침과 벽 단면은 갈색 대신 밝은 돌색으로 맞춘다.
  const baseMat = mat(scene.room.pool && SKIN ? 0xd3d9d4 : PAL.base, { rough: 0.9 });
  // 그림 질감: 젖은 바닥 반사 판(안에서 볼 때는 앞바닥까지 잇는다).
  let wet: ReturnType<typeof wetFloor> | null = null;
  if (pool) {
    // 수영장이 있는 방: 받침과 바닥에 구멍을 내고 그 안에 물을 채운다. 바닥은 모두 타일이다.
    baseBottom = -(pool.depth + 0.32);
    const outer: [number, number, number, number] = [-W / 2 - T - 0.15, -D / 2 - T - 0.15, W / 2 + 0.15, D / 2 + 0.15];
    // 온수탕도 바닥에 파묻혀 있으니 같은 자리에 구멍을 낸다.
    const tubs = scene.furniture.filter((def) => def.kind === 'hotTub').map(tubHole);
    const ring = new THREE.ExtrudeGeometry(holedShape(outer, pool.rect, 0.12, tubs), { depth: pool.depth, bevelEnabled: false });
    ring.rotateX(-Math.PI / 2);
    put(live, ring, baseMat, [0, -pool.depth - 0.02, 0]);
    put(live, box(W + T + 0.3, 0.3, D + T + 0.3), baseMat, [-T / 2, -pool.depth - 0.17, -T / 2]);
    // 그림 질감은 한 장에 타일이 4칸씩 들어 있다.
    const tiles = SKIN ? skinTexture(TONE?.floor ?? 'floor') : deckTexture();
    tiles.repeat.set(SKIN ? 1 / 2.4 : 1 / 0.6, SKIN ? 1 / 2.4 : 1 / 0.6);
    floorMat = new THREE.MeshStandardMaterial({ map: tiles, roughness: 0.5 });
    const deck = new THREE.ShapeGeometry(holedShape([-W / 2, -D / 2, W / 2, D / 2], pool.rect, 0, tubs));
    deck.rotateX(-Math.PI / 2);
    floor = put(live, deck, floorMat, [0, 0, 0], { cast: false });
    if (SKIN) {
      // 따뜻한 햇빛과 섞이면 분홍빛이 돌아, 찬 색을 조금 곱하고 그림 색으로 살짝 밝힌다.
      floorMat.color.set(TONE?.floorTint ?? 0xbcd8ff);
      floorMat.emissive.set(TONE ? 0xffffff : 0xdfe8ff);
      floorMat.emissiveMap = tiles;
      lifts.push({ material: floorMat, gain: 0.16 });
      wet = wetFloor(new THREE.ShapeGeometry(holedShape([-W / 2, -D / 2, W / 2, D / 2], pool.rect, 0, tubs)));
      wet.rotation.x = -Math.PI / 2;
      wet.position.y = 0.008;
      live.add(wet);
    }
    buildPool(pool, ctx);
  } else {
    put(fixed, rbox(W + T + 0.3, 0.5, D + T + 0.3, 0.12), baseMat, [-T / 2, -0.27, -T / 2]);
    put(fixed, box(W + 0.02, 0.06, D + 0.02), mat(PAL.woodDark), [0, -0.031, 0], { cast: false });
    const planks = plankTexture();
    planks.repeat.set(W / 4.2, D / 4.2);
    floorMat = new THREE.MeshStandardMaterial({ map: planks, roughness: 0.78 });
    floor = put(live, new THREE.PlaneGeometry(W, D), floorMat, [0, 0, 0], { rot: [-Math.PI / 2, 0, 0], cast: false });
  }
  // 꾸미기에서 고른 바닥 색(무늬 위에 곱해 입힌다).
  if (scene.style?.floor !== undefined) floorMat.color.setHex(scene.style.floor);
  floor.name = 'floor';

  const padMat = new THREE.MeshBasicMaterial({ map: padTexture(), transparent: true, depthWrite: false, toneMapped: false });
  const pad = put(live, new THREE.PlaneGeometry(W + D + 5, W + D + 5), padMat, [0, baseBottom - 0.01, 0], { rot: [-Math.PI / 2, 0, 0], cast: false, receive: false });
  pad.userData.noAO = true;
  pad.renderOrder = -1;

  // ---------- 방마다 다른 바닥 ----------
  const floorKinds = {
    tile: new THREE.MeshStandardMaterial({ map: tileTexture('#f2efe8', '#dcd6ca'), roughness: 0.55 }),
    bath: new THREE.MeshStandardMaterial({ map: tileTexture('#e3eef2', '#cfe0e8'), roughness: 0.4 }),
    room: mat(0xf1dfb2, { rough: 0.85 }),
    rubber: new THREE.MeshStandardMaterial({ map: rubberTexture(), roughness: 0.92 }),
  };
  for (const zone of scene.room.floors ?? []) {
    const [x0, z0, x1, z1] = zone.rect;
    const material = floorKinds[zone.kind];
    const plane = put(live, new THREE.PlaneGeometry(x1 - x0, z1 - z0), material, [(x0 + x1) / 2, 0.004, (z0 + z1) / 2], { rot: [-Math.PI / 2, 0, 0], cast: false });
    if (material.map) {
      // 타일 한 장이 0.6 쯤 되게 무늬를 되풀이한다.
      const uv = plane.geometry.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * (x1 - x0)) / 1.2, (uv.getY(i) * (z1 - z0)) / 1.2);
    }
  }

  // ---------- 벽 ----------
  const wallMat = SKIN && pool ? skinWall(3.2, TONE) : mat(scene.style?.wall ?? PAL.wall, { rough: 0.95 });
  if (SKIN && pool) {
    wallMat.color.set(TONE?.wall ?? 0xcbe2ff);
    wallMat.emissive.set(0xffffff);
    lifts.push({ material: wallMat, gain: 0.22 });
  }
  const capMat = mat(SKIN && pool ? 0xf1efe8 : PAL.wallCap, { rough: 0.95 });
  const trimMat = mat(PAL.wallTrim, { rough: 0.8 });
  const vaultTopMat = mat(0xf6f5f0, { rough: 0.6 });
  const frames: Record<WallName, WallFrame> = {
    left: makeWallFrame('left'),
    back: makeWallFrame('back'),
  };

  function makeWallFrame(name: WallName): WallFrame {
    const g = new THREE.Group();
    const l = new THREE.Group();
    if (name === 'left') {
      for (const node of [g, l]) {
        node.position.set(-W / 2, 0, 0);
        node.rotation.y = Math.PI / 2;
      }
      fixed.add(g);
      live.add(l);
      return { group: g, live: l, along: (at) => -at, from: -D / 2, to: D / 2 + T };
    }
    for (const node of [g, l]) node.position.set(0, 0, -D / 2);
    fixed.add(g);
    live.add(l);
    return { group: g, live: l, along: (at) => at, from: -W / 2, to: W / 2 };
  }

  // 벽마다 창이 차지하는 구간(가운데와 길이). 받은 창밖 그림을 이 구간에 한 장으로 펼친다.
  const skyRange = {} as Record<WallName, { mid: number; span: number }>;
  for (const name of ['left', 'back'] as const) {
    const on = scene.room.windows.filter((w) => w.wall === name);
    const lo = Math.min(...on.map((w) => frames[name].along(w.at) - w.width / 2));
    const hi = Math.max(...on.map((w) => frames[name].along(w.at) + w.width / 2));
    skyRange[name] = on.length > 0 ? { mid: (lo + hi) / 2, span: hi - lo + 0.4 } : { mid: 0, span: SKY_SPAN_W };
    // 남산타워가 창 사이 기둥에 걸리면 비스듬히 볼 때 가려진다. 가장 가까운 창 한가운데에 오게 그림을 민다.
    if (SKY_IMG && on.length > 0) {
      const range = skyRange[name];
      const at = (w: WindowDef): number => (frames[name].along(w.at) - range.mid) / range.span + 0.5;
      const near = on.reduce((a, b) => (Math.abs(at(b) - TOWER_U) < Math.abs(at(a) - TOWER_U) ? b : a));
      range.mid += (at(near) - TOWER_U) * range.span;
    }
  }
  const skyMats: THREE.MeshStandardMaterial[] = [];
  const cityLights: THREE.MeshBasicMaterial[] = [];
  const cityMats: THREE.MeshStandardMaterial[] = [];
  const nightMats: THREE.MeshBasicMaterial[] = [];
  const duskMats: THREE.MeshBasicMaterial[] = [];
  // 밤 건물 그림은 낮·노을 그림과 구도가 달라(타워 자리가 다르다) 서서히 겹치면 타워가 둘로 보인다. 따로 모아 짧게 바꿔 낀다.
  const nightCityMats: THREE.MeshBasicMaterial[] = [];
  const duskCityMats: THREE.MeshBasicMaterial[] = [];
  // 천창에 깐 올려다본 하늘 그림들. 창밖 구름과 같은 빠르기로 흐른다.
  const zenithMaps: THREE.Texture[] = [];
  // 천창의 하늘을 천장 면에 붙은 그림이 아니라 먼 하늘로 보이게 한다: 그림 자리를 면 위의 자리가 아니라 눈에서 그 점을 보는 방향으로 정한다.
  // 그러면 걸어도 구름이 천장에 붙어 따라 밀리지 않고, 창 쪽(낮은 하늘)으로 갈수록 구름이 작고 촘촘해져 멀리 떠 있는 것처럼 보인다.
  // 위에서 보는 직교 카메라에는 보는 방향이 하나뿐이라 원래 자리대로 그린다.
  const farSkyShift = { value: new THREE.Vector2() };
  // 시안: 주소의 `?skyk=`(구름 크기. 클수록 작고 촘촘하다)·`?skyf=`(낮은 하늘이 눌리는 정도. 작을수록 많이 눌린다)로 바꿔 볼 수 있다.
  const skyParam = (key: string, base: number): number => {
    const v = Number(new URLSearchParams(location.search).get(key));
    return Number.isFinite(v) && v > 0 ? v : base;
  };
  const FAR_SKY = { scale: skyParam('skyk', 1.5), flat: skyParam('skyf', 0.35) };
  const farSky = <M extends THREE.Material>(material: M): M => {
    material.onBeforeCompile = (shader) => {
      shader.uniforms.farSkyShift = farSkyShift;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vFarSkyPos;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvFarSkyPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      const uvOf = (fallback: string): string => `(isOrthographic ? ${fallback} : farSkyUv())`;
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec3 vFarSkyPos;
uniform vec2 farSkyShift;
vec2 farSkyUv() {
  vec3 d = normalize(vFarSkyPos - cameraPosition);
  vec2 q = d.xz / (max(d.y, 0.0) + ${FAR_SKY.flat.toFixed(3)});
  // 구름 크기는 머리 위가 아니라 앞쪽(뒤 벽 쪽) 낮은 하늘을 기준으로 바꾼다. 머리 위를 기준으로 키우면 앞쪽 구름이 벽 너머로 밀려나 빈 하늘만 남는다.
  vec2 anchor = vec2(0.0, -0.9);
  return ((q - anchor) * ${FAR_SKY.scale.toFixed(3)} + anchor * 0.7 + 0.5 + farSkyShift) / ${ZENITH_TILES.toFixed(1)};
}`,
        )
        .replace('#include <map_fragment>', THREE.ShaderChunk.map_fragment.replace('vMapUv', uvOf('vMapUv')))
        .replace('#include <emissivemap_fragment>', THREE.ShaderChunk.emissivemap_fragment.replace('vEmissiveMapUv', uvOf('vEmissiveMapUv')));
    };
    return material;
  };
  // 밤하늘 그림에 별을 더한다. 구름과 지평선 쪽 밝은 하늘에서는 별이 묻히고, 별마다 조금씩 다르게 깜빡인다.
  // `at` 은 별 그림에서 읽을 자리를 내는 GLSL 식. 시안: 주소의 `?stars=` 로 밝기를 바꿔 볼 수 있다(0 이면 끈다).
  const starTime = { value: 0 };
  const STAR_GAIN = Number(new URLSearchParams(location.search).get('stars') ?? 1) || 0;
  const starry = <M extends THREE.MeshBasicMaterial>(material: M, at: string, key: string): M => {
    const before = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      before.call(material, shader, renderer);
      shader.uniforms.starMap = { value: starField() };
      shader.uniforms.starTime = starTime;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vStarUv;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvStarUv = uv;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vStarUv;\nuniform sampler2D starMap;\nuniform float starTime;')
        .replace(
          '#include <color_fragment>',
          `{
  vec2 starAt = ${at};
  float under = dot(diffuseColor.rgb / max(diffuse, vec3(0.001)), vec3(0.2126, 0.7152, 0.0722));
  float clear = 1.0 - smoothstep(0.055, 0.12, under);
  float twinkle = 0.76 + 0.24 * sin(starTime * 1.7 + starAt.x * 211.0 + starAt.y * 173.0);
  diffuseColor.rgb += texture2D(starMap, starAt).rgb * clear * twinkle * ${(STAR_GAIN * 1.8).toFixed(3)};
}
#include <color_fragment>`,
        );
    };
    material.customProgramCacheKey = () => `stars:${key}`;
    return material;
  };
  // 벽마다 한 대씩, 창밖 하늘을 가끔 가로지르는 비행기.
  const flights = new Map<string, Flight>();
  const flightOf = (wall: string, span: number, side: THREE.Side): Flight => {
    let flight = flights.get(wall);
    if (flight) return flight;
    const art = planeArt();
    const tex = (canvas: HTMLCanvasElement): THREE.CanvasTexture => {
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 8;
      return texture;
    };
    const day = tex(art.day);
    const material = new THREE.MeshBasicMaterial({ map: day, transparent: true, depthWrite: false, visible: false, side });
    flight = { material, day, night: tex(art.night), span, wait: 6 + Math.random() * 30, t: 0, dir: 1, v: 0.8 };
    flights.set(wall, flight);
    return flight;
  };
  // 천창 위를 지나가는 비행기. 구름처럼 눈에서 보는 방향으로 자리를 정해 먼 하늘에 떠 보인다. `planeAt` 이 그 방향 자리를 그림 자리로 옮긴다.
  const skyPlane = {
    at: { value: new THREE.Matrix3() },
    material: null as THREE.MeshBasicMaterial | null,
    day: null as THREE.CanvasTexture | null,
    night: null as THREE.CanvasTexture | null,
    wait: 4 + Math.random() * 20,
    t: 0,
    from: new THREE.Vector2(),
    to: new THREE.Vector2(),
  };
  const skyPlaneMaterial = (): THREE.MeshBasicMaterial => {
    const art = planeTopArt();
    const tex = (canvas: HTMLCanvasElement): THREE.CanvasTexture => {
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 16;
      return texture;
    };
    skyPlane.day = tex(art.day);
    skyPlane.night = tex(art.night);
    const material = new THREE.MeshBasicMaterial({ map: skyPlane.day, transparent: true, depthWrite: false, visible: false, side: THREE.DoubleSide });
    material.onBeforeCompile = (shader) => {
      shader.uniforms.planeAt = skyPlane.at;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vFarSkyPos;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvFarSkyPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec3 vFarSkyPos;
uniform mat3 planeAt;
vec2 planeUv() {
  vec3 d = normalize(vFarSkyPos - cameraPosition);
  vec2 q = d.xz / (max(d.y, 0.0) + ${FAR_SKY.flat.toFixed(3)});
  return (planeAt * vec3(q, 1.0)).xy;
}`,
        )
        // 위에서 보는 직교 카메라에는 그리지 않는다.
        .replace('#include <map_fragment>', `if (isOrthographic) discard;\n${THREE.ShaderChunk.map_fragment.replace('vMapUv', 'planeUv()')}`);
    };
    material.customProgramCacheKey = () => 'sky-plane';
    skyPlane.material = material;
    return material;
  };
  const sunWindows: WindowDef[] = [];

  // 벽 하나의 창(벽을 따라 순서대로)과 휘는 구간. ribbed 창이 난 벽은 첫 창과 끝 창에서 기둥 하나만큼 더 휘고, 벽 끝까지 얼마 안 남으면 끝까지 휜다.
  const wallSpan = (name: WallName) => {
    const frame = frames[name];
    const windows = scene.room.windows
      .filter((w) => w.wall === name)
      .map((w) => ({ def: w, x: frame.along(w.at) }))
      .sort((a, b) => a.x - b.x);
    const vault = windows.some((w) => w.def.style === 'ribbed');
    let v0 = frame.from;
    let v1 = frame.to;
    if (vault) {
      const first = windows[0];
      const last = windows[windows.length - 1];
      const a = first.x - first.def.width / 2 - VAULT.pier;
      const b = last.x + last.def.width / 2 + VAULT.pier;
      if (a - frame.from > 1) v0 = a;
      if (frame.to - b > 1) v1 = b;
    }
    // 휜 벽은 창턱이 가장 낮은 창의 곡선 하나를 다 같이 쓴다. 창턱이 높은 창(문 위)은 그 곡선의 중간(f0)부터 시작한다.
    const low = vault ? Math.min(...windows.map((w) => w.def.bottom)) : 0;
    const startOf = (bottom: number): number => (bottom > low + 1e-3 ? Math.asin((bottom - low) / vaultRadii(low)[1]) / VAULT.sweep : 0);
    return { windows, vault, v0, v1, low, startOf };
  };
  // 뒤 벽이 왼쪽 모서리까지 휘면, 왼쪽 벽의 뒤 끝도 그 등과 같은 곡선으로 깎는다(곧게 두면 휜 벽 뒤로 모서리가 튀어나온다).
  // 값은 모서리에 닿는 휜 벽의 창턱 높이. 왼쪽 벽도 휘는 방이면 깎지 않는다.
  const backSpan = wallSpan('back');
  const cornerBottom =
    backSpan.vault && backSpan.v0 === frames.back.from && !wallSpan('left').vault ? backSpan.windows[0].def.bottom : null;

  for (const name of ['left', 'back'] as const) {
    const frame = frames[name];
    const g = frame.group;
    const { windows, vault, v0, v1, low, startOf } = wallSpan(name);
    const y0 = -0.04;
    const piece = (x0: number, x1: number, bottom: number, top: number): void => {
      if (x1 - x0 < 1e-3 || top - bottom < 1e-3) return;
      put(g, box(x1 - x0, top - bottom, T), wallMat, [(x0 + x1) / 2, (bottom + top) / 2, -T / 2]);
    };
    // ribbed 창이 난 벽은 창턱 높이부터 위쪽이 방 안으로 둥글게 휜다. 창마다 창턱 높이가 달라도(문 위의 짧은 창) 벽 꼭대기는 한 줄로 만난다.
    let cursor = v0;
    if (vault) {
      windows.forEach(({ def, x }, i) => {
        // 이 창이 맡는 구간: 옆 창과의 사이 기둥 한가운데까지.
        const next = windows[i + 1];
        const hi = next ? (x + def.width / 2 + next.x - next.def.width / 2) / 2 : v1;
        const a = x - def.width / 2;
        const b = x + def.width / 2;
        piece(cursor, hi, y0, def.bottom);
        const f0 = startOf(def.bottom);
        put(g, vaultShell(low, a - cursor, 0, T, f0, 0.96), wallMat, [(cursor + a) / 2, 0, 0]);
        put(g, vaultShell(low, hi - b, 0, T, f0, 0.96), wallMat, [(b + hi) / 2, 0, 0]);
        // 곧은 벽 위에서 휜 벽이 시작하는 자리(문 위)는 안으로 조금 나와 있다. 그 턱을 흰 선반으로 받친다.
        if (f0 > 0) {
          const out = vaultRadii(low)[0] * (1 - Math.cos(f0 * VAULT.sweep));
          put(g, box(hi - cursor, 0.07, T + out + 0.05), vaultTopMat, [(cursor + hi) / 2, def.bottom - 0.035, (out + 0.05 - T) / 2], { cast: false });
        }
        // 창 꼭대기 틀을 기둥 위로도 이어, 벽 꼭대기가 한 가지 색 띠로 보이게 한다.
        for (const [p0, p1] of [[cursor, a], [b, hi]]) {
          if (p1 - p0 > 1e-3) put(g, vaultShell(low, p1 - p0, pool && name === 'back' ? -0.002 : -FRAME_OUT, pool && name === 'back' ? T + 0.002 : T + FRAME_OUT, 0.95, 1), vaultTopMat, [(p0 + p1) / 2, 0, 0], { cast: false });
        }
        buildVaultWindow(def, x, low, f0, g, frame.live);
        if (def.sun) sunWindows.push(def);
        cursor = hi;
      });
      if (pool && name === 'back') {
        // 휜 벽은 꼭대기에서 기울어 끝나 윗면이 방 안쪽으로 비탈진다. 벽의 안팎 면을 기울던 그대로 조금 더 올려 수평으로 한 번에 자른 모양으로 끝낸다.
        // 안쪽에 세로 턱이 생기지 않고, 기운 벽을 수평으로 잘랐으니 윗면은 벽 두께보다 넓다.
        const cos = Math.cos(VAULT.sweep);
        const sin = Math.sin(VAULT.sweep);
        const [ra, rb] = vaultRadii(low);
        const outerZ = VAULT.depth - T * cos;
        const innerZ = VAULT.depth;
        // 꼭대기에서 안쪽 면이 높이 1 을 오를 때 방 안으로 들어오는 거리. 바깥쪽은 곧게 올려야 창틀 등이 뒤로 삐져나와 보이지 않는다.
        const innerLean = (ra * sin) / (rb * cos);
        // 윗면 높이는 옆 벽 꼭대기(단면 띠 윗면)와 같게 해서, 모서리에서 턱 없이 한 줄로 이어지게 한다.
        const ridgeY = H;
        const topY = H + 0.03;
        const section = new THREE.Shape();
        section.moveTo(outerZ, topY);
        section.lineTo(innerZ + (topY - ridgeY + T * sin) * innerLean, topY);
        section.lineTo(innerZ, ridgeY - T * sin);
        section.lineTo(outerZ, ridgeY);
        section.closePath();
        // 왼쪽은 모서리까지 휘면 옆 벽 두께 위까지, 오른쪽은 끝의 「단면」 띠(폭 0.03) 위까지 덮는다.
        const from = v0 > frame.from ? v0 - 0.03 : v0 - T;
        const to = v1 + 0.03;
        const top = new THREE.ExtrudeGeometry(section, { depth: to - from, bevelEnabled: false });
        top.rotateY(-Math.PI / 2);
        put(g, top, capMat, [to, 0, 0], { cast: false });

      }
      // 휜 구간 양 끝의 「단면」 색.
      if (v0 > frame.from) put(g, vaultShell(low, 0.03, 0, T, startOf(windows[0].def.bottom)), capMat, [v0 - 0.015, 0, 0], { cast: false });
      put(g, vaultShell(low, 0.03, 0, T, startOf(windows[windows.length - 1].def.bottom)), capMat, [v1 + 0.015, 0, 0], { cast: false });
      // 곧은 구간.
      for (const [x0, x1] of [[frame.from, v0], [v1, frame.to]]) {
        if (x1 - x0 < 1e-3) continue;
        piece(x0, x1, y0, H);
        put(g, box(x1 - x0, 0.03, T), capMat, [(x0 + x1) / 2, H + 0.015, -T / 2], { cast: false });
      }
    } else {
      for (const { def, x } of windows) {
        const a = x - def.width / 2;
        const b = x + def.width / 2;
        piece(cursor, a, y0, H);
        piece(a, b, y0, def.bottom);
        piece(a, b, def.top, H);
        cursor = b;
        buildWindow(def, x, g, frame.live);
        if (def.sun) sunWindows.push(def);
      }
      // 왼쪽 벽의 뒤 끝: 뒤 벽이 휘면 그 등을 따라 깎은 토막으로 끝낸다.
      const cut = name === 'left' && cornerBottom !== null ? vaultBack(cornerBottom) : null;
      const end = cut ? D / 2 - cut[cut.length - 1][0] : frame.to;
      piece(cursor, end, y0, H);
      if (cut) {
        const shape = new THREE.Shape();
        shape.moveTo(end, y0);
        shape.lineTo(frame.to, y0);
        for (const [z, y] of cut) shape.lineTo(D / 2 - z, y);
        shape.closePath();
        const geo = new THREE.ExtrudeGeometry(shape, { depth: T, bevelEnabled: false });
        geo.translate(0, 0, -T);
        put(g, geo, wallMat, [0, 0, 0]);
      }
      // 잘린 벽 윗면에 살짝 다른 색을 입혀 「단면」처럼 보이게 한다.
      put(g, box(end - frame.from, 0.03, T), capMat, [(frame.from + end) / 2, H + 0.015, -T / 2], { cast: false });
    }
    // 끝면.
    const endX = name === 'left' ? frame.from : frame.to;
    const endH = vault && (name === 'left' ? v0 === frame.from : v1 === frame.to) ? windows[name === 'left' ? 0 : windows.length - 1].def.bottom : H + 0.04;
    put(g, box(0.03, endH, T), capMat, [endX + (name === 'left' ? -0.015 : 0.015), endH / 2, -T / 2], { cast: false });
    // 걸레받이.
    const inner0 = name === 'left' ? -D / 2 : -W / 2;
    const inner1 = name === 'left' ? D / 2 : W / 2;
    put(g, box(inner1 - inner0, 0.13, 0.035), trimMat, [(inner0 + inner1) / 2, 0.065, 0.0175]);
  }

  // 휜 벽을 옆에서 본 모양(가로가 방 안쪽, 세로가 높이): 창턱 높이에서 곧게 올라오다 방 안으로 둥글게 기울어 넘어오는 띠.
  // 바깥 면에서 잰 깊이 s0~s1 사이, 각 f0~f1(0 이 창턱, 1 이 벽 꼭대기) 사이만 채운다. 가운데가 벽을 따라 0 에 오고 폭은 width 다.
  function vaultRadii(bottom: number): [number, number] {
    return [VAULT.depth / (1 - Math.cos(VAULT.sweep)), (H - bottom) / Math.sin(VAULT.sweep) - T];
  }

  // 휜 벽 바깥 면(등)을 옆에서 본 선: [방 안쪽으로 들어온 거리, 높이]. 창턱에서 벽 꼭대기까지.
  function vaultBack(bottom: number): Array<[number, number]> {
    const [ra, rb] = vaultRadii(bottom);
    const steps = 16;
    const line: Array<[number, number]> = [];
    for (let i = 0; i <= steps; i++) {
      const angle = (i / steps) * VAULT.sweep;
      line.push([ra - (ra + T) * Math.cos(angle), bottom + (rb + T) * Math.sin(angle)]);
    }
    return line;
  }

  function vaultShell(bottom: number, width: number, s0: number, s1: number, f0 = 0, f1 = 1): THREE.BufferGeometry {
    const [ra, rb] = vaultRadii(bottom);
    const from = Math.PI - f0 * VAULT.sweep;
    const to = Math.PI - f1 * VAULT.sweep;
    const shape = new THREE.Shape();
    shape.moveTo(ra + (ra + T - s0) * Math.cos(from), bottom + (rb + T - s0) * Math.sin(from));
    shape.absellipse(ra, bottom, ra + T - s0, rb + T - s0, from, to, true);
    shape.lineTo(ra + (ra + T - s1) * Math.cos(to), bottom + (rb + T - s1) * Math.sin(to));
    shape.absellipse(ra, bottom, ra + T - s1, rb + T - s1, to, from, false);
    shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, { depth: width, bevelEnabled: false, curveSegments: 28 });
    // 그림의 가로를 방 안쪽(+z)으로, 두께를 벽을 따라(x) 가게 돌린다.
    geo.rotateY(-Math.PI / 2);
    geo.translate(width / 2, 0, 0);
    return geo;
  }

  // 휜 벽 두께 한가운데의 곡면 위 점과 그 자리의 기운 각(f 가 0 이면 창턱, 1 이면 벽 꼭대기).
  function vaultPoint(bottom: number, f: number): [number, number, number] {
    const [ra, rb] = vaultRadii(bottom);
    const angle = f * VAULT.sweep;
    return [bottom + (rb + T / 2) * Math.sin(angle), ra - (ra + T / 2) * Math.cos(angle), angle];
  }

  // 휜 벽의 유리: 벽 두께 한가운데를 따라 휜 면. 창밖 하늘 그림을 입힌다.
  function vaultGlass(bottom: number, width: number, f0 = 0): THREE.BufferGeometry {
    const steps = 28;
    const pos: number[] = [];
    const uv: number[] = [];
    const index: number[] = [];
    for (let i = 0; i <= steps; i++) {
      const [y, z] = vaultPoint(bottom, f0 + ((1 - f0) * i) / steps);
      pos.push(-width / 2, y, z, width / 2, y, z);
      uv.push(0, i / steps, 1, i / steps);
      if (i < steps) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(index);
    geo.computeVertexNormals();
    return geo;
  }

  // 휜 벽에 난 창 한 칸: 벽과 같은 곡면의 유리, 둘레의 흰 틀, 곡면을 따라 휜 흰 창살.
  // bottom 은 곡선이 시작하는 높이, f0 은 이 창이 그 곡선의 어디서부터 시작하는가(0 이면 창턱이 bottom).
  function buildVaultWindow(def: WindowDef, x: number, bottom: number, f0: number, g: THREE.Group, l: THREE.Group): void {
    const w = def.width;
    const frameMat = mat(0xf6f5f0, { rough: 0.6 });
    const f = VAULT.frame;
    // 양옆 틀, 창턱, 꼭대기 틀(벽 두께 전체).
    for (const side of [-1, 1]) put(g, vaultShell(bottom, f, -FRAME_OUT, T + FRAME_OUT, f0), frameMat, [x + side * (w / 2 - f / 2), 0, 0]);
    put(g, vaultShell(bottom, w, -FRAME_OUT, T + FRAME_OUT, f0, f0 + 0.05 * (1 - f0)), frameMat, [x, 0, 0]);
    put(g, vaultShell(bottom, w, -FRAME_OUT, T + FRAME_OUT, 0.95, 1), frameMat, [x, 0, 0]);
    // 휜 세로 창살.
    const s = T / 2 - VAULT.bar / 2;
    const cols = Math.max(2, Math.round(w / 0.6));
    for (let i = 1; BARS && i < cols; i++) put(g, vaultShell(bottom, VAULT.bar, s, s + VAULT.bar, f0), frameMat, [x - w / 2 + (w * i) / cols, 0, 0]);
    // 곡면을 따라 놓인 가로 창살.
    const rows = Math.max(2, Math.round((H - def.bottom) / 0.62));
    for (let i = 1; BARS && i < rows; i++) {
      const [y, z, angle] = vaultPoint(bottom, f0 + ((1 - f0) * i) / rows);
      put(g, box(w, VAULT.bar, VAULT.bar), frameMat, [x, y, z], { rot: [angle, 0, 0] });
    }
    // 창턱이 높은 짧은 창(문 위)은 올려다보는 자리라 빌딩 없이 하늘만 보인다.
    addScenery(l, () => vaultGlass(bottom, w - f, f0), [x, 0, 0], x, w - f, (H - def.bottom) * 1.12, true, def.bottom > 1.8 ? SKY_ONLY_V : 0);
  }

  // 창 한 칸의 창밖 풍경: 낮 그림 위에 밤의 불빛 그림을 겹친다. 벽을 따라 x 자리만큼 그림을 밀어 창마다 다른 빌딩이 보인다.
  function addScenery(l: THREE.Group, make: () => THREE.BufferGeometry, pos: [number, number, number], x: number, w: number, h: number, both: boolean, v0 = 0): void {
    const photo = SKY_IMG ? photoSky() : null;
    const { sky, lights, city } = photo ? { sky: photo.daySky, lights: photo.lights, city: photo.dayCity } : skyTexture();
    let span = SKY_SPAN_W * (h / SKY_SPAN_H);
    let u0 = (x - w / 2) / span;
    let u1 = (x + w / 2) / span;
    let v1 = 1;
    if (photo) {
      // 받은 그림은 그 벽의 창 전체에 한 장을 펼친다(되풀이하면 뒤집힌 그림이 맞붙어 보인다). 비율이 맞게 위쪽 하늘을 잘라 낸다.
      const range = skyRange[l === frames.left.live ? 'left' : 'back'];
      span = range.span;
      u0 = (x - w / 2 - range.mid) / span + 0.5;
      u1 = (x + w / 2 - range.mid) / span + 0.5;
      if (v0 === 0) v1 = Math.min(1, (h * PHOTO_ASPECT) / span);
    }
    const side = both ? THREE.DoubleSide : THREE.FrontSide;
    const skyMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: sky, emissiveIntensity: 1, roughness: 1, side });
    skyMats.push(skyMat);
    const lightMat = new THREE.MeshBasicMaterial({ map: lights, transparent: true, opacity: 0, depthWrite: false, side, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    cityLights.push(lightMat);
    const layers: Array<[THREE.Material, number]> = [[skyMat, 0]];
    // 밤 그림은 낮 그림과 같은 깊이에 그대로 덮는다. 앞으로 당기면 창틀·지붕 모서리 위로 샌다.
    const over = (map: THREE.Texture): THREE.MeshBasicMaterial =>
      new THREE.MeshBasicMaterial({ map, color: 0x9a9aa6, transparent: true, opacity: 0, depthWrite: false, side });
    if (photo) {
      // 별은 구름과 같이 흐르지 않게, 흐르는 그림 자리가 아니라 창의 제자리로 읽는다.
      const nightSky = starry(over(photo.nightSky), `vec2(vStarUv.x, vStarUv.y / ${PHOTO_ASPECT.toFixed(1)}) * ${(span / STAR_TILE).toFixed(4)}`, `window:${span.toFixed(3)}`);
      nightMats.push(nightSky);
      layers.push([nightSky, 2]);
      // 비행기: 밤하늘 위, 밤 건물 아래. 건물보다 높이 날아 낮 건물과는 겹치지 않는다.
      layers.push([flightOf(l === frames.left.live ? 'left' : 'back', span, side).material, 2.5]);
      // 노을 하늘: 낮 하늘 위, 건물 아래. 낮 하늘과 같이 흘러간다.
      const duskSky = new THREE.MeshBasicMaterial({ map: photo.duskSky, transparent: true, opacity: 0, depthWrite: false, side });
      duskMats.push(duskSky);
      layers.push([duskSky, 0.5]);
    }
    // 하늘만 보이는 짧은 창에는 빌딩 겹이 필요 없다.
    if (v0 === 0) {
      const cityMat = new THREE.MeshStandardMaterial({ color: 0x000000, map: city, emissive: 0xffffff, emissiveMap: city, emissiveIntensity: 1, roughness: 1, transparent: true, depthWrite: false, side, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
      cityMats.push(cityMat);
      layers.push([cityMat, 1]);
      if (photo) {
        // 노을 건물: 낮 건물 위, 밤 그림 아래.
        const duskCity = new THREE.MeshBasicMaterial({ map: photo.duskCity, transparent: true, opacity: 0, depthWrite: false, side, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
        duskMats.push(duskCity);
        duskCityMats.push(duskCity);
        layers.push([duskCity, 1.5]);
        const nightCity = over(photo.nightCity);
        nightCityMats.push(nightCity);
        layers.push([nightCity, 3]);
      }
    }
    layers.push([lightMat, 4]);
    for (const [material, order] of layers) {
      const geo = make();
      const uv = geo.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + (u1 - u0) * uv.getX(i), v0 + (v1 - v0) * uv.getY(i));
      const mesh = put(l, geo, material, pos, { cast: false, receive: false });
      if (order > 0) {
        mesh.renderOrder = order;
        mesh.userData.noAO = true;
      }
    }
  }

  function buildWindow(def: WindowDef, x: number, g: THREE.Group, l: THREE.Group): void {
    const w = def.width;
    const h = def.top - def.bottom;
    const cy = (def.top + def.bottom) / 2;
    const depth = T + 0.07;
    const zc = -T / 2;
    if (def.style === 'steel') {
      // 검은 철 틀의 큰 창(헬스장): 얇은 틀에 창살은 세로 하나, 위쪽 가로 하나뿐이고 커튼이 없다.
      const steel = mat(0x2a2c30, { rough: 0.55 });
      const bar = 0.045;
      put(g, box(w + 0.07, 0.07, depth), steel, [x, def.top, zc]);
      put(g, box(w + 0.07, 0.07, depth + 0.05), steel, [x, def.bottom, zc + 0.025]);
      for (const side of [-1, 1]) put(g, box(0.07, h, depth), steel, [x + side * (w / 2), cy, zc]);
      put(g, box(bar, h, bar), steel, [x, cy, zc]);
      put(g, box(w, bar, bar), steel, [x, def.bottom + h * 0.7, zc]);
      addScenery(l, () => new THREE.PlaneGeometry(w, h), [x, cy, -T - 0.01], x, w, h, false);
      return;
    }
    const wood = mat(PAL.wallTrim, { rough: 0.7 });
    // 창틀과 창살.
    put(g, rbox(w + 0.1, 0.08, depth, 0.02), wood, [x, def.top, zc]);
    put(g, rbox(0.08, h, depth, 0.02), wood, [x - w / 2, cy, zc]);
    put(g, rbox(0.08, h, depth, 0.02), wood, [x + w / 2, cy, zc]);
    put(g, rbox(w + 0.3, 0.06, T + 0.26, 0.02), wood, [x, def.bottom, zc + 0.07]);
    put(g, rbox(0.05, h, 0.05, 0.015), wood, [x, cy, zc]);
    put(g, rbox(w, 0.05, 0.05, 0.015), wood, [x, def.bottom + h * 0.62, zc]);
    // 창밖 하늘. 낮에는 환하게, 밤에는 짙은 남색으로 빛난다.
    addScenery(l, () => new THREE.PlaneGeometry(w, h), [x, cy, -T - 0.01], x, w, h, false);
    // 커튼과 봉.
    const cloth = mat(PAL.cream, { rough: 1 });
    const rodY = def.top + 0.22;
    put(g, cyl(0.018, 0.018, w + 0.72, 8), mat(PAL.woodDark), [x, rodY, 0.1], { rot: [0, 0, Math.PI / 2], cast: false });
    for (const side of [-1, 1]) {
      put(g, ball(0.035, 10, 8), mat(PAL.woodDark), [x + side * (w / 2 + 0.37), rodY, 0.1], { cast: false });
      for (let i = 0; i < 2; i++) {
        const fold = x + side * (w / 2 + 0.1 + i * 0.115);
        put(g, rbox(0.14, h + 0.5, 0.08 + (i % 2) * 0.03, 0.04, 1), cloth, [fold, cy - 0.06, 0.09 + (i % 2) * 0.015]);
      }
    }
  }

  // ---------- 벽에 거는 것 ----------
  const clickables: THREE.Object3D[] = [];
  for (const item of scene.wallItems) {
    const frame = frames[item.wall];
    const g = new THREE.Group();
    const l = new THREE.Group();
    for (const node of [g, l]) node.position.set(frame.along(item.at), item.y, 0);
    // 휜 벽에 건 것은 벽 안쪽 면을 따라 앞으로 나오고 같은 각으로 기운다(곧게 두면 벽에 묻힌다).
    const span = wallSpan(item.wall);
    if (span.vault && item.y > span.low) {
      const [ra, rb] = vaultRadii(span.low);
      const angle = Math.asin(Math.min(1, (item.y - span.low) / rb));
      for (const node of [g, l]) {
        node.position.z = ra * (1 - Math.cos(angle));
        node.rotation.x = Math.atan2(ra * Math.sin(angle), rb * Math.cos(angle));
      }
    }
    frame.group.add(g);
    frame.live.add(l);
    const action = WALL_ACTIONS[item.kind];
    // 누를 수 있는 물건은 합치지 않는다(마우스를 올리면 커져야 해서 따로 움직일 수 있어야 한다).
    const into = action ? l : g;
    if (isOfficeWallItem(item)) buildOfficeWallItem(item, ctx, into, l);
    else buildWallItem(item, ctx, into, l);
    if (action) {
      const hit = new THREE.Mesh(new THREE.PlaneGeometry((item.width ?? 2) + 0.1, (item.height ?? 1.1) + 0.1), HIT_MATERIAL);
      hit.position.z = 0.06;
      hit.userData.action = action;
      // 커지고 튈 물건(벽에 붙은 이 묶음 전체, 가운데 기준).
      hit.userData.pop = l;
      l.add(hit);
      clickables.push(hit);
    }
  }

  // ---------- 가구, 길, 자리 ----------
  // 방을 나누는 낮은 벽. 윗면에 단면 색을 입힌다(길은 layoutRoom 이 막는다).
  for (const part of scene.room.partitions ?? []) {
    const { cx, cz, w, d, h } = partitionBox(part);
    put(fixed, box(w, h, d), wallMat, [cx, h / 2, cz]);
    put(fixed, box(w + 0.01, 0.025, d + 0.01), capMat, [cx, h + 0.0125, cz], { cast: false });
  }
  for (const def of scene.furniture) ALL_FURNITURE[def.kind].build(def, ctx);
  const { nav, spots } = layoutRoom(scene);

  // 자리 배정표의 자리끼리 걸어서 오갈 수 있는지 본다. 길이 없으면 캐릭터가 순간이동하므로 바로 알 수 있게 알린다.
  if (scene.places) {
    const byName = new Map<string, Spot>();
    for (const list of Object.values(spots)) for (const spot of list) byName.set(spot.name, spot);
    const pairs = [
      ...Object.entries(scene.places.byId).map(([id, place]) => [id, place.work, place.rest] as const),
      ...scene.places.guestWork.map((work, i) => ['손님', work, scene.places!.guestRest[i % scene.places!.guestRest.length]] as const),
    ];
    for (const [who, work, rest] of pairs) {
      const a = byName.get(work);
      const b = byName.get(rest);
      if (!a || !b) console.error(`자리 배정표에 없는 자리예요: ${who} ${a ? rest : work}`);
      else if (a !== b && !nav.findPath([a.x, a.z], [b.x, b.z])) console.error(`걸어갈 길이 없어요: ${who} ${work} ↔ ${rest}`);
    }
  }
  // 출입문이 있는 배치(사무실): 자리 배정표가 없으니, 문에서 모든 자리까지 걸어갈 수 있는지 본다.
  if (scene.entry) {
    const entry = scene.entry;
    for (const list of Object.values(spots)) {
      for (const spot of list) {
        const found = nav.findPath(entry, [spot.x, spot.z]);
        if (!found) console.error(`걸어갈 길이 없어요: 출입문 ↔ ${spot.name}`);
      }
    }
  }

  // ---------- 빛 ----------
  const hemi = new THREE.HemisphereLight(0xffffff, 0xffffff, 1);
  group.add(hemi);

  // 주광: 카메라 왼쪽 위에서 비스듬히. 덩어리의 세 면이 서로 다른 밝기로 읽히게 한다.
  const key = new THREE.DirectionalLight(0xffffff, 1);
  key.position.set(4.6, 9.5, 8.2);
  key.target.position.set(0, 0, 0);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  const reach = Math.max(W, D) * 0.78;
  key.shadow.camera.left = -reach;
  key.shadow.camera.right = reach;
  key.shadow.camera.top = reach;
  key.shadow.camera.bottom = -reach;
  key.shadow.camera.near = 1;
  key.shadow.camera.far = 30;
  key.shadow.radius = 4;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.035;
  group.add(key, key.target);

  // 보조광: 카메라 오른쪽에서 약하게. 오른쪽을 보는 면이 죽지 않게 한다.
  const fill = new THREE.DirectionalLight(0xffffff, 0.3);
  fill.position.set(8, 6.5, 8);
  group.add(fill);
  // 노을빛: 뒤 창 쪽에서 방 안으로 낮게 비춘다(그림자 없음). applyMood 가 노을·새벽에만 켠다.
  const DUSK_WARM = new THREE.Color(0xffa27a);
  const sheenBase = new Map<THREE.MeshStandardMaterial, number>();
  const duskSun = new THREE.DirectionalLight(0xff9463, 0);
  duskSun.position.set(3, 4, -10);
  group.add(duskSun);

  // 해: 한쪽 벽의 창으로만 들어와 바닥에 빛 조각을 만든다. 해가 드는 창이 뒤 벽에 있으면 뒤에서, 아니면 왼쪽에서 온다.
  const sunWall: WallName = sunWindows[0]?.wall ?? 'left';
  const sunBack = sunWall === 'back';
  const litWindows = sunWindows.filter((w) => w.wall === sunWall);
  const softSun = scene.room.softSun === true;
  const sunMid = litWindows.length > 0 ? litWindows.reduce((sum, w) => sum + w.at, 0) / litWindows.length : 0;
  const sunY = litWindows.length > 0 ? litWindows.reduce((sum, w) => sum + (w.top + w.bottom) / 2, 0) / litWindows.length : 1.85;
  const sunAim = sunBack ? new THREE.Vector3(sunMid, sunY, -D / 2) : new THREE.Vector3(-W / 2, 1.85, sunMid);
  const sunHalf = litWindows.reduce((far, w) => Math.max(far, Math.abs(w.at - sunMid) + w.width / 2), 1) + 0.6;
  const SUN_DIST = 34;
  const sun = new THREE.SpotLight(0xffffff, 0, 0, Math.atan(sunHalf / SUN_DIST), 0.12, 0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = SUN_DIST - 14;
  sun.shadow.camera.far = SUN_DIST + 16;
  sun.shadow.camera.layers.enable(SUN_BLOCKER_LAYER);
  sun.shadow.radius = 2;
  sun.shadow.bias = -0.0003;
  sun.shadow.normalBias = 0.02;
  sun.target.position.copy(sunAim);
  group.add(sun, sun.target);

  // 지붕과 앞벽이 없으니, 창이 아닌 곳으로 새는 햇빛은 보이지 않는 가림막으로 막는다.
  const blockerMat = new THREE.MeshBasicMaterial();
  const blocker = (w: number, h: number, d: number, x: number, y: number, z: number): void => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), blockerMat);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.layers.set(SUN_BLOCKER_LAYER);
    group.add(mesh);
  };
  if (sunBack) {
    blocker(W + 24, 14, T, 0, H + 7, -D / 2 - T / 2);
    blocker(12, H + 14, T, -W / 2 - T - 6, (H + 14) / 2, -D / 2 - T / 2);
    blocker(12, H + 14, T, W / 2 + 6, (H + 14) / 2, -D / 2 - T / 2);
  } else {
    blocker(T, 14, D + 24, -W / 2 - T / 2, H + 7, 0);
    blocker(T, H + 14, 12, -W / 2 - T / 2, (H + 14) / 2, D / 2 + 6);
    blocker(T, H + 14, 12, -W / 2 - T / 2, (H + 14) / 2, -D / 2 - T - 6);
  }

  // 햇살 기둥: 창에서 바닥까지 비스듬히 내려오는 옅은 빛.
  const shaftMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    vertexColors: true,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const shafts = litWindows.map((def) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(8 * 3), 3));
    const colors = new Float32Array(8 * 3);
    for (let i = 0; i < 4; i++) colors.set([1, 1, 1], i * 3);
    for (let i = 4; i < 8; i++) colors.set([0.12, 0.12, 0.12], i * 3);
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    // 옆면 넷. 0~3 은 창 네 귀퉁이, 4~7 은 바닥에 닿은 네 귀퉁이.
    geo.setIndex([0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7]);
    const mesh = new THREE.Mesh(geo, shaftMat);
    mesh.userData.noAO = true;
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;
    live.add(mesh);
    return { def, geo };
  });

  // 밤에 켜지는 빛 판(전구 빛무리). 세기는 applyMood 가 등 밝기에 맞춘다.
  const lampDecals: Array<{ material: THREE.Material & { color: THREE.Color }; gain: number; tint: THREE.Color }> = [];

  const sunDir = new THREE.Vector3();
  const updateSun = (elev: number): void => {
    // 뒤 벽의 높은 창으로 드는 해는 더 가파르게 내리쬔다(빛 조각이 벽에서 너무 멀리 가지 않게).
    if (sunBack) sunDir.set(-0.34, -(elev + 0.3), 1).normalize();
    else sunDir.set(1, -elev, -0.34).normalize();
    sun.position.copy(sunAim).addScaledVector(sunDir, -SUN_DIST);
    for (const { def, geo } of shafts) {
      const pos = geo.attributes.position as THREE.BufferAttribute;
      const inset = 0.06;
      const corners: Array<[number, number]> = [
        [def.at - def.width / 2 + inset, def.bottom + inset],
        [def.at + def.width / 2 - inset, def.bottom + inset],
        [def.at + def.width / 2 - inset, def.top - inset],
        [def.at - def.width / 2 + inset, def.top - inset],
      ];
      corners.forEach(([along, y], i) => {
        // 창이 난 벽의 안쪽 면 위의 점.
        const x = sunBack ? along : -W / 2 + 0.02;
        const z = sunBack ? -D / 2 + 0.02 : along;
        pos.setXYZ(i, x, y, z);
        const travel = (y - 0.02) / -sunDir.y;
        pos.setXYZ(i + 4, x + sunDir.x * travel, 0.02, z + sunDir.z * travel);
      });
      pos.needsUpdate = true;
    }
  };

  // ---------- 밤에 켜지는 천장 쪽 등 ----------
  for (const def of scene.room.lights ?? []) {
    const light =
      def.kind === 'spot'
        ? new THREE.SpotLight(def.color, 0, def.distance, def.angle ?? 0.9, def.penumbra ?? 1, 1)
        : new THREE.PointLight(def.color, 0, def.distance, 1);
    light.position.set(def.at[0], def.y, def.at[1]);
    if (light instanceof THREE.SpotLight) {
      const [tx, tz] = def.target ?? def.at;
      light.target.position.set(tx, def.targetY ?? 0, tz);
      live.add(light.target);
      if (def.shadow) {
        light.shadow.mapSize.set(1024, 1024);
        light.shadow.radius = 5;
        light.shadow.bias = -0.0015;
        light.shadow.normalBias = 0.04;
        light.shadow.camera.near = 0.5;
        light.shadow.camera.far = def.distance;
      }
    }
    live.add(light);
    fixtures.lamps.push({ light, night: def.night, shadow: def.shadow === true });
  }

  // 비행기 한 대를 움직인다. 그림을 줄여(repeat) 하늘의 한 자리에만 찍히게 하고 그 자리를 옮긴다. 방향이 반대면 그림도 뒤집는다.
  // 시안: 주소의 `?plane=0.5` 처럼 주면 그만큼 지나간 자리에 세워 둔다.
  const planeHold = Number(new URLSearchParams(location.search).get('plane') ?? NaN);
  let flightNight = 0;
  let flightWarm = 0;
  const flyPlane = (flight: Flight, time: number, dt: number): void => {
    if (Number.isFinite(planeHold)) {
      flight.wait = 0;
      flight.t = planeHold;
    } else if (flight.wait > 0) {
      flight.wait -= dt;
      flight.material.visible = false;
      if (flight.wait > 0) return;
      flight.t = 0;
      flight.dir = Math.random() < 0.5 ? 1 : -1;
      flight.v = PLANE_V[0] + Math.random() * (PLANE_V[1] - PLANE_V[0]);
    } else {
      flight.t += dt / PLANE_CROSS;
      if (flight.t >= 1) {
        flight.wait = PLANE_GAP[0] + Math.random() * (PLANE_GAP[1] - PLANE_GAP[0]);
        flight.material.visible = false;
        return;
      }
    }
    const night = flightNight > 0.5;
    const map = night ? flight.night : flight.day;
    if (flight.material.map !== map) flight.material.map = map;
    const len = PLANE_LEN / flight.span;
    const rx = 1 / len;
    const ry = (rx * (PLANE_PX.w / PLANE_PX.h)) / PHOTO_ASPECT;
    // 꼬리 끝의 자리: 창 구간 바깥에서 들어와 반대쪽 바깥으로 나간다.
    const from = flight.dir > 0 ? -0.1 - len : 1.1 + len;
    const to = flight.dir > 0 ? 1.1 : -0.1;
    const p = from + (to - from) * flight.t;
    // 아주 조금 올라가며 난다.
    const v = flight.v + 0.03 * flight.t;
    map.repeat.set(flight.dir * rx, ry);
    map.offset.set(-p * flight.dir * rx, 0.5 - v * ry);
    if (night) {
      // 불빛은 은은하게 켜져 있다가 짧게 번쩍인다.
      flight.material.color.copy(WHITE);
      flight.material.opacity = (time * 0.85) % 1 < 0.1 ? 1 : 0.5;
    } else {
      flight.material.color.copy(WHITE).lerp(DUSK_WARM, 0.45 * flightWarm).multiplyScalar(1 - 0.5 * flightNight);
      flight.material.opacity = 0.92;
    }
    flight.material.visible = true;
  };

  // 천창 비행기: 하늘 한쪽 끝에서 반대쪽 끝으로 곧게 지나간다. 길은 그때마다 다르게 고른다.
  const flySkyPlane = (time: number, dt: number): void => {
    const material = skyPlane.material;
    if (!material || !skyPlane.day || !skyPlane.night) return;
    const pick = (): void => {
      // 왼쪽↔오른쪽으로 건너되, 앞뒤(뒤 벽 쪽이 -)로 비스듬히 난다.
      const dir = Math.random() < 0.5 ? 1 : -1;
      // 화면에 보이는 하늘은 앞쪽 하늘의 좁은 구간(좌우 ±1, 앞뒤 -1.7 ~ -0.9)이다.
      skyPlane.from.set(-1.4 * dir, -1.6 + Math.random() * 0.65);
      skyPlane.to.set(1.4 * dir, -1.6 + Math.random() * 0.65);
    };
    if (Number.isFinite(planeHold)) {
      if (skyPlane.wait > 0) {
        skyPlane.from.set(-1.4, -1.3);
        skyPlane.to.set(1.4, -1.05);
      }
      skyPlane.wait = 0;
      skyPlane.t = planeHold;
    } else if (skyPlane.wait > 0) {
      skyPlane.wait -= dt;
      material.visible = false;
      if (skyPlane.wait > 0) return;
      skyPlane.t = 0;
      pick();
    } else {
      skyPlane.t += dt / PLANE_TOP_CROSS;
      if (skyPlane.t >= 1) {
        skyPlane.wait = PLANE_GAP[0] + Math.random() * (PLANE_GAP[1] - PLANE_GAP[0]);
        material.visible = false;
        return;
      }
    }
    const night = flightNight > 0.5;
    const map = night ? skyPlane.night : skyPlane.day;
    if (material.map !== map) material.map = map;
    const hx = skyPlane.to.x - skyPlane.from.x;
    const hz = skyPlane.to.y - skyPlane.from.y;
    const len = Math.hypot(hx, hz);
    const ux = hx / len;
    const uz = hz / len;
    // 꼬리 끝의 자리.
    const px = skyPlane.from.x + hx * skyPlane.t;
    const pz = skyPlane.from.y + hz * skyPlane.t;
    const L = PLANE_TOP_LEN;
    const Wd = (L * PLANE_TOP_PX.h) / PLANE_TOP_PX.w;
    // 그림의 가로는 가는 방향, 세로는 그 옆 방향.
    skyPlane.at.value.set(ux / L, uz / L, -(px * ux + pz * uz) / L, -uz / Wd, ux / Wd, (px * uz - pz * ux) / Wd + 0.5, 0, 0, 1);
    if (night) {
      material.color.copy(WHITE);
      material.opacity = (time * 0.85) % 1 < 0.1 ? 1 : 0.55;
    } else {
      material.color.copy(WHITE).lerp(DUSK_WARM, 0.45 * flightWarm).multiplyScalar(1 - 0.5 * flightNight);
      material.opacity = 0.95;
    }
    material.visible = true;
  };

  // 구름이 흐르고, 밤에는 건물 불빛이 가끔 켜지고 꺼진다.
  if (skyMats.length > 0) {
    const set = SKY_IMG ? null : skyTexture();
    const photo = SKY_IMG ? photoSky() : null;
    let since = 0;
    fixtures.tickers.push((time, dt) => {
      if (set) set.sky.offset.x = (time * CLOUD_DRIFT) % 1;
      // 뒤집어 이어 붙인 그림은 두 장이 한 바퀴다.
      if (photo) photo.daySky.offset.x = photo.duskSky.offset.x = photo.nightSky.offset.x = ((time * CLOUD_DRIFT) / SKY_PANELS) % 1;
      for (const map of zenithMaps) map.offset.x = ((time * CLOUD_DRIFT) / ZENITH_TILES) % 1;
      farSkyShift.value.x = (time * CLOUD_DRIFT) % ZENITH_TILES;
      starTime.value = time % 3600;
      for (const flight of flights.values()) flyPlane(flight, time, dt);
      flySkyPlane(time, dt);
      since += dt;
      if (since < FLICKER_EVERY) return;
      since = 0;
      if (!cityLights[0]?.visible) return;
      if (set) flickerLights(set, 3);
      if (photo) flickerPhoto(photo, 4);
    });
  }

  // ---------- 마무리 ----------
  const merged = mergeStatic(fixed);
  group.add(merged, live);

  const shellMat = SKIN && pool ? skinWall(3.2, TONE) : new THREE.MeshStandardMaterial({ roughness: 0.95 });
  const dimNight = SKIN && !!pool;
  const NIGHT_DIM = 0.45;
  const dimBase = new Map<THREE.MeshStandardMaterial, THREE.Color>();
  const applyMood = (m: Mood): void => {
    shellMat.emissiveIntensity = 0.5 * (1 - 0.8 * m.night);
    for (const lift of lifts) lift.material.emissiveIntensity = lift.gain * (1 - (dimNight ? 0.96 : 0.8) * m.night);
    // 그림 질감 수영장: 밤에는 벽·바닥·천장을 가라앉혀, 등 아래 빛 웅덩이와 창밖 불빛이 도드라지게 한다.
    if (dimNight) {
      for (const material of [floorMat, wallMat, shellMat, ...lifts.map((l) => l.material)]) {
        let base = dimBase.get(material);
        if (!base) dimBase.set(material, (base = material.color.clone()));
        material.color.copy(base).multiplyScalar(1 - NIGHT_DIM * m.lamp);
      }
    }
    hemi.color.copy(m.hemiSky);
    hemi.groundColor.copy(m.hemiGround);
    hemi.intensity = m.hemiInt;
    // 수영장: 노을·새벽에는 뒤 창으로 낮은 주황빛이 들어와 바닥과 왼쪽 벽을 물들인다. 밤이 깊어지면 꺼진다.
    const glow = pool ? m.sunset * (1 - Math.min(1, Math.max(0, (m.night - 0.45) / 0.5))) : 0;
    duskSun.intensity = 3.2 * glow;
    duskSun.visible = glow > 0.01;
    // 낮게 든 빛이 물과 바닥에 하얗게 번쩍이지 않게, 노을에는 매끈한 면을 거칠게 한다.
    if (pool) {
      for (const material of [floorMat, ...fixtures.sheens]) {
        let base = sheenBase.get(material);
        if (base === undefined) sheenBase.set(material, (base = material.roughness));
        material.roughness = base + (1 - base) * glow;
      }
    }
    hemi.color.lerp(DUSK_WARM, 0.7 * glow);
    hemi.groundColor.lerp(DUSK_WARM, 0.5 * glow);
    key.color.copy(m.keyColor);
    // 밤에는 낮출 해가 없으니 그대로 둔다.
    const shade = softSun ? 1 - (1 - SOFT_SUN_SHADE) * Math.min(1, m.sunInt / 5) : 1;
    key.intensity = m.keyInt * shade;
    fill.color.copy(m.hemiSky);
    fill.intensity = m.keyInt * 0.4 * shade;
    sun.color.copy(m.sunColor);
    // 노을의 진한 주황은 조금 덜어 낸다.
    if (softSun) sun.color.lerp(WHITE, Math.min(0.3, Math.max(0, m.sunInt - SOFT_SUN_NOON) * 0.15));
    sun.intensity = softSun
      ? (Math.min(m.sunInt, SOFT_SUN_NOON) - Math.max(0, m.sunInt - SOFT_SUN_NOON) * 1.3) * SOFT_SUN_GAIN
      : m.sunInt;
    // 수영장: 노을의 낮은 해는 물과 젖은 바닥에서 하얗게 타니 덜어 낸다.
    if (SKIN && pool) sun.intensity *= POOL_SUN_GAIN * (1 - DUSK_SUN_CUT * m.sunset);
    sun.visible = m.sunInt > 0.02;
    updateSun(m.sunElev);
    for (const skyMat of skyMats) {
      skyMat.emissive.copy(m.skyTint);
      skyMat.emissiveIntensity = m.skyGlow;
    }
    // 밤에는 빌딩을 하늘보다 어둡게 해 윤곽이 서게 한다.
    for (const cityMat of cityMats) {
      cityMat.emissive.copy(m.skyTint);
      cityMat.emissiveIntensity = m.skyGlow * (1 - 0.5 * Math.min(1, m.night * 1.4));
    }
    // 받은 그림 시안: 해가 지면 밤 그림이 덮이고 그 위에 불빛이 켜진다.
    const dusk = SKY_IMG ? Math.min(1, Math.max(0, (m.night - 0.45) / 0.45)) : Math.min(1, m.night * 1.4);
    flightNight = dusk;
    flightWarm = m.sunset;
    for (const nightMat of nightMats) {
      nightMat.opacity = dusk;
      nightMat.visible = dusk > 0.01;
    }
    for (const duskMat of duskMats) {
      duskMat.opacity = m.sunset;
      duskMat.visible = m.sunset > 0.01 && dusk < 0.995;
    }
    // 건물은 하늘이 어두워지는 동안 노을 그림을 어둡게 물들였다가, 짧은 사이에 밤 그림으로 바꿔 낀다.
    const swapT = Math.min(1, Math.max(0, (dusk - CITY_SWAP_AT) / CITY_SWAP_SPAN));
    const swap = SKY_IMG ? swapT * swapT * (3 - 2 * swapT) : dusk;
    for (const nightCity of nightCityMats) {
      nightCity.opacity = swap;
      nightCity.visible = swap > 0.01;
    }
    const dim = Math.min(1, dusk / CITY_SWAP_AT);
    for (const duskCity of duskCityMats) duskCity.color.copy(WHITE).lerp(CITY_DIM, dim);
    for (const lightMat of cityLights) {
      lightMat.opacity = swap;
      lightMat.visible = SKY_IMG ? swap > 0.01 : m.night > 0.02;
    }
    shaftMat.color.copy(m.sunColor).multiplyScalar(0.036 * m.shaft);
    for (const d of lampDecals) {
      d.material.color.copy(d.tint).multiplyScalar(d.gain * m.lamp);
      d.material.visible = m.lamp > 0.02;
    }
    // 그림 질감 수영장은 햇살 기둥(빛 판)을 그리지 않는다.
    shaftMat.visible = !(SKIN && pool) && m.shaft > 0.01;
    for (const glow of fixtures.glows) {
      glow.material.emissiveIntensity = glow.day + (glow.night - glow.day) * m.lamp;
    }
    for (const lamp of fixtures.lamps) {
      lamp.light.intensity = lamp.night * m.lamp;
      lamp.light.visible = m.lamp > 0.02;
      if (lamp.shadow) lamp.light.castShadow = m.lamp > 0.02;
    }
    padMat.opacity = 1 - m.night * 0.45;
  };

  // 그림자 지도를 작게(값싸게) 또는 원래대로. 품질 조절기가 부른다.
  const shadowLights: Array<{ light: THREE.Light & { shadow: THREE.LightShadow }; size: number }> = [
    { light: key, size: 2048 },
    { light: sun, size: 2048 },
  ];
  for (const lamp of fixtures.lamps) {
    if (lamp.shadow) shadowLights.push({ light: lamp.light, size: lamp.light.shadow.mapSize.x });
  }
  const setShadowDetail = (scale: number): void => {
    for (const { light, size } of shadowLights) {
      const next = Math.max(256, Math.round(size * scale));
      if (light.shadow.mapSize.x === next) continue;
      light.shadow.mapSize.set(next, next);
      light.shadow.map?.dispose();
      light.shadow.map = null;
    }
  };

  const tick = (time: number, dt: number): void => {
    for (const ticker of fixtures.tickers) ticker(time, dt);
  };

  // ---------- 안에서 볼 때만 보이는 천장과 벽 ----------
  // 주광이 위·앞에서 오므로 그림자는 드리우지 않는다(드리우면 방이 통째로 어두워진다).
  const shell = new THREE.Group();
  shell.visible = false;
  // 빛을 등진 면이라 그대로 두면 검게 죽는다. 벽 색으로 스스로 조금 밝게 한다(밝기는 applyMood 가 낮밤에 맞춘다).
  shellMat.color.copy(wallMat.color);
  shellMat.emissive.copy(wallMat.color);
  // 보는 쪽(카메라가 선 쪽)으로 방을 lip 만큼 더 이어 붙인다. 고개를 돌려도 바닥 끝이나 빈 곳이 보이지 않는다.
  const lip = 4;
  const back = sunWall === 'back';
  const lx = back ? 0 : lip;
  const lz = back ? lip : 0;
  put(shell, box(W + T + lx, 0.14, D + T + lz), shellMat, [-T / 2 + lx / 2, H + 0.07, -T / 2 + lz / 2], { cast: false });
  const shellRight = put(shell, box(T, H, D + T + lz), shellMat, [W / 2 + T / 2, H / 2, -T / 2 + lz / 2], { cast: false });
  const shellFront = put(shell, box(W + T + lx, H, T), shellMat, [-T / 2 + lx / 2, H / 2, D / 2 + T / 2], { cast: false });
  // 있던 벽도 같은 길이만큼 잇는다.
  if (back) put(shell, box(T, H, lip), shellMat, [-W / 2 - T / 2, H / 2, D / 2 + lip / 2], { cast: false });
  else put(shell, box(lip, H, T), shellMat, [W / 2 + lip / 2, H / 2, -D / 2 - T / 2], { cast: false });
  // 바닥: 무늬가 끊기지 않게 원래 바닥과 같은 좌표로 잇는다.
  const more = new THREE.PlaneGeometry(back ? W : lip, back ? lip : D);
  more.rotateX(-Math.PI / 2);
  more.translate(back ? 0 : W / 2 + lip / 2, 0, back ? D / 2 + lip / 2 : 0);
  {
    const at = more.attributes.position as THREE.BufferAttribute;
    const uv = more.attributes.uv as THREE.BufferAttribute;
    // 수영장 바닥은 세계 좌표를, 나무 바닥은 방 크기에 맞춘 0~1 을 무늬 좌표로 쓴다.
    for (let i = 0; i < uv.count; i++) {
      if (pool) uv.setXY(i, at.getX(i), -at.getZ(i));
      else uv.setXY(i, at.getX(i) / W + 0.5, 0.5 - at.getZ(i) / D);
    }
  }
  put(shell, more, floorMat, [0, 0, 0], { cast: false });
  // 반사 판의 자식으로 달아, 거울 그림을 그릴 때 함께 숨는다.
  let wetMore: THREE.Mesh | null = null;
  if (wet && back) {
    wetMore = new THREE.Mesh(new THREE.PlaneGeometry(W, lip).translate(0, -(D / 2 + lip / 2), 0), wet.material);
    wetMore.userData.noAO = true;
    wetMore.renderOrder = 3;
    wetMore.visible = false;
    wet.add(wetMore);
  }
  shellRight.visible = sunWall === 'back';
  shellFront.visible = sunWall === 'left';
  // 수영장: 창을 천장으로 이어 천창을 내고, 천장에 보와 매달린 등을 달고, 오른쪽 벽에 큰 창을 낸다.
  if (pool && back) {
    const white = new THREE.MeshStandardMaterial({ color: 0xf6f5f0, roughness: 0.6, emissive: 0xf6f5f0 });
    lifts.push({ material: white, gain: 0.35 });
    const wins = scene.room.windows.filter((w) => w.wall === 'back').sort((a, b) => a.at - b.at);
    const z0 = -D / 2 + VAULT.depth;
    const zFront = D / 2 + lz;
    // 천창은 앞 끝까지 잇는다. 눈높이가 천장 바로 아래라, 뒤쪽 띠만으로는 보에 가려 하늘이 보이지 않는다.
    const skyLen = zFront - z0;
    // 보: 창 사이 기둥에서 앞으로 뻗는 세로 보와, 천창 끝에서 가로지르는 보.
    const beamX = [wins[0].at - wins[0].width / 2 - 0.2];
    for (let i = 1; i < wins.length; i++) beamX.push((wins[i - 1].at + wins[i - 1].width / 2 + wins[i].at - wins[i].width / 2) / 2);
    beamX.push(wins[wins.length - 1].at + wins[wins.length - 1].width / 2 + 0.2);
    for (const x of beamX) put(shell, box(0.2, 0.22, zFront - z0), white, [x, H - 0.11, (z0 + zFront) / 2], { cast: false });
    // 가로 보는 얕게 해서 유리를 덜 가린다.
    for (let z = z0 + 0.06; z < zFront; z += 3.3) put(shell, box(W, 0.07, 0.12), white, [0, H - 0.035, z], { cast: false });
    // 천창: 뒤 벽의 창과 같은 자리·폭으로 하늘만 보인다.
    const roof = new THREE.Group();
    roof.position.set(0, 0, -D / 2);
    shell.add(roof);
    // 받은 그림이면 올려다본 하늘 그림(낮·노을·밤, 셋이 같은 구도)을 천장 전체에 한 장으로 깐다. 창밖 그림의 하늘 띠를 늘이면 구름이 길게 늘어진다.
    const ZENITH_SPAN = 13.5;
    const zenith = (name: string): THREE.Texture => {
      const texture = new THREE.TextureLoader().load(`./sky/zenith-${name}.webp`);
      texture.colorSpace = THREE.SRGBColorSpace;
      // 구름이 서로 다른 그림을 가로·세로 ZENITH_TILES 장씩 이은 한 파일이고 네 끝이 이어진다. 뒤집지 않고 되풀이한다(뒤집으면 같은 구름이 마주 보고 선다).
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.RepeatWrapping;
      texture.repeat.set(1 / ZENITH_TILES, 1 / ZENITH_TILES);
      texture.anisotropy = 16;
      zenithMaps.push(texture);
      return texture;
    };
    const zenithLayers: Array<[THREE.Material, number]> = [];
    if (SKY_IMG) {
      const day = farSky(new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: zenith('day'), emissiveIntensity: 1, roughness: 1, side: THREE.DoubleSide }));
      const dusk = farSky(new THREE.MeshBasicMaterial({ map: zenith('dusk'), transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
      // 별은 구름과 같이 흐르지 않게, 구름이 흐른 만큼을 뺀 자리로 읽는다.
      const night = starry(
        farSky(new THREE.MeshBasicMaterial({ map: zenith('night'), color: 0x9a9aa6, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide })),
        `(isOrthographic ? vStarUv * 3.0 : (farSkyUv() * ${ZENITH_TILES.toFixed(1)} - farSkyShift) * 0.72)`,
        'zenith',
      );
      skyMats.push(day);
      duskMats.push(dusk);
      nightMats.push(night);
      zenithLayers.push([day, 0], [dusk, 1.5], [night, 2], [skyPlaneMaterial(), 2.5]);
    }
    for (const w of wins) {
      const gw = w.width - 0.1;
      if (!SKY_IMG) {
        addScenery(roof, () => new THREE.PlaneGeometry(gw, skyLen).rotateX(Math.PI / 2), [w.at, H - 0.004, VAULT.depth + skyLen / 2], w.at, gw, skyLen, true, SKY_ONLY_V);
        continue;
      }
      for (const [material, order] of zenithLayers) {
        const geo = new THREE.PlaneGeometry(gw, skyLen).rotateX(Math.PI / 2);
        const uv = geo.attributes.uv as THREE.BufferAttribute;
        for (let i = 0; i < uv.count; i++) uv.setXY(i, (w.at - gw / 2 + gw * uv.getX(i)) / ZENITH_SPAN + 0.5, (skyLen * uv.getY(i)) / ZENITH_SPAN);
        const mesh = put(roof, geo, material, [w.at, H - 0.004, VAULT.depth + skyLen / 2], { cast: false, receive: false });
        if (order > 0) {
          mesh.renderOrder = order;
          mesh.userData.noAO = true;
        }
      }
    }
    // 천창은 젖은 바닥에 그대로 비친다. 낮에는 앞 바닥이 하늘색으로 물든다(2026-12-16 청우 결정).
    // 매달린 등: 들보 방향으로 긴 선형 등. 기둥의 벽등과 같은 생김새(밝은 몸통, 금색 줄과 마개, 젖빛 막대)다. 밤에 켜진다.
    const shade = mat(0xe9e6dc, { rough: 0.5 });
    const cord = new THREE.MeshStandardMaterial({ color: 0xa29889, roughness: 0.6, metalness: 0.12, emissive: 0x766c60 });
    lifts.push({ material: cord, gain: 0.55 });
    const bulb = new THREE.MeshStandardMaterial({ color: 0xfffaf0, emissive: 0xffd39a, emissiveIntensity: 0.15, roughness: 0.4 });
    fixtures.glows.push({ material: bulb, day: 0.15, night: 2.2 });
    const LAMP_LEN = 1.3;
    // 그림 질감: 전구 둘레에 빛무리를 단다(밤에만). 등 아래 바닥·물에 깔던 둥근 빛 웅덩이는 긴 막대 등과 어울리지 않아 뺐다.
    const glowMap = SKIN ? poolLight() : null;
    const halo = glowMap ? new THREE.SpriteMaterial({ map: glowMap, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false }) : null;
    if (halo) lampDecals.push({ material: halo, gain: 0.42, tint: new THREE.Color(1, 0.8, 0.5) });
    for (const x of beamX.slice(1, -1)) {
      for (const z of [-0.6, 2.4]) {
        // 창밖을 가리지 않게 줄을 짧게 해서 들보 바로 아래에 붙인다.
        for (const side of [-1, 1]) {
          put(shell, cyl(0.007, 0.007, 0.16, 6), cord, [x, H - 0.3, z + side * (LAMP_LEN / 2 - 0.16)], { cast: false }).userData.noAO = true;
          put(shell, rbox(0.066, 0.062, 0.03, 0.01), cord, [x, H - 0.42, z + side * (LAMP_LEN / 2 + 0.005)], { cast: false }).userData.noAO = true;
        }
        put(shell, rbox(0.085, 0.024, LAMP_LEN + 0.04, 0.01), shade, [x, H - 0.39, z], { cast: false }).userData.noAO = true;
        put(shell, rbox(0.055, 0.055, LAMP_LEN - 0.04, 0.026), bulb, [x, H - 0.428, z], { cast: false, receive: false }).userData.noAO = true;
        if (halo) {
          const s = new THREE.Sprite(halo);
          s.position.set(x, H - 0.46, z);
          s.scale.set(1.5, 0.8, 1);
          s.userData.noAO = true;
          s.renderOrder = 6;
          shell.add(s);
        }
      }
    }
    // 오른쪽 벽: 큰 창 셋과 걸레받이.
    const right = new THREE.Group();
    right.position.set(W / 2 - 0.012, 0, 0);
    right.rotation.y = -Math.PI / 2;
    shell.add(right);
    const rw = 2.4;
    // 창턱은 뒤 벽 창과 같은 높이로 맞춘다.
    const rBottom = backSpan.vault ? backSpan.low : 0.75;
    const rTop = H - 0.6;
    const rh = rTop - rBottom;
    const rcy = (rTop + rBottom) / 2;
    for (const zc of [-3.1, 0.3, 3.7]) {
      addScenery(right, () => new THREE.PlaneGeometry(rw, rh), [zc, rcy, 0], 2 + zc, rw, rh, false);
      for (const y of [rBottom, rTop]) put(right, box(rw + 0.16, 0.08, 0.09), white, [zc, y, 0.03], { cast: false });
      put(right, box(rw + 0.3, 0.05, 0.2), white, [zc, rBottom - 0.02, 0.08], { cast: false });
      for (const side of [-1, 1]) put(right, box(0.08, rh, 0.09), white, [zc + side * (rw / 2), rcy, 0.03], { cast: false });
      for (let i = 1; BARS && i < 4; i++) {
        put(right, box(0.045, rh, 0.045), white, [zc - rw / 2 + (rw * i) / 4, rcy, 0.02], { cast: false });
        put(right, box(rw, 0.045, 0.045), white, [zc, rBottom + (rh * i) / 4, 0.02], { cast: false });
      }
    }
    put(shell, box(0.035, 0.13, D + lz), trimMat, [W / 2 - 0.0175, 0.065, lz / 2], { cast: false });
  }
  group.add(shell);
  const setInside = (on: boolean): void => {
    shell.visible = on;
    if (wetMore) wetMore.visible = on;
  };

  return {
    group,
    fixtures,
    nav,
    spots,
    bounds: { minX: -W / 2, maxX: W / 2, minZ: -D / 2, maxZ: D / 2, height: H },
    face: sunWall,
    setInside,
    applyMood,
    setShadowDetail,
    tick,
    clickables,
  };
}
