// 우리 집 디오라마: 데몬이 알려 주는 구성원 상태를 작은 방 안의 가족으로 보여 준다(읽기 전용).

import * as THREE from 'three';
import { RIM, SKIN } from './skin';
import { onViewSize, viewSize } from './viewport';
import { bridge } from './bridge';
import { mountUi } from './ui/mount';
import { DioramaCamera } from './camera';
import type { ActorInput } from './store';
import type { MemberStatus, WireLook } from './proto';
import { TIME_NAMES, emptyMood, moodAt, presetHours, type TimeName } from './daylight';
import { setHoursSource } from './furniture';
import { connect } from './net';
import { Overlay } from './overlay';
import { Activity, Governor, Pacer, type QualityStep } from './pace';
import { createPost } from './post';
import { buildRoom } from './room';
import { GHOST_COLORS, Ghost, type Avatar, type CarryMode, type GhostLook } from './ghost';
import { Hand } from './carry';
import { Clerk, type ClerkDoor } from './clerk';
import { WORKOUT_PROMPT } from './workout';
import { MODELS, SIGNATURE, SPECIES, speciesFor, type Species } from './animals';
import { BURP_DROP, BURP_FROM, fullnessOf } from './belly';
import { HOUSE } from './house';
import { OFFICE } from './office';
import { POOL_SCENE } from './pool-scene';
import { GYM_SCENE } from './gym-scene';
import type { GymProp } from './furniture-gym';
import { CLIMB_SCENE } from './climb-scene';
import { asRoom, layoutName, layoutParam, setRoomRepainter, setRoomSwapper, type RoomName } from './room-choice';
import { gearFor } from './gear';
import { HOME, HOME_BACKS, type SceneDef } from './scene-data';
import { Splash } from './splash';
import { setRestNight, setRestOverride, Sim, type ActorView, type Animation, type Signature, setStrokeOverride } from './sim';
import { applyCustom, Decorator, loadCustom, parseCustom, type AvatarKind } from './decor';
import { WorldStore } from './store';
import { KinLines, type KinLink } from './kin';
import { takeServersFromHash } from './servers';
import { ModelAvatar } from './model';
import { groupPortrait, keepPortraits, portrait } from './portrait';
import { preloadProps } from './props';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

// 다른 서버에서 옮겨 오며 실어 온 서버 목록을 받는다(servers.ts).
takeServersFromHash();
const params = new URLSearchParams(location.search);
// 아이폰 앱이 열라고 한, 아직 방에 들어오지 않은 세션(openPending 참고).
// 앱은 페이지가 뜨자마자 postMessage({type:'open'}) 를 보내는데, 앱을 끈 채 알림을 누르면 이 모듈이 돌기도 전에
// 닿아 듣는 쪽 없이 사라지기도 한다. 그래서 앱은 window.__godambiOpen 에도 적어 두고, 여기서 그것부터 읽는다.
// 방이 준비되면 openPending 이 연다.
type OpenWindow = { __godambiOpen?: string | null };
let pendingOpen: string | null = (window as unknown as OpenWindow).__godambiOpen ?? null;
(window as unknown as OpenWindow).__godambiOpen = null;
let openPendingNow: () => void = () => {};
window.addEventListener('message', (event) => {
  const data: unknown = event.data;
  if (!data || typeof data !== 'object') return;
  const message = data as { type?: unknown; memberId?: unknown };
  if (message.type !== 'open' || typeof message.memberId !== 'string') return;
  (window as unknown as OpenWindow).__godambiOpen = null;
  pendingOpen = message.memberId;
  openPendingNow();
});
// 데몬 주소. 주소에 적혀 있지 않으면 이 페이지를 내준 곳(데몬)으로 되돌아 붙는다.
// https 로 열렸으면(Tailscale 등 프록시를 거친 경우) wss 로 같은 곳에 붙는다.
const wsUrl =
  params.get('ws') ??
  (location.protocol === 'http:' ? `ws://${location.host}` : location.protocol === 'https:' ? `wss://${location.host}` : 'ws://127.0.0.1:47600');

// ---------- 시각 ----------
// `?time=21` 또는 `?time=21:30` 으로 시각을 고정할 수 있다. 없으면 이 컴퓨터 시계를 따른다.
function parseTime(text: string | null): number | null {
  if (!text) return null;
  const match = /^(\d{1,2})(?::(\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const hours = Number(match[1]) + Number(match[2] ?? 0) / 60;
  return hours >= 0 && hours <= 24 ? hours % 24 : null;
}

function clockHours(): number {
  const now = new Date();
  return now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600;
}

// 설정에서 고른 시간대는 이 브라우저에 적어 둔다. 주소의 `?time=` 이 먼저다.
const TIME_KEY = 'nh.time';
function storedTime(): TimeName {
  try {
    const value = localStorage.getItem(TIME_KEY);
    return TIME_NAMES.find(([name]) => name === value)?.[0] ?? 'auto';
  } catch {
    return 'auto';
  }
}
let timePreset: TimeName = params.get('time') ? 'auto' : storedTime();
let forcedHours: number | null = parseTime(params.get('time')) ?? presetHours(timePreset);
// 확인용: `?rest=play` 처럼 주면 쉬는 식구가 모두 그 일만 한다.
if (params.get('rest')) setRestOverride(params.get('rest') as Animation | 'own');
if (params.get('stroke')) setStrokeOverride(params.get('stroke'));
let shownHours = forcedHours ?? clockHours();
setHoursSource(() => shownHours);

// ---------- 그리기 준비 ----------
const canvas = document.getElementById('stage') as HTMLCanvasElement;
const overlayHost = document.getElementById('overlay') as HTMLDivElement;
const pill = document.getElementById('pill') as HTMLDivElement;
const clockPill = document.getElementById('clock') as HTMLDivElement;

const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;
// 후처리 단계가 여럿이라 그리기 횟수는 프레임마다 직접 초기화해서 센다.
renderer.info.autoReset = false;

const scene = new THREE.Scene();
const background = new THREE.Color();
scene.background = background;

// 기본은 수영장이고 버튼으로 헬스장·클라이밍장과 오간다(room-choice.ts). `?layout=office` 는 사무실, `?layout=house` 는 집(방 여러 개), `?layout=room` 은 예전의 방 하나짜리,
// `?layout=backs` 는 그보다 앞선 책상 배치다. 수영장(`pool`)은 화면의 방 바꾸기 버튼으로도 고른다(room-choice.ts).
// 헬스장(`gym`)과 클라이밍장(`climb`)도 같다.
const LAYOUTS: Record<string, SceneDef> = { office: OFFICE, backs: HOME_BACKS, room: HOME, house: HOUSE, pool: POOL_SCENE, gym: GYM_SCENE, climb: CLIMB_SCENE };
// 지금 그리는 배치 이름. 방 바꾸기 버튼을 누르면 바뀐다(swapRoom).
let layoutNow: string = LAYOUTS[layoutName] ? layoutName : 'pool';
const baseDef = LAYOUTS[layoutNow];
// 꾸미기로 저장한 배치(room.json). 사무실에만 입힌다. 주소에 배치를 따로 적었으면 읽지 않는다(수영장을 버튼으로 골랐을 때는 캐릭터 모습만 따른다).
const baseName = 'office';
const custom = layoutParam === null || layoutNow === 'office' ? await loadCustom() : null;
const usable = custom && custom.base === baseName ? custom : null;
let sceneDef = layoutNow === 'office' ? applyCustom(baseDef, usable) : baseDef;
// 캐릭터: 기본은 둥근 유령. 꾸미기에서 「동물」 을 골랐거나 `?avatar=animal` 이면 Tripo 로 만든 동물 모델(model.ts).
// 동물 종류는 구성원마다 다르다(animals.ts speciesFor): 꾸미기에서 골라 둔 종류, 없으면 순서대로 돌아가며.
// 모델 파일(GLB)은 라이선스를 확인하기 전이라 저장소에 넣지 않는다. 이 컴퓨터에 없으면 유령으로 그린다.
// 예전의 「사람」(코드로 그린 사람)은 지웠다. 저장된 값이 'human' 이면 유령이다.
async function hasFile(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { method: 'HEAD', cache: 'no-store' });
    // 개발 서버는 없는 파일에도 index.html 을 200 으로 돌려준다.
    return res.ok && !(res.headers.get('content-type') ?? '').includes('text/html');
  } catch {
    return false;
  }
}
// 모델 파일이 있는 동물(SPECIES 순서). 읽다가 실패한 동물은 그리는 중에 빠진다.
let available: Species[] = (
  await Promise.all(SPECIES.map(async ([id]) => {
    const spec = MODELS[id];
    return spec && (await hasFile(spec.url)) ? id : null;
  }))
).filter((id): id is Species => id !== null);
const animalReady = available.length > 0;
const avatarChoice = params.get('avatar') ?? custom?.avatar;
const avatarKind: AvatarKind = avatarChoice === 'animal' && animalReady ? 'animal' : 'ghost';
bridge.avatar.emit(avatarKind);
// 캐릭터 고르기 창(어느 방에서든 열린다): 저장된 배치의 가구와 색은 그대로 두고 캐릭터 모습만 바꿔 저장한다.
// 답(room_saved)이 오면 화면을 새로 읽어 고른 모습으로 다시 그린다.
let avatarSaving = false;
bridge.avatarSet.on(async (next) => {
  if (avatarSaving || next === avatarKind) return;
  avatarSaving = true;
  try {
    // 저장된 배치가 없을 때(404)만 기본 사무실로 새로 쓴다. 읽다가 실패했으면 가구를 덮어쓰지 않게 그만둔다.
    let saved: ReturnType<typeof parseCustom> = null;
    const response = await fetch('/room.json', { cache: 'no-store' });
    if (response.ok) saved = parseCustom(await response.json().catch(() => null));
    else if (response.status !== 404) return;
    const body = saved ? { ...saved, avatar: next } : { version: 1, base: baseName, furniture: OFFICE.furniture, avatar: next };
    // 주소에 적힌 모습(`?avatar=`)이 남아 있으면 새로 읽은 뒤에도 그쪽이 이긴다. 지워 둔다.
    const url = new URL(location.href);
    if (url.searchParams.has('avatar')) {
      url.searchParams.delete('avatar');
      history.replaceState(null, '', url);
    }
    bridge.send({ type: 'save_room', layout: JSON.stringify(body) });
  } catch {
    // 데몬에 닿지 않았다. 다시 누를 수 있게 둔다.
  } finally {
    window.setTimeout(() => (avatarSaving = false), 3000);
  }
});
// 로딩 판(index.html). 그림·모델이 다 들어오고 프레임이 가벼워진 뒤에 걷는다(그 전에는 화면이 버벅인다).
let loader = document.getElementById('loader');
// 불러오는 중인 그림·모델이 있는지(three 의 로더는 모두 기본 관리자를 거친다).
let assetsBusy = false;
THREE.DefaultLoadingManager.onStart = () => (assetsBusy = true);
THREE.DefaultLoadingManager.onLoad = () => (assetsBusy = false);
// 다 들어온 뒤 이어서 가볍게 그린 프레임 수.
let lightFrames = 0;
const LOADER_FRAMES = 8;
const LOADER_LIGHT_MS = 40;
// 느린 기기는 프레임이 끝내 가벼워지지 않는다. 다 들어온 뒤 이만큼 그렸으면 걷는다.
let idleFrames = 0;
const LOADER_IDLE_FRAMES = 40;
// 무엇이 끝내 안 들어와도 이 시간이 지나면 걷는다.
const LOADER_MAX_MS = 10000;
const bootAt = performance.now();
function hideLoader(): void {
  const el = loader;
  loader = null;
  if (!el) return;
  requestAnimationFrame(() => el.classList.add('done'));
  window.setTimeout(() => el.remove(), 500);
}
// Tripo 소품 모델을 먼저 읽어 둔다(없으면 코드 그림).
await preloadProps();
let room = buildRoom(sceneDef);
let poolRect = sceneDef.room.pool?.rect ?? null;
// 두꺼운 깔개 위에서는 그 높이만큼 올라선다. 가장자리에서는 한 걸음에 걸쳐 올라가고 내려온다.
let pads = sceneDef.room.pads ?? [];
// 헬스장 기구에 놓인 바벨(furniture-gym.ts 의 liftBar). 유령이 그 기구에서 바벨을 직접 들면 숨긴다.
const liftBars: Array<{ obj: THREE.Object3D; x: number; z: number }> = [];
// 살아 움직이는 기구(러닝머신 벨트, 샌드백). 곁에서 그 운동을 하는 구성원이 움직인다.
const gymProps: Array<{ prop: GymProp; x: number; z: number }> = [];
function collectLiftBars(): void {
  liftBars.length = 0;
  gymProps.length = 0;
  room.group.updateWorldMatrix(true, true);
  const at = new THREE.Vector3();
  room.group.traverse((obj) => {
    const prop = obj.userData.gymProp as GymProp | undefined;
    if (prop) {
      obj.getWorldPosition(at);
      gymProps.push({ prop, x: at.x, z: at.z });
    }
    if (!obj.userData.liftBar) return;
    // 바벨이 차지하는 상자의 가운데를 바벨 자리로 본다.
    const box = new THREE.Box3().setFromObject(obj);
    box.getCenter(at);
    liftBars.push({ obj, x: at.x, z: at.z });
  });
}
collectLiftBars();
  showAvatarProps();
// 캐릭터 모습에 따라 한쪽만 보이는 기구(행보드의 디딤 상자와 낮은 철봉).
function showAvatarProps(): void {
  room.group.traverse((obj) => {
    const only = obj.userData.avatarOnly as AvatarKind | undefined;
    if (only) obj.visible = only === avatarKind;
  });
}
showAvatarProps();
// 운동 동작은 움직임이 커서 매 프레임 그린다.
const EXERCISES = new Set(['climb', 'climbSlab', 'climbOver', 'climbRoof', 'hang', 'deadlift', 'run', 'punch', 'curl', 'incline', 'swimStart', 'swimGlide', 'swimOut']);
function padLift(x: number, z: number): number {
  let lift = 0;
  for (const pad of pads) {
    const inside = Math.min(x - pad.rect[0], pad.rect[2] - x, z - pad.rect[1], pad.rect[3] - z);
    const u = Math.min(1, Math.max(0, (inside + 0.08) / 0.2));
    lift = Math.max(lift, pad.height * u * u * (3 - 2 * u));
  }
  return lift;
}
scene.add(room.group);
// 방 꾸미기(아래 구성원 부분에서 만든다). 낮밤을 맞출 때도 부르므로 먼저 자리만 잡아 둔다.
let decor: Decorator | null = null;

const view = new DioramaCamera(room.bounds);
view.setBounds(room.bounds, room.face);
// 세로로 긴 휴대폰 화면에서는 방 전체가 너무 작게 보인다. 사람이 모이는 쪽을 당겨서 시작한다(두 손가락으로 줄일 수 있다).
if (window.innerWidth < 640 && window.innerHeight > window.innerWidth) {
  if (baseDef === HOUSE) view.focus({ x: 1.2, z: 1.0 }, 2.1);
  else if (baseDef === OFFICE) view.focus({ x: -1.2, z: 0.9 }, 1.7);
}
// 성능 실험용: ?fx=noposter,noao,nobloom,noshadow,fullshadow,fullbloom,fullreflect,msaa0,msaa2,msaa4,nofxaa,ao16,aofull,nogov,q0~q4,nopace 처럼 바꿀 것을 적는다.
const fx = (params.get('fx') ?? '').split(',');
// 확인용 느린 화면(`?slow=4` 면 모든 움직임이 네 배 느리다). 움직임을 한 장씩 찍어 볼 때 쓴다.
const slowMotion = Math.max(1, Number(params.get('slow')) || 1);
if (fx.includes('noshadow')) renderer.shadowMap.enabled = false;
const fullShadow = fx.includes('fullshadow');
let shadowTurn = 0;
const post = createPost(renderer, scene, view.camera, {
  ao: !fx.includes('noao'),
  bloom: !fx.includes('nobloom'),
  bloomHalf: !fx.includes('fullbloom'),
  // 겹쳐 찍기(MSAA)는 한 장 그리는 시간의 4분의 1쯤을 차지해 끄고, 값싼 가장자리 다듬기(FXAA)로 대신한다.
  // 배율 100% 화면에서 두 배로 키워 봐도 윤곽선 차이가 거의 없었다. ?fx=msaa2·msaa4 로 다시 켤 수 있다.
  msaa: fx.includes('msaa4') ? 4 : fx.includes('msaa2') ? 2 : 0,
  fxaa: !fx.includes('nofxaa'),
  aoSamples: fx.includes('ao16') ? 16 : 8,
  aoScale: fx.includes('aofull') ? 1 : 0.5,
  poster: !fx.includes('noposter'),
});
const overlay = new Overlay(overlayHost);

// 수영장 물보라(헤엄칠 때 튀는 물방울과 물거품).
const splash = new Splash();
scene.add(splash.group);

function collectAOExclusions(): void {
  const hidden: THREE.Object3D[] = [];
  scene.traverse((object) => {
    if (object.userData.noAO) hidden.push(object);
  });
  post.excludeFromAO(hidden);
}
collectAOExclusions();

let viewW = 1;
let viewH = 1;
// 화질 조절기가 낮춘 화소 배율(1 이면 낮추지 않음).
let ratioScale = 1;
// 화소 배율 상한. 휴대폰은 화면이 작아 3배로 그려도 그릴 화소가 데스크톱 2배보다 적다. 2배로 그리면 창밖 그림이 흐려 보인다.
const RATIO_CAP = Math.min(window.screen.width, window.screen.height) <= 500 ? 3 : 2;
// 그림자와 구석 그늘을 다음 프레임에 꼭 새로 계산해야 하는가.
let needFresh = true;
// 화면(채팅 패널)이 오른쪽을 가리는 폭. 방은 남은 왼쪽 폭(fitW)에 맞춰 놓는다.
// 캔버스는 창 전체에 그린다: 판이 떠 있어서 판 둘레로 배경이 이어져 보여야 한다.
let rightInset = 0;
let fitW = 1;
function resize(): void {
  // 크기는 viewport.ts 가 잰 값을 쓴다(아이패드에서 돌린 직후 옛 값이 나오는 때를 몇 번 다시 재서 따라잡는다).
  ({ w: viewW, h: viewH } = viewSize());
  fitW = Math.max(1, viewW - rightInset);
  canvas.style.width = `${viewW}px`;
  canvas.style.height = `${viewH}px`;
  overlayHost.style.width = `${viewW}px`;
  overlayHost.style.height = `${viewH}px`;
  const pixelRatio = Math.max(1, Math.min(window.devicePixelRatio || 1, RATIO_CAP) * ratioScale);
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(viewW, viewH, false);
  post.setSize(viewW, viewH, pixelRatio);
  view.resize(fitW, viewH);
  // 왼쪽 fitW 폭에 맞춘 그림을 오른쪽으로 창 끝까지 이어 그린다.
  if (fitW < viewW) view.camera.setViewOffset(fitW, viewH, 0, 0, viewW, viewH);
  else view.camera.clearViewOffset();
  needFresh = true;
}
resize();
view.update(0, true);

// ---------- 안에서 보기 ----------
const INSIDE_KEY = 'godambi.view.inside';
function setInside(on: boolean, remember = true): void {
  view.setInside(on);
  room.setInside(on);
  post.setCamera(view.camera);
  resize();
  view.update(0, true);
  bridge.inside.emit(on);
  if (remember) {
    try {
      localStorage.setItem(INSIDE_KEY, on ? '1' : '0');
    } catch {
      // 저장이 막힌 창에서는 기억하지 않는다.
    }
  }
}
{
  let remembered = false;
  try {
    remembered = localStorage.getItem(INSIDE_KEY) === '1';
  } catch {
    remembered = false;
  }
  const asked = params.get('view');
  if (asked === 'inside' || (asked === null && remembered)) setInside(true, false);
  else bridge.inside.emit(false);
}

// ---------- 화질 조절기 ----------
// 프레임 시간이 예산을 계속 넘으면 위에서부터 차례로 켠다(되돌릴 때는 거꾸로).
const baseRatio = Math.min(window.devicePixelRatio || 1, RATIO_CAP);
// 화질 조절기가 정한 그림자 해상도 배율(방을 바꿔도 이어 쓴다).
let shadowDetail = 1;
const qualitySteps: QualityStep[] = [];
// 포스터풍에는 구석 그늘이 없으므로 끌 것도 없다.
if (!fx.includes('noao') && fx.includes('noposter')) {
  qualitySteps.push({ name: '구석 그늘 끔', apply: (on) => post.setAO(!on) });
}
if (baseRatio > 1) {
  qualitySteps.push({
    name: '픽셀 배율 0.75배',
    apply: (on) => {
      ratioScale = on ? 0.75 : 1;
      resize();
    },
  });
}
if (!fx.includes('noshadow')) {
  qualitySteps.push({
    name: '그림자 절반 해상도',
    apply: (on) => {
      shadowDetail = on ? 0.5 : 1;
      room.setShadowDetail(shadowDetail);
    },
  });
}
// 휴대폰처럼 작은 화면은 화소 배율 1.0 까지 내리지 않는다. 그릴 화소가 원래 적어 얻는 것이 작고, 포스터풍의 잉크 선이 계단으로 뭉개져 보인다.
const SMALL_SCREEN_PIXELS = 600_000;
if (baseRatio > 1.34 && (viewW * viewH >= SMALL_SCREEN_PIXELS || !post.poster)) {
  qualitySteps.push({
    name: '픽셀 배율 1.0',
    apply: (on) => {
      ratioScale = on ? 1 / baseRatio : 0.75;
      resize();
    },
  });
}
const pinned = fx.map((token) => /^q(\d)$/.exec(token)).find((match) => match);
const governor = new Governor(qualitySteps, !fx.includes('nogov') && !pinned);
if (pinned) governor.pin(Number(pinned[1]));

// ---------- 낮밤 ----------
const mood = emptyMood();
let moodHours = NaN;
const RIM_LAMP = new THREE.Color(1, 0.8, 0.52);
const RIM_WHITE = new THREE.Color(1, 1, 1);
function refreshMood(force = false): void {
  if (!force && Math.abs(shownHours - moodHours) < 0.004) return;
  moodHours = shownHours;
  moodAt(shownHours, mood);
  room.applyMood(mood);
  decor?.applyMood(mood);
  background.copy(mood.bg);
  renderer.toneMappingExposure = mood.exposure;
  // 그림 질감 수영장: 캐릭터 가장자리에 창 쪽 빛을 얹는다. 낮에는 햇빛 색, 밤에는 등 불빛 색.
  if (SKIN && sceneDef.room.pool) {
    const day = Math.min(1, mood.sunInt / 6);
    RIM.strength.value = 1.7 * day + 0.8 * mood.lamp * (1 - day);
    RIM.color.value.copy(mood.sunColor).lerp(RIM_LAMP, mood.lamp * (1 - day)).lerp(RIM_WHITE, 0.35);
  } else RIM.strength.value = 0;
  post.setMood(mood.bloom + (SKIN && sceneDef.room.pool ? 0.16 * (1 - mood.night) : 0), mood.night);
  bridge.night.emit(mood.night);
  setRestNight(mood.night > 0.5);
  needFresh = true;
  document.body.style.background = `#${mood.bg.getHexString()}`;
}

function setForcedHours(hours: number | null): void {
  forcedHours = hours === null ? null : ((hours % 24) + 24) % 24;
  // 설정에서 고른 시간대일 때는 알림 글을 띄우지 않는다.
  clockPill.hidden = forcedHours === null || timePreset !== 'auto';
  if (forcedHours !== null) {
    const h = Math.floor(forcedHours);
    const m = Math.round((forcedHours - h) * 60);
    clockPill.textContent = `시각 고정 ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }
}
setForcedHours(forcedHours);
bridge.timeSet.on((value) => {
  const next = TIME_NAMES.find(([name]) => name === value)?.[0] ?? 'auto';
  try {
    localStorage.setItem(TIME_KEY, next);
  } catch {
    // 저장이 막혀도 이번 화면에서는 바뀐다.
  }
  timePreset = next;
  pacer.wake();
  setForcedHours(presetHours(next));
});

window.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  // 입력 칸에 글을 치는 중이면 방의 단축키로 읽지 않는다.
  if (event.target instanceof Element && event.target.closest('input, textarea, select, button, [contenteditable]')) return;
  pacer.wake();
  // [ ] 로 한 시간씩, N 으로 낮과 밤을 오가고, 0 으로 실제 시각으로 돌아간다.
  if ('[]nN0'.includes(event.key)) timePreset = 'auto';
  if (event.key === '[') setForcedHours((forcedHours ?? shownHours) - 1);
  else if (event.key === ']') setForcedHours((forcedHours ?? shownHours) + 1);
  else if (event.key === 'n' || event.key === 'N') setForcedHours(mood.night > 0.5 ? 13 : 22);
  else if (event.key === '0') setForcedHours(null);
  else if (event.key === 'Escape' && carrying) {
    // 캐릭터를 옮기던 중이면 옮기기만 그만둔다(놓아도 합치지 않는다). 캐릭터는 제자리로 돌아간다.
    if (grabbed) hand.release(grabbed);
    stopCarry();
    setHovered(null, null);
  } else if (event.key === 'Escape') select(null, true);
});

// ---------- 구성원 ----------
const store = new WorldStore();
const characters = new Map<string, Avatar>();
// 동물로 그리는 구성원마다 지금 그린 종류.
const speciesOf = new Map<string, Species>();
// 꾸미기 판에 고를 수 있는 동물과 지금 그린 종류를 알린다.
function emitSpecies(): void {
  bridge.species.emit({
    available: SPECIES.filter(([id]) => available.includes(id)),
    drawn: Object.fromEntries(speciesOf),
  });
}
// 동물 모습이면 쉬는 시간에 그 동물만의 활동을 끼운다(사람·유령은 없다).
const signatureOf = (id: string): Signature | null => {
  const species = avatarKind === 'animal' && characters.has(id) ? speciesOf.get(id) : undefined;
  return (species && SIGNATURE[species]) ?? null;
};
const makeSim = (): Sim => new Sim(room.nav, room.spots, [0, 0], sceneDef.places ?? null, { entry: sceneDef.entry ?? null, readAtDesk: sceneDef.readAtDesk, signatureOf });
let sim = makeSim();
// 캐릭터를 집어 옮기는 손(들기·내려놓기·합칠 때 빨려 들어가기).
const hand = new Hand(scene, (id) => characters.get(id), room.bounds);
// 출입문에 가져다 놓으면 지우기. 문 밖은 출입문에서 가장 가까운 벽 너머다. 방을 바꾸면 다시 잡는다(buildStage).
function placeHandDoor(): void {
  if (!sceneDef.entry) return;
  const [ex, ez] = sceneDef.entry;
  const b = room.bounds;
  const walls: Array<[number, number, number]> = [
    [ex - b.minX, -1, 0],
    [b.maxX - ex, 1, 0],
    [ez - b.minZ, 0, -1],
    [b.maxZ - ez, 0, 1],
  ];
  walls.sort((a, c) => a[0] - c[0]);
  hand.setDoor(ex, ez, walls[0][1], walls[0][2]);
}
placeHandDoor();
let views: ActorView[] = [];
// 「시키기」 담당 다람쥐 도토(clerk.ts). 분류하는 동안 방 안을 걸어 다니며 세션을 고른다.
const clerk = new Clerk({
  members: () => views.filter((v) => characters.has(v.id) && !entering.has(v.id)).map((v) => ({ id: v.id, avatar: characters.get(v.id)! })),
  find: (id) => (entering.has(id) ? undefined : characters.get(id)),
  sparkle: (at, color) => hand.puff(at, color),
  cameraDir: () => view.side,
  handed: () => bridge.clerkHanded.emit(),
});
scene.add(clerk.group);
// 복제 묶음: 원본과 복제한 세션을 바닥 점선으로 잇는다(kin.ts).
const kinLines = new KinLines();
scene.add(kinLines.group);
const kinRoots = new Map<string, string>();
// 도토가 드나드는 문: 출입문 안쪽 바닥과, 가장 가까운 벽 너머 쪽.
function clerkDoor(): ClerkDoor | null {
  if (!sceneDef.entry) return null;
  const [ex, ez] = sceneDef.entry;
  const b = room.bounds;
  const walls: Array<[number, number, number]> = [
    [ex - b.minX, -1, 0],
    [b.maxX - ex, 1, 0],
    [ez - b.minZ, 0, -1],
    [b.maxZ - ez, 0, 1],
  ];
  walls.sort((a, c) => a[0] - c[0]);
  return { at: [ex, ez], out: [walls[0][1], walls[0][2]] };
}
// 도토의 길: 방의 길에 수영장 물을 더 막는다(물 위를 걸어가지 않고 물가에서 던진다).
function clerkNav(): typeof room.nav {
  const pool = sceneDef.room.pool?.rect;
  if (!pool) return room.nav;
  const nav = room.nav.clone();
  nav.block({ x: (pool[0] + pool[2]) / 2, z: (pool[1] + pool[3]) / 2, w: pool[2] - pool[0], d: pool[3] - pool[1], rot: 0 }, 0.2);
  return nav;
}
clerk.setRoom(clerkNav(), clerkDoor());
collectAOExclusions();
let selectedId: string | null = null;

// 데몬이 알려 준 생김새를 그릴 수 있는 값으로 바꾼다. 없거나 잘못된 값은 순서에 따른 기본 모습으로 채운다.
// 화면에서 고치는 중인 생김새(저장 전 미리 보기).
const lookPreviews = new Map<string, WireLook>();

// 유령은 색 하나만 쓴다: 설정된 윗옷 색, 없으면 순서에 따른 색. 수달은 털 색이 정해져 있어 이 색을 이름표와 고리에만 쓴다.
function ghostLookOf(input: ActorInput, index: number): GhostLook {
  const wire = lookPreviews.get(input.id) ?? input.look;
  const match = /^#?([0-9a-f]{6})$/i.exec(wire?.top ?? '');
  const body = match ? parseInt(match[1], 16) : GHOST_COLORS[index % GHOST_COLORS.length];
  return { body, accent: body, gear: gearFor(layoutNow) };
}

function makeAvatar(input: ActorInput, index: number): Avatar {
  const look = ghostLookOf(input, index);
  const wire = lookPreviews.get(input.id) ?? input.look;
  const species = avatarKind === 'animal' ? speciesFor(params.get('species') ?? wire?.species, index, available) : null;
  const spec = species && MODELS[species];
  if (!species || !spec) {
    speciesOf.delete(input.id);
    return new Ghost(look, index);
  }
  speciesOf.set(input.id, species);
  // 모델 파일을 읽지 못하면 그 동물을 빼고 다시 그린다(수달로, 수달도 없으면 유령으로).
  return new ModelAvatar(spec, look, index, () => {
    available = available.filter((id) => id !== species);
    lookKeys.delete(input.id);
    syncActors();
  });
}
// 구성원마다 지금 그려 둔 생김새. 설정이 바뀌면 캐릭터를 다시 만든다.
const lookKeys = new Map<string, string>();

// 구성원마다 지난번 컨텍스트 사용률(크게 줄면 압축된 것으로 보고 뿅 한다).
const lastContext = new Map<string, number>();
// 시험용: 컨텍스트 사용률을 덮어쓴다(__world.setContext).
const contextOverride = new Map<string, number>();
// 시험용: 구성원 상태를 덮어쓴다(__world.setStatus). 실패했을 때의 잿빛 같은 모습을 볼 때 쓴다.
const statusOverride = new Map<string, MemberStatus>();

emitSpecies();

// 노트 배치도의 세션 카드에 붙일 얼굴 사진. 방의 캐릭터와 같은 모습으로 한 벌 따로 세워 찍는다(portrait.ts).
// 모델 파일을 읽는 중이면 빈 사진이 나오니 조금 뒤 한 번 더 찍는다.
let portraitTimer = 0;
// 몸이 머리보다 훨씬 커서 그냥 자르면 몸이 다 찍히는 동물: 머리 폭의 몇 배로 잘라 얼굴을 당겨 찍는다.
const PORTRAIT_HEAD: Partial<Record<Species, number>> = { polarbear: 1.2 };
// 단체 사진에 넣는 사람 수(앞에서부터).
const GROUP_SIZE = 4;
let groupRetries = 0;
let groupTimer = 0;
function sendPortraits(): void {
  const out: Record<string, string> = {};
  const inputs = store.inputs();
  keepPortraits(new Set(inputs.map((input) => input.id)));
  const groupKeys: string[] = [];
  const groupMakers: Array<() => ModelAvatar | Ghost> = [];
  inputs.forEach((input, index) => {
    if (!characters.has(input.id)) return;
    const species = speciesOf.get(input.id);
    const spec = species && MODELS[species];
    const key = `${avatarKind}:${species ?? 'ghost'}:${lookKeys.get(input.id) ?? ''}:${layoutNow}`;
    const make = () => {
      const look = ghostLookOf(input, index);
      return spec ? new ModelAvatar(spec, look, index) : new Ghost(look, index);
    };
    const url = portrait(input.id, key, make, species && PORTRAIT_HEAD[species]);
    if (url) out[input.id] = url;
    if (groupMakers.length < GROUP_SIZE) {
      groupKeys.push(`${input.id}=${key}`);
      groupMakers.push(make);
    }
  });
  bridge.portraits.emit(out);
  // 모델을 읽는 중이면 빈 사진이 나온다: 아무도 안 찍힌 사람이 있으면 단체 사진도 미룬다(1.5초 뒤 다시 부른다).
  const allShot = groupKeys.every((k) => out[k.slice(0, k.indexOf('='))]);
  const photo = allShot ? groupPortrait(groupKeys.join('|'), groupMakers) : null;
  if (photo) {
    groupRetries = 0;
    bridge.groupPhoto.emit(photo);
  } else if (groupMakers.length > 0 && groupRetries < 8) {
    // 단체 사진용 캐릭터는 새로 만들어 모델을 읽는 중일 수 있다: 1초 뒤 다시 찍는다.
    groupRetries++;
    window.clearTimeout(groupTimer);
    groupTimer = window.setTimeout(sendPortraits, 1000);
  }
}
// 한 번이라도 달라고 했으면(세션 칩·대화창·노트가 얼굴을 쓴다) 캐릭터를 다시 그릴 때마다 새로 찍어 보낸다.
let portraitsWanted = false;
function refreshPortraits(): void {
  portraitsWanted = true;
  groupRetries = 0;
  sendPortraits();
  window.clearTimeout(portraitTimer);
  portraitTimer = window.setTimeout(sendPortraits, 1500);
}
bridge.portraitsWant.on(refreshPortraits);
// 설정의 캐릭터 고르기 그림: 유령 한 장과 쓸 수 있는 동물 종류마다 한 장(방마다 다른 장비 없이).
// 유령 모습일 때는 동물 모델을 아직 안 읽었을 수 있어, 다 찍힐 때까지 1초마다 몇 번 더 찍는다.
let sampleTries = 0;
let sampleTimer = 0;
function sendSamples(): void {
  const out: Record<string, string> = {};
  const look: GhostLook = { body: GHOST_COLORS[0], accent: GHOST_COLORS[0] };
  const ghost = portrait('sample:ghost', 'ghost', () => new Ghost(look, 0));
  if (ghost) out.ghost = ghost;
  let missing = false;
  SPECIES.forEach(([species], index) => {
    const spec = MODELS[species];
    if (!spec || !available.includes(species)) return;
    const url = portrait(`sample:${species}`, species, () => new ModelAvatar(spec, look, index), PORTRAIT_HEAD[species]);
    if (url) out[species] = url;
    else missing = true;
  });
  bridge.samples.emit(out);
  if (missing && sampleTries++ < 8) sampleTimer = window.setTimeout(sendSamples, 1000);
}
bridge.samplesWant.on(() => {
  sampleTries = 0;
  window.clearTimeout(sampleTimer);
  sendSamples();
});
let lastStatuses = '';
const expressionStates = new Map<string, MemberStatus['state']>();
function syncActors(): void {
  const inputs = store.inputs().map((input) => {
    const status = statusOverride.get(input.id);
    return status ? { ...input, status } : input;
  });
  const statuses = inputs.map((input) => `${input.id}:${JSON.stringify(input.status)}:${input.unread ? 1 : 0}`).join('|');
  const statusChanged = statuses !== lastStatuses;
  lastStatuses = statuses;
  sim.setInputs(inputs);
  kinRoots.clear();
  for (const input of inputs) if (input.root) kinRoots.set(input.id, input.root);
  let changed = false;
  for (const id of characters.keys()) {
    if (!inputs.some((input) => input.id === id)) {
      const gone = characters.get(id);
      characters.delete(id);
      expressionStates.delete(id);
      speciesOf.delete(id);
      if (id === grabbed) stopCarry();
      // 합쳐졌으면 받을 세션으로 빨려 들어가고, 아니면 퐁 하고 사라진다(그동안 손이 장면에 남겨 둔다).
      if (gone && !hand.leave(id, gone)) scene.remove(gone.root);
      changed = true;
    }
  }
  inputs.forEach((input, index) => {
    const lookKey = JSON.stringify(lookPreviews.get(input.id) ?? input.look ?? index % GHOST_COLORS.length);
    const old = characters.get(input.id);
    if (old && lookKeys.get(input.id) === lookKey) return;
    if (old) {
      scene.remove(old.root);
      characters.delete(input.id);
      hand.forget(input.id);
    }
    lookKeys.set(input.id, lookKey);
    const character = makeAvatar(input, index);
    character.hit.userData.memberId = input.id;
    character.root.visible = !decor?.active;
    scene.add(character.root);
    characters.set(input.id, character);
    changed = true;
  });
  for (const input of inputs) {
    const character = characters.get(input.id);
    const previousState = expressionStates.get(input.id);
    const state = input.status.state;
    expressionStates.set(input.id, state);
    if (state === 'idle' && previousState && ['starting', 'thinking', 'responding', 'using_tool', 'background'].includes(previousState)) character?.celebrate?.();
    const ratio = contextOverride.get(input.id) ?? input.context;
    if (!character || ratio === null) continue;
    const before = lastContext.get(input.id);
    lastContext.set(input.id, ratio);
    character.setFull?.(fullnessOf(ratio));
    if (before !== undefined && before >= BURP_FROM && before - ratio >= BURP_DROP && character.burp) {
      character.burp();
      const at = character.anchor(new THREE.Vector3());
      at.y -= 0.45;
      hand.puff(at, character.look.accent);
      changed = true;
    }
  }
  // 상태가 바뀌었으면 바로 그린다. 답변 글자만 흘러드는 중이면(이미 자주 그리는 중) 박자를 건드리지 않는다.
  if (statusChanged || changed || activity < Activity.Working) pacer.wake();
  if (changed) {
    overlay.sync(inputs.map((input) => input.id));
    emitSpecies();
    if (portraitsWanted) refreshPortraits();
    collectAOExclusions();
    if (selectedId && !characters.has(selectedId)) select(null, true);
  }
  if (pendingOpen) openPending();
}

// 고른 구성원을 바꾼다. `notify` 면 호스트 화면에도 알린다.
function select(memberId: string | null, notify: boolean): void {
  if (memberId !== null && !characters.has(memberId)) return;
  if (selectedId === memberId) return;
  selectedId = memberId;
  pacer.wake();
  if (notify) bridge.picked.emit(memberId);
  if (notify && window.parent !== window) {
    window.parent.postMessage({ type: 'select', memberId }, '*');
  }
}
bridge.select.on((memberId) => select(memberId, false));
// 지우기 확인 창: 떠 있는 동안 문 앞에 띄워 두고, 「삭제」 를 누르면 문으로 나갈 준비를 한다.
// 창이 닫혔는데(취소) 캐릭터가 아직 있으면 제자리로 돌려보낸다. 지워져서 닫힌 것이면 방이 먼저 내보낸다.
let doorPending: string | null = null;
bridge.removeAsk.on((ask) => {
  if (ask) {
    doorPending = ask.id;
    hand.exit(ask.id, ask.sending);
  } else if (doorPending) {
    const id = doorPending;
    doorPending = null;
    // 화면이 목록을 방보다 먼저 받을 수 있으니, 잠깐 기다렸다가 아직 남아 있으면 돌려보낸다.
    window.setTimeout(() => {
      if (doorPending !== id && characters.has(id)) hand.release(id);
      pacer.wake();
    }, 400);
  }
  pacer.wake();
});
// 합치기 확인 카드: 떠 있는 동안 합칠 세션을 받을 세션 위에 띄우고, 「합치기」 를 누르면 빨려 들어갈 준비를 한다.
bridge.mergeAsk.on((ask) => {
  hand.ask(ask);
  pacer.wake();
});

window.addEventListener('message', (event) => {
  const data: unknown = event.data;
  if (!data || typeof data !== 'object') return;
  const message = data as { type?: unknown; memberId?: unknown };
  if (message.type !== 'select') return;
  if (message.memberId === null || typeof message.memberId === 'string') select(message.memberId, false);
});

// 아이폰 앱에서 알림을 누르면 앱이 postMessage({type:'open', memberId}) 로 그 세션 대화를 열라고 한다.
// 앱을 막 띄운 참이면 아직 구성원을 못 받았으니, 그 세션이 방에 들어오면 연다(syncActors 끝에서 다시 본다).
function openPending(): void {
  const id = pendingOpen;
  if (!id || !characters.has(id)) return;
  pendingOpen = null;
  // 화면(App)이 구성원 목록을 먼저 받게 한 틱 미룬다. 처음 붙을 때 고르는 세션(firstPick)을 덮어쓴다.
  window.setTimeout(() => {
    select(id, false);
    bridge.picked.emit(id);
  }, 0);
}
openPendingNow = openPending;
openPending();

// ---------- 접속 ----------
// 구성원마다 처음에 받아 오는 대화 항목 수. 채팅 화면이 이 기록을 그대로 쓴다.
const HISTORY_LIMIT = 300;
let everConnected = false;
let isConnected = false;
let disconnectedSince = performance.now();
const connection = connect(
  wsUrl,
  (msg) => {
    // 방 배치가 저장됐다(이 화면이든 다른 화면이든). 새로 읽어 저장한 배치로 다시 짓는다.
    if (msg.type === 'room_saved') {
      location.reload();
      return;
    }
    const hello = store.apply(msg);
    bridge.message.emit(msg);
    // 방금 넘긴 일이 있으면, 구성원 상태를 맞춘 뒤 그 사람에게 걸어가게 한다.
    const errands = store.takeErrands();
    if (hello) {
      // 가장 최근 툴 호출 요약을 알려면 기록이 필요하다.
      for (const id of hello) connection.send({ type: 'get_history', member_id: id, limit: HISTORY_LIMIT });
    }
    syncActors();
    for (const errand of errands) sim.startErrand(errand.from, errand.to, errand.result);
    if (errands.length > 0) pacer.wake();
  },
  (connected) => {
    if (connected) {
      everConnected = true;
      pill.hidden = true;
    } else if (isConnected) {
      // 다시 붙으려다 실패할 때마다 시계를 되돌리지 않도록, 붙어 있다가 끊긴 순간만 적는다.
      disconnectedSince = performance.now();
    }
    isConnected = connected;
    bridge.connection.emit(connected);
    pacer.wake();
  },
);
bridge.send = (msg) => connection.send(msg);
bridge.insideSet.on((on) => {
  setInside(on);
  pacer.wake();
});
bridge.inset.on((width) => {
  rightInset = Math.max(0, Math.round(width));
  resize();
  pacer.wake();
}, true);
bridge.preview.on(({ memberId, look }) => {
  if (look) lookPreviews.set(memberId, look);
  else lookPreviews.delete(memberId);
  syncActors();
  pacer.wake();
});

// 방 꾸미기: 꾸미는 동안 캐릭터와 이름표를 숨긴다.
decor = new Decorator({
  scene,
  room,
  canvas,
  camera: () => view.camera,
  viewSize: () => ({ w: viewW, h: viewH }),
  base: baseDef,
  baseName,
  current: sceneDef,
  avatar: avatarKind,
  animalReady,
  mood,
  changed: () => {
    needFresh = true;
    collectAOExclusions();
    pacer.wake();
  },
  setActive: (active) => {
    if (active) {
      select(null, true);
      if (grabbed) hand.release(grabbed);
      stopCarry();
      setHovered(null, null);
    }
    for (const character of characters.values()) character.root.visible = !active;
    if (active) clerk.stop();
    overlayHost.classList.toggle('decorating', active);
    doorAsk.hidden = true;
  },
});

// ---------- 마우스 ----------
const raycaster = new THREE.Raycaster();
const pointerNdc = new THREE.Vector2();
let dragging = false;
let dragMoved = 0;
let lastX = 0;
let lastY = 0;

// 그 점 아래에 있는 사람 전부. 앞에 보이는 사람부터(이름표 먼저, 그다음 몸통).
function pickAll(clientX: number, clientY: number, except: string | null = null): string[] {
  // 꾸미는 동안에는 캐릭터를 숨겨 두니 고르지도 않는다.
  if (decor?.active) return [];
  // 이름표는 몸통보다 위에 그려지므로 먼저 본다(사용자 요청 11-26: 이름표를 눌러도 고른다).
  const found = overlay.tagsAt(clientX, clientY, (id) => id !== except && characters.has(id) && !entering.has(id));
  pointerNdc.set((clientX / viewW) * 2 - 1, -(clientY / viewH) * 2 + 1);
  raycaster.setFromCamera(pointerNdc, view.camera);
  const targets = Array.from(characters.entries(), ([id, character]) => (id === except ? null : character.hit)).filter((hit): hit is THREE.Mesh => hit !== null);
  for (const hit of raycaster.intersectObjects(targets, false)) {
    const id = hit.object.userData.memberId as string;
    if (!found.includes(id)) found.push(id);
  }
  return found;
}

function pick(clientX: number, clientY: number, except: string | null = null): string | null {
  return pickAll(clientX, clientY, except)[0] ?? null;
}

// 겹친 자리를 같은 곳에서 다시 누르면 뒤에 가린 사람으로 넘어간다(사용자 요청 12-08: 겹치면 고르기 힘들다).
// 마우스는 그 자리를 벗어나면, 손가락은 시간이 지나면 처음(맨 앞)부터 다시 고른다.
const CYCLE_SLOP = 14;
const CYCLE_TOUCH_MS = 3000;
let lastTap: { x: number; y: number; id: string; until: number } | null = null;
function pickNext(clientX: number, clientY: number): string | null {
  const all = pickAll(clientX, clientY);
  if (all.length < 2 || lastTap === null) return all[0] ?? null;
  if (performance.now() > lastTap.until || Math.hypot(clientX - lastTap.x, clientY - lastTap.y) > CYCLE_SLOP) return all[0] ?? null;
  const at = all.indexOf(lastTap.id);
  return at < 0 ? (all[0] ?? null) : (all[(at + 1) % all.length] ?? null);
}

// 「시키기」 를 분류하는 동안 출입문 위에 뜨는 「?」(새 세션이면 이 문으로 들어온다).
const doorAsk = document.createElement('div');
doorAsk.className = 'door-ask';
doorAsk.textContent = '?';
doorAsk.hidden = true;
document.getElementById('overlay')?.append(doorAsk);
const doorPointOf = (): THREE.Vector3 | null => (sceneDef.entry ? new THREE.Vector3(sceneDef.entry[0], 2.55, sceneDef.entry[1] - 0.15) : null);
let doorPoint = doorPointOf();
const doorProjected = new THREE.Vector3();
// 출입문 여닫기(사람이 이만큼 가까이 오면 열고, 다 지나간 뒤 이만큼 있다가 닫는다).
let doorAt = sceneDef.entry ?? null;
const DOOR_NEAR = 1.3;
const DOOR_HOLD_SECS = 0.8;
const DOOR_ANGLE = 95 * (Math.PI / 180);
let doorOpen = 0;
let doorHold = 0;
const seenActors = new Set<string>();
const entering = new Set<string>();
let routingNow = false;
bridge.routing.on((on) => {
  routingNow = on;
  pacer.wake();
});
bridge.clerk.on((cue) => {
  // 꾸미는 동안에는 캐릭터를 숨겨 두니 도토도 오지 않는다.
  if (decor?.active && cue.kind === 'start') return;
  // 사람이 확대해 둔 상태가 아니면, 도토가 고르고 건네는 동안 카메라가 따라 다가갔다가 돌아온다.
  if (cue.kind === 'start') clerkCam = view.zoomLevel < 1.05 ? 'ready' : 'off';
  clerk.cue(cue);
  pacer.wake();
});
// 도토가 처음 나올 때 멈칫하지 않게, 구슬 불빛이 켜진 상태의 그리기 프로그램을 뒤에서 미리 만든다.
// 화면이 뜬 뒤 한 번, 방을 바꾼 뒤 한 번, 그리고 「시키기」 칸에 글을 쓰기 시작할 때(그사이 새로 생긴 캐릭터·소품 몫).
let clerkWarmAt = -Infinity;
function warmClerk(): void {
  const now = performance.now();
  if (now - clerkWarmAt < 5000) return;
  clerkWarmAt = now;
  clerk.warm(() => post.precompile());
}
bridge.clerkWarm.on(warmClerk);
let clerkCam: 'off' | 'ready' | 'on' = 'off';
// 도토 머리 위 말풍선.
const clerkSay = document.createElement('div');
clerkSay.className = 'clerk-say';
clerkSay.hidden = true;
const clerkBubble = document.createElement('div');
clerkBubble.className = 'bubble';
clerkSay.append(clerkBubble);
document.getElementById('overlay')?.append(clerkSay);
const clerkAnchor = new THREE.Vector3();
// 말풍선 크기(글이 바뀔 때만 잰다)와, 이름표·다른 말풍선을 피해 올라간 높이.
let clerkBubbleW = 0;
let clerkBubbleH = 0;
let clerkUp = 0;
let clerkFresh = true;
function placeDoorAsk(dt = 0): boolean {
  // 도토가 와 있으면 문 위 「?」 대신 도토가 고른다(도토 모델이 없으면 「?」 만 뜬다).
  doorAsk.hidden = !routingNow || doorPoint === null || clerk.active;
  if (clerkSay.hidden !== !clerk.say) clerkSay.hidden = !clerk.say;
  let moving = false;
  if (clerk.say) {
    if (clerkBubble.textContent !== clerk.say) {
      clerkBubble.textContent = clerk.say;
      clerkBubbleW = clerkBubble.offsetWidth;
      clerkBubbleH = clerkBubble.offsetHeight;
    }
    clerk.anchor(clerkAnchor).project(view.camera);
    const cx = (clerkAnchor.x * 0.5 + 0.5) * viewW;
    const cy = (-clerkAnchor.y * 0.5 + 0.5) * viewH;
    // 세션 이름표·말풍선과 겹치면 그 위로 비킨다(.clerk-say .bubble 은 기준점 10px 위에 앉는다).
    const bottom = cy - 10;
    const want = overlay.liftClear({ left: cx - clerkBubbleW / 2, right: cx + clerkBubbleW / 2, top: bottom - clerkBubbleH, bottom }, clerkUp > 0 ? 8 : 3);
    if (clerkFresh) clerkUp = want;
    else if (Math.abs(want - clerkUp) > 0.5) {
      clerkUp += (want - clerkUp) * (1 - Math.exp(-dt * 14));
      moving = true;
    } else clerkUp = want;
    clerkFresh = false;
    clerkSay.style.transform = `translate(${cx.toFixed(1)}px, ${(cy - clerkUp).toFixed(1)}px)`;
  } else {
    clerkFresh = true;
    clerkUp = 0;
  }
  if (doorAsk.hidden || !doorPoint) return moving;
  doorProjected.copy(doorPoint).project(view.camera);
  const x = (doorProjected.x * 0.5 + 0.5) * viewW;
  const y = (-doorProjected.y * 0.5 + 0.5) * viewH;
  doorAsk.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
  return moving;
}

// 누를 수 있는 물건(화이트보드 등). 캐릭터가 앞에 있으면 캐릭터가 먼저다.
function pickThing(clientX: number, clientY: number): THREE.Object3D | null {
  if (room.clickables.length === 0 || decor?.active) return null;
  pointerNdc.set((clientX / viewW) * 2 - 1, -(clientY / viewH) * 2 + 1);
  raycaster.setFromCamera(pointerNdc, view.camera);
  return raycaster.intersectObjects(room.clickables, false)[0]?.object ?? null;
}
function pickAction(clientX: number, clientY: number): string | null {
  return (pickThing(clientX, clientY)?.userData.action as string | undefined) ?? null;
}

// 마우스를 올린 유령·물건에 테두리를 켠다(바뀔 때만).
let hoverMember: string | null = null;
let hoverThing: THREE.Object3D | null = null;
function setHovered(member: string | null, thing: THREE.Object3D | null): void {
  if (member !== hoverMember) {
    if (hoverMember) characters.get(hoverMember)?.setHover?.(false);
    if (member) characters.get(member)?.setHover?.(true);
    hoverMember = member;
    overlay.setHover(member);
    pacer.wake();
  }
  if (thing !== hoverThing) {
    hoverThing = thing;
    pacer.wake();
  }
}

// 물건이 커지고 튀는 모습: 올리면 조금 커지며 벽에서 살짝 떠오르고, 누르면 한 번 통.
const THING_GROW = 0.12;
const THING_LIFT = 0.12;
function animateThings(dt: number): boolean {
  let moving = false;
  for (const hit of room.clickables) {
    const target = hit.userData.pop as THREE.Object3D | undefined;
    if (!target) continue;
    const want = hit === hoverThing ? 1 : 0;
    let grow = (hit.userData.grow as number | undefined) ?? 0;
    grow += (want - grow) * Math.min(1, dt * 28);
    if (Math.abs(want - grow) < 0.002) grow = want;
    const poke = Math.max(0, ((hit.userData.poke as number | undefined) ?? 0) - dt);
    hit.userData.grow = grow;
    hit.userData.poke = poke;
    const bounce = poke > 0 ? Math.sin((1 - poke / 0.3) * Math.PI) * 0.06 : 0;
    target.scale.setScalar(1 + THING_GROW * grow + bounce);
    target.position.z = THING_LIFT * grow;
    if (poke > 0 || (grow > 0 && grow < 1)) moving = true;
  }
  return moving;
}
const ACTION_TITLE: Record<string, string> = { reports: '보고서 보기' };

// 캐릭터 집어 옮기기: 마우스·펜은 왼쪽 단추로 캐릭터를 눌러 끌면 이름표가 커서를 따라오고,
// 빈 곳에 놓으면 거기 머물고, 다른 캐릭터 위에서 놓으면 그 세션으로 합치자고 화면에 알린다(확인 카드는 화면이 띄운다).
// 출입문에 놓으면 그 세션을 지울까 묻는다(마지막 하나는 지우지 않는다). Esc 는 그만두기.
// 손가락은 한 손가락 끌기가 화면 옮기기라, 캐릭터를 움직이지 않고 길게 누르고 있어야 집힌다.
const CARRY_START = 6;
const LONG_PRESS_MS = 450;
let longPress: number | null = null;
function cancelLongPress(): void {
  if (longPress !== null) window.clearTimeout(longPress);
  longPress = null;
}
// 손가락 이름표는 손가락에 가리지 않게 위로 띄운다.
let carryTagLift = 0;
// 이만큼 움직이기 전까지는 누르기로 친다. 손가락은 누르는 사이에도 조금 미끄러지므로 더 넉넉히 둔다
// (휴대폰에서 캐릭터를 누르면 화면이 끌려가고 누르기가 안 되던 것).
const TAP_SLOP_MOUSE = 4;
const TAP_SLOP_TOUCH = 14;
let tapSlop = TAP_SLOP_MOUSE;
let grabbed: string | null = null;
let carrying = false;
let carryTarget: string | null = null;
// 출입문에 가져다 대고 있다(놓으면 지울까 묻는다).
let carryDoor = false;
// 집었을 때(그리고 마지막으로 맞췄을 때)의 카메라 고개 각.
let carryYaw = 0;
// 든 채로 화면 좌우 끝 이 폭 안에 들어오면 화면을 민다(초당 픽셀).
const CARRY_EDGE = 44;
const CARRY_EDGE_SPEED = 420;
const carryTag = document.createElement('div');
carryTag.className = 'carry-tag';
carryTag.hidden = true;
overlayHost.append(carryTag);
// 운동 맵에서 그 자리에 놓으면 들어갈 기구의 일하는 자리 번호(기억 정리 운동). 운동 맵이 아니거나 기구 가까이가 아니면 null.
const workoutSlot = (at: { x: number; z: number }): number | null => (asRoom(layoutNow) !== null ? sim.workoutAt(at.x, at.z) : null);
const actorName = (id: string): string => views.find((actor) => actor.id === id)?.name ?? '세션';
function moveCarry(clientX: number, clientY: number): void {
  if (grabbed === null) return;
  // 손이 가리키는 곳으로 캐릭터를 끌고 간다. 받을 세션은 들린 몸 바로 아래에 있는 세션, 없으면 커서 아래 세션.
  pointerNdc.set((clientX / viewW) * 2 - 1, -(clientY / viewH) * 2 + 1);
  raycaster.setFromCamera(pointerNdc, view.camera);
  if (view.yaw !== carryYaw) {
    hand.turnGrip(grabbed, view.yaw - carryYaw);
    carryYaw = view.yaw;
  }
  hand.aim(grabbed, raycaster.ray);
  carryTarget = hand.away(grabbed) ? (hand.nearest(grabbed) ?? pick(clientX, clientY, grabbed)) : null;
  const atDoor = carryTarget === null && hand.atDoor(grabbed);
  const last = views.length <= 1;
  carryDoor = atDoor && !last;
  hand.setOver(grabbed, carryTarget);
  hand.setDoorward(grabbed, carryDoor);
  setHovered(carryTarget, null);
  pacer.wake();
  const from = actorName(grabbed ?? '');
  const below = carryTarget === null && !atDoor ? hand.below(grabbed) : null;
  const gym = below ? workoutSlot(below) !== null : false;
  carryTag.textContent = carryTarget
    ? `「${from}」 → 「${actorName(carryTarget)}」로 합치기`
    : gym
      ? sim.canWorkout(grabbed)
        ? `「${from}」 → 기구에 넣어 기억 정리 운동`
        : `「${from}」 지금 일하는 중 · 운동은 끝난 뒤에`
      : atDoor
      ? last
        ? '마지막 세션은 내보낼 수 없어요'
        : `「${from}」 → 문 밖으로 내보내기(세션 삭제)`
      : `「${from}」 옮기는 중 · 다른 세션 위에 놓으면 합치기`;
  carryTag.classList.toggle('on-target', carryTarget !== null);
  carryTag.classList.toggle('on-door', carryDoor);
  carryTag.classList.toggle('on-gym', gym);
  // 이름표는 CSS 로 커서 오른쪽 아래(14px)에 붙는다. 손가락이면 손가락 위 가운데로 올리고, 화면 밖으로 나가지 않게 한다.
  const tagW = carryTag.offsetWidth;
  let tagX = carryTagLift > 0 ? clientX - tagW / 2 - 14 : clientX;
  tagX = Math.max(-6, Math.min(viewW - tagW - 22, tagX));
  carryTag.style.transform = `translate(${tagX.toFixed(0)}px, ${(clientY - carryTagLift).toFixed(0)}px)`;
}
function startCarry(id: string): void {
  carrying = true;
  carryYaw = view.yaw;
  carryTag.hidden = false;
  canvas.classList.add('carrying');
  setHovered(null, null);
  hand.grab(id);
}
function stopCarry(): void {
  cancelLongPress();
  grabbed = null;
  carrying = false;
  carryTarget = null;
  carryDoor = false;
  carryTag.classList.remove('on-door', 'on-gym');
  carryTag.hidden = true;
  canvas.classList.remove('carrying');
}

// 화면에 닿아 있는 손가락들(두 손가락이면 확대·축소).
const touches = new Map<number, { x: number; y: number }>();
let pinchDistance = 0;
// 캐릭터를 든 채 댄 두 번째 손가락. 확대하지 않고 이 손가락으로 화면을 옮긴다(든 것은 그대로 들고 있다).
let carryPan: { id: number; x: number; y: number } | null = null;
const pinchSpan = (): { distance: number; x: number; y: number } => {
  const [a, b] = Array.from(touches.values());
  return { distance: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
};

// 가운데 단추(휠 누르기)로 끌면 화면을 옮긴다. 브라우저의 자동 스크롤이 뜨지 않게 막는다.
// 마우스 왼쪽 단추는 고르기만 하고 화면을 옮기지 않는다(사용자 결정 11-19). 손가락은 한 손가락으로 옮긴다.
// 맥 터치패드는 가운데 단추가 없으니 두 손가락 쓸기로 옮긴다(아래 휠 처리).
let middleDrag = false;
let panning = false;
canvas.addEventListener('mousedown', (event) => {
  if (event.button === 1) event.preventDefault();
});
canvas.addEventListener('auxclick', (event) => {
  if (event.button === 1) event.preventDefault();
});

canvas.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 && event.button !== 1) return;
  middleDrag = event.button === 1;
  panning = middleDrag || event.pointerType !== 'mouse';
  if (middleDrag) {
    event.preventDefault();
    canvas.classList.add('dragging');
  }
  pacer.wake();
  if (event.pointerType === 'touch') {
    touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (touches.size === 2 && carrying && grabbed !== null) {
      carryPan = { id: event.pointerId, x: event.clientX, y: event.clientY };
      // 위에서 이 손가락 몫으로 바꿔 놓은 값을 든 손가락의 것으로 되돌린다(든 손가락은 화면을 옮기지 않는다).
      panning = false;
      canvas.setPointerCapture(event.pointerId);
      return;
    }
    if (touches.size > 2 && carryPan) return;
    if (touches.size === 2) {
      // 두 번째 손가락: 끌기를 멈추고 확대로 바꾼다. 놓았을 때 클릭으로 치지 않게 한다.
      pinchDistance = pinchSpan().distance;
      dragMoved = Infinity;
      // 집어 들고 있었으면 옮기기를 그만두고 제자리로 돌려보낸다.
      if (carrying && grabbed) hand.release(grabbed);
      stopCarry();
      canvas.setPointerCapture(event.pointerId);
      return;
    }
  }
  dragging = true;
  dragMoved = 0;
  tapSlop = event.pointerType === 'touch' ? TAP_SLOP_TOUCH : TAP_SLOP_MOUSE;
  stopCarry();
  if (!panning) grabbed = pick(event.clientX, event.clientY);
  carryTagLift = event.pointerType === 'touch' ? 64 : 0;
  if (event.pointerType === 'touch') {
    // 손가락: 캐릭터 위를 움직이지 않고 길게 누르고 있으면 집는다. 그 전에 움직이면 화면 옮기기다.
    const under = pick(event.clientX, event.clientY);
    if (under) {
      longPress = window.setTimeout(() => {
        longPress = null;
        if (!dragging || touches.size !== 1 || dragMoved > tapSlop || pick(lastX, lastY) !== under) return;
        panning = false;
        grabbed = under;
        dragMoved = Infinity;
        startCarry(under);
        navigator.vibrate?.(12);
        moveCarry(lastX, lastY);
        pacer.wake();
      }, LONG_PRESS_MS);
    }
  }
  lastX = event.clientX;
  lastY = event.clientY;
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener('pointermove', (event) => {
  if (touches.has(event.pointerId)) touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (carryPan && event.pointerId === carryPan.id) {
    clerkCam = 'off';
    view.dragBy(event.clientX - carryPan.x, event.clientY - carryPan.y, viewH);
    carryPan.x = event.clientX;
    carryPan.y = event.clientY;
    pacer.wake();
    return;
  }
  if (touches.size >= 2 && !carryPan) {
    const span = pinchSpan();
    if (pinchDistance > 0 && span.distance > 0) {
      clerkCam = 'off'; // 사람이 카메라를 움직이면 도토 카메라는 손을 뗀다.
      view.zoomBy(span.distance / pinchDistance, (span.x / fitW) * 2 - 1, -(span.y / viewH) * 2 + 1);
      pacer.wake();
    }
    pinchDistance = span.distance;
    return;
  }
  if (dragging) {
    const dx = event.clientX - lastX;
    const dy = event.clientY - lastY;
    lastX = event.clientX;
    lastY = event.clientY;
    dragMoved += Math.abs(dx) + Math.abs(dy);
    if (dragMoved > tapSlop) cancelLongPress();
    if (grabbed !== null && !panning && (carrying || dragMoved > CARRY_START)) {
      if (!carrying) startCarry(grabbed);
      moveCarry(event.clientX, event.clientY);
    } else if (dragMoved > tapSlop && panning) {
      canvas.classList.add('dragging');
      clerkCam = 'off';
      view.dragBy(dx, dy, viewH);
      pacer.wake();
    }
  } else {
    if (lastTap && Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) > CYCLE_SLOP) lastTap = null;
    const member = event.pointerType === 'touch' ? null : pickNext(event.clientX, event.clientY);
    const thing = member === null && event.pointerType !== 'touch' ? pickThing(event.clientX, event.clientY) : null;
    const action = (thing?.userData.action as string | undefined) ?? null;
    setHovered(member, thing);
    canvas.classList.toggle('hover', action !== null || member !== null);
    canvas.title = action ? (ACTION_TITLE[action] ?? '') : '';
  }
});
const endDrag = (event: PointerEvent): void => {
  touches.delete(event.pointerId);
  if (carryPan) {
    const wasPan = event.pointerId === carryPan.id;
    // 화면을 옮기던 손가락을 뗐다: 든 손가락은 그대로 이어 간다. 그 밖의 손가락(셋째)은 무시한다.
    if (wasPan) carryPan = null;
    if (wasPan || !dragging || touches.size > 1) return;
    // 든 손가락을 먼저 뗐다: 아래에서 평소처럼 내려놓는다. 남은 손가락은 아무 일도 하지 않는다.
    carryPan = null;
  } else if (touches.size === 1) {
    // 한 손가락만 남았다: 그 손가락으로 끌기를 이어 가되, 확대하던 것을 클릭으로 치지 않는다.
    const [rest] = touches.values();
    lastX = rest.x;
    lastY = rest.y;
    pinchDistance = 0;
    return;
  }
  cancelLongPress();
  if (!dragging) return;
  dragging = false;
  canvas.classList.remove('dragging');
  if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  if (carrying) {
    // 캐릭터를 옮기던 중이면 클릭으로 치지 않는다. 다른 캐릭터 위에서 놓았을 때만 합치자고 알린다.
    const from = grabbed;
    const into = event.type === 'pointerup' ? carryTarget : null;
    const toDoor = event.type === 'pointerup' && carryDoor;
    stopCarry();
    setHovered(null, null);
    // 다른 세션 위에 놓았으면 확인 카드가 뜨는 동안 그 위에 띄워 두고, 아니면 놓은 곳 바로 아래에 내려앉아
    // 그 자리에 머문다(하던 일이 바뀌어 다른 곳으로 갈 때까지). 손을 뗀 것이 아니라 끌기가 끊겼으면 제자리로.
    if (from && into) {
      hand.park(from, into);
      bridge.mergeDrop.emit({ from, into });
    } else if (from && toDoor) {
      // 출입문에 놓았다: 지울까 묻는 동안 문 앞에 띄워 둔다.
      hand.parkDoor(from);
      doorPending = from;
      bridge.removeDrop.emit(from);
    } else if (from) {
      const below = event.type === 'pointerup' ? hand.below(from) : null;
      const slot = below ? workoutSlot(below) : null;
      if (slot !== null && sim.startWorkout(from, slot)) {
        // 운동 맵의 기구에 넣었다: 그 기구에 내려앉아 기억 정리 운동을 시작한다(workout.ts).
        connection.send({ type: 'send_message', member_id: from, text: WORKOUT_PROMPT, new_task: true });
        hand.release(from, sim.deskSpot(slot));
      } else {
        if (below) sim.place(from, below.x, below.z);
        hand.release(from, below);
      }
    }
    pacer.wake();
    middleDrag = false;
    panning = false;
    return;
  }
  grabbed = null;
  // 거의 움직이지 않았으면 클릭이다.
  // 왼쪽 단추로 거의 움직이지 않았으면 클릭이다. 가운데 단추는 옮기기만 한다.
  if (event.type === 'pointerup' && dragMoved <= tapSlop && !middleDrag) {
    const picked = pickNext(event.clientX, event.clientY);
    const action = picked === null ? pickAction(event.clientX, event.clientY) : null;
    if (action) {
      const thing = pickThing(event.clientX, event.clientY);
      if (thing) thing.userData.poke = 0.3;
      bridge.roomAction.emit(action);
    } else if (picked) {
      // 빈 곳을 누르면 아무 일도 없다(사용자 결정 11-19: 대화 판을 닫지 않고, 고른 사람도 그대로).
      characters.get(picked)?.poke?.();
      // 이미 고른 사람을 다시 누르면(대화를 접어 둔 경우) 선택은 그대로 두고 대화만 다시 열게 알린다.
      if (picked === selectedId) bridge.picked.emit(picked);
      else select(picked, true);
      const touch = event.pointerType === 'touch';
      lastTap = { x: event.clientX, y: event.clientY, id: picked, until: touch ? performance.now() + CYCLE_TOUCH_MS : Infinity };
      // 마우스가 그대로 있어도, 다시 누르면 골라질 사람을 바로 보여 준다.
      if (!touch) setHovered(pickNext(event.clientX, event.clientY), null);
    }
  }
  middleDrag = false;
  panning = false;
};
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointerleave', () => setHovered(null, null));
canvas.addEventListener('pointercancel', endDrag);
// 휠 신호는 마우스 휠과 터치패드가 섞여 온다(사용자 결정 11-19: 맥 터치패드 대응).
//   마우스 휠: 확대·축소(지금까지처럼).
//   터치패드 두 손가락 쓸기: 화면 옮기기.
//   터치패드 핀치(브라우저가 ctrlKey 를 붙여 보냄): 확대·축소.
// 브라우저는 어느 장치인지 알려 주지 않으므로, 한 번의 동작(신호 사이가 300ms 넘게 벌어지기 전까지)의
// 첫 신호로 판정하고 그 동작이 끝날 때까지 유지한다(터치패드 관성으로 값이 커져도 확대로 바뀌지 않게).
// 마우스로 보는 첫 신호: 줄·쪽 단위, 또는 가로 움직임 없이 한 칸이 크거나(윈도우 100·120 등)
// 맥 크롬 마우스 휠 단위(4.000244140625)의 배수. 나머지(가로가 있거나 작은 소수)는 터치패드.
const MAC_WHEEL_STEP = 4.000244140625;
let wheelIsPad = false;
let wheelAt = -Infinity;
// 사파리 gesture 신호(아래)의 마지막 시각과 직전 배율.
let gestureAt = -Infinity;
let gestureScale = 1;
function judgeWheel(event: WheelEvent): boolean {
  const now = performance.now();
  if (now - wheelAt > 300) {
    const y = Math.abs(event.deltaY);
    const mouse =
      event.deltaMode !== 0 || (event.deltaX === 0 && (y >= 50 || (y > 0 && y % MAC_WHEEL_STEP === 0)));
    wheelIsPad = !mouse;
  }
  wheelAt = now;
  return wheelIsPad;
}
canvas.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    const nx = (event.clientX / fitW) * 2 - 1;
    const ny = -(event.clientY / viewH) * 2 + 1;
    if (event.ctrlKey) {
      // 핀치(또는 Ctrl+휠). 값이 작게 오므로 더 크게 반응시킨다. 판정 시계는 건드리지 않는다.
      // 사파리가 gesture 신호도 같이 보내는 중이면 두 번 확대되지 않게 이쪽은 넘긴다.
      if (performance.now() - gestureAt < 200) return;
      const delta = event.deltaMode === 1 ? event.deltaY * 30 : event.deltaY;
      clerkCam = 'off';
      view.zoomBy(Math.exp(-delta * 0.01), nx, ny);
    } else if (judgeWheel(event)) {
      // 손가락이 움직인 쪽으로 방이 따라온다(끌기와 같은 방향).
      clerkCam = 'off';
      view.dragBy(-event.deltaX, -event.deltaY, viewH);
    } else {
      const delta = event.deltaMode === 1 ? event.deltaY * 30 : event.deltaY;
      clerkCam = 'off';
      view.zoomBy(Math.exp(-delta * 0.0014), nx, ny);
    }
    pacer.wake();
  },
  { passive: false },
);
// 사파리는 핀치를 휠이 아니라 자체 gesture 신호로 보낸다. 막지 않으면 페이지 전체가 확대된다.
interface SafariGesture extends UIEvent {
  scale: number;
  clientX: number;
  clientY: number;
}
canvas.addEventListener('gesturestart', (event) => {
  event.preventDefault();
  gestureScale = 1;
  gestureAt = performance.now();
});
canvas.addEventListener('gesturechange', (event) => {
  event.preventDefault();
  gestureAt = performance.now();
  const gesture = event as SafariGesture;
  if (!(gesture.scale > 0)) return;
  clerkCam = 'off';
  view.zoomBy(gesture.scale / gestureScale, (gesture.clientX / fitW) * 2 - 1, -(gesture.clientY / viewH) * 2 + 1);
  gestureScale = gesture.scale;
  pacer.wake();
});
canvas.addEventListener('gestureend', (event) => event.preventDefault());

// ---------- 그리기 ----------
const anchor = new THREE.Vector3();
const frameTimes: number[] = [];
let elapsed = 0;
let drawCalls = 0;
let triangles = 0;
// 잔잔한 프레임에서 그림자와 구석 그늘을 다시 계산한 뒤 지난 프레임 수.
let sinceFresh = 0;
// 이어서 그린(바쁜) 프레임 수. 화질 조절기가 몇 프레임에 한 번씩 시간을 재는 데 쓴다.
let busyFrames = 0;
// 직전 프레임이 필요로 한 활동 수준.
let activity: Activity = Activity.Full;
// 그 수준이 필요했던 까닭(검사용).
let reason = '';
// GPU 가 한 프레임에 쓴 시간을 재는 확장. 없으면 프레임 간격으로 대신한다.
const gl = renderer.getContext() as WebGL2RenderingContext;
const timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2') as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
let timing = false;
let timing0: WebGLQuery | null = null;
let waiting: { query: WebGLQuery; cpuMs: number } | null = null;
let fastestInterval = Infinity;
const alwaysFull = fx.includes('nopace');
renderer.shadowMap.autoUpdate = false;

// 한 프레임 몫의 일: 시뮬레이션, 캐릭터, 그리기, 표지. 다음에 필요한 활동 수준을 돌려준다.
function step(dt: number, now: number, measure = false): Activity {
  const startedAt = performance.now();
  elapsed += dt;
  // 지난번에 잰 GPU 시간이 나왔으면 화질 조절기에 넘긴다(결과는 몇 프레임 뒤에야 나온다).
  if (waiting && timerExt) {
    if (gl.getQueryParameter(waiting.query, gl.QUERY_RESULT_AVAILABLE)) {
      const disjoint = gl.getParameter(timerExt.GPU_DISJOINT_EXT) as boolean;
      const gpuMs = (gl.getQueryParameter(waiting.query, gl.QUERY_RESULT) as number) / 1e6;
      gl.deleteQuery(waiting.query);
      // 화면에 내보내는 데 걸리는 시간은 CPU 쪽과 GPU 쪽 가운데 느린 쪽이 정한다.
      if (!disjoint) governor.sample(Math.max(waiting.cpuMs, gpuMs), now);
      waiting = null;
    }
  } else if (timerExt && !measure && busyFrames > 2 && busyFrames % 8 === 0) {
    timing0 = gl.createQuery();
    if (timing0) {
      gl.beginQuery(timerExt.TIME_ELAPSED_EXT, timing0);
      timing = true;
    }
  }
  let need: Activity = Activity.Still;
  const raise = (level: Activity, why: string): void => {
    if (level > need) {
      need = level;
      reason = why;
    }
  };

  // 시각: 고정값이 바뀌면 그쪽으로 부드럽게 넘어간다(가까운 방향으로 돈다).
  const targetHours = forcedHours ?? clockHours();
  let gap = targetHours - shownHours;
  if (gap > 12) gap -= 24;
  if (gap < -12) gap += 24;
  const settled = Math.abs(gap) < 0.002;
  shownHours = (((settled ? targetHours : shownHours + gap * (1 - Math.exp(-dt * 3))) % 24) + 24) % 24;
  // 시계를 따라 천천히 흐르는 것은 바쁜 일이 아니다. 시각을 건너뛸 때만 매 프레임 그린다.
  if (!settled && Math.abs(gap) > 0.02) raise(Activity.Full, '시각 넘어가기');
  refreshMood();

  sim.tick(dt);
  views = sim.views();
  // 출입문: 누가 문 앞에 있으면 열고, 다 지나가면 잠시 뒤 닫는다.
  // 문으로 새로 들어오는 구성원은 문이 반쯤 열릴 때까지 숨겨 둔다(닫힌 문 앞에 불쑥 나타나지 않게).
  if (doorAt) {
    let near = false;
    for (const actor of views) {
      const d = Math.hypot(actor.x - doorAt[0], actor.z - doorAt[1]);
      if (!seenActors.has(actor.id)) {
        seenActors.add(actor.id);
        if (d < 0.3) entering.add(actor.id);
      }
      if (d < DOOR_NEAR) near = true;
    }
    // 문 앞에서 지울지 기다리거나 문으로 나가는 캐릭터가 있으면 열어 둔다.
    if (hand.doorBusy()) near = true;
    const dodo = clerk.position();
    if (dodo && Math.hypot(dodo[0] - doorAt[0], dodo[1] - doorAt[1]) < DOOR_NEAR) near = true;
    if (near) doorHold = DOOR_HOLD_SECS;
    else doorHold = Math.max(0, doorHold - dt);
    const target = doorHold > 0 ? 1 : 0;
    if (doorOpen !== target) {
      // 열 때는 빠르게, 닫을 때는 천천히.
      const speed = target > doorOpen ? 3.2 : 1.1;
      doorOpen = target > doorOpen ? Math.min(target, doorOpen + dt * speed) : Math.max(target, doorOpen - dt * speed);
      const eased = doorOpen * doorOpen * (3 - 2 * doorOpen);
      for (const hinge of room.fixtures.doors) hinge.rotation.y = -DOOR_ANGLE * eased;
      raise(Activity.Full, '문 열고 닫기');
    }
    for (const id of entering) {
      const character = characters.get(id);
      if (!character) continue;
      const show = doorOpen > 0.5;
      character.root.visible = show && !decor?.active;
      if (show) entering.delete(id);
    }
  }
  if (sim.busy) raise(Activity.Full, '걷기');
  const screenModes = new Map<number, 'type' | 'think'>();
  let lounging = false;
  for (const actor of views) {
    const character = characters.get(actor.id);
    if (!character) continue;
    // 수영장 물 안에 있으면 몸이 물에 잠기고, 걷는 대신 헤엄쳐 간다.
    // 출발대에서 뛰어드는 동안은 공중이다(물에 닿은 뒤 가라앉는다).
    const wet = poolRect !== null && !actor.seat && actor.animation !== 'swimStart' && actor.x > poolRect[0] && actor.x < poolRect[2] && actor.z > poolRect[1] && actor.z < poolRect[3];
    const input = {
      x: actor.x,
      z: actor.z,
      facing: actor.facing,
      animation: wet && actor.animation === 'walk' ? ('swim' as const) : actor.animation,
      // 온수탕 자리에 앉으면 물에 잠긴다(수영장 물과 같은 가라앉기).
      water: wet || actor.seat?.soak ? 1 : 0,
      seat: actor.seat,
      selected: actor.id === selectedId,
      cameraDir: view.side,
    };
    character.update(dt, elapsed, input);
    if (poolRect !== null) splash.track(actor.id, character.root.position.x, character.root.position.z, wet, input.animation, dt);
    if (pads.length > 0) character.root.position.y += padLift(character.root.position.x, character.root.position.z);
    // 손에 들려 있으면 스스로 잡은 자리를 손이 덮어쓴다.
    hand.apply(actor.id, character, input, dt);
    // 살아 있는 사람은 늘 숨을 쉰다. 타자는 조금 더 자주, 걷거나 자세를 바꿀 때는 매 프레임.
    raise(character.busy || EXERCISES.has(actor.animation) ? Activity.Full : actor.animation === 'type' ? Activity.Working : Activity.Ambient, character.busy ? `${character.busyWhy}(${actor.name})` : actor.animation);
    // 책상에 앉아 일하는 동안만 그 책상의 화면이 켜진다.
    if (actor.screen !== null && actor.atDesk && actor.animation !== 'idle' && actor.animation !== 'sleep' && actor.animation !== 'walk') {
      screenModes.set(actor.screen, actor.animation === 'type' ? 'type' : 'think');
    }
    if (actor.lounging) lounging = true;
  }
  // 복제 묶음 점선: 그 묶음의 누구든 골랐거나 가리키면 진하게.
  const kinLinks: KinLink[] = [];
  if (!decor?.active) {
    const rootOf = (id: string | null): string | null => (id === null ? null : (kinRoots.get(id) ?? id));
    const lit = [rootOf(selectedId), rootOf(hoverMember)];
    for (const [id, rootId] of kinRoots) {
      const fork = characters.get(id);
      const root = characters.get(rootId);
      if (!fork || !root || entering.has(id) || entering.has(rootId) || !fork.root.visible || !root.root.visible) continue;
      kinLinks.push({
        id,
        from: [root.root.position.x, root.root.position.z],
        to: [fork.root.position.x, fork.root.position.z],
        color: root.look.accent,
        strong: lit.includes(rootId),
      });
    }
  }
  if (kinLines.update(kinLinks, dt)) raise(Activity.Full, '복제 묶음 잇기');
  if (hand.tick(dt, elapsed)) raise(Activity.Full, '들어 옮기기');
  if (clerk.tick(dt, elapsed)) raise(Activity.Full, '도토');
  if (clerkCam !== 'off') {
    const focus = clerk.focusPoint();
    if (focus) {
      view.focus(focus, focus.zoom);
      clerkCam = 'on';
    } else if (clerkCam === 'on') {
      view.focus(null);
      clerkCam = clerk.active ? 'ready' : 'off';
    }
    if (!clerk.active && clerkCam === 'ready') clerkCam = 'off';
  }
  if (poolRect !== null) {
    splash.setNight(mood.night);
    if (splash.tick(dt)) raise(Activity.Full, '물보라');
  }
  for (const bar of liftBars) {
    let held = false;
    for (const actor of views) {
      const character = characters.get(actor.id);
      if (!character?.holding) continue;
      // 몸이 실제로 놓인 자리로 잰다(벤치에 누우면 서 있던 자리에서 떨어져 있다).
      const at = character.root.position;
      if (Math.hypot(at.x - bar.x, at.z - bar.z) < 1.1) held = true;
    }
    bar.obj.visible = !held;
  }
  for (const item of gymProps) {
    let drive = 0;
    for (const actor of views) {
      const gym = characters.get(actor.id)?.gym;
      if (!gym) continue;
      const at = characters.get(actor.id)!.root.position;
      if (Math.hypot(at.x - item.x, at.z - item.z) < 0.95) drive = Math.max(drive, item.prop.kind === 'treadmill' ? gym.run : gym.hit);
    }
    if (item.prop.update(dt, drive)) raise(Activity.Full, '기구');
  }
  room.fixtures.screens.forEach((screen, slot) => screen?.setMode(screenModes.get(slot) ?? 'off'));
  // 거실에서 누가 깨어 쉬고 있으면 TV 가 켜진다.
  room.fixtures.flags.tv = lounging;
  for (const screen of room.fixtures.screens) {
    if (!screen) continue;
    screen.tick(dt, mood.night);
    if (screen.busy) raise(Activity.Full, '화면 켜고 끄기');
  }
  // 고양이와 벽시계.
  if (room.fixtures.tickers.length > 0) raise(Activity.Ambient, '고양이와 시계');
  if (animateThings(dt)) raise(Activity.Full, '물건 커지기');
  room.tick(elapsed, dt);
  if (decor?.active) {
    decor.tick(elapsed, dt);
    raise(Activity.Ambient, '꾸미기');
  }
  // 캐릭터를 든 채 화면 좌우 끝에 대면 그쪽으로 화면을 민다(좁은 화면에서도 문이나 다른 세션까지 한 번에 옮긴다).
  if (carrying && grabbed !== null) {
    const push = lastX < CARRY_EDGE ? 1 : lastX > fitW - CARRY_EDGE ? -1 : 0;
    if (push !== 0) {
      view.dragBy(push * CARRY_EDGE_SPEED * dt, 0, viewH);
      raise(Activity.Full, '옮기며 화면 밀기');
    }
  }
  if (view.update(dt)) {
    raise(Activity.Full, '카메라');
    // 손가락은 그대로인데 화면이 움직였다: 든 캐릭터를 손가락 아래로 다시 맞춘다.
    if (carrying && grabbed !== null) moveCarry(lastX, lastY);
  }

  // 잔잔한 프레임에서는 그림자와 구석 그늘을 지난 것 그대로 쓴다(숨쉬기 정도로는 달라 보이지 않는다).
  // 바쁜 프레임과, 잔잔할 때도 1초에 한 번쯤은 새로 계산한다.
  // 바쁜 프레임이 이어질 때 그림자는 두 프레임에 한 번만 새로 그린다(장면을 빛마다 다시 그리는 값이다. `?fx=fullshadow` 면 매 프레임).
  const calm = activity <= Activity.Ambient && need <= Activity.Ambient && !measure;
  sinceFresh = calm ? sinceFresh + 1 : 0;
  const fresh = !calm || needFresh || sinceFresh >= 12;
  if (fresh) {
    shadowTurn = calm || needFresh || fullShadow ? 0 : (shadowTurn + 1) % 2;
    sinceFresh = 0;
    needFresh = false;
    if (shadowTurn === 0) renderer.shadowMap.needsUpdate = true;
  }
  drawCalls = renderer.info.render.calls;
  triangles = renderer.info.render.triangles;
  renderer.info.reset();
  post.render(dt, !fresh);
  if (loader) {
    const done = performance.now();
    lightFrames = !assetsBusy && done - startedAt < LOADER_LIGHT_MS ? lightFrames + 1 : 0;
    idleFrames = assetsBusy ? 0 : idleFrames + 1;
    if (lightFrames >= LOADER_FRAMES || idleFrames >= LOADER_IDLE_FRAMES || done - bootAt > LOADER_MAX_MS) {
      hideLoader();
      window.setTimeout(warmClerk, 1500);
    }
  }
  reportTitleColor(elapsed);

  for (const actor of views) {
    const character = characters.get(actor.id);
    if (!character || entering.has(actor.id)) continue;
    character.anchor(anchor).project(view.camera);
    const x = (anchor.x * 0.5 + 0.5) * viewW;
    const y = (-anchor.y * 0.5 + 0.5) * viewH;
    const accent = `#${character.look.accent.toString(16).padStart(6, '0')}`;
    overlay.update(actor.id, x, y, actor.name, accent, actor.id === selectedId, actor.bubble);
  }
  if (overlay.layout(dt, fitW)) raise(Activity.Full, '말풍선 자리 잡기');
  if (placeDoorAsk(dt)) raise(Activity.Full, '도토 말풍선 자리 잡기');

  // 잠깐 끊긴 것은 알리지 않고, 계속 끊겨 있을 때만 작은 알림을 띄운다.
  if (!isConnected) {
    const quiet = now - disconnectedSince < (everConnected ? 1200 : 2500);
    pill.hidden = quiet;
    if (quiet) raise(Activity.Working, '접속 기다리기');
  }

  // 화질 조절: 이어서 그리는 동안 몇 프레임에 한 번씩 이 프레임에 든 시간을 잰다.
  const continuous = need >= Activity.Working && activity >= Activity.Working && !measure;
  busyFrames = continuous ? busyFrames + 1 : 0;
  if (timing && timerExt) {
    gl.endQuery(timerExt.TIME_ELAPSED_EXT);
    timing = false;
    waiting = { query: timing0 as WebGLQuery, cpuMs: performance.now() - startedAt };
  } else if (!timerExt && continuous && busyFrames > 2) {
    // GPU 시간을 잴 수 없는 환경: 프레임 간격으로 대신한다. 화면 주사율이 낮은 경우를 속도 부족으로
    // 오해하지 않도록, 지금까지 본 가장 짧은 간격을 기준으로 삼아 그보다 뚜렷이 느릴 때만 넘친 것으로 친다.
    const interval = dt * 1000;
    fastestInterval = Math.min(fastestInterval, interval);
    if (busyFrames % 10 === 0 && activity === Activity.Full) governor.sample(interval > fastestInterval * 1.35 ? interval : Math.min(interval, 16), now);
  }
  activity = need;
  return alwaysFull ? Activity.Full : need;
}

// ---------- 방 바꾸기 ----------
// 페이지를 새로 열지 않고 방만 다시 짓는다. 접속·대화 화면·구성원 목록은 그대로 두고,
// 방·길 찾기·자리와 방마다 다른 소품(수모·땀 밴드·초크백) 때문에 캐릭터만 새로 만든다.
function disposeTree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    mesh.geometry?.dispose();
    const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const mat of mats) mat.dispose();
  });
}
function buildStage(next: RoomName): void {
  // 하던 일을 놓는다.
  if (grabbed) hand.release(grabbed);
  stopCarry();
  setHovered(null, null);
  for (const [id, character] of characters) {
    scene.remove(character.root);
    hand.forget(id);
  }
  characters.clear();
  lookKeys.clear();
  speciesOf.clear();
  scene.remove(room.group);
  disposeTree(room.group);

  layoutNow = next;
  sceneDef = LAYOUTS[next];
  room = buildRoom(sceneDef);
  room.setShadowDetail(shadowDetail);
  poolRect = sceneDef.room.pool?.rect ?? null;
  splash.clear();
  pads = sceneDef.room.pads ?? [];
  scene.add(room.group);
  collectLiftBars();
  view.setBounds(room.bounds, room.face);
  room.setInside(view.isInside);
  hand.setBounds(room.bounds);
  placeHandDoor();
  sim = makeSim();
  clerk.setRoom(clerkNav(), clerkDoor());
  doorPoint = doorPointOf();
  doorAt = sceneDef.entry ?? null;
  doorOpen = 0;
  doorHold = 0;
  seenActors.clear();
  entering.clear();
  if (doorPoint === null) doorAsk.hidden = true;
  lastStatuses = '';
  syncActors();
  collectAOExclusions();
  refreshMood(true);
  resize();
  view.update(0, true);
  // 방이 바뀌면 재질이 모두 새것이다. 도토 맞을 준비를 다시 한다.
  clerkWarmAt = -Infinity;
  window.setTimeout(warmClerk, 1500);
  bridge.room.emit(next);
}
let swapping = false;
function swapRoom(next: RoomName, repaint = false): boolean {
  // 버튼으로 고르는 방끼리만 그 자리에서 바꾼다. 사무실(꾸미기)이나 확인용 배치에서는 페이지를 새로 연다.
  if (asRoom(layoutNow) === null || decor?.active) return false;
  if ((next === layoutNow && !repaint) || swapping) return true;
  swapping = true;
  // 잠깐 흐려졌다가 새 방으로 밝아진다(방이 뚝 바뀌어 보이지 않게).
  document.body.classList.add('swapping');
  window.setTimeout(() => {
    try {
      buildStage(next);
    } finally {
      swapping = false;
      pacer.wake();
      requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.remove('swapping')));
    }
  }, 140);
  return true;
}
setRoomSwapper(swapRoom);
// 수영장 색을 바꾸면 같은 방을 새로 짓는다.
setRoomRepainter(() => {
  const now = asRoom(layoutNow);
  return now !== null && swapRoom(now, true);
});
const startRoom = asRoom(layoutNow);
if (startRoom) bridge.room.emit(startRoom);

// ---------- 시작할 때 화질 맞추기 ----------
// 이 기계에서 프레임 하나에 드는 시간을 재서, 초당 60프레임 예산에 들어올 때까지 화질 단계를 내린다.
// 한 번 정하면 그대로 둔다. 쓰는 도중에 화질이 오르내리면 화면이 튀어 보인다.
const FRAME_BUDGET_MS = 13;
let calibrated = Boolean(pinned) || fx.includes('nogov');
let calibration: { level: number; costs: number[] } | null = null;
function frameCost(frames: number): number {
  const pixel = new Uint8Array(4);
  const started = performance.now();
  for (let i = 0; i < frames; i++) step(1 / 60, performance.now(), true);
  // GPU 가 다 끝낼 때까지 기다려야 실제로 든 시간이 나온다.
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  return (performance.now() - started) / frames;
}
function calibrate(): void {
  calibrated = true;
  frameCost(3);
  const costs = [frameCost(8)];
  let level = governor.current;
  while (level < qualitySteps.length && costs[costs.length - 1] > FRAME_BUDGET_MS) {
    governor.pin(++level);
    // 화질을 바꾼 직후의 프레임은 셰이더를 다시 짜느라 느리므로 버린다.
    frameCost(3);
    costs.push(frameCost(8));
  }
  calibration = { level, costs: costs.map((ms) => Math.round(ms * 10) / 10) };
  needFresh = true;
}

const pacer = new Pacer((dt, now, sincePause) => {
  frameTimes.push(dt * 1000);
  if (frameTimes.length > 600) frameTimes.shift();
  // 구성원이 다 나타난 뒤에(없으면 몇 초 뒤에) 한 번 잰다.
  if (!calibrated && (views.length > 0 ? pacer.stats().rendered > 20 : elapsed > 4)) calibrate();
  if (sincePause > 1) {
    // 쉬는 동안 밀린 일을 화면 없이 따라잡는다(걸어가던 사람은 도착해 있어야 한다).
    for (let i = 0; i < Math.min(120, Math.ceil(sincePause / 0.25)); i++) sim.tick(0.25);
    needFresh = true;
  }
  return step(dt / slowMotion, now);
});
pacer.start();
onViewSize(() => {
  resize();
  pacer.wake();
});

// ---------- 창 제목 줄 ----------
// 앱 창 안에서 돌 때, 그려진 화면 맨 윗줄의 색을 호스트에 알려 제목 줄을 같은 색으로 맞추게 한다.
// 낮밤에 따라 천천히 바뀌므로 가끔만 읽는다(화소를 읽는 일은 그리기를 잠깐 멈춰 세운다).
const hostIpc = (window as unknown as { ipc?: { postMessage(body: string): void } }).ipc;
const titlePixel = new Uint8Array(4);
let titleColorAt = -10;
let titleColorSent = '';
function reportTitleColor(now: number): void {
  if (!hostIpc || now - titleColorAt < 2) return;
  titleColorAt = now;
  const gl = renderer.getContext();
  gl.readPixels(Math.floor(gl.drawingBufferWidth * 0.4), gl.drawingBufferHeight - 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, titlePixel);
  const color = `#${[titlePixel[0], titlePixel[1], titlePixel[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  if (color === titleColorSent || color === '#000000') return;
  titleColorSent = color;
  hostIpc.postMessage(JSON.stringify({ type: 'title_color', color }));
}

// ---------- 쉬기 ----------
// 페이지가 가려졌거나 호스트가 쉬라고 하면 아무것도 그리지 않는다.
// WebView2 는 호스트 창을 최소화해도 「숨김」을 알려 주지 않을 수 있어서, 호스트가 직접 부를 수 있는 창구를 둔다.
let hostActive = true;
let coveredByUi = false;
function applyActive(): void {
  const visible = hostActive && !document.hidden;
  // 화면이 방을 덮었을 때는 방만 쉰다. 화면의 움직임(판이 뜨는 것)은 멈추지 않는다.
  document.body.classList.toggle('paused', !visible);
  pacer.setActive(visible && !coveredByUi);
}
document.addEventListener('visibilitychange', applyActive);
bridge.covered.on((covered) => {
  coveredByUi = covered;
  applyActive();
}, true);
(window as unknown as { __nhSetActive: (active: boolean) => void }).__nhSetActive = (active) => {
  hostActive = Boolean(active);
  applyActive();
};
window.addEventListener('message', (event) => {
  const data: unknown = event.data;
  if (!data || typeof data !== 'object') return;
  const message = data as { type?: unknown; active?: unknown };
  if (message.type === 'active' && typeof message.active === 'boolean') {
    hostActive = message.active;
    applyActive();
  }
});
applyActive();

// ---------- 호스트와 자동 검사용 창구 ----------
interface WorldDebug {
  setContext(memberId: string, ratio: number | null): void;
  // 시험용: 상태 덮어쓰기, 생김새 미리 보기, 한 식구를 다른 식구에게 걸어가게 하기.
  setStatus(memberId: string, status: MemberStatus | null): void;
  preview(memberId: string, look: WireLook | null): void;
  errand(fromId: string, toId: string): void;
  // 시험용: 도토의 지금 상태.
  clerk(): ReturnType<Clerk['debug']>;
  glb(memberId: string, url: string, scale?: number, turn?: number, dx?: number, dz?: number): void;
  // 시험용: 아바타의 들기·번쩍임 같은 동작을 직접 부른다.
  avatar(memberId: string): Avatar | undefined;
  act(memberId: string, what: 'carry' | 'bump' | 'flash' | 'poke' | 'hover' | 'burp', arg?: string | number | boolean | null): void;
  setTime(hours: number | null, instant?: boolean): void;
  select(memberId: string | null): void;
  focus(memberId: string | null, zoom?: number): void;
  perf(): { frames: number; avgMs: number; fps: number; worstMs: number };
  bench(frames: number): number;
  benchEach(frames: number): number[];
  probe(memberId: string): { root: number[]; head: number[]; camera: number[]; animation: string } | null;
  stats(): { rendered: number; activity: number; reason: string; active: boolean; quality: number; qualitySteps: string[]; governor: Array<{ at: number; level: number; step: string; direction: string; medianMs: number }>; calibration: { level: number; costs: number[] } | null };
  resetPerf(): void;
  members(): Array<{ id: string; name: string; animation: string; x: number; z: number; facing: number; bubble: string | null }>;
  // 기억 정리 운동을 받는 기구 자리(자동 검사가 기구에 끌어다 놓을 때 쓴다).
  equipment(): Array<{ slot: number; name: string; x: number; z: number; lap: number; facing: number }>;
  rendererInfo(): { gpu: string; calls: number; triangles: number };
  // 방 바닥 위 한 점이 화면의 어디에 그려지는가(자동 검사가 가구를 끌 때 쓴다).
  screenOf(x: number, z: number, y?: number): { x: number; y: number };
}

const debug: WorldDebug = {
  setTime(hours, instant = false) {
    setForcedHours(hours);
    if (instant) {
      shownHours = forcedHours ?? clockHours();
      refreshMood(true);
    }
  },
  select(memberId) {
    select(memberId, false);
  },
  focus(memberId, zoom = 2.4) {
    const actor = memberId ? views.find((v) => v.id === memberId) : undefined;
    if (!actor) {
      view.focus(null);
      return;
    }
    const spot = actor.seat ?? actor;
    view.focus({ x: spot.x, z: spot.z }, zoom);
  },
  perf() {
    const frames = frameTimes.length;
    const sum = frameTimes.reduce((a, b) => a + b, 0);
    const avgMs = frames ? sum / frames : 0;
    return { frames, avgMs, fps: avgMs ? 1000 / avgMs : 0, worstMs: frames ? Math.max(...frameTimes) : 0 };
  },
  // 화면 주사율과 상관없이 프레임 하나를 만드는 데 드는 시간(ms)을 잰다:
  // 연달아 그린 뒤 GPU 가 다 끝낼 때까지 기다린다.
  bench(frames) {
    const pixel = new Uint8Array(4);
    const started = performance.now();
    for (let i = 0; i < frames; i++) step(1 / 60, performance.now(), true);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    return (performance.now() - started) / frames;
  },
  stats() {
    return { ...pacer.stats(), reason, quality: governor.current, qualitySteps: governor.stepNames, governor: governor.events.slice(), calibration };
  },
  // 프레임마다 GPU 가 끝날 때까지 기다려, 프레임 하나하나에 든 시간(ms)을 돌려준다.
  benchEach(frames) {
    const gl = renderer.getContext();
    const pixel = new Uint8Array(4);
    const out: number[] = [];
    for (let i = 0; i < frames; i++) {
      const started = performance.now();
      step(1 / 60, started);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      out.push(performance.now() - started);
    }
    return out;
  },
  // 한 구성원의 지금 위치(방 좌표), 머리 위 기준점의 화면 좌표(픽셀), 카메라 상태. 떨림을 잴 때 쓴다.
  probe(memberId) {
    const character = characters.get(memberId);
    const actor = views.find((v) => v.id === memberId);
    if (!character || !actor) return null;
    const head = character.anchor(new THREE.Vector3()).project(view.camera);
    const cam = view.camera;
    return {
      root: [character.root.position.x, character.root.position.y, character.root.position.z],
      head: [(head.x * 0.5 + 0.5) * viewW, (-head.y * 0.5 + 0.5) * viewH],
      camera: [cam.position.x, cam.position.y, cam.position.z, cam.zoom, ...cam.projectionMatrix.elements.slice(0, 6)],
      animation: actor.animation,
    };
  },
  setContext(memberId, ratio) {
    if (ratio === null) contextOverride.delete(memberId);
    else contextOverride.set(memberId, ratio);
    syncActors();
    pacer.wake();
  },
  setStatus(memberId, status) {
    if (status === null) statusOverride.delete(memberId);
    else statusOverride.set(memberId, status);
    syncActors();
    pacer.wake();
  },
  preview(memberId, look) {
    bridge.preview.emit({ memberId, look });
  },
  glb(memberId, url, scale = 1, turn = 0, dx = 0, dz = 0) {
    const ch = characters.get(memberId);
    if (!ch) return;
    new GLTFLoader().load(url, (g) => {
      g.scene.scale.setScalar(scale);
      g.scene.rotation.y = turn;
      g.scene.position.set(ch.root.position.x + dx, 0, ch.root.position.z + dz);
      g.scene.traverse((o) => {
        o.castShadow = true;
        o.receiveShadow = true;
      });
      scene.add(g.scene);
    });
  },
  avatar(memberId) {
    return characters.get(memberId);
  },
  act(memberId, what, arg = null) {
    const ch = characters.get(memberId);
    if (!ch) return;
    if (what === 'carry') ch.carry?.(arg as CarryMode | null, 1);
    else if (what === 'bump') ch.bump?.(Number(arg));
    else if (what === 'flash') ch.flash?.(Number(arg));
    else if (what === 'poke') ch.poke?.();
    else if (what === 'hover') ch.setHover?.(Boolean(arg));
    else if (what === 'burp') ch.burp?.();
    pacer.wake();
  },
  errand(fromId, toId) {
    sim.startErrand(fromId, toId, false);
    pacer.wake();
  },
  clerk() {
    return clerk.debug();
  },
  resetPerf() {
    frameTimes.length = 0;
  },
  members() {
    return views.map((v) => ({ id: v.id, name: v.name, animation: v.animation, x: v.x, z: v.z, facing: v.facing, bubble: v.bubble?.text ?? null }));
  },
  equipment() {
    return sim.equipment();
  },
  rendererInfo() {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const gpu = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'unknown';
    return { gpu, calls: drawCalls, triangles };
  },
  screenOf(x, z, y = 0) {
    const point = new THREE.Vector3(x, y, z).project(view.camera);
    return { x: (point.x * 0.5 + 0.5) * viewW, y: (-point.y * 0.5 + 0.5) * viewH };
  },
};
(window as unknown as { __world: WorldDebug }).__world = debug;

// 방 위의 화면(대화, 식구들, 편집). `?ui=0` 이면 방만 보인다.
if (params.get('ui') !== '0') mountUi();
