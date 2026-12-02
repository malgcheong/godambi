// 진행: 하는 일이 어디쯤이고 얼마나 남았는지 보인다.
//
// 재료는 데몬이 준다(proto.ts Progress): 이 일에 실제로 일한 시간, 세션이 알려 준 단계와 남은 시간 어림.
// 남은 시간은 세션이 스스로 어림한 값이 있을 때만 보인다: 방에서는 이름표의 「4:32」(1초씩 준다),
// 대화창과 업무 카드에서는 「약 6분 남음 · 13:52쯤 끝」. 어림이 없으면 방에는 아무것도 없고 글은 「4분째」만 보인다.
// 채워지는 막대는 없앴다(얼마나 찼는지가 남은 시간을 알려 주지 못했다).

import type { Progress } from './proto';

export interface EtaView {
  // 세션이 어림한 남은 시간(초, 지금 기준). 어림이 없으면 null. 어림을 넘겼으면 0.
  left: number | null;
  // 세션이 어림한 시간을 넘겼다.
  over: boolean;
  // 어림을 넘긴 만큼(초). 넘기지 않았으면 0.
  late: number;
  elapsed: number;
  paused: 'permission' | 'background' | null;
  step: { index: number; total: number; label: string; names?: string[] } | null;
}

interface Live {
  progress: Progress;
  // 받은 때(performance.now, 밀리초).
  at: number;
}

const live = new Map<string, Live>();
const listeners = new Set<() => void>();

// 구성원마다 이 일에서 본 단계 이름. 데몬이 지나간 단계 이름을 보내 주지 않아도(옛 데몬) 화면이 모아 둔다.
// 업무 번호가 바뀌면 새 일로 보고 비운다.
const seenNames = new Map<string, { task: number | null; names: string[] }>();

function mergeNames(id: string, progress: Progress): void {
  const step = progress.step;
  if (!step) return;
  let seen = seenNames.get(id);
  if (!seen || seen.task !== progress.task_id) {
    seen = { task: progress.task_id, names: [] };
    seenNames.set(id, seen);
  }
  const names = seen.names;
  names.length = step.total;
  for (let i = 0; i < step.total; i++) {
    const told = step.names?.[i];
    if (told) names[i] = told;
    else names[i] ??= '';
  }
  if (step.label) names[step.index - 1] = step.label;
  progress.step = { ...step, names: [...names] };
}

// 데몬이 보낸 구성원 정보로 진행 재료를 바꾼다. 진행이 없으면 지운다.
export function noteProgress(id: string, progress: Progress | null | undefined, now = performance.now()): void {
  if (!progress) {
    seenNames.delete(id);
    if (live.delete(id)) listeners.forEach((fn) => fn());
    return;
  }
  mergeNames(id, progress);
  live.set(id, { progress, at: now });
  listeners.forEach((fn) => fn());
}

// 진행이 생기거나 없어질 때 알린다(초마다 바뀌는 값은 각자 시계로 다시 읽는다).
export function subscribeProgress(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function hasProgress(id: string): boolean {
  return live.has(id);
}

export function progressTask(id: string): number | null {
  return live.get(id)?.progress.task_id ?? null;
}

// 한 사람의 지금 진행. 진행이 없으면 null.
export function etaOf(id: string, now = performance.now()): EtaView | null {
  const entry = live.get(id);
  if (!entry) return null;
  const p = entry.progress;
  const elapsed = p.elapsed_ms / 1000 + (p.running ? Math.max(0, now - entry.at) / 1000 : 0);
  // 세션 어림: 적은 때부터 일한 만큼 줄여 간다.
  const told = p.estimate && p.estimate.left_secs > 0 ? p.estimate : null;
  const toldLeft = told ? told.left_secs - (elapsed - told.at_ms / 1000) : null;
  return {
    left: toldLeft === null ? null : Math.max(0, toldLeft),
    over: toldLeft !== null && toldLeft <= 0,
    late: toldLeft !== null && toldLeft < 0 ? -toldLeft : 0,
    elapsed,
    paused: p.paused ?? null,
    step: p.step && p.step.total > 1 ? p.step : null,
  };
}

// 초를 시계 꼴로: 「0:42」, 「4:32」, 「1:05:12」.
export function clockText(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const two = (n: number) => String(n).padStart(2, '0');
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}:${two(s % 60)}` : `${Math.floor(m / 60)}:${two(m % 60)}:${two(s % 60)}`;
}

// 이름표에 붙는 남은 시간: 「4:32」. 어림을 넘겼으면 넘긴 만큼 「+1:20」. 어림이 없으면 null.
export function countdown(view: EtaView): string | null {
  if (view.left === null) return null;
  // 남은 시간은 올림한다(「0:00」 은 정말 다 됐을 때만 보인다).
  return view.over ? `+${clockText(view.late)}` : clockText(Math.ceil(view.left));
}

// 「12초」, 「3분」, 「1시간 5분」.
export function duration(secs: number): string {
  const s = Math.max(0, Math.round(secs));
  if (s < 60) return `${s}초`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}분`;
  return `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ''}`;
}

// 남은 시간을 사람 말로: 「곧 끝나요」, 「약 6분 남음」.
export function leftText(left: number): string {
  if (left < 45) return '곧 끝나요';
  return `약 ${duration(left)} 남음`;
}

// 끝날 시각: 「13:52쯤 끝」. 한 시간 넘게 남았으면 분을 5분 단위로 맞춘다(그만큼 정확하지 않다).
export function endText(left: number, clock: Date = new Date()): string {
  const end = new Date(clock.getTime() + left * 1000);
  if (left >= 3600) end.setMinutes(Math.round(end.getMinutes() / 5) * 5, 0, 0);
  return `${end.getHours()}:${String(end.getMinutes()).padStart(2, '0')}쯤 끝`;
}

// 진행 한 줄: 「2/4 빌드 · 약 6분 남음 · 13:52쯤 끝」. 세션이 어림하지 않았으면 「2/4 빌드 · 4분째」.
// 기다리는 동안은 시계가 멈추므로 끝날 시각을 적지 않는다.
// withStep 이 거짓이면 단계는 빼고 시간만 적는다(단계를 그림으로 따로 보일 때).
export function etaLine(view: EtaView, clock: Date = new Date(), withStep = true): string {
  const parts: string[] = [];
  if (view.step && withStep) parts.push(`${view.step.index}/${view.step.total}${view.step.label ? ` ${view.step.label}` : ''}`);
  if (view.paused === 'permission') parts.push('승인 기다림');
  else if (view.paused === 'background') parts.push('백그라운드 작업 기다림');
  if (view.over) {
    if (!view.paused) parts.push('예상보다 길어요');
    parts.push(`${duration(view.elapsed)}째`);
  } else if (view.left !== null) {
    parts.push(leftText(view.left));
    if (!view.paused && view.left >= 45) parts.push(endText(view.left, clock));
  } else {
    parts.push(`${duration(view.elapsed)}째`);
  }
  return parts.join(' · ');
}
