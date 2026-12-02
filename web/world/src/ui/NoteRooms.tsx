// 노트 기억 화면: 왼쪽에 세션(캐릭터 얼굴 사진), 오른쪽에 서랍을 방처럼 늘어놓은 방 배치도.
// 선은 없다. 세션에 올리거나 누르면 그 세션이 읽는 방만 남고 나머지가 흐려진다(밝은 쪽에 테두리는 두르지 않는다).
// 방 크기는 그 서랍에 쌓인 기억 수다. 기억 이름을 누르면 아래에 사람용 요약이 뜨고, [[링크]]로 이어진 기억에 테두리가 생긴다.

import { Button } from '@astryxdesign/core/Button';
import { useEffect, useState } from 'react';
import { bridge } from '../bridge';
import { Markdown } from './Markdown';
import { MemoryBody } from './MemoryBody';
import { KIND_LABEL, dayLabel, stripFrontMatter, timeLabel } from './memoryText';
import { EngineLogo } from './Engines';
import { memberName, useStore, type MemoryFolder, type MemoryNote } from './state';

// 목차 파일(MEMORY.md)을 가리키는 이름.
const INDEX = 'MEMORY';

// 방 크기: 공용은 가로 한 줄, 그 밖은 기억 수에 따라 큰 방·중간 방·작은 방.
const size = (f: MemoryFolder): string => (f.layer ? 'wide' : f.notes.length >= 10 ? 'big' : f.notes.length >= 3 ? 'mid' : '');

export function NoteRooms() {
  const folders = useStore((s) => s.memories);
  const loaded = useStore((s) => s.memoriesLoaded);
  const members = useStore((s) => s.members);
  const doc = useStore((s) => s.memoryDoc);
  const connected = useStore((s) => s.connected);
  // 펼친 기억 하나.
  const [open, setOpen] = useState<{ folder: string; file: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  // 올린 세션·눌러 둔 세션(`s:세션`).
  const [hover, setHover] = useState<string | null>(null);
  const [pin, setPin] = useState<string | null>(null);
  // 구성원마다 캐릭터 얼굴 사진. 세션이 바뀌면 방에 다시 찍어 달라고 한다.
  const [faces, setFaces] = useState<Record<string, string>>({});
  useEffect(() => bridge.portraits.on(setFaces, true), []);
  const memberIds = members.map((m) => m.id).join(',');
  useEffect(() => bridge.portraitsWant.emit(), [memberIds]);

  const label = (f: MemoryFolder): string =>
    f.name || (f.members.length ? f.members.map((id) => memberName(members, id)).join(', ') : f.cwd.split('/').pop() || f.cwd);
  const rooms = folders
    .map((f, i) => ({ f, i }))
    .sort((a, b) => Number(b.f.layer ?? false) - Number(a.f.layer ?? false) || b.f.notes.length - a.f.notes.length || a.i - b.i)
    .map(({ f }) => f);
  const total = folders.reduce((sum, f) => sum + f.notes.length, 0);

  // 세션은 자기 서랍(방) 순서대로 세운다. 기억 폴더가 없는 세션(다른 도구)은 맨 아래.
  const homeOf = (id: string): MemoryFolder | undefined => rooms.find((f) => !f.layer && f.members.includes(id));
  const sessions = [
    ...rooms.filter((f) => !f.layer).flatMap((f) => f.members.map((id) => members.find((m) => m.id === id)).filter((m) => m !== undefined)),
    ...members.filter((m) => !homeOf(m.id)),
  ];
  // 밝히기: 올리거나 눌러 둔 세션이 읽는 방들만 남기고 나머지를 흐린다.
  const active = hover ?? pin;
  const activeSession = active?.startsWith('s:') ? active.slice(2) : null;
  // 밝은 쪽에 테두리를 두르지 않는다. 나머지를 흐리게만 한다.
  const sessCls = (id: string): string => (activeSession === null ? '' : activeSession === id ? 'on' : 'off');
  const roomCls = (f: MemoryFolder): string => (activeSession === null ? '' : f.members.includes(activeSession) ? 'on' : 'off');

  const openFolder = open ? folders.find((f) => f.key === open.folder) : undefined;
  const note = open && openFolder ? (openFolder.notes.find((n) => n.file === open.file) ?? null) : null;
  // 고른 기억이 사라졌으면(치움) 닫는다.
  const gone = open !== null && (!openFolder || (open.file !== INDEX && !note));
  useEffect(() => {
    if (gone) setOpen(null);
  }, [gone]);

  const replacer = note?.replaced_by && openFolder ? (openFolder.notes.find((n) => n.file === note.replaced_by) ?? null) : null;
  const pick = (folder: string, file: string): void => {
    setConfirming(false);
    if (open && open.folder === folder && open.file === file) {
      setOpen(null);
      return;
    }
    setOpen({ folder, file });
    bridge.send({ type: 'get_memory', folder, file });
  };
  const remove = (): void => {
    if (!open || open.file === INDEX) return;
    bridge.send({ type: 'remove_memory', folder: open.folder, file: open.file });
    setConfirming(false);
  };
  const body = doc && open && doc.folder === open.folder && doc.file === open.file ? doc.text : null;
  const isOpen = (folder: string, file: string): boolean => open?.folder === folder && open.file === file;

  // 고른 기억과 [[이름]]으로 이어진 기억들(`서랍/파일`). 같은 서랍에서 먼저 찾고, 없으면 다른 서랍에서.
  const linked = new Set<string>();
  if (open && note && openFolder) {
    const id = (f: MemoryFolder, n: MemoryNote): string => `${f.key}/${n.file}`;
    const find = (from: MemoryFolder, name: string): string | null => {
      const hit = (f: MemoryFolder): MemoryNote | undefined => f.notes.find((n) => n.slug === name || n.file === name);
      const same = hit(from);
      if (same) return id(from, same);
      for (const f of folders) {
        const n = hit(f);
        if (n) return id(f, n);
      }
      return null;
    };
    const me = id(openFolder, note);
    for (const f of folders)
      for (const n of f.notes)
        for (const name of n.links ?? []) {
          const to = find(f, name);
          const from = id(f, n);
          if (!to || to === from) continue;
          if (from === me) linked.add(to);
          if (to === me) linked.add(from);
        }
  }

  return (
    <div className={`rooms ${activeSession !== null ? 'focus' : ''}`}>
      <div className="rooms-layout">
        <aside className="rooms-side">
          <div className="rooms-h">세션 {sessions.length}</div>
          {sessions.map((m) => {
            const home = homeOf(m.id);
            const sub = home ? `${label(home)} 방` : m.engine && m.engine !== 'claude' ? `${m.engine} 로 돌아서 기억을 쓰지 않아요` : '방 없음';
            const k = `s:${m.id}`;
            return (
              <button
                key={m.id}
                type="button"
                className={`nm-card nm-sess ${sessCls(m.id)} ${pin === k ? 'me' : ''} ${home ? '' : 'loose'}`}
                aria-pressed={pin === k}
                onMouseEnter={() => setHover(k)}
                onMouseLeave={() => setHover(null)}
                onClick={() => setPin(pin === k ? null : k)}
              >
                <span className="nm-face" aria-hidden="true">
                  {faces[m.id] ? <img src={faces[m.id]} alt="" /> : <span className="nm-face-none">{m.name.slice(0, 1)}</span>}
                </span>
                <span className="nm-who">
                  <span className="nm-name-row">
                    <span className="nm-name">{m.name}</span>
                    <EngineLogo id={m.engine ?? 'claude'} small />
                  </span>
                  <span className="nm-sub">{sub}</span>
                </span>
              </button>
            );
          })}
          {loaded && sessions.length === 0 && <div className="nm-empty">지금 일하는 세션이 없어요.</div>}
        </aside>
        <div className="rooms-main">
          <div className="rooms-h">
            서랍 {folders.length} · 기억 {total}
            <span className="rooms-hint">세션을 누르면 그 세션이 읽는 방만 밝아져요</span>
          </div>
      <div className="rooms-grid">
        {rooms.map((f) => (
          <section key={f.key} className={`rooms-tile ${size(f)} ${roomCls(f)}`} title={f.cwd}>
            <h3>
              <span className="rooms-name">{label(f)}</span>
              <span className="rooms-count">
                {f.layer ? '공용 · ' : ''}기억 {f.notes.length}
              </span>
            </h3>
            <div className="rooms-read">
              {f.layer
                ? `같이 읽는 세션: ${f.members.map((id) => memberName(members, id)).join(', ') || '없음'}`
                : f.members.length
                  ? `${f.members.map((id) => memberName(members, id)).join(', ')}이 쌓고 읽어요`
                  : '지금 붙은 세션 없음 · 이 주제를 다시 꺼내면 이어 읽어요'}
            </div>
            <div className="rooms-words">
              {f.notes.map((n) => (
                <button
                  key={n.file}
                  type="button"
                  className={`rooms-word ${isOpen(f.key, n.file) ? 'on' : ''} ${linked.has(`${f.key}/${n.file}`) ? 'linked' : ''} ${n.replaced_by ? 'replaced' : !n.indexed && !n.via ? 'orphan' : ''}`}
                  aria-pressed={isOpen(f.key, n.file)}
                  title={linked.has(`${f.key}/${n.file}`) ? `고른 기억과 이어져 있어요${n.description ? ` · ${n.description}` : ''}` : n.replaced_by ? `새 기억으로 바뀐 옛 기억이에요${n.description ? ` · ${n.description}` : ''}` : n.description || undefined}
                  onClick={() => pick(f.key, n.file)}
                >
                  {n.name}
                </button>
              ))}
              {f.notes.length === 0 && <span className="dim">아직 배운 것이 없어요.</span>}
              <button type="button" className={`rooms-word index ${isOpen(f.key, INDEX) ? 'on' : ''}`} aria-pressed={isOpen(f.key, INDEX)} title="MEMORY.md · 세션이 늘 읽는 한 줄 요약들" onClick={() => pick(f.key, INDEX)}>
                목차
              </button>
            </div>
          </section>
        ))}
      </div>
      {loaded && folders.length === 0 && <div className="lane-empty">Claude Code 로 도는 세션이 없어서 볼 기억이 없어요.</div>}
      {open && openFolder ? (
        <div className="rooms-pop">
          <div className="rooms-pop-head">
            <b>{open.file === INDEX ? '목차' : (note?.name ?? '')}</b>
            <span className="dim">
              {label(openFolder)}
              {open.file === INDEX
                ? ' · MEMORY.md · 세션이 늘 읽는 한 줄 요약들'
                : note
                  ? `${note.kind ? ` · ${KIND_LABEL[note.kind] ?? note.kind}` : ''} · ${dayLabel(note.modified_ms)} ${timeLabel(note.modified_ms)} 고침`
                  : ''}
            </span>
            <span className="grow" />
            <button type="button" className="rooms-close" onClick={() => setOpen(null)}>
              닫기
            </button>
          </div>
          {note && note.replaced_by ? (
            <span className="memory-replaced">
              새 기억으로 바뀐 옛 기억이에요. 그래서 목차에서 뺐고, 세션은 새 기억을 읽어요.{' '}
              {replacer && (
                <button type="button" className="memory-replaced-go" onClick={() => pick(open.folder, replacer.file)}>
                  새 기억 「{replacer.name}」 보기
                </button>
              )}
            </span>
          ) : note && !note.indexed &&
            (note.via ? (
              <span className="memory-via">목차에는 없지만, 세션이 허브 「{note.via}」를 열면 찾아요.</span>
            ) : (
              <span className="memory-orphan">목차에 없어서 세션이 찾아 읽지 않아요.</span>
            ))}
          {body === null ? (
            <div className="dim">불러오는 중</div>
          ) : open.file === INDEX ? (
            <Markdown text={stripFrontMatter(body)} />
          ) : (
            <MemoryBody key={`${open.folder}/${open.file}`} text={body} />
          )}
          {note && (
            <div className="nm-foot">
              {confirming ? (
                <>
                  <Button label="정말 치우기" variant="destructive" onClick={remove} />
                  <Button label="그만두기" onClick={() => setConfirming(false)} />
                  <span className="manual-note">목차에서도 빠져요. 파일은 데이터 폴더의 memory-trash 에 남아요.</span>
                </>
              ) : (
                <Button label="치우기" variant="ghost" isDisabled={!connected} onClick={() => setConfirming(true)} />
              )}
            </div>
          )}
        </div>
      ) : (
        folders.length > 0 && <div className="rooms-pop empty dim">서랍 안의 기억 이름을 누르면 여기에 사람용 요약이 떠요. 틀린 기억은 치워 두세요.</div>
      )}
        </div>
      </div>
    </div>
  );
}
