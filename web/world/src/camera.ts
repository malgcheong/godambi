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
// 방 앞 끝에서 눈까지의 거리. 주소의 `?eye=` 로 바꿔 볼 수 있다.
const EYE_OUT = QUERY.has('eye') && Number.isFinite(Number(QUERY.get('eye'))) ? Number(QUERY.get('eye')) : 2.5;
const num = (name: string, fallback: number): number => (QUERY.has(name) && Number.isFinite(Number(QUERY.get(name))) ? Number(QUERY.get(name)) : fallback);
// 눈 높이(방 높이에 대한 비율)와 내려다보는 각도. `?eyeh=`, `?dip=` 로 바꿔 볼 수 있다.
const EYE_HIGH = num('eyeh', 0.7);
const EYE_DIP = num('dip', 19) * (Math.PI / 180);
// 주소로 각을 정해 주지 않았으면 천장이 화면에 들어오지 않을 만큼 더 숙인다. 뒤 벽 꼭대기에서 이만큼 아래까지만 보인다.
const EYE_DIP_FIXED = QUERY.has('dip');
const EYE_TOP_GAP = 3 * (Math.PI / 180);
const EYE_WIDE = 84 * (Math.PI / 180);
// 세로 시야각의 한계. 세로로 긴 화면일수록 이 값까지 넓혀 더 뒤에서 보는 것처럼 보이게 한다. `?fovmax=` 로 바꿔 볼 수 있다(도).
const EYE_FOV_MAX = num('fovmax', 86) * (Math.PI / 180);
// 끌어서 고개를 돌리는 빠르기의 한계(좁은 화면에서 손가락을 따라가는 것보다 이만큼까지 더 빨리 돈다). `?turn=` 으로 바꿔 볼 수 있다.
const TURN_GAIN_MAX = num('turn', 2);
const TURN_YAW = 0.5;
const TURN_DOWN = 0.2;
// 기본 화면에서 고개를 위로 들 수 있는 각도. `?up=` 으로 바꿔 볼 수 있다(도).
const TURN_UP = num('up', 15) * (Math.PI / 180);
const EYE_MAX_ZOOM = 3;
export type Face = 'back' | 'left';
const DISTANCE = 30;
const MAX_ZOOM = 4.2;
const MIN_ZOOM = 0.82;
// 세로로 긴 화면에서는 방을 이만큼 더 크게 맞춘다(양 끝 모서리가 조금 잘리고, 끌거나 줄여서 본다). `?fill=` 로 바꿔 볼 수 있다.
const TALL_FILL = num('fill', 1.5);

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
  // 카메라가 있는 쪽(수평 방향).
  readonly side: [number, number] = [Math.sin(YAW), Math.cos(YAW)];
  private readonly dir = new THREE.Vector3(Math.sin(YAW) * Math.cos(PITCH), Math.sin(PITCH), Math.cos(YAW) * Math.cos(PITCH));
  private readonly right = new THREE.Vector3(Math.cos(YAW), 0, -Math.sin(YAW));
  private readonly forward = new THREE.Vector3(-Math.sin(YAW), 0, -Math.cos(YAW));
  // 방 전체가 화면에 들어오는 보기 높이(세계 단위).
  private fitHeight = 10;
  // 세로 화면에서 더 크게 맞춘 배율(가로 화면은 1).
  private fill = 1;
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
    const wide = needW / this.aspect;
    // 화면이 세로로 길수록 더 키운다(가로세로 비 0.8 부터 시작해 0.55 아래에서 다 키운다).
    const tall = Math.min(1, Math.max(0, (0.8 - this.aspect) / 0.25));
    this.fill = wide > needH ? 1 + (Math.min(TALL_FILL, wide / needH) - 1) * tall : 1;
    this.fitHeight = Math.max(needH, wide / this.fill);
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
    const after = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM / this.fill, before * factor));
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
      // 좁은 화면은 한 번에 보이는 폭이 좁아 손가락을 그대로 따라가면 여러 번 밀어야 한다. 넓은 화면에서 보이는 폭만큼 돌게 빠르기를 올린다.
      const half = this.eyeFov() / 2;
      const gain = Math.min(TURN_GAIN_MAX, Math.max(1, EYE_WIDE / 2 / Math.atan(Math.tan(half) * this.aspect)));
      const perPixel = (this.eyeFov() / this.zoomTarget / Math.max(1, viewHeight)) * gain;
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

  private clampTurn(): void {
    // 당겨 볼수록 더 멀리 돌릴 수 있다.
    const more = (this.zoomTarget - 1) * 0.18;
    // 좁은 화면은 한 번에 보이는 폭이 좁다. 그만큼 더 돌릴 수 있게 해서, 넓은 화면에서 보이는 곳(옆벽의 문)까지는 어느 화면에서나 닿게 한다.
    const half = this.eyeFov() / 2;
    const narrow = Math.max(0, EYE_WIDE / 2 - Math.atan(Math.tan(half) * this.aspect));
    const yaw = TURN_YAW + narrow + more;
    this.turnTarget.x = Math.min(yaw, Math.max(-yaw, this.turnTarget.x));
    // 위로는 기본 화면의 위쪽 끝에서 TURN_UP 만큼, 당겨 봐서 시야가 좁아진 만큼 더 들 수 있다.
    const up = TURN_UP + half - Math.atan(Math.tan(half) / this.zoomTarget);
    this.turnTarget.y = Math.min(up, Math.max(-TURN_DOWN - more, this.turnTarget.y));
  }

  // 안에서 볼 때의 세로 시야각: 가로로 넓게 보이도록 화면 비율에 맞춘다.
  private eyeFov(): number {
    const v = 2 * Math.atan(Math.tan(EYE_WIDE / 2) / Math.max(0.3, this.aspect));
    return Math.min(EYE_FOV_MAX, Math.max(40 * (Math.PI / 180), v));
  }

  // 안에서 볼 때 고개를 숙이는 각: 화면 위쪽 끝이 맞은편 벽 꼭대기 바로 아래에 닿게 해서 천장이 보이지 않게 한다.
  private eyeDip(): number {
    if (EYE_DIP_FIXED) return EYE_DIP;
    const b = this.bounds;
    const far = (this.face === 'back' ? b.maxZ - b.minZ : b.maxX - b.minX) + EYE_OUT;
    const top = Math.atan2(b.height * (1 - EYE_HIGH), far);
    return Math.max(EYE_DIP, this.eyeFov() / 2 - top + EYE_TOP_GAP);
  }

  // 안에서 볼 때 눈의 자리와 기본으로 보는 방향(y 축 회전).
  private eyeSpot(out: THREE.Vector3): number {
    const b = this.bounds;
    const y = b.height * EYE_HIGH;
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
    const slack = Math.min(1, Math.max(0, (this.zoomTarget * this.fill - 1) / 1.2));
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
      this.turnTarget.set(yaw, -Math.atan2(eye.y - 0.75, Math.hypot(dx, dz)) + this.eyeDip());
      this.clampTurn();
      return;
    }
    this.zoomTarget = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM / this.fill, zoom));
    // 머리 높이쯤이 가운데 오도록 조금 올려 잡는다.
    this.centerTarget.set(target.x, 0, target.z).addScaledVector(this.forward, 0.75 / Math.tan(PITCH));
    this.clamp();
  }

  // 부드럽게 따라간다. `instant` 면 바로 맞춘다. 아직 움직이는 중이면 true 를 돌려준다.
  update(dt: number, instant = false): boolean {
    const zoomGap = Math.abs(this.zoomTarget - this.zoom);
    const centerGap = this.center.distanceTo(this.centerTarget) + this.turn.distanceTo(this.turnTarget);
    if (zoomGap < 1e-4 && centerGap < 1e-4) return false;
    // 거의 다 왔으면 딱 맞춰 끝낸다(끝없이 조금씩 다가가며 그리지 않도록).
    const k = instant || (zoomGap < 0.002 && centerGap < 0.004) ? 1 : 1 - Math.exp(-dt * 10);
    this.zoom += (this.zoomTarget - this.zoom) * k;
    this.center.lerp(this.centerTarget, k);
    this.turn.lerp(this.turnTarget, k);
    this.apply();
    return k < 1;
  }

  // 안에서 볼 때 지금 고개를 왼쪽으로 돌린 각(라디안). 위에서 볼 때는 0.
  get yaw(): number {
    return this.inside ? this.turn.x : 0;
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
      cam.rotation.set(-this.eyeDip() + this.turn.y, base + this.turn.x, 0, 'YXZ');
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
