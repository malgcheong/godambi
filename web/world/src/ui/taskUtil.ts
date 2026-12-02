// 업무 카드와 흐름 그림이 같이 쓰는 작은 도우미들.

import type { DragEvent } from 'react';
import { TASK_DRAG_TYPE, accentOf, setDragging, taskPreText, type Member, type Task } from './state';

// 업무 카드를 끌어 채팅·식구 칸에 놓을 수 있게 하는 속성(놓으면 「업무 #N … 이어서」가 채워진다).
export function taskDrag(task: Task) {
  return {
    draggable: true,
    onDragStart: (event: DragEvent) => {
      event.dataTransfer.setData(TASK_DRAG_TYPE, String(task.id));
      event.dataTransfer.setData('text/plain', taskPreText(task));
      event.dataTransfer.effectAllowed = 'copy';
      setDragging(true);
    },
    onDragEnd: () => setDragging(false),
  };
}

// 카드 제목: 미션의 첫 줄.
export function titleOf(text: string): string {
  const line = text.split('\n').find((l) => l.trim().length > 0) ?? '';
  return line.replace(/^#+\s*/, '').trim();
}

// 입력 칸에 넣을 업무 이름: 첫 줄을 30자 안쪽으로.
export function shortTitle(text: string): string {
  const chars = Array.from(titleOf(text).replace(/^목표:\s*/, ''));
  return chars.length > 30 ? `${chars.slice(0, 29).join('')}…` : chars.join('');
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

export function whenLabel(ms: number): string {
  const d = new Date(ms);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString() ? time : `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

export function spanLabel(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}초`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}분` : `${Math.floor(minutes / 60)}시간 ${minutes % 60}분`;
}

export type Phase = { label: string; tone: 'busy' | 'ok' | 'bad' | 'warn' };
export function phaseOf(task: Task, openChildren: number): Phase {
  if (task.status === 'done') return { label: '끝남', tone: 'ok' };
  if (task.status === 'failed') return { label: '실패', tone: 'bad' };
  return openChildren > 0 ? { label: '넘긴 일 기다림', tone: 'warn' } : { label: '하는 중', tone: 'busy' };
}

export function accentFor(members: Member[], id: string): string {
  const index = members.findIndex((m) => m.id === id);
  return index >= 0 ? accentOf(members[index], index) : '#8a8a8a';
}

// 넘긴 일(parent)과 이어서 시킨 일(follows)로 이어진 업무끼리 한 흐름으로 묶는다.
// 열쇠는 흐름의 첫 업무 번호, 값은 시작한 순서대로 줄 선 업무들.
export function flowGroups(tasks: Task[]): Map<number, Task[]> {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const up = new Map<number, number>();
  const find = (id: number): number => {
    let root = id;
    while (up.has(root)) root = up.get(root) as number;
    // 다음에 빨리 찾게 길을 줄인다.
    let at = id;
    while (at !== root) {
      const next = up.get(at) as number;
      up.set(at, root);
      at = next;
    }
    return root;
  };
  const join = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (ra < rb) up.set(rb, ra);
    else up.set(ra, rb);
  };
  for (const task of tasks) {
    if (task.parent !== null && byId.has(task.parent)) join(task.id, task.parent);
    if (task.follows !== null && byId.has(task.follows)) join(task.id, task.follows);
  }
  const groups = new Map<number, Task[]>();
  for (const task of tasks) {
    const root = find(task.id);
    const list = groups.get(root) ?? [];
    list.push(task);
    groups.set(root, list);
  }
  for (const list of groups.values()) list.sort((a, b) => a.created_ms - b.created_ms || a.id - b.id);
  return groups;
}
