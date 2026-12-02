// 책상 위 화면. 주인이 일할 때만 켜지고, 타자 치는 동안 글줄이 한 줄씩 늘어난다.

import * as THREE from 'three';

export type ScreenMode = 'off' | 'think' | 'type';

const W = 256;
const H = 150;
const LINE_H = 13;
const TOP = 26;
const MAX_LINES = Math.floor((H - TOP - 8) / LINE_H);

interface CodeLine {
  indent: number;
  // 낱말 길이(픽셀)와 색 번호.
  words: Array<[number, number]>;
}

let sharedPool: THREE.CanvasTexture | null = null;

// 가운데가 밝고 가장자리로 스러지는 둥근 빛.
function poolTexture(): THREE.CanvasTexture {
  if (sharedPool) return sharedPool;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D 캔버스를 만들 수 없습니다');
  const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.5, 'rgba(255,255,255,0.35)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  sharedPool = new THREE.CanvasTexture(canvas);
  return sharedPool;
}

export class DeskScreen {
  readonly material: THREE.MeshStandardMaterial;
  // 화면 앞 책상 위에 깔리는 빛 웅덩이(진짜 조명 대신 쓰는 값싼 흉내).
  readonly pool: THREE.MeshBasicMaterial;
  // 화면 뒷면의 작은 불빛(뒤에서 볼 때도 켜진 줄 알 수 있게).
  readonly badge: THREE.MeshStandardMaterial;
  // 켜지거나 꺼지는 중인가(그리는 빈도를 정할 때 쓴다).
  busy = false;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly texture: THREE.CanvasTexture;
  private readonly palette: string[];
  private lines: CodeLine[] = [];
  // 마지막 줄에서 지금까지 드러난 낱말 수.
  private shown = 0;
  private mode: ScreenMode = 'off';
  private level = 0;
  private clock = 0;
  private sinceDraw = 1;
  private random: () => number;

  constructor(accent: string, seed: number) {
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D 캔버스를 만들 수 없습니다');
    this.ctx = ctx;
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.palette = [accent, '#f6d58a', '#9be0c8', '#f3a6a0', '#c9d3ea'];
    let state = seed * 9973 + 17;
    this.random = () => {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      return state / 0x7fffffff;
    };
    this.material = new THREE.MeshStandardMaterial({
      color: 0x161922,
      roughness: 0.7,
      emissive: 0xffffff,
      emissiveMap: this.texture,
      emissiveIntensity: 0,
    });
    this.pool = new THREE.MeshBasicMaterial({
      color: 0xaecbff,
      map: poolTexture(),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.badge = new THREE.MeshStandardMaterial({ color: 0xdfe3ea, emissive: new THREE.Color(accent), emissiveIntensity: 0, roughness: 0.5 });
    for (let i = 0; i < 5; i++) this.lines.push(this.makeLine());
    this.shown = this.lines[this.lines.length - 1].words.length;
    this.draw();
  }

  setMode(mode: ScreenMode): void {
    this.mode = mode;
  }

  // `night` 는 0(낮)에서 1(밤). 밤에는 화면이 방을 밝히는 주된 빛이 된다.
  tick(dt: number, night: number): void {
    const target = this.mode === 'off' ? 0 : 1;
    this.level += (target - this.level) * Math.min(1, dt * 6);
    this.material.emissiveIntensity = this.level * (0.95 + night * 0.75);
    this.pool.opacity = this.level * (0.1 + night * 0.5);
    this.pool.visible = this.pool.opacity > 0.005;
    this.badge.emissiveIntensity = this.level * (0.9 + night * 1.6);
    this.busy = Math.abs(target - this.level) > 0.01;
    if (this.level < 0.02) return;

    this.clock += dt;
    this.sinceDraw += dt;
    if (this.mode === 'type') {
      // 낱말 하나씩 드러내다가 줄이 차면 새 줄을 시작한다.
      const step = 0.11;
      while (this.clock > step) {
        this.clock -= step;
        const last = this.lines[this.lines.length - 1];
        if (this.shown < last.words.length) {
          this.shown++;
        } else {
          this.lines.push(this.makeLine());
          if (this.lines.length > MAX_LINES) this.lines.shift();
          this.shown = 0;
        }
        this.sinceDraw = 1;
      }
    }
    if (this.sinceDraw >= 0.12) {
      this.sinceDraw = 0;
      this.draw();
    }
  }

  private makeLine(): CodeLine {
    const words: Array<[number, number]> = [];
    const count = 1 + Math.floor(this.random() * 4);
    for (let i = 0; i < count; i++) {
      words.push([14 + Math.floor(this.random() * 44), Math.floor(this.random() * this.palette.length)]);
    }
    return { indent: Math.floor(this.random() * 3), words };
  }

  private draw(): void {
    const ctx = this.ctx;
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#2b3350');
    bg.addColorStop(1, '#1d2338');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // 창 머리띠와 단추 셋.
    ctx.fillStyle = '#39425f';
    ctx.fillRect(0, 0, W, 16);
    const dots = ['#f3877c', '#f6d58a', '#8fd6a4'];
    dots.forEach((color, i) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(11 + i * 12, 8, 3.2, 0, Math.PI * 2);
      ctx.fill();
    });

    let y = TOP;
    this.lines.forEach((line, index) => {
      let x = 12 + line.indent * 14;
      const isLast = index === this.lines.length - 1;
      const visible = isLast ? this.shown : line.words.length;
      for (let i = 0; i < visible; i++) {
        const [width, color] = line.words[i];
        ctx.fillStyle = this.palette[color];
        ctx.beginPath();
        ctx.roundRect(x, y, width, 6, 3);
        ctx.fill();
        x += width + 7;
      }
      if (isLast) {
        // 깜빡이는 커서. 생각 중일 때는 느리게 뛴다.
        const blink = this.mode === 'think' ? 0.9 : 0.35;
        if ((performance.now() / 1000) % (blink * 2) < blink) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(x, y - 2, 5, 10);
        }
      }
      y += LINE_H;
    });
    this.texture.needsUpdate = true;
  }
}
