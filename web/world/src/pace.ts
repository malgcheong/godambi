// 그리는 박자 조절: 볼 것이 바뀔 때만, 바뀌는 만큼만 그린다.
//
// - Pacer: 필요한 활동 수준에 맞춰 다음 프레임을 예약한다. 바쁠 때는 화면 주사율 그대로(rAF),
//   잔잔할 때는 타이머로 띄엄띄엄, 가만히 있을 때와 숨겨졌을 때는 아예 예약하지 않는다.
// - Governor: 프레임 하나에 드는 시간이 예산을 계속 넘으면 화질을 한 단계씩 낮추고, 여유가 생기면 조심스럽게 되돌린다.

// 활동 수준. 숫자가 클수록 자주 그린다.
export const Activity = {
  // 볼 것이 전혀 바뀌지 않는다: 그리지 않는다.
  Still: 0,
  // 숨쉬기, 고양이, 고개 까딱임 같은 잔잔한 움직임.
  Ambient: 1,
  // 타자 치기처럼 계속되는 작은 움직임.
  Working: 2,
  // 걷기, 자세 바꾸기, 카메라 이동, 낮밤 넘어가기.
  Full: 3,
} as const;
export type Activity = (typeof Activity)[keyof typeof Activity];

// 수준별 목표 주사율(초당 프레임). Full 은 화면 주사율을 따른다.
export const AMBIENT_FPS = 30;
export const WORKING_FPS = 30;
// 가만히 있을 때도 시계와 낮밤은 흐르므로 이만큼에 한 번은 들여다본다(ms).
const STILL_CHECK_MS = 15000;

export interface PacerStats {
  // 지금까지 실제로 그린 프레임 수.
  rendered: number;
  activity: Activity;
  active: boolean;
}

export class Pacer {
  private raf = 0;
  private timer = 0;
  private lastAt = performance.now();
  private need: Activity = Activity.Full;
  private active = true;
  private rendered = 0;

  // `onFrame` 은 한 프레임을 그리고, 다음에 필요한 활동 수준을 돌려준다.
  constructor(private readonly onFrame: (dt: number, now: number, sincePause: number) => Activity) {}

  start(): void {
    this.schedule();
  }

  // 입력이나 상태 변화가 생겼다: 기다리던 것을 버리고 바로 다음 화면 갱신 때 그린다.
  wake(): void {
    if (!this.active) return;
    if (this.timer) {
      window.clearTimeout(this.timer);
      this.timer = 0;
    }
    this.need = Activity.Full;
    this.schedule();
  }

  // 화면이 보이지 않게 됐거나 다시 보이게 됐다.
  setActive(active: boolean): void {
    if (active === this.active) return;
    this.active = active;
    if (!active) {
      if (this.raf) cancelAnimationFrame(this.raf);
      if (this.timer) window.clearTimeout(this.timer);
      this.raf = 0;
      this.timer = 0;
      this.pausedAt = performance.now();
      return;
    }
    this.resumed = true;
    this.need = Activity.Full;
    this.schedule();
  }

  private pausedAt = 0;
  private resumed = false;

  stats(): PacerStats {
    return { rendered: this.rendered, activity: this.need, active: this.active };
  }

  private schedule(): void {
    if (!this.active || this.raf || this.timer) return;
    if (this.need === Activity.Full) {
      this.raf = requestAnimationFrame(this.run);
      return;
    }
    const interval = this.need === Activity.Still ? STILL_CHECK_MS : 1000 / (this.need === Activity.Working ? WORKING_FPS : AMBIENT_FPS);
    const wait = interval - (performance.now() - this.lastAt);
    // 타이머로 때를 맞춘 뒤 화면 갱신에 맞춰 그린다(찢어짐 없이, 바쁜 대기 없이).
    if (wait <= 5) {
      this.raf = requestAnimationFrame(this.run);
    } else {
      this.timer = window.setTimeout(() => {
        this.timer = 0;
        this.raf = requestAnimationFrame(this.run);
      }, wait - 4);
    }
  }

  private readonly run = (now: number): void => {
    this.raf = 0;
    let sincePause = 0;
    if (this.resumed) {
      // 멈춰 있던 시간은 흐른 시간으로 치지 않는다(따로 알려 준다).
      this.resumed = false;
      sincePause = Math.max(0, (now - this.pausedAt) / 1000);
      this.lastAt = now - 16;
    }
    const dt = Math.min(0.25, Math.max(0, (now - this.lastAt) / 1000));
    this.lastAt = now;
    this.rendered++;
    this.need = this.onFrame(dt, now, sincePause);
    this.schedule();
  };
}

// ---------- 화질 조절기 ----------

export interface QualityStep {
  name: string;
  apply(on: boolean): void;
}

export interface GovernorEvent {
  // 시작한 뒤 흐른 시간(초).
  at: number;
  // 바뀐 뒤의 단계(0 이 최고 화질).
  level: number;
  // 켜지거나 꺼진 단계 이름.
  step: string;
  direction: 'down' | 'up';
  // 판단 근거가 된 프레임 시간 중앙값(ms).
  medianMs: number;
}

const BUDGET_MS = 22;
const HEADROOM_MS = 11;
const WINDOW = 6;
const UP_AFTER_MS = 8000;
const RETRY_MIN_MS = 60000;
const RETRY_MAX_MS = 600000;

export class Governor {
  private level = 0;
  private samples: number[] = [];
  private skip = 2;
  private changedAt = performance.now();
  private readonly startedAt = performance.now();
  private lastWasUp = false;
  private upBlockedUntil = 0;
  private retryMs = RETRY_MIN_MS;
  readonly events: GovernorEvent[] = [];

  // `allowUp`: 여유가 생기면 화질을 다시 올릴지. 올렸다 내렸다 하면 화면이 튀어 보이므로 기본은 올리지 않는다.
  constructor(
    private readonly steps: QualityStep[],
    private readonly enabled: boolean,
    private readonly allowUp = false,
  ) {}

  get current(): number {
    return this.level;
  }

  get stepNames(): string[] {
    return this.steps.map((step) => step.name);
  }

  // 단계를 직접 정한다(`?fx=q2` 같은 고정값).
  pin(level: number): void {
    const target = Math.max(0, Math.min(this.steps.length, level));
    while (this.level < target) this.steps[this.level++].apply(true);
    while (this.level > target) this.steps[--this.level].apply(false);
  }

  // 연속으로 그리는 동안 잰 「프레임 하나에 든 시간」을 받는다.
  sample(ms: number, now: number): void {
    if (!this.enabled) return;
    if (this.skip > 0) {
      // 화질을 바꾼 직후의 프레임은 셰이더를 다시 짜느라 튀므로 버린다.
      this.skip--;
      return;
    }
    this.samples.push(ms);
    if (this.samples.length > WINDOW) this.samples.shift();
    if (this.samples.length < WINDOW) return;
    const sorted = this.samples.slice().sort((a, b) => a - b);
    const median = (sorted[WINDOW / 2 - 1] + sorted[WINDOW / 2]) / 2;

    if (median > BUDGET_MS && this.level < this.steps.length) {
      // 올린 지 얼마 안 돼 다시 넘쳤다면, 그 단계는 이 기계에 버거운 것이다: 한동안 다시 올리지 않는다.
      if (this.lastWasUp && now - this.changedAt < 15000) {
        this.upBlockedUntil = now + this.retryMs;
        this.retryMs = Math.min(RETRY_MAX_MS, this.retryMs * 2);
      }
      const step = this.steps[this.level++];
      step.apply(true);
      this.note(now, step.name, 'down', median);
      this.lastWasUp = false;
    } else if (this.allowUp && median < HEADROOM_MS && this.level > 0 && now - this.changedAt > UP_AFTER_MS && now > this.upBlockedUntil) {
      const step = this.steps[--this.level];
      step.apply(false);
      this.note(now, step.name, 'up', median);
      this.lastWasUp = true;
    }
  }

  private note(now: number, step: string, direction: 'down' | 'up', medianMs: number): void {
    this.changedAt = now;
    this.samples = [];
    this.skip = 3;
    this.events.push({ at: Math.round((now - this.startedAt) / 100) / 10, level: this.level, step, direction, medianMs: Math.round(medianMs * 10) / 10 });
    if (this.events.length > 40) this.events.shift();
  }
}
