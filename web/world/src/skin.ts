import * as THREE from 'three';

// 그림 질감(시안): 주소에 `?paint=3d` 를 붙이면 수영장의 벽·바닥·안쪽 타일·물에 받은 그림을 질감으로 붙인다.
// 방은 3D 그대로라 어느 자리에서 봐도 된다.
export const SKIN = new URLSearchParams(location.search).get('paint') === '3d';

// 이음매가 덜 보이게 거울처럼 뒤집어 되풀이한다.
export function skinTexture(name: 'floor' | 'wall' | 'basin' | 'water'): THREE.Texture {
  // 면마다 되풀이 수가 달라 따로 읽는다(파일은 브라우저가 한 번만 받는다).
  const texture = new THREE.TextureLoader().load(`./paint/tex-${name}.jpg`);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.wrapS = THREE.MirroredRepeatWrapping;
  texture.wrapT = THREE.MirroredRepeatWrapping;
  return texture;
}

// 벽 재질: 도형마다 무늬 좌표가 달라, 놓인 자리(세계 좌표)로 그림을 입힌다. size 는 그림 한 장이 덮는 길이.
export function skinWall(size: number): THREE.MeshStandardMaterial {
  const map = skinTexture('wall');
  const material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.skinMap = { value: map };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSkinPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvSkinPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSkinPos;\nuniform sampler2D skinMap;')
      .replace(
        '#include <map_fragment>',
        `vec3 skinN = normalize(cross(dFdx(vSkinPos), dFdy(vSkinPos)));
        vec2 skinUv = abs(skinN.x) > 0.7 ? vSkinPos.zy : vec2(vSkinPos.x, vSkinPos.y + vSkinPos.z);
        vec3 skinTexel = texture2D(skinMap, skinUv / ${size.toFixed(2)}).rgb;
        diffuseColor.rgb *= skinTexel;`,
      )
      // 스스로 내는 밝기에도 그림을 곱한다(곱하지 않으면 그림이 뿌옇게 뜬다).
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= skinTexel;');
  };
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

// 젖은 바닥에 비친 창: 세로로 길게 번진 밝은 띠. 위(먼 쪽)가 밝고 아래로 사라진다.
export function streakLight(): THREE.Texture {
  return canvasMap(128, 256, (ctx, w, h) => {
    const fade = ctx.createLinearGradient(0, 0, 0, h);
    fade.addColorStop(0, 'rgb(235,235,235)');
    fade.addColorStop(0.45, 'rgb(120,120,120)');
    fade.addColorStop(1, 'rgb(0,0,0)');
    ctx.filter = 'blur(5px)';
    ctx.fillStyle = fade;
    // 창살에 끊긴 띠 넷.
    for (let i = 0; i < 4; i++) ctx.fillRect(16 + i * 25, 0, 19, h);
    ctx.filter = 'none';
    // 양옆은 부드럽게 죽인다.
    const side = ctx.createLinearGradient(0, 0, w, 0);
    side.addColorStop(0, 'rgba(0,0,0,1)');
    side.addColorStop(0.18, 'rgba(0,0,0,0)');
    side.addColorStop(0.82, 'rgba(0,0,0,0)');
    side.addColorStop(1, 'rgba(0,0,0,1)');
    ctx.fillStyle = side;
    ctx.fillRect(0, 0, w, h);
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
