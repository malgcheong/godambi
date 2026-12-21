// 세션 얼굴 사진: 캐릭터를 정면에서 작게 찍는다(노트 배치도의 세션 카드가 쓴다).
//
// 방의 캐릭터는 헤엄치거나 앉아 책상을 보고 있어 얼굴이 안 보일 때가 많다.
// 그래서 방의 캐릭터와 같은 모습(종류·색·장비)으로 한 벌을 따로 만들어, 사진관에서 정면으로 세워 두고 찍는다.
// 방 렌더러는 화면 크기·색 보정·그림자가 방에 맞춰져 있어 건드리지 않고, 작은 렌더러를 따로 둔다.
// 캐릭터마다 키·자세가 달라 몸 전체를 넉넉히 한 번 찍고, 찍힌 픽셀에서 윤곽을 찾아 머리 쪽을 네모로 잘라 낸다.

import * as THREE from 'three';
import type { CharacterInput } from './character';
import { Ghost, type Avatar } from './ghost';

// 넓게 찍는 한 변(픽셀)과 잘라 낸 사진의 한 변(픽셀, 카드에서는 40 CSS 픽셀로 줄여 보인다).
const SHOT = 512;
const OUT = 160;
const FOV = 24;
// 윤곽이 이 투명도보다 진하면 몸으로 본다.
const ALPHA_MIN = 24;

let renderer: THREE.WebGLRenderer | null = null;
let scan: CanvasRenderingContext2D | null = null;
let crop: HTMLCanvasElement | null = null;
const studio = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(FOV, 1, 0.02, 30);
const key = new THREE.DirectionalLight(0xffffff, 2.4);
const fill = new THREE.HemisphereLight(0xfff6ea, 0x8a7c70, 1.5);
studio.add(key, key.target, fill);

const head = new THREE.Vector3();
const feet = new THREE.Vector3();
const forward = new THREE.Vector3();
const aim = new THREE.Vector3();

function ready(): THREE.WebGLRenderer | null {
  if (renderer) return renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  } catch {
    return null;
  }
  renderer.setPixelRatio(1);
  renderer.setSize(SHOT, SHOT, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.setClearColor(0x000000, 0);
  const s = document.createElement('canvas');
  s.width = s.height = SHOT;
  scan = s.getContext('2d', { willReadFrequently: true });
  crop = document.createElement('canvas');
  crop.width = crop.height = OUT;
  return renderer;
}

// 찍힌 그림에서 몸이 있는 네모(픽셀). 아무것도 없으면 null.
function silhouette(ctx: CanvasRenderingContext2D): { x0: number; y0: number; x1: number; y1: number } | null {
  const { data } = ctx.getImageData(0, 0, SHOT, SHOT);
  let x0 = SHOT;
  let y0 = SHOT;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < SHOT; y++)
    for (let x = 0; x < SHOT; x++)
      if (data[(y * SHOT + x) * 4 + 3] > ALPHA_MIN) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        y1 = y;
      }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

// 윤곽 맨 위에서 `rows` 줄 안의 폭(머리 폭). `zoom` 을 준 동물을 머리 위주로 자를 때 쓴다.
function headWidth(ctx: CanvasRenderingContext2D, y0: number, rows: number): number {
  const { data } = ctx.getImageData(0, y0, SHOT, Math.max(1, Math.min(rows, SHOT - y0)));
  let x0 = SHOT;
  let x1 = -1;
  for (let y = 0; y < rows && y0 + y < SHOT; y++)
    for (let x = 0; x < SHOT; x++)
      if (data[(y * SHOT + x) * 4 + 3] > ALPHA_MIN) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
      }
  return x1 < 0 ? 0 : x1 - x0 + 1;
}

// 사진관에 세워 둔 캐릭터(구성원마다 하나). 모습이 바뀌면(key) 새로 만든다.
const sitters = new Map<string, { key: string; avatar: Avatar }>();
const STAND: CharacterInput = { x: 0, z: 0, facing: 0, animation: 'idle', seat: null, water: 0, selected: false, cameraDir: [0, 1] };

// 구성원 하나의 얼굴 사진(PNG 데이터 주소). `make` 는 방의 캐릭터와 같은 모습의 새 캐릭터를 만든다.
// 모델 파일을 읽는 중이면 아무것도 안 찍혀 null 이다(조금 뒤 다시 부르면 된다).
// `zoom` 을 주면 머리 폭(윤곽 위 1/4)의 그 배수로 잘라 얼굴을 당겨 찍는다(몸이 머리보다 훨씬 큰 북극곰).
export function portrait(id: string, key: string, make: () => Avatar, zoom?: number): string | null {
  let sitter = sitters.get(id);
  if (!sitter || sitter.key !== key) {
    if (sitter) studio.remove(sitter.avatar.root);
    sitter = { key, avatar: make() };
    sitters.set(id, sitter);
    studio.add(sitter.avatar.root);
  }
  // 한 번에 하나만 보이게 한다.
  for (const other of sitters.values()) other.avatar.root.visible = other === sitter;
  // 가만히 선 자세가 자리 잡게 1초쯤 흘린다(눈 깜빡임 중이면 감긴 채 찍히니 깜빡이는 순간은 피하길 바란다).
  for (let i = 0; i < 30; i++) sitter.avatar.update(1 / 30, 2 + i / 30, STAND);
  return shoot(sitter.avatar, zoom);
}

// 없어진 구성원의 사진관 캐릭터를 치운다(설정의 고르기 그림 `sample:` 은 남긴다).
export function keepPortraits(ids: ReadonlySet<string>): void {
  for (const [id, sitter] of sitters)
    if (!ids.has(id) && !id.startsWith('sample:')) {
      studio.remove(sitter.avatar.root);
      sitters.delete(id);
    }
}

function shoot(avatar: Avatar, zoom?: number): string | null {
  const r = ready();
  const root = avatar.root;
  if (!r || !scan || !crop) return null;

  root.updateWorldMatrix(true, true);
  root.getWorldPosition(feet);
  if (avatar.top) avatar.top(head);
  else avatar.anchor(head);
  const height = THREE.MathUtils.clamp(head.y - feet.y, 0.3, 1.2);
  aim.set(feet.x, feet.y + height * 0.5, feet.z);
  forward.set(0, 0, 1);
  // 키 값은 대강이라 넉넉히 잡아 몸이 다 들어오게 한다.
  const span = height * 2.4;
  const dist = span / 2 / Math.tan(THREE.MathUtils.degToRad(FOV / 2));
  // 얼굴 정면, 눈높이보다 조금 위에서.
  camera.position.copy(aim).addScaledVector(forward, dist).setY(feet.y + height * 0.75);
  camera.lookAt(aim);
  // 빛은 카메라 왼쪽 위에서.
  key.position.set(-dist * 0.8, feet.y + dist, dist);
  key.target.position.copy(aim);

  // 발밑 고리(고른 표시·빛)는 사진에 넣지 않는다.
  root.traverse((o) => {
    if ((o as THREE.Mesh).geometry?.type === 'RingGeometry') o.visible = false;
  });
  try {
    r.render(studio, camera);
  } catch {
    return null;
  }

  scan.clearRect(0, 0, SHOT, SHOT);
  scan.drawImage(r.domElement, 0, 0);
  const s = silhouette(scan);
  if (!s) return null;
  const w = s.x1 - s.x0 + 1;
  const h = s.y1 - s.y0 + 1;
  // 머리와 어깨: 윤곽 위쪽에서 폭과 키 중 맞는 쪽으로 네모를 잡는다.
  // 유령은 얼굴이 몸 아래쪽에 있어 몸 전체를 담는다.
  const ghost = avatar instanceof Ghost;
  const body = Math.min(Math.max(w, h), Math.max(h * 0.75, w));
  const headW = !ghost && zoom ? headWidth(scan, s.y0, Math.round(h * 0.25)) : 0;
  const edge = ghost ? Math.max(w, h) * 1.14 : (headW > 0 && zoom ? Math.min(body, headW * zoom) : body) * 1.04;
  const cx = (s.x0 + s.x1) / 2;
  const top = ghost ? (s.y0 + s.y1) / 2 - edge / 2 : s.y0 - edge * 0.04;
  const out = crop.getContext('2d');
  if (!out) return null;
  out.clearRect(0, 0, OUT, OUT);
  out.imageSmoothingQuality = 'high';
  out.drawImage(r.domElement, cx - edge / 2, top, edge, edge, 0, 0, OUT, OUT);
  return crop.toDataURL('image/png');
}
