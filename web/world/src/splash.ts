// 수영장 물보라. 헤엄치는 구성원의 발끝에서 물방울이 튀고 물거품이 번지며, 손이 물에 드는 자리에서도 조금 튄다.
// 출발대에서 뛰어들 때와 잠영 뒤 물 위로 올라올 때는 크게 튄다.
// 물방울 전부와 물거품 전부를 각각 한 번에 그린다(InstancedMesh 둘). 구성원이 몇이든 그리는 횟수는 둘이다.
// 잉크 선과 그늘 계산에는 넣지 않는다(userData.noAO): 작은 물방울마다 검은 테두리가 생기면 지저분하다.

import * as THREE from 'three';
import { WATER_Y } from './pool';

const MAX_DROPS = 140;
const MAX_FOAMS = 48;
const GRAVITY = 5.2;
// 몸 가운데에서 발끝·손끝까지(헤엄치는 방향으로 잰 거리).
const FEET = 0.4;
const HANDS = 0.42;

interface Drop {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  size: number;
}

interface Foam {
  x: number;
  z: number;
  age: number;
  life: number;
  from: number;
  to: number;
  strength: number;
}

interface Track {
  x: number;
  z: number;
  animation: string;
  // 발차기 물방울, 물거품, 손 물방울이 다음에 나올 때까지 남은 시간.
  kick: number;
  foam: number;
  hand: number;
  side: number;
}

// 영법마다: 발차기 물방울 간격, 물거품 간격, 손(팔) 물방울 간격과 한 번에 튀는 수, 두 팔을 같이 넣는가.
const STROKES: Record<string, { kick: number; kickUp: number; foam: number; hand: number; handDrops: number; both: boolean }> = {
  swimFree: { kick: 0.07, kickUp: 1.3, foam: 0.16, hand: 0.8, handDrops: 3, both: false },
  swimBack: { kick: 0.08, kickUp: 1.2, foam: 0.17, hand: 0.87, handDrops: 3, both: false },
  swimBreast: { kick: 0.4, kickUp: 0.8, foam: 0.6, hand: 1.85, handDrops: 2, both: true },
  swimFly: { kick: 0.16, kickUp: 1.5, foam: 0.3, hand: 1.65, handDrops: 5, both: true },
  // 레인 밖에서 걸음 대신 헤엄쳐 갈 때.
  swim: { kick: 0.16, kickUp: 1.0, foam: 0.3, hand: 0.9, handDrops: 2, both: false },
};

// 물거품 한 점: 가운데는 옅고 둘레가 조금 더 흰, 가장자리가 부드럽게 풀리는 동그라미.
function foamTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const c = canvas.getContext('2d')!;
  const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgb(110,110,110)');
  g.addColorStop(0.62, 'rgb(175,175,175)');
  g.addColorStop(0.8, 'rgb(255,255,255)');
  g.addColorStop(1, 'rgb(0,0,0)');
  c.fillStyle = '#000';
  c.fillRect(0, 0, 64, 64);
  c.fillStyle = g;
  c.fillRect(0, 0, 64, 64);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const rand = (a: number, b: number): number => a + Math.random() * (b - a);

export class Splash {
  readonly group = new THREE.Group();
  private readonly drops: Drop[] = [];
  private readonly foams: Foam[] = [];
  private readonly tracks = new Map<string, Track>();
  private readonly dropMesh: THREE.InstancedMesh;
  private readonly foamMesh: THREE.InstancedMesh;
  private readonly dropMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.92, depthWrite: false });
  private readonly foamMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
  private readonly matrix = new THREE.Matrix4();
  private readonly color = new THREE.Color();
  private light = 1;

  constructor() {
    this.dropMesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), this.dropMat, MAX_DROPS);
    const patch = new THREE.PlaneGeometry(2, 2);
    patch.rotateX(-Math.PI / 2);
    this.foamMat.map = foamTexture();
    this.foamMesh = new THREE.InstancedMesh(patch, this.foamMat, MAX_FOAMS);
    this.foamMesh.setColorAt(0, this.color.set(0x000000));
    for (const mesh of [this.dropMesh, this.foamMesh]) {
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.userData.noAO = true;
      this.group.add(mesh);
    }
    // 물(renderOrder 2) 위에 그린다.
    this.foamMesh.renderOrder = 3;
    this.dropMesh.renderOrder = 4;
  }

  // 방을 바꾸면 남은 물보라와 기억을 지운다.
  clear(): void {
    this.drops.length = 0;
    this.foams.length = 0;
    this.tracks.clear();
    this.dropMesh.count = 0;
    this.foamMesh.count = 0;
  }

  // 밤에는 물보라가 저 혼자 빛나지 않게 어둡고 푸르게 한다.
  setNight(night: number): void {
    this.light = 1 - night * 0.6;
    this.dropMat.color.setRGB(1 - night * 0.62, 1 - night * 0.52, 1 - night * 0.22);
  }

  private drop(x: number, z: number, vx: number, vy: number, vz: number, size: number): void {
    if (this.drops.length >= MAX_DROPS) this.drops.shift();
    this.drops.push({ x, y: WATER_Y + 0.02, z, vx, vy, vz, size });
  }

  private foam(x: number, z: number, from: number, to: number, life: number, strength: number): void {
    if (this.foams.length >= MAX_FOAMS) this.foams.shift();
    this.foams.push({ x, z, age: 0, life, from, to, strength });
  }

  // 한 자리에서 사방으로 튀는 물보라.
  private burst(x: number, z: number, count: number, up: number, out: number, ring: number): void {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = rand(0.25, 1) * out;
      this.drop(x + Math.cos(a) * 0.06, z + Math.sin(a) * 0.06, Math.cos(a) * r, rand(0.55, 1) * up, Math.sin(a) * r, rand(0.026, 0.05));
    }
    this.foam(x, z, 0.1, ring, 0.9, 0.5);
    this.foam(x, z, 0.05, ring * 0.6, 0.6, 0.45);
  }

  // 구성원 한 명의 이번 프레임. 물에 있고 헤엄치며 나아가는 동안 물보라를 낸다.
  track(id: string, x: number, z: number, wet: boolean, animation: string, dt: number): void {
    let t = this.tracks.get(id);
    if (!t) {
      t = { x, z, animation, kick: 0, foam: 0, hand: rand(0, 0.5), side: 1 };
      this.tracks.set(id, t);
    }
    const dx = x - t.x;
    const dz = z - t.z;
    const before = t.animation;
    t.x = x;
    t.z = z;
    t.animation = animation;
    if (dt <= 0) return;
    const speed = Math.hypot(dx, dz) / dt;
    // 순간이동(자리 바꾸기)은 헤엄이 아니다.
    if (speed > 6) return;
    const ux = speed > 1e-4 ? dx / (speed * dt) : 0;
    const uz = speed > 1e-4 ? dz / (speed * dt) : 0;

    // 뛰어들어 물에 닿는 순간.
    if (before === 'swimStart' && animation === 'swimGlide') {
      this.burst(x, z, 22, 2.5, 1.0, 0.75);
      return;
    }
    // 잠영을 마치고 물 위로 올라오는 순간.
    if (before === 'swimGlide' && animation !== 'swimGlide' && wet) this.burst(x + ux * 0.2, z + uz * 0.2, 9, 1.5, 0.6, 0.45);
    // 벽을 짚고 물 밖으로 올라서는 순간.
    if (animation === 'swimOut' && before !== 'swimOut') this.burst(x, z, 8, 1.3, 0.55, 0.4);

    const stroke = STROKES[animation];
    if (!wet || !stroke || speed < 0.2) return;
    const px = -uz;
    const pz = ux;

    t.kick -= dt;
    while (t.kick <= 0) {
      t.kick += stroke.kick * rand(0.7, 1.3);
      const side = rand(-0.13, 0.13);
      // 발끝에서 위로, 조금 뒤로 튄다.
      this.drop(x - ux * FEET + px * side, z - uz * FEET + pz * side, -ux * rand(0.1, 0.5) + px * rand(-0.35, 0.35), rand(0.6, 1) * stroke.kickUp, -uz * rand(0.1, 0.5) + pz * rand(-0.35, 0.35), rand(0.02, 0.04));
    }
    t.foam -= dt;
    if (t.foam <= 0) {
      t.foam = stroke.foam;
      this.foam(x - ux * (FEET + 0.05) + px * rand(-0.08, 0.08), z - uz * (FEET + 0.05) + pz * rand(-0.08, 0.08), 0.07, rand(0.17, 0.25), 1.0, 0.42);
    }
    t.hand -= dt;
    if (t.hand <= 0) {
      t.hand = stroke.hand / (stroke.both ? 1 : 2);
      const sides = stroke.both ? [-1, 1] : [t.side];
      t.side = -t.side;
      for (const side of sides) {
        const hx = x + ux * HANDS + px * side * 0.15;
        const hz = z + uz * HANDS + pz * side * 0.15;
        for (let i = 0; i < stroke.handDrops; i++) {
          this.drop(hx, hz, ux * rand(0.2, 0.7) + px * rand(-0.4, 0.4), rand(0.5, 1.05), uz * rand(0.2, 0.7) + pz * rand(-0.4, 0.4), rand(0.02, 0.036));
        }
        this.foam(hx, hz, 0.04, 0.17, 0.6, 0.3);
      }
    }
  }

  // 한 프레임 나아간다. 움직이는 물보라가 남아 있으면 true(화면을 계속 그려야 한다).
  tick(dt: number): boolean {
    const { drops, foams } = this;
    let n = 0;
    for (const d of drops) {
      d.vy -= GRAVITY * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.z += d.vz * dt;
      if (d.y < WATER_Y - 0.01) continue;
      drops[n++] = d;
    }
    drops.length = n;
    for (let i = 0; i < n; i++) {
      const d = drops[i];
      this.matrix.makeScale(d.size, d.size, d.size).setPosition(d.x, d.y, d.z);
      this.dropMesh.setMatrixAt(i, this.matrix);
    }
    this.dropMesh.count = n;
    this.dropMesh.instanceMatrix.needsUpdate = true;

    let m = 0;
    for (const f of foams) {
      f.age += dt;
      if (f.age >= f.life) continue;
      foams[m++] = f;
    }
    foams.length = m;
    for (let i = 0; i < m; i++) {
      const f = foams[i];
      const u = f.age / f.life;
      const r = f.from + (f.to - f.from) * (1 - (1 - u) * (1 - u));
      this.matrix.makeScale(r, 1, r).setPosition(f.x, WATER_Y + 0.006, f.z);
      this.foamMesh.setMatrixAt(i, this.matrix);
      // 더해 그리므로 검게 갈수록 사라진다.
      const fade = (1 - u) * f.strength * this.light;
      this.foamMesh.setColorAt(i, this.color.setRGB(fade, fade, fade));
    }
    this.foamMesh.count = m;
    this.foamMesh.instanceMatrix.needsUpdate = true;
    if (this.foamMesh.instanceColor) this.foamMesh.instanceColor.needsUpdate = true;
    return n > 0 || m > 0;
  }
}
