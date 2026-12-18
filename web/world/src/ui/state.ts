// 화면이 들고 있는 상태와, 데몬 메시지를 그 상태에 반영하는 규칙.
//
// React 밖에 둔다. 컴포넌트는 `useStore` 로 필요한 조각만 읽는다.
// 답변 글자가 흘러나올 때는 화면 전체를 다시 그리지 않도록, 스트리밍 글자는 구성원별로 따로 구독한다.

import { useSyncExternalStore } from 'react';
import { bridge } from '../bridge';
import { setGrowth } from '../growth';
import type { Progress, WireLook } from '../proto';

export type Status =
  | { state: 'offline' | 'starting' | 'idle' | 'thinking' | 'responding' | 'waiting_permission' }
  | { state: 'using_tool'; tool: string }
  | { state: 'background'; count: number }
  | { state: 'failed'; message: string };

export interface Member {
  id: string;
  name: string;
  role: string;
  cwd: string;
  model: string | null;
  // 돌리는 AI 도구. 옛 데몬은 보내지 않는다(없으면 claude).
  engine?: 'claude' | 'codex';
  model_choice: string | null;
  status: Status;
  context: { used_tokens: number; window_tokens: number } | null;
  approval: 'auto' | 'ask';
  // 자기 주제 말고 같이 읽는 주제(서랍 열쇠). 없으면 보내지 않는다.
  also_read?: string[];
  look: WireLook | null;
  bubbles: Record<string, string>;
  progress?: Progress | null;
  // 일하는 동안 보내 줄을 선 말(먼저 보낸 것부터). 그 일을 시작하면 대화 기록으로 옮겨 간다.
  queued?: string[];
  // 일을 끝냈는데 아직 그 대화를 보지 않았다(어느 기기에서든 보면 꺼진다). 옛 데몬은 보내지 않는다.
  unread?: boolean;
}

export interface ToolResult {
  is_error: boolean;
  text: string;
  truncated: boolean;
}

export type ItemKind =
  | { kind: 'user_text'; text: string }
  | { kind: 'assistant_text'; text: string }
  | { kind: 'tool_call'; tool_use_id: string; name: string; summary: string; input: unknown; result: ToolResult | null }
  | { kind: 'notice'; level: 'info' | 'warning' | 'error'; text: string }
  | { kind: 'handoff'; task_id: number; from: string | null; to: string; text: string; result: boolean };

export interface Item {
  id: number;
  member_id: string;
  ts_ms: number;
  kind: ItemKind;
}

export interface Permission {
  request_id: string;
  member_id: string;
  tool_name: string;
  summary: string;
  input: unknown;
}

export interface Chat {
  items: Item[];
  permissions: Permission[];
  loaded: boolean;
  lastTurn: { outcome: string; message?: string; cost_usd: number | null; duration_ms: number | null } | null;
}

export interface RateLimit {
  status: string;
  five_hour: number | null;
  seven_day: number | null;
  resets_at: number | null;
  // 상태를 정한 창(「five_hour」·「seven_day」·Fable 은 「seven_day_overage_included」). 옛 데몬은 보내지 않는다.
  limit_type?: string | null;
  five_hour_resets_at?: number | null;
  seven_day_resets_at?: number | null;
  // Fable 주간 한도(주간 한도와 따로 센다). Fable 로 대화할 때만 새로 온다. 옛 데몬은 보내지 않는다.
  fable?: number | null;
  fable_resets_at?: number | null;
  // 데몬이 이 값을 받은 유닉스 시각(초). 대화할 때만 새로 온다.
  updated_at?: number | null;
}

export interface CodexLimitWindow {
  used_percent: number;
  window_minutes: number | null;
  resets_at: number | null;
}

export interface CodexRateLimits {
  primary: CodexLimitWindow | null;
  secondary: CodexLimitWindow | null;
  updated_at?: number | null;
}

export interface ModelOption {
  id: string;
  label: string;
}

// 한 폴더 바로 아래 폴더들(nh-proto 의 ServerMsg::Dirs). `problem` 이 있으면 못 읽은 것이고 `dirs` 는 비어 있다.
export interface DirList {
  path: string;
  parent: string | null;
  home: string;
  dirs: string[];
  problem: string | null;
}

// 도구 하나로 고를 수 있는 모델(nh-proto 의 ServerMsg::EngineModels). Codex 는 로그인한 계정으로 쓸 수 있는 것.
export interface EngineModels {
  models: ModelOption[];
  // 모델을 비워 두면 그 도구가 쓰는 모델(알 때만).
  default_model: string | null;
  // 목록을 못 받았을 때 까닭.
  problem: string | null;
}

// 업무 하나: 직접 시킨 일이거나 식구끼리 넘긴 일.
export interface Task {
  id: number;
  from: string | null;
  to: string;
  text: string;
  status: 'open' | 'done' | 'failed';
  result: string | null;
  worktree: string | null;
  origin: 'user' | 'handoff';
  parent: number | null;
  // 앞 업무에 「이어서」 시킨 일이면 그 업무의 번호.
  follows: number | null;
  tools: number;
  created_ms: number;
  ended_ms: number | null;
  // 이 일에 든 비용(달러, API 가격으로 셈한 값)·토큰·실제로 일한 시간.
  cost_usd: number;
  tokens_in: number;
  tokens_out: number;
  work_ms: number;
}

export interface DeletedTask {
  task: Task;
  deleted_ms: number;
  count: number;
}

// 「AI 연결」 화면의 한 줄(nh-proto 의 EngineInfo).
// 추가로 등록한 Claude 계정(nh-proto 의 ClaudeAccount). 토큰은 오지 않는다.
// email 은 어느 계정인지 알아보려고 사용자가 적어 둔 것이다(토큰으로는 알아낼 수 없다).
export interface ClaudeAccount {
  id: string;
  name: string;
  email?: string | null;
  added_ms: number;
}

// 등록한 계정 목록과 지금 쓰는 계정. localEmail 은 이 컴퓨터 로그인의 메일(모르면 null).
export interface ClaudeAccounts {
  accounts: ClaudeAccount[];
  active: string | null;
  localEmail: string | null;
}

// 이 컴퓨터의 로그인(`claude auth login`)을 화면에서 부르는 이름. 등록한 계정을 고르지 않으면 이것을 쓴다.
export const LOCAL_ACCOUNT_NAME = '기본 계정';

// 지금 쓰는 Claude 계정을 「이름 · 메일」 로 적는다. 계정 목록을 아직 못 받았으면 null.
export function claudeAccountLabel(data: ClaudeAccounts | null): string | null {
  if (!data) return null;
  const active = data.accounts.find((a) => a.id === data.active);
  const name = active ? active.name : LOCAL_ACCOUNT_NAME;
  const email = active ? active.email : data.localEmail;
  return email ? `${name} · ${email}` : name;
}

export interface EngineInfo {
  id: string;
  name: string;
  vendor: string;
  supported: boolean;
  path: string | null;
  version: string | null;
  // npm 에 올라 있는 최신 버전과, 깔린 것이 그보다 낮은지.
  latest?: string | null;
  outdated?: boolean;
  logged_in: boolean | null;
  login_method: string | null;
  install: string;
  login: string;
  problem: string | null;
}

// 「AI 연결」 에서 시킨 깔기·로그인 한 번(nh-proto 의 EngineJob).
export interface EngineJob {
  engine: string;
  action: 'install' | 'login';
  state: 'running' | 'done' | 'failed' | 'cancelled';
  command: string;
  log: string;
  url: string | null;
  user_code: string | null;
  wants_code: boolean;
  message: string | null;
}

// 「원격 접속」: 데몬을 Tailscale 로 다른 기기에 여는 상태(nh-proto 의 RemoteInfo).
export interface RemotePeer {
  name: string;
  host: string;
  os: string;
  online: boolean;
}

export interface RemoteInfo {
  installed: boolean;
  version: string | null;
  logged_in: boolean | null;
  state: string | null;
  host: string | null;
  url: string | null;
  allowed: boolean;
  peers: RemotePeer[];
  install_url: string;
  problem: string | null;
}

// 아이폰 앱 알림을 받는 기기(nh-proto 의 PushDevice). relay 가 거짓이면 config.toml 에 중계기 주소가 없다.
export interface PushDevice {
  id: string;
  name: string;
  added_ms: number;
}

export interface PushDevices {
  devices: PushDevice[];
  relay: boolean;
}

// 데몬 컴퓨터의 macOS 권한(nh-proto 의 MacPermissions). true 켜짐, false 꺼짐, null 아직 물어본 적 없음.
export interface MacPermissions {
  folders: boolean | null;
  full_disk: boolean | null;
  screen: boolean | null;
  accessibility: boolean | null;
  // 데몬이 앱 묶음 안에서 돈다: 시스템 설정 목록에 「고담비」 로 나온다.
  in_app?: boolean;
}

export type MacPermission = 'folders' | 'full_disk' | 'screen' | 'accessibility' | 'automation';

// 「설정」 화면에서 바꾸는 데몬 설정(nh-proto 의 AppSettings, config.toml 에 적힌다).
export interface AppSettings {
  // 「시키기」 가 새로 만드는 세션의 승인 방식.
  session_approval: 'auto' | 'ask';
  // 「시키기」 가 새로 만드는 세션을 돌릴 AI 도구와 모델(null 이면 그 도구의 기본 모델).
  // 옛 데몬은 보내지 않는다.
  session_engine?: 'claude' | 'codex';
  session_model?: string | null;
  // 데몬이 macOS 「전체 디스크 접근 권한」 을 가졌는지(null 이면 macOS 가 아니거나 알 수 없음). 옛 데몬은 보내지 않는다.
  disk_access?: boolean | null;
  // 그 권한 목록에 더할 데몬 실행 파일 경로.
  daemon_exe?: string | null;
  // macOS 권한 상태. macOS 가 아니면 null, 옛 데몬은 보내지 않는다.
  permissions?: MacPermissions | null;
}

// 고담비 자체의 새 판 상태(nh-proto 의 UpdateInfo). 접속하면 데몬이 알아서 보내고, 바뀔 때마다 다시 온다. 옛 데몬은 보내지 않는다.
export interface UpdateInfo {
  // 지금 도는 판(v0.2.2). 소스에서 띄운 데몬은 null.
  current: string | null;
  install: 'mac_app' | 'bundle' | 'none';
  latest: string | null;
  // off: 여기서는 스스로 못 올림. ready: 받아 두었고 다시 켜면 바뀜. waiting: 일하는 세션이 끝나기를 기다림.
  state: 'off' | 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'waiting' | 'applying' | 'failed';
  auto: boolean;
  checked_ms: number | null;
  busy?: number;
  updated_from?: string | null;
  message: string | null;
  notes_url: string | null;
}

export interface UsageDay {
  day: string;
  member_id: string;
  turns: number;
  cost_usd: number;
  tokens_in: number;
  tokens_out: number;
  work_ms: number;
}

export interface Schedule {
  id: number;
  member_id: string;
  text: string;
  time: string;
  weekdays: number[];
  once: string | null;
  enabled: boolean;
  last_run_ms: number | null;
  next_run_ms: number | null;
}

// 화면 안에 잠깐 뜨는 알림. 누르면 그 업무나 대화로 간다.
export interface Toast {
  id: number;
  tone: 'ok' | 'bad' | 'warn';
  title: string;
  body: string;
  memberId: string | null;
  taskId: number | null;
  at: number;
  // 방금 합친 세션(id). 있으면 알림에 「되돌리기」 단추가 붙는다.
  undoMerge?: string;
}

// 아직 되돌릴 수 있는 합치기: from(이름 name)을 into 에 합쳤고 untilMs 까지 되돌릴 수 있다.
export interface MergeUndo {
  from: string;
  into: string;
  name: string;
  untilMs: number;
}

export interface SkillInfo {
  id: string;
  name: string;
  description: string;
  locations: { path: string; source: string }[];
  // 고담비가 띄운 세션이 기본으로 읽는 엔진(claude·codex). 옛 데몬은 보내지 않는다.
  used_by?: string[];
  // 세션 기록에서 센 쓰임. 옛 데몬은 보내지 않고, 새 데몬도 세기 전 첫 목록에는 없다.
  usage?: { sessions: number; recent: number; last_ms: number; last_engine: string; last_cwd?: string };
}

export interface ManualInfo {
  name: string;
  description: string;
  owner: string | null;
  path: string;
  file: string;
}

export interface MemoryNote {
  file: string;
  name: string;
  description: string;
  kind: string | null;
  indexed: boolean;
  modified_ms: number;
  // 머리말 name(다른 기억이 [[이것]] 으로 가리킨다)과 본문이 가리키는 이름들. 옛 데몬은 보내지 않는다.
  slug?: string;
  links?: string[];
  // 목차에 없지만 목차에 있는 허브에서 [[연결]] 로 닿으면 그 허브 제목. 옛 데몬은 보내지 않는다.
  via?: string;
  // 확정된 새 기억이 이 기억을 대신했으면 그 새 기억의 파일 이름(일부러 목차에서 뺀 것). 옛 데몬은 보내지 않는다.
  replaced_by?: string;
}

// 기억 정리 제안 하나. kind: topic(빈 주제), stray(주인 없는 기억 폴더), dup(겹친 기억), move(다른 주제에 맞는 기억).
// why 는 move 에만 오는 까닭 한 줄.
export interface TidyItem {
  id: string;
  kind: string;
  title: string;
  detail: string;
  pick: boolean;
  why?: string;
}

// 기억 폴더 하나: 서랍(주제마다 오래 남는 작업 폴더), 서랍 밖 구성원의 작업 폴더, 또는 여러 서랍이 같이 읽는 공용 층.
// 작업 폴더가 같은 구성원들이 같이 읽는다. 서랍은 세션이 없어도 보인다.
export interface MemoryFolder {
  key: string;
  cwd: string;
  members: string[];
  notes: MemoryNote[];
  name?: string;
  description?: string;
  layer?: boolean;
}

export interface ReportInfo {
  file: string;
  title: string;
  author: string | null;
  date: string | null;
  request: string | null;
  modified_ms: number;
  size: number;
  /** 「결론」 칸의 앞부분. */
  summary?: string | null;
  /** 「정할 것」 칸의 첫 줄(정할 것이 없으면 없다). */
  decide?: string | null;
  /** 표지 그림(리포트 폴더 기준 경로). 옛 데몬은 보내지 않는다. */
  cover?: string | null;
  /** 열어 봤는가. 옛 데몬은 보내지 않는다(그때는 읽은 것으로 친다). */
  read?: boolean;
  /** 정할 것을 「정했어요」 로 닫았는가. */
  decided?: boolean;
  /** 계속 고쳐 가며 이어 쓰는 보고서인가(아니면 한 번 쓰는 보고서). 옛 데몬은 보내지 않는다. */
  living?: boolean;
  /** 종류가 임시인가(보고 답하면 끝나는 시안·전후 사진). 아니면 보관이다. 옛 데몬은 보내지 않는다. */
  temp?: boolean;
  /** 이 리포트가 든 프로젝트(서랍 열쇠). 모르면 없다. 옛 데몬은 보내지 않는다. */
  project?: string | null;
  /** 프로젝트 안에서 묶는 주제(보통 쓴 세션의 이름). */
  topic?: string | null;
}

// 리포트를 묶는 프로젝트 하나(서랍).
export interface ReportProject {
  key: string;
  name: string;
  // 이 주제의 작업 폴더. 옛 데몬은 보내지 않는다.
  cwd?: string;
}

// 아직 안 읽은 리포트인가.
export function isUnread(report: ReportInfo): boolean {
  return report.read === false;
}

// 종류가 임시인가(정하면 지운 파일로 옮겨진다). 아니면 보관이다.
export function isTemp(report: ReportInfo): boolean {
  return report.temp === true;
}

// 사용자의 답을 기다리는 리포트인가.
export function isPending(report: ReportInfo): boolean {
  return Boolean(report.decide) && report.decided === false;
}

// 「파일」 화면이 둘러보는 뿌리 폴더와 그 안의 항목.
export interface FileRoot {
  key: string;
  name: string;
  dir: string;
  /** 안에 든 파일 수(받은 파일만). */
  count?: number | null;
}

export interface FileEntry {
  name: string;
  dir: boolean;
  size: number;
  modified_ms: number;
  items: number | null;
  report?: boolean;
  cover?: string | null;
  /** 받은 파일을 붙인 세션의 그때 이름과 id(기록이 없으면 없다). */
  from?: string | null;
  from_id?: string | null;
}

// 주제 하나의 프로젝트 위키. 첫 장(index)이 맨 앞이다.
export interface WikiInfo {
  drawer: string;
  name: string;
  dir: string;
  /** html: 같은 이름의 HTML 판이 있다. 화면은 md 대신 그것을 틀에 넣어 보인다. */
  pages: { file: string; title: string; modified_ms: number; html?: boolean }[];
}

export interface ManualDoc {
  file: string;
  name: string;
  description: string;
  owner: string | null;
  body: string;
  at: number;
}

export interface State {
  connected: boolean;
  // 한 번이라도 붙은 적이 있는가(처음 뜰 때는 "끊김" 대신 "기다리는 중" 으로 보인다).
  everConnected: boolean;
  protocolMismatch: string | null;
  members: Member[];
  models: ModelOption[];
  rateLimit: RateLimit | null;
  codexRateLimit: CodexRateLimits | null;
  selectedId: string | null;
  chats: Record<string, Chat>;
  // 데몬이 알려 온 오류(잠깐 띄운다).
  error: { text: string; at: number } | null;
  // 가장 최근에 받은 성격 글.
  profile: { memberId: string; persona: string; at: number } | null;
  // 대화 입력 칸에 미리 채울 글(업무 화면의 「이어서 시키기」). 받은 입력 칸이 쓰고 비운다.
  // prepend 면 입력 칸에 이미 쓴 글 앞에 붙이고, 아니면 바꿔 넣는다.
  // files 가 있으면 글 대신 올린 파일 경로다. 입력 칸이 커서 자리에 [사진 N] 표로 끼운다.
  draft: { memberId: string; text: string; at: number; prepend?: boolean; append?: boolean; files?: string[] } | null;
  // 최근 업무(새것부터).
  tasks: Task[];
  tasksLoaded: boolean;
  skills: SkillInfo[];
  skillsLoaded: boolean;
  skillWarnings: string[];
  skillDoc: { id: string; text: string } | null;
  manuals: ManualInfo[];
  wikis: WikiInfo[];
  wikisLoaded: boolean;
  // 가장 최근에 받은 위키 한 장.
  wikiDoc: { drawer: string; file: string; text: string; at: number } | null;
  // 가장 최근에 받은 매뉴얼 본문.
  manualDoc: ManualDoc | null;
  // 구성원들이 읽는 기억 폴더들, 가장 최근에 받은 기억 본문.
  memories: MemoryFolder[];
  memoriesLoaded: boolean;
  memoryDoc: { folder: string; file: string; text: string; at: number } | null;
  // 기억 정리 제안(「정리」 를 눌렀을 때 온다)과 마지막 적용 결과.
  tidy: { items: TidyItem[]; scanning: boolean; last: { stamp: number; count: number } | null } | null;
  tidyDone: { done: number; failed: string[]; undone: boolean } | null;
  // 리포트 폴더와 목록(최근 것부터), 가장 최근에 받은 본문, 열어 달라고 한 리포트.
  reportsDir: string;
  reports: ReportInfo[];
  /** 리포트를 묶을 수 있는 프로젝트(서랍) 전부. */
  reportProjects: ReportProject[];
  reportsLoaded: boolean;
  reportDoc: { file: string; text: string } | null;
  // 파일 화면: 뿌리 폴더들, 가장 최근에 받은 폴더 목록과 글 파일 본문.
  fileRoots: FileRoot[];
  fileList: { root: string; path: string; entries: FileEntry[] } | null;
  fileText: { root: string; path: string; text: string } | null;
  // 파일을 지운 것으로 옮길 때마다 오른다. 파일 화면이 이것을 보고 폴더 목록을 새로 받는다.
  filesRev: number;
  openReport: { file: string; at: number } | null;
  // 다른 화면에서 열어 달라고 한 업무 카드.
  openTask: { id: number; at: number } | null;
  // 휴지통(최근 30일 안에 지운 업무).
  deletedTasks: DeletedTask[];
  deletedLoaded: boolean;
  // 날짜·식구별 사용량(오래된 날부터).
  usage: UsageDay[];
  usageLoaded: boolean;
  // 이 컴퓨터에 깔린 AI 도구와 로그인 상태(「AI 연결」). 아직 안 받았으면 null.
  engines: EngineInfo[] | null;
  engineJobs: Record<string, EngineJob>;
  // 등록한 Claude 계정과 지금 쓰는 계정(active 가 null 이면 이 컴퓨터의 로그인). 아직 안 받았으면 null.
  claudeAccounts: ClaudeAccounts | null;
  // 도구별 모델 목록(설정·구성원 고치기에서 그 도구를 고르면 받아 온다). 열쇠는 도구 id.
  engineModels: Record<string, EngineModels>;
  // 설정 창 작업 폴더 고르기: 마지막으로 받은 폴더 목록(nh-proto ServerMsg::Dirs). 아직 안 받았으면 null.
  dirs: DirList | null;
  // 원격 접속 상태. 아직 묻지 않았으면 null.
  remote: RemoteInfo | null;
  // 짝지은 아이폰. 아직 묻지 않았으면 null.
  push: PushDevices | null;
  // 데몬 설정. 아직 받지 않았으면 null.
  settings: AppSettings | null;
  // 고담비 새 판 상태. 옛 데몬이면 끝까지 null.
  update: UpdateInfo | null;
  schedules: Schedule[];
  schedulesLoaded: boolean;
  toasts: Toast[];
  // 「시키기」 를 분류하는 중인가, 가장 최근 분류 결과(대화 위 띠에 보인다).
  routing: boolean;
  lastRoute: RouteResult | null;
  // 「시키기」 칸 위 진행 카드: 분류 중인 말과 시작 시각, 끝난 결과(잠깐), 실패 이유.
  // picked: 사람이 보낼 세션을 직접 골랐다(되묻기 카드·「다른 세션으로」). 그때는 「시키기」 연출을 띄우지 않는다.
  routeStart: { text: string; at: number; picked: boolean } | null;
  routeFlash: { name: string; created: boolean; fork?: boolean; at: number } | null;
  // 세션을 갈아 끼우는 컨텍스트 토큰 수(게이지 기준). 0 이면 창 크기를 쓴다.
  rotateTokens: number;
  // 이 세션의 대화를 열어 달라는 요청(갈래를 만들었을 때 등).
  openChat: { memberId: string; at: number } | null;
  routeError: { message: string; at: number } | null;
  // 분류기가 정하지 못해 묻는 중: 보낼 말과 후보 세션(「새 세션」 은 카드가 늘 덧붙인다).
  routeAsk: { text: string; choices: RouteChoice[]; at: number; model?: RouteModel | null } | null;
  // 「시키기」 칸 옆에서 고른 모델. null 이면 「자동」(세션마다 쓰던 모델).
  routeModel: RouteModel | null;
  // 「합치기」 확인 카드: from 을 into 에 합칠까 묻는 중. plan 은 데몬이 미리 알려 준 것(오기 전에는 null).
  merge: MergeAsk | null;
  // 「합치기」 단추로 받을 세션을 고르는 중(값은 합쳐질 세션 id).
  mergePick: string | null;
  // 방금 합쳐서 아직 되돌릴 수 있는 것들, 되돌리기를 보내고 답을 기다리는 세션 id.
  undoable: MergeUndo[];
  unmerging: string | null;
  // 방에서 출입문에 가져다 놓은 세션을 지울까 묻는 중.
  remove: { id: string; sending: boolean; error: string | null } | null;
}

export interface MergeAsk {
  from: string;
  into: string;
  plan: { sameTopic: boolean; requests: number; blocked: string | null } | null;
  sending: boolean;
  error: string | null;
}

export interface RouteChoice {
  member_id: string;
  name: string;
  why: string;
}

export interface RouteResult {
  memberId: string;
  name: string;
  created: boolean;
  how: string;
  text: string;
  at: number;
  // 시킬 때 직접 고른 모델(「다른 세션으로」 옮길 때도 그대로 쓴다).
  model?: RouteModel | null;
}

// 「시키기」 칸에서 직접 고른 도구·모델(nh-proto 의 RouteModel). 없으면 보낼 세션이 쓰던 모델 그대로.
export interface RouteModel {
  engine: string;
  model: string;
}

// 「시키기」 칸의 입력 칸 이름(끌어 놓기·파일 붙이기가 세션 대신 이 칸으로 오게).
export const ROUTE_TARGET = '__route';

// 이 화면이 아는 계약 버전. `crates/nh-proto` 의 PROTOCOL_VERSION 과 같아야 한다.
export const PROTOCOL_VERSION = 14;

// 데몬을 새 판으로 바꾸면 열려 있던 옛 화면이 버전이 달라 세션을 못 보인다. 데몬이 새 화면을 내주므로
// 한 번만 새로고침해서 받아 온다. 같은 버전 때문에 또 어긋나면(데몬이 옛 화면을 내주는 경우) 멈추고 알린다.
const RELOAD_KEY = 'nh-simple.reloadedFor';
function reloadOnceFor(protocol: number): boolean {
  try {
    if (window.sessionStorage.getItem(RELOAD_KEY) === String(protocol)) return false;
    window.sessionStorage.setItem(RELOAD_KEY, String(protocol));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}
function clearReloadMark(): void {
  try {
    window.sessionStorage.removeItem(RELOAD_KEY);
  } catch {
    // 저장이 막혀 있으면 새로고침도 하지 않았다.
  }
}

const emptyChat = (): Chat => ({ items: [], permissions: [], loaded: false, lastTurn: null });

let state: State = {
  connected: false,
  everConnected: false,
  protocolMismatch: null,
  members: [],
  models: [],
  rateLimit: null,
  codexRateLimit: null,
  selectedId: null,
  chats: {},
  error: null,
  profile: null,
  draft: null,
  tasks: [],
  tasksLoaded: false,
  skills: [],
  skillsLoaded: false,
  skillWarnings: [],
  skillDoc: null,
  manuals: [],
  manualDoc: null,
  wikis: [],
  wikisLoaded: false,
  wikiDoc: null,
  memories: [],
  memoriesLoaded: false,
  memoryDoc: null,
  tidy: null,
  tidyDone: null,
  reportsDir: '',
  reports: [],
  reportProjects: [],
  reportsLoaded: false,
  reportDoc: null,
  fileRoots: [],
  fileList: null,
  fileText: null,
  filesRev: 0,
  openReport: null,
  openTask: null,
  deletedTasks: [],
  deletedLoaded: false,
  usage: [],
  usageLoaded: false,
  engines: null,
  engineModels: {},
  dirs: null,
  engineJobs: {},
  claudeAccounts: null,
  remote: null,
  push: null,
  settings: null,
  update: null,
  schedules: [],
  schedulesLoaded: false,
  toasts: [],
  routing: false,
  lastRoute: null,
  routeStart: null,
  routeFlash: null,
  rotateTokens: 0,
  openChat: null,
  routeError: null,
  routeAsk: null,
  routeModel: null,
  merge: null,
  mergePick: null,
  undoable: [],
  unmerging: null,
  remove: null,
};

// 받은 본문마다 다른 번호를 붙인다(같은 밀리초에 두 번 와도 구별된다).
let docSerial = 0;
// 매뉴얼 목록을 한 번 받았는가(그 뒤로 늘어난 것만 「새 매뉴얼」 알림).
let manualsSeen = false;

const listeners = new Set<() => void>();
function set(next: Partial<State>): void {
  const before = state.merge;
  const removeBefore = state.remove;
  state = { ...state, ...next };
  // 지우기 확인 창도 방에 바로 알린다(방은 문 앞에 띄워 두고, 「삭제」 를 누르면 문으로 나갈 준비를 한다).
  const removeAfter = state.remove;
  if (removeBefore?.id !== removeAfter?.id || removeBefore?.sending !== removeAfter?.sending) {
    bridge.removeAsk.emit(removeAfter ? { id: removeAfter.id, sending: removeAfter.sending } : null);
  }
  // 합치기 카드가 바뀌면 방에 바로 알린다(방은 합칠 세션을 받을 세션 위에 띄우고, 「합치기」 를 누르면
  // 곧 없어질 세션을 빨려 들어가게 준비한다). 데몬 답보다 먼저 닿아야 하므로 그리기를 기다리지 않는다.
  const after = state.merge;
  if (before?.from !== after?.from || before?.into !== after?.into || before?.sending !== after?.sending) {
    bridge.mergeAsk.emit(after ? { from: after.from, into: after.into, sending: after.sending } : null);
  }
  for (const listener of listeners) listener();
}

export function getState(): State {
  return state;
}

export function useStore<T>(pick: (state: State) => T): T {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => pick(state),
  );
}

// ---- 스트리밍 글자: 구성원별로 따로 구독한다 ----
const streams = new Map<string, string>();
const streamListeners = new Map<string, Set<() => void>>();

export function streamOf(memberId: string): string {
  return streams.get(memberId) ?? '';
}

export function subscribeStream(memberId: string, listener: () => void): () => void {
  let set = streamListeners.get(memberId);
  if (!set) streamListeners.set(memberId, (set = new Set()));
  set.add(listener);
  return () => set.delete(listener);
}

function setStream(memberId: string, text: string): void {
  if ((streams.get(memberId) ?? '') === text) return;
  streams.set(memberId, text);
  for (const listener of streamListeners.get(memberId) ?? []) listener();
}

function patchChat(memberId: string, change: (chat: Chat) => Chat): void {
  const chat = state.chats[memberId] ?? emptyChat();
  set({ chats: { ...state.chats, [memberId]: change(chat) } });
}

// 번호 순서를 지키며 넣는다. 같은 번호가 이미 있으면 바꿔 넣는다.
function upsert(items: Item[], item: Item): Item[] {
  const last = items[items.length - 1];
  if (!last || last.id < item.id) return [...items, item];
  const at = items.findIndex((existing) => existing.id >= item.id);
  const next = items.slice();
  if (items[at].id === item.id) next[at] = item;
  else next.splice(at, 0, item);
  return next;
}

// 접속은 됐는데 세션이 0개일 때 원인을 좁히는 기록(아이패드에서 세션이 안 보인 일, 11-19).
// 빈 화면 안내 밑에 작게 보여서, 화면을 찍어 보내면 어디서 막혔는지 알 수 있다.
const diag = { messages: 0, hellos: 0, lastHello: '', errors: [] as string[] };
if (typeof window !== 'undefined') {
  const note = (text: string): void => {
    diag.errors.push(text.slice(0, 160));
    if (diag.errors.length > 3) diag.errors.shift();
  };
  window.addEventListener('error', (event) => note(String(event.message || event.error)));
  window.addEventListener('unhandledrejection', (event) => note(String(event.reason)));
}
export function helloReceived(): boolean {
  return diag.hellos > 0;
}
export function diagnosis(): string {
  const os = /OS (\d+[_\d]*)/.exec(navigator.userAgent)?.[1]?.replace(/_/g, '.');
  const parts = [`받은 메시지 ${diag.messages}`, `hello ${diag.hellos}번${diag.lastHello ? `(${diag.lastHello})` : ''}`, `화면 v${PROTOCOL_VERSION}`];
  if (os) parts.push(`iOS ${os}`);
  if (diag.errors.length > 0) parts.push(`오류: ${diag.errors.join(' / ')}`);
  return parts.join(' · ');
}

// 데몬 메시지 하나를 상태에 반영한다.
export function apply(raw: unknown): void {
  const msg = raw as { type: string } & Record<string, unknown>;
  diag.messages += 1;
  switch (msg.type) {
    case 'hello': {
      const protocol = msg.protocol as number;
      diag.hellos += 1;
      diag.lastHello = `v${protocol}, 세션 ${Array.isArray(msg.members) ? msg.members.length : '없음'}`;
      if (protocol !== PROTOCOL_VERSION) {
        if (reloadOnceFor(protocol)) return;
        set({
          members: [],
          chats: {},
          selectedId: null,
          protocolMismatch: `고담비와 화면의 버전이 달라요(고담비 ${protocol}, 화면 ${PROTOCOL_VERSION}). 둘을 같은 버전으로 다시 실행해 주세요.`,
        });
        return;
      }
      clearReloadMark();
      const members = msg.members as Member[];
      streams.clear();
      // 지우기를 기다리던 세션이 목록에서 빠졌으면 확인 창을 닫는다.
      if (state.remove && !members.some((m) => m.id === state.remove?.id)) set({ remove: null });
      const keep = state.selectedId !== null && members.some((m) => m.id === state.selectedId);
      set({
        protocolMismatch: null,
        members,
        models: (msg.models as ModelOption[]) ?? [],
        rotateTokens: (msg.rotate_tokens as number | undefined) ?? 0,
        undoable: ((msg.undoable_merges as { from: string; into: string; name: string; until_ms: number }[] | undefined) ?? []).map((u) => ({
          from: u.from,
          into: u.into,
          name: u.name,
          untilMs: u.until_ms,
        })),
        rateLimit: (msg.rate_limit as RateLimit | null) ?? null,
        codexRateLimit: (msg.codex_rate_limit as CodexRateLimits | null) ?? null,
        // 기록은 방이 구성원마다 다시 달라고 한다(main.ts). 다시 붙었을 때(데몬 재시작, 망 끊김) 이미 받은
        // 기록은 새 기록이 올 때까지 그대로 둔다. 비우면 대화가 「불러오는 중」 으로 접혔다 펴지면서 읽던 자리를
        // 잃고 맨 아래로 내려간다. 처음 붙을 때와 사라진 구성원은 비운다.
        chats: Object.fromEntries(
          Object.entries(state.chats).filter(([id]) => members.some((m) => m.id === id)),
        ),
        selectedId: keep ? state.selectedId : firstPick(members),
      });
      // 업무와 매뉴얼 목록도 새로 받는다. 기억·매뉴얼은 이름표의 「기억 N」 에도 쓴다.
      bridge.send({ type: 'list_tasks' });
      bridge.send({ type: 'list_reports' });
      bridge.send({ type: 'list_memories' });
      bridge.send({ type: 'list_manuals' });
      return;
    }
    case 'deleted_tasks':
      set({ deletedTasks: (msg.tasks as DeletedTask[]) ?? [], deletedLoaded: true });
      return;
    case 'usage':
      set({ usage: (msg.days as UsageDay[]) ?? [], usageLoaded: true });
      return;
    case 'claude_accounts':
      // 계정이 바뀌면 사용량 표시도 그 계정의 마지막 값으로 바뀐다(모르면 비운다).
      set({
        claudeAccounts: {
          accounts: (msg.accounts as ClaudeAccount[]) ?? [],
          active: (msg.active as string | null) ?? null,
          localEmail: (msg.local_email as string | null) ?? null,
        },
        rateLimit: (msg.rate_limit as RateLimit | null) ?? null,
      });
      return;
    case 'engines':
      set({ engines: (msg.engines as EngineInfo[]) ?? [] });
      return;
    case 'dirs':
      set({
        dirs: {
          path: String(msg.path ?? ''),
          parent: (msg.parent as string | null) ?? null,
          home: String(msg.home ?? ''),
          dirs: (msg.dirs as string[]) ?? [],
          problem: (msg.problem as string | null) ?? null,
        },
      });
      return;
    case 'engine_models': {
      const entry: EngineModels = {
        models: (msg.models as ModelOption[]) ?? [],
        default_model: (msg.default_model as string | null) ?? null,
        problem: (msg.problem as string | null) ?? null,
      };
      set({ engineModels: { ...getState().engineModels, [msg.engine as string]: entry } });
      return;
    }
    case 'remote':
      set({ remote: msg.info as RemoteInfo });
      return;
    case 'push_devices':
      set({ push: { devices: (msg.devices as PushDevice[]) ?? [], relay: msg.relay === true } });
      return;
    case 'settings':
      set({ settings: msg.settings as AppSettings });
      return;
    case 'update': {
      const info = msg.info as UpdateInfo;
      // 데몬이 새 판으로 다시 켜졌으면 화면도 새 판으로 받아 온다(열려 있던 탭은 옛 화면 그대로라서).
      const before = state.update?.current;
      if (before && info.current && before !== info.current) {
        window.location.reload();
        return;
      }
      set({ update: info });
      return;
    }
    case 'engine_job': {
      const job = msg.job as EngineJob;
      set({ engineJobs: { ...state.engineJobs, [job.engine]: job } });
      return;
    }
    case 'schedules':
      set({ schedules: (msg.schedules as Schedule[]) ?? [], schedulesLoaded: true });
      return;
    case 'reports':
      set({ reports: (msg.reports as ReportInfo[]) ?? [], reportProjects: (msg.projects as ReportProject[]) ?? [], reportsDir: (msg.dir as string) ?? '', reportsLoaded: true });
      return;
    case 'report':
      set({ reportDoc: { file: msg.file as string, text: msg.text as string } });
      return;
    case 'files':
      set({ fileRoots: (msg.roots as FileRoot[]) ?? [], fileList: { root: msg.root as string, path: msg.path as string, entries: (msg.entries as FileEntry[]) ?? [] } });
      return;
    case 'files_trashed': {
      const failed = (msg.failed as string[]) ?? [];
      const moved = (msg.moved as number) ?? 0;
      set({ filesRev: state.filesRev + 1 });
      if (failed.length > 0) notify({ tone: 'bad', title: `${failed.length}개를 옮기지 못했어요`, body: failed.slice(0, 3).join('\n'), memberId: null, taskId: null });
      else if (moved > 1) notify({ tone: 'ok', title: `${moved}개를 휴지통으로 옮겼어요`, body: '휴지통에서 다시 볼 수 있어요', memberId: null, taskId: null });
      return;
    }
    case 'file_text':
      set({ fileText: { root: msg.root as string, path: msg.path as string, text: msg.text as string } });
      return;
    case 'tasks_removed': {
      const gone = new Set(msg.ids as number[]);
      set({ tasks: state.tasks.filter((t) => !gone.has(t.id)) });
      return;
    }
    case 'tasks':
      set({ tasks: ((msg.tasks as Task[]) ?? []).slice().sort((a, b) => b.id - a.id), tasksLoaded: true });
      return;
    case 'task_updated': {
      const task = msg.task as Task;
      const before = state.tasks.find((t) => t.id === task.id);
      if (before && before.status === 'open' && task.status !== 'open') onTaskEnded(task);
      const rest = state.tasks.filter((t) => t.id !== task.id);
      set({ tasks: [task, ...rest].sort((a, b) => b.id - a.id) });
      return;
    }
    case 'skills':
      set({ skills: (msg.skills as SkillInfo[]) ?? [], skillsLoaded: true, skillWarnings: (msg.warnings as string[]) ?? [] });
      return;
    case 'skill':
      set({ skillDoc: { id: msg.id as string, text: msg.text as string } });
      return;
    case 'manuals': {
      const next = (msg.manuals as ManualInfo[]) ?? [];
      if (manualsSeen) {
        const known = new Set(state.manuals.map((m) => m.file));
        for (const manual of next.filter((m) => !known.has(m.file))) {
          notify({
            tone: 'ok',
            title: `새 매뉴얼이 생겼어요 · ${manual.name}`,
            body: `${manual.owner ? `${memberName(state.members, manual.owner)} 담당 · ` : ''}${manual.description}`,
            memberId: null,
            taskId: null,
          });
        }
      }
      manualsSeen = true;
      set({ manuals: next });
      setGrowth(state.memories, next);
      return;
    }
    case 'tidy':
      set({ tidy: { items: (msg.items as TidyItem[]) ?? [], scanning: Boolean(msg.scanning), last: (msg.last as { stamp: number; count: number } | undefined) ?? null } });
      return;
    case 'tidy_applied':
    case 'tidy_undone':
      set({ tidyDone: { done: Number(msg.done) || 0, failed: (msg.failed as string[]) ?? [], undone: msg.type === 'tidy_undone' } });
      return;
    case 'memories': {
      const folders = (msg.folders as MemoryFolder[]) ?? [];
      set({ memories: folders, memoriesLoaded: true });
      setGrowth(folders, state.manuals);
      return;
    }
    case 'memory':
      set({ memoryDoc: { folder: msg.folder as string, file: msg.file as string, text: msg.text as string, at: ++docSerial } });
      return;
    case 'wikis':
      set({ wikis: (msg.wikis as WikiInfo[]) ?? [], wikisLoaded: true });
      return;
    case 'wiki':
      set({ wikiDoc: { drawer: msg.drawer as string, file: msg.file as string, text: msg.text as string, at: ++docSerial } });
      return;
    case 'manual':
      set({
        manualDoc: {
          file: msg.file as string,
          name: msg.name as string,
          description: msg.description as string,
          owner: (msg.owner as string | null) ?? null,
          body: msg.body as string,
          at: ++docSerial,
        },
      });
      return;
    case 'history': {
      const memberId = msg.member_id as string;
      const items = ((msg.items as Item[]) ?? []).slice().sort((a, b) => a.id - b.id);
      setStream(memberId, (msg.streaming_text as string) ?? '');
      patchChat(memberId, (chat) => ({
        ...chat,
        items,
        permissions: (msg.pending_permissions as Permission[]) ?? [],
        loaded: true,
      }));
      return;
    }
    case 'member_updated': {
      const member = msg.member as Member;
      const at = state.members.findIndex((m) => m.id === member.id);
      if (at >= 0) onStatusChanged(state.members[at], member);
      const members = state.members.slice();
      if (at >= 0) members[at] = member;
      else members.push(member);
      set({ members, selectedId: state.selectedId ?? member.id });
      return;
    }
    case 'item_added': {
      const item = msg.item as Item;
      if (item.kind.kind === 'assistant_text') setStream(item.member_id, '');
      patchChat(item.member_id, (chat) => ({ ...chat, items: upsert(chat.items, item) }));
      return;
    }
    case 'item_updated': {
      const item = msg.item as Item;
      patchChat(item.member_id, (chat) =>
        chat.items.some((existing) => existing.id === item.id) ? { ...chat, items: upsert(chat.items, item) } : chat,
      );
      return;
    }
    case 'text_delta': {
      const memberId = msg.member_id as string;
      setStream(memberId, streamOf(memberId) + (msg.text as string));
      return;
    }
    case 'permission_requested': {
      const request = msg.request as Permission;
      patchChat(request.member_id, (chat) =>
        chat.permissions.some((p) => p.request_id === request.request_id)
          ? chat
          : { ...chat, permissions: [...chat.permissions, request] },
      );
      return;
    }
    case 'permission_resolved': {
      const requestId = msg.request_id as string;
      patchChat(msg.member_id as string, (chat) => ({
        ...chat,
        permissions: chat.permissions.filter((p) => p.request_id !== requestId),
      }));
      return;
    }
    case 'turn_finished': {
      const memberId = msg.member_id as string;
      // 턴이 끝나면 새 리포트·기억·매뉴얼이 생겼을 수 있고, 사용량이 늘었다.
      refreshReportsSoon();
      if (state.usageLoaded) refreshUsageSoon();
      setStream(memberId, '');
      patchChat(memberId, (chat) => ({
        ...chat,
        lastTurn: {
          outcome: msg.outcome as string,
          message: msg.message as string | undefined,
          cost_usd: (msg.cost_usd as number | null) ?? null,
          duration_ms: (msg.duration_ms as number | null) ?? null,
        },
      }));
      return;
    }
    case 'codex_rate_limit': {
      set({ codexRateLimit: msg.info as CodexRateLimits });
      return;
    }
    case 'rate_limit': {
      const info = msg.info as RateLimit;
      const was = state.rateLimit?.status ?? 'allowed';
      if (info.status && info.status !== 'allowed' && info.status !== was) {
        notify({ tone: 'warn', title: '사용량 한도', body: `한도 상태가 「${info.status}」로 바뀌었어요.`, memberId: null, taskId: null });
      }
      set({ rateLimit: info });
      return;
    }
    case 'member_profile':
      set({ profile: { memberId: msg.member_id as string, persona: msg.persona as string, at: Date.now() } });
      return;
    case 'file_saved':
      onFileSaved(msg.path as string);
      return;
    case 'routed': {
      const memberId = msg.member_id as string;
      window.clearTimeout(routeTimer);
      const model = routePending?.model ?? null;
      routePending = null;
      set({
        routing: false,
        routeStart: null,
        routeFlash: {
          name: msg.name as string,
          created: Boolean(msg.created),
          fork: /갈래|복제/.test(String(msg.how ?? '')),
          at: Date.now(),
        },
        lastRoute: {
          memberId,
          name: msg.name as string,
          created: Boolean(msg.created),
          how: (msg.how as string) ?? '',
          text: msg.text as string,
          at: Date.now(),
          model,
        },
      });
      select(memberId);
      return;
    }
    case 'route_ask': {
      // 아직 아무 데도 보내지 않았다. 카드가 말을 들고 있다가 고른 곳으로 다시 보낸다.
      window.clearTimeout(routeTimer);
      const model = routePending?.model ?? null;
      routePending = null;
      set({
        routing: false,
        routeStart: null,
        routeAsk: { text: msg.text as string, choices: (msg.choices as RouteChoice[]) ?? [], at: Date.now(), model },
      });
      return;
    }
    case 'forked': {
      const memberId = msg.member_id as string;
      set({ routeFlash: { name: msg.name as string, created: true, fork: true, at: Date.now() }, openChat: { memberId, at: Date.now() } });
      select(memberId);
      return;
    }
    case 'merge_plan': {
      const ask = state.merge;
      if (!ask || ask.from !== msg.from || ask.into !== msg.into) return;
      const plan = { sameTopic: Boolean(msg.same_topic), requests: Number(msg.requests) || 0, blocked: (msg.blocked as string | null) ?? null };
      set({ merge: { ...ask, plan } });
      return;
    }
    case 'merged': {
      const from = msg.from as string;
      const into = msg.into as string;
      if (state.merge?.from === from) set({ merge: null });
      if (state.mergePick === from) set({ mergePick: null });
      // 합쳐진 세션을 보고 있었으면(이 화면이든 다른 화면이든) 받은 세션으로 옮긴다.
      if (state.selectedId === from) {
        select(into);
        set({ openChat: { memberId: into, at: Date.now() } });
      }
      const until = (msg.undo_until_ms as number | null | undefined) ?? null;
      if (until !== null) {
        set({ undoable: [...state.undoable.filter((u) => u.from !== from), { from, into, name: msg.name as string, untilMs: until }] });
      }
      notify({
        tone: 'ok',
        title: '세션을 합쳤어요',
        body: `「${msg.name as string}」 → 「${memberName(state.members, into)}」`,
        memberId: into,
        taskId: null,
        undoMerge: until !== null ? from : undefined,
      });
      return;
    }
    case 'unmerged': {
      // 세션 목록은 앞서 온 hello 에 이미 들어 있다. 되돌린 세션의 대화를 연다.
      const from = msg.from as string;
      set({ undoable: state.undoable.filter((u) => u.from !== from), unmerging: null });
      if (state.members.some((m) => m.id === from)) {
        select(from);
        set({ openChat: { memberId: from, at: Date.now() } });
      }
      notify({ tone: 'ok', title: '합치기를 되돌렸어요', body: `「${msg.name as string}」 세션이 다시 열렸어요`, memberId: from, taskId: null });
      return;
    }
    case 'error':
      // 지우기 확인 창이 답을 기다리는 중이었으면 그 창에 띄운다.
      if (state.remove?.sending) {
        set({ remove: { ...state.remove, sending: false, error: msg.message as string } });
        return;
      }
      // 합치기 카드가 답을 기다리는 중이었으면 그 카드에 띄운다.
      if (state.merge && (state.merge.sending || state.merge.plan === null)) {
        set({ merge: { ...state.merge, sending: false, error: msg.message as string } });
        return;
      }
      // 되돌리기가 거절됐으면(시간이 지났거나 기록이 없음) 단추를 거둔다. 이유는 아래 오류 줄에 뜬다.
      if (state.unmerging !== null) {
        const failed = state.unmerging;
        set({ unmerging: null, undoable: state.undoable.filter((u) => u.from !== failed) });
      }
      if (state.routing) routeFailed(msg.message as string);
      // 올리던 파일이 거절됐으면 그 몫을 빼서, 나머지 파일만이라도 입력 칸에 붙게 한다.
      if (uploadBatch) {
        uploadBatch.expected -= 1;
        flushUploads();
      }
      set({ error: { text: msg.message as string, at: Date.now() } });
      return;
    default:
      return;
  }
}

export function setConnected(connected: boolean): void {
  set({ connected, everConnected: state.everConnected || connected });
}

// 그 식구와의 대화를 열고 입력 칸에 글을 미리 채운다.
let draftSerial = 0;
export function startDraft(memberId: string, text: string, prepend = false, append = false): void {
  if (memberId !== ROUTE_TARGET) select(memberId);
  set({ draft: { memberId, text, at: ++draftSerial, prepend, append } });
}

// 입력 칸 글에 draft 를 넣은 결과(앞에 붙이기 / 끝에 붙이기 / 바꿔 넣기).
export function mergeDraft(prev: string, draft: { text: string; prepend?: boolean; append?: boolean }): string {
  if (draft.prepend && prev.trim()) return `${draft.text}${prev}`;
  if (draft.append && prev.trim()) return `${prev}${/\s$/.test(prev) ? '' : '\n'}${draft.text}`;
  return draft.text;
}

// 리포트를 끌어 채팅에 놓을 때 쓰는 자료 형식(값은 리포트 파일 경로).
export const REPORT_DRAG_TYPE = 'application/x-nh-report';

// 업무 카드를 끌 때 쓰는 자료 형식(값은 업무 번호).
export const TASK_DRAG_TYPE = 'application/x-nh-task';

// 세션 칩을 끌 때 쓰는 자료 형식(값은 세션 id). 다른 칩에 놓으면 「합치기」.
export const SESSION_DRAG_TYPE = 'application/x-nh-session';
// 끌고 있는 세션 칩(끄는 중에는 브라우저가 자료 값을 보여 주지 않아서 따로 들고 있는다).
let draggedSession: string | null = null;
export function sessionDrag(memberId: string) {
  return {
    draggable: true,
    onDragStart: (event: { dataTransfer: DataTransfer }) => {
      draggedSession = memberId;
      event.dataTransfer.setData(SESSION_DRAG_TYPE, memberId);
      event.dataTransfer.effectAllowed = 'move';
    },
    onDragEnd: () => {
      draggedSession = null;
    },
  };
}
// 지금 끌고 있는 칩이 이 세션에 합칠 수 있는 다른 세션인가.
export function draggingOtherSession(types: readonly string[], memberId: string): boolean {
  return types.includes(SESSION_DRAG_TYPE) && draggedSession !== null && draggedSession !== memberId;
}

// 칩을 끌어 놓은 곳이 칩의 가장자리(왼쪽·오른쪽 28%)면 자리 옮기기, 가운데면 합치기.
export type ChipDropZone = 'before' | 'after' | 'merge';
export function chipDropZone(event: { clientX: number; currentTarget: Element }): ChipDropZone {
  const box = event.currentTarget.getBoundingClientRect();
  const x = (event.clientX - box.left) / Math.max(1, box.width);
  return x < 0.28 ? 'before' : x > 0.72 ? 'after' : 'merge';
}
// 세션 `from` 을 `target` 앞(또는 뒤)으로 옮긴다.
export function moveMember(from: string, target: string, after: boolean): void {
  if (from === target) return;
  const ids = state.members.map((m) => m.id).filter((id) => id !== from);
  const at = ids.indexOf(target);
  if (at < 0) return;
  ids.splice(after ? at + 1 : at, 0, from);
  if (ids.join('\n') === state.members.map((m) => m.id).join('\n')) return;
  bridge.send({ type: 'reorder_members', ids });
}

// 「합치기」 를 묻는다: 확인 카드를 띄우고 데몬에 미리 볼 것(받은 일 수, 같은 주제인지, 막는 이유)을 묻는다.
export function askMerge(from: string, into: string): void {
  if (from === into) return;
  set({ merge: { from, into, plan: null, sending: false, error: null }, mergePick: null });
  bridge.send({ type: 'merge', from, into, confirm: false });
}
export function flipMerge(): void {
  if (state.merge) askMerge(state.merge.into, state.merge.from);
}
export function confirmMerge(): void {
  const ask = state.merge;
  if (!ask || ask.sending) return;
  set({ merge: { ...ask, sending: true, error: null } });
  bridge.send({ type: 'merge', from: ask.from, into: ask.into, confirm: true });
}
export function cancelMerge(): void {
  set({ merge: null });
}
// 방금 합친 세션을 되돌린다(데몬이 합친 뒤 30분 동안 받아 준다).
export function undoMerge(from: string): void {
  if (!state.connected || state.unmerging !== null) return;
  set({ unmerging: from });
  bridge.send({ type: 'unmerge', from });
}
// 방에서 출입문에 가져다 놓은 세션: 지울까 묻는다. 마지막 하나는 지우지 않는다(설정 창의 「세션 삭제」 와 같다).
export function askRemove(id: string): void {
  if (state.members.length <= 1 || !state.members.some((m) => m.id === id)) {
    set({ remove: null });
    bridge.removeAsk.emit(null);
    return;
  }
  set({ remove: { id, sending: false, error: null } });
}
export function confirmRemove(): void {
  const ask = state.remove;
  if (!ask || ask.sending) return;
  set({ remove: { ...ask, sending: true, error: null } });
  bridge.send({ type: 'remove_member', member_id: ask.id });
}
export function cancelRemove(): void {
  set({ remove: null });
}

export function pickMergeTarget(from: string | null): void {
  set({ mergePick: from });
}

// 채팅·식구 칸이 받아 주는 끌기인가(리포트, 업무 카드, 바깥 파일, 고른 글).
export function acceptsDrop(types: readonly string[]): boolean {
  return types.includes(REPORT_DRAG_TYPE) || types.includes(TASK_DRAG_TYPE) || types.includes('Files') || types.includes('text/plain');
}

// 끌어 놓은 것을 그 식구의 입력 칸에 넣는다. 받은 것이 있으면 true.
// 리포트·업무 카드 → 「이어서」 글을 맨 앞에, 파일 → 데몬 PC 에 저장하고 경로를, 고른 글 → 인용으로.
export function dropItem(event: { dataTransfer: DataTransfer | null; preventDefault: () => void }, memberId: string): boolean {
  const data = event.dataTransfer;
  if (!data) return false;
  const reportFile = data.getData(REPORT_DRAG_TYPE);
  if (reportFile) {
    const report = state.reports.find((r) => r.file === reportFile);
    if (!report) return false;
    event.preventDefault();
    startDraft(memberId, reportPreText(report), true);
    return true;
  }
  const taskId = Number(data.getData(TASK_DRAG_TYPE));
  if (taskId) {
    const task = state.tasks.find((t) => t.id === taskId);
    if (!task) return false;
    event.preventDefault();
    startDraft(memberId, taskPreText(task), true);
    return true;
  }
  if (data.files && data.files.length > 0) {
    event.preventDefault();
    uploadFiles(Array.from(data.files), memberId);
    return true;
  }
  const text = data.getData('text/plain').trim();
  if (text) {
    event.preventDefault();
    startDraft(memberId, quote(text), true);
    return true;
  }
  return false;
}

// 업무에 이어서 시킬 때의 머리말(업무 화면의 「이어서 시키기」와 같은 꼴 — 흐름에도 이어진다).
export function taskPreText(task: Task): string {
  const line = (task.text.split('\n').find((l) => l.trim()) ?? '').trim().replace(/^#+\s*/, '').replace(/^목표:\s*/, '');
  const short = Array.from(line).length > 30 ? `${Array.from(line).slice(0, 29).join('')}…` : line;
  return `업무 #${task.id}「${short}」에 이어서 `;
}

// 고른 글을 인용으로(줄마다 「> 」, 너무 길면 자른다).
function quote(text: string): string {
  const chars = Array.from(text);
  const cut = chars.length > 2000 ? `${chars.slice(0, 2000).join('')}…` : text;
  return `${cut.split('\n').map((l) => `> ${l}`).join('\n')}\n\n`;
}

// ---- 파일 올리기: 데몬 PC 의 받은 파일 폴더에 저장하고, 다 올라가면 경로를 입력 칸에 한 번에 붙인다 ----
const MAX_UPLOAD = 10 * 1024 * 1024;
let uploadBatch: { memberId: string; expected: number; paths: string[] } | null = null;

export function uploadFiles(files: File[], memberId: string): void {
  const ok = files.filter((f) => f.size > 0 && f.size <= MAX_UPLOAD);
  const tooBig = files.filter((f) => f.size > MAX_UPLOAD);
  for (const f of tooBig) {
    notify({ tone: 'warn', title: '파일이 너무 커요', body: `${f.name} — 10MB까지 첨부할 수 있어요.`, memberId: null, taskId: null });
  }
  if (ok.length === 0) return;
  uploadBatch = { memberId, expected: (uploadBatch?.memberId === memberId ? uploadBatch.expected : 0) + ok.length, paths: uploadBatch?.memberId === memberId ? uploadBatch.paths : [] };
  for (const file of ok) {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result ?? '');
      bridge.send({ type: 'upload_file', name: file.name || 'clipboard.png', data: url.slice(url.indexOf(',') + 1) });
    };
    reader.onerror = () => {
      if (uploadBatch) {
        uploadBatch.expected -= 1;
        flushUploads();
      }
    };
    reader.readAsDataURL(file);
  }
}

function onFileSaved(path: string): void {
  if (!uploadBatch) return;
  uploadBatch.paths.push(path);
  flushUploads();
}

function flushUploads(): void {
  if (!uploadBatch || uploadBatch.paths.length < uploadBatch.expected) return;
  const { memberId, paths } = uploadBatch;
  uploadBatch = null;
  if (paths.length === 0) return;
  if (memberId !== ROUTE_TARGET) select(memberId);
  set({ draft: { memberId, text: '', at: ++draftSerial, files: paths } });
}

// 리포트에 이어서 시킬 때 입력 칸에 넣는 글. 그 리포트를 쓴 업무를 찾으면 「업무 #N … 이어서」로 시작해 흐름에도 이어진다.
export function reportPreText(report: ReportInfo): string {
  const path = (state.reportsDir ? `${state.reportsDir}/${report.file}` : report.file).replace(/\\/g, '/');
  const task = taskOfReport(state.tasks, report, state.members);
  const about = `보고서 「${report.title}」(${path})를 보고`;
  if (!task) return `${about} `;
  const line = (task.text.split('\n').find((l) => l.trim()) ?? '').trim().replace(/^목표:\s*/, '');
  const short = Array.from(line).length > 30 ? `${Array.from(line).slice(0, 29).join('')}…` : line;
  return `업무 #${task.id}「${short}」에 이어서, ${about} `;
}

// 무언가를 끄는 중인가(놓을 곳을 눈에 띄게).
export function setDragging(on: boolean): void {
  document.body.classList.toggle('dragging-item', on);
}

export function clearDraft(): void {
  set({ draft: null });
}

// 「시키기」: 데몬의 분류기가 맞는 세션을 고른다. target 이 "new" 면 새 세션, 세션 id 면 그 세션으로 바로.
let routeTimer = 0;
// 분류 중인 말. 「시키기」 칸에서 보낸 것이면 실패했을 때 칸에 돌려놓는다.
let routePending: { text: string; fromBar: boolean; model: RouteModel | null } | null = null;
// fromBar: 실패하면 「시키기」 칸에 돌려놓을 말인가(칸에서 썼거나 되묻기 카드에서 고른 말).
// model: 직접 고른 모델(없으면 보낼 세션이 쓰던 모델).
export function routeText(text: string, target?: string, fromBar = !target, model: RouteModel | null = null): void {
  // 묻던 말이 있는데 새로 시키면, 묻던 말은 버리지 않고 칸에 돌려놓는다.
  const asked = getState().routeAsk;
  if (asked && asked.text !== text) startDraft(ROUTE_TARGET, asked.text, true);
  routePending = { text, fromBar, model };
  set({ routing: true, routeStart: { text, at: Date.now(), picked: !!target }, routeFlash: null, routeError: null, routeAsk: null });
  bridge.send({ type: 'route', text, ...(target ? { target } : {}), ...(model ? { model } : {}) });
  // 답이 끝내 오지 않아도 칸이 잠겨 있지 않게(분류기 상한 120초 + 여유).
  window.clearTimeout(routeTimer);
  routeTimer = window.setTimeout(() => routeFailed('세션 자동 선택이 너무 오래 걸려요. 다시 시켜 주세요.'), 150_000);
}

function routeFailed(message: string): void {
  window.clearTimeout(routeTimer);
  const pending = routePending;
  routePending = null;
  set({ routing: false, routeStart: null, routeError: { message, at: Date.now() } });
  // 쓴 말이 사라지지 않게 「시키기」 칸에 돌려놓는다.
  if (pending?.fromBar) startDraft(ROUTE_TARGET, pending.text, true);
}

export function dismissRoute(): void {
  set({ lastRoute: null });
}

// 이 세션의 대화를 연다(리포트의 「이 세션과 대화」 등).
export function openChatWith(memberId: string): void {
  select(memberId);
  set({ openChat: { memberId, at: Date.now() } });
}

export function dismissRouteCard(): void {
  set({ routeFlash: null, routeError: null });
}

// 되묻기 카드에서 고른다: 세션 id 또는 "new".
export function answerRouteAsk(target: string): void {
  const asked = getState().routeAsk;
  if (!asked) return;
  set({ routeAsk: null });
  routeText(asked.text, target, true, asked.model ?? null);
}

// 「시키기」 칸 옆 모델 고르기. null 이면 「자동」.
export function setRouteModel(model: RouteModel | null): void {
  set({ routeModel: model });
}

// 되묻기를 그만둔다: 말은 「시키기」 칸에 돌려놓는다.
export function cancelRouteAsk(): void {
  const asked = getState().routeAsk;
  if (!asked) return;
  set({ routeAsk: null });
  startDraft(ROUTE_TARGET, asked.text, true);
}

let reportsTimer = 0;
// 리포트·기억·매뉴얼 목록을 곧 다시 받는다(턴이 여럿 몰려 끝나도 한 번만).
function refreshReportsSoon(): void {
  window.clearTimeout(reportsTimer);
  reportsTimer = window.setTimeout(() => {
    bridge.send({ type: 'list_reports' });
    bridge.send({ type: 'list_memories' });
    bridge.send({ type: 'list_manuals' });
  }, 800);
}

let usageTimer = 0;
// 사용량 화면을 연 적이 있으면 턴이 끝날 때마다 새로 받는다.
function refreshUsageSoon(): void {
  window.clearTimeout(usageTimer);
  usageTimer = window.setTimeout(() => bridge.send({ type: 'get_usage', days: USAGE_DAYS }), 1200);
}
export const USAGE_DAYS = 31;

// ---- 알림 ----
// 화면 안의 알림을 띄우고, 창이 뒤에 있으면 시스템 알림도 보낸다(받는 쪽은 notify.ts 가 정한다).
let toastSerial = 0;
type ToastInput = Omit<Toast, 'id' | 'at'>;
const toastSinks = new Set<(toast: Toast) => void>();
export function onToast(sink: (toast: Toast) => void): () => void {
  toastSinks.add(sink);
  return () => toastSinks.delete(sink);
}

export function notify(input: ToastInput): void {
  const toast: Toast = { ...input, id: ++toastSerial, at: Date.now() };
  // 자리를 비운 사이 쌓일 수 있어 여섯 개까지 둔다(넘치면 오래된 것부터 뺀다).
  set({ toasts: [...state.toasts.slice(-5), toast] });
  for (const sink of toastSinks) sink(toast);
}

export function dismissToast(id: number): void {
  set({ toasts: state.toasts.filter((t) => t.id !== id) });
}

// 첫 줄을 알림 글로.
function firstLine(text: string, max = 80): string {
  const line = (text.split('\n').find((l) => l.trim().length > 0) ?? '').replace(/^#+\s*/, '').trim();
  const chars = Array.from(line);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : line;
}

// 내가 시킨 일(직접 시킨 일, 내가 넘긴 일)이 끝났다.
// 보고 끝에 「정할 것」 제목(앞에 「OO가 」 가 붙어도 된다)이 있으면 사용자의 답을 기다리는 것이다(세션 지침과 맞춘 약속).
export function asksUser(result: string | null): boolean {
  return result !== null && /^#{1,4}\s*(?:\S+[이가]\s*)?정할 것/m.test(result);
}

function onTaskEnded(task: Task): void {
  // 내가 멈추게 한 일은 알리지 않는다.
  if (task.from !== null || task.result === '중단됐어요.') return;
  const name = memberName(state.members, task.to);
  const ok = task.status === 'done';
  const stillWorking = ok && state.members.find((m) => m.id === task.to)?.status.state === 'background';
  if (stillWorking) {
    notify({ tone: 'ok', title: `${name} · 백그라운드에서 계속 일해요`, body: `#${task.id} ${firstLine(task.text)}\n끝나면 이어서 알려 줘요.`, memberId: task.to, taskId: task.id });
    return;
  }
  const asking = ok && asksUser(task.result);
  notify({
    tone: ok ? (asking ? 'warn' : 'ok') : 'bad',
    title: `${name} · ${asking ? '답변을 기다리고 있어요' : ok ? '일을 끝냈어요' : '일이 멈췄어요'}`,
    body: `#${task.id} ${firstLine(task.text)}${!ok && task.result ? `\n${firstLine(task.result)}` : ''}`,
    memberId: task.to,
    taskId: task.id,
  });
}

// 승인을 기다리거나 멈춘 식구.
function onStatusChanged(before: Member, after: Member): void {
  if (before.status.state === after.status.state) return;
  if (after.status.state === 'waiting_permission') {
    notify({ tone: 'warn', title: `${after.name} · 승인을 기다려요`, body: '대화에서 허용하거나 거절해 주세요.', memberId: after.id, taskId: null });
  } else if (after.status.state === 'failed') {
    notify({ tone: 'bad', title: `${after.name} · 멈췄어요`, body: firstLine(after.status.message, 120), memberId: after.id, taskId: null });
  }
}

let taskSerial = 0;
// 업무 화면을 열고 이 카드를 보여 달라고 한다.
export function showTask(id: number): void {
  set({ openTask: { id, at: ++taskSerial } });
}

let reportSerial = 0;
// 리포트 화면을 열고 이 리포트를 보여 달라고 한다.
export function showReport(file: string): void {
  set({ openReport: { file, at: ++reportSerial } });
}

// 이 업무를 하는 동안 그 식구가 쓴 리포트(작성자 이름과 고친 시각으로 맞춘다).
export function reportsOfTask(reports: ReportInfo[], task: { to: string; created_ms: number; ended_ms: number | null }, members: Member[]): ReportInfo[] {
  const name = memberName(members, task.to);
  const from = task.created_ms - 60_000;
  const until = (task.ended_ms ?? Date.now()) + 10 * 60_000;
  return reports.filter((r) => r.author === name && r.modified_ms >= from && r.modified_ms <= until);
}

// 이 리포트를 쓴 업무(작성자 이름과 고친 시각으로 맞춘다). 여럿이면 가장 늦게 시작한 것.
export function taskOfReport(tasks: Task[], report: ReportInfo, members: Member[]): Task | null {
  const found = tasks.filter((t) => reportsOfTask([report], t, members).length > 0);
  return found.sort((a, b) => b.created_ms - a.created_ms)[0] ?? null;
}

// 기억 정리 제안을 새로 달라고 한다(앞에 받은 것은 비운다).
export function askTidy(): void {
  set({ tidy: null, tidyDone: null });
  bridge.send({ type: 'list_tidy' });
}

export function clearError(): void {
  set({ error: null });
}

// 구성원을 고른다. 방에도 알린다.
export function select(memberId: string | null, fromRoom = false): void {
  if (state.selectedId === memberId) return;
  set({ selectedId: memberId });
  if (!fromRoom) bridge.select.emit(memberId);
}

// 처음 붙을 때 열어 둘 대화: 일하는 세션 → 백그라운드 작업을 기다리는 세션 → 맨 앞 세션.
export function firstPick(members: Member[]): string | null {
  const pick = members.find((m) => isBusy(m.status)) ?? members.find((m) => m.status.state === 'background') ?? members[0];
  return pick?.id ?? null;
}

// ---- 표시용 도우미 ----
export function isBusy(status: Status): boolean {
  return ['starting', 'thinking', 'responding', 'using_tool', 'waiting_permission'].includes(status.state);
}

export function statusLabel(status: Status): string {
  switch (status.state) {
    case 'offline':
      return '쉬는 중';
    case 'starting':
      return '깨어나는 중';
    case 'idle':
      return '대기 중';
    case 'thinking':
      return '생각 중';
    case 'responding':
      return '답하는 중';
    case 'using_tool':
      return `${status.tool} 쓰는 중`;
    case 'waiting_permission':
      return '승인 기다림';
    case 'background':
      return status.count > 1 ? `백그라운드 작업 중 · ${status.count}건` : '백그라운드 작업 중';
    case 'failed':
      return '멈춤';
  }
}

export type Tone = 'quiet' | 'ok' | 'busy' | 'warn' | 'bad';
export function statusTone(status: Status): Tone {
  switch (status.state) {
    case 'offline':
      return 'quiet';
    case 'idle':
      return 'ok';
    case 'waiting_permission':
      return 'warn';
    case 'failed':
      return 'bad';
    default:
      return 'busy';
  }
}

// 컨텍스트가 얼마나 찼나. 세션을 갈아 끼우는 지점(rotate_tokens)이 있으면 그것을 기준으로 잰다.
export function contextRatio(member: Member): number | null {
  const context = member.context;
  if (!context) return null;
  const limit = state.rotateTokens > 0 ? Math.min(state.rotateTokens, context.window_tokens || Infinity) : context.window_tokens;
  return limit > 0 ? context.used_tokens / limit : null;
}

// 게이지에 올렸을 때 보이는 글.
export function contextLabel(member: Member): string {
  const context = member.context;
  if (!context) return '대화 길이를 아직 몰라요';
  const man = (n: number): string => `${(n / 10000).toFixed(n >= 100000 ? 0 : 1)}만`;
  if (state.rotateTokens > 0) {
    const left = Math.max(0, state.rotateTokens - context.used_tokens);
    return `대화 길이 ${man(context.used_tokens)} / ${man(state.rotateTokens)} · 새 세션으로 넘어가기까지 약 ${man(left)}`;
  }
  return `대화 길이 ${man(context.used_tokens)} / ${man(context.window_tokens)}`;
}

export function modelLabel(models: ModelOption[], id: string | null): string {
  if (id === null) return '기본값';
  return models.find((option) => option.id === id)?.label ?? id;
}

export function memberName(members: Member[], id: string | null): string {
  if (id === null) return '나';
  return members.find((m) => m.id === id)?.name ?? id;
}

// 구성원의 대표색. 생김새의 윗옷 색을 쓰고, 없으면 순서에 따라 고른다.
const FALLBACK_ACCENTS = ['#5b86c9', '#e57a68', '#d99a2b', '#4fa371'];
export function accentOf(member: Member, index: number): string {
  const top = member.look?.top;
  return top && /^#[0-9a-f]{6}$/i.test(top) ? top : FALLBACK_ACCENTS[index % FALLBACK_ACCENTS.length];
}
