// 휴지통: 최근 30일 안에 지운 업무 카드. 되살리면 그 업무에서 넘긴 일까지 보드로 돌아간다.

import { Button } from '@astryxdesign/core/Button';
import { useEffect, type CSSProperties } from 'react';
import { bridge } from '../bridge';
import { accentOf, memberName, useStore, type Member } from './state';

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function whenLabel(ms: number): string {
  const d = new Date(ms);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString() ? `오늘 ${time}` : `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

function titleOf(text: string): string {
  const line = text.split('\n').find((l) => l.trim().length > 0) ?? '';
  return line.replace(/^#+\s*/, '').trim();
}

function accentFor(members: Member[], id: string): string {
  const index = members.findIndex((m) => m.id === id);
  return index >= 0 ? accentOf(members[index], index) : '#8a8a8a';
}

export function Trash() {
  const deleted = useStore((s) => s.deletedTasks);
  const loaded = useStore((s) => s.deletedLoaded);
  const members = useStore((s) => s.members);
  const connected = useStore((s) => s.connected);

  useEffect(() => {
    if (connected) bridge.send({ type: 'list_deleted_tasks' });
  }, [connected]);

  if (!loaded) return <div className="empty">불러오는 중</div>;
  if (deleted.length === 0) return <div className="lane-empty">휴지통이 비었어요. 지운 업무는 30일 동안 여기서 되살릴 수 있어요.</div>;
  return (
    <div className="trash-list">
      <p className="dim">지운 지 30일 안의 업무예요. 되살리면 그 일에서 넘긴 일까지 보드로 돌아가요.</p>
      {deleted.map(({ task, deleted_ms, count }) => (
        <div key={task.id} className="trash-row" style={{ '--accent': accentFor(members, task.to) } as CSSProperties}>
          <span className="chip-dot" />
          <span className="trash-main">
            <span className="trash-title">
              #{task.id} {titleOf(task.text)}
            </span>
            <span className="trash-meta">
              {memberName(members, task.to)} · 지운 때 {whenLabel(deleted_ms)}
              {count > 1 ? ` · 넘긴 일 ${count - 1}건 함께` : ''}
            </span>
          </span>
          <Button label="되살리기" size="sm" isDisabled={!connected} onClick={() => bridge.send({ type: 'restore_task', task_id: task.id })} />
        </div>
      ))}
    </div>
  );
}
