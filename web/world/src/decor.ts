// 방 꾸미기: 가구를 끌어 옮기고, 돌리고, 더하고, 빼고, 바닥·벽 색과 캐릭터 모습을 고른다.
//
// 저장한 배치는 데몬이 데이터 폴더의 room.json 으로 갖고 있다가 `/room.json` 으로 내준다.
// 꾸미는 동안에는 평소 방(가구가 한 덩어리로 합쳐져 있다)을 숨기고, 가구를 하나씩 따로 지은 「꾸미기 방」을 보인다.
// 저장하면 데몬이 모든 화면에 알리고, 화면은 새로 읽어 저장한 배치로 다시 짓는다.

import * as THREE from 'three';
import { bridge } from './bridge';
import type { Fixtures } from './furniture';
import { DEG } from './kit';
import type { Mood } from './daylight';
import { ALL_FURNITURE, buildRoom, layoutRoom, type Room } from './room';
import type { FurnitureDef, FurnitureKind, RoomStyle, SceneDef } from './scene-data';

// 예전에 고를 수 있던 'human'(사람)은 지웠다. 저장된 값이 'human' 이면 유령으로 본다.
export type AvatarKind = 'ghost' | 'animal';

// room.json 의 모양.
export interface RoomCustom {
  version: 1;
  // 어느 기본 배치를 고친 것인가(지금은 사무실 'office' 뿐).
  base: string;
  furniture: FurnitureDef[];
  style?: RoomStyle;
  avatar?: AvatarKind;
}

// 꾸미기 판에 보이는 가구 목록(더하기 단추 순서).
export const ADDABLE: Array<{ kind: FurnitureKind; label: string }> = [
  { kind: 'officeDesk', label: '책상' },
  { kind: 'sofa', label: '소파' },
  { kind: 'pouf', label: '방석 의자' },
  { kind: 'beanbag', label: '빈백' },
  { kind: 'coffeeTable', label: '탁자' },
  { kind: 'sideTable', label: '협탁' },
  { kind: 'lowTable', label: '좌탁' },
  { kind: 'diningTable', label: '식탁' },
  { kind: 'bookshelf', label: '책장' },
  { kind: 'cabinet', label: '수납장' },
  { kind: 'coffeeBar', label: '커피 바' },
  { kind: 'wardrobe', label: '옷장' },
  { kind: 'fridge', label: '냉장고' },
  { kind: 'tv', label: 'TV' },
  { kind: 'bed', label: '침대' },
  { kind: 'rug', label: '러그' },
  { kind: 'plant', label: '화분' },
  { kind: 'floorLamp', label: '스탠드' },
  { kind: 'toyBox', label: '장난감 상자' },
  { kind: 'cat', label: '고양이' },
];
const LABELS = new Map<string, string>(ADDABLE.map((item) => [item.kind, item.label]));
LABELS.set('desk', '책상');
LABELS.set('doormat', '현관 매트');

// 처음 놓을 때 채우는 값(크기가 있어야 하는 가구).
const STARTER: Partial<Record<FurnitureKind, Partial<FurnitureDef>>> = {
  rug: { size: [2.4, 1.6], color: 0x5fa39b },
  pouf: { color: 0xe9b44c },
  beanbag: { color: 0xea8a78 },
  coffeeBar: { size: [1.6, 0.6] },
  cabinet: { size: [0.9, 0.5] },
  wardrobe: { size: [1.6, 0.56] },
  bed: { size: [1.7, 2.1] },
};
// 색을 고를 수 있는 가구와, 모양을 돌려 가며 바꿀 수 있는 가구(모양 개수).
const COLORABLE = new Set<FurnitureKind>(['rug', 'pouf', 'beanbag', 'bed']);
const VARIANTS: Partial<Record<FurnitureKind, number>> = { plant: 3, bookshelf: 4, cabinet: 2 };
const DESKS = new Set<FurnitureKind>(['desk', 'officeDesk']);

export const DEFAULT_FLOOR = 0xffffff;
export const DEFAULT_WALL = 0xfbf5ea;

// 화면(꾸미기 판)이 보는 상태.
export interface DecorState {
  active: boolean;
  selected: { id: string; label: string; colorable: boolean; color: string | null; variants: number } | null;
  floor: string;
  wall: string;
  avatar: AvatarKind;
  animalReady: boolean;
  // 저장하기 전에 알릴 것(걸어갈 길이 막힌 자리 등).
  warnings: string[];
  // 방금 한 일(가져오기 결과 등)을 알리는 한 줄. 다음 일을 하면 지운다.
  notice: { text: string; bad: boolean } | null;
  dirty: boolean;
  saving: boolean;
}

// 화면 → 방.
export type DecorCmd =
  | { type: 'start' }
  | { type: 'cancel' }
  | { type: 'save' }
  | { type: 'reset' }
  | { type: 'add'; kind: FurnitureKind }
  | { type: 'rotate'; by: number }
  | { type: 'remove' }
  | { type: 'variant' }
  | { type: 'color'; color: string }
  | { type: 'floor'; color: string | null }
  | { type: 'wall'; color: string | null }
  | { type: 'avatar'; avatar: AvatarKind }
  | { type: 'export' }
  | { type: 'import'; text: string };

const hex = (value: number): string => `#${value.toString(16).padStart(6, '0')}`;
const parseHex = (value: string): number | null => {
  const match = /^#?([0-9a-f]{6})$/i.exec(value);
  return match ? parseInt(match[1], 16) : null;
};

// 저장한 배치를 읽는다. 없거나 망가졌으면 null(기본 배치를 쓴다).
export async function loadCustom(): Promise<RoomCustom | null> {
  try {
    const response = await fetch('/room.json', { cache: 'no-store' });
    if (!response.ok) return null;
    return parseCustom(await response.json());
  } catch {
    return null;
  }
}

export function parseCustom(value: unknown): RoomCustom | null {
  return readCustom(value)?.custom ?? null;
}

// 가구 하나를 읽는다. 아는 칸만 알맞은 값일 때 옮겨 담고, 꼭 있어야 할 칸이 틀리면 null.
// 남이 준 파일도 읽으므로, 짓다가 깨지지 않게 크기·배율 같은 수는 범위 안인지까지 본다.
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const color = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 0xffffff;
export const MAX_FURNITURE = 300;
function cleanDef(raw: unknown): FurnitureDef | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Record<string, unknown>;
  if (typeof d.id !== 'string' || d.id.length === 0 || d.id.length > 80) return null;
  if (typeof d.kind !== 'string' || !Object.hasOwn(ALL_FURNITURE, d.kind)) return null;
  const at = d.at;
  if (!Array.isArray(at) || at.length !== 2 || !at.every((n) => finite(n) && Math.abs(n) < 100)) return null;
  const def: FurnitureDef = { id: d.id, kind: d.kind as FurnitureKind, at: [at[0], at[1]] };
  if (finite(d.rot)) def.rot = ((d.rot % 360) + 360) % 360;
  if (d.device === 'monitor' || d.device === 'laptop') def.device = d.device;
  if (d.style === 'backToRoom' || d.style === 'faceRoom') def.style = d.style;
  if (Number.isInteger(d.variant) && (d.variant as number) >= 0 && (d.variant as number) < 100) def.variant = d.variant as number;
  const size = d.size;
  if (Array.isArray(size) && size.length === 2 && size.every((n) => finite(n) && n > 0.05 && n <= 20)) def.size = [size[0], size[1]];
  if (color(d.color)) def.color = d.color;
  if (finite(d.scale) && d.scale >= 0.2 && d.scale <= 5) def.scale = d.scale;
  return def;
}

// 배치를 읽고, 읽지 못해 버린 가구 수도 같이 돌려준다(가져오기에서 알린다).
function readCustom(value: unknown): { custom: RoomCustom; dropped: number } | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<Record<keyof RoomCustom, unknown>>;
  if (raw.version !== 1 || typeof raw.base !== 'string' || !Array.isArray(raw.furniture)) return null;
  const furniture: FurnitureDef[] = [];
  const ids = new Set<string>();
  let dropped = 0;
  for (const item of raw.furniture) {
    const def = furniture.length < MAX_FURNITURE ? cleanDef(item) : null;
    if (!def) {
      dropped += 1;
      continue;
    }
    // 같은 이름표가 둘이면 고르기·끌기가 엉킨다. 뒤의 것에 새 이름표를 붙인다.
    while (ids.has(def.id)) def.id = `${def.kind}-${Math.random().toString(36).slice(2, 8)}`;
    ids.add(def.id);
    furniture.push(def);
  }
  const rawStyle = (raw.style ?? {}) as Record<string, unknown>;
  const style: RoomStyle = {};
  if (color(rawStyle.floor)) style.floor = rawStyle.floor;
  if (color(rawStyle.wall)) style.wall = rawStyle.wall;
  const avatar = raw.avatar === 'ghost' || raw.avatar === 'animal' ? raw.avatar : undefined;
  return { custom: { version: 1, base: raw.base, furniture, style, avatar }, dropped };
}

// 내보내는 파일에 붙이는 표시. 가져올 때 고담비 방 파일인지 알아본다(없어도 모양이 맞으면 받는다). 옛 이름(수달짐·남홀딩스) 표시도 받는다.
const FILE_MARK = 'godambi-room';
const OLD_FILE_MARKS = ['sudal-gym-room', 'nam-holdings-room'];

// 가져온 파일을 읽는다. 받을 수 없으면 까닭을 글로 돌려준다.
export function readRoomFile(text: string, baseName: string): { custom: RoomCustom; dropped: number } | string {
  if (text.length > 512 * 1024) return '파일이 너무 커요(최대 512KB)';
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return 'JSON 파일이 아니에요';
  }
  const mark = value && typeof value === 'object' ? (value as Record<string, unknown>).app : undefined;
  if (mark !== undefined && mark !== FILE_MARK && !OLD_FILE_MARKS.includes(mark as string)) return '고담비 방 배치 파일이 아니에요';
  const read = readCustom(value);
  if (!read) return '고담비 방 배치 파일이 아니에요';
  if (read.custom.base !== baseName) return `다른 방(${read.custom.base})의 배치라 가져올 수 없어요`;
  return read;
}

// 배치를 파일로 내려받는다.
export function downloadRoom(custom: RoomCustom): void {
  const body = JSON.stringify({ app: FILE_MARK, ...custom }, null, 2);
  const url = URL.createObjectURL(new Blob([body], { type: 'application/json' }));
  const now = new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  const link = document.createElement('a');
  link.href = url;
  link.download = `godambi-room-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// 바닥 위 한 점이 가구 바닥 모양 안에 드는가(러그처럼 바닥 모양이 없는 것은 빼고).
function inside(x: number, z: number, furniture: FurnitureDef[]): boolean {
  for (const def of furniture) {
    const rot = (def.rot ?? 0) * DEG;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const dx = x - def.at[0];
    const dz = z - def.at[1];
    const lx = dx * cos - dz * sin;
    const lz = dx * sin + dz * cos;
    const scale = def.kind === 'plant' ? (def.scale ?? 1) : 1;
    for (const rect of ALL_FURNITURE[def.kind].footprint(def)) {
      if (Math.abs(lx - rect.x) <= (rect.w * scale) / 2 && Math.abs(lz - rect.z) <= (rect.d * scale) / 2) return true;
    }
  }
  return false;
}

// 가구의 바닥 모양이 다른 가구와 겹치는가. 바닥 모양 안을 고르게 찍어 본다(러그처럼 바닥 모양이 없는 것은 겹치지 않는다).
function overlaps(def: FurnitureDef, others: FurnitureDef[]): boolean {
  const rot = (def.rot ?? 0) * DEG;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const scale = def.kind === 'plant' ? (def.scale ?? 1) : 1;
  for (const r of ALL_FURNITURE[def.kind].footprint(def)) {
    for (const fx of [-0.45, 0, 0.45]) {
      for (const fz of [-0.45, 0, 0.45]) {
        const lx = (r.x + r.w * fx) * scale;
        const lz = (r.z + r.d * fz) * scale;
        if (inside(def.at[0] + lx * cos + lz * sin, def.at[1] - lx * sin + lz * cos, others)) return true;
      }
    }
  }
  return false;
}

// 기본 배치에 저장한 가구와 색을 입힌다. 가구 안에 묻힌 빈 자리(서서 쉬는 곳 등)는 뺀다.
export function applyCustom(base: SceneDef, custom: RoomCustom | null): SceneDef {
  if (!custom) return base;
  return {
    ...base,
    furniture: custom.furniture,
    style: custom.style,
    spots: base.spots.filter((spot) => !inside(spot.at[0], spot.at[1], custom.furniture)),
  };
}

// 걸어갈 수 없는 자리를 찾는다(출입문에서). 사람이 읽을 글로 돌려준다.
function checkPaths(scene: SceneDef): string[] {
  if (!scene.entry) return [];
  const { nav, spots } = layoutRoom(scene);
  const blocked = new Map<string, number>();
  const label = (name: string): string => {
    const id = name.split(':')[0];
    const def = scene.furniture.find((d) => d.id === id);
    return def ? (LABELS.get(def.kind) ?? def.kind) : '빈 자리';
  };
  for (const list of [spots.desk, spots.rest]) {
    for (const spot of list) {
      if (!nav.findPath(scene.entry, [spot.x, spot.z])) blocked.set(label(spot.name), (blocked.get(label(spot.name)) ?? 0) + 1);
    }
  }
  const out = Array.from(blocked, ([name, count]) => `${name} ${count}곳은 문에서 걸어갈 길이 막혔어요`);
  if (spots.desk.length === 0) out.push('책상이 하나도 없어요. 세션들이 일할 자리가 없어요');
  return out;
}

interface Piece {
  def: FurnitureDef;
  group: THREE.Group;
}

export interface DecorHost {
  scene: THREE.Scene;
  room: Room;
  canvas: HTMLCanvasElement;
  camera: () => THREE.Camera;
  viewSize: () => { w: number; h: number };
  // 기본 배치(되돌리기)와 지금 쓰는 배치.
  base: SceneDef;
  baseName: string;
  current: SceneDef;
  avatar: AvatarKind;
  // 동물 모델 파일이 이 컴퓨터에 있는가(없으면 「동물」 을 고를 수 없다).
  animalReady: boolean;
  mood: Mood;
  // 그림이 바뀌었다(그림자도 새로 계산해야 한다).
  changed: () => void;
  // 꾸미기를 시작하고 끝낼 때(캐릭터·이름표를 숨기고 보인다).
  setActive: (active: boolean) => void;
}

const SELECT_OK = 0x3c8cff;
const SELECT_BAD = 0xe0533d;

export class Decorator {
  active = false;
  private shell: Room | null = null;
  private fixtures: Fixtures | null = null;
  private pieces: Piece[] = [];
  private selected: Piece | null = null;
  private outline: THREE.LineSegments | null = null;
  private style: RoomStyle = {};
  private avatar: AvatarKind;
  private dirty = false;
  private saving = false;
  private warnings: string[] = [];
  private notice: DecorState['notice'] = null;
  private drag: { piece: Piece; dx: number; dz: number; pointerId: number; moved: boolean } | null = null;
  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly hitPoint = new THREE.Vector3();

  constructor(private readonly host: DecorHost) {
    this.avatar = host.avatar;
    bridge.decorDo.on((cmd) => this.run(cmd));
    const { canvas } = host;
    // 방의 마우스 처리보다 먼저 받는다. 가구를 누른 때만 가로채고, 나머지(화면 옮기기, 확대)는 방이 그대로 한다.
    canvas.addEventListener('pointerdown', (event) => this.down(event), true);
    canvas.addEventListener('pointermove', (event) => this.move(event), true);
    canvas.addEventListener('pointerup', (event) => this.up(event), true);
    canvas.addEventListener('pointercancel', (event) => this.up(event), true);
    window.addEventListener('keydown', (event) => this.key(event));
    this.publish();
  }

  applyMood(mood: Mood): void {
    this.shell?.applyMood(mood);
  }

  tick(time: number, dt: number): void {
    if (!this.shell || !this.fixtures) return;
    for (const ticker of this.fixtures.tickers) ticker(time, dt);
  }

  private run(cmd: DecorCmd): void {
    if (cmd.type === 'start') return this.start();
    if (!this.active) return;
    this.notice = null;
    switch (cmd.type) {
      case 'cancel':
        this.stop();
        break;
      case 'save':
        this.save(false);
        break;
      case 'reset':
        this.save(true);
        break;
      case 'add':
        this.add(cmd.kind);
        break;
      case 'rotate':
        if (this.selected) this.update(this.selected, { rot: (((this.selected.def.rot ?? 0) + cmd.by) % 360 + 360) % 360 });
        break;
      case 'remove':
        this.remove();
        break;
      case 'variant': {
        const piece = this.selected;
        const count = piece ? VARIANTS[piece.def.kind] : undefined;
        if (piece && count) this.update(piece, { variant: ((piece.def.variant ?? 0) + 1) % count }, true);
        break;
      }
      case 'color': {
        const value = parseHex(cmd.color);
        if (this.selected && value !== null) this.update(this.selected, { color: value }, true);
        break;
      }
      case 'floor':
      case 'wall': {
        const value = cmd.color === null ? undefined : (parseHex(cmd.color) ?? undefined);
        this.style = { ...this.style, [cmd.type]: value };
        this.dirty = true;
        this.rebuildShell();
        break;
      }
      case 'avatar':
        this.avatar = cmd.avatar;
        this.dirty = true;
        break;
      case 'export':
        downloadRoom(this.custom());
        this.notice = { text: '지금 꾸민 배치를 파일로 다운로드했어요(저장하지 않은 것도 들어가요)', bad: false };
        break;
      case 'import':
        this.import(cmd.text);
        break;
    }
    this.publish();
  }

  private start(): void {
    if (this.active) return;
    this.active = true;
    this.notice = null;
    this.dirty = false;
    this.saving = false;
    this.style = { ...(this.host.current.style ?? {}) };
    this.host.room.group.visible = false;
    this.rebuildShell();
    this.pieces = this.host.current.furniture.map((def) => this.build({ ...def }));
    // 가구에 딸린 불빛(스탠드)도 지금 시각의 밝기로 맞춘다.
    this.shell?.applyMood(this.host.mood);
    this.host.setActive(true);
    this.check();
    this.publish();
    this.host.changed();
  }

  private stop(): void {
    this.select(null);
    for (const piece of this.pieces) this.dispose(piece.group);
    this.pieces = [];
    if (this.shell) this.dispose(this.shell.group);
    this.shell = null;
    this.fixtures = null;
    this.host.room.group.visible = true;
    this.active = false;
    this.drag = null;
    this.host.setActive(false);
    this.publish();
    this.host.changed();
  }

  // 벽과 바닥(가구 없는 방). 색을 바꾸면 다시 짓는다. 가구는 따로 지은 것을 그대로 둔다.
  private rebuildShell(): void {
    if (this.shell) this.dispose(this.shell.group);
    const shell = buildRoom({ ...this.host.current, furniture: [], style: this.style });
    shell.applyMood(this.host.mood);
    this.host.scene.add(shell.group);
    this.shell = shell;
    // 가구의 불빛(스탠드, 화면)은 이 방의 낮밤을 따른다. 다시 지으면 가구도 새 방에 붙여 짓는다.
    const hadPieces = this.fixtures !== null && this.pieces.length > 0;
    this.fixtures = shell.fixtures;
    if (hadPieces) this.pieces = this.pieces.map((piece) => this.rebuildPiece(piece));
    shell.applyMood(this.host.mood);
    this.host.changed();
  }

  private build(def: FurnitureDef): Piece {
    const group = new THREE.Group();
    const fixtures = this.fixtures as Fixtures;
    // 자기 기준(원점, 회전 없음)으로 짓고 묶음째 옮긴다. 그래야 끌 때 다시 짓지 않아도 된다.
    ALL_FURNITURE[def.kind].build({ ...def, at: [0, 0], rot: 0 }, { fixed: group, live: group, fixtures });
    group.position.set(def.at[0], 0, def.at[1]);
    group.rotation.y = (def.rot ?? 0) * DEG;
    group.traverse((object) => {
      object.userData.pieceId = def.id;
    });
    this.host.scene.add(group);
    return { def, group };
  }

  private rebuildPiece(piece: Piece): Piece {
    this.dispose(piece.group);
    const next = this.build(piece.def);
    if (this.selected === piece) {
      this.selected = next;
      this.drawOutline();
    }
    return next;
  }

  private dispose(group: THREE.Object3D): void {
    group.removeFromParent();
    group.traverse((object) => {
      if (object instanceof THREE.Mesh) object.geometry.dispose();
    });
  }

  private update(piece: Piece, change: Partial<FurnitureDef>, rebuild = false): void {
    piece.def = { ...piece.def, ...change };
    this.dirty = true;
    if (rebuild) {
      const index = this.pieces.indexOf(piece);
      this.pieces[index] = this.rebuildPiece(piece);
    } else {
      piece.group.position.set(piece.def.at[0], 0, piece.def.at[1]);
      piece.group.rotation.y = (piece.def.rot ?? 0) * DEG;
      this.drawOutline();
    }
    this.check();
    this.host.changed();
  }

  private add(kind: FurnitureKind): void {
    const bounds = this.host.room.bounds;
    // 화면 가운데 바닥에서 시작해(방 밖이면 방 가운데) 둘레로 넓혀 가며 다른 가구와 겹치지 않는 첫 자리에 놓는다.
    let start: [number, number] = [(bounds.minX + bounds.maxX) / 2, (bounds.minZ + bounds.maxZ) / 2];
    // 꾸미기 판이 가리지 않는 쪽의 가운데(휴대폰은 판 위쪽, 넓은 화면은 판 오른쪽).
    const { w, h } = this.host.viewSize();
    const panel = document.querySelector('.decor')?.getBoundingClientRect();
    let aimX = w * 0.5;
    let aimY = h * 0.5;
    if (panel && panel.width > w * 0.7) aimY = panel.top / 2;
    else if (panel) aimX = (panel.right + w) / 2;
    if (this.floorAt(aimX, aimY)) {
      start = [this.clamp(this.hitPoint.x, bounds.minX, bounds.maxX), this.clamp(this.hitPoint.z, bounds.minZ, bounds.maxZ)];
    }
    const def: FurnitureDef = { id: `${kind}-${Date.now().toString(36)}`, kind, at: start, ...(STARTER[kind] ?? {}) };
    if (DESKS.has(kind)) {
      // 책상 번호는 화면(모니터) 번호이기도 하다. 겹치지 않게 다음 번호를 준다.
      def.variant = this.pieces.reduce((max, p) => (DESKS.has(p.def.kind) ? Math.max(max, (p.def.variant ?? 0) + 1) : max), 0);
      def.rot = 180;
    }
    if (kind === 'plant') def.variant = 0;
    def.at = this.freeSpot(def, start);
    const piece = this.build(def);
    this.pieces.push(piece);
    this.select(piece);
    this.dirty = true;
    this.check();
    this.host.changed();
  }

  // `start` 에서 가까운 순서로 25cm 칸을 돌며 빈자리를 찾는다. 방 안이 꽉 찼으면 `start` 그대로.
  private freeSpot(def: FurnitureDef, start: [number, number]): [number, number] {
    const b = this.host.room.bounds;
    const others = this.pieces.map((p) => p.def);
    const step = 0.25;
    const snap = (v: number): number => Math.round(v / 0.05) * 5 / 100;
    const candidates: Array<[number, number, number]> = [];
    for (let x = b.minX + 0.2; x <= b.maxX - 0.2; x += step) {
      for (let z = b.minZ + 0.2; z <= b.maxZ - 0.2; z += step) {
        candidates.push([snap(x), snap(z), (x - start[0]) ** 2 + (z - start[1]) ** 2]);
      }
    }
    candidates.sort((p, q) => p[2] - q[2]);
    candidates.unshift([start[0], start[1], 0]);
    for (const [x, z] of candidates) {
      const probe = { ...def, at: [x, z] as [number, number] };
      if (!this.withinRoom(probe)) continue;
      if (!overlaps(probe, others) && !others.some((o) => overlaps(o, [probe]))) return [x, z];
    }
    return start;
  }

  // 가구의 바닥 모양이 방(벽 안쪽)을 벗어나지 않는가.
  private withinRoom(def: FurnitureDef): boolean {
    const b = this.host.room.bounds;
    const rot = (def.rot ?? 0) * DEG;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const rects = ALL_FURNITURE[def.kind].footprint(def);
    const shapes = rects.length > 0 ? rects : [{ x: 0, z: 0, w: def.size?.[0] ?? 0.4, d: def.size?.[1] ?? 0.4 }];
    for (const r of shapes) {
      for (const [fx, fz] of [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]) {
        const lx = r.x + r.w * fx;
        const lz = r.z + r.d * fz;
        const x = def.at[0] + lx * cos + lz * sin;
        const z = def.at[1] - lx * sin + lz * cos;
        if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) return false;
      }
    }
    return true;
  }

  private remove(): void {
    const piece = this.selected;
    if (!piece) return;
    this.select(null);
    this.dispose(piece.group);
    this.pieces = this.pieces.filter((p) => p !== piece);
    this.dirty = true;
    this.check();
    this.host.changed();
  }

  // 가져온 배치로 꾸미기 방을 바꾼다. 저장은 하지 않는다(저장 단추를 눌러야 바뀐다).
  private import(text: string): void {
    const read = readRoomFile(text, this.host.baseName);
    if (typeof read === 'string') {
      this.notice = { text: read, bad: true };
      return;
    }
    const { custom, dropped } = read;
    this.select(null);
    for (const piece of this.pieces) this.dispose(piece.group);
    // 먼저 비운다. 비우지 않으면 아래 rebuildShell 이 치운 가구를 새 방에 다시 짓는다.
    this.pieces = [];
    this.style = { ...(custom.style ?? {}) };
    if (custom.avatar) this.avatar = custom.avatar;
    this.rebuildShell();
    // 벽 밖에 놓인 가구(더 큰 방에서 만든 파일 등)는 방 안의 빈자리로 들인다.
    const inRoom = custom.furniture.filter((def) => this.withinRoom(def));
    const outside = custom.furniture.filter((def) => !this.withinRoom(def));
    this.pieces = inRoom.map((def) => this.build(def));
    const b = this.host.room.bounds;
    const middle: [number, number] = [(b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2];
    for (const def of outside) this.pieces.push(this.build({ ...def, at: this.freeSpot(def, middle) }));
    this.shell?.applyMood(this.host.mood);
    this.dirty = true;
    this.check();
    const parts = [`가구 ${this.pieces.length}개를 가져왔어요. 저장해야 방이 바뀌어요`];
    if (dropped > 0) parts.push(`읽지 못한 가구 ${dropped}개는 뺐어요`);
    if (outside.length > 0) parts.push(`벽 밖에 있던 ${outside.length}개는 방 안 빈자리로 옮겼어요`);
    this.notice = { text: parts.join(' · '), bad: false };
    this.host.changed();
  }

  private custom(): RoomCustom {
    return { version: 1, base: this.host.baseName, furniture: this.pieces.map((piece) => piece.def), style: this.style, avatar: this.avatar };
  }

  private draft(): SceneDef {
    const furniture = this.pieces.map((piece) => piece.def);
    return applyCustom(this.host.base, { version: 1, base: this.host.baseName, furniture, style: this.style });
  }

  private check(): void {
    this.warnings = checkPaths(this.draft());
  }

  private save(reset: boolean): void {
    if (this.saving) return;
    this.saving = true;
    this.publish();
    const custom = this.custom();
    // 기본으로 되돌리기: 가구와 색은 지우되 고른 캐릭터 모습은 남긴다.
    const body = reset ? { version: 1, base: this.host.baseName, furniture: this.host.base.furniture, avatar: this.avatar } : custom;
    bridge.send({ type: 'save_room', layout: JSON.stringify(body) });
    // 답(room_saved)이 오면 화면을 새로 읽는다. 오지 않으면(오류) 다시 누를 수 있게 한다.
    window.setTimeout(() => {
      if (!this.saving) return;
      this.saving = false;
      this.publish();
    }, 5000);
  }

  // ---------- 고르기와 끌기 ----------
  private select(piece: Piece | null): void {
    this.selected = piece;
    this.drawOutline();
    this.publish();
  }

  // 고른 가구의 바닥 모양을 선으로 그린다. 다른 가구와 겹치면 빨갛다.
  private drawOutline(): void {
    if (this.outline) {
      this.outline.removeFromParent();
      this.outline.geometry.dispose();
      this.outline = null;
    }
    const piece = this.selected;
    if (!piece) return;
    const rects = ALL_FURNITURE[piece.def.kind].footprint(piece.def);
    // 러그처럼 바닥 모양이 없는 것은 크기로 그린다.
    const shapes = rects.length > 0 ? rects : [{ x: 0, z: 0, w: piece.def.size?.[0] ?? 1, d: piece.def.size?.[1] ?? 1 }];
    const points: number[] = [];
    const scale = piece.def.kind === 'plant' ? (piece.def.scale ?? 1) : 1;
    for (const r of shapes) {
      const pad = 0.06;
      const x0 = (r.x - r.w / 2) * scale - pad;
      const x1 = (r.x + r.w / 2) * scale + pad;
      const z0 = (r.z - r.d / 2) * scale - pad;
      const z1 = (r.z + r.d / 2) * scale + pad;
      const c: Array<[number, number]> = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
      for (let i = 0; i < 4; i++) {
        const [ax, az] = c[i];
        const [bx, bz] = c[(i + 1) % 4];
        points.push(ax, 0.03, az, bx, 0.03, bz);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    const overlap = overlaps(piece.def, this.pieces.filter((p) => p !== piece).map((p) => p.def));
    const line = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: overlap ? SELECT_BAD : SELECT_OK, depthTest: false, transparent: true }));
    line.renderOrder = 10;
    line.userData.noAO = true;
    piece.group.add(line);
    this.outline = line;
  }

  private aim(clientX: number, clientY: number): void {
    const rect = this.host.canvas.getBoundingClientRect();
    const { w, h } = this.host.viewSize();
    this.ndc.set(((clientX - rect.left) / w) * 2 - 1, -((clientY - rect.top) / h) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.host.camera());
  }

  private pickPiece(clientX: number, clientY: number): Piece | null {
    this.aim(clientX, clientY);
    const hits = this.raycaster.intersectObjects(this.pieces.map((p) => p.group), true);
    for (const hit of hits) {
      if (hit.object === this.outline) continue;
      const id = hit.object.userData.pieceId as string | undefined;
      const piece = id ? this.pieces.find((p) => p.def.id === id) : undefined;
      if (piece) return piece;
    }
    return null;
  }

  private floorAt(clientX: number, clientY: number): boolean {
    this.aim(clientX, clientY);
    return this.raycaster.ray.intersectPlane(this.floorPlane, this.hitPoint) !== null;
  }

  private clamp(value: number, min: number, max: number): number {
    return Math.min(max - 0.2, Math.max(min + 0.2, value));
  }

  private down(event: PointerEvent): void {
    if (!this.active || event.button !== 0) return;
    const piece = this.pickPiece(event.clientX, event.clientY);
    if (!piece) {
      // 빈 바닥을 누르면 고른 것을 놓는다. 끌기(화면 옮기기)는 방이 그대로 한다.
      if (event.pointerType === 'mouse') this.select(null);
      return;
    }
    event.stopImmediatePropagation();
    event.preventDefault();
    this.select(piece);
    if (!this.floorAt(event.clientX, event.clientY)) return;
    this.drag = { piece, dx: piece.def.at[0] - this.hitPoint.x, dz: piece.def.at[1] - this.hitPoint.z, pointerId: event.pointerId, moved: false };
    this.host.canvas.setPointerCapture(event.pointerId);
    this.host.canvas.classList.add('dragging');
  }

  private move(event: PointerEvent): void {
    if (!this.active) return;
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) {
      if (event.pointerType === 'mouse' && !this.drag) this.host.canvas.classList.toggle('hover', this.pickPiece(event.clientX, event.clientY) !== null);
      return;
    }
    event.stopImmediatePropagation();
    if (!this.floorAt(event.clientX, event.clientY)) return;
    const b = this.host.room.bounds;
    // 5cm 칸에 맞춰 놓는다(줄 맞추기 쉽게).
    const snap = (v: number): number => Math.round(v / 0.05) * 5 / 100;
    const x = snap(this.clamp(this.hitPoint.x + drag.dx, b.minX, b.maxX));
    const z = snap(this.clamp(this.hitPoint.z + drag.dz, b.minZ, b.maxZ));
    if (x === drag.piece.def.at[0] && z === drag.piece.def.at[1]) return;
    drag.moved = true;
    drag.piece.def = { ...drag.piece.def, at: [x, z] };
    drag.piece.group.position.set(x, 0, z);
    this.dirty = true;
    this.drawOutline();
    this.host.changed();
  }

  private up(event: PointerEvent): void {
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.stopImmediatePropagation();
    this.drag = null;
    this.host.canvas.classList.remove('dragging');
    if (this.host.canvas.hasPointerCapture(event.pointerId)) this.host.canvas.releasePointerCapture(event.pointerId);
    if (drag.moved) {
      this.check();
      this.publish();
    }
  }

  private key(event: KeyboardEvent): void {
    if (!this.active || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')) return;
    if (event.key === 'r' || event.key === 'R') this.run({ type: 'rotate', by: event.shiftKey ? -45 : 45 });
    else if (event.key === 'Delete' || event.key === 'Backspace') this.run({ type: 'remove' });
    else if (event.key === 'Escape' && this.selected) this.select(null);
    else return;
    event.preventDefault();
  }

  // 저장 답이 왔다.
  saved(): void {
    this.saving = false;
  }

  private publish(): void {
    const piece = this.selected;
    const kind = piece?.def.kind;
    bridge.decor.emit({
      active: this.active,
      selected:
        piece && kind
          ? {
              id: piece.def.id,
              label: LABELS.get(kind) ?? kind,
              colorable: COLORABLE.has(kind),
              color: piece.def.color !== undefined ? hex(piece.def.color) : null,
              variants: VARIANTS[kind] ?? 0,
            }
          : null,
      floor: hex(this.style.floor ?? DEFAULT_FLOOR),
      wall: hex(this.style.wall ?? DEFAULT_WALL),
      avatar: this.avatar,
      animalReady: this.host.animalReady,
      warnings: this.warnings,
      notice: this.notice,
      dirty: this.dirty,
      saving: this.saving,
    });
  }
}
