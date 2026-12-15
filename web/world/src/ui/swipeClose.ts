// 대화 판을 손가락으로 밀어 닫는다.
// 휴대폰: 판이 화면을 덮고 있으므로 머리(이름 줄)를 아래로 끌어 내리거나 오른쪽으로 민다.
//   대화 내용 위에서도 오른쪽으로 밀면 닫힌다(한 손으로 맨 위까지 손을 뻗지 않아도 되게).
//   옆으로 넘기는 칸(코드·표) 위에서는 그 칸의 넘김이 먼저다.
// 그보다 넓은 화면: 판이 오른쪽에 떠 있으므로 머리를 오른쪽으로 민다(손가락·펜만. 마우스로는 글자를 고를 수 있게 둔다).
// 끄는 동안 판이 손가락을 따라오고, 충분히 끌었거나 빠르게 튕기면 미끄러져 나간 뒤 닫힌다. 아니면 제자리로 돌아간다.
import { useRef, type PointerEvent as ReactPointerEvent } from 'react';

// 이만큼 움직이기 전에는 누름(단추 누르기)으로 본다.
const START_PX = 10;
// 이만큼 끌었으면 닫는다(판 크기의 비율과 둘 중 작은 것).
const CLOSE_PX = 110;
const CLOSE_RATIO = 0.3;
// 이보다 빠르게 튕겼으면(px/ms) 짧게 끌어도 닫는다.
const FLICK = 0.4;
const FLICK_MS = 100;
const STILL_MS = 80;
const BACK_MS = 220;
const OUT_MS = 200;
// 대화 내용 위에서는 가로가 세로보다 이만큼 뚜렷해야 닫는 몸짓으로 본다(위아래로 읽다가 닫히지 않게).
const BODY_SLANT = 1.5;

type Axis = 'x' | 'y';

// 손가락이 처음 뚜렷하게 움직인 방향으로 몸짓을 정한다.
// 'x'·'y': 그 방향으로 닫기 시작. 'wait': 아직 모른다. 'drop': 닫는 몸짓이 아니니 놓아 준다.
export function pickAxis(dx: number, dy: number, axes: ReadonlyArray<Axis>, slant = 1): Axis | 'wait' | 'drop' {
  const ax: Axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
  const main = ax === 'x' ? dx : dy;
  const side = ax === 'x' ? Math.abs(dy) : Math.abs(dx);
  if (Math.abs(main) < START_PX) return 'wait';
  if (!axes.includes(ax) || Math.abs(main) < side * slant) return 'drop';
  // 반대쪽(위·왼쪽)으로 간 것은 닫기가 아니다. 돌아올 수 있으니 기다린다.
  return main < START_PX ? 'wait' : ax;
}

// 이 자리에서 옆으로 넘길 것이 있는가(코드 블록·표). 있으면 닫는 몸짓을 걸지 않는다.
function scrollsSideways(from: Element | null, until: Element): boolean {
  for (let el = from; el && el !== until; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 1) {
      const flow = getComputedStyle(el).overflowX;
      if (flow === 'auto' || flow === 'scroll') return true;
    }
  }
  return false;
}

// 놓을 때 튕긴 것인가. trail 은 최근 움직임 [시각(ms), 끈 거리(px)], upAt 은 놓은 시각.
// 빠르기는 마지막 움직임까지로 잰다. 마지막으로 움직이고 STILL_MS 넘게 멈췄다 놓았으면 튕김이 아니다.
export function isFlick(trail: ReadonlyArray<readonly [number, number]>, upAt: number, offset: number): boolean {
  const first = trail[0];
  const last = trail[trail.length - 1];
  if (!first || !last || upAt - last[0] > STILL_MS || last[0] <= first[0]) return false;
  const speed = (last[1] - first[1]) / (last[0] - first[0]);
  return speed > FLICK && offset > START_PX * 2;
}

export function useSwipeClose(phone: boolean, onClose: () => void) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const begin = (event: ReactPointerEvent<HTMLElement>, axes: ReadonlyArray<Axis>, slant: number): void => {
    const head = event.currentTarget;
    const panel = head.closest<HTMLElement>('.panel');
    if (!panel) return;
    // 닫는 방향. 손가락이 처음 간 쪽으로 정해진다.
    let axis: Axis = axes[0];
    const id = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    let engaged = false;
    let gone = false;
    let offset = 0;
    // 최근 움직임(시각, 위치). 놓기 직전 FLICK_MS 동안 간 거리로 빠르기를 잰다.
    // 시각은 이벤트가 생긴 때(timeStamp)라 화면이 바빠 늦게 받아도 빠르기가 줄지 않는다.
    const trail: Array<[number, number]> = [];
    const along = (e: PointerEvent): number => (axis === 'y' ? e.clientY - startY : e.clientX - startX);
    const place = (px: number, ms: number): void => {
      panel.style.transition = ms ? `transform ${ms}ms cubic-bezier(0.2, 0.8, 0.2, 1)` : 'none';
      panel.style.transform = px ? (axis === 'y' ? `translateY(${px}px)` : `translateX(${px}px)`) : '';
    };

    const move = (e: PointerEvent): void => {
      if (e.pointerId !== id) return;
      if (!engaged) {
        const pick = pickAxis(e.clientX - startX, e.clientY - startY, axes, slant);
        // 닫는 쪽이 아닌 방향으로 먼저 움직였으면 이 몸짓은 놓아 준다.
        if (pick === 'drop') return finish(e, true);
        if (pick === 'wait') return;
        axis = pick;
        engaged = true;
        // 손가락을 붙잡는다: 놓았을 때 아래 단추가 눌리지 않고, 판 밖으로 나가도 계속 따라온다.
        // 그 사이 손가락이 이미 떨어졌으면 붙잡기가 실패한다. 그래도 몸짓은 이어 간다(창 전체에서 듣고 있다).
        try {
          head.setPointerCapture(id);
        } catch {
          /* 붙잡지 못해도 된다 */
        }
        panel.classList.add('swiping');
      }
      e.preventDefault();
      const pos = Math.max(0, along(e));
      trail.push([e.timeStamp, pos]);
      while (trail.length > 2 && e.timeStamp - trail[0][0] > FLICK_MS) trail.shift();
      offset = pos;
      place(offset, 0);
    };

    const finish = (e: PointerEvent, cancelled = false): void => {
      if (e.pointerId !== id) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      if (!engaged) return;
      if (head.hasPointerCapture(id)) head.releasePointerCapture(id);
      // 끌고 나서 놓으면 그 자리 단추의 「누름」 이 따라 오지 않게 한 번 막는다.
      const swallow = (c: MouseEvent): void => {
        c.stopPropagation();
        c.preventDefault();
      };
      window.addEventListener('click', swallow, { capture: true, once: true });
      // 손가락은 놓은 뒤 조금 늦게 click 이 온다. 그 뒤의 진짜 누름까지 막지 않게 잠시 뒤 거둔다.
      window.setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 350);
      const size = axis === 'y' ? panel.offsetHeight : panel.offsetWidth;
      const far = offset > Math.min(CLOSE_PX, size * CLOSE_RATIO);
      const flick = isFlick(trail, e.timeStamp, offset);
      if (!cancelled && (far || flick)) {
        gone = true;
        // 판 크기 + 그림자만큼 밀어 내고 닫는다.
        place(size + 40, OUT_MS);
        window.setTimeout(() => closeRef.current(), OUT_MS);
      } else {
        place(0, BACK_MS);
        window.setTimeout(() => {
          if (gone) return;
          panel.style.transition = '';
          panel.classList.remove('swiping');
        }, BACK_MS);
      }
    };
    const up = (e: PointerEvent): void => finish(e);
    const cancel = (e: PointerEvent): void => finish(e, true);

    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
  };

  // 머리(이름 줄): 휴대폰은 아래로도 오른쪽으로도, 넓은 화면은 오른쪽으로.
  const onPointerDown = (event: ReactPointerEvent<HTMLElement>): void => {
    if (event.button !== 0 || !event.isPrimary) return;
    if (!phone && event.pointerType === 'mouse') return;
    begin(event, phone ? ['y', 'x'] : ['x'], 1);
  };

  // 대화 내용: 휴대폰에서 손가락으로 오른쪽으로 밀 때만.
  const onBodyPointerDown = (event: ReactPointerEvent<HTMLElement>): void => {
    if (!phone || event.button !== 0 || !event.isPrimary || event.pointerType === 'mouse') return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (scrollsSideways(target, event.currentTarget)) return;
    begin(event, ['x'], BODY_SLANT);
  };

  return { onPointerDown, onBodyPointerDown };
}
