// 방에서 캐릭터를 집어 옮기는 손, 그리고 세션을 합칠 때 쏙 들어가는 움직임.
//
// 캐릭터는 매 프레임 스스로 자리(시뮬레이션이 정한 곳)를 잡는다. 손은 그 뒤에 덮어써서 옮긴다.
//   held   마우스로 머리를 잡고 있다: 손(커서)을 용수철로 따라오고, 몸은 시계추처럼 흔들린다.
//   parked 확인 카드가 떠 있는 동안: 받을 세션 머리 위에 떠서 기다린다. 받을 세션은 올려다보며 팔을 든다.
//   return 놓았거나 그만뒀다: 내려놓을 자리(빈 곳에 놓았으면 그 아래, 그만뒀으면 원래 자리)로
//          살짝 떠올랐다 떨어져 내려앉고 출렁인다. 내려앉을 자리는 매 프레임 캐릭터가 스스로 잡은 자리다.
// 합치기가 확정되어 세션이 없어지면(leave) 받을 세션 위로 날아가 쏙 빨려 들어가고, 받은 세션은 출렁이며
// 그 색으로 번쩍이고 반짝이가 터진다. 예고 없이 없어진 세션(지우기 등)은 퐁 하고 사라진다.
// 출입문 앞에 놓으면 지울지 묻는 동안 문 앞에 떠서 기다리고(문은 열려 있다), 지우기가 확정되면 문 밖으로 나간다.

import * as THREE from 'three';
import type { CharacterInput } from './character';
import type { Avatar } from './ghost';

// 서 있을 때 캐릭터 뿌리(바닥)에서 머리 꼭대기(손이 잡는 곳)까지.
const PIVOT = 0.78;
// 들고 있을 때 머리 꼭대기 높이(바닥에서).
const HOLD_Y = 1.5;
// 들린 캐릭터는 방 앞쪽(카메라 쪽)으로는 바닥 끝을 조금 넘어가도 된다. 뒤쪽은 벽 안에 둔다.
const FRONT_SLACK = 0.9;
const BACK_MARGIN = 0.3;
// 받을 세션 위에서 기다릴 때 그 머리 꼭대기보다 더 높이.
const PARK_UP = 0.62;
// 손을 따라오는 용수철(조금 덜 막아서 살짝 지나쳤다 돌아온다).
const FOLLOW_K = 150;
const FOLLOW_DAMP = 17;
// 시계추: 흔들림 빠르기(ω²), 잦아드는 정도, 손의 가속이 기울기로 바뀌는 비율, 가장 크게 기울 수 있는 각.
const SWING_W2 = 20;
const SWING_DAMP = 2.6;
const SWING_GAIN = 0.55;
const SWING_MAX = 0.8;
// 받을 세션을 찾는 거리(바닥에서, m).
const NEAR = 0.58;
// 제자리에서 이만큼 넘게 옮겨야 받을 세션을 찾는다(집자마자 옆자리 세션이 골라지지 않게).
const LEAVE_HOME = 0.45;
// 들린 캐릭터가 출입문 자리(바닥)에서 이만큼 안에 있으면 문에 가져다 댄 것으로 친다(m).
const DOOR_REACH = 0.9;
// 문 앞에서 기다릴 때 머리 꼭대기 높이(바닥에서).
const DOOR_PARK_Y = 1.2;

type Phase = 'held' | 'parked' | 'return';

interface Hold {
  id: string;
  avatar: Avatar;
  phase: Phase;
  // 머리 꼭대기(잡은 곳)의 자리와 빠르기.
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  // 손이 가리키는 머리 꼭대기 자리.
  aim: THREE.Vector3;
  // 시계추 기울기(세계 X 축·Z 축 둘레)와 그 빠르기.
  tiltX: number;
  tiltZ: number;
  tiltVX: number;
  tiltVZ: number;
  yaw: number;
  // 위에 떠 있는(받을) 세션.
  over: string | null;
  // 출입문 앞으로 끌려가 있다(지우기).
  doorward: boolean;
  // 집은 순간 손(커서 광선이 들고 있는 높이와 만나는 점)과 머리 사이의 바닥 방향 거리.
  // 이만큼을 계속 지켜서, 집으면 제자리에서 곧장 위로 들리고 그 뒤로 손을 따라온다.
  grip: THREE.Vector2 | null;
  // return: 출발점, 흐른 시간, 걸릴 시간.
  from: THREE.Vector3;
  t: number;
  dur: number;
}

interface Leaving {
  id: string;
  avatar: Avatar;
  input: CharacterInput;
  kind: 'merge' | 'poof' | 'exit';
  into: string | null;
  stage: 'fly' | 'dive';
  t: number;
  dur: number;
  from: THREE.Vector3;
  pos: THREE.Vector3;
  yaw: number;
  tiltX: number;
  tiltZ: number;
}

export interface MergeAsk {
  from: string;
  into: string;
  sending: boolean;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const smooth = (t: number): number => t * t * (3 - 2 * t);
const easeInOut = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const angleTo = (from: number, to: number): number => Math.atan2(Math.sin(to - from), Math.cos(to - from));

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const tmpQ = new THREE.Quaternion();
const yawQ = new THREE.Quaternion();
const tmpE = new THREE.Euler();
const tmpV = new THREE.Vector3();
const prevVel = new THREE.Vector3();
const accel = new THREE.Vector3();
const goal = new THREE.Vector3();

// ---------- 반짝이와 퍼지는 고리 ----------

interface Spark {
  p: THREE.Vector3;
  v: THREE.Vector3;
  age: number;
  life: number;
  size: number;
  spin: number;
  color: THREE.Color;
}
interface Ring {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  life: number;
  grow: number;
  alpha: number;
}

const SPARK_MAX = 96;
const RING_POOL = 4;

class Effects {
  private readonly sparks: Spark[] = [];
  private readonly mesh: THREE.InstancedMesh;
  private readonly rings: Ring[] = [];
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly s = new THREE.Vector3();
  private readonly e = new THREE.Euler();

  constructor(scene: THREE.Scene) {
    const geo = new THREE.OctahedronGeometry(1, 0);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    this.mesh = new THREE.InstancedMesh(geo, mat, SPARK_MAX);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.userData.noAO = true;
    this.mesh.renderOrder = 6;
    this.mesh.setColorAt(0, new THREE.Color(0xffffff));
    scene.add(this.mesh);
    // 고리는 미리 만들어 둔다(구석 그늘 계산에서 빼는 목록을 처음에 한 번 모으기 때문).
    const ringGeo = new THREE.RingGeometry(0.3, 0.37, 48);
    for (let i = 0; i < RING_POOL; i++) {
      const ringMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, toneMapped: false });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.userData.noAO = true;
      ring.renderOrder = 5;
      ring.visible = false;
      scene.add(ring);
      this.rings.push({ mesh: ring, mat: ringMat, age: 0, life: 0, grow: 1, alpha: 0 });
    }
  }

  // 한 점에서 반짝이를 사방으로 터뜨린다.
  burst(at: THREE.Vector3, colors: number[], count: number, power: number): void {
    for (let i = 0; i < count; i++) {
      if (this.sparks.length >= SPARK_MAX) this.sparks.shift();
      const a = Math.random() * Math.PI * 2;
      const out = (0.6 + Math.random() * 0.9) * power;
      this.sparks.push({
        p: at.clone().add(new THREE.Vector3(Math.cos(a) * 0.08, Math.random() * 0.1, Math.sin(a) * 0.08)),
        v: new THREE.Vector3(Math.cos(a) * out, (1.1 + Math.random() * 1.5) * power, Math.sin(a) * out),
        age: 0,
        life: 0.65 + Math.random() * 0.5,
        size: 0.05 + Math.random() * 0.05,
        spin: (Math.random() - 0.5) * 14,
        color: new THREE.Color(colors[i % colors.length]),
      });
    }
  }

  // 바닥에 둥근 고리가 퍼지며 옅어진다.
  ring(at: THREE.Vector3, color: number, grow: number, life: number, alpha: number): void {
    const ring = this.rings.reduce((a, b) => (a.age / Math.max(a.life, 1e-3) >= b.age / Math.max(b.life, 1e-3) ? a : b));
    const free = this.rings.find((r) => !r.mesh.visible) ?? ring;
    free.mesh.position.set(at.x, 0.03, at.z);
    free.mat.color.set(color);
    free.age = 0;
    free.life = life;
    free.grow = grow;
    free.alpha = alpha;
    free.mesh.visible = true;
  }

  tick(dt: number): boolean {
    let live = 0;
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i];
      s.age += dt;
      if (s.age >= s.life) {
        this.sparks.splice(i, 1);
        continue;
      }
      s.v.y -= 4.2 * dt;
      s.v.multiplyScalar(Math.exp(-dt * 1.6));
      s.p.addScaledVector(s.v, dt);
      if (s.p.y < 0.02) {
        s.p.y = 0.02;
        s.v.y = Math.abs(s.v.y) * 0.3;
      }
    }
    for (const s of this.sparks) {
      const left = 1 - s.age / s.life;
      // 처음에 반짝 커졌다가 줄어든다.
      const k = s.size * Math.min(1, s.age * 18) * Math.sqrt(left);
      this.e.set(s.age * s.spin, s.age * s.spin * 0.7, 0);
      this.q.setFromEuler(this.e);
      this.s.set(k, k * 1.5, k);
      this.m.compose(s.p, this.q, this.s);
      this.mesh.setMatrixAt(live, this.m);
      this.mesh.setColorAt(live, s.color);
      live++;
    }
    this.mesh.count = live;
    if (live > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
      if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    }
    let rings = false;
    for (const r of this.rings) {
      if (!r.mesh.visible) continue;
      r.age += dt;
      const u = r.age / r.life;
      if (u >= 1) {
        r.mesh.visible = false;
        continue;
      }
      const k = 1 + (r.grow - 1) * (1 - (1 - u) ** 3);
      r.mesh.scale.set(k, k, 1);
      r.mat.opacity = r.alpha * (1 - u) ** 1.5;
      rings = true;
    }
    return live > 0 || rings;
  }
}

// ---------- 손 ----------

export class Hand {
  private readonly holds = new Map<string, Hold>();
  private readonly leaving: Leaving[] = [];
  // 캐릭터마다 이번 프레임에 스스로 잡은 자리(바닥)와 받은 입력.
  private readonly homes = new Map<string, THREE.Vector3>();
  private readonly inputs = new Map<string, CharacterInput>();
  // 「합치기」 를 눌러 답을 기다리는 중(이 세션이 곧 없어지면 받을 세션으로 빨려 들어간다).
  private expect: { from: string; into: string } | null = null;
  // 출입문(바닥 자리)과 문 밖 방향. 없으면 문으로 내보내기를 하지 않는다.
  private door: { at: THREE.Vector3; out: THREE.Vector3 } | null = null;
  // 지우기가 확정되어 문 밖으로 나갈 세션.
  private readonly exiting = new Set<string>();
  // 받을 준비를 하고 있는(올려다보는) 세션과, 다 받고 좋아하는 세션(남은 시간).
  private beckoning: string | null = null;
  private readonly happy = new Map<string, number>();
  private readonly fx: Effects;
  private camYaw = 0;
  private readonly camDir: [number, number] = [0, 1];
  // 들린 캐릭터 바로 아래 바닥의 둥근 그림자(높이 떠 있다는 것이 보이게). 이번 프레임에 쓴 수.
  private readonly shadows: THREE.Mesh[] = [];
  private shadowsUsed = 0;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly get: (id: string) => Avatar | undefined,
    private bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
  ) {
    this.fx = new Effects(scene);
    // 가운데가 진하고 가장자리로 갈수록 옅어지는 둥근 그림자.
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const g = canvas.getContext('2d');
    if (g) {
      const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      grad.addColorStop(0, 'rgba(40,30,40,0.7)');
      grad.addColorStop(0.55, 'rgba(40,30,40,0.38)');
      grad.addColorStop(1, 'rgba(40,30,40,0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, 64, 64);
    }
    const tex = new THREE.CanvasTexture(canvas);
    const geo = new THREE.PlaneGeometry(0.72, 0.72);
    for (let i = 0; i < 3; i++) {
      const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0 });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.userData.noAO = true;
      mesh.renderOrder = 3;
      mesh.visible = false;
      scene.add(mesh);
      this.shadows.push(mesh);
    }
  }

  // 머리 꼭대기가 `top` 에 있는 들린 캐릭터 아래에 그림자를 깐다. 높을수록 넓고 옅다.
  private shadowAt(top: THREE.Vector3, scale: number, floorY: number): void {
    const mesh = this.shadows[this.shadowsUsed];
    if (!mesh) return;
    this.shadowsUsed++;
    const high = clamp((top.y - PIVOT - floorY) / (HOLD_Y - PIVOT), 0, 1.6);
    const k = (0.85 + 0.35 * high) * scale;
    mesh.position.set(top.x, floorY + 0.025, top.z);
    mesh.scale.set(k, k, 1);
    (mesh.material as THREE.MeshBasicMaterial).opacity = clamp(high * 2.5, 0, 1) * (1 - 0.35 * Math.min(1, high)) * scale;
    mesh.visible = true;
  }

  // 마우스로 집기 시작한다.
  grab(id: string): void {
    const avatar = this.get(id);
    if (!avatar) return;
    for (const [other, hold] of this.holds) if (other !== id && hold.phase !== 'return') this.release(other);
    const hold = this.holds.get(id) ?? this.newHold(id, avatar);
    hold.phase = 'held';
    hold.over = null;
    hold.doorward = false;
    hold.grip = null;
    // 확 끌어올리는 느낌: 위로 한 번 튕긴다.
    hold.vel.y += 2.6;
    avatar.bump?.(0.25);
    avatar.setHover?.(false);
  }

  // 손이 가리키는 곳(화면 광선)을 받는다. 들고 있는 높이의 평면과 만나는 점으로 옮긴다.
  aim(id: string, ray: THREE.Ray): void {
    const hold = this.holds.get(id);
    if (!hold || hold.phase !== 'held' || Math.abs(ray.direction.y) < 1e-4) return;
    const t = (HOLD_Y - ray.origin.y) / ray.direction.y;
    if (t <= 0) return;
    ray.at(t, hold.aim);
    if (!hold.grip) hold.grip = new THREE.Vector2(hold.pos.x - hold.aim.x, hold.pos.z - hold.aim.z);
    hold.aim.x += hold.grip.x;
    hold.aim.z += hold.grip.y;
    // 카메라 쪽(앞)으로는 조금 넘어가도 되고, 뒤쪽 벽은 넘지 않는다.
    const b = this.bounds;
    const [fx, fz] = this.camDir;
    hold.aim.x = clamp(hold.aim.x, b.minX + (fx > 0 ? BACK_MARGIN : -FRONT_SLACK), b.maxX + (fx > 0 ? FRONT_SLACK : -BACK_MARGIN));
    hold.aim.z = clamp(hold.aim.z, b.minZ + (fz > 0 ? BACK_MARGIN : -FRONT_SLACK), b.maxZ + (fz > 0 ? FRONT_SLACK : -BACK_MARGIN));
  }

  // 든 채로 카메라가 고개를 돌렸다(안에서 보기): 잡은 자리의 어긋남도 같이 돌려, 화면에서 손가락 아래에 그대로 있게 한다.
  turnGrip(id: string, angle: number): void {
    const grip = this.holds.get(id)?.grip;
    if (!grip) return;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    grip.set(grip.x * cos + grip.y * sin, -grip.x * sin + grip.y * cos);
  }

  // 들고 있는 캐릭터 아래(바닥에서 가까운) 다른 세션.
  nearest(id: string): string | null {
    const hold = this.holds.get(id);
    if (!hold) return null;
    const own = this.homes.get(id);
    if (own && Math.hypot(own.x - hold.pos.x, own.z - hold.pos.z) < LEAVE_HOME) return null;
    let best: string | null = null;
    let bestD = NEAR;
    for (const [other, home] of this.homes) {
      if (other === id || !this.get(other)) continue;
      const d = Math.hypot(home.x - hold.pos.x, home.z - hold.pos.z);
      if (d < bestD) {
        bestD = d;
        best = other;
      }
    }
    return best;
  }

  // 제자리에서 충분히 옮겼는가(아직이면 받을 세션을 고르지 않는다).
  away(id: string): boolean {
    const hold = this.holds.get(id);
    const own = this.homes.get(id);
    return Boolean(hold && own && Math.hypot(own.x - hold.pos.x, own.z - hold.pos.z) >= LEAVE_HOME);
  }

  // 들고 있는 캐릭터가 지금 어느 세션 위에 있는지(그 위로 살짝 끌려가고, 아래를 내려다본다).
  setOver(id: string, over: string | null): void {
    const hold = this.holds.get(id);
    if (hold && hold.phase === 'held') hold.over = over;
  }

  // 출입문 자리와 문 밖 방향(바닥 평면).
  setDoor(x: number, z: number, outX: number, outZ: number): void {
    this.door = { at: new THREE.Vector3(x, 0, z), out: new THREE.Vector3(outX, 0, outZ).normalize() };
  }

  // 들고 있는 캐릭터를 출입문에 가져다 댔는가.
  atDoor(id: string): boolean {
    const hold = this.holds.get(id);
    if (!hold || hold.phase !== 'held' || !this.door || !this.away(id)) return false;
    return Math.hypot(hold.pos.x - this.door.at.x, hold.pos.z - this.door.at.z) < DOOR_REACH;
  }

  // 들고 있는 캐릭터를 문 앞으로 끌어당긴다(문에 가져다 댄 동안).
  setDoorward(id: string, on: boolean): void {
    const hold = this.holds.get(id);
    if (hold && hold.phase === 'held') hold.doorward = on && this.door !== null;
  }

  // 문 앞에 띄워 둔다(지울지 묻는 창이 떠 있는 동안).
  parkDoor(id: string): void {
    const avatar = this.get(id);
    if (!avatar || !this.door) return;
    for (const [other, hold] of this.holds) if (other !== id && hold.phase !== 'return') this.release(other);
    const was = this.holds.get(id);
    const hold = was ?? this.newHold(id, avatar);
    hold.phase = 'parked';
    hold.over = null;
    hold.doorward = true;
    this.holds.set(id, hold);
  }

  // 지우기가 확정됐다(on): 이 세션이 없어지면 문 밖으로 나간다. 데몬이 거절하면 거둔다.
  exit(id: string, on = true): void {
    if (on) this.exiting.add(id);
    else this.exiting.delete(id);
  }

  // 문 앞에서 기다리거나 문으로 나가는 중인 캐릭터가 있다(문을 열어 둔다).
  doorBusy(): boolean {
    for (const hold of this.holds.values()) if (hold.doorward && hold.phase !== 'return') return true;
    return this.leaving.some((l) => l.kind === 'exit');
  }

  // 받을 세션 위에 띄워 둔다(확인 카드가 떠 있는 동안).
  park(id: string, into: string): void {
    const avatar = this.get(id);
    if (!avatar || !this.get(into)) return;
    for (const [other, hold] of this.holds) if (other !== id && hold.phase !== 'return') this.release(other);
    const was = this.holds.get(id);
    const hold = was ?? this.newHold(id, avatar);
    if (!was || was.phase === 'return') {
      hold.vel.y += 2.2;
      avatar.bump?.(0.2);
    }
    hold.phase = 'parked';
    hold.over = into;
    hold.doorward = false;
    this.holds.set(id, hold);
    this.setBeckon(into);
  }

  // 들고 있는 캐릭터 바로 아래 바닥 자리(빈 곳에 내려놓을 때 쓴다).
  below(id: string): { x: number; z: number } | null {
    const hold = this.holds.get(id);
    return hold && hold.phase === 'held' ? { x: hold.pos.x, z: hold.pos.z } : null;
  }

  // 놓는다: 캐릭터가 스스로 잡는 자리(원래 자리, 또는 `to` 에 내려놓았으면 그곳)로 내려앉는다.
  release(id: string, to: { x: number; z: number } | null = null): void {
    const hold = this.holds.get(id);
    if (!hold || hold.phase === 'return') return;
    hold.phase = 'return';
    hold.from.copy(hold.pos);
    hold.t = 0;
    const home = to ?? this.homes.get(id);
    const far = home ? Math.hypot(home.x - hold.pos.x, home.z - hold.pos.z) : 0;
    hold.dur = clamp(0.42 + far * 0.13, 0.42, 0.85);
    if (this.beckoning === hold.over) this.setBeckon(null);
    hold.over = null;
    hold.doorward = false;
    this.exiting.delete(id);
  }

  // 확인 카드의 상태(화면이 알려 줌). 카드가 떠 있는 동안 합칠 세션을 받을 세션 위에 띄워 둔다.
  ask(ask: MergeAsk | null): void {
    this.expect = ask && ask.sending ? { from: ask.from, into: ask.into } : null;
    for (const [id, hold] of this.holds) {
      if (hold.phase !== 'parked' || hold.doorward) continue;
      if (!ask || ask.from !== id || ask.into !== hold.over) this.release(id);
    }
    if (ask) {
      const hold = this.holds.get(ask.from);
      if (hold?.phase !== 'held' && !(hold?.phase === 'parked' && hold.over === ask.into)) this.park(ask.from, ask.into);
    } else if (!this.leaving.some((l) => l.kind === 'merge')) {
      this.setBeckon(null);
    }
  }

  // 세션이 방에서 없어졌다. 손이 맡아서 사라지는 움직임을 보여 주면 참(그동안 장면에 남겨 둔다).
  leave(id: string, avatar: Avatar): boolean {
    const input = this.inputs.get(id);
    const home = this.homes.get(id);
    if (!input || !home) return false;
    const hold = this.holds.get(id);
    this.holds.delete(id);
    const merging = this.expect && this.expect.from === id && this.get(this.expect.into) ? this.expect.into : null;
    const exiting = !merging && this.exiting.delete(id) && this.door !== null;
    const pos = hold ? hold.pos.clone() : avatar.top ? avatar.top(new THREE.Vector3()) : home.clone().setY(PIVOT);
    const leaving: Leaving = {
      id,
      avatar,
      input,
      kind: merging ? 'merge' : exiting ? 'exit' : 'poof',
      into: merging,
      stage: 'fly',
      t: 0,
      dur: 0,
      from: pos.clone(),
      pos,
      yaw: hold ? hold.yaw : avatar.root.rotation.y,
      tiltX: hold?.tiltX ?? 0,
      tiltZ: hold?.tiltZ ?? 0,
    };
    if (merging) {
      this.expect = null;
      this.setBeckon(merging);
      const top = this.top(merging);
      // 이미 그 위에 떠 있으면 바로 들어가고, 멀리 있으면 날아간다.
      const far = top ? Math.hypot(top.x - pos.x, top.z - pos.z) + Math.abs(top.y + PARK_UP - pos.y) : 0;
      leaving.dur = far < 0.15 ? 0.08 : clamp(0.45 + far * 0.12, 0.45, 0.8);
      avatar.carry?.('held', 1);
    } else if (exiting && this.door) {
      // 문 앞(문턱 조금 안쪽)으로 내려가서 문 밖으로 걸어 나간다.
      const far = Math.hypot(this.door.at.x - pos.x, this.door.at.z - pos.z) + Math.abs(pos.y - PIVOT);
      leaving.dur = clamp(0.35 + far * 0.15, 0.35, 0.7);
      avatar.carry?.('held', 1);
    } else {
      leaving.dur = 0.38;
      avatar.carry?.('dive', 0);
    }
    this.leaving.push(leaving);
    return true;
  }

  // 캐릭터를 새로 만들었다(생김새가 바뀜). 예전 몸을 붙들고 있으면 놓는다.
  // 방이 바뀌었다(내려놓을 수 있는 범위가 달라진다).
  setBounds(bounds: { minX: number; maxX: number; minZ: number; maxZ: number }): void {
    this.bounds = bounds;
  }

  forget(id: string): void {
    this.holds.delete(id);
  }

  // 지금 손이 붙들고 있는가(들기·기다리기·돌아가기).
  holding(id: string): boolean {
    return this.holds.has(id);
  }

  // 캐릭터가 스스로 자리를 잡은 직후에 부른다. 손에 들려 있으면 그 자리를 덮어쓴다.
  apply(id: string, avatar: Avatar, input: CharacterInput, dt: number): void {
    this.camYaw = Math.atan2(input.cameraDir[0], input.cameraDir[1]);
    this.camDir[0] = input.cameraDir[0];
    this.camDir[1] = input.cameraDir[1];
    this.inputs.set(id, input);
    const home = this.homes.get(id) ?? new THREE.Vector3();
    home.copy(avatar.root.position);
    this.homes.set(id, home);
    const hold = this.holds.get(id);
    if (!hold) return;
    if (hold.avatar !== avatar) {
      this.holds.delete(id);
      return;
    }
    const facing = avatar.root.rotation.y;
    if (hold.phase === 'held' || hold.phase === 'parked') {
      if (hold.doorward && this.door) {
        goal.copy(this.door.at);
        goal.y = DOOR_PARK_Y + 0.04 * Math.sin(performance.now() / 380);
        if (hold.phase === 'held') goal.lerp(hold.aim, 0.45);
      } else if (hold.phase === 'parked' || hold.over) {
        const top = hold.over ? this.top(hold.over) : null;
        if (top) {
          goal.copy(top);
          goal.y += PARK_UP + 0.04 * Math.sin(performance.now() / 380);
          // 마우스로 들고 있을 때는 손 자리와 받을 세션 위 사이로 끌려간다.
          if (hold.phase === 'held') goal.lerp(hold.aim, 0.45);
        } else goal.copy(hold.aim);
      } else goal.copy(hold.aim);
      this.follow(hold, goal, dt);
      this.swing(hold, dt, 1);
      hold.yaw += angleTo(hold.yaw, this.camYaw) * (1 - Math.exp(-dt * 6));
      avatar.carry?.(hold.over || hold.doorward ? 'reach' : 'held', hold.vel.length());
      this.place(avatar, hold.pos, hold, hold.yaw, 1);
      this.shadowAt(hold.pos, 1, 0);
      return;
    }
    // 돌아가기: 살짝 떠올랐다가 점점 빨리 떨어져 제자리에 내려앉는다.
    hold.t += dt;
    const u = Math.min(1, hold.t / hold.dur);
    prevVel.copy(hold.vel);
    tmpV.copy(hold.pos);
    const homeTopY = home.y + PIVOT;
    hold.pos.x = mix(hold.from.x, home.x, easeInOut(u));
    hold.pos.z = mix(hold.from.z, home.z, easeInOut(u));
    hold.pos.y = mix(hold.from.y, homeTopY, u * u) + 0.22 * Math.sin(Math.PI * u) * (1 - u);
    hold.vel.copy(hold.pos).sub(tmpV).divideScalar(Math.max(dt, 1e-4));
    accel.copy(hold.vel).sub(prevVel).divideScalar(Math.max(dt, 1e-4));
    this.swing(hold, dt, 1 - u);
    hold.yaw += angleTo(hold.yaw, facing) * smooth(u);
    avatar.carry?.(u < 0.72 ? 'held' : null, hold.vel.length());
    if (u >= 1) {
      // 내려앉았다: 납작해졌다 튀어 오르고, 바닥에 작은 고리가 퍼진다.
      this.holds.delete(id);
      avatar.root.rotation.set(0, facing, 0);
      avatar.bump?.(-0.3);
      this.fx.ring(home, 0xffffff, 1.9, 0.4, 0.45);
      return;
    }
    this.place(avatar, hold.pos, hold, hold.yaw, 1);
    this.shadowAt(hold.pos, 1, home.y);
  }

  // 한 프레임: 사라지는 캐릭터, 좋아하는 세션, 반짝이. 아직 움직이는 것이 있으면 참.
  tick(dt: number, time: number): boolean {
    let busy = this.holds.size > 0 || this.leaving.length > 0;
    for (let i = this.leaving.length - 1; i >= 0; i--) {
      if (this.stepLeaving(this.leaving[i], dt, time)) continue;
      this.scene.remove(this.leaving[i].avatar.root);
      this.leaving.splice(i, 1);
    }
    for (const [id, left] of this.happy) {
      const next = left - dt;
      if (next > 0) {
        this.happy.set(id, next);
        continue;
      }
      this.happy.delete(id);
      if (this.beckoning !== id) this.get(id)?.carry?.(null);
    }
    if (this.happy.size > 0) busy = true;
    if (this.fx.tick(dt)) busy = true;
    // 이번 프레임에 쓰지 않은 그림자는 감춘다.
    for (let i = this.shadowsUsed; i < this.shadows.length; i++) this.shadows[i].visible = false;
    this.shadowsUsed = 0;
    // 없어진 세션의 기록은 지운다.
    for (const id of this.homes.keys()) if (!this.get(id)) this.homes.delete(id);
    return busy;
  }

  // ---------- 안쪽 ----------

  private newHold(id: string, avatar: Avatar): Hold {
    const home = this.homes.get(id) ?? avatar.root.position;
    const pos = avatar.top ? avatar.top(new THREE.Vector3()) : new THREE.Vector3(home.x, home.y + PIVOT, home.z);
    const hold: Hold = {
      id,
      avatar,
      phase: 'held',
      pos,
      vel: new THREE.Vector3(),
      aim: pos.clone().setY(HOLD_Y),
      tiltX: 0,
      tiltZ: 0,
      tiltVX: 0,
      tiltVZ: 0,
      yaw: avatar.root.rotation.y,
      over: null,
      doorward: false,
      grip: null,
      from: pos.clone(),
      t: 0,
      dur: 0,
    };
    this.holds.set(id, hold);
    return hold;
  }

  // 세션 머리 꼭대기(바닥 자리 + 잡는 높이).
  private top(id: string): THREE.Vector3 | null {
    const avatar = this.get(id);
    if (avatar?.top) return avatar.top(new THREE.Vector3());
    const home = this.homes.get(id);
    return home ? new THREE.Vector3(home.x, home.y + PIVOT, home.z) : null;
  }

  private setBeckon(id: string | null): void {
    if (this.beckoning === id) return;
    if (this.beckoning && !this.happy.has(this.beckoning)) this.get(this.beckoning)?.carry?.(null);
    this.beckoning = id;
    if (id) this.get(id)?.carry?.('beckon');
  }

  // 용수철로 목표를 따라간다(잘게 나눠 계산해 튀지 않게). 그동안의 가속을 `accel` 에 남긴다.
  private follow(hold: { pos: THREE.Vector3; vel: THREE.Vector3 }, target: THREE.Vector3, dt: number): void {
    prevVel.copy(hold.vel);
    let left = Math.min(dt, 1 / 20);
    while (left > 1e-6) {
      const s = Math.min(left, 1 / 120);
      left -= s;
      tmpV.copy(target).sub(hold.pos).multiplyScalar(FOLLOW_K).addScaledVector(hold.vel, -FOLLOW_DAMP);
      hold.vel.addScaledVector(tmpV, s);
      hold.pos.addScaledVector(hold.vel, s);
    }
    accel.copy(hold.vel).sub(prevVel).divideScalar(Math.max(dt, 1e-4));
  }

  // 시계추: 손이 움직이는 쪽과 반대로 몸이 처졌다가 흔들리며 돌아온다. `amount` 로 흔들림을 줄인다.
  private swing(hold: { tiltX: number; tiltZ: number; tiltVX: number; tiltVZ: number }, dt: number, amount: number): void {
    let left = Math.min(dt, 1 / 20);
    const ax = clamp(accel.x, -40, 40) * SWING_GAIN;
    const az = clamp(accel.z, -40, 40) * SWING_GAIN;
    while (left > 1e-6) {
      const s = Math.min(left, 1 / 120);
      left -= s;
      hold.tiltVZ += (-SWING_W2 * hold.tiltZ - SWING_DAMP * hold.tiltVZ - ax) * s;
      hold.tiltVX += (-SWING_W2 * hold.tiltX - SWING_DAMP * hold.tiltVX + az) * s;
      hold.tiltZ = clamp(hold.tiltZ + hold.tiltVZ * s, -SWING_MAX, SWING_MAX);
      hold.tiltX = clamp(hold.tiltX + hold.tiltVX * s, -SWING_MAX, SWING_MAX);
    }
    if (amount < 1) {
      const keep = Math.exp(-dt * 7 * (1 - amount));
      hold.tiltX *= keep;
      hold.tiltZ *= keep;
    }
  }

  // 머리 꼭대기가 `top` 에 오도록, 그 점을 축으로 기울여 몸을 놓는다.
  private place(avatar: Avatar, top: THREE.Vector3, tilt: { tiltX: number; tiltZ: number }, yaw: number, scale: number): void {
    tmpE.set(tilt.tiltX, 0, tilt.tiltZ);
    tmpQ.setFromEuler(tmpE);
    yawQ.setFromAxisAngle(Y_AXIS, yaw);
    avatar.root.quaternion.copy(tmpQ).multiply(yawQ);
    if (scale !== 1) avatar.root.scale.multiplyScalar(scale);
    tmpV.set(0, PIVOT * avatar.root.scale.y, 0).applyQuaternion(tmpQ);
    avatar.root.position.copy(top).sub(tmpV);
  }

  // 한 점에서 김이 빠지듯 작은 반짝이와 고리가 퍼진다(배부름이 뿅 하고 빠질 때).
  puff(at: THREE.Vector3, color: number): void {
    this.fx.burst(at, [0xffffff, color, 0xe8eef7], 12, 0.55);
    this.fx.ring(at.clone().setY(at.y), 0xffffff, 1.6, 0.35, 0.4);
  }

  // 문으로 나가기 한 프레임: 문턱 조금 안쪽 바닥으로 내려앉았다가(fly) 문 밖으로 걸어 나간다(dive).
  // 문 너머는 벽이 가리므로 문을 지나면 저절로 안 보인다.
  private stepExit(l: Leaving, dt: number): boolean {
    const door = this.door;
    if (!door) return false;
    const avatar = l.avatar;
    const threshold = tmpV.copy(door.at).addScaledVector(door.out, -0.45).setY(PIVOT);
    const outward = Math.atan2(door.out.x, door.out.z);
    if (l.stage === 'fly') {
      const u = Math.min(1, l.t / l.dur);
      l.pos.lerpVectors(l.from, threshold, easeInOut(u));
      l.pos.y += 0.18 * Math.sin(Math.PI * u);
      l.tiltX *= Math.exp(-dt * 8);
      l.tiltZ *= Math.exp(-dt * 8);
      l.yaw += angleTo(l.yaw, outward) * (1 - Math.exp(-dt * 7));
      avatar.carry?.(u < 0.8 ? 'held' : null, 1);
      this.place(avatar, l.pos, l, l.yaw, 1);
      this.shadowAt(l.pos, 1, 0);
      if (u >= 1) {
        l.stage = 'dive';
        l.t = 0;
        l.dur = 1.15;
        l.from.copy(l.pos);
        // 걸어서 나간다.
        l.input = { ...l.input, animation: 'walk', seat: null, water: 0 };
        avatar.bump?.(-0.2);
      }
      return true;
    }
    const u = Math.min(1, l.t / l.dur);
    l.pos.copy(l.from).addScaledVector(door.out, 1.4 * u);
    l.pos.y = PIVOT;
    l.yaw += angleTo(l.yaw, outward) * (1 - Math.exp(-dt * 10));
    l.tiltX *= Math.exp(-dt * 10);
    l.tiltZ *= Math.exp(-dt * 10);
    avatar.carry?.(null, 0);
    this.place(avatar, l.pos, l, l.yaw, 1);
    return u < 1;
  }

  // 사라지는 캐릭터 한 프레임. 끝났으면 거짓.
  private stepLeaving(l: Leaving, dt: number, time: number): boolean {
    const avatar = l.avatar;
    avatar.update(dt, time, l.input);
    l.t += dt;
    if (l.kind === 'poof') {
      // 퐁: 살짝 부풀며 떠올랐다가 작아져 사라진다.
      const u = Math.min(1, l.t / l.dur);
      const k = u < 0.3 ? 1 + 0.25 * smooth(u / 0.3) : 1.25 * (1 - smooth((u - 0.3) / 0.7));
      l.pos.copy(l.from);
      l.pos.y += 0.25 * smooth(u);
      this.place(avatar, l.pos, l, l.yaw + u * 3, Math.max(0.001, k));
      if (u >= 1) {
        this.fx.burst(l.pos.clone().setY(l.pos.y - PIVOT * 0.5), [0xffffff, avatar.look.accent, 0xdedbe8], 14, 0.7);
        return false;
      }
      return true;
    }
    if (l.kind === 'exit') return this.stepExit(l, dt);
    const into = l.into ? this.get(l.into) : undefined;
    const top = l.into ? this.top(l.into) : null;
    if (!into || !top) {
      // 받을 세션이 먼저 없어졌다: 그냥 퐁.
      l.kind = 'poof';
      l.from.copy(l.pos);
      l.t = 0;
      l.dur = 0.38;
      return true;
    }
    this.setBeckon(l.into);
    const above = top.clone();
    above.y += PARK_UP;
    if (l.stage === 'fly') {
      // 받을 세션 위로 둥실 날아간다.
      const u = Math.min(1, l.t / l.dur);
      l.pos.lerpVectors(l.from, above, easeInOut(u));
      l.pos.y += 0.3 * Math.sin(Math.PI * u);
      l.tiltX *= Math.exp(-dt * 6);
      l.tiltZ *= Math.exp(-dt * 6);
      l.yaw += angleTo(l.yaw, this.camYaw) * (1 - Math.exp(-dt * 8));
      avatar.carry?.(u < 0.6 ? 'held' : 'reach', 1);
      this.place(avatar, l.pos, l, l.yaw, 1);
      this.shadowAt(l.pos, 1, 0);
      if (u >= 1) {
        l.stage = 'dive';
        l.t = 0;
        l.dur = 0.62;
        l.from.copy(l.pos);
        avatar.bump?.(-0.28);
      }
      return true;
    }
    // 쏙: 잠깐 움츠렸다가 빙글 돌며 작아지면서 받을 세션 머리로 빨려 들어간다.
    const u = Math.min(1, l.t / l.dur);
    const wind = u < 0.22 ? smooth(u / 0.22) : 1;
    const go = u < 0.22 ? 0 : (u - 0.22) / 0.78;
    l.pos.copy(l.from);
    l.pos.y += 0.1 * wind * (1 - go);
    l.pos.lerp(tmpV.copy(top).setY(top.y - 0.1), go * go);
    l.tiltX *= Math.exp(-dt * 10);
    l.tiltZ *= Math.exp(-dt * 10);
    l.yaw += dt * (2 + 26 * go * go);
    avatar.carry?.(u < 0.22 ? 'reach' : 'dive', 0);
    const k = Math.max(0.001, 1 - 0.95 * go ** 1.6);
    this.place(avatar, l.pos, l, l.yaw, k);
    this.shadowAt(l.pos, k, 0);
    if (u >= 1) {
      // 받았다: 받은 세션이 꿀꺽 납작해졌다 튀어 오르고, 합친 세션의 색으로 번쩍이고, 반짝이가 터진다.
      into.bump?.(-0.55);
      into.flash?.(avatar.look.accent);
      this.beckoning = null;
      into.carry?.('happy');
      this.happy.set(l.into as string, 1.5);
      this.fx.burst(top, [avatar.look.accent, into.look.accent, 0xffffff, 0xffe27a], 40, 1.1);
      this.fx.ring(top.clone(), avatar.look.accent, 3.4, 0.75, 0.85);
      return false;
    }
    return true;
  }
}
