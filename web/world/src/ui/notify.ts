// 알림을 화면 밖으로 내보낸다.
//
// - 앱(창 안의 WebView): 호스트에 넘긴다. 호스트는 창이 맨 앞에 있지 않을 때만 작업 표시줄을 깜빡이고 Windows 알림을 띄운다.
// - 브라우저(휴대폰 포함): 화면이 가려져 있거나 다른 창을 보고 있을 때만 시스템 알림을 띄우고, 탭 제목에 쌓인 수를 붙인다.
//   휴대폰 브라우저는 서비스 워커를 거쳐야 알림을 띄울 수 있다. 화면을 완전히 닫으면 알림도 오지 않는다(데몬이 밖으로 푸시하지 않는다).
// 켜고 끄는 것은 이 기기에만 저장한다.

import { useSyncExternalStore } from 'react';
import { onToast, type Toast } from './state';

const KEY = 'nh-notify';
const hostIpc = (window as unknown as { ipc?: { postMessage(body: string): void } }).ipc;
export const inHost = hostIpc !== undefined;

export type NotifyMode = 'on' | 'off' | 'blocked' | 'unsupported' | 'ask';

function stored(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

function store(value: 'on' | 'off'): void {
  try {
    window.localStorage.setItem(KEY, value);
  } catch {
    // 저장이 막힌 브라우저: 이번 접속 동안만 기억한다.
  }
  memory = value;
}

let memory: string | null = stored();

const supported = (): boolean => 'Notification' in window && window.isSecureContext;

// 지금 이 기기의 알림 상태.
export function notifyMode(): NotifyMode {
  if (inHost) return memory === 'off' ? 'off' : 'on';
  if (!supported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  if (memory === 'off') return 'off';
  if (Notification.permission !== 'granted') return 'ask';
  return 'on';
}

const listeners = new Set<() => void>();
function changed(): void {
  for (const listener of listeners) listener();
}

export function useNotifyMode(): NotifyMode {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    notifyMode,
  );
}

// 켜기·끄기 단추. 브라우저에서 처음 켤 때는 권한을 묻는다.
export async function toggleNotify(): Promise<void> {
  const mode = notifyMode();
  if (mode === 'on') {
    store('off');
  } else if (mode === 'off' || mode === 'ask') {
    store('on');
    if (!inHost && supported() && Notification.permission === 'default') {
      try {
        await Notification.requestPermission();
      } catch {
        // 옛 브라우저는 콜백 방식만 안다. 권한 상태는 아래에서 다시 읽는다.
      }
    }
  }
  changed();
}

// 화면을 보고 있는가.
function watching(): boolean {
  return document.visibilityState === 'visible' && document.hasFocus();
}

// ---- 자리에 있는가 ----
// 화면이 가려졌거나(최소화·잠금·다른 탭), 다른 창을 보고 있거나(창이 뒤로 갔다), 한동안 손을 대지 않았으면
// (모니터를 끈 것도 여기 걸린다) 자리를 비운 것으로 본다.
// 다른 창을 보는 것도 넣는 까닭: 데스크톱 앱은 창이 뒤에 있으면 작업 표시줄을 깜빡이는데, 그사이 화면 안 알림이
// 8초 만에 사라져 가 보면 아무것도 없었다(11-27).
// 자리를 비운 사이에 온 화면 안 알림은 돌아올 때까지 지우지 않는다(사용자 요청 11-26).
export const IDLE_MS = 2 * 60_000;
let lastInput = Date.now();
let presentNow = true;
const presenceListeners = new Set<() => void>();
function present(): boolean {
  return document.visibilityState === 'visible' && document.hasFocus() && Date.now() - lastInput < IDLE_MS;
}
function recheckPresence(): void {
  const now = present();
  if (now === presentNow) return;
  presentNow = now;
  for (const listener of presenceListeners) listener();
}
let presenceStarted = false;
function startPresence(): void {
  if (presenceStarted) return;
  presenceStarted = true;
  const touched = (): void => {
    lastInput = Date.now();
    recheckPresence();
  };
  for (const name of ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'] as const) {
    window.addEventListener(name, touched, { passive: true, capture: true });
  }
  document.addEventListener('visibilitychange', () => {
    // 다시 보이면 돌아온 것으로 친다(창을 다시 띄운 것 자체가 손을 댄 것이다).
    if (document.visibilityState === 'visible') lastInput = Date.now();
    recheckPresence();
  });
  window.addEventListener('focus', touched);
  window.addEventListener('blur', recheckPresence);
  window.setInterval(recheckPresence, 5_000);
  presentNow = present();
}

// 자리에 있는지. 바뀔 때 다시 그린다.
export function usePresent(): boolean {
  startPresence();
  return useSyncExternalStore(
    (listener) => {
      presenceListeners.add(listener);
      return () => presenceListeners.delete(listener);
    },
    () => presentNow,
  );
}

// 시험용: 손을 뗀 지 오래된 것처럼 만든다.
(window as unknown as { __presence?: unknown }).__presence = {
  idle(): void {
    lastInput = Date.now() - IDLE_MS - 1;
    recheckPresence();
  },
  present: (): boolean => presentNow,
};

// ---- 탭 제목의 수 ----
const baseTitle = document.title;
let unseen = 0;
function bumpTitle(): void {
  unseen += 1;
  document.title = `(${unseen}) ${baseTitle}`;
}
function clearTitle(): void {
  if (unseen === 0) return;
  unseen = 0;
  document.title = baseTitle;
}

async function systemNotify(toast: Toast): Promise<void> {
  const options: NotificationOptions = { body: toast.body, tag: `nh-${toast.id}` };
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration) {
      await registration.showNotification(toast.title, options);
      return;
    }
  } catch {
    // 서비스 워커가 없으면 페이지에서 직접 띄운다.
  }
  try {
    const shown = new Notification(toast.title, options);
    shown.onclick = () => {
      window.focus();
      shown.close();
    };
  } catch {
    // 휴대폰 브라우저는 페이지에서 직접 띄우지 못한다. 화면 안의 알림만 남는다.
  }
}

function deliver(toast: Toast): void {
  remember(toast);
  if (notifyMode() !== 'on') return;
  if (hostIpc) {
    hostIpc.postMessage(JSON.stringify({ type: 'notify', title: toast.title, body: toast.body }));
    return;
  }
  if (watching()) return;
  bumpTitle();
  void systemNotify(toast);
}

// ---- 지나간 알림 모아 보기 ----
// 화면 안 알림은 잠깐 떴다 사라지니, 종 단추를 누르면 지나간 알림을 다시 볼 수 있게 이 기기에 쌓아 둔다.
// 알림을 꺼 두어도 쌓는다(밖으로 내보내지 않을 뿐이다). 새로 고쳐도 남게 localStorage 에 둔다.
const HISTORY_KEY = 'nh-notify-history';
const HISTORY_MAX = 100;

export interface Notice {
  // 이번 접속에서 붙은 알림 번호(화면 안 알림과 짝 짓는다). 다시 연 뒤에는 겹칠 수 있어 key 로는 `at` 와 함께 쓴다.
  toastId: number;
  tone: Toast['tone'];
  title: string;
  body: string;
  memberId: string | null;
  at: number;
  read: boolean;
}

function loadHistory(): Notice[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    const list = raw ? (JSON.parse(raw) as Notice[]) : [];
    // 다시 열면 지난 접속의 번호는 뜻이 없다(새 알림 번호와 겹치지 않게 지운다).
    return Array.isArray(list) ? list.slice(-HISTORY_MAX).map((n) => ({ ...n, toastId: -1 })) : [];
  } catch {
    return [];
  }
}

let history: Notice[] = loadHistory();
const historyListeners = new Set<() => void>();
function saveHistory(next: Notice[]): void {
  history = next.slice(-HISTORY_MAX);
  try {
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
  } catch {
    // 저장이 막혔으면 이번 접속 동안만 남는다.
  }
  for (const listener of historyListeners) listener();
}

function remember(toast: Toast): void {
  saveHistory([...history, { toastId: toast.id, tone: toast.tone, title: toast.title, body: toast.body, memberId: toast.memberId, at: toast.at, read: false }]);
}

// 오래된 것부터 쌓인 목록.
export function useNotices(): Notice[] {
  return useSyncExternalStore(
    (listener) => {
      historyListeners.add(listener);
      return () => historyListeners.delete(listener);
    },
    () => history,
  );
}

// 모두 읽음으로(목록을 열었을 때).
export function markAllRead(): void {
  if (history.every((n) => n.read)) return;
  saveHistory(history.map((n) => (n.read ? n : { ...n, read: true })));
}

// 화면 안 알림을 눌러 이미 본 것은 읽음으로.
export function markToastRead(toastId: number): void {
  if (!history.some((n) => n.toastId === toastId && !n.read)) return;
  saveHistory(history.map((n) => (n.toastId === toastId ? { ...n, read: true } : n)));
}

export function clearNotices(): void {
  saveHistory([]);
}

// 다른 탭에서 쌓인 것도 따라간다.
window.addEventListener('storage', (event) => {
  if (event.key !== HISTORY_KEY) return;
  history = loadHistory();
  for (const listener of historyListeners) listener();
});

let started = false;
export function startNotify(): void {
  if (started) return;
  started = true;
  onToast(deliver);
  const back = (): void => {
    if (watching()) clearTitle();
  };
  document.addEventListener('visibilitychange', back);
  window.addEventListener('focus', back);
  // 권한을 브라우저 설정에서 바꾸고 돌아올 수 있다.
  window.addEventListener('focus', changed);
  if (!inHost && supported() && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // 서비스 워커를 못 쓰면 페이지에서 직접 띄운다.
    });
  }
}
