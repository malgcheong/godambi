// 어느 방을 볼지 고르기. 주소의 `?layout=` 이 먼저고, 없으면 이 브라우저에 적어 둔 값, 그것도 없으면 수영장이다.
// 버튼으로 방을 바꾸면 페이지는 그대로 두고 방만 새로 짓는다(main.ts 의 swapRoom). 접속과 대화 화면은 끊기지 않는다.

// 버튼으로 바꿀 수 있는 방과 버튼 글자. 이름이 곧 `?layout=` 값이다.
// 사무실은 당분간 버튼에서 뺐다(2026-11-23). 코드는 남아 있고 `?layout=office` 로 열 수 있다.
export const ROOMS = [
  ['pool', '수영장'],
  ['gym', '헬스장'],
  ['climb', '클라이밍'],
] as const;

export type RoomName = (typeof ROOMS)[number][0];

// 설정에서 고를 수 있는 방. 헬스장·클라이밍장은 당분간 뺐다(2026-12-14, 수영장에 집중).
// 코드는 남아 있고 `?layout=gym`·`?layout=climb` 으로 열 수 있다. 되살리려면 여기에 이름을 더한다.
const SHOWN: readonly RoomName[] = ['pool'];
export const ROOM_BUTTONS = ROOMS.filter(([name]) => SHOWN.includes(name));

const KEY = 'nh.room';
const DEFAULT_ROOM: RoomName = 'pool';

export function asRoom(value: string | null): RoomName | null {
  return ROOMS.find(([name]) => name === value)?.[0] ?? null;
}

function stored(): RoomName {
  try {
    const room = asRoom(localStorage.getItem(KEY));
    return room && SHOWN.includes(room) ? room : DEFAULT_ROOM;
  } catch {
    return DEFAULT_ROOM;
  }
}

// 주소에 적힌 배치 이름. 없으면 null.
export const layoutParam = new URLSearchParams(location.search).get('layout');

// 페이지를 열 때 그리는 배치 이름.
export const layoutName: string = layoutParam ?? stored();

// 페이지를 새로 열지 않고 방만 바꾸는 함수(main.ts 가 넣는다). 바꿀 수 없으면 false 를 돌려준다.
let swapper: ((next: RoomName) => boolean) | null = null;
export function setRoomSwapper(fn: (next: RoomName) => boolean): void {
  swapper = fn;
}

export function switchRoom(next: RoomName): void {
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // 저장이 막힌 브라우저에서는 주소로 넘긴다.
  }
  if (swapper?.(next)) {
    // 주소에 배치가 적혀 있었으면 지금 방으로 고쳐 둔다(새로 고쳐도 같은 방이 열리게).
    if (layoutParam !== null) {
      const url = new URL(location.href);
      url.searchParams.set('layout', next);
      history.replaceState(null, '', url);
    }
    return;
  }
  const url = new URL(location.href);
  url.searchParams.set('layout', next);
  // 저장이 됐으면 주소는 깨끗하게 둔다.
  if (stored() === next) url.searchParams.delete('layout');
  location.assign(url);
}

// 수영장 색. 주소의 `?tone=` 이 먼저고, 없으면 이 브라우저에 적어 둔 값, 그것도 없으면 민트다.
// 설정에서 고르면 페이지는 그대로 두고 방만 새로 짓는다(main.ts 의 repaintRoom).
export const TONE_NAMES = [
  ['mint', '민트'],
  ['sand', '샌드'],
  ['cream', '크림'],
  ['peach', '피치'],
  ['lavender', '라벤더'],
  ['white', '화이트'],
  ['gray', '그레이'],
] as const;

export type ToneName = (typeof TONE_NAMES)[number][0];

const TONE_KEY = 'nh.tone';
const DEFAULT_TONE: ToneName = 'mint';

function asTone(value: string | null): ToneName | null {
  return TONE_NAMES.find(([name]) => name === value)?.[0] ?? null;
}

function storedTone(): ToneName {
  try {
    return asTone(localStorage.getItem(TONE_KEY)) ?? DEFAULT_TONE;
  } catch {
    return DEFAULT_TONE;
  }
}

let toneNow: ToneName = asTone(new URLSearchParams(location.search).get('tone')) ?? storedTone();
export function toneName(): ToneName {
  return toneNow;
}

let repainter: (() => boolean) | null = null;
export function setRoomRepainter(fn: () => boolean): void {
  repainter = fn;
}

export function switchTone(next: ToneName): void {
  try {
    localStorage.setItem(TONE_KEY, next);
  } catch {
    // 저장이 막혀도 이번 화면에서는 바뀐다.
  }
  toneNow = next;
  const url = new URL(location.href);
  if (url.searchParams.has('tone')) {
    url.searchParams.set('tone', next);
    history.replaceState(null, '', url);
  }
  if (!repainter?.()) location.assign(url);
}
