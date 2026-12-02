// Tripo 로 만든 소품 모델(GLB). 방을 만들기 전에 미리 읽어 두고, 가구를 그릴 때 있으면 코드 그림 대신 쓴다.
// 파일은 저장소에 넣지 않으므로(public/props/*.glb) 없으면 코드로 그린 소품이 그대로 나온다.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export type PropModelKind = 'treadmill' | 'inclineBench' | 'plant' | 'plantTall' | 'plantSnake' | 'waterCooler' | 'punchBag' | 'kettlebell';

// 모델마다 놓는 법: 파일, 축마다 늘이는 배율, y 축으로 돌리는 각(라디안).
// 덧칠할 색(def.color)이 주어지면 그림에서 `paint` 색에 가까운 곳만 그 색으로 바꾼다.
interface PropSpec {
  url: string;
  scale: [number, number, number];
  turn: number;
  paint?: number;
}

const SPECS: Record<PropModelKind, PropSpec> = {
  // 모델은 계기판이 -z 쪽이고 길이 1.0·벨트 높이 0.145. 방에서는 계기판이 +z, 길이 1.2.
  // 높이는 조금 눌러서 계기판이 뛰는 구성원 얼굴을 가리지 않게 한다.
  treadmill: { url: '/props/treadmill.glb', scale: [1.0, 0.8, 1.2], turn: Math.PI, paint: 0xa9cbe6 },
  // 모델은 앉는 판이 −z(높이 0.305), 등판이 +z 이고 길이 1.0. 방에서는 앉는 판이 +z 이고 윗면 높이 0.285(구성원이 앉는 높이).
  // 등판은 tools/bend.py 로 25도 일으켜 세웠다(그대로면 기대앉는 자세보다 많이 누워 있다).
  inclineBench: { url: '/props/bench.glb', scale: [1.0, 0.95, 1.1], turn: Math.PI, paint: 0xea8a78 },
  // 둥근 덤불 화분(variant 1). 폭 0.88·높이 0.99.
  plant: { url: '/props/plant.glb', scale: [1.05, 1.1, 1.05], turn: 0 },
  // 키 큰 고무나무(variant 0). 폭 0.34·높이 1.0 → 코드 나무(키 1.5)에 맞춰 키운다.
  plantTall: { url: '/props/plant-tall.glb', scale: [1.45, 1.45, 1.45], turn: 0 },
  // 산세베리아(variant 2). 폭 0.71·높이 1.0. 화분이 넓게 나와 폭을 줄인다.
  plantSnake: { url: '/props/plant-snake.glb', scale: [0.62, 0.95, 0.62], turn: 0 },
  // 폭 0.48·깊이 0.43·높이 1.0. 꼭지가 +x 쪽이라 돌려서 앞(+z)을 보게 한다.
  waterCooler: { url: '/props/cooler.glb', scale: [0.85, 1.15, 0.85], turn: -Math.PI / 2 },
  // 매달린 자루만(사슬은 위 0.2 쯤 뭉쳐 있다). 폭 0.5·높이 1.0, 바닥이 원점.
  punchBag: { url: '/props/bag.glb', scale: [0.62, 0.9, 0.62], turn: 0, paint: 0xe2574c },
  // 케틀벨 하나. 폭 0.78·높이 0.99. 크기는 놓을 때 정한다.
  kettlebell: { url: '/props/kettle.glb', scale: [1, 1, 1], turn: 0, paint: 0xa9cbe6 },
};

const loaded = new Map<PropModelKind, THREE.Object3D>();

export async function preloadProps(): Promise<void> {
  const loader = new GLTFLoader();
  await Promise.all(
    (Object.keys(SPECS) as PropModelKind[]).map(async (kind) => {
      try {
        const gltf = await loader.loadAsync(SPECS[kind].url);
        loaded.set(kind, gltf.scene);
      } catch {
        // 파일이 없다: 코드 그림을 쓴다.
      }
    }),
  );
}

// 덧칠한 그림은 색마다 한 번만 만든다.
const painted = new Map<string, THREE.Texture>();

function repaint(source: THREE.Texture, from: number, to: number): THREE.Texture {
  const key = `${source.uuid}:${to}`;
  const hit = painted.get(key);
  if (hit) return hit;
  const img = source.image as CanvasImageSource & { width: number; height: number };
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const c = canvas.getContext('2d')!;
  c.drawImage(img, 0, 0);
  const data = c.getImageData(0, 0, canvas.width, canvas.height);
  const a = new THREE.Color(from);
  const b = new THREE.Color(to);
  const fromHsl = a.getHSL({ h: 0, s: 0, l: 0 });
  const toHsl = b.getHSL({ h: 0, s: 0, l: 0 });
  const px = new THREE.Color();
  const hsl = { h: 0, s: 0, l: 0 };
  for (let i = 0; i < data.data.length; i += 4) {
    px.setRGB(data.data[i] / 255, data.data[i + 1] / 255, data.data[i + 2] / 255);
    px.getHSL(hsl);
    // 칠할 색과 색상이 가깝고 채도가 조금이라도 있는 곳만(벨트의 회색은 그대로).
    const dh = Math.min(Math.abs(hsl.h - fromHsl.h), 1 - Math.abs(hsl.h - fromHsl.h));
    if (dh > 0.08 || hsl.s < 0.12) continue;
    px.setHSL(toHsl.h, Math.min(1, toHsl.s * (hsl.s / Math.max(fromHsl.s, 0.01))), hsl.l + (toHsl.l - fromHsl.l) * 0.6);
    data.data[i] = px.r * 255;
    data.data[i + 1] = px.g * 255;
    data.data[i + 2] = px.b * 255;
  }
  c.putImageData(data, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = source.colorSpace;
  tex.flipY = source.flipY;
  tex.wrapS = source.wrapS;
  tex.wrapT = source.wrapT;
  painted.set(key, tex);
  return tex;
}

// 읽어 둔 모델을 하나 복사해 돌려준다. 없으면 null.
export function propModel(kind: PropModelKind, color?: number, size = 1): THREE.Object3D | null {
  const src = loaded.get(kind);
  if (!src) return null;
  const spec = SPECS[kind];
  const copy = src.clone(true);
  copy.scale.set(spec.scale[0] * size, spec.scale[1] * size, spec.scale[2] * size);
  copy.rotation.y = spec.turn;
  copy.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    o.castShadow = true;
    o.receiveShadow = true;
    const m = o.material as THREE.MeshStandardMaterial;
    const next = m.clone();
    next.roughness = 0.6;
    next.metalness = 0;
    if (spec.paint !== undefined && color !== undefined && m.map) next.map = repaint(m.map, spec.paint, color);
    o.material = next;
  });
  return copy;
}
