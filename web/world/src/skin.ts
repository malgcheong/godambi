import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { toneName } from './room-choice';

// 그림 질감: 수영장의 벽·바닥·안쪽 타일·물에 받은 그림을 질감으로 붙이고 빛과 젖은 바닥 반사를 얹는다.
// 방은 3D 그대로라 어느 자리에서 봐도 된다. 기본으로 켜져 있고 주소에 `?paint=0` 을 붙이면 꺼진다.
const paintParam = new URLSearchParams(location.search).get('paint');
export const SKIN = paintParam !== '0';

// 수영장 색: 바닥 타일·벽 색·벽 아래 타일 띠. 설정이나 주소의 `?tone=` 으로 고른다(room-choice.ts). 라벤더는 예전 색 그대로라 표에 없다.
export interface Tone {
  floor: string; // paint/tex-<이름>.jpg
  floorTint: number;
  wall: number;
  dado: number; // 벽 아래 타일 색
  trim: number; // 타일 띠 위의 가는 줄
}
const TONES: Record<string, Tone> = {
  cream: { floor: 'floor-cream', floorTint: 0xffffff, wall: 0xfff0d8, dado: 0xe8956a, trim: 0xfff8ea },
  mint: { floor: 'floor-mint', floorTint: 0xffffff, wall: 0xe4f7ec, dado: 0x6fcfb0, trim: 0x2f8f78 },
  peach: { floor: 'floor-peach', floorTint: 0xffffff, wall: 0xffe2d4, dado: 0xf4907f, trim: 0xfff3e6 },
  sand: { floor: 'floor-sand', floorTint: 0xffffff, wall: 0xfbf4e6, dado: 0x35589c, trim: 0xf0cf8e },
};
export function tone(): Tone | null {
  return TONES[toneName()] ?? null;
}
// 벽 아래 타일 띠의 높이(뒤 벽 창턱 높이)와 타일 한 장(4칸)이 덮는 길이.
const DADO_H = 0.75;
const DADO_SIZE = 1;

// 이음매가 덜 보이게 거울처럼 뒤집어 되풀이한다.
export function skinTexture(name: string): THREE.Texture {
  // 면마다 되풀이 수가 달라 따로 읽는다(파일은 브라우저가 한 번만 받는다).
  const texture = new THREE.TextureLoader().load(`./paint/tex-${name}.jpg`);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.wrapS = THREE.MirroredRepeatWrapping;
  texture.wrapT = THREE.MirroredRepeatWrapping;
  return texture;
}

// 벽 재질: 도형마다 무늬 좌표가 달라, 놓인 자리(세계 좌표)로 그림을 입힌다. size 는 그림 한 장이 덮는 길이.
export function skinWall(size: number, tone: Tone | null = null): THREE.MeshStandardMaterial {
  const map = skinTexture('wall');
  const material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 });
  // 타일 띠는 벽 색(재질 색)에 다시 곱해지므로, 벽 색으로 나눈 값을 넣는다.
  const wall = new THREE.Color(tone?.wall ?? 0xffffff);
  const over = (hex: number): THREE.Color => {
    const c = new THREE.Color(hex);
    return new THREE.Color(c.r / wall.r, c.g / wall.g, c.b / wall.b);
  };
  const dado = tone
    ? `float skinWallish = step(abs(skinN.y), 0.5) * step(0.0, vSkinPos.y);
        vec3 dadoTexel = texture2D(dadoMap, (abs(skinN.x) > 0.7 ? vSkinPos.zy : vSkinPos.xy) / ${DADO_SIZE.toFixed(2)}).rgb * dadoTint;
        skinTexel = mix(skinTexel, dadoTrim, skinWallish * step(vSkinPos.y, ${(DADO_H + 0.05).toFixed(2)}));
        skinTexel = mix(skinTexel, dadoTexel, skinWallish * step(vSkinPos.y, ${DADO_H.toFixed(2)}));`
    : '';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.skinMap = { value: map };
    if (tone) {
      shader.uniforms.dadoMap = { value: skinTexture('dado') };
      shader.uniforms.dadoTint = { value: over(tone.dado) };
      shader.uniforms.dadoTrim = { value: over(tone.trim) };
    }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSkinPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvSkinPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSkinPos;\nuniform sampler2D skinMap;\nuniform sampler2D dadoMap;\nuniform vec3 dadoTint;\nuniform vec3 dadoTrim;')
      .replace(
        '#include <map_fragment>',
        `vec3 skinN = normalize(cross(dFdx(vSkinPos), dFdy(vSkinPos)));
        vec2 skinUv = abs(skinN.x) > 0.7 ? vSkinPos.zy : vec2(vSkinPos.x, vSkinPos.y + vSkinPos.z);
        vec3 skinTexel = texture2D(skinMap, skinUv / ${size.toFixed(2)}).rgb;
        ${dado}
        diffuseColor.rgb *= skinTexel;`,
      )
      // 스스로 내는 밝기에도 그림을 곱한다(곱하지 않으면 그림이 뿌옇게 뜬다).
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= skinTexel;');
  };
  material.customProgramCacheKey = () => `skinWall|${size}|${tone ? 'dado' : ''}`;
  return material;
}

// ---------- 빛 무늬 ----------
// 그림에서 예뻤던 것은 무늬보다 빛이라, 창 모양 햇빛·바닥에 비친 창·물 반짝임을 더하는 빛 판으로 덧그린다.

function canvasMap(width: number, height: number, draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D 캔버스를 만들 수 없습니다');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, width, height);
  draw(ctx, width, height);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

// 창살 사이로 든 햇빛 조각(가로 cols 칸, 세로 rows 칸). 가장자리는 부드럽게 번진다.
export function paneLight(cols = 4, rows = 5): THREE.Texture {
  return canvasMap(256, 320, (ctx, w, h) => {
    const pad = 26;
    const gap = 9;
    const cw = (w - pad * 2 - gap * (cols - 1)) / cols;
    const ch = (h - pad * 2 - gap * (rows - 1)) / rows;
    ctx.filter = 'blur(3px)';
    if (cols < 2 || rows < 2) {
      // 통유리: 윗변이 둥근 창 모양 한 조각. 가장자리는 넓게 번지고 위로 갈수록 스러진다.
      const m = 46;
      const r = (w - m * 2) / 2;
      // 흐림 필터는 iOS 사파리에 없어서, 화면 밖에 그린 모양의 그림자만 안으로 들여 번지게 한다.
      const far = w * 3;
      const arch = (): void => {
        ctx.beginPath();
        ctx.moveTo(m - far, h - m);
        ctx.lineTo(m - far, m + r);
        ctx.arc(w / 2 - far, m + r, r, Math.PI, 0);
        ctx.lineTo(w - m - far, h - m);
        ctx.closePath();
        ctx.fill();
      };
      const fade = ctx.createLinearGradient(0, m, 0, h - m);
      fade.addColorStop(0, 'rgba(255,255,255,0.12)');
      fade.addColorStop(0.55, 'rgba(255,255,255,0.5)');
      fade.addColorStop(1, 'rgba(255,255,255,0.8)');
      ctx.filter = 'none';
      ctx.fillStyle = fade;
      ctx.shadowColor = '#fff';
      ctx.shadowOffsetX = far;
      // 넓은 번짐 위에 조금 또렷한 속을 겹친다(해가 든 자리의 반그늘).
      ctx.shadowBlur = 44;
      arch();
      ctx.globalAlpha = 0.55;
      ctx.shadowBlur = 14;
      arch();
      ctx.globalAlpha = 1;
      ctx.shadowColor = 'transparent';
      return;
    }
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        // 위쪽 칸일수록 옅다(붓으로 칠한 듯 칸마다 조금씩 다르게).
        const level = 0.62 + 0.38 * (r / (rows - 1)) - 0.12 * ((c * 7 + r * 3) % 3 === 0 ? 1 : 0);
        const v = Math.round(255 * Math.max(0.3, level));
        ctx.fillStyle = `rgb(${v},${v},${v})`;
        ctx.fillRect(pad + c * (cw + gap), pad + r * (ch + gap), cw, ch);
      }
    }
  });
}

// 물 위의 햇빛 반짝임: 드문드문 흩어진 작은 십자 별.
export function glintLight(): THREE.Texture {
  const texture = canvasMap(512, 512, (ctx, w, h) => {
    let seed = 7;
    const rand = (): number => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    ctx.strokeStyle = '#fff';
    ctx.fillStyle = '#fff';
    ctx.lineCap = 'round';
    for (let i = 0; i < 46; i++) {
      const x = 20 + rand() * (w - 40);
      const y = 20 + rand() * (h - 40);
      const r = 5 + rand() * 11;
      ctx.globalAlpha = 0.45 + rand() * 0.55;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x - r, y);
      ctx.lineTo(x + r, y);
      ctx.moveTo(x, y - r * 0.6);
      ctx.lineTo(x, y + r * 0.6);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, 1.6 + r * 0.14, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  });
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

// 등 아래 빛 웅덩이: 가운데가 밝고 가장자리로 부드럽게 사라지는 둥근 빛.
export function poolLight(): THREE.Texture {
  return canvasMap(256, 256, (ctx, w, h) => {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    const glow = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    glow.addColorStop(0, 'rgba(255,255,255,1)');
    glow.addColorStop(0.18, 'rgba(255,255,255,0.62)');
    glow.addColorStop(0.5, 'rgba(255,255,255,0.18)');
    glow.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);
  });
}

// 간접 조명이 천장을 타고 번지는 빛 띠. 아래(v=0)가 가장 밝고 위로 갈수록 사라진다. 양 끝도 흐려진다.
export function coveLight(): THREE.Texture {
  return canvasMap(256, 256, (ctx, w, h) => {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    const up = ctx.createLinearGradient(0, h, 0, 0);
    up.addColorStop(0, 'rgba(255,255,255,1)');
    up.addColorStop(0.12, 'rgba(255,255,255,0.6)');
    up.addColorStop(0.4, 'rgba(255,255,255,0.2)');
    up.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = up;
    ctx.fillRect(0, 0, w, h);
    const ends = ctx.createLinearGradient(0, 0, w, 0);
    ends.addColorStop(0, 'rgba(0,0,0,1)');
    ends.addColorStop(0.06, 'rgba(0,0,0,0)');
    ends.addColorStop(0.94, 'rgba(0,0,0,0)');
    ends.addColorStop(1, 'rgba(0,0,0,1)');
    ctx.fillStyle = ends;
    ctx.fillRect(0, 0, w, h);
  });
}

// 빛을 더하기만 하는 재질(검은 곳은 아무것도 더하지 않는다).
export function lightMat(map: THREE.Texture): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ map, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
}

// 비스듬히 누운 네모(햇빛 조각). lean 만큼 윗변이 옆으로 밀린다.
export function leanPlane(width: number, height: number, lean: number): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(width, height);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) pos.setX(i, pos.getX(i) + lean * (pos.getY(i) / height));
  return geo;
}

// ---------- 젖은 바닥 ----------
// 바닥 바로 위에 얹는 반사 판. 방을 거울처럼 한 번 더 그려, 세로로 번지게 흐린 뒤 바닥 위에 옅게 덮는다.
const WET_SHADER = {
  name: 'WetFloor',
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    textureMatrix: { value: null },
    strength: { value: 0.9 },
  },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    varying vec4 vUv;
    varying vec3 vWorld;
    void main() {
      vUv = textureMatrix * vec4(position, 1.0);
      vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float strength;
    varying vec4 vUv;
    varying vec3 vWorld;
    void main() {
      // 세로로 길게 번진다(젖은 타일에 비친 모습).
      vec3 sum = vec3(0.0);
      float total = 0.0;
      for (int i = -8; i <= 8; i++) {
        float k = float(i);
        float weight = 1.0 - abs(k) / 9.0;
        sum += texture2DProj(tDiffuse, vUv + vec4(0.0, k * 0.003 * vUv.w, 0.0, 0.0)).rgb * weight;
        total += weight;
      }
      vec3 shown = sum / total;
      // 비스듬히 볼수록 잘 비친다.
      vec3 toEye = normalize(cameraPosition - vWorld);
      float graze = pow(1.0 - clamp(toEye.y, 0.0, 1.0), 1.5);
      // 밝은 것(창, 하늘)이 더 또렷이 비친다.
      float bright = clamp(dot(shown, vec3(0.3, 0.5, 0.2)), 0.0, 1.4);
      float alpha = strength * (0.4 + 0.6 * graze) * (0.25 + 0.75 * bright);
      gl_FragColor = vec4(shown, clamp(alpha, 0.0, 0.92));
    }`,
};

export function wetFloor(geo: THREE.BufferGeometry): Reflector {
  const mirror = new Reflector(geo, { textureWidth: 896, textureHeight: 560, clipBias: 0.003, shader: WET_SHADER, multisample: 0 });
  const material = mirror.material as THREE.ShaderMaterial;
  material.transparent = true;
  material.depthWrite = false;
  // 선·그늘을 뽑느라 장면을 다른 재질로 다시 그릴 때는 거울 그림을 새로 그리지 않는다.
  const render = mirror.onBeforeRender;
  mirror.onBeforeRender = function (renderer, scene, camera, geometry, mat, group) {
    if ((scene as THREE.Scene).overrideMaterial) return;
    render.call(this, renderer, scene, camera, geometry, mat, group);
  };
  mirror.userData.noAO = true;
  mirror.renderOrder = 3;
  mirror.castShadow = false;
  mirror.receiveShadow = false;
  return mirror;
}

// ---------- 캐릭터 테두리 빛 ----------
// 창을 등진 캐릭터의 가장자리를 빛 쪽에서 밝힌다(역광). 세기·색은 main 이 낮밤과 방에 맞춰 넣고, 0 이면 아무것도 더하지 않는다.
export const RIM = {
  strength: { value: 0 },
  color: { value: new THREE.Color(1, 1, 1) },
  // 빛이 오는 쪽(세계 좌표): 뒤 벽의 창과 천창.
  dir: { value: new THREE.Vector3(0.15, 0.55, -1).normalize() },
};

export function rimLit<T extends THREE.MeshStandardMaterial>(material: T): T {
  const before = material.onBeforeCompile;
  const beforeKey = material.customProgramCacheKey;
  material.onBeforeCompile = (shader, renderer) => {
    before.call(material, shader, renderer);
    shader.uniforms.uRim = RIM.strength;
    shader.uniforms.uRimColor = RIM.color;
    shader.uniforms.uRimDir = RIM.dir;
    shader.fragmentShader = `uniform float uRim;\nuniform vec3 uRimColor;\nuniform vec3 uRimDir;\n${shader.fragmentShader}`.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
      {
        vec3 rimN = normalize(normal);
        vec3 rimL = normalize((viewMatrix * vec4(uRimDir, 0.0)).xyz);
        float rimEdge = pow(1.0 - clamp(dot(rimN, normalize(vViewPosition)), 0.0, 1.0), 1.7);
        float rimSide = smoothstep(-0.15, 0.7, dot(rimN, rimL));
        totalEmissiveRadiance += uRimColor * (uRim * rimEdge * rimSide);
      }`,
    );
  };
  material.customProgramCacheKey = () => `rim|${beforeKey.call(material)}|${before.toString()}`;
  return material;
}
