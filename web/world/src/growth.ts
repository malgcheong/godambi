// 수달이 얼마나 자랐는지: 일하는 서랍에 쌓인 기억 수와 맡은 매뉴얼 수.
// 상태(ui/state.ts)가 기억·매뉴얼 목록을 받을 때 채우고, 이름표(overlay.ts)가 읽는다.

import type { ManualInfo, MemoryFolder } from './ui/state';

export interface Growth {
  memories: number;
  manuals: number;
}

let byMember = new Map<string, Growth>();
const listeners = new Set<() => void>();

// 공용 층은 모두가 같이 읽는 것이라 수달마다 세지 않는다. 서랍(작업 폴더)에 쌓인 것만 그 수달 몫이다.
export function setGrowth(folders: MemoryFolder[], manuals: ManualInfo[]): void {
  const next = new Map<string, Growth>();
  const at = (id: string): Growth => {
    let g = next.get(id);
    if (!g) next.set(id, (g = { memories: 0, manuals: 0 }));
    return g;
  };
  for (const folder of folders) {
    if (folder.layer) continue;
    for (const id of folder.members) at(id).memories += folder.notes.length;
  }
  for (const manual of manuals) if (manual.owner) at(manual.owner).manuals += 1;
  byMember = next;
  for (const fn of listeners) fn();
}

export function growthOf(id: string): Growth | null {
  const g = byMember.get(id);
  return g && (g.memories > 0 || g.manuals > 0) ? g : null;
}

// 이름표에 붙이는 짧은 글자(「기억 3」, 「기억 3 · 매뉴얼 1」).
export function growthLabel(g: Growth): string {
  const parts: string[] = [];
  if (g.memories > 0) parts.push(`기억 ${g.memories}`);
  if (g.manuals > 0) parts.push(`매뉴얼 ${g.manuals}`);
  return parts.join(' · ');
}

export function subscribeGrowth(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
