// 디오라마를 내려다보는 고정 각도의 직교 카메라. 휠로 확대, 끌어서 이동(한계 있음).

import * as THREE from 'three';

// 시안: 주소의 ?yaw=·?pitch= 로 보는 각도를 바꿔 본다(도 단위).
const QUERY = new URLSearchParams(location.search);
const angle = (key: string, base: number): number => {
  const v = Number(QUERY.get(key));
  return (QUERY.has(key) && Number.isFinite(v) ? v : base) * (Math.PI / 180);
};
const YAW = angle('yaw', 45);
const PITCH = angle('pitch', 33);
// 시안(?view=guard): 방 안 높은 자리(라이프가드)에서 원근으로 본다. ?fov= 시야각, ?eye= 눈높이, ?at= 좌우 자리(-1 ~ 1).
const GUARD = QUERY.get('view') === 'guard';
const num = (key: string, base: number): number => {
  const v = Number(QUERY.get(key));
  return QUERY.has(key) && Number.isFinite(v) ? v : base;
};
const GUARD_FOV = num('fov', 62);
const GUARD_EYE = num('eye', 2.3);
const GUARD_AT = num('at', 0.55);
// 보는 곳(?tx=·?tz=, -1 ~ 1). 적지 않으면 창문 벽을 본다.
const GUARD_TX = num('tx', -GUARD_AT * 0.25);
const GUARD_TZ = num('tz', -1);
const DISTANCE = 30;
const MAX_ZOOM = 4.2;
const MIN_ZOOM = 0.82;

export interface Bounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  height: number;
}

export class DioramaCamera {
  readonly camera: THREE.OrthographicCamera | THREE.PerspectiveCamera = GUARD ? new THREE.PerspectiveCamera(GUARD_FOV, 1, 0.1, 80) : new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 80);
  // 카메라가 있는 쪽(수평 방향).
  readonly side: [number, number] = [Math.sin(YAW), Math.cos(YAW)];
  private readonly dir = new THREE.Vector3(Math.sin(YAW) * Math.cos(PITCH), Math.sin(PITCH), Math.cos(YAW) * Math.cos(PITCH));
  private readonly right = new THREE.Vector3(Math.cos(YAW), 0, -Math.sin(YAW));
  private readonly forward = new THREE.Vector3(-Math.sin(YAW), 0, -Math.cos(YAW));
  // 방 전체가 화면에 들어오는 보기 높이(세계 단위).
  private fitHeight = 10;
  private aspect = 1;
  private zoom = 1;
  private zoomTarget = 1;
  private readonly center = new THREE.Vector3();
  private readonly centerTarget = new THREE.Vector3();
  private readonly home = new THREE.Vector3();

  constructor(private bounds: Bounds) {
    this.setBounds(bounds);
  }

  // 방이 바뀌었다: 새 방 한가운데를 전체 보기로 잡는다(이어서 resize 를 불러 배율을 다시 맞춘다).
  setBounds(bounds: Bounds): void {
    this.bounds = bounds;
    this.home.set((bounds.minX + bounds.maxX) / 2, 0, (bounds.minZ + bounds.maxZ) / 2);
    this.center.copy(this.home);
    this.centerTarget.copy(this.home);
    this.zoom = this.zoomTarget = 1;
  }

  // 화면 크기가 바뀌면 방이 꼭 맞게 들어오도록 기준 배율을 다시 잡는다.
  resize(width: number, height: number): void {
    this.aspect = width / Math.max(1, height);
    const up = new THREE.Vector3().crossVectors(this.right, this.dir).negate();
    let minR = Infinity;
    let maxR = -Infinity;
    let minU = Infinity;
    let maxU = -Infinity;
    const b = this.bounds;
    const point = new THREE.Vector3();
    for (const x of [b.minX - 0.4, b.maxX + 0.3]) {
      for (const z of [b.minZ - 0.4, b.maxZ + 0.3]) {
        for (const y of [-0.5, b.height]) {
          // 앞쪽 두 벽은 없으므로 앞 모서리에서는 벽 높이를 세지 않는다.
          if (y > 0 && x > b.minX && z > b.minZ) continue;
          point.set(x, y, z);
          const r = point.dot(this.right);
          const u = point.dot(up);
          minR = Math.min(minR, r);
          maxR = Math.max(maxR, r);
          minU = Math.min(minU, u);
          maxU = Math.max(maxU, u);
        }
      }
    }
    const margin = 1.05;
    const needW = (maxR - minR) * margin;
    // 머리 위 이름표와 말풍선 몫으로 위쪽에 여유를 더 둔다.
    const needH = (maxU - minU) * margin + 0.7;
    this.fitHeight = Math.max(needH, needW / this.aspect);
    // 보이는 덩어리의 한가운데를 기준 중심으로 삼는다.
    const midR = (minR + maxR) / 2;
    const midU = (minU + maxU) / 2 + 0.3;
    this.home.copy(this.right).multiplyScalar(midR).addScaledVector(up, midU);
    // 중심점을 바닥(y = 0) 위로 내린다: 시선 방향으로 미끄러뜨린다.
    this.home.addScaledVector(this.dir, -this.home.y / this.dir.y);
    if (this.zoomTarget === 1) {
      this.center.copy(this.home);
      this.centerTarget.copy(this.home);
    }
    this.apply();
  }

  // 휠: 커서 아래 지점이 제자리에 있도록 확대한다. `nx`, `ny` 는 -1 ~ 1 의 화면 좌표.
  zoomBy(factor: number, nx: number, ny: number): void {
    const before = this.zoomTarget;
    const after = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, before * factor));
    if (after === before) return;
    const halfH = this.fitHeight / 2;
    const halfW = halfH * this.aspect;
    const shift = 1 / before - 1 / after;
    // 배율을 먼저 바꿔야 그 배율에 맞는 이동 한계가 적용된다(축소하면 방이 가운데로 돌아온다).
    this.zoomTarget = after;
    this.pan(nx * halfW * shift, ny * halfH * shift);
  }

  // 끌기: 화면 픽셀만큼 방을 민다.
  dragBy(dxPixels: number, dyPixels: number, viewHeight: number): void {
    const unitsPerPixel = this.fitHeight / this.zoomTarget / Math.max(1, viewHeight);
    this.pan(-dxPixels * unitsPerPixel, dyPixels * unitsPerPixel);
  }

  // 화면 오른쪽, 위쪽으로 그만큼(세계 단위) 중심을 옮긴다. 중심은 바닥 위에서만 움직인다.
  private pan(rightUnits: number, upUnits: number): void {
    this.centerTarget.addScaledVector(this.right, rightUnits);
    this.centerTarget.addScaledVector(this.forward, upUnits / Math.sin(PITCH));
    this.clamp();
  }

  private clamp(): void {
    const b = this.bounds;
    // 많이 확대할수록 멀리까지 갈 수 있다. 기본 배율에서는 거의 움직이지 않는다.
    const slack = Math.min(1, Math.max(0, (this.zoomTarget - 1) / 1.2));
    const reachX = ((b.maxX - b.minX) / 2 + 1) * slack + 0.6;
    const reachZ = ((b.maxZ - b.minZ) / 2 + 1) * slack + 0.6;
    this.centerTarget.x = Math.min(this.home.x + reachX, Math.max(this.home.x - reachX, this.centerTarget.x));
    this.centerTarget.z = Math.min(this.home.z + reachZ, Math.max(this.home.z - reachZ, this.centerTarget.z));
  }

  // 한 지점을 화면 가운데로 가져오며 그 배율로 맞춘다(없으면 처음 모습으로).
  focus(target: { x: number; z: number } | null, zoom = 1): void {
    if (!target) {
      this.zoomTarget = 1;
      this.centerTarget.copy(this.home);
      return;
    }
    this.zoomTarget = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
    // 머리 높이쯤이 가운데 오도록 조금 올려 잡는다.
    this.centerTarget.set(target.x, 0, target.z).addScaledVector(this.forward, 0.75 / Math.tan(PITCH));
    this.clamp();
  }

  // 부드럽게 따라간다. `instant` 면 바로 맞춘다. 아직 움직이는 중이면 true 를 돌려준다.
  update(dt: number, instant = false): boolean {
    const zoomGap = Math.abs(this.zoomTarget - this.zoom);
    const centerGap = this.center.distanceTo(this.centerTarget);
    if (zoomGap < 1e-4 && centerGap < 1e-4) return false;
    // 거의 다 왔으면 딱 맞춰 끝낸다(끝없이 조금씩 다가가며 그리지 않도록).
    const k = instant || (zoomGap < 0.002 && centerGap < 0.004) ? 1 : 1 - Math.exp(-dt * 10);
    this.zoom += (this.zoomTarget - this.zoom) * k;
    this.center.lerp(this.centerTarget, k);
    this.apply();
    return k < 1;
  }

  get zoomLevel(): number {
    return this.zoom;
  }

  private apply(): void {
    const halfH = this.fitHeight / 2;
    const halfW = halfH * this.aspect;
    const cam = this.camera;
    if (cam instanceof THREE.PerspectiveCamera) {
      // 앞쪽(벽 없는 쪽) 가장자리 안쪽에 서서 창문 벽을 본다.
      const b = this.bounds;
      const midX = (b.minX + b.maxX) / 2;
      const halfX = (b.maxX - b.minX) / 2;
      cam.aspect = this.aspect;
      cam.zoom = this.zoom;
      cam.position.set(midX + halfX * GUARD_AT, GUARD_EYE, b.maxZ - 0.3);
      cam.lookAt(midX + halfX * GUARD_TX, GUARD_EYE * 0.45, ((b.minZ + b.maxZ) / 2) + ((b.maxZ - b.minZ) / 2) * GUARD_TZ);
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld();
      return;
    }
    cam.left = -halfW;
    cam.right = halfW;
    cam.top = halfH;
    cam.bottom = -halfH;
    cam.zoom = this.zoom;
    cam.position.copy(this.center).addScaledVector(this.dir, DISTANCE);
    cam.lookAt(this.center);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
  }
}
