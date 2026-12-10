// 데몬과 화면이 주고받는 메시지 모양. 정본은 crates/nh-proto/src/lib.rs 이고,
// 이 화면이 실제로 읽는 부분만 옮겨 적었다.

export type MemberStatus =
  | { state: 'offline' }
  | { state: 'starting' }
  | { state: 'idle' }
  | { state: 'thinking' }
  | { state: 'responding' }
  | { state: 'using_tool'; tool: string }
  | { state: 'waiting_permission' }
  | { state: 'background'; count: number }
  | { state: 'failed'; message: string };

// 데몬이 알려 주는 생김새. 색은 `#rrggbb`.
export interface WireLook {
  skin: string;
  hair: string;
  hair_style: string;
  top: string;
  bottom: string;
  shoes: string;
  long_sleeves?: boolean;
  glasses?: boolean;
  height?: number;
  // 소품 이름. 지금 화면은 소품을 그리지 않는다(저장된 값은 그대로 둔다).
  props?: string[];
  // 동물 모습일 때의 종류(animals.ts Species). 없거나 모르는 값이면 화면이 구성원 순서대로 정한다. 꾸미기에서 고른다.
  species?: string;
}

/** 구성원을 돌리는 AI 도구. */
export type Engine = 'claude' | 'codex';

export interface Member {
  id: string;
  name: string;
  role: string;
  cwd: string;
  model: string | null;
  // 돌리는 AI 도구. 옛 데몬은 보내지 않는다(없으면 claude).
  engine?: Engine;
  model_choice: string | null;
  status: MemberStatus;
  context: { used_tokens: number; window_tokens: number } | null;
  look?: WireLook | null;
  // 말풍선에 띄울 한마디. 열쇠: offline, idle, thinking, responding, reading, working, waiting, failed.
  bubbles?: Record<string, string>;
  // 하는 일의 진행(진행 막대). 일하는 중이거나 그 일의 백그라운드 작업을 기다리는 동안만 온다. 옛 데몬은 보내지 않는다.
  progress?: Progress | null;
  // 일을 끝냈는데 사용자가 아직 그 대화를 보지 않았다. 옛 데몬은 보내지 않는다.
  unread?: boolean;
  // 복제한 세션이면 원본 세션의 id. 원본이거나 복제가 아니면 없다. 옛 데몬은 보내지 않는다.
  root?: string | null;
}

// 데몬이 모아 주는 진행 재료. 남은 시간은 세션이 어림한 값을 eta.ts 가 줄여 가며 보인다.
export interface Progress {
  task_id: number | null;
  // 보낸 때까지 실제로 일한 시간(승인·백그라운드 대기 빼고).
  elapsed_ms: number;
  // 시계가 도는 중이면 받은 뒤 흐른 시간을 더한다.
  running: boolean;
  paused?: 'permission' | 'background' | null;
  tools: number;
  // names: 단계마다의 이름(total 개, 모르는 단계는 빈 글). 옛 데몬이면 없다.
  step?: { index: number; total: number; label: string; names?: string[] } | null;
  // 세션이 스스로 어림한 남은 시간: 적은 때(일한 시간 at_ms)부터 left_secs 초 더. 적지 않았으면 없다.
  estimate?: { left_secs: number; at_ms: number } | null;
  // 지난 업무들의 [일한 초, 툴 수].
  history: [number, number][];
}

export type ChatItemKind =
  | { kind: 'user_text'; text: string }
  | { kind: 'assistant_text'; text: string }
  | { kind: 'tool_call'; tool_use_id: string; name: string; summary: string; input: unknown; result: unknown }
  | { kind: 'notice'; level: 'info' | 'warning' | 'error'; text: string }
  // 일을 넘겼거나(result 가 거짓) 넘긴 일의 결과가 돌아왔다(참). from 이 없으면 사용자가 맡긴 것이다.
  | { kind: 'handoff'; task_id: number; from: string | null; to: string; text: string; result: boolean };

export interface ChatItem {
  id: number;
  member_id: string;
  ts_ms: number;
  kind: ChatItemKind;
}

export type ServerMsg =
  | { type: 'hello'; protocol: number; members: Member[] }
  | { type: 'room_saved' }
  | { type: 'history'; member_id: string; items: ChatItem[]; streaming_text: string }
  | { type: 'member_updated'; member: Member }
  | { type: 'item_added'; item: ChatItem }
  | { type: 'item_updated'; item: ChatItem }
  | { type: 'text_delta'; member_id: string; text: string }
  | { type: 'turn_finished'; member_id: string }
  | { type: 'permission_requested' }
  | { type: 'permission_resolved' }
  | { type: 'rate_limit' }
  | { type: 'error'; message: string };

// 이 화면은 읽기 전용이라 보내는 명령은 이것 하나뿐이다.
export interface GetHistory {
  type: 'get_history';
  member_id: string;
  limit: number;
}
