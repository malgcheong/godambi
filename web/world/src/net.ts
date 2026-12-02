// 데몬 접속. 끊기면 알아서 다시 붙는다.

import { DemoSocket, isDemoUrl } from './demo';
import type { ServerMsg } from './proto';

export interface Connection {
  send(msg: unknown): void;
  close(): void;
}

const RETRY_MIN_MS = 800;
const RETRY_MAX_MS = 5000;

export function connect(
  url: string,
  onMessage: (msg: ServerMsg) => void,
  onState: (connected: boolean) => void,
): Connection {
  let socket: WebSocket | null = null;
  let closed = false;
  let retryMs = RETRY_MIN_MS;
  let timer: number | undefined;

  const schedule = (): void => {
    if (closed || timer !== undefined) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      open();
    }, retryMs);
    retryMs = Math.min(RETRY_MAX_MS, retryMs * 1.6);
  };

  const open = (): void => {
    if (closed) return;
    let ws: WebSocket;
    try {
      // `demo:` 주소는 화면 안의 가짜 데몬(둘러보기).
      ws = isDemoUrl(url) ? (new DemoSocket(url) as unknown as WebSocket) : new WebSocket(url);
    } catch {
      schedule();
      return;
    }
    socket = ws;
    ws.onopen = () => {
      retryMs = RETRY_MIN_MS;
      onState(true);
    };
    ws.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(event.data);
      } catch {
        return;
      }
      if (parsed && typeof parsed === 'object' && typeof (parsed as { type?: unknown }).type === 'string') {
        onMessage(parsed as ServerMsg);
      }
    };
    ws.onclose = () => {
      if (socket === ws) socket = null;
      onState(false);
      schedule();
    };
    ws.onerror = () => ws.close();
  };

  open();

  return {
    send(msg) {
      if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
    },
    close() {
      closed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      socket?.close();
    },
  };
}
