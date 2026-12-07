// 고른 구성원과의 대화 판: 머리말, 대화, 승인 카드, 입력.

import { Button } from '@astryxdesign/core/Button';
import { IconButton } from '@astryxdesign/core/IconButton';
import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';
import { bridge } from '../bridge';
import { SettingsDialog } from './Editor';
import { Icon } from './Icon';
import { EngineLogo, openDiskAccessSettings } from './Engines';
import { Face, useFaces } from './Face';
import { Markdown, openLink } from './Markdown';
import { ReportCards } from './ReportCards';
import { errorBody, NoticeLine } from './Notice';
import { isSendKey, isTouchDevice, sendHint } from './touch';
import {
  TASK_DRAG_TYPE,
  uploadFiles,
  setDragging,
  dropItem,
  acceptsDrop,
  REPORT_DRAG_TYPE,
  clearDraft,
  mergeDraft,
  pickMergeTarget,
  startDraft,
  isBusy,
  memberName,
  modelLabel,
  statusLabel,
  statusTone,
  streamOf,
  subscribeStream,
  useStore,
  type Chat,
  type Item,
  type Member,
  type Permission,
} from './state';
import { MergeUndoNote } from './Merge';
import { RouteNote } from './RouteBar';
import { ProgressLine } from './Progress';
import { ChipEditor, SentMessage, type EditorHandle } from './Attachments';
import { useSwipeClose } from './swipeClose';
import { usePresent } from './notify';

// 펼친 카드에 보여 줄 결과 글자 수 상한.
const RESULT_PREVIEW_CHARS = 6000;
// 맨 아래에서 이만큼 안쪽이면 "맨 아래에 있다" 고 본다.
const STICK_PX = 80;
// 대화를 이만큼 띄워 두고 있으면 끝낸 일을 본 것으로 친다.
const SEEN_AFTER_MS = 1200;

function clip(text: string): [string, boolean] {
  const chars = Array.from(text);
  return chars.length > RESULT_PREVIEW_CHARS ? [chars.slice(0, RESULT_PREVIEW_CHARS).join(''), true] : [text, false];
}

function pretty(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

// macOS 개인정보 보호(TCC)에 막힌 결과인지. 보호 폴더를 읽으면 이 말로 실패한다.
function blockedByMac(text: string): boolean {
  return /Operation not permitted/.test(text);
}

const ToolCard = memo(function ToolCard({ kind }: { kind: Extract<Item['kind'], { kind: 'tool_call' }> }) {
  const [open, setOpen] = useState(false);
  const state = kind.result === null ? 'running' : kind.result.is_error ? 'error' : 'done';
  const label = state === 'running' ? '실행 중' : state === 'error' ? '오류' : '완료';
  const [shown, clipped] = kind.result ? clip(kind.result.text) : ['', false];
  return (
    <div className={`tool ${state}`}>
      <button type="button" className="tool-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className={`tool-caret ${open ? 'open' : ''}`}>
          <Icon name="chevron" size={13} />
        </span>
        <span className="tool-name">{kind.name}</span>
        <span className="tool-summary">{kind.summary}</span>
        <span className="tool-state">{label}</span>
      </button>
      {kind.result && blockedByMac(kind.result.text) && (
        <div className="tool-tcc">
          <span>macOS 권한에 막혔어요. 고담비에 「전체 디스크 접근 권한」을 주면 읽을 수 있어요.</span>
          <Button label="권한 설정 열기" size="sm" variant="secondary" onClick={openDiskAccessSettings} />
        </div>
      )}
      {open && (
        <div className="tool-body">
          <div className="tool-label">입력</div>
          <pre className="code">
            <code>{pretty(kind.input)}</code>
          </pre>
          {kind.result === null ? (
            <div className="tool-label">결과를 기다리는 중</div>
          ) : (
            <>
              <div className="tool-label">
                {kind.result.is_error ? '결과 (오류)' : '결과'}
                {(kind.result.truncated || clipped) && ' · 일부만 표시'}
              </div>
              <pre className="code">
                <code>{shown}</code>
              </pre>
            </>
          )}
        </div>
      )}
    </div>
  );
});

type ToolKind = Extract<Item['kind'], { kind: 'tool_call' }>;

// 연달아 쓴 도구를 한 줄로 접는다: 「도구 8번 · Grep 4 · Bash 3 · Read 1」. 누르면 펼친다.
// 지금 돌고 있는 도구가 있으면 그 하나는 접힌 줄 아래에 늘 보인다.
function ToolGroup({ tools }: { tools: ToolKind[] }) {
  const [open, setOpen] = useState(false);
  const counts = new Map<string, number>();
  for (const t of tools) counts.set(t.name, (counts.get(t.name) ?? 0) + 1);
  const summary = Array.from(counts, ([name, n]) => `${name} ${n}`).join(' · ');
  const errors = tools.filter((t) => t.result?.is_error).length;
  const running = tools.find((t) => t.result === null) ?? null;
  return (
    <div className={`tool-group ${open ? 'open' : ''}`}>
      <button type="button" className="tool-group-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className={`tool-caret ${open ? 'open' : ''}`}>
          <Icon name="chevron" size={13} />
        </span>
        <Icon name="tools" size={15} />
        <span className="tool-group-count">도구 {tools.length}번</span>
        <span className="tool-summary">{summary}</span>
        {errors > 0 && <span className="tool-group-error">오류 {errors}</span>}
        <span className="tool-state">{running ? '실행 중' : '완료'}</span>
      </button>
      {open ? (
        <div className="tool-group-list">
          {tools.map((t) => (
            <ToolCard key={t.tool_use_id} kind={t} />
          ))}
        </div>
      ) : (
        running && <ToolCard kind={running} />
      )}
    </div>
  );
}

// 대화를 줄 단위로 묶는다: 연달아 나온 도구 호출은 한 묶음.
type Segment = { key: string; item: Item } | { key: string; tools: ToolKind[] };
function segment(items: Item[]): Segment[] {
  const out: Segment[] = [];
  let run: { key: string; tools: ToolKind[] } | null = null;
  let lastError: string | null = null;
  for (const item of items) {
    if (item.kind.kind === 'tool_call') {
      if (!run) {
        run = { key: `tools-${item.id}`, tools: [] };
        out.push(run);
      }
      run.tools.push(item.kind);
    } else {
      run = null;
      // 같은 오류가 머리말만 달리 연달아 오면(「Codex 오류」 뒤의 「턴이 오류로 끝났어요」) 앞의 것 하나만 보인다.
      const body = item.kind.kind === 'notice' ? errorBody(item.kind.level, item.kind.text) : null;
      if (body !== null && body === lastError) continue;
      lastError = body;
      out.push({ key: String(item.id), item });
    }
  }
  return out;
}

// 「정할 것」 칸(「OO가 정할 것」 도)을 떼어 낸다. 그 칸은 같은 높이(또는 더 높은) 제목이 나올 때까지다.
function splitDecision(text: string): { before: string; decision: string; after: string } | null {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => /^#{1,6}\s*\**\s*(?:\S+[이가]\s*)?정할\s*것/.test(l.trim()));
  if (at < 0) return null;
  const level = (lines[at].trim().match(/^#+/)?.[0].length ?? 2);
  let end = lines.length;
  for (let i = at + 1; i < lines.length; i++) {
    const h = lines[i].trim().match(/^(#{1,6})\s/);
    if (h && h[1].length <= level) {
      end = i;
      break;
    }
  }
  return { before: lines.slice(0, at).join('\n'), decision: lines.slice(at + 1, end).join('\n'), after: lines.slice(end).join('\n') };
}

// 정할 것 안의 선택지(A·B·C…). 「**A. …**」, 「안 A:」, 「- B)」 같은 줄머리를 찾는다.
function optionsOf(decision: string): string[] {
  const found = new Set<string>();
  const re = /(?:^|\n)\s*(?:[-*]\s+)?(?:\*\*)?\s*(?:안\s*)?([A-F])\s*(?:[.):]|안\b)/g;
  for (let m = re.exec(decision); m; m = re.exec(decision)) found.add(m[1]);
  return Array.from(found).sort();
}

function DecisionCard({ text, memberId, latest }: { text: string; memberId: string; latest: boolean }) {
  const options = optionsOf(text);
  const recommends = /추천/.test(text);
  const answer = (say: string): void => startDraft(memberId, say);
  return (
    <div className="decide">
      <div className="decide-head">
        <span className="decide-badge" aria-hidden="true">?</span>
        <b>정할 것</b>
      </div>
      <Markdown text={text} />
      {latest && (options.length > 1 || recommends) && (
        <div className="decide-actions">
          {options.map((o) => (
            <button key={o} type="button" className="decide-choice" onClick={() => answer(`${o}로 가`)}>
              {o}로 가
            </button>
          ))}
          {recommends && (
            <button type="button" className="decide-choice main" onClick={() => answer('추천대로 가')}>
              추천대로 가
            </button>
          )}
          <span className="decide-hint">누르면 입력창에 들어가요</span>
        </div>
      )}
    </div>
  );
}

// 내가 쓴 글 속 주소(http·https)를 누를 수 있게 한다(끌어서 고를 수 있게 <a> 가 아닌 글자 칸으로, Markdown.tsx 참고).
// 끝에 붙은 문장 부호는 주소에서 뺀다.
const URL_IN_TEXT = /https?:\/\/[^\s<>"'`]+/g;
function withLinks(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_IN_TEXT)) {
    const url = m[0].replace(/[.,;:!?)\]}」』]+$/, '');
    const start = m.index ?? 0;
    out.push(text.slice(last, start));
    out.push(
      <span key={start} className="ext-link" data-href={url} role="link" title={url}>
        {url}
      </span>,
    );
    last = start + url.length;
  }
  out.push(text.slice(last));
  return out;
}

const ItemView = memo(function ItemView({ item, members, latest = false }: { item: Item; members: Member[]; latest?: boolean }) {
  const kind = item.kind;
  switch (kind.kind) {
    case 'user_text':
      return (
        <div className="row mine">
          <SentMessage text={kind.text} renderText={withLinks} onBubbleClick={openLink} />
        </div>
      );
    case 'assistant_text': {
      const parts = splitDecision(kind.text);
      if (!parts) {
        return (
          <div className="row">
            <Markdown text={kind.text} />
            <ReportCards text={kind.text} />
          </div>
        );
      }
      return (
        <div className="row">
          {parts.before.trim() && <Markdown text={parts.before} />}
          <DecisionCard text={parts.decision} memberId={item.member_id} latest={latest} />
          {parts.after.trim() && <Markdown text={parts.after} />}
          <ReportCards text={kind.text} />
        </div>
      );
    }
    case 'tool_call':
      return (
        <div className="row">
          <ToolCard kind={kind} />
        </div>
      );
    case 'notice':
      return (
        <div className="row center">
          <NoticeLine level={kind.level} text={kind.text} />
        </div>
      );
    case 'handoff': {
      const [shown, clipped] = clip(kind.text);
      return (
        <div className="row">
          <div className={`handoff ${kind.result ? 'back' : 'out'}`}>
            <div className="handoff-head">
              <span className="handoff-kind">{kind.result ? '돌아온 결과' : '맡긴 일'}</span>
              <span className="handoff-who">
                {memberName(members, kind.from)} → {memberName(members, kind.to)}
              </span>
              <span className="handoff-task">업무 #{kind.task_id}</span>
            </div>
            <Markdown text={shown} />
            {clipped && <div className="tool-label">일부만 표시</div>}
          </div>
        </div>
      );
    }
  }
});

// 지금 쓰고 있는 답변. 글자가 올 때마다 이 조각만 다시 그린다.
function StreamTail({ memberId, onGrow }: { memberId: string; onGrow: () => void }) {
  const text = useSyncExternalStore(
    (listener) => subscribeStream(memberId, listener),
    () => streamOf(memberId),
  );
  // 화면 갱신에 맞춰 한 번씩만 마크다운으로 바꾼다.
  const [shown, setShown] = useState(text);
  useEffect(() => {
    const handle = requestAnimationFrame(() => setShown(text));
    return () => cancelAnimationFrame(handle);
  }, [text]);
  useLayoutEffect(onGrow, [shown, onGrow]);
  if (!shown) return null;
  return (
    <div className="row streaming">
      <Markdown text={shown} />
    </div>
  );
}

// 일하는 동안 보낸 말. 대화 기록에는 그 말을 시작할 때 들어가 그 답 바로 위에 놓인다. 그때까지는 맨 아래에 따로 보인다.
function QueuedTail({ texts, onGrow, onCancel }: { texts: string[]; onGrow: () => void; onCancel?: (text: string) => void }) {
  useLayoutEffect(onGrow, [texts.length, onGrow]);
  if (texts.length === 0) return null;
  return (
    <>
      {texts.map((text, i) => (
        <div className="row mine queued" key={`${i}:${text}`}>
          <SentMessage text={text} renderText={withLinks} />
          <span className="queued-note">
            {i === 0 ? '지금 일이 끝나면 이어서 해요' : `${i + 1}번째로 기다려요`}
            {onCancel && (
              <button type="button" className="queued-cancel" title="시작하기 전에 취소해요" onClick={() => onCancel(text)}>
                취소
              </button>
            )}
          </span>
        </div>
      ))}
    </>
  );
}

function PermissionCard({ permission }: { permission: Permission }) {
  const [sent, setSent] = useState(false);
  const answer = (allow: boolean): void => {
    setSent(true);
    bridge.send({
      type: 'resolve_permission',
      member_id: permission.member_id,
      request_id: permission.request_id,
      ...(allow ? { decision: 'allow' } : { decision: 'deny', message: '사용자가 거절했습니다' }),
    });
  };
  return (
    <div className="permission">
      <div className="permission-head">
        <span className="permission-title">승인 요청</span>
        <span className="tool-name">{permission.tool_name}</span>
        <span className="tool-summary">{permission.summary}</span>
      </div>
      <pre className="code">
        <code>{pretty(permission.input)}</code>
      </pre>
      <div className="permission-actions">
        <Button label="거절" isDisabled={sent} onClick={() => answer(false)} />
        <Button label="허용" variant="primary" isDisabled={sent} onClick={() => answer(true)} />
      </div>
    </div>
  );
}

function Composer({ member, connected }: { member: Member; connected: boolean }) {
  const [text, setText] = useState('');
  // 업무 화면에서 「이어서 시키기」를 누르면 그 글을 입력 칸에 채우고 끝에 커서를 둔다.
  const draft = useStore((s) => s.draft);
  useEffect(() => {
    if (!draft || draft.memberId !== member.id) return;
    clearDraft();
    if (draft.files) {
      area.current?.insertFiles(draft.files);
      return;
    }
    setText((prev) => mergeDraft(prev, draft));
    requestAnimationFrame(() => area.current?.focusEnd());
  }, [draft, member.id]);
  const area = useRef<EditorHandle>(null);
  const picker = useRef<HTMLInputElement>(null);
  const busy = isBusy(member.status);

  // 구성원을 바꾸면 바로 칠 수 있게 한다.
  // 손가락으로 쓰는 기기에서는 화면 키보드가 대화를 가리므로 저절로 올리지 않는다.
  useEffect(() => {
    if (!window.matchMedia('(pointer: coarse)').matches) area.current?.focusEnd();
  }, [member.id]);

  const send = (): void => {
    const body = text.trim();
    if (!body || !connected) return;
    // 간단 버전: 세션 하나가 한 주제다. 세션에 직접 쓴 말은 늘 앞 업무에 이어 붙는다.
    bridge.send({ type: 'send_message', member_id: member.id, text: body, new_task: false });
    setText('');
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!isSendKey(event)) return;
    event.preventDefault();
    send();
  };
  return (
    <div className="composer">
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          if (event.target.files?.length) uploadFiles(Array.from(event.target.files), member.id);
          event.target.value = '';
        }}
      />
      <IconButton
        label="파일 첨부"
        tooltip={window.matchMedia('(pointer: coarse)').matches ? undefined : '파일·캡처를 첨부해요(끌어 놓거나 Ctrl+V 해도 돼요). 세션이 경로로 읽어요'}
        size="lg"
        variant="secondary"
        icon={<Icon name="clip" size={18} />}
        isDisabled={!connected}
        onClick={() => picker.current?.click()}
      />
      <ChipEditor
        ref={area}
        className="composer-input"
        value={text}
        placeholder="메시지 입력"
        title={sendHint()}
        enterKeyHint={isTouchDevice() ? 'enter' : 'send'}
        onChange={setText}
        onFiles={(files) => uploadFiles(files, member.id)}
        onKeyDown={onKeyDown}
      />
      {busy && (
        <button
          type="button"
          className="stop-pill"
          aria-label="멈추기"
          title="하던 일 멈추기"
          disabled={!connected}
          onClick={() => bridge.send({ type: 'interrupt', member_id: member.id })}
        >
          <Icon name="stop" size={17} />
        </button>
      )}
      <button type="button" className="send-pill" aria-label="보내기" title={isTouchDevice() ? '보내기' : '보내기(Enter)'} disabled={!connected || !text.trim()} onClick={send}>
        <Icon name="send" size={19} />
      </button>
    </div>
  );
}

function turnLabel(chat: Chat | undefined): string | null {
  const turn = chat?.lastTurn;
  if (!turn) return null;
  const parts = [turn.outcome === 'success' ? '지난 응답 완료' : turn.outcome === 'interrupted' ? '지난 응답 멈춤' : '지난 응답 실패'];
  if (turn.duration_ms !== null) parts.push(`${(turn.duration_ms / 1000).toFixed(1)}초`);
  if (turn.cost_usd !== null) parts.push(`$${turn.cost_usd.toFixed(3)}`);
  return parts.join(' · ');
}

// 대화창 머리의 엔진 로고에 마우스를 올리면 보이는 이름.
const ENGINE_NAME: Record<string, string> = { claude: 'Claude Code로 실행해요', codex: 'Codex로 실행해요' };

export function ChatPanel({
  member,
  phone = false,
  onClose,
}: {
  member: Member;
  phone?: boolean;
  onClose: () => void;
}) {
  const chat = useStore((s) => s.chats[member.id]);
  const members = useStore((s) => s.members);
  const models = useStore((s) => s.models);
  const connected = useStore((s) => s.connected);
  // 머리에 붙일 얼굴 사진(세션 칩과 같은 것. 찍어 달라는 요청은 App 이 한다).
  const face = useFaces()[member.id];
  // 「설정」 을 누르면 설정 창(이름·작업 폴더·모델·승인·성격, 세션 삭제)을 화면 가운데에 띄운다.
  const [settingsOpen, setSettingsOpen] = useState(false);
  // 다른 세션으로 바꾸면 창을 닫는다(창은 열 때의 세션을 고친다).
  useEffect(() => setSettingsOpen(false), [member.id]);
  const scroller = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // 맨 아래에 붙어 있어야 하는가. 붙어 있는 동안에는 대화 길이가 바뀔 때마다 맨 아래로 따라간다.
  const stick = useRef(true);
  // 사용자가 마지막으로 직접 스크롤을 건드린 시각.
  const touchedAt = useRef(0);
  // 지난 스크롤 위치. 사용자가 위로 올렸는지 보려고 둔다.
  const lastTop = useRef(0);
  const [away, setAway] = useState(false);

  // 끝낸 일을 봤다고 데몬에 알린다(다른 기기의 표시도 같이 꺼진다).
  // 이 판이 떠 있고 자리에 있을 때만, 잠깐 머문 뒤에 보낸다(세션을 훑어 넘기는 것은 본 것으로 치지 않는다).
  const present = usePresent();
  const unseen = member.unread === true;
  useEffect(() => {
    if (!unseen || !present || !connected) return;
    const timer = window.setTimeout(() => bridge.send({ type: 'mark_seen', member_id: member.id }), SEEN_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [unseen, present, connected, member.id]);

  const toBottom = (): void => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  };
  const follow = useRef(() => {
    if (stick.current) toBottom();
  }).current;
  const onScroll = (): void => {
    const el = scroller.current;
    if (!el) return;
    const top = el.scrollTop;
    const movedUp = top < lastTop.current - 1;
    lastTop.current = top;
    const atBottom = el.scrollHeight - top - el.clientHeight < STICK_PX;
    // 화면에 들어온 글이 제 높이를 찾으면서(아래 .row 의 content-visibility) 스크롤이 저절로 움직이기도 한다.
    // 그때는 붙어 있던 것을 놓지 않는다. 사용자가 직접 움직였을 때만 판단한다.
    // 사용자가 위로 올렸으면 맨 아래 근처(STICK_PX 안)라도 바로 놓는다. 그러지 않으면 답이 쓰이는 동안
    // 조금씩 올리는 족족 맨 아래로 끌려 내려간다.
    const byUser = performance.now() - touchedAt.current < 1200;
    if (byUser && movedUp) stick.current = false;
    else if (atBottom) stick.current = true;
    else if (byUser) stick.current = false;
    setAway(!stick.current);
  };
  const touched = (): void => {
    touchedAt.current = performance.now();
  };
  // 글 높이가 바뀔 때마다(새 글, 글이 제 높이를 찾을 때, 판 크기가 바뀔 때) 붙어 있으면 다시 맨 아래로.
  useEffect(() => {
    const observer = new ResizeObserver(follow);
    if (list.current) observer.observe(list.current);
    if (scroller.current) observer.observe(scroller.current);
    return () => observer.disconnect();
  }, [follow]);
  // 구성원을 바꾸거나 기록이 처음 오면 맨 아래에서 시작한다.
  useLayoutEffect(() => {
    stick.current = true;
    setAway(false);
    toBottom();
  }, [member.id, chat?.loaded]);
  useLayoutEffect(follow, [chat?.items, chat?.permissions, follow]);

  const pending = member.model_choice !== null && member.model !== null && !member.model.includes(member.model_choice);
  const tone = statusTone(member.status);
  // 머리를 끌어 판을 닫는다(휴대폰은 아래로, 넓은 화면은 오른쪽으로).
  const swipe = useSwipeClose(phone, onClose);

  return (
    <section
      className="chat"
      onDragOver={(event) => {
        if (acceptsDrop(event.dataTransfer.types)) {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          event.currentTarget.classList.add('drop-ready');
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.classList.remove('drop-ready');
      }}
      onDrop={(event) => {
        event.currentTarget.classList.remove('drop-ready');
        setDragging(false);
        // 입력 칸 위에 글을 놓으면 브라우저가 그 자리에 넣어 준다. 그때는 따로 붙이지 않는다.
        const intoBox = event.target instanceof Element && event.target.closest('.chip-editor') !== null;
        if (intoBox && !event.dataTransfer.files.length && !event.dataTransfer.getData(REPORT_DRAG_TYPE) && !event.dataTransfer.getData(TASK_DRAG_TYPE)) return;
        dropItem(event, member.id);
      }}
    >
      <header className="chat-head" onPointerDown={swipe.onPointerDown}>
        {/* 끌어 내릴 수 있다는 표시(휴대폰만 보인다). */}
        {phone && <div className="grabber" aria-hidden="true" />}
        <div className="chat-title">
          {face && <Face url={face} className="chat-face" />}
          <span className="chat-name">{member.name}</span>
          <span className="chat-engine" title={ENGINE_NAME[member.engine ?? 'claude']}>
            <EngineLogo id={member.engine ?? 'claude'} small />
          </span>
          <span className={`pill ${tone}`}>{statusLabel(member.status)}</span>
          <span className="grow" />
          <IconButton
            label="설정"
            tooltip="설정: 이름·작업 폴더·모델·승인·성격, 세션 삭제"
            variant="ghost"
            icon={<Icon name="more" />}
            onClick={() => setSettingsOpen(true)}
          />
          <IconButton
            label="세션 복제"
            tooltip="지금까지의 대화를 그대로 복사한 세션을 하나 더 만들어요(같은 주제 3개까지). 이 세션이 바쁠 때 다른 일을 맡기기 좋아요"
            variant="ghost"
            icon={<Icon name="branch" />}
            isDisabled={!connected}
            onClick={() => bridge.send({ type: 'fork', member_id: member.id })}
          />
          <IconButton
            label="합치기"
            tooltip="이 세션을 다른 세션으로 합쳐요: 받은 일과 마지막 보고를 넘기고 이 세션은 닫혀요. 세션 칩을 다른 칩 위로 끌어 놓아도 돼요"
            variant="ghost"
            icon={<Icon name="merge" />}
            isDisabled={!connected || members.length < 2}
            onClick={() => pickMergeTarget(member.id)}
          />
          <IconButton
            label="닫기"
            tooltip={phone ? '대화 닫고 방으로(이름 줄을 아래로 끌어도 닫혀요)' : '대화 닫기(이름 줄을 오른쪽으로 끌어도 닫혀요)'}
            variant="ghost"
            icon={<Icon name="close" />}
            onClick={onClose}
          />
        </div>
        <ProgressLine memberId={member.id} diagram />
        {pending && <span className="hint">모델은 다음 메시지부터 바뀌어요</span>}
        {member.status.state === 'failed' && <div className="chat-failure">{member.status.message}</div>}
        <RouteNote member={member} members={members} />
        <MergeUndoNote memberId={member.id} />
      </header>

      <div
        className="chat-scroll"
        ref={scroller}
        onScroll={onScroll}
        onWheel={touched}
        onPointerDown={touched}
        onTouchMove={touched}
        onKeyDown={touched}
      >
        <div className="chat-list" ref={list}>
        {!chat?.loaded ? (
          <div className="empty">대화를 불러오는 중</div>
        ) : chat.items.length === 0 && !streamOf(member.id) ? (
          <div className="empty">
            아직 나눈 말이 없어요.
            <br />
            아래에 적어서 {member.name}에게 일을 맡겨 보세요.
          </div>
        ) : (
          (() => {
            const lastAnswer = [...chat.items].reverse().find((i) => i.kind.kind === 'assistant_text')?.id;
            return segment(chat.items).map((seg) =>
              'tools' in seg ? (
                seg.tools.length === 1 ? (
                  <div className="row" key={seg.key}>
                    <ToolCard kind={seg.tools[0]} />
                  </div>
                ) : (
                  <div className="row" key={seg.key}>
                    <ToolGroup tools={seg.tools} />
                  </div>
                )
              ) : (
                <ItemView key={seg.key} item={seg.item} members={members} latest={seg.item.id === lastAnswer} />
              ),
            );
          })()
        )}
        <StreamTail memberId={member.id} onGrow={follow} />
        <QueuedTail texts={member.queued ?? []} onGrow={follow} onCancel={(text) => bridge.send({ type: 'cancel_queued', member_id: member.id, text })} />
        </div>
      </div>
      {away && (
        <button
          type="button"
          className="jump"
          onClick={() => {
            stick.current = true;
            setAway(false);
            toBottom();
          }}
        >
          <Icon name="down" size={13} />
          맨 아래로
        </button>
      )}

      {chat && chat.permissions.length > 0 && (
        <div className="permissions">
          {chat.permissions.map((permission) => (
            <PermissionCard key={permission.request_id} permission={permission} />
          ))}
        </div>
      )}
      <Composer member={member} connected={connected} />
      {/* 네이티브 <dialog> 의 맨 위 층에 뜨므로 대화 판이 잘라 내지 않는다. */}
      {settingsOpen && (
        <SettingsDialog
          key={member.id}
          memberId={member.id}
          info={[member.model && `답한 모델 ${modelLabel(models, member.model)}`, turnLabel(chat)].filter(Boolean).join(' · ') || null}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </section>
  );
}
