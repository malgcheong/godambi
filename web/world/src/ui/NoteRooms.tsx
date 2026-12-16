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
import { askTidy, memberName, useStore, type MemoryFolder, type MemoryNote, type TidyItem } from './state';

// 목차 파일(MEMORY.md)을 가리키는 이름.
const INDEX = 'MEMORY';

// 방 크기: 공용은 가로 한 줄, 그 밖은 기억 수에 따라 큰 방·중간 방·작은 방.
const size = (f: MemoryFolder): string => (f.layer ? 'wide' : f.notes.length >= 10 ? 'big' : f.notes.length >= 3 ? 'mid' : '');

// 정리 제안의 종류와 화면 순서.
const TIDY_KINDS: [string, string][] = [
  ['topic', '빈 주제'],
  ['stray', '쓰지 않는 기억 폴더'],
  ['dup', '겹친 기억'],
  ['move', '다른 주제에 맞는 기억'],
];

// 「정리」 판: 치울 만한 것을 체크 목록으로 보이고, 고른 것만 적용한다(지우지 않고 휴지통으로 옮긴다).
// 「다른 주제에 맞는 기억」 은 휴지통이 아니라 그 주제로 옮기고, 왜 그렇게 봤는지 한 줄을 아래에 보인다.
function TidyPanel({ onClose }: { onClose: () => void }) {
  const tidy = useStore((s) => s.tidy);
  const done = useStore((s) => s.tidyDone);
  const connected = useStore((s) => s.connected);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // 한 번 본 제안. 겹친 기억이 나중에 더해질 때 이미 끈 것을 다시 켜지 않는다.
  const [seen, setSeen] = useState<Set<string>>(new Set());
  const items: TidyItem[] = tidy?.items ?? [];
  const ids = items.map((i) => i.id).join('\n');
  useEffect(() => {
    const fresh = items.filter((i) => !seen.has(i.id));
    if (fresh.length === 0) return;
    setSeen(new Set([...seen, ...fresh.map((i) => i.id)]));
    setPicked(new Set([...picked, ...fresh.filter((i) => i.pick).map((i) => i.id)]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids]);
  const chosen = items.filter((i) => picked.has(i.id));
  const toggle = (id: string): void => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    setPicked(next);
  };
  const apply = (): void => {
    bridge.send({ type: 'apply_tidy', ids: chosen.map((i) => i.id) });
  };
  const last = tidy?.last ?? null;
  return (
    <div className="tidy">
      <div className="rooms-pop-head">
        <b>정리</b>
        {tidy?.scanning && <span className="dim">찾는 중</span>}
        {done && <span className="dim">{done.done}개 {done.undone ? '되돌림' : '정리함'}{done.failed.length ? ` · ${done.failed.length}개 실패` : ''}</span>}
        <span className="grow" />
        <button type="button" className="rooms-close" onClick={onClose}>
          닫기
        </button>
      </div>
      {!tidy && <div className="dim">불러오는 중</div>}
      {tidy && items.length === 0 && !tidy.scanning && <div className="dim">정리할 것이 없어요.</div>}
      {TIDY_KINDS.map(([kind, title]) => {
        const rows = items.filter((i) => i.kind === kind);
        if (rows.length === 0) return null;
        return (
          <div key={kind} className="tidy-group">
            <div className="tidy-h">
              {title} {rows.length}
            </div>
            {rows.map((i) => (
              <div key={i.id}>
                <label className="tidy-row">
                  <input type="checkbox" checked={picked.has(i.id)} onChange={() => toggle(i.id)} />
                  <span className="tidy-title" title={i.title}>
                    {i.kind === 'stray' && i.title.length > 44 ? `…${i.title.slice(-42)}` : i.title}
                  </span>
                  <span className="tidy-detail">{i.detail}</span>
                </label>
                {i.why && <div className="tidy-why">{i.why}</div>}
              </div>
            ))}
          </div>
        );
      })}
      {done?.failed.map((f) => (
        <div key={f} className="memory-orphan">
          {f}
        </div>
      ))}
      {items.length > 0 && (
        <div className="nm-foot">
          <Button label={`${chosen.length}개 적용`} variant="primary" isDisabled={!connected || chosen.length === 0} onClick={apply} />
          {chosen.some((i) => i.kind !== 'move') && <span className="manual-note">휴지통(memory-trash)으로 옮겨요.</span>}
        </div>
      )}
      {last && (
        <div className="tidy-last">
          <span className="dim">
            {dayLabel(last.stamp * 1000)} {timeLabel(last.stamp * 1000)} 정리 · {last.count}개
          </span>
          <button type="button" className="rooms-tidy" disabled={!connected} onClick={() => bridge.send({ type: 'undo_tidy', stamp: last.stamp })}>
            되돌리기
          </button>
        </div>
      )}
    </div>
  );
}

export function NoteRooms() {
  const folders = useStore((s) => s.memories);
  const loaded = useStore((s) => s.memoriesLoaded);
  const members = useStore((s) => s.members);
  const doc = useStore((s) => s.memoryDoc);
  const connected = useStore((s) => s.connected);
  // 펼친 기억 하나.
  const [open, setOpen] = useState<{ folder: string; file: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [tidying, setTidying] = useState(false);
  const openTidy = (): void => {
    askTidy();
    setTidying(true);
  };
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
  // 새 기억으로 바뀐 옛 기억은 목록에 세우지 않는다. 지금 기억을 열면 「이전 버전」 으로 본다.
  const current = (f: MemoryFolder): MemoryNote[] => f.notes.filter((n) => !n.replaced_by);
  const total = folders.reduce((sum, f) => sum + current(f).length, 0);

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

  // 연 기억의 버전들: 맨 앞이 지금 기억, 그 뒤로 바뀌기 전 기억들(새것부터).
  const versions: MemoryNote[] = [];
  if (note && openFolder) {
    let head = note;
    for (let i = 0; i < 50 && head.replaced_by; i++) {
      const next = openFolder.notes.find((n) => n.file === head.replaced_by);
      if (!next) break;
      head = next;
    }
    const olds: MemoryNote[] = [];
    const walk = (file: string): void => {
      for (const n of openFolder.notes) if (n.replaced_by === file && !olds.includes(n) && olds.length < 50) { olds.push(n); walk(n.file); }
    };
    walk(head.file);
    olds.sort((a, b) => b.modified_ms - a.modified_ms);
    if (olds.length > 0) versions.push(head, ...olds);
  }
  const headFile = versions[0]?.file ?? open?.file;
  const show = (folder: string, file: string): void => {
    setConfirming(false);
    setOpen({ folder, file });
    bridge.send({ type: 'get_memory', folder, file });
  };
  const pick = (folder: string, file: string): void => {
    setConfirming(false);
    if (open && open.folder === folder && (open.file === file || headFile === file)) {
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
  // 이전 버전을 보고 있을 때도 목록에서는 그 기억의 지금 것이 골라진 것으로 보인다.
  const isOpen = (folder: string, file: string): boolean => open?.folder === folder && (open.file === file || (file !== INDEX && headFile === file));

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
            const sub = home ? `${label(home)} 주제` : m.engine && m.engine !== 'claude' ? `${m.engine} 세션은 기억을 쓰지 않아요` : '주제 없음';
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
            주제 {folders.length} · 기억 {total}
            <span className="rooms-hint">세션을 누르면 그 세션의 주제만 밝아져요</span>
            <span className="grow" />
            <button type="button" className="rooms-tidy" aria-pressed={tidying} disabled={!connected} onClick={() => (tidying ? setTidying(false) : openTidy())}>
              정리
            </button>
          </div>
          {tidying && <TidyPanel onClose={() => setTidying(false)} />}
      <div className="rooms-grid">
        {rooms.map((f) => (
          <section key={f.key} className={`rooms-tile ${size(f)} ${roomCls(f)}`} title={f.cwd}>
            <h3>
              <span className="rooms-name">{label(f)}</span>
              <span className="rooms-count">
                {f.layer ? '공용 · ' : ''}기억 {current(f).length}
              </span>
            </h3>
            <div className="rooms-read">
              {f.layer
                ? `같이 읽는 세션: ${f.members.map((id) => memberName(members, id)).join(', ') || '없음'}`
                : f.members.length
                  ? `쓰는 세션: ${f.members.map((id) => memberName(members, id)).join(', ')}`
                  : '지금 연결된 세션 없음'}
            </div>
            <div className="rooms-words">
              {current(f).map((n) => (
                <button
                  key={n.file}
                  type="button"
                  className={`rooms-word ${isOpen(f.key, n.file) ? 'on' : ''} ${linked.has(`${f.key}/${n.file}`) ? 'linked' : ''} ${!n.indexed && !n.via ? 'orphan' : ''}`}
                  aria-pressed={isOpen(f.key, n.file)}
                  title={linked.has(`${f.key}/${n.file}`) ? `선택한 기억과 연결되어 있어요${n.description ? ` · ${n.description}` : ''}` : n.description || undefined}
                  onClick={() => pick(f.key, n.file)}
                >
                  {n.name}
                </button>
              ))}
              {current(f).length === 0 && <span className="dim">아직 기억이 없어요.</span>}
              <button type="button" className={`rooms-word index ${isOpen(f.key, INDEX) ? 'on' : ''}`} aria-pressed={isOpen(f.key, INDEX)} title="MEMORY.md · 세션이 늘 읽는 한 줄 요약들" onClick={() => pick(f.key, INDEX)}>
                목차
              </button>
            </div>
          </section>
        ))}
      </div>
      {loaded && folders.length === 0 && <div className="lane-empty">Claude Code로 실행 중인 세션이 없어서 볼 기억이 없어요.</div>}
      {open && openFolder ? (
        <div className="rooms-pop">
          <div className="rooms-pop-head">
            <b>{open.file === INDEX ? '목차' : (note?.name ?? '')}</b>
            <span className="dim">
              {label(openFolder)}
              {open.file === INDEX
                ? ' · MEMORY.md · 세션이 늘 읽는 한 줄 요약들'
                : note
                  ? `${note.kind ? ` · ${KIND_LABEL[note.kind] ?? note.kind}` : ''} · ${dayLabel(note.modified_ms)} ${timeLabel(note.modified_ms)} 수정`
                  : ''}
            </span>
            <span className="grow" />
            <button type="button" className="rooms-close" onClick={() => setOpen(null)}>
              닫기
            </button>
          </div>
          {versions.length > 0 && (
            <div className="memory-versions" role="tablist" aria-label="버전">
              {versions.map((v, k) => (
                <button key={v.file} type="button" role="tab" aria-selected={v.file === open.file} className={`memory-version ${v.file === open.file ? 'on' : ''}`} title={v.name} onClick={() => show(open.folder, v.file)}>
                  {k === 0 ? '지금' : `${dayLabel(v.modified_ms).slice(5)} ${timeLabel(v.modified_ms)}`}
                </button>
              ))}
            </div>
          )}
          {note && note.replaced_by ? null : note && !note.indexed &&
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
                  <Button label="정말 삭제" variant="destructive" onClick={remove} />
                  <Button label="취소" onClick={() => setConfirming(false)} />
                  <span className="manual-note">목차에서도 빠져요. 파일은 데이터 폴더의 memory-trash에 남아요.</span>
                </>
              ) : (
                <Button label="삭제" variant="ghost" isDisabled={!connected} onClick={() => setConfirming(true)} />
              )}
            </div>
          )}
        </div>
      ) : (
        folders.length > 0 && <div className="rooms-pop empty dim">기억을 선택해 주세요.</div>
      )}
        </div>
      </div>
    </div>
  );
}
