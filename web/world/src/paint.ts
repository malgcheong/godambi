// 그림 배경(시안, 주소의 ?paint=1): 수영장을 안에서 볼 때 방을 그리는 대신 받은 그림 한 장을 깐다.
//
// 안에서 보기는 눈 자리가 고정이라, 그 자리에서 본 그림을 눈앞에 세워 두면 고개를 돌리거나 당겨도 맞는다.
// 방의 물건은 색만 끄고 깊이는 그대로 써서, 캐릭터가 물과 물건 뒤에 가려지게 한다.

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
}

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

  // 밤에는 밤 그림이 낮 그림을 덮는다.
  setNight(night: number): void {
    const k = Math.min(1, Math.max(0, night));
    this.nightMat.blendAlpha = k;
    this.nightLayer.visible = k > 0.001;
    this.shadowMat.opacity = 0.24 - 0.1 * k;
  }

  // 켠다: 방(`room`)의 색을 끄고 그림을 세운다.
  enable(room: THREE.Object3D, view: DioramaCamera, bounds: { minX: number; maxX: number; minZ: number; maxZ: number }): void {
    this.disable();
    this.active = true;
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
