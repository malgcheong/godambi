// 배부름: 세션의 컨텍스트(한 번에 기억하는 대화 분량)가 찰수록 배가 불러온다.
// 압축이나 세션 교체로 컨텍스트가 크게 줄면 「뿅」 하고 바람이 빠진다(살짝 부풀었다가 납작해지며 출렁인다).
// 몸 전체를 키우지 않는 것은 책상·소파·통로와 부딪히지 않게 하려는 것이다.

// 컨텍스트 사용률(0~1)을 배부름(0~1)으로. 3할까지는 홀쭉하고 9할이면 가장 부르다.
export function fullnessOf(ratio: number | null): number {
  if (ratio === null || !Number.isFinite(ratio)) return 0;
  return Math.min(1, Math.max(0, (ratio - 0.3) / 0.6));
}

// 사용률이 이만큼 넘게 한 번에 줄면 압축(또는 새 세션)으로 본다. 그 전 사용률이 이보다 커야 한다.
export const BURP_DROP = 0.2;
export const BURP_FROM = 0.4;

const BURP_SECS = 0.7;
// 부푸는 몫(앞부분).
const PUFF = 0.18;

const smooth = (u: number): number => u * u * (3 - 2 * u);

export class Fullness {
  // 지금 보이는 배부름.
  value = 0;
  private target = 0;
  private placed = false;
  private burpT = -1;
  private burpFrom = 0;
  // 몸 세로 배율(뿅 하는 동안만 1 이 아니다).
  squash = 1;
  busy = false;

  set(target: number): void {
    // 처음 받은 값은 천천히 불리지 않고 바로 그 배로 시작한다.
    if (!this.placed) {
      this.placed = true;
      this.value = target;
    }
    this.target = target;
  }

  burp(): void {
    this.burpT = 0;
    this.burpFrom = Math.max(this.value, 0.35);
  }

  tick(dt: number): void {
    this.squash = 1;
    if (this.burpT >= 0) {
      this.burpT += dt;
      const u = Math.min(1, this.burpT / BURP_SECS);
      if (u < PUFF) {
        // 숨을 들이켜듯 살짝 더 부푼다.
        const k = smooth(u / PUFF);
        this.value = this.burpFrom * (1 + 0.2 * k);
        this.squash = 1 + 0.1 * k;
      } else {
        // 뿅: 단숨에 빠지고 몇 번 출렁인다.
        const v = (u - PUFF) / (1 - PUFF);
        const out = 1 - Math.pow(1 - Math.min(1, v * 2.2), 3);
        this.value = Math.max(0, this.burpFrom * 1.2 + (this.target - this.burpFrom * 1.2) * out);
        this.squash = 1 + 0.1 * (1 - out) - 0.16 * Math.sin(v * Math.PI * 3) * (1 - v);
      }
      if (u >= 1) {
        this.burpT = -1;
        this.value = this.target;
        this.squash = 1;
      }
      this.busy = true;
      return;
    }
    const gap = this.target - this.value;
    if (Math.abs(gap) < 0.003) this.value = this.target;
    else this.value += gap * (1 - Math.exp(-dt * 1.2));
    this.busy = this.value !== this.target;
  }
}
