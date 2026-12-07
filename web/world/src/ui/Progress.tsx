// 진행 줄: 「2/4 빌드 · 약 6분 남음 · 13:52쯤 끝」. 대화창 머리와 업무 카드에 붙는다.
// diagram 이면 단계를 이어 그린 그림(①─②─③─④, 단계마다 이름) 아래에 남은 시간만 적는다.
// 남은 시간은 세션이 스스로 어림한 값이다(정확하지 않다). 어림이 없으면 「4분째」만 보인다(eta.ts).

import { useEffect, useState, useSyncExternalStore } from 'react';
import { etaLine, etaOf, hasProgress, progressTask, subscribeProgress, type EtaView } from '../eta';
import { Icon } from './Icon';

interface Props {
  memberId: string;
  // 이 업무들 중 하나를 하는 중일 때만 보인다. 없으면 무슨 일이든 보인다.
  tasks?: number[];
  compact?: boolean;
  // 단계를 그림으로 보인다(단계를 알려 준 일만).
  diagram?: boolean;
}

export function ProgressLine({ memberId, tasks, compact = false, diagram = false }: Props) {
  const on = useSyncExternalStore(subscribeProgress, () => {
    if (!hasProgress(memberId)) return false;
    if (!tasks) return true;
    const task = progressTask(memberId);
    return task !== null && tasks.includes(task);
  });
  // 1초마다 다시 읽는다(시계가 돈다).
  const [, tick] = useState(0);
  useEffect(() => {
    if (!on) return;
    const timer = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [on]);
  const view = on ? etaOf(memberId) : null;
  if (!view) return null;
  const tone = view.paused ? 'paused' : view.over ? 'over' : '';
  const showSteps = diagram && view.step !== null;
  const line = (
    <span
      className={`prog-line ${tone} ${compact ? 'compact' : ''}`}
      title="남은 시간은 세션이 스스로 추정한 값이에요(정확하지 않아요). 승인·백그라운드 작업을 기다리는 동안은 시계가 멈춰요."
    >
      <span className="prog-text">{etaLine(view, new Date(), !showSteps)}</span>
    </span>
  );
  if (!showSteps || !view.step) return line;
  return (
    <div className="prog">
      <StepDiagram step={view.step} />
      {line}
    </div>
  );
}

// 단계 그림: 지난 단계는 체크, 지금 단계는 채운 동그라미, 남은 단계는 빈 동그라미. 사이를 선으로 잇는다.
function StepDiagram({ step }: { step: NonNullable<EtaView['step']> }) {
  const names = Array.from({ length: step.total }, (_, i) => {
    const name = step.names?.[i] ?? '';
    return name || (i + 1 === step.index ? step.label : '');
  });
  return (
    <ol className="prog-steps" aria-label={`${step.total}단계 중 ${step.index}단계`}>
      {names.map((name, i) => {
        const state = i + 1 < step.index ? 'done' : i + 1 === step.index ? 'now' : 'later';
        return (
          <li key={i} className={state} aria-current={state === 'now' ? 'step' : undefined} title={name || undefined}>
            <span className="prog-dot">{state === 'done' ? <Icon name="check" size={11} /> : i + 1}</span>
            <span className="prog-name">{name}</span>
          </li>
        );
      })}
    </ol>
  );
}
