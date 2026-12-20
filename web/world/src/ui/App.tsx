// 사무실 위에 뜨는 화면 전체: 세션 목록, 「시키기」 칸, 사용량, 대화 판, 알림.

import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Theme } from '@astryxdesign/core/theme';
import { chocolateTheme } from '@astryxdesign/theme-chocolate/built';
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { bridge } from '../bridge';
import { onViewSize } from '../viewport';
import { ChatPanel } from './Chat';
import { Files } from './Files';
import { Notes } from './Notes';
import { Icon } from './Icon';
import { Face, useFaces, useWantFaces } from './Face';
import { RouteBar } from './RouteBar';
import { PREVIEW_EVENT, RouteStage, afterHandoff } from './RouteStage';
import { TOUR_EVENT, TOUR_STEPS, Tour } from './Tour';
import { clearNotices, markAllRead, markToastRead, startNotify, toggleNotify, useNotices, useNotifyMode, usePresent, type NotifyMode } from './notify';
import { UsageView } from './Usage';
import { UsageTable } from './UsageTable';
import { EngineLogo, SettingsView, UpdateBanner } from './Engines';
import { ServerSwitch } from './Remote';
import { Onboarding, onboardingClosed } from './Onboarding';
import { MergeLayer, RemoveLayer } from './Merge';
import { DecorPanel, startDecor, useDecor } from './Decor';
import { type RoomName } from '../room-choice';
import {
  setDragging,
  dropItem,
  acceptsDrop,
  askMerge,
  askRemove,
  draggingOtherSession,
  sessionDrag,
  chipDropZone,
  moveMember,
  SESSION_DRAG_TYPE,
  accentOf,
  apply,
  clearError,
  contextRatio,
  contextLabel,
  diagnosis,
  helloReceived,
  dismissToast,
  undoMerge,
  select,
  setConnected,
  ROUTE_TARGET,
  startDraft,
  uploadFiles,
  statusLabel,
  statusTone,
  useStore,
  type Member,
  type Toast,
} from './state';

// 대화 판의 폭(CSS 픽셀): 창 폭의 일정 비율, 좁은 창에서는 최소 폭, 아주 넓은 창에서는 최대 폭.
const PANEL_MIN = 460;
const PANEL_MAX = 860;
const PANEL_SHARE = 0.35;
// 사용자가 판 왼쪽 끝을 끌어 정한 폭. 이 기기에만 기억한다(두 번 누르면 자동 폭으로 돌아간다).
const PANEL_KEY = 'nh-simple.panelWidth';
// 끌어서 줄일 수 있는 가장 좁은 판, 방을 그릴 가장 좁은 폭.
// 판은 창을 다 덮을 때까지 넓힐 수 있다(사용자 요청 12-20). 방이 ROOM_MIN 보다 좁게 남으면 판이 방 위를 덮는 것으로 본다.
const PANEL_DRAG_MIN = 360;
const ROOM_MIN = 320;
// 가장 좁은 폭에서 이만큼 더 끌고 놓으면 판을 닫는다.
const PANEL_PULL_CLOSE = 120;
function savedPanelWidth(): number | null {
  try {
    const value = Number(window.localStorage.getItem(PANEL_KEY));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}
function savePanelWidth(width: number | null): void {
  try {
    if (width === null) window.localStorage.removeItem(PANEL_KEY);
    else window.localStorage.setItem(PANEL_KEY, String(width));
  } catch {
    // 저장이 막혀 있으면 이번 창에서만 쓴다.
  }
}
function clampPanel(width: number, windowWidth: number): number {
  return Math.round(Math.max(PANEL_DRAG_MIN, Math.min(windowWidth - GAP * 2, width)));
}
// 판이 방을 거의 다 덮었는가(옆에 남은 방이 ROOM_MIN 보다 좁다).
function panelCovers(width: number, windowWidth: number): boolean {
  return width + GAP * 2 > windowWidth - ROOM_MIN;
}
function panelWidthFor(windowWidth: number): number {
  return Math.round(Math.min(PANEL_MAX, Math.max(PANEL_MIN, windowWidth * PANEL_SHARE)));
}
// 방은 판의 둥근 모서리 밑까지 그린다(모서리 사이로 방이 보이게).
const CORNER = 24;
// 판과 창 가장자리 사이의 여백.
const GAP = 14;
// 창이 이보다 좁으면 방을 줄이지 않고 판을 방 위에 겹친다.
const NARROW = 900;
// 이보다 좁으면 휴대폰 배치: 방이 화면을 다 쓰고, 대화·편집은 화면 전체를 덮는 판으로 연다.
const PHONE = 640;
// 이보다 좁으면(아이패드 등) 대화 판과 리포트·사용량을 함께 열지 않는다. 나란히 두면 둘 다 너무 좁다.
// 휴대폰은 대화 판이 화면을 다 덮으므로 밑에 리포트를 남겨 두고(판을 닫으면 보던 리포트로 돌아간다), 그 사이 폭에서는 하나를 열면 다른 하나를 닫는다.
const SINGLE = 1200;
const isTablet = (): boolean => window.innerWidth >= PHONE && window.innerWidth < SINGLE;

// 세션이 하나도 없을 때의 안내. 밑에 작게 접속 기록을 붙인다(세션이 있는데도 이게 보이면 찍어 보내게).
function FirstHint() {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);
  // 붙자마자 세션 목록(hello)이 오기 전까지는 「없어요」 가 아니라 받는 중이다.
  const received = helloReceived();
  return (
    <div className="first-hint">
      <b>{received ? '아직 세션이 없어요' : '세션 목록을 받는 중이에요'}</b>
      {received && <span>아래 입력창에 일을 쓰면 주제별 세션이 생기고, 그 세션이 혼자 끝까지 맡아요.</span>}
      {/* 진단 줄은 목록이 안 올 때(붙었는데 멈춘 것처럼 보일 때)만 보인다. */}
      {!received && <small className="first-hint-diag">{diagnosis()}</small>}
    </div>
  );
}

// 대표색 위에 올릴 글자색(밝은 색 위에는 어두운 글자).
// 고른 세션이 없을 때와 「시키기」 칸이 쓰는 기본색.
const BASE_ACCENT = '#5b86c9';

function inkOn(color: string): string {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  return r * 0.299 + g * 0.587 + b * 0.114 > 160 ? '#2b2530' : '#ffffff';
}

const BELL_STATE: Record<NotifyMode, string> = {
  on: '알림 켜짐',
  off: '알림 꺼짐',
  ask: '알림 꺼짐(켜면 브라우저가 권한을 물어요)',
  blocked: '브라우저 설정에서 알림이 막혀 있어요',
  unsupported: '이 브라우저는 알림을 표시할 수 없어요(https로 열어야 해요)',
};

// 알림이 온 때. 오늘이면 시각만, 아니면 날짜도.
function whenOf(ms: number): string {
  const at = new Date(ms);
  const now = new Date();
  const time = at.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (at.toDateString() === now.toDateString()) return time;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (at.toDateString() === yesterday.toDateString()) return `어제 ${time}`;
  return `${at.getMonth() + 1}/${at.getDate()} ${time}`;
}

// 종 단추: 누르면 지나간 알림 목록이 열린다. 알림 켜고 끄기도 그 안에 있다.
// 화면에서 못 보고 지나간 알림이 있으면 종 위에 수를 붙인다(보고 넘긴 것·눌러 닫은 것은 세지 않는다).
function Bell({ onOpenChat }: { onOpenChat: (memberId: string) => void }) {
  const mode = useNotifyMode();
  const on = mode === 'on';
  const notices = useNotices();
  const unread = notices.filter((n) => !n.read).length;
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // 열려 있는 동안 온 알림도 바로 읽음으로.
  useEffect(() => {
    if (open) markAllRead();
  }, [open, notices]);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent): void => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    const esc = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);
  const label = `알림 모아 보기 · ${BELL_STATE[mode]}${unread ? ` · 안 본 알림 ${unread}개` : ''}`;
  return (
    <div className="bell-box" ref={box}>
      <button
        type="button"
        className={`bell ${on ? 'on' : ''} ${open ? 'open' : ''}`}
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name={on ? 'bell' : 'bellOff'} size={16} />
        {unread > 0 && <span className="bell-count">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div className="alog-list" role="dialog" aria-label="지나간 알림">
          <div className="alog-head">
            <b>알림</b>
            <span className="grow" />
            <button
              type="button"
              className={`alog-switch ${on ? 'on' : ''}`}
              disabled={mode === 'blocked' || mode === 'unsupported'}
              title={BELL_STATE[mode]}
              aria-pressed={on}
              onClick={() => void toggleNotify()}
            >
              {on ? '켜짐' : '꺼짐'}
            </button>
            {notices.length > 0 && (
              <button type="button" className="alog-clear" onClick={clearNotices}>
                모두 삭제
              </button>
            )}
          </div>
          {mode !== 'on' && <p className="alog-note">{BELL_STATE[mode]}. 알림은 그래도 여기 모여요.</p>}
          {notices.length === 0 ? (
            <p className="alog-empty">아직 온 알림이 없어요.</p>
          ) : (
            <ul>
              {[...notices].reverse().map((n, i) => (
                <li key={`${n.at}-${i}`}>
                  <button
                    type="button"
                    className={`alog-item ${n.tone}`}
                    disabled={n.memberId === null}
                    onClick={() => {
                      if (n.memberId === null) return;
                      setOpen(false);
                      onOpenChat(n.memberId);
                    }}
                  >
                    <span className="alog-dot" aria-hidden="true" />
                    <span className="alog-text">
                      <b>{n.title}</b>
                      {n.body && <span>{n.body}</span>}
                    </span>
                    <small>{whenOf(n.at)}</small>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

// 화면 안의 알림. 누르면 그 업무 카드나 대화로 가고, 보인 지 8초 뒤에 저절로 사라진다.
// 자리를 비운 사이(최소화·한동안 손 안 댐)에 온 알림은 그동안 남겨 두고, 돌아온 때부터 15초 뒤에 사라진다.
const TOAST_LIFE = 8_000;
const TOAST_LIFE_HELD = 15_000;
const timeOf = (ms: number): string => new Date(ms).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
function Toasts({ toasts, onOpenChat }: { toasts: Toast[]; onOpenChat: (memberId: string) => void }) {
  const present = usePresent();
  // 알림마다 사람이 처음 볼 수 있었던 때(자리에 있을 때 그려진 때).
  const seenAt = useRef(new Map<number, number>());
  const [, redraw] = useState(0);
  const deadline = (toast: Toast): number => {
    const seen = seenAt.current.get(toast.id) ?? Date.now();
    return seen + (seen - toast.at > 1_000 ? TOAST_LIFE_HELD : TOAST_LIFE);
  };
  useEffect(() => {
    const seen = seenAt.current;
    for (const id of [...seen.keys()]) if (!toasts.some((t) => t.id === id)) seen.delete(id);
    // 자리를 비웠으면 시계를 세지 않는다.
    if (!present || toasts.length === 0) return;
    const now = Date.now();
    let fresh = false;
    for (const toast of toasts) {
      if (!seen.has(toast.id)) {
        seen.set(toast.id, now);
        fresh = true;
      }
    }
    if (fresh) redraw((n) => n + 1);
    const next = Math.min(...toasts.map(deadline));
    const timer = window.setTimeout(() => {
      const at = Date.now();
      // 자리에 있는 동안 떠 있다 사라졌으면 본 것으로 친다(종 단추의 수는 놓친 알림만 센다).
      for (const toast of toasts) {
        if (deadline(toast) > at + 50) continue;
        dismissToast(toast.id);
        markToastRead(toast.id);
      }
    }, Math.max(500, next - now));
    return () => window.clearTimeout(timer);
  }, [toasts, present]);
  const undoable = useStore((s) => s.undoable);
  const unmerging = useStore((s) => s.unmerging);
  if (toasts.length === 0) return null;
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast ${toast.tone}`}>
          <span className="toast-badge" aria-hidden="true">
            {toast.tone === 'ok' ? <Icon name="check" size={16} /> : '!'}
          </span>
          <button
            type="button"
            className="toast-main"
            onClick={() => {
              dismissToast(toast.id);
              markToastRead(toast.id);
              if (toast.memberId !== null) onOpenChat(toast.memberId);
            }}
          >
            {(() => {
              const seen = seenAt.current.get(toast.id);
              const held = seen === undefined ? !present : seen - toast.at > 1_000;
              return held ? <small className="toast-when">자리 비운 사이 · {timeOf(toast.at)}</small> : null;
            })()}
            <b>{toast.title}</b>
            <span>{toast.body}</span>
          </button>
          {toast.undoMerge !== undefined && undoable.some((u) => u.from === toast.undoMerge) && (
            <button
              type="button"
              className="toast-undo"
              disabled={unmerging !== null}
              onClick={() => {
                undoMerge(toast.undoMerge as string);
                dismissToast(toast.id);
              }}
            >
              되돌리기
            </button>
          )}
          <button
            type="button"
            className="toast-close"
            aria-label="알림 닫기"
            onClick={() => {
              dismissToast(toast.id);
              markToastRead(toast.id);
            }}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

function MemberChip({
  member,
  index,
  selected,
  waiting,
  face,
  onPick,
}: {
  member: Member;
  index: number;
  selected: boolean;
  waiting: number;
  face: string | undefined;
  onPick: (id: string) => void;
}) {
  const ratio = contextRatio(member);
  const accent = accentOf(member, index);
  return (
    <button
      type="button"
      className={`chip ${selected ? 'selected' : ''} ${statusTone(member.status)}`}
      aria-pressed={selected}
      style={{ '--accent': accent, '--on-accent': inkOn(accent) } as CSSProperties}
      onClick={() => onPick(member.id)}
      // 다른 세션 칩의 가운데에 놓으면 그 세션으로 합치고(확인 카드가 먼저 뜬다),
      // 왼쪽·오른쪽 가장자리에 놓으면 그 자리로 옮긴다.
      {...sessionDrag(member.id)}
      title={`${member.name} — 다른 칩 가운데에 놓으면 합치기, 가장자리에 놓으면 자리 옮기기`}
      onDragOver={(event) => {
        const chip = event.currentTarget;
        if (draggingOtherSession(event.dataTransfer.types, member.id)) {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          const zone = chipDropZone(event);
          chip.classList.toggle('merge-target', zone === 'merge');
          chip.classList.toggle('reorder-before', zone === 'before');
          chip.classList.toggle('reorder-after', zone === 'after');
        } else if (acceptsDrop(event.dataTransfer.types) && !event.dataTransfer.types.includes(SESSION_DRAG_TYPE)) {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
        }
      }}
      onDragLeave={(event) => event.currentTarget.classList.remove('merge-target', 'reorder-before', 'reorder-after')}
      onDrop={(event) => {
        event.currentTarget.classList.remove('merge-target', 'reorder-before', 'reorder-after');
        setDragging(false);
        const from = event.dataTransfer.getData(SESSION_DRAG_TYPE);
        if (from) {
          event.preventDefault();
          if (from === member.id) return;
          const zone = chipDropZone(event);
          if (zone === 'merge') askMerge(from, member.id);
          else moveMember(from, member.id, zone === 'after');
          return;
        }
        if (dropItem(event, member.id)) onPick(member.id);
      }}
    >
      {face ? <Face url={face} className="chip-face" /> : <span className="chip-dot" />}
      {/* 이름과 AI 도구 로고는 한 칸에 둔다(휴대폰 칩은 격자라 따로 두면 로고가 다음 줄로 떨어진다). */}
      <span className="chip-name-row">
        <span className="chip-name">{member.name}</span>
        <EngineLogo id={member.engine ?? 'claude'} small />
      </span>
      <span className="chip-status">{waiting > 0 ? `승인 ${waiting}건` : statusLabel(member.status)}</span>
      <span className={`chip-gauge ${ratio !== null && ratio >= 0.9 ? 'near' : ''}`} title={contextLabel(member)}>
        <i style={{ width: `${Math.min(100, (ratio ?? 0) * 100)}%` }} />
      </span>
    </button>
  );
}

export function App() {
  const members = useStore((s) => s.members);
  const selectedId = useStore((s) => s.selectedId);
  // 세션 칩의 색 점 자리에 캐릭터 얼굴 사진을 붙인다(Face.tsx).
  const faces = useFaces();
  useWantFaces(members.map((m) => m.id).join(','));
  const connected = useStore((s) => s.connected);
  const everConnected = useStore((s) => s.everConnected);
  const mismatch = useStore((s) => s.protocolMismatch);
  const rateLimit = useStore((s) => s.rateLimit);
  const codexRateLimit = useStore((s) => s.codexRateLimit);
  const error = useStore((s) => s.error);
  const chats = useStore((s) => s.chats);
  const draft = useStore((s) => s.draft);
  const lastRoute = useStore((s) => s.lastRoute);
  const openChat = useStore((s) => s.openChat);
  const routing = useStore((s) => s.routing);
  const openReport = useStore((s) => s.openReport);
  const openTask = useStore((s) => s.openTask);
  const toasts = useStore((s) => s.toasts);
  const [phone, setPhone] = useState(window.innerWidth < PHONE);
  // 휴대폰에서는 처음에 사무실만 보이고, 세션을 누르면 대화가 열린다.
  const [open, setOpen] = useState(window.innerWidth >= PHONE);
  const [night, setNight] = useState(false);
  // 지금 그리는 방(버튼에 없는 배치면 null: 사무실은 꾸미기 버튼이 보인다).
  const [currentRoom, setCurrentRoom] = useState<RoomName | null>(null);
  const [inside, setInside] = useState(false);
  // 왼쪽에 보이는 것: 사무실, 리포트, 설정, 사용량.
  const [view, setView] = useState<'room' | 'reports' | 'notes' | 'usage' | 'settings'>('room');
  // 처음 쓰는 사람 안내를 닫았는지(이 기기에 기억한다).
  const [onboardingOff, setOnboardingOff] = useState(onboardingClosed);
  // 사용법 둘러보기의 지금 단계(닫혀 있으면 null).
  const [tour, setTour] = useState<number | null>(null);
  // 대화 판을 연다. 아이패드 폭에서는 떠 있던 리포트·사용량을 닫고 사무실로 돌아간다.
  const openPanel = (): void => {
    if (isTablet() || covering) setView('room');
    setOpen(true);
  };
  const tasks = useStore((s) => s.tasks);
  const [narrow, setNarrow] = useState(window.innerWidth < NARROW);
  const [windowWidth, setWindowWidth] = useState(window.innerWidth);
  const [chosenWidth, setChosenWidth] = useState<number | null>(savedPanelWidth);
  // 대화 다시 열기 단추에 붙이는 어깨동무 단체 사진(방이 찍어 보낸다).
  const [groupPhoto, setGroupPhoto] = useState<string | null>(null);
  useEffect(() => bridge.groupPhoto.on(setGroupPhoto, true), []);
  const panelWidth = chosenWidth === null ? panelWidthFor(windowWidth) : clampPanel(chosenWidth, windowWidth);
  // 판이 방 위를 덮는가: 좁은 창이거나, 넓은 창에서 판을 끌어 방을 거의 다 덮었을 때.
  // 이때는 좁은 창과 똑같이 다룬다(옆 칸들을 판만큼 밀지 않고, 파일·노트를 열면 판을 닫는다).
  const covering = !narrow && panelCovers(panelWidth, windowWidth);
  const overlay = narrow || covering;
  // 판 왼쪽 끝을 끌어 폭을 바꾼다. 움직임은 한 프레임에 한 번만 반영한다(방도 그만큼 다시 그린다).
  // 가장 좁은 폭에서 더 끌면 판이 손을 따라 오른쪽으로 밀려 나가고, PANEL_PULL_CLOSE 넘게 밀고 놓으면 닫힌다
  // (사용자 요청 11-26). 닫았다 다시 열면 끌기 전 폭으로 연다.
  const startResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const panel = handle.parentElement;
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add('resizing-panel');
    const before = chosenWidth;
    // 잡은 자리에서 움직인 만큼만 폭을 바꾼다. 손잡이 안쪽을 눌렀다고 판이 그만큼 튀면 두 번 누르기가 손잡이를 놓친다.
    const startX = event.clientX;
    const startWidth = panelWidth;
    let latest = startWidth;
    let pull = 0;
    let frame = 0;
    const paintPull = (): void => {
      if (!panel) return;
      panel.classList.toggle('swiping', pull > 0);
      panel.classList.toggle('pull-close', pull >= PANEL_PULL_CLOSE);
      panel.style.transform = pull > 0 ? `translateX(${pull}px)` : '';
      panel.style.opacity = pull > 0 ? String(Math.max(0.45, 1 - (pull / PANEL_PULL_CLOSE) * 0.4)) : '';
    };
    const move = (e: PointerEvent): void => {
      const raw = startWidth + startX - e.clientX;
      latest = clampPanel(raw, window.innerWidth);
      pull = Math.max(0, Math.round(PANEL_DRAG_MIN - raw));
      paintPull();
      if (!frame) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          setChosenWidth(latest);
        });
      }
    };
    // 끌기는 반드시 한 번 끝낸다. 손을 뗄 때만 끝내면, 끄는 중에 다른 창으로 가거나(창 밖에서 떼기)
    // 손잡이가 화면에서 빠질 때 pointerup 이 오지 않아 ↔ 커서가 화면 전체에 남는다(사용자 제보 11-28).
    // 그래서 잡기가 풀릴 때(lostpointercapture)·창이 포커스를 잃을 때도 끝낸다.
    const pointerId = event.pointerId;
    let done = false;
    const end = (ev: Event): void => {
      if (done) return;
      if (ev instanceof PointerEvent && ev.pointerId !== pointerId) return;
      done = true;
      handle.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end, true);
      window.removeEventListener('pointercancel', end, true);
      window.removeEventListener('lostpointercapture', end, true);
      window.removeEventListener('blur', end);
      cancelAnimationFrame(frame);
      document.body.classList.remove('resizing-panel');
      const close = pull >= PANEL_PULL_CLOSE && ev.type === 'pointerup';
      pull = 0;
      paintPull();
      if (close) {
        setChosenWidth(before);
        setOpen(false);
        return;
      }
      setChosenWidth(latest);
      savePanelWidth(latest);
    };
    handle.addEventListener('pointermove', move);
    // 창(window)에서 잡아 손잡이가 사라져도 끝내기가 온다. lostpointercapture 는 pointerup 다음에 오므로
    // 닫기 판단은 pointerup 이 먼저 한다.
    window.addEventListener('pointerup', end, true);
    window.addEventListener('pointercancel', end, true);
    window.addEventListener('lostpointercapture', end, true);
    window.addEventListener('blur', end);
  };
  const resetWidth = (): void => {
    setChosenWidth(null);
    savePanelWidth(null);
  };

  // 방에서 오는 소식을 받는다.
  useEffect(() => {
    const offs = [
      bridge.message.on(apply),
      bridge.connection.on(setConnected, true),
      // 마지막으로 고른 사람을 붙자마자 한 번 다시 받는다(replay). 아이폰에서 앱을 끈 채 알림을 누르면
      // 방이 그 세션을 이 화면이 붙기 전에 고르기 때문이다. 쌓인 데몬 메시지(위 message)를 먼저 받으니 hello 뒤에 고른다.
      bridge.picked.on((id) => {
        if (id === null) return;
        select(id, true);
        openPanel();
      }, true),
      bridge.night.on((amount) => setNight(amount > 0.5), true),
      bridge.room.on(setCurrentRoom, true),
      bridge.inside.on(setInside, true),
      // 사무실의 화이트보드를 누르면 리포트를 연다(휴대폰·아이패드 폭에서는 떠 있던 대화를 닫는다).
      bridge.roomAction.on((action) => {
        if (action !== 'reports') return;
        setView('reports');
        if (window.innerWidth < SINGLE) setOpen(false);
      }),
      // 사무실의 빈 곳을 눌러도 떠 있는 판은 그대로 둔다(사용자 결정 11-19).
      // 방에서 캐릭터를 다른 캐릭터 위에 끌어 놓으면 칩 끌어 놓기와 같은 확인 카드를 띄운다.
      bridge.mergeDrop.on(({ from, into }) => askMerge(from, into)),
      // 출입문에 가져다 놓으면 지울까 묻는다.
      bridge.removeDrop.on((id) => askRemove(id)),
    ];
    // 창 크기는 viewport.ts 가 잰 값으로 따른다(아이패드에서 돌린 직후 옛 값이 나오면 몇 번 다시 잰다).
    const offSize = onViewSize(({ w }) => {
      setNarrow(w < NARROW);
      setPhone(w < PHONE);
      setWindowWidth(w);
    });
    return () => {
      offs.forEach((off) => off());
      offSize();
    };
  }, []);

  // 아이패드를 돌리거나 창을 줄여 아이패드 폭이 됐는데 대화와 리포트가 함께 떠 있으면, 보던 리포트를 남기고 대화를 닫는다.
  useEffect(() => {
    if (isTablet() && view !== 'room') setOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowWidth]);

  // 업무 카드에서 리포트를 누르면 리포트 화면으로 간다.
  useEffect(() => {
    if (openReport) changeView('reports');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openReport]);

  // 리포트에서 업무를 고르면(간단 버전에는 업무 화면이 없다) 그 일을 한 세션의 대화를 연다.
  useEffect(() => {
    if (!openTask) return;
    const task = tasks.find((t) => t.id === openTask.id);
    if (!task) return;
    select(task.to);
    setView('room');
    setOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openTask]);

  // 갈래를 만들면 그 대화를 연다.
  useEffect(() => {
    if (!openChat) return;
    setView('room');
    setOpen(true);
  }, [openChat]);

  // 시키기 연출 미리 보기: 도토는 방 안에서 움직이니 방으로 돌아간다.
  useEffect(() => {
    const back = (): void => changeView('room');
    window.addEventListener(PREVIEW_EVENT, back);
    return () => window.removeEventListener(PREVIEW_EVENT, back);
  });

  // 분류하는 동안 사무실 출입문 위에 「?」.
  useEffect(() => {
    bridge.routing.emit(routing);
  }, [routing]);

  // 「시키기」 가 세션을 고르면 그 대화를 연다(휴대폰에서는 판이 사무실을 덮는다).
  // 대화 칸이 방을 덮는 좁은 화면에서는 도토가 일을 건네는 모습을 본 뒤에 연다(길어도 몇 초).
  useEffect(() => {
    if (!lastRoute) return;
    setView('room');
    if (phone || overlay) return afterHandoff(() => setOpen(true));
    setOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastRoute]);

  useEffect(() => startNotify(), []);

  // 바깥 파일을 놓을 곳이 아닌 데 놓으면 WebView 가 그 파일로 넘어가 앱이 사라진다. 창 전체에서 막고,
  // 무언가를 끄는 동안에는 놓을 곳(채팅, 식구 칸)을 표시한다.
  useEffect(() => {
    const hasFiles = (event: DragEvent): boolean => Boolean(event.dataTransfer?.types.includes('Files'));
    const over = (event: DragEvent): void => {
      if (hasFiles(event)) event.preventDefault();
    };
    const enter = (event: DragEvent): void => {
      if (event.dataTransfer && acceptsDrop(event.dataTransfer.types)) setDragging(true);
    };
    const leave = (event: DragEvent): void => {
      if (event.relatedTarget === null) setDragging(false);
    };
    const finish = (event: DragEvent): void => {
      if (event.type === 'drop' && hasFiles(event)) event.preventDefault();
      setDragging(false);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', finish);
    window.addEventListener('dragend', finish);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', finish);
      window.removeEventListener('dragend', finish);
    };
  }, []);

  // 입력 칸 밖에서 붙여 넣어도(Ctrl+V) 받는다: 대화가 열려 있으면 그 세션, 아니면 「시키기」 칸으로.
  // 파일·캡처는 올려서 첨부 줄로, 글은 입력 칸 끝에 붙인다.
  const pasteTarget = useRef<string>(ROUTE_TARGET);
  pasteTarget.current = open && members.length > 0 && selectedId ? selectedId : ROUTE_TARGET;
  useEffect(() => {
    const onPaste = (event: ClipboardEvent): void => {
      const target = event.target as HTMLElement | null;
      if (target && (target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') !== null)) return;
      const data = event.clipboardData;
      if (!data) return;
      const files = Array.from(data.files);
      const text = data.getData('text/plain');
      if (files.length === 0 && !text.trim()) return;
      event.preventDefault();
      if (files.length > 0) uploadFiles(files, pasteTarget.current);
      else startDraft(pasteTarget.current, text, false, true);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  // 「이어서 시키기」: 그 세션의 대화를 연다(「시키기」 칸으로 온 것은 칸이 받는다).
  useEffect(() => {
    if (!draft || draft.memberId === ROUTE_TARGET) return;
    openPanel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  // 화면 색을 방의 낮밤에 맞춘다.
  useEffect(() => {
    document.body.classList.toggle('night', night);
  }, [night]);

  // 판이 가리는 만큼 방을 좁게 그리게 한다.
  // 넓은 창에서는 리포트·사용량을 보면서도 대화 판을 그대로 둔다(리포트를 보며 바로 시키게).
  const showPanel = open && members.length > 0;
  useEffect(() => {
    // 판이 방을 덮을 만큼 넓어져도 방은 ROOM_MIN 폭까지만 좁혀 그린다(나머지는 판 밑에 깔린다).
    bridge.inset.emit(showPanel && !narrow ? Math.max(0, Math.min(panelWidth + GAP - CORNER, windowWidth - ROOM_MIN)) : 0);
  }, [showPanel, narrow, panelWidth, windowWidth]);

  // 업무·매뉴얼 화면이 방을 덮는 동안 방은 그리기를 쉰다.
  useEffect(() => {
    bridge.covered.emit(view !== 'room');
  }, [view]);

  // 처음 고른 식구를 방에도 알린다.
  useEffect(() => {
    bridge.select.emit(selectedId);
  }, [selectedId]);

  // 오류는 잠깐 보였다가 사라진다.
  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(clearError, 6000);
    return () => window.clearTimeout(timer);
  }, [error]);

  // 아래쪽(세션 줄 + 「시키기」 칸)의 실제 높이. 세션이 많아 줄이 늘면 리포트·사용량 판이 그 위에서 끝나게 한다.
  const bottomArea = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = bottomArea.current;
    if (!el) return;
    const root = el.closest<HTMLElement>('.ui');
    const observer = new ResizeObserver(() => root?.style.setProperty('--bottom-h', `${Math.ceil(el.offsetHeight)}px`));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // 휴대폰의 식구 줄: 고른 식구가 보이게 민다(처음 뜰 때 줄이 끝으로 밀려 있던 적이 있다).
  const dock = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = dock.current;
    if (!el || !phone) return;
    const chip = el.querySelector<HTMLElement>('.chip.selected') ?? el.querySelector<HTMLElement>('.chip');
    if (!chip) return;
    const left = chip.offsetLeft - 10;
    if (left < el.scrollLeft || chip.offsetLeft + chip.offsetWidth > el.scrollLeft + el.clientWidth) el.scrollLeft = Math.max(0, left);
  }, [phone, selectedId, members.length]);

  // 세션 칩을 눌렀다. 대화를 연다.
  const pick = (id: string): void => {
    select(id);
    openPanel();
  };
  // 화면(방·리포트·사용량)을 바꾼다. 휴대폰에서는 덮고 있던 대화를 닫고, 아이패드 폭에서는 리포트·사용량을 열 때 닫는다.
  const changeView = (next: typeof view): void => {
    setView(next);
    if (phone || ((isTablet() || covering) && next !== 'room')) setOpen(false);
  };
  // 사용법 둘러보기: 단계마다 그 단계의 화면으로 바꾸고, 세션이 있으면 대화 창을 열거나 닫는다.
  const tourStep = (index: number): void => {
    const step = TOUR_STEPS[index];
    changeView(step.view);
    if (step.panel === true && members.length > 0) {
      if (!selectedId) select(members[0].id);
      setOpen(true);
    } else if (step.panel === false && (phone || overlay)) setOpen(false);
    setTour(index);
  };
  const tourGo = useRef(tourStep);
  tourGo.current = tourStep;
  useEffect(() => {
    const start = (): void => tourGo.current(0);
    window.addEventListener(TOUR_EVENT, start);
    return () => window.removeEventListener(TOUR_EVENT, start);
  }, []);
  const decor = useDecor();
  const decorating = decor?.active ?? false;
  const selected = members.find((m) => m.id === selectedId) ?? null;
  const selectedIndex = selected ? members.indexOf(selected) : 0;
  const accent = selected ? accentOf(selected, selectedIndex) : BASE_ACCENT;

  // 세션 줄: 대화 판이 열려 있으면 판 위쪽에 탭처럼, 닫혀 있거나 휴대폰이면 아래쪽에.
  // 판이 방 위에 겹치는 좁은 폭(아이패드 세로)에서도 위로 올린다. 아래에 두면 판 밑에 깔린다.
  const chipsOnTop = showPanel && !phone;
  // 「시키기」 칸: 판이 방 위에 겹치는 폭(휴대폰·아이패드 세로)에서는 판이 열린 동안 숨긴다(판 밑에 깔리고, 판에 입력 칸이 따로 있다).
  const routeHidden = showPanel && (phone || overlay);
  const dockEl = members.length > 0 && (
    <nav className="dock" aria-label="세션들" ref={dock}>
      {members.map((member, index) => (
        <MemberChip
          key={member.id}
          member={member}
          index={index}
          selected={member.id === selectedId && showPanel}
          waiting={chats[member.id]?.permissions.length ?? 0}
          face={faces[member.id]}
          onPick={pick}
        />
      ))}
    </nav>
  );

  // 판 위 탭 줄: 대화 판 왼쪽 선에 맞춰 시작하되 왼쪽 위 「사무실 · 리포트」 줄과는 겹치지 않게 놓고,
  // 넘치면 더 넘길 탭이 있는 쪽 끝만 흐리게 사라지게 한다(툭 잘려 보이지 않게). 고른 탭은 보이게 민다.
  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = tabs.current;
    const row = dock.current;
    if (!chipsOnTop || !host || !row) return;
    const ui = host.closest<HTMLElement>('.ui');
    const topRow = ui?.querySelector<HTMLElement>('.top-row') ?? null;
    const panel = ui?.querySelector<HTMLElement>('.panel') ?? null;
    const fade = (): void => {
      const max = row.scrollWidth - row.clientWidth;
      host.classList.toggle('fade-l', row.scrollLeft > 1);
      host.classList.toggle('fade-r', row.scrollLeft < max - 1);
    };
    const place = (): void => {
      // 판은 열릴 때 옆에서 미끄러져 들어오므로, 움직임이 빠진 자리(offsetLeft)로 잰다.
      const panelLeft = panel ? panel.offsetLeft : 0;
      // 화면 기준 좌표(getBoundingClientRect) 대신 배치 값(offset)으로 잰다. 아이패드에서 화면 크기가 어긋난 동안에도 흔들리지 않게.
      const holder = topRow?.offsetParent as HTMLElement | null;
      const topRight = topRow ? (holder?.offsetLeft ?? 0) + topRow.offsetLeft + topRow.offsetWidth : 0;
      // 판이 왼쪽 위 줄 밑으로 들어올 만큼 넓으면 탭 줄을 그 줄 옆에 끼우지 않고 한 칸 내린다(사용자 요청 12-20).
      // 내린 줄은 왼쪽 위 묶음(알림 띠 포함) 바로 밑, 판 왼쪽 선에서 시작하고 판은 그 밑에서 시작한다.
      const down = !!panel && !!topRow && topRight + 12 > panelLeft;
      ui?.classList.toggle('tabs-down', down);
      if (down && holder) {
        const top = holder.offsetTop + holder.offsetHeight + 5;
        host.style.top = `${top}px`;
        host.style.left = `${panelLeft}px`;
        ui?.style.setProperty('--panel-top', `${top + host.offsetHeight - 3}px`);
      } else {
        host.style.top = '';
        host.style.left = `${Math.round(Math.max(panelLeft, topRight + 12))}px`;
      }
      fade();
    };
    place();
    const chip = row.querySelector<HTMLElement>('.chip.selected');
    if (chip) {
      const edge = 36;
      if (chip.offsetLeft - edge < row.scrollLeft) row.scrollLeft = Math.max(0, chip.offsetLeft - edge);
      else if (chip.offsetLeft + chip.offsetWidth + edge > row.scrollLeft + row.clientWidth) {
        row.scrollLeft = chip.offsetLeft + chip.offsetWidth + edge - row.clientWidth;
      }
      fade();
    }
    row.addEventListener('scroll', fade, { passive: true });
    // 사용량 숫자·글꼴이 늦게 오면 왼쪽 위 줄이 길어진다(아이패드에서 짧은 「사용량」 기준으로 자리를 잡고 사용량 칸을 덮은 적이 있다).
    // 줄과 그 안의 칸들을 모두 지켜보고, 글꼴이 다 오면 한 번 더 놓는다.
    const observer = new ResizeObserver(place);
    observer.observe(row);
    if (topRow) {
      observer.observe(topRow);
      Array.from(topRow.children).forEach((child) => observer.observe(child));
    }
    if (panel) observer.observe(panel);
    // 알림 띠가 뜨거나 사라지면 왼쪽 위 묶음의 높이가 바뀐다.
    if (topRow?.offsetParent) observer.observe(topRow.offsetParent);
    // 「사용량」 단추가 사용량 칸으로 바뀌는 것처럼 줄 안의 칸이 갈리면 새 칸도 지켜본다.
    const swaps = new MutationObserver(() => {
      if (topRow) Array.from(topRow.children).forEach((child) => observer.observe(child));
      place();
    });
    if (topRow) swaps.observe(topRow, { childList: true, subtree: true, characterData: true });
    let alive = true;
    void document.fonts?.ready.then(() => {
      if (alive) place();
    });
    return () => {
      alive = false;
      row.removeEventListener('scroll', fade);
      observer.disconnect();
      swaps.disconnect();
      ui?.classList.remove('tabs-down');
    };
  }, [chipsOnTop, selectedId, members.length, panelWidth, windowWidth]);

  return (
    <Theme theme={chocolateTheme} mode={night ? 'dark' : 'light'}>
    <div className={`ui ${showPanel && !overlay ? 'with-panel' : ''} ${phone ? 'phone' : ''} ${phone && showPanel ? 'panel-open' : ''} ${view !== 'room' ? 'sheet-open' : ''}`} style={{ '--accent': accent, '--on-accent': inkOn(accent), '--panel-w': `${panelWidth}px`, '--gap': `${GAP}px` } as CSSProperties}>
      <div className="top-left">
        <div className="top-row">
          <div className="views">
            <SegmentedControl label="화면" value={view} onChange={(next) => changeView(next as typeof view)}>
              <SegmentedControlItem value="room" label="체육관" />
              <SegmentedControlItem value="reports" label="파일" />
              <SegmentedControlItem value="notes" label="노트" />
              <SegmentedControlItem value="settings" label="설정" />
            </SegmentedControl>
          </div>
          <ServerSwitch />
          <Bell
            onOpenChat={(memberId) => {
              select(memberId);
              openPanel();
            }}
          />
          {/* 탭·서버·종 다음 줄에 사용량 표 하나(도구마다 칸을 따로 두면 줄이 들쭉날쭉해진다). */}
          <UsageTable claude={rateLimit} codex={codexRateLimit} onOpen={() => changeView(view === 'usage' ? 'room' : 'usage')} />
          {view === 'room' && !decorating && (
            <button type="button" className="usage decor-open" onClick={() => bridge.insideSet.emit(!inside)}>
              {inside ? '위에서 보기' : '안에서 보기'}
            </button>
          )}
          {view === 'room' && !decorating && currentRoom === null && (
            <button type="button" className="usage decor-open" title="가구를 옮기고 색을 바꿔요" onClick={startDecor}>
              꾸미기
            </button>
          )}
        </div>
        {!connected && <div className="banner">{everConnected ? '고담비와 연결이 끊겼어요. 다시 연결하는 중이에요.' : '고담비 연결을 기다리는 중이에요.'}</div>}
        {mismatch && <div className="banner bad">{mismatch}</div>}
        <UpdateBanner />
        {error && <div className="banner bad">{error.text}</div>}
      </div>

      {view !== 'room' && (
        <main className="sheet">
          {view === 'reports' ? <Files /> : view === 'notes' ? <Notes /> : view === 'settings' ? <SettingsView /> : <UsageView />}
        </main>
      )}

      {chipsOnTop && (
        <div
          className="panel-tabs"
          ref={tabs}
          // 탭이 넘치면 마우스 휠로 옆으로 넘긴다.
          onWheel={(event) => {
            const row = event.currentTarget.querySelector<HTMLElement>('.dock');
            if (row && Math.abs(event.deltaY) > Math.abs(event.deltaX)) row.scrollLeft += event.deltaY;
          }}
        >
          {dockEl}
        </div>
      )}
      <div className="bottom" ref={bottomArea}>
        {decorating && decor && <DecorPanel state={decor} />}
        {!decorating && !chipsOnTop && dockEl}
        {/* 「시키기」 칸은 고른 세션 색을 따라가지 않고 기본색 하나로 둔다(사용자 결정 11-21). */}
        {!routeHidden && !decorating && (
          <div className="route-wrap" style={{ '--accent': BASE_ACCENT, '--on-accent': inkOn(BASE_ACCENT) } as CSSProperties}>
            <RouteBar empty={members.length === 0} />
          </div>
        )}
      </div>

      <MergeLayer />
      <RemoveLayer />
      <RouteStage />

      <Toasts
        toasts={toasts}
        onOpenChat={(memberId) => {
          select(memberId);
          openPanel();
        }}
      />

      {showPanel ? (
        <aside className="panel">
          {!phone && (
            <div
              className="panel-resize"
              role="separator"
              aria-orientation="vertical"
              aria-label="대화 창 폭 바꾸기"
              title="끌어서 폭 바꾸기 · 오른쪽으로 끝까지 밀면 닫기 · 두 번 누르면 원래 폭"
              onPointerDown={startResize}
              onDoubleClick={resetWidth}
            />
          )}
          {selected ? (
            <ChatPanel member={selected} phone={phone} onClose={() => setOpen(false)} />
          ) : (
            <section className="chat">
              <div className="empty">{connected ? '세션을 선택해 주세요.' : '고담비 연결을 기다리는 중이에요.'}</div>
            </section>
          )}
        </aside>
      ) : phone || !selected ? null : (
        <button
          type="button"
          // 단체 사진은 방 화면에서만 붙인다. 리포트·노트 같은 판 위에서는 사진 카드가 판 모서리를 덮어서,
          // 판 위 빈 줄에 들어가는 작은 단추로만 둔다(사용자 지적 11-26).
          className={`reopen ${view !== 'room' ? 'over-sheet' : groupPhoto ? 'with-photo' : ''}`}
          // 보던 리포트·노트는 그대로 두고 대화만 연다(사용자 지적 11-26). 판이 화면을 덮는 아이패드 폭에서만 방으로 돌아간다.
          onClick={openPanel}
        >
          {groupPhoto && view === 'room' && <img className="reopen-photo" src={groupPhoto} alt="" />}
          {/* 글은 세션 이름 없이 하나로 둔다(이름이 길면 단추가 늘어난다). 어느 세션이 열리는지는 마우스를 올리면 뜬다(사용자 요청 11-26). */}
          <span title={`「${selected.name}」 대화가 열려요`}>대화 열기</span>
        </button>
      )}
      {/* 세션이 없으면: 목록을 받은 뒤에는 처음 쓰는 법 카드, 그 전이거나 카드를 닫았으면 짧은 안내. */}
      {members.length === 0 && connected && view === 'room' && !decorating &&
        (helloReceived() && !onboardingOff ? (
          <Onboarding onOpenEngines={() => changeView('settings')} onTour={() => tourStep(0)} onClose={() => setOnboardingOff(true)} />
        ) : (
          <FirstHint />
        ))}
      {tour !== null && (
        <Tour
          index={tour}
          hasSession={members.length > 0}
          onStep={tourStep}
          onClose={() => {
            setTour(null);
            changeView('room');
          }}
        />
      )}
    </div>
    </Theme>
  );
}
