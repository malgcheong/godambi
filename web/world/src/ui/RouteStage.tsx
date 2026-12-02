// 「시키기」 연출: 화면을 덮지 않고, 진짜 방 안에서 시키기 담당 다람쥐 「도토」 가 움직인다(그림은 clerk.ts).
//
// 분류를 시작하면 도토가 출입문으로 들어와 기억 구슬(시킨 말)을 들고 세션들을 하나씩 바라본다 →
// 분류기가 고르면 그 세션에게 달려가 구슬을 던져 넣고 문으로 나간다. 새 세션이면 문으로 들어오는 새 식구에게 준다.
// 되묻기·실패면 고개를 갸웃하고 나간다(되묻기 카드는 그대로 뜬다).
// 사람이 세션을 직접 고른 경우(되묻기 카드에서 고르기, 「다른 세션으로」·「새 세션으로」 옮기기)에는 도토가 오지 않는다.
// 여기서는 화면의 분류 상태를 지켜보다가 방(bridge.clerk)에 신호만 보낸다. 그리는 것은 없다.
// 설정 화면에서 끄고 켜고(stageEnabled·setStageEnabled), 세션을 만들지 않고 미리 볼 수 있다(previewStage).

import { useEffect, useRef } from 'react';
import { bridge } from '../bridge';
import { getState, useStore } from './state';

// 이 기기에서 연출을 끄는 열쇠(값 "off").
export const STAGE_KEY = 'nh-simple.routeStage';
// 시키기 담당 이름(설정 글에 쓴다).
export const CLERK = '도토';
// 건네기를 기다리는 가장 긴 시간(도토가 길을 못 찾거나 방이 쉬고 있어도 대화는 열린다).
const HANDOFF_MAX_MS = 6500;

// 도토가 건네는 중이면 끝난 뒤에, 아니면 바로 부른다. 대화 칸이 방을 덮는 좁은 화면(휴대폰)이 쓴다. 돌려주는 함수로 취소한다.
let handoff: Array<() => void> | null = null;
let handoffTimer = 0;
function flushHandoff(): void {
  const waiting = handoff ?? [];
  handoff = null;
  window.clearTimeout(handoffTimer);
  for (const fn of waiting) fn();
}
// 받은 세션이 반짝이는 것까지 보이게 조금 있다가 연다.
bridge.clerkHanded.on(() => {
  window.clearTimeout(handoffTimer);
  if (handoff) handoffTimer = window.setTimeout(flushHandoff, 600);
});
export function afterHandoff(fn: () => void): () => void {
  if (!handoff) {
    fn();
    return () => {};
  }
  handoff.push(fn);
  return () => {
    handoff = handoff?.filter((f) => f !== fn) ?? null;
  };
}

// 미리 보기에서 결과가 오는 때(초).
const PREVIEW_RESULT = 2.6;

// 이 기기에서 연출을 보는가(설정 화면의 켜기·끄기). 기본은 켬.
export function stageEnabled(): boolean {
  try {
    return window.localStorage.getItem(STAGE_KEY) !== 'off';
  } catch {
    // 저장이 막혀 있으면 켠 채로 둔다.
    return true;
  }
}

export function setStageEnabled(on: boolean): void {
  try {
    if (on) window.localStorage.removeItem(STAGE_KEY);
    else window.localStorage.setItem(STAGE_KEY, 'off');
  } catch {
    // 저장이 막혀 있으면 바꾸지 못한다.
  }
}

// 기기의 「동작 줄이기」 설정이 켜져 있는가(켜져 있으면 연출을 띄우지 않는다).
export function reducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

function stageOff(): boolean {
  return !stageEnabled() || reducedMotion();
}

// 세션을 만들지 않고 도토를 한 번 불러 본다(설정 화면의 「미리 보기」). 끈 상태여도 보여 준다.
// 방이 덮여 있으면(설정 화면) 도토가 보이지 않으니 App 이 이 신호에 방으로 돌아간다.
export const PREVIEW_EVENT = 'nh-route-stage-preview';
export function previewStage(): void {
  window.dispatchEvent(new Event(PREVIEW_EVENT));
}

export function RouteStage() {
  const routeStart = useStore((s) => s.routeStart);
  const lastRoute = useStore((s) => s.lastRoute);
  const routeAsk = useStore((s) => s.routeAsk);
  const routeError = useStore((s) => s.routeError);
  // 도토가 지금 고르는 중인 분류(시작 시각). 결과·되묻기는 이것보다 뒤에 온 것만 넘긴다.
  const live = useRef<number | null>(null);
  const previewTimer = useRef(0);

  // 분류를 시작하면 도토를 부른다. 사람이 세션을 직접 골랐으면 부르지 않는다.
  useEffect(() => {
    if (!routeStart || routeStart.picked || stageOff()) return;
    window.clearTimeout(previewTimer.current);
    live.current = routeStart.at;
    bridge.clerk.emit({ kind: 'start' });
  }, [routeStart?.at]);

  // 고르면 그 세션에게 가져다준다.
  useEffect(() => {
    if (!lastRoute || live.current === null || lastRoute.at < live.current) return;
    live.current = null;
    handoff = [];
    window.clearTimeout(handoffTimer);
    handoffTimer = window.setTimeout(flushHandoff, HANDOFF_MAX_MS);
    bridge.clerk.emit({ kind: 'result', memberId: lastRoute.memberId, name: lastRoute.name, created: lastRoute.created });
  }, [lastRoute?.at]);

  // 되묻기·실패면 갸웃하고 나간다.
  useEffect(() => {
    if ((!routeAsk && !routeError) || live.current === null) return;
    live.current = null;
    bridge.clerk.emit({ kind: 'cancel', why: routeError ? 'error' : 'ask' });
  }, [routeAsk?.at, routeError?.at]);

  // 미리 보기: 첫 세션에 보내는 셈 치고 끝까지 돈다(세션이 없으면 새 세션 셈).
  useEffect(() => {
    const start = (): void => {
      live.current = null;
      bridge.clerk.emit({ kind: 'start' });
      window.clearTimeout(previewTimer.current);
      previewTimer.current = window.setTimeout(() => {
        const member = getState().members[0];
        bridge.clerk.emit({ kind: 'result', memberId: member?.id ?? '__preview', name: member?.name ?? '새 세션', created: !member });
      }, PREVIEW_RESULT * 1000);
    };
    window.addEventListener(PREVIEW_EVENT, start);
    return () => {
      window.removeEventListener(PREVIEW_EVENT, start);
      window.clearTimeout(previewTimer.current);
    };
  }, []);

  return null;
}
