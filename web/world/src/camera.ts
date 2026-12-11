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
// 안에서 보기: 창 맞은편 벽 자리의 높은 곳(관람석)에서 원근으로 본다.
// 방 앞 끝에서 눈까지의 거리. 주소의 `?eye=` 로 바꿔 볼 수 있다. 한 장 그림(`?paint=1`)은 그림을 그린 자리(2.6)에 맞춘다.
const EYE_OUT_PAINT = QUERY.get('paint') === '1' || QUERY.get('paint') === 'flat';
const EYE_OUT = QUERY.has('eye') && Number.isFinite(Number(QUERY.get('eye'))) ? Number(QUERY.get('eye')) : EYE_OUT_PAINT ? 2.6 : 1.0;
const EYE_DIP = 17 * (Math.PI / 180);
const EYE_WIDE = 84 * (Math.PI / 180);
const TURN_YAW = 0.5;
const TURN_UP = 0.3;
const TURN_DOWN = 0.2;
const EYE_MAX_ZOOM = 3;
const SWAY_AIM = 9;
export type Face = 'back' | 'left';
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
  private readonly top = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 80);
  private readonly eye = new THREE.PerspectiveCamera(50, 1, 0.1, 80);
  private inside = false;
  private face: Face = 'back';
  // 안에서 볼 때 고개를 돌린 만큼(x: 왼쪽으로, y: 위로. 라디안).
  private readonly turn = new THREE.Vector2();
  private readonly turnTarget = new THREE.Vector2();
  // 그림 배경(시안): 그림이 덮는 시야각의 절반(라디안). 있으면 그림 밖이 보이지 않게 시야와 고개를 묶는다.
  private paint: { halfH: number; halfV: number; tight?: number } | null = null;
  // 그림을 방에 입혔을 때: 눈을 옆·위로 조금 옮긴 만큼(세계 단위). 옮겨도 방 한가운데를 계속 보게 고개를 맞춘다.
  private readonly sway = new THREE.Vector2();
  private readonly swayTarget = new THREE.Vector2();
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

  get camera(): THREE.OrthographicCamera | THREE.PerspectiveCamera {
    return this.inside ? this.eye : this.top;
  }

  get isInside(): boolean {
    return this.inside;
  }

  // 위에서 보기와 안에서 보기를 바꾼다. 바꾼 뒤 resize 를 불러 다시 맞춘다.
  setInside(on: boolean): void {
    this.inside = on;
    this.zoom = this.zoomTarget = 1;
    this.turn.set(0, 0);
    this.turnTarget.set(0, 0);
    this.center.copy(this.home);
    this.centerTarget.copy(this.home);
    this.aimSide();
    this.apply();
  }

  // 카메라가 있는 쪽을 맞춘다(캐릭터가 카메라를 볼 때 쓴다).
  private aimSide(): void {
    if (!this.inside) {
      this.side[0] = Math.sin(YAW);
      this.side[1] = Math.cos(YAW);
    } else if (this.face === 'back') {
      this.side[0] = 0;
      this.side[1] = 1;
    } else {
      this.side[0] = 1;
      this.side[1] = 0;
    }
  }

  // 방이 바뀌었다: 새 방 한가운데를 전체 보기로 잡는다(이어서 resize 를 불러 배율을 다시 맞춘다).
  setBounds(bounds: Bounds, face: Face = 'back'): void {
    this.bounds = bounds;
    this.face = face;
    this.turn.set(0, 0);
    this.turnTarget.set(0, 0);
    this.aimSide();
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
    if (this.inside) {
      const after = Math.min(EYE_MAX_ZOOM, Math.max(1, before * factor));
      if (after === before) return;
      // 커서 쪽으로 고개를 조금 돌려, 가리킨 곳이 커지게 한다.
      const halfV = Math.atan(Math.tan(this.eyeFov() / 2));
      const halfH = Math.atan(Math.tan(halfV) * this.aspect);
      const shift = 1 / before - 1 / after;
      this.zoomTarget = after;
      this.turnTarget.x -= nx * halfH * shift;
      this.turnTarget.y += ny * halfV * shift;
      this.clampTurn();
      return;
    }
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
    if (this.inside) {
      const perPixel = this.eyeFov() / this.zoomTarget / Math.max(1, viewHeight);
      this.turnTarget.x += dxPixels * perPixel;
      this.turnTarget.y += dyPixels * perPixel;
      this.clampTurn();
      return;
    }
    const unitsPerPixel = this.fitHeight / this.zoomTarget / Math.max(1, viewHeight);
    this.pan(-dxPixels * unitsPerPixel, dyPixels * unitsPerPixel);
  }

  // 화면 오른쪽, 위쪽으로 그만큼(세계 단위) 중심을 옮긴다. 중심은 바닥 위에서만 움직인다.
  private pan(rightUnits: number, upUnits: number): void {
    this.centerTarget.addScaledVector(this.right, rightUnits);
    this.centerTarget.addScaledVector(this.forward, upUnits / Math.sin(PITCH));
    this.clamp();
  }

  setPaint(paint: { halfH: number; halfV: number; tight?: number } | null): void {
    this.paint = paint;
    this.swayTarget.set(0, 0);
    this.sway.set(0, 0);
    this.clampTurn();
    this.apply();
  }

  // 눈을 옆(x)·위(y)로 옮긴다(세계 단위). 안에서 볼 때만 쓴다.
  setSway(x: number, y: number): void {
    if (!this.inside) return;
    this.swayTarget.set(x, y);
  }

  // 고개를 돌리지 않은 기준 눈 자리와 방향을 그 카메라에 넣는다(그림을 비추는 자리).
  eyePose(cam: THREE.Object3D): void {
    const base = this.eyeSpot(cam.position);
    cam.rotation.set(-EYE_DIP, base, 0, 'YXZ');
    cam.updateMatrixWorld(true);
  }

  // 그림 배경 판을 눈앞 `dist` 거리에, 고개를 돌리지 않았을 때의 시야에 꼭 맞게 놓는다.
  placeBackdrop(mesh: THREE.Object3D, dist: number, halfH: number, halfV: number): void {
    const eye = new THREE.Vector3();
    const base = this.eyeSpot(eye);
    mesh.rotation.set(-EYE_DIP, base, 0, 'YXZ');
    mesh.updateMatrix();
    const dir = new THREE.Vector3(0, 0, -1).applyEuler(mesh.rotation);
    mesh.position.copy(eye).addScaledVector(dir, dist);
    mesh.scale.set(2 * dist * Math.tan(halfH), 2 * dist * Math.tan(halfV), 1);
  }

  private clampTurn(): void {
    if (this.paint) {
      const half = this.eyeFov() / 2;
      const viewV = Math.atan(Math.tan(half) / this.zoomTarget);
      const viewH = Math.atan((Math.tan(half) * this.aspect) / this.zoomTarget);
      // 고개를 비스듬히 돌리면 모서리가 먼저 그림 밖으로 나가므로 조금 덜 돌게 한다.
      const yaw = Math.max(0, (this.paint.halfH - viewH) * 0.86);
      const pitch = Math.max(0, (this.paint.halfV - viewV) * 0.86);
      this.turnTarget.x = Math.min(yaw, Math.max(-yaw, this.turnTarget.x));
      this.turnTarget.y = Math.min(pitch, Math.max(-pitch, this.turnTarget.y));
      return;
    }
    // 당겨 볼수록 더 멀리 돌릴 수 있다.
    const more = (this.zoomTarget - 1) * 0.18;
    this.turnTarget.x = Math.min(TURN_YAW + more, Math.max(-TURN_YAW - more, this.turnTarget.x));
    this.turnTarget.y = Math.min(TURN_UP, Math.max(-TURN_DOWN - more, this.turnTarget.y));
  }

  // 안에서 볼 때의 세로 시야각: 가로로 넓게 보이도록 화면 비율에 맞춘다.
  private eyeFov(): number {
    const v = 2 * Math.atan(Math.tan(EYE_WIDE / 2) / Math.max(0.3, this.aspect));
    if (this.paint) {
      // 눈을 옮겨도 그림 밖이 보이지 않게 조금 좁게 본다.
      const tight = this.paint.tight ?? 1;
      return 2 * Math.atan(Math.tan(Math.min(v, 2 * this.paint.halfV) / 2) * tight);
    }
    return Math.min(64 * (Math.PI / 180), Math.max(40 * (Math.PI / 180), v));
  }

  // 안에서 볼 때 눈의 자리와 기본으로 보는 방향(y 축 회전).
  private eyeSpot(out: THREE.Vector3): number {
    const b = this.bounds;
    const y = Math.min(2.4, b.height * 0.7);
    if (this.face === 'back') {
      out.set((b.minX + b.maxX) / 2, y, b.maxZ + EYE_OUT);
      return 0;
    }
    out.set(b.maxX + EYE_OUT, y, (b.minZ + b.maxZ) / 2);
    return Math.PI / 2;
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
      this.turnTarget.set(0, 0);
      return;
    }
    if (this.inside) {
      // 그쪽으로 고개를 돌리고 조금 당긴다.
      const eye = new THREE.Vector3();
      const base = this.eyeSpot(eye);
      const dx = target.x - eye.x;
      const dz = target.z - eye.z;
      let yaw = Math.atan2(-dx, -dz) - base;
      yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
      this.zoomTarget = Math.min(EYE_MAX_ZOOM, Math.max(1, zoom * 0.8));
      this.turnTarget.set(yaw, -Math.atan2(eye.y - 0.75, Math.hypot(dx, dz)) + EYE_DIP);
      this.clampTurn();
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
    const centerGap = this.center.distanceTo(this.centerTarget) + this.turn.distanceTo(this.turnTarget) + this.sway.distanceTo(this.swayTarget);
    if (zoomGap < 1e-4 && centerGap < 1e-4) return false;
    // 거의 다 왔으면 딱 맞춰 끝낸다(끝없이 조금씩 다가가며 그리지 않도록).
    const k = instant || (zoomGap < 0.002 && centerGap < 0.004) ? 1 : 1 - Math.exp(-dt * 10);
    this.zoom += (this.zoomTarget - this.zoom) * k;
    this.center.lerp(this.centerTarget, k);
    this.turn.lerp(this.turnTarget, k);
    // 눈은 고개보다 천천히 따라간다.
    this.sway.lerp(this.swayTarget, k < 1 ? k * 0.45 : 1);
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
      const base = this.eyeSpot(cam.position);
      cam.aspect = this.aspect;
      cam.fov = this.eyeFov() * (180 / Math.PI);
      cam.zoom = this.zoom;
      // 옮긴 눈은 앞쪽 SWAY_AIM 거리의 한 점을 계속 본다.
      cam.position.x += Math.cos(base) * this.sway.x;
      cam.position.z -= Math.sin(base) * this.sway.x;
      cam.position.y += this.sway.y;
      cam.rotation.set(-EYE_DIP + this.turn.y - Math.atan(this.sway.y / SWAY_AIM), base + this.turn.x + Math.atan(this.sway.x / SWAY_AIM), 0, 'YXZ');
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
