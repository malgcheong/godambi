// 세션 합치기: 「어디로 합칠까요?」 목록(대화 판의 「합치기」 단추)과 확인 카드(칩 끌어 놓기·목록에서 고르기 공통).
// A 를 B 에 합치면 A 가 받은 일과 마지막 보고가 B 로 넘어가고 A 는 닫힌다(대화 기록은 남는다). 사용자 결정 11-21:
// 다른 주제끼리도 합치되 카드에 알리고, B 를 바로 깨우지 않는다(다음 일을 시킬 때 같이 받는다).

import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { useEffect, useState, type CSSProperties } from 'react';
import { Icon } from './Icon';
import {
  accentOf,
  askMerge,
  cancelMerge,
  cancelRemove,
  confirmMerge,
  confirmRemove,
  flipMerge,
  memberName,
  pickMergeTarget,
  statusLabel,
  undoMerge,
  useStore,
} from './state';

export function MergeLayer() {
  const merge = useStore((s) => s.merge);
  const pickFrom = useStore((s) => s.mergePick);
  const members = useStore((s) => s.members);
  const connected = useStore((s) => s.connected);

  if (pickFrom !== null) {
    const others = members.filter((m) => m.id !== pickFrom);
    const close = (open: boolean): void => {
      if (!open) pickMergeTarget(null);
    };
    return (
      <Dialog isOpen onOpenChange={close} purpose="info" width={420} maxHeight="80dvh">
        <DialogHeader
          title={`「${memberName(members, pickFrom)}」 세션을 어디로 합칠까요?`}
          subtitle="선택한 세션이 이 세션의 받은 일과 마지막 보고를 넘겨받고, 이 세션은 닫혀요."
          onOpenChange={close}
        />
        <div className="merge-pick">
          {others.length === 0 && <p className="hint">합칠 다른 세션이 없어요.</p>}
          {others.map((member) => {
            const accent = accentOf(member, members.indexOf(member));
            return (
              <button
                key={member.id}
                type="button"
                className="merge-choice"
                style={{ '--accent': accent } as CSSProperties}
                onClick={() => askMerge(pickFrom, member.id)}
              >
                <span className="chip-dot" />
                <span className="merge-choice-name">{member.name}</span>
                <span className="merge-choice-status">{statusLabel(member.status)}</span>
                <span className="merge-choice-role">{member.role}</span>
              </button>
            );
          })}
        </div>
      </Dialog>
    );
  }

  if (!merge) return null;
  const from = memberName(members, merge.from);
  const into = memberName(members, merge.into);
  const plan = merge.plan;
  const blocked = plan?.blocked ?? null;
  const close = (open: boolean): void => {
    if (!open && !merge.sending) cancelMerge();
  };
  const what = plan === null ? '받은 일과 마지막 보고' : plan.requests > 0 ? `받은 일 ${plan.requests}개와 마지막 보고` : '마지막 보고';
  return (
    <Dialog isOpen onOpenChange={close} purpose="info" width={440}>
      <DialogHeader title={`「${from}」 세션을 「${into}」 세션으로 합칠까요?`} onOpenChange={close} />
      <div className="merge-card">
        <p>
          「{from}」 세션의 {what}가 「{into}」 세션으로 넘어가고, 「{from}」 세션은 닫혀요. 대화 기록은 남아요.
          「{into}」 세션은 다음 일을 시킬 때 그 내용을 같이 받아요.
        </p>
        {plan === null && !merge.error && <p className="hint">확인하는 중…</p>}
        {plan && !plan.sameTopic && !blocked && (
          <p className="merge-warn">서로 다른 주제예요. 「{from}」 세션이 맡던 일도 「{into}」 세션이 이어 맡아요.</p>
        )}
        {blocked && <p className="merge-bad">지금은 합칠 수 없어요: {blocked}</p>}
        {merge.error && <p className="merge-bad">{merge.error}</p>}
        <div className="merge-actions">
          <Button label="반대로" variant="ghost" tooltip={`「${into}」 세션을 「${from}」 세션으로 합치기`} isDisabled={merge.sending} onClick={flipMerge} />
          <span className="grow" />
          <Button label="취소" isDisabled={merge.sending} onClick={cancelMerge} />
          <Button
            label={merge.sending ? '합치는 중' : '합치기'}
            variant="primary"
            isLoading={merge.sending}
            isDisabled={!connected || plan === null || blocked !== null}
            onClick={confirmMerge}
          />
        </div>
      </div>
    </Dialog>
  );
}

// 방에서 캐릭터를 출입문에 가져다 놓으면 뜨는 지우기 확인 창. 설정 창의 「세션 삭제」 와 같은 일을 한다.
export function RemoveLayer() {
  const ask = useStore((s) => s.remove);
  const members = useStore((s) => s.members);
  const connected = useStore((s) => s.connected);
  if (!ask) return null;
  const name = memberName(members, ask.id);
  return (
    <AlertDialog
      isOpen
      onOpenChange={(open) => {
        if (!open && !ask.sending) cancelRemove();
      }}
      title={`「${name}」 세션을 삭제할까요?`}
      description={
        ask.error
          ? `삭제하지 못했어요: ${ask.error}`
          : '목록과 방에서 빠지고, 실행 중이던 작업은 멈춰요. 대화 기록과 성격 글은 데이터 폴더에 남아요.'
      }
      cancelLabel="취소"
      actionLabel={ask.sending ? '삭제하는 중' : '삭제'}
      isActionLoading={ask.sending}
      onAction={() => {
        if (connected) confirmRemove();
      }}
    />
  );
}

// 방금 이 세션으로 합친 것이 있으면 대화 머리에 띄우는 띠: 30분 동안 「되돌리기」 를 누를 수 있다.
// 잘못 끌어 놓아 합쳤을 때를 위한 것이다(다른 기기에서 합쳤어도, 새로 고쳐도 보인다).
export function MergeUndoNote({ memberId }: { memberId: string }) {
  const undoable = useStore((s) => s.undoable);
  const unmerging = useStore((s) => s.unmerging);
  const connected = useStore((s) => s.connected);
  const mine = undoable.filter((u) => u.into === memberId && u.untilMs > Date.now());
  // 남은 시간을 다시 그리고, 시간이 지나면 띠를 거둔다.
  const [, tick] = useState(0);
  useEffect(() => {
    if (mine.length === 0) return;
    const timer = window.setInterval(() => tick((n) => n + 1), 20_000);
    return () => window.clearInterval(timer);
  }, [mine.length]);
  if (mine.length === 0) return null;
  return (
    <div className="route-note merge-undo">
      {mine.map((u) => (
        <div key={u.from} className="route-note-line">
          <Icon name="merge" size={14} />
          <span>
            「{u.name}」 세션을 이 세션으로 합쳤어요{' '}
            <span className="dim">· {Math.max(1, Math.ceil((u.untilMs - Date.now()) / 60_000))}분 안에 되돌릴 수 있어요</span>
          </span>
          <span className="grow" />
          <button type="button" className="link" disabled={!connected || unmerging !== null} onClick={() => undoMerge(u.from)}>
            {unmerging === u.from ? '되돌리는 중' : '되돌리기'}
          </button>
        </div>
      ))}
    </div>
  );
}
