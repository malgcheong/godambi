// 시각에 따른 빛의 분위기. 몇 가지 「기분」을 정해 두고 시간대 사이를 부드럽게 잇는다.

import * as THREE from 'three';

export interface Mood {
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiInt: number;
  keyColor: THREE.Color;
  keyInt: number;
  sunColor: THREE.Color;
  sunInt: number;
  // 해 높이(클수록 가파르게 내리쬔다).
  sunElev: number;
  // 창밖 하늘색과 밝기.
  sky: THREE.Color;
  // 창밖 풍경 그림에 곱하는 색(낮에는 흰색이라 그림 그대로 보인다).
  skyTint: THREE.Color;
  skyGlow: number;
  // 디오라마 뒤 배경색.
  bg: THREE.Color;
  // 실내등이 켜진 정도(0 ~ 1).
  lamp: number;
  bloom: number;
  // 햇살 기둥의 진하기.
  shaft: number;
  // 밤인 정도(0 ~ 1). 화면 빛, 비네트에 쓴다.
  night: number;
  // 창밖 노을 그림이 낮 그림을 덮는 정도(0 ~ 1). 밤 그림은 이 위에 다시 덮인다.
  sunset: number;
  exposure: number;
}

function mood(v: {
  hemiSky: number;
  hemiGround: number;
  hemiInt: number;
  keyColor: number;
  keyInt: number;
  sunColor: number;
  sunInt: number;
  sunElev: number;
  sky: number;
  skyTint: number;
  skyGlow: number;
  bg: number;
  lamp: number;
  bloom: number;
  shaft: number;
  night: number;
  sunset: number;
  exposure: number;
}): Mood {
  return {
    ...v,
    hemiSky: new THREE.Color(v.hemiSky),
    hemiGround: new THREE.Color(v.hemiGround),
    keyColor: new THREE.Color(v.keyColor),
    sunColor: new THREE.Color(v.sunColor),
    sky: new THREE.Color(v.sky),
    skyTint: new THREE.Color(v.skyTint),
    bg: new THREE.Color(v.bg),
  };
}

const NIGHT = mood({
  hemiSky: 0x8296d8,
  hemiGround: 0x4a3c5c,
  hemiInt: 0.85,
  keyColor: 0x9db0ff,
  keyInt: 0.55,
  sunColor: 0x9fb4ff,
  sunInt: 0,
  sunElev: 0.6,
  sky: 0x2a3a7c,
  skyTint: 0x2f3d7e,
  skyGlow: 0.9,
  bg: 0x1b1e3a,
  lamp: 1,
  bloom: 0.42,
  shaft: 0,
  night: 1,
  sunset: 1,
  exposure: 1.05,
});

const DUSK = mood({
  hemiSky: 0xa693cf,
  hemiGround: 0x5a4058,
  hemiInt: 0.78,
  keyColor: 0xd9b4dc,
  keyInt: 0.8,
  sunColor: 0xff8a5c,
  sunInt: 0,
  sunElev: 0.4,
  sky: 0x8a6fb8,
  skyTint: 0xa48fd0,
  skyGlow: 0.9,
  bg: 0x3b3358,
  lamp: 0.9,
  bloom: 0.42,
  shaft: 0,
  night: 0.6,
  sunset: 1,
  exposure: 1.0,
});

const GOLDEN = mood({
  hemiSky: 0xffe9d2,
  hemiGround: 0xd2ad8e,
  hemiInt: 0.85,
  keyColor: 0xffe2c4,
  keyInt: 1.4,
  sunColor: 0xff9c52,
  sunInt: 9,
  sunElev: 0.42,
  sky: 0xffc68c,
  skyTint: 0xffe6d0,
  skyGlow: 1.1,
  bg: 0xf4dcc6,
  lamp: 0.2,
  bloom: 0.34,
  shaft: 0.7,
  night: 0.1,
  sunset: 0.55,
  exposure: 1.0,
});

const DAY = mood({
  hemiSky: 0xfff6ea,
  hemiGround: 0xe6d3ba,
  hemiInt: 0.78,
  keyColor: 0xfff1e0,
  keyInt: 2.15,
  sunColor: 0xffdfae,
  sunInt: 7,
  sunElev: 0.72,
  sky: 0x9ccdf4,
  skyTint: 0xffffff,
  skyGlow: 1.05,
  bg: 0xdcebe8,
  lamp: 0,
  bloom: 0.22,
  shaft: 0.4,
  night: 0,
  sunset: 0,
  exposure: 1.0,
});

const DAWN = mood({
  hemiSky: 0xf6cfd0,
  hemiGround: 0x9a7c86,
  hemiInt: 0.85,
  keyColor: 0xffcdc4,
  keyInt: 0.95,
  sunColor: 0xffb48e,
  sunInt: 5,
  sunElev: 0.4,
  sky: 0xffcdbc,
  skyTint: 0xffe2e0,
  skyGlow: 1.0,
  bg: 0xe6cfd0,
  lamp: 0.35,
  bloom: 0.34,
  shaft: 0.6,
  night: 0.2,
  sunset: 0.85,
  exposure: 1.0,
});

// 그날 해 뜨는·지는 시각(시). 서울 위도 기준으로 어림한다(실제와 몇 분 차이).
// 여름에는 20시쯤, 겨울에는 17시쯤 해가 져서, 시간표를 고정해 두면 겨울 저녁 내내 창밖이 한낮이다.
const LATITUDE = (37.5 * Math.PI) / 180;
function sunTimes(date: Date): { rise: number; set: number } {
  const n = Math.floor((date.getTime() - new Date(date.getFullYear(), 0, 0).getTime()) / 86400000);
  const decl = ((-23.44 * Math.PI) / 180) * Math.cos((2 * Math.PI * (n + 10)) / 365);
  const b = (2 * Math.PI * (n - 81)) / 364;
  // 균시차(분): 해가 가장 높은 시각이 철마다 앞뒤로 밀리는 만큼.
  const eot = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b);
  // 서울은 표준시 기준선보다 서쪽이라 해가 12시 반쯤 가장 높다.
  const noon = 12.5 - eot / 60;
  const cosH = (Math.sin((-0.833 * Math.PI) / 180) - Math.sin(LATITUDE) * Math.sin(decl)) / (Math.cos(LATITUDE) * Math.cos(decl));
  const half = (Math.acos(Math.min(1, Math.max(-1, cosH))) * 12) / Math.PI;
  return { rise: noon - half, set: noon + half };
}

// 설정에서 고르는 시간대. 아침과 노을은 그날 해 뜨는·지는 시각에 맞춘다.
export const TIME_NAMES = [
  ['auto', '실제 시각'],
  ['morning', '아침'],
  ['day', '낮'],
  ['dusk', '노을'],
  ['night', '밤'],
] as const;
export type TimeName = (typeof TIME_NAMES)[number][0];
export function presetHours(name: TimeName): number | null {
  if (name === 'auto') return null;
  const { rise, set } = sunTimes(new Date());
  if (name === 'morning') return rise + 1.35;
  if (name === 'day') return 13;
  if (name === 'dusk') return set - 0.35;
  return 22;
}

// 하루 시간표. 시각(시)과 그때의 기분. 해 뜨는·지는 시각을 따라 날마다 다시 짠다.
type Timeline = Array<[number, Mood]>;
let timelineDay = '';
let timelineCache: Timeline = [];
function timeline(): Timeline {
  const today = new Date();
  const day = `${today.getFullYear()}-${today.getMonth()}-${today.getDate()}`;
  if (day === timelineDay) return timelineCache;
  const { rise, set } = sunTimes(today);
  timelineDay = day;
  timelineCache = [
    [0, NIGHT],
    [rise - 1.3, NIGHT],
    [rise + 0.1, DAWN],
    [rise + 2, DAY],
    [set - 3, DAY],
    [set - 0.9, GOLDEN],
    [set + 0.5, DUSK],
    [set + 1.5, NIGHT],
    [24, NIGHT],
  ];
  return timelineCache;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

// 그 시각의 분위기를 `out` 에 채운다.
export function moodAt(hours: number, out: Mood): Mood {
  const h = ((hours % 24) + 24) % 24;
  const TIMELINE = timeline();
  let at = 0;
  while (at < TIMELINE.length - 2 && TIMELINE[at + 1][0] <= h) at++;
  const [h0, a] = TIMELINE[at];
  const [h1, b] = TIMELINE[at + 1];
  const t = smooth(Math.min(1, Math.max(0, (h - h0) / (h1 - h0))));
  const mix = (x: number, y: number): number => x + (y - x) * t;
  out.hemiSky.copy(a.hemiSky).lerp(b.hemiSky, t);
  out.hemiGround.copy(a.hemiGround).lerp(b.hemiGround, t);
  out.keyColor.copy(a.keyColor).lerp(b.keyColor, t);
  out.sunColor.copy(a.sunColor).lerp(b.sunColor, t);
  out.sky.copy(a.sky).lerp(b.sky, t);
  out.skyTint.copy(a.skyTint).lerp(b.skyTint, t);
  out.bg.copy(a.bg).lerp(b.bg, t);
  out.hemiInt = mix(a.hemiInt, b.hemiInt);
  out.keyInt = mix(a.keyInt, b.keyInt);
  out.sunInt = mix(a.sunInt, b.sunInt);
  out.sunElev = mix(a.sunElev, b.sunElev);
  out.skyGlow = mix(a.skyGlow, b.skyGlow);
  out.lamp = mix(a.lamp, b.lamp);
  out.bloom = mix(a.bloom, b.bloom);
  out.shaft = mix(a.shaft, b.shaft);
  out.night = mix(a.night, b.night);
  out.sunset = mix(a.sunset, b.sunset);
  out.exposure = mix(a.exposure, b.exposure);
  return out;
}

export function emptyMood(): Mood {
  return moodAt(12, mood({
    hemiSky: 0,
    hemiGround: 0,
    hemiInt: 0,
    keyColor: 0,
    keyInt: 0,
    sunColor: 0,
    sunInt: 0,
    sunElev: 0,
    sky: 0,
    skyTint: 0,
    skyGlow: 0,
    bg: 0,
    lamp: 0,
    bloom: 0,
    shaft: 0,
    night: 0,
    sunset: 0,
    exposure: 1,
  }));
}
