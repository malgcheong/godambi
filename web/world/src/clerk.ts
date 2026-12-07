// 「시키기」 담당 다람쥐 「도토」. 분류하는 동안 진짜 방(체육관·수영장 …) 안을 걸어 다니며 세션을 고른다.
//
//   start  → 출입문 밖에서 문을 열고 들어와, 기억 구슬(시킨 말)을 머리 위에 들고 세션들을 하나씩 바라본다(바라보는 세션 발밑에 고리).
//   result → 고른 세션에게 달려가 구슬을 던져 넣는다(받은 세션이 반짝이며 통 튄다). 새 세션이면 문으로 들어오는 새 식구를 기다렸다가 준다.
//   cancel → 되묻기·실패: 고개를 갸웃하고 구슬을 거둔 채 문으로 나간다.
// 다 끝나면 문으로 걸어 나가 사라진다. 화면을 덮지 않으므로 그동안에도 방과 대화를 그대로 쓸 수 있다.
// 사람이 세션을 직접 고른 경우에는 화면(RouteStage.tsx)이 start 를 보내지 않는다.

import * as THREE from 'three';
import type { Avatar } from './ghost';
import { ModelAvatar, type ModelSpec } from './model';
import type { NavGrid, Point } from './path';

// 도토(다람쥐) 모델. 파일이 없으면 도토 없이 출입문 위 「?」 만 뜬다.
export const DODO: ModelSpec = {
  url: '/dodo-rig1.glb',
  // 눈자위(흰 테 포함) 자리. dodoA 정면 펼친 그림과 짙은 칸으로 잼(godambi-work/assets/tools/eyes.py).
  eyes: [
    [0.328, 0.737, -0.095],
    [0.328, 0.737, 0.095],
  ],
  eyeRadius: 0.034,
  headCenter: [0.19, 0.75, 0],
  cap: null,
  bandY: 0.9,
  waistY: 0.3,
  shoulder: 0.37,
  armRest: { down: 1.2, fwd: 0.3 },
  tail: [],
  tailYaw: 0,
  size: 1.25,
};

// 도토(사람, 노란 모자 배달꾼). 그림 눈이 커서 눈꺼풀은 붙이지 않는다(eyes 를 비운다. 눈 자리는 [0.158, 0.668, ±0.086]).
export const DODO_GIRL: ModelSpec = {
  url: '/girl-rig1.glb',
  eyes: [],
  eyeRadius: 0.033,
  headCenter: [0, 0.72, 0],
  cap: null,
  bandY: 0.9,
  waistY: 0.3,
  shoulder: 0.355,
  armRest: { down: 1.2, fwd: 0.2 },
  tail: [],
  tailYaw: 0,
  size: 1.25,
  human: true,
};

// 지금 배달꾼으로 쓰는 모델. 다람쥐로 되돌리려면 DODO 로 바꾼다.
export const COURIER: ModelSpec = { ...DODO_GIRL };

export type ClerkCue =
  | { kind: 'start' }
  | { kind: 'result'; memberId: string; name: string; created: boolean }
  | { kind: 'cancel'; why: 'ask' | 'error' }
  | { kind: 'stop' };

export type ClerkPhase = 'off' | 'enter' | 'search' | 'deliver' | 'toss' | 'shrug' | 'leave';

// 걷는 빠르기(m/s): 들어올 때, 달려갈 때, 나갈 때.
const ENTER_SPEED = 2.0;
const RUN_SPEED = 3.6;
const LEAVE_SPEED = 2.3;
// 결과가 빨리 와도 고르는 모습을 이만큼은 보여 준다(문을 열고 들어온 뒤부터, 초).
const MIN_SEARCH = 1.1;
// 바라보는 세션을 바꾸는 간격(초).
const LOOK_EVERY = 0.55;
// 받을 세션 앞 이만큼 떨어진 곳에 선다.
const GIVE_GAP = 0.95;
// 이만큼 가까우면 던진다(달려가다 길이 막혀도 여기서는 던진다).
const THROW_NEAR = 1.6;
// 달려가는 데 이보다 오래 걸리면 그 자리에서 멀리 던진다.
const DELIVER_MAX = 4.5;
// 받을 세션 곁에 설 수 없으면(물속에서 헤엄치는 중) 이만큼 가까워지면 멀리서 던진다.
const FAR_THROW = 3.4;
// 새 세션이 방에 나타나길 기다리는 시간.
const NEWCOMER_WAIT = 6;
const TOSS_WINDUP = 0.22;
const TOSS_FLIGHT = 0.55;
const TOSS_AFTER = 0.85;
const SHRUG_SECS = 1.3;
const ORB_COLOR = 0xffd84a;
// 카메라 배율: 고르는 동안(세션들도 보이게 살짝)과 건네는 동안.
const SEARCH_ZOOM = 1.45;
const DELIVER_ZOOM = 1.75;

const clamp = (v: number, a = 0, b = 1): number => Math.min(b, Math.max(a, v));
const easeInOut = (u: number): number => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);
const angleTo = (from: number, to: number): number => Math.atan2(Math.sin(to - from), Math.cos(to - from));

function glowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,250,210,1)');
  grad.addColorStop(0.35, 'rgba(255,214,90,0.55)');
  grad.addColorStop(1, 'rgba(255,220,90,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export interface ClerkWorld {
  // 지금 방에 있는 세션(문으로 막 들어오는 중이면 빠진다)과 그 캐릭터.
  members(): Array<{ id: string; avatar: Avatar }>;
  find(id: string): Avatar | undefined;
  // 한 점에서 반짝이가 퍼진다(받은 세션).
  sparkle(at: THREE.Vector3, color: number): void;
  cameraDir(): [number, number];
  // 고른 세션에게 일을 건넸다(못 건네고 끝났어도 한 번 부른다).
  handed(): void;
}

export interface ClerkDoor {
  // 문 안쪽 바닥(들어와 처음 서는 곳)과 바깥쪽 방향(문 밖으로 나가는 쪽, 길이 1).
  at: Point;
  out: Point;
}

export class Clerk {
  readonly group = new THREE.Group();
  private readonly avatar: ModelAvatar;
  private readonly orb = new THREE.Group();
  private readonly orbLight: THREE.PointLight;
  private readonly trail: THREE.Sprite[] = [];
  private readonly trailPts: Array<{ p: THREE.Vector3; age: number }> = [];
  private readonly ring: THREE.Mesh;
  failed = false;

  phase: ClerkPhase = 'off';
  private nav: NavGrid | null = null;
  private door: ClerkDoor | null = null;
  private x = 0;
  private z = 0;
  private facing = 0;
  private route: Point[] = [];
  private speed = ENTER_SPEED;
  // 지금 단계에 들어온 뒤 지난 시간과, 문을 지나 고르기 시작한 뒤 지난 시간.
  private t = 0;
  private searchT = 0;
  private result: { memberId: string; name: string; created: boolean } | null = null;
  private cancelWhy: 'ask' | 'error' | null = null;
  // 바라보는 세션(고르는 동안 돌아가며, 고른 뒤에는 받을 세션).
  private lookId: string | null = null;
  private lookIndex = 0;
  private aimed: Point | null = null;
  // 설 곳이 받을 세션에서 떨어진 거리(곁에 설 수 없으면 커진다).
  private reach = 0;
  private orbMode: 'none' | 'held' | 'flying' | 'gone' = 'none';
  private orbScale = 0;
  private readonly flightFrom = new THREE.Vector3();
  private hit = false;
  // 이번 결과를 건넸다고 알렸는가.
  private told = true;
  private ringPulse = 0;
  // 머리 위 말(말풍선).
  say: string | null = null;
  // 시험용: 받은 세션.
  gaveTo: string | null = null;
  // 사람 체형 배달꾼인가. 두 팔을 벌려 들고 뛰는 동작(팔이 짧은 동물용) 대신 팔을 흔들며 걷고, 한 팔로 던지고, 손을 흔들며 나간다.
  private readonly human: boolean;

  constructor(private readonly world: ClerkWorld) {
    this.human = !!COURIER.human;
    this.avatar = new ModelAvatar(COURIER, { body: 0xc98345, accent: 0x2f8f5b }, 0, () => (this.failed = true));
    this.group.add(this.avatar.root);
    this.group.visible = false;

    const glow = glowTexture();
    const core = new THREE.Mesh(
      new THREE.SphereGeometry(0.11, 32, 24),
      new THREE.MeshStandardMaterial({ color: 0xfff1a8, emissive: ORB_COLOR, emissiveIntensity: 1.8, roughness: 0.2 }),
    );
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    halo.scale.setScalar(0.6);
    this.orbLight = new THREE.PointLight(ORB_COLOR, 0, 2.6, 1.5);
    this.orb.add(core, halo, this.orbLight);
    this.orb.visible = false;
    this.orb.userData.noAO = true;
    this.group.add(this.orb);
    for (let i = 0; i < 12; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 }));
      s.userData.noAO = true;
      this.trail.push(s);
      this.group.add(s);
    }
    // 바라보는 세션 발밑에 깔리는 노란 고리.
    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(0.42, 0.52, 48),
      new THREE.MeshBasicMaterial({ color: ORB_COLOR, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }),
    );
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.renderOrder = 2;
    this.ring.userData.noAO = true;
    this.group.add(this.ring);
  }

  // 방을 새로 지었다(길 찾기 칸과 출입문이 바뀐다). 하던 연출은 접는다.
  setRoom(nav: NavGrid, door: ClerkDoor | null): void {
    this.nav = nav;
    this.door = door;
    this.stop();
  }

  get active(): boolean {
    return this.phase !== 'off';
  }

  // 도토와 구슬 불빛이 켜진 방을 미리 준비시킨다(compile 은 지금 보이는 것을 기준으로 그리기 프로그램을 만든다).
  // 불빛 수가 달라지면 방 안 모든 재질의 프로그램이 새로 필요해서, 준비 없이 처음 등장하면 그 프레임이 길게 멈춘다.
  warm(compile: () => void): void {
    if (this.active || this.failed) return;
    const orbWas = this.orb.visible;
    this.group.visible = true;
    this.orb.visible = true;
    try {
      compile();
    } finally {
      this.group.visible = false;
      this.orb.visible = orbWas;
    }
  }

  // 도토가 서 있는 바닥 자리(문 여닫기에 쓴다). 없으면 null.
  position(): Point | null {
    return this.active ? [this.x, this.z] : null;
  }

  cue(cue: ClerkCue): void {
    if (cue.kind === 'stop') return this.stop();
    if (cue.kind === 'start') return this.begin();
    if (!this.active) {
      if (cue.kind === 'result') this.world.handed();
      return;
    }
    if (cue.kind === 'result') {
      if (this.phase === 'enter' || this.phase === 'search') {
        this.result = { memberId: cue.memberId, name: cue.name, created: cue.created };
        this.told = false;
      } else this.world.handed();
      return;
    }
    if (this.phase === 'enter' || this.phase === 'search') {
      this.cancelWhy = cue.why;
      this.go('shrug');
    }
  }

  private begin(): void {
    if (this.failed || !this.nav) return;
    this.result = null;
    this.cancelWhy = null;
    this.gaveTo = null;
    this.hit = false;
    this.lookId = null;
    this.lookIndex = 0;
    this.searchT = 0;
    this.orbMode = 'held';
    this.orbScale = 0;
    this.trailPts.length = 0;
    this.group.visible = true;
    const door = this.door;
    if (door) {
      // 문 밖에서 걸어 들어온다(벽이 가려 문이 열리기 전에는 안 보인다).
      this.x = door.at[0] + door.out[0] * 0.8;
      this.z = door.at[1] + door.out[1] * 0.8;
      const inside = this.nav.snap(door.at[0] - door.out[0] * 1.2, door.at[1] - door.out[1] * 1.2);
      this.route = [door.at, inside];
      this.facing = Math.atan2(-door.out[0], -door.out[1]);
    } else {
      // 출입문이 없는 방: 방 한가운데 앞쪽에 퐁 나타난다.
      const [sx, sz] = this.nav.snap(0, 1.5);
      this.x = sx;
      this.z = sz;
      this.route = [];
      this.facing = 0;
    }
    this.speed = ENTER_SPEED;
    this.go('enter');
  }

  private tell(): void {
    if (this.told) return;
    this.told = true;
    this.world.handed();
  }

  stop(): void {
    this.tell();
    this.phase = 'off';
    this.group.visible = false;
    this.say = null;
    this.route = [];
    this.orbMode = 'none';
    (this.ring.material as THREE.MeshBasicMaterial).opacity = 0;
  }

  private go(phase: ClerkPhase): void {
    this.phase = phase;
    this.t = 0;
  }

  private leave(): void {
    const nav = this.nav;
    this.speed = LEAVE_SPEED;
    if (this.door && nav) {
      const door = this.door;
      const path = nav.findPath([this.x, this.z], door.at);
      this.route = [...(path?.points ?? [door.at]), [door.at[0] + door.out[0] * 0.9, door.at[1] + door.out[1] * 0.9]];
    } else this.route = [];
    this.go('leave');
  }

  // 길을 따라 걷는다. 다 왔으면 true.
  private walk(dt: number): boolean {
    let budget = this.speed * dt;
    while (budget > 0 && this.route.length > 0) {
      const [tx, tz] = this.route[0];
      const dx = tx - this.x;
      const dz = tz - this.z;
      const d = Math.hypot(dx, dz);
      if (d < 1e-4) {
        this.route.shift();
        continue;
      }
      const want = Math.atan2(dx, dz);
      this.facing += angleTo(this.facing, want) * (1 - Math.exp(-dt * 14));
      const stepLen = Math.min(budget, d);
      this.x += (dx / d) * stepLen;
      this.z += (dz / d) * stepLen;
      budget -= stepLen;
      if (stepLen >= d) this.route.shift();
    }
    return this.route.length === 0;
  }

  private faceTo(x: number, z: number, dt: number, rate = 9): void {
    const dx = x - this.x;
    const dz = z - this.z;
    if (Math.hypot(dx, dz) < 1e-3) return;
    this.facing += angleTo(this.facing, Math.atan2(dx, dz)) * (1 - Math.exp(-dt * rate));
  }

  // 받을 세션 앞에 설 곳까지 길을 다시 잡는다.
  private aimAt(target: Avatar): void {
    const nav = this.nav;
    if (!nav) return;
    const tx = target.root.position.x;
    const tz = target.root.position.z;
    let dx = this.x - tx;
    let dz = this.z - tz;
    const d = Math.hypot(dx, dz) || 1;
    dx /= d;
    dz /= d;
    const stand = nav.snap(tx + dx * GIVE_GAP, tz + dz * GIVE_GAP);
    const path = nav.findPath([this.x, this.z], stand);
    this.route = path ? path.points : [stand];
    this.aimed = [tx, tz];
    this.reach = Math.hypot(stand[0] - tx, stand[1] - tz);
  }

  // 한 프레임. 움직이는 중이면 true(방이 계속 그려야 한다).
  tick(dt: number, time: number): boolean {
    if (!this.active) return false;
    if (this.failed) {
      this.stop();
      return false;
    }
    this.t += dt;
    let animation: 'walk' | 'idle' | 'think' = 'idle';
    let carry: 'beckon' | 'happy' | 'toss' | 'wave' | null = null;
    const members = this.world.members();
    const ringMat = this.ring.material as THREE.MeshBasicMaterial;
    let ringWant = 0;

    switch (this.phase) {
      case 'enter': {
        animation = 'walk';
        carry = 'beckon';
        this.say = null;
        if (this.walk(dt)) this.go('search');
        break;
      }
      case 'search': {
        this.searchT += dt;
        carry = 'beckon';
        // 생각하는 자세는 한 팔을 옆으로 드는데, 팔이 긴 사람 체형에서는 뻗은 팔로만 보여서 서서 둘러보기만 한다.
        animation = this.human ? 'idle' : 'think';
        this.say = '누구한테 맡길까?';
        // 세션을 하나씩 바라본다.
        if (members.length > 0) {
          const k = Math.floor(this.searchT / LOOK_EVERY);
          if (k !== this.lookIndex || !this.lookId || !members.some((m) => m.id === this.lookId)) {
            this.lookIndex = k;
            const order = [...members].sort((a, b) => a.avatar.root.position.x - b.avatar.root.position.x);
            this.lookId = order[k % order.length].id;
            this.ringPulse = 1;
          }
          const looked = this.world.find(this.lookId!);
          if (looked) {
            this.faceTo(looked.root.position.x, looked.root.position.z, dt);
            ringWant = 0.55;
          }
        }
        if (this.result && this.searchT >= MIN_SEARCH) {
          this.lookId = this.result.memberId;
          this.ringPulse = 1;
          this.speed = RUN_SPEED;
          this.route = [];
          this.aimed = null;
          this.go('deliver');
        }
        break;
      }
      case 'deliver': {
        const r = this.result!;
        const target = this.world.find(r.memberId);
        carry = 'beckon';
        this.say = r.created ? '새 친구 불러올게!' : `「${r.name}」 너야!`;
        if (!target) {
          // 새 세션은 문으로 들어오는 중: 문 쪽을 보고 기다린다.
          animation = 'idle';
          if (this.door) this.faceTo(this.door.at[0], this.door.at[1], dt);
          if (this.t > NEWCOMER_WAIT) {
            this.orbMode = 'gone';
            this.tell();
            this.leave();
          }
          break;
        }
        ringWant = 0.9;
        const tx = target.root.position.x;
        const tz = target.root.position.z;
        const dist = Math.hypot(tx - this.x, tz - this.z);
        if (!this.aimed || Math.hypot(this.aimed[0] - tx, this.aimed[1] - tz) > 0.45) this.aimAt(target);
        const arrived = this.walk(dt);
        animation = arrived ? 'idle' : 'walk';
        const far = this.reach > GIVE_GAP + 0.5 && dist < FAR_THROW;
        if ((arrived && dist < THROW_NEAR + 0.6) || dist < THROW_NEAR * 0.75 || far || this.t > DELIVER_MAX || (arrived && this.t > 0.4)) {
          this.route = [];
          this.go('toss');
        }
        break;
      }
      case 'toss': {
        const r = this.result!;
        const target = this.world.find(r.memberId);
        ringWant = 0.9;
        if (target) this.faceTo(target.root.position.x, target.root.position.z, dt, 14);
        carry = this.human ? 'toss' : this.t < TOSS_WINDUP ? 'beckon' : 'happy';
        this.say = r.created ? '어서 와, 부탁해!' : '부탁해!';
        if (this.t >= TOSS_WINDUP && this.orbMode === 'held') {
          this.orbMode = 'flying';
          this.flightFrom.copy(this.orb.position);
        }
        if (this.orbMode === 'flying' && this.t >= TOSS_WINDUP + TOSS_FLIGHT && !this.hit) {
          this.hit = true;
          this.orbMode = 'gone';
          this.gaveTo = r.memberId;
          this.tell();
          if (target) {
            const at = target.anchor(new THREE.Vector3());
            at.y -= 0.3;
            this.world.sparkle(at, ORB_COLOR);
            target.flash?.(ORB_COLOR);
            target.bump?.(0.35);
            target.celebrate?.();
          }
        }
        if (this.t >= TOSS_WINDUP + TOSS_FLIGHT + TOSS_AFTER) this.leave();
        break;
      }
      case 'shrug': {
        animation = 'think';
        this.say = this.cancelWhy === 'error' ? '앗, 못 골랐어' : '음… 직접 골라 줄래?';
        this.orbMode = this.t > 0.5 ? 'gone' : 'held';
        if (this.t >= SHRUG_SECS) this.leave();
        break;
      }
      case 'leave': {
        animation = 'walk';
        if (this.t > 0.8) this.say = null;
        // 다 끝나 홀가분하다: 던진 뒤엔 손을 흔들며 나간다.
        carry = this.hit && this.t < (this.human ? 1.5 : 0.9) ? (this.human ? 'wave' : 'happy') : null;
        if (this.walk(dt) || this.t > 12) {
          this.stop();
          return true;
        }
        break;
      }
    }

    // ---- 도토 ----
    if (this.human && carry === 'beckon') carry = null;
    this.avatar.carry(carry);
    this.avatar.update(dt, time, { x: this.x, z: this.z, facing: this.facing, animation, seat: null, selected: false, cameraDir: this.world.cameraDir() });

    // ---- 발밑 고리 ----
    const looked = this.lookId ? this.world.find(this.lookId) : undefined;
    if (looked && ringWant > 0) {
      this.ring.position.set(looked.root.position.x, 0.03, looked.root.position.z);
      this.ringPulse *= Math.exp(-dt * 6);
      this.ring.scale.setScalar(1 + 0.35 * this.ringPulse + 0.05 * Math.sin(time * 6));
    } else ringWant = 0;
    ringMat.opacity += (ringWant - ringMat.opacity) * (1 - Math.exp(-dt * 10));

    // ---- 구슬 ----
    const headTop = this.avatar.top(new THREE.Vector3());
    if (this.orbMode === 'held') {
      this.orbScale = Math.min(1, this.orbScale + dt * 4);
      this.orb.position.set(headTop.x, headTop.y + 0.22 + 0.04 * Math.sin(time * 6), headTop.z);
    } else if (this.orbMode === 'flying') {
      const target = this.result ? this.world.find(this.result.memberId) : undefined;
      const to = target ? target.anchor(new THREE.Vector3()).setY(target.anchor(new THREE.Vector3()).y - 0.3) : this.flightFrom;
      const u = clamp((this.t - TOSS_WINDUP) / TOSS_FLIGHT);
      const e = easeInOut(u);
      const height = 0.55 + 0.15 * Math.hypot(to.x - this.flightFrom.x, to.z - this.flightFrom.z);
      this.orb.position.lerpVectors(this.flightFrom, to, e);
      this.orb.position.y += height * Math.sin(Math.PI * u);
    } else {
      this.orbScale = Math.max(0, this.orbScale - dt * 5);
    }
    this.orb.visible = this.orbScale > 0.01 && this.orbMode !== 'none';
    this.orb.scale.setScalar(Math.max(0.001, this.orbScale));
    this.orbLight.intensity = 0.6 * this.orbScale;
    if (this.orb.visible) this.trailPts.unshift({ p: this.orb.position.clone(), age: 0 });
    for (const pt of this.trailPts) pt.age += dt;
    while (this.trailPts.length > this.trail.length || (this.trailPts.length && this.trailPts[this.trailPts.length - 1].age > 0.35)) this.trailPts.pop();
    this.trail.forEach((s, i) => {
      const pt = this.orbMode === 'flying' ? this.trailPts[i + 1] : undefined;
      const m = s.material as THREE.SpriteMaterial;
      if (!pt) {
        m.opacity = 0;
        return;
      }
      s.position.copy(pt.p);
      const k = 1 - pt.age / 0.35;
      s.scale.setScalar(0.3 * k + 0.04);
      m.opacity = 0.45 * k;
    });
    return true;
  }

  // 카메라가 다가가 볼 곳과 배율. 들어와 고르는 동안은 도토 쪽으로 살짝(세션들도 함께 보이게),
  // 달려가 건네는 동안은 도토와 받는 세션 사이로 더 가까이. 그 밖에는 null(방 전체를 본다).
  focusPoint(): { x: number; z: number; zoom: number } | null {
    if (this.phase === 'enter' || this.phase === 'search' || this.phase === 'shrug') {
      // 들어오는 첫 걸음(문 밖)부터 따라가면 카메라가 문 쪽으로 쏠리니, 문 안쪽에 들어선 뒤부터 다가간다.
      if (this.phase === 'enter' && this.t < 0.5) return null;
      const members = this.world.members();
      if (members.length === 0) return { x: this.x, z: this.z, zoom: SEARCH_ZOOM };
      let mx = 0;
      let mz = 0;
      for (const m of members) {
        mx += m.avatar.root.position.x;
        mz += m.avatar.root.position.z;
      }
      mx /= members.length;
      mz /= members.length;
      return { x: this.x * 0.6 + mx * 0.4, z: this.z * 0.6 + mz * 0.4, zoom: SEARCH_ZOOM };
    }
    if (this.phase !== 'deliver' && this.phase !== 'toss') return null;
    const target = this.result ? this.world.find(this.result.memberId) : undefined;
    if (!target) return null;
    const p = target.root.position;
    return { x: (p.x * 2 + this.x) / 3, z: (p.z * 2 + this.z) / 3, zoom: DELIVER_ZOOM };
  }

  // 말풍선을 띄울 머리 위 지점(세계 좌표).
  anchor(out: THREE.Vector3): THREE.Vector3 {
    this.avatar.anchor(out);
    if (this.orbMode === 'held') out.y += 0.3;
    return out;
  }

  // 시험용 상태.
  debug(): { phase: ClerkPhase; x: number; z: number; looking: string | null; gaveTo: string | null; say: string | null } {
    return { phase: this.phase, x: this.x, z: this.z, looking: this.lookId, gaveTo: this.gaveTo, say: this.say };
  }
}
