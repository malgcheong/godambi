// 그림 배경(시안, 주소의 ?paint=1): 수영장을 안에서 볼 때 방을 그리는 대신 받은 그림 한 장을 깐다.
//
// 안에서 보기는 눈 자리가 고정이라, 그 자리에서 본 그림을 눈앞에 세워 두면 고개를 돌리거나 당겨도 맞는다.
// 판으로 세울 때(`?paint=flat`): 방의 물건은 색만 끄고 깊이는 그대로 써서, 캐릭터가 물과 물건 뒤에 가려지게 한다.
// 방에 입힐 때(`?paint=1`): 기준 눈 자리에서 그림을 방 표면에 비춘다. 눈을 조금 옮기면 가까운 것과 먼 것이 다르게 밀려 입체로 보인다.
// 기준 자리에서 가려져 있던 면(물건 뒤)은 그림에 없으니 흐리게 뭉갠 색으로 메운다.

import * as THREE from 'three';
import type { DioramaCamera } from './camera';

// 그림이 덮는 시야: 기준 사진을 3:2 화면에서 가로 84° 로 찍었다.
const HALF_H = (84 / 2) * (Math.PI / 180);
const HALF_V = Math.atan(Math.tan(HALF_H) / 1.5);
const DIST = 60;

interface Kept {
  object: THREE.Object3D;
  visible: boolean;
  renderOrder: number;
  cast: boolean;
  material?: THREE.Material | THREE.Material[];
}

const WRAP_VERTEX = /* glsl */ `
  vec4 paintWorld = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    paintWorld = instanceMatrix * paintWorld;
  #endif
  vPaint = paintMatrix * (modelMatrix * paintWorld);
`;
const WRAP_FRAGMENT = /* glsl */ `
  vec2 paintUv = clamp(vPaint.xy / vPaint.w * 0.5 + 0.5, 0.003, 0.997);
  float paintSeen = texture2D(paintDepth, paintUv).r * 2.0 - 1.0;
  paintSeen = 2.0 * paintNear * paintFar / (paintFar + paintNear - paintSeen * (paintFar - paintNear));
  // 기준 자리에서 다른 것에 가려져 있던 면.
  float paintHid = smoothstep(0.0, 0.08, vPaint.w - paintSeen - 0.1 - 0.02 * vPaint.w);
  vec4 paintDayC = mix(texture2D(paintDay, paintUv), texture2D(paintDay, paintUv, 5.5), paintHid);
  vec4 paintNightC = mix(texture2D(paintNightMap, paintUv), texture2D(paintNightMap, paintUv, 5.5), paintHid);
  diffuseColor.rgb *= mix(paintDayC.rgb, paintNightC.rgb, paintNight);
`;

export class Paint {
  readonly spec = { halfH: HALF_H, halfV: HALF_V };
  private readonly material = new THREE.MeshBasicMaterial({ depthTest: false, depthWrite: false, fog: false });
  readonly backdrop = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.material);
  // 밤 그림: 낮 그림 위에 겹쳐 두고 밤이 깊어질수록 짙게 한다.
  // 비치는 재질로 두면 캐릭터보다 나중에 그려져 캐릭터를 덮는다. 불투명 차례에 그리되 섞는 비율만 상수로 준다.
  private readonly nightMat = new THREE.MeshBasicMaterial({
    depthTest: false,
    depthWrite: false,
    fog: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.ConstantAlphaFactor,
    blendDst: THREE.OneMinusConstantAlphaFactor,
    blendAlpha: 0,
  });
  private readonly nightLayer = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.nightMat);
  private readonly shadowMat = new THREE.ShadowMaterial({ color: 0x1b2a4a, opacity: 0.24, depthWrite: false });
  readonly floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.shadowMat);
  private kept: Kept[] = [];
  private mats = new Map<THREE.Material, { colorWrite: boolean; transparent: boolean; depthWrite: boolean }>();
  private active = false;
  private wrap = false;
  private readonly projector = new THREE.PerspectiveCamera((2 * HALF_V * 180) / Math.PI, 1.5, 0.5, 80);
  private readonly depthMap = new THREE.DepthTexture(2048, 1366);
  private readonly depth = new THREE.WebGLRenderTarget(2048, 1366, { depthTexture: this.depthMap });
  private readonly wrapUniforms = {
    paintMatrix: { value: new THREE.Matrix4() },
    paintDay: { value: null as THREE.Texture | null },
    paintNightMap: { value: null as THREE.Texture | null },
    paintDepth: { value: this.depthMap as THREE.Texture },
    paintNight: { value: 0 },
    paintNear: { value: 0.5 },
    paintFar: { value: 80 },
  };
  private readonly wrapMats = new Map<THREE.Side, THREE.Material>();
  private readonly plain = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });

  constructor(scene: THREE.Scene) {
    const loader = new THREE.TextureLoader();
    const load = (url: string): THREE.Texture => {
      const map = loader.load(url);
      map.colorSpace = THREE.SRGBColorSpace;
      map.anisotropy = 4;
      return map;
    };
    this.material.map = load('./paint/pool-day.jpg');
    this.nightMat.map = load('./paint/pool-night.jpg');
    this.wrapUniforms.paintDay.value = this.material.map;
    this.wrapUniforms.paintNightMap.value = this.nightMat.map;
    this.depthMap.minFilter = this.depthMap.magFilter = THREE.NearestFilter;
    this.nightLayer.renderOrder = -999;
    this.nightLayer.frustumCulled = false;
    this.nightLayer.visible = false;
    this.backdrop.add(this.nightLayer);
    this.backdrop.renderOrder = -1000;
    this.backdrop.frustumCulled = false;
    this.backdrop.visible = false;
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.receiveShadow = true;
    this.floor.renderOrder = -5;
    this.floor.visible = false;
    scene.add(this.backdrop, this.floor);
  }

  get on(): boolean {
    return this.active;
  }

  // 그림을 방 표면에 입힌 상태인지.
  get wrapped(): boolean {
    return this.active && this.wrap;
  }

  private wrapMaterial(side: THREE.Side): THREE.Material {
    let made = this.wrapMats.get(side);
    if (!made) {
      const m = new THREE.MeshBasicMaterial({ side, fog: false });
      m.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, this.wrapUniforms);
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nuniform mat4 paintMatrix;\nvarying vec4 vPaint;')
          .replace('#include <project_vertex>', `#include <project_vertex>\n${WRAP_VERTEX}`);
        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            '#include <common>\nuniform sampler2D paintDay;\nuniform sampler2D paintNightMap;\nuniform sampler2D paintDepth;\nuniform float paintNight;\nuniform float paintNear;\nuniform float paintFar;\nvarying vec4 vPaint;',
          )
          .replace('#include <map_fragment>', WRAP_FRAGMENT);
      };
      m.customProgramCacheKey = () => 'paint-wrap';
      this.wrapMats.set(side, m);
      made = m;
    }
    return made;
  }

  // 밤에는 밤 그림이 낮 그림을 덮는다.
  setNight(night: number): void {
    const k = Math.min(1, Math.max(0, night));
    this.nightMat.blendAlpha = k;
    this.nightLayer.visible = k > 0.001;
    this.wrapUniforms.paintNight.value = k;
    this.shadowMat.opacity = 0.24 - 0.1 * k;
  }

  // 켠다: 방(`room`)의 색을 끄고 그림을 세운다. `renderer` 를 주면 그림을 방 표면에 입힌다.
  enable(room: THREE.Object3D, view: DioramaCamera, bounds: { minX: number; maxX: number; minZ: number; maxZ: number }, renderer: THREE.WebGLRenderer | null = null): void {
    this.disable();
    this.active = true;
    this.wrap = renderer !== null;
    const solid: THREE.Mesh[] = [];
    view.placeBackdrop(this.backdrop, DIST, HALF_H, HALF_V);
    this.backdrop.visible = true;
    const lip = 4;
    this.floor.scale.set(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ + lip, 1);
    this.floor.position.set((bounds.minX + bounds.maxX) / 2, 0.004, (bounds.minZ + bounds.maxZ) / 2 + lip / 2);
    this.floor.visible = true;
    room.traverse((object) => {
      const mesh = object as THREE.Mesh;
      const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (!material) return;
      this.kept.push({ object, visible: object.visible, renderOrder: object.renderOrder, cast: object.castShadow });
      object.castShadow = false;
      const list = Array.isArray(material) ? material : [material];
      const water = object.userData.paintWater === true;
      // 비치는 것(빛줄기, 김, 유리)은 가리면 안 되니 아예 숨긴다. 수영장 물만 가리는 면으로 써서 헤엄치는 몸이 물에 잠겨 보이게 한다.
      // 둥근 탕의 물은 숨긴다(앉은 캐릭터가 물 아래로 다 가려진다).
      if (!water && list.some((m) => m.transparent)) {
        object.visible = false;
        return;
      }
      if (this.wrap) {
        this.kept[this.kept.length - 1].material = material;
        solid.push(mesh);
        return;
      }
      // 캐릭터보다 먼저 그려야 가려진다.
      object.renderOrder = -10;
      for (const m of list) {
        if (!this.mats.has(m)) this.mats.set(m, { colorWrite: m.colorWrite, transparent: m.transparent, depthWrite: m.depthWrite });
        m.colorWrite = false;
        m.transparent = false;
        m.depthWrite = true;
        m.needsUpdate = true;
      }
    });
    if (renderer) this.project(room, view, renderer, solid);
  }

  // 기준 눈 자리에서 방의 깊이를 한 번 찍어 두고(가려진 면을 알아내려고), 방의 재질을 그림을 비추는 재질로 바꾼다.
  private project(room: THREE.Object3D, view: DioramaCamera, renderer: THREE.WebGLRenderer, solid: THREE.Mesh[]): void {
    view.eyePose(this.projector);
    this.projector.updateProjectionMatrix();
    this.wrapUniforms.paintMatrix.value.multiplyMatrices(this.projector.projectionMatrix, this.projector.matrixWorldInverse);
    const sides = solid.map((mesh) => {
      const m = mesh.material as THREE.Material | THREE.Material[];
      return (Array.isArray(m) ? m[0] : m).side;
    });
    for (const mesh of solid) mesh.material = this.plain;
    const target = renderer.getRenderTarget();
    const shadows = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    room.updateMatrixWorld(true);
    renderer.setRenderTarget(this.depth);
    renderer.clear();
    renderer.render(room, this.projector);
    renderer.setRenderTarget(target);
    renderer.shadowMap.autoUpdate = shadows;
    solid.forEach((mesh, i) => {
      mesh.material = this.wrapMaterial(sides[i]);
    });
  }

  // 끈다. `gone` 이면 방이 이미 버려졌으니 되돌리지 않는다.
  disable(gone = false): void {
    if (!this.active) return;
    this.active = false;
    this.backdrop.visible = false;
    this.floor.visible = false;
    if (!gone) {
      for (const k of this.kept) {
        k.object.visible = k.visible;
        k.object.renderOrder = k.renderOrder;
        k.object.castShadow = k.cast;
        if (k.material) (k.object as THREE.Mesh).material = k.material;
      }
      for (const [m, was] of this.mats) {
        m.colorWrite = was.colorWrite;
        m.transparent = was.transparent;
        m.depthWrite = was.depthWrite;
        m.needsUpdate = true;
      }
    }
    this.kept = [];
    this.mats.clear();
  }
}
