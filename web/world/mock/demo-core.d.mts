// demo-core.mjs 의 타입(웹 화면 src/demo.ts 가 쓴다).

export interface DemoSocketLike {
  readonly readyState: number;
  send(text: string): void;
}

export interface DemoSession {
  message(text: string): void;
  close(): void;
}

export function configure(options?: { env?: Record<string, string | undefined>; members?: unknown[] | null }): void;
export function attach(socket: DemoSocketLike, scenario?: string): DemoSession;
