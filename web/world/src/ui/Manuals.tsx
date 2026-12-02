// 매뉴얼 화면: 자주 시키는 일의 절차를 적어 두는 곳. 왼쪽이 목록, 오른쪽이 편집.

import { Button } from '@astryxdesign/core/Button';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { bridge } from '../bridge';
import { Markdown } from './Markdown';
import { memberName, useStore } from './state';

interface Draft {
  name: string;
  description: string;
  owner: string;
  body: string;
}

const EMPTY: Draft = { name: '', description: '', owner: '', body: '' };
// 담당을 정하지 않은 상태("누구나")를 가리키는 선택지 값.
const ANYONE = '__anyone';

// 고담비가 처음부터 넣어 두는 매뉴얼(데몬 manuals.rs). 세션이 일하며 만든 것과 따로 보인다.
const BUILTIN = new Set(['새-매뉴얼-만들기', '리포트-쓰기']);
export function isBuiltinManual(file: string): boolean {
  return BUILTIN.has(file);
}

// 본문을 읽기 화면용으로 나눈다: `## ` 제목마다 한 칸, 「절차」 칸의 번호 목록은 단계로.
// 코드 울타리 안의 `#` 과 번호는 제목·단계로 치지 않는다.
interface Section { title: string; text: string }
function sections(body: string): Section[] {
  const out: Section[] = [{ title: '', text: '' }];
  let fenced = false;
  for (const line of body.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const head = fenced ? null : /^##\s+(.+?)\s*$/.exec(line);
    if (head) out.push({ title: head[1], text: '' });
    else if (!fenced && /^#\s+/.test(line) && out.length === 1 && !out[0].text.trim()) continue;
    else out[out.length - 1].text += `${line}\n`;
  }
  return out.map((s) => ({ title: s.title, text: s.text.trim() })).filter((s) => s.title || s.text);
}
interface Step { title: string; more: string }
function steps(text: string): { intro: string; list: Step[] } {
  const list: Step[] = [];
  let intro = '';
  let fenced = false;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const start = fenced ? null : /^\d+[.)]\s+(.*)$/.exec(line);
    if (start) list.push({ title: start[1], more: '' });
    else if (list.length) list[list.length - 1].more += `${line.replace(/^ {1,4}/, '')}\n`;
    else intro += `${line}\n`;
  }
  return { intro: intro.trim(), list: list.map((s) => ({ title: s.title, more: s.more.trim() })) };
}
const isLong = (text: string): boolean => text.length > 420 || text.includes('```');

function ManualRead({ body }: { body: string }) {
  const parts = sections(body);
  if (!parts.length) return <p className="empty">본문이 비어 있어요. 「고치기」로 절차를 적어 주세요.</p>;
  // 이어진 짧은 칸은 한 줄에 나란히, 「절차」와 긴 칸은 한 줄을 다 쓴다.
  const rows: ReactNode[] = [];
  let run: Section[] = [];
  const flush = (): void => {
    if (!run.length) return;
    rows.push(<div className="mread-cards" key={`c${rows.length}`}>{run.map((s) => <section className="mread-card" key={s.title}>{s.title && <h3>{s.title}</h3>}<Markdown text={s.text} /></section>)}</div>);
    run = [];
  };
  for (const part of parts) {
    const flow = part.title.replace(/\s/g, '') === '절차' ? steps(part.text) : null;
    if (flow && flow.list.length >= 2) {
      flush();
      rows.push(<section className="mread-flow" key={`f${rows.length}`}>
        <h3>절차 <span>{flow.list.length}단계</span></h3>
        {flow.intro && <Markdown text={flow.intro} />}
        <ol>{flow.list.map((step, i) => <li key={i}>
          <span className="mread-num" aria-hidden="true">{i + 1}</span>
          <div className={step.more ? 'mread-step titled' : 'mread-step'}><Markdown text={step.title} />{step.more && <Markdown text={step.more} />}</div>
        </li>)}</ol>
      </section>);
    } else if (isLong(part.text)) {
      flush();
      rows.push(<section className="mread-card wide" key={`w${rows.length}`}>{part.title && <h3>{part.title}</h3>}<Markdown text={part.text} /></section>);
    } else run.push(part);
  }
  flush();
  return <>{rows}</>;
}

// switcher: 노트 화면의 「기억 · 매뉴얼」 바꾸기 단추. 있으면 제목 옆에 놓는다.
// initial: 처음에 열 매뉴얼(노트 배치도에서 누른 것). 없으면 첫 매뉴얼.
export function Manuals({ switcher, initial }: { switcher?: ReactNode; initial?: string } = {}) {
  const all = useStore((s) => s.manuals);
  // 세션이 만든 것을 위에, 기본 매뉴얼을 아래에.
  const manuals = [...all.filter((m) => !isBuiltinManual(m.file)), ...all.filter((m) => isBuiltinManual(m.file))];
  const members = useStore((s) => s.members);
  const doc = useStore((s) => s.manualDoc);
  const connected = useStore((s) => s.connected);
  // 고르지 않음(undefined), 새 매뉴얼(null), 고칠 매뉴얼의 파일 이름.
  const [file, setFile] = useState<string | null | undefined>(undefined);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [saved, setSaved] = useState<Draft>(EMPTY);
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState(false);
  // 고른 매뉴얼은 읽기 화면으로 먼저 보이고, 「고치기」를 눌러야 편집 양식이 나온다.
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState('');
  // 방금 보낸 요청이 기다리는 답: 본문 읽기, 양식 읽기, 저장.
  const waiting = useRef<'load' | 'template' | 'save' | null>(null);
  const seen = useRef(doc?.at ?? 0);

  const open = (next: string | null): void => {
    setFile(next);
    setEditing(next === null);
    setPreview(false);
    setConfirming(false);
    setNote('');
    setLoading(true);
    waiting.current = next === null ? 'template' : 'load';
    bridge.send({ type: 'get_manual', file: next ?? '_template' });
  };

  // 데몬이 보낸 본문을 받는다.
  useEffect(() => {
    if (!doc || doc.at <= seen.current) return;
    seen.current = doc.at;
    const kind = waiting.current;
    waiting.current = null;
    if (kind === 'template') {
      const fresh = { ...EMPTY, body: doc.body };
      setDraft(fresh);
      setSaved(fresh);
    } else if (kind === 'load' || kind === 'save') {
      const loaded = { name: doc.name, description: doc.description, owner: doc.owner ?? '', body: doc.body };
      setDraft(loaded);
      setSaved(loaded);
      setFile(doc.file);
      if (kind === 'save') setNote('저장했어요. 식구들은 다음에 일을 시작할 때부터 이 매뉴얼을 알아요.');
    }
    setLoading(false);
  }, [doc]);

  // 고르지 않았으면 첫 매뉴얼을 연다.
  const count = manuals.length;
  useEffect(() => {
    if (file === undefined && count > 0 && connected) open(manuals.find((m) => m.file === initial)?.file ?? manuals[0].file);
    // 목록이 처음 왔을 때 한 번만 연다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count, connected]);

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const change = (patch: Partial<Draft>): void => {
    setDraft({ ...draft, ...patch });
    setNote('');
  };
  const save = (): void => {
    waiting.current = 'save';
    bridge.send({
      type: 'save_manual',
      manual: {
        file: file ?? null,
        name: draft.name,
        description: draft.description,
        owner: draft.owner || null,
        body: draft.body,
      },
    });
  };
  const remove = (): void => {
    if (typeof file !== 'string') return;
    bridge.send({ type: 'remove_manual', file });
    setFile(undefined);
    setDraft(EMPTY);
    setSaved(EMPTY);
    setConfirming(false);
  };

  return (
    <div className="sheet-body">
      <div className="sheet-head">
        <h2>{switcher ? '노트' : '매뉴얼'}</h2>
        {switcher}
        <span className="dim">식구가 일을 받을 때 이 목록을 보고 맞는 매뉴얼을 찾아 읽어요. 같은 일을 두 번째로 하면 남길지 한 번 물어봐요.</span>
        <span className="grow" />
      </div>
      <div className="manuals">
        <nav className="manual-list">
          {file === null && <div className="manual-row selected">새 매뉴얼</div>}
          {manuals.map((manual) => (
            <button
              key={manual.file}
              type="button"
              className={`manual-row ${manual.file === file ? 'selected' : ''}`}
              onClick={() => open(manual.file)}
            >
              <span className="manual-name">{manual.name}</span>
              {manual.description && <span className="manual-desc">{manual.description}</span>}
              <span className="manual-owner">
                {isBuiltinManual(manual.file) && <span className="drawer-tag">기본</span>} {manual.owner ? `담당 ${memberName(members, manual.owner)}` : '누구나'}
              </span>
            </button>
          ))}
          {manuals.length === 0 && <div className="lane-empty">아직 매뉴얼이 없어요. 일이 쌓이면 자동으로 생겨요.</div>}
        </nav>
        {file === undefined ? (
          <div className="empty">왼쪽에서 고르면 내용을 보고 고칠 수 있어요.</div>
        ) : !editing ? (
          <div className="mread">
            <header className="mread-head">
              <div>
                <h3>{draft.name || (loading ? '불러오는 중' : '이름 없는 매뉴얼')}</h3>
                {draft.description && <p>{draft.description}</p>}
                <p className="mread-tags">
                  {typeof file === 'string' && isBuiltinManual(file) && <span>고담비 기본</span>}
                  <span>{draft.owner ? `담당 ${memberName(members, draft.owner)}` : '누구나 써요'}</span>
                </p>
              </div>
              <Button label="고치기" size="sm" isDisabled={loading} onClick={() => setEditing(true)} />
            </header>
            {!loading && <ManualRead body={draft.body} />}
          </div>
        ) : (
          <div className="manual-edit editor">
            {typeof file === 'string' && <div><Button label="읽기 화면으로" size="sm" onClick={() => setEditing(false)} /></div>}
            <div className="manual-fields">
              <TextInput
                label="이름"
                value={draft.name}
                placeholder="예: 의존성 버전 올리기"
                width="100%"
                onChange={(value) => change({ name: value })}
              />
              <Selector
                label="담당"
                value={draft.owner || ANYONE}
                options={[
                  { value: ANYONE, label: '누구나' },
                  ...members.map((member) => ({ value: member.id, label: member.name })),
                  ...(draft.owner && !members.some((m) => m.id === draft.owner) ? [{ value: draft.owner, label: draft.owner }] : []),
                ]}
                onChange={(value) => change({ owner: value === ANYONE ? '' : value })}
              />
            </div>
            <TextInput
              label="언제 쓰나"
              description="이 한 줄을 보고 식구가 쓸지 말지를 정해요."
              value={draft.description}
              width="100%"
              onChange={(value) => change({ description: value })}
            />
            <div className="manual-tabs">
              <SegmentedControl label="본문 보기 방식" size="sm" value={preview ? 'preview' : 'write'} onChange={(value) => setPreview(value === 'preview')}>
                <SegmentedControlItem value="write" label="본문 쓰기" />
                <SegmentedControlItem value="preview" label="미리 보기" />
              </SegmentedControl>
            </div>
            {preview ? (
              <div className="manual-preview">
                <Markdown text={draft.body} />
              </div>
            ) : (
              <textarea
                className="manual-body"
                value={draft.body}
                spellCheck={false}
                disabled={loading}
                placeholder={loading ? '불러오는 중' : '절차를 마크다운으로 적어요'}
                onChange={(event) => change({ body: event.target.value })}
              />
            )}
            <div className="manual-foot">
              {typeof file === 'string' &&
                (confirming ? (
                  <>
                    <Button label="정말 치우기" variant="destructive" onClick={remove} />
                    <Button label="그만두기" onClick={() => setConfirming(false)} />
                  </>
                ) : (
                  <Button label="치우기" variant="ghost" isDisabled={!connected} onClick={() => setConfirming(true)} />
                ))}
              <span className="manual-note">{note || (dirty ? '저장하지 않은 내용이 있어요.' : '')}</span>
              <span className="grow" />
              <Button label="저장" variant="primary" isDisabled={!connected || loading || !dirty || !draft.name.trim()} onClick={save} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
