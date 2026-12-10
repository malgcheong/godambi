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
  exposure: 1.0,
});

// 하루 시간표. 시각(시)과 그때의 기분.
const TIMELINE: Array<[number, Mood]> = [
  [0, NIGHT],
  [5.2, NIGHT],
  [6.6, DAWN],
  [8.5, DAY],
  [15.5, DAY],
  [17.6, GOLDEN],
  [19.1, DUSK],
  [20.4, NIGHT],
  [24, NIGHT],
];

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

// 그 시각의 분위기를 `out` 에 채운다.
export function moodAt(hours: number, out: Mood): Mood {
  const h = ((hours % 24) + 24) % 24;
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
    exposure: 1,
  }));
}
