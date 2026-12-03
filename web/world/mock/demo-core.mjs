// 가짜 데몬의 핵심: 장면을 돌리고 화면이 보낸 메시지에 답한다. 실제 데몬과 같은 모양의 메시지를 낸다.
//
// 두 곳에서 쓴다.
//   - mock-daemon.mjs: Node 의 WebSocket 서버로 감싸 개발·시험에 쓴다.
//   - src/demo.ts: 브라우저 안에서 가짜 소켓으로 감싸 「둘러보기(데모)」 에 쓴다(아이폰 앱·맥 없이).
// 그래서 Node 전용 기능(fs, process, ws)은 여기서 쓰지 않는다. 설정은 configure() 로 받는다.
//
// 장면 목록은 mock-daemon.mjs 머리 주석에 있다.

// 설정(MOCK_* 환경 변수와 같은 이름). 브라우저에서는 비어 있다.
let ENV = {};

// env: MOCK_* 값들, members: 구성원 목록(없으면 기본 네 명).
export function configure({ env = {}, members = null } = {}) {
  ENV = env;
  if (members) MEMBERS = members;
}

const DEFAULT_MEMBERS = [
  { id: 'dad', name: '아빠', role: '백엔드', cwd: 'D:/work/server' },
  { id: 'mom', name: '엄마', role: '프런트엔드', cwd: 'D:/work/web' },
  { id: 'hyung', name: '형', role: '인프라', cwd: 'D:/work/infra' },
  { id: 'maknae', name: '막내', role: '문서', cwd: 'D:/work/docs' },
];

// MOCK_MEMBERS=<json 파일> 을 주면 그 구성원 목록(생김새와 말풍선 문구 포함)으로 돈다.
let MEMBERS = DEFAULT_MEMBERS;

const ANSWERS = [
  '원인을 찾았어요.\n세션 만료 시각을 초 단위로 비교하고 있었네요.\n밀리초로 바꾸고 테스트를 추가하겠습니다.',
  '화면 전환이 끊기는 건 목록을 통째로 다시 그려서예요.\n바뀐 줄만 갱신하도록 고쳤습니다.\n스크롤 위치도 그대로 남습니다.',
  '배포 스크립트를 확인했습니다.\n환경 변수 두 개가 빠져 있었어요.\n등록하고 다시 돌려 볼게요.',
  '문서 구조를 정리했어요.\n목차를 일곱 묶음으로 나눴습니다.\n빠진 링크는 세 군데였어요.',
];

const READS = ['src/auth/session.ts', 'web/list/render.js', 'deploy/run.sh', 'docs/README.md'];
const BASHES = ['npm test -- session', 'npm run build', 'docker compose up -d', 'git status --short'];
const LIMIT = "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 6:32 PM.";
const NOTICE_SAMPLES = [
  ['error', `Codex 오류: ${LIMIT}`],
  ['error', `턴이 오류로 끝났어요: ${LIMIT}`],
  ['info', '모델 설정 변경: ChatGPT · gpt-6-astra → Claude · 기본 모델\n다음 메시지부터 인계서를 전달받은 새 AI 세션으로 시작합니다. 이전 대화 기록은 그대로 남습니다.'],
  ['info', '모델 설정 변경: Claude · 기본 모델 → Claude · claude-opus-5-5\n다음 메시지부터 적용됩니다. AI 세션은 이어집니다.'],
  ['warning', '컨텍스트가 가득 차서 자동 압축됐어요. 앞선 대화의 세부가 빠졌을 수 있어요.'],
  ['error', '턴이 오류로 끝났어요: 프로세스가 종료됐어요 (코드 1)'],
  ['info', '중단했어요'],
];
const FAILS = ['프로세스가 종료됐어요 (코드 1)', '응답 시간이 초과됐어요', '연결이 끊어졌어요', '한도에 도달했어요'];

// 진행 막대용 지난 업무 기록 [일한 초, 툴 수]: 실제 기록처럼 짧은 일이 많고 긴 일이 길게 늘어진다.
const ETA_HISTORY = [8, 12, 15, 20, 25, 30, 35, 40, 50, 60, 80, 100, 130, 180, 240, 300, 420, 600, 900, 1500].map((s) => [s, Math.round(s / 10)]);
// 구성원마다 일을 시작한 때(진행 막대의 시계). 일이 끝나면 지운다.
const workStart = new Map();

function progressJson(member, status) {
  const busy = ['starting', 'thinking', 'responding', 'using_tool', 'waiting_permission', 'background'].includes(status.state);
  if (!busy) {
    workStart.delete(member.id);
    return null;
  }
  if (!workStart.has(member.id)) workStart.set(member.id, Date.now() - (Number(ENV.MOCK_ELAPSED ?? 0) * 1000));
  const paused = status.state === 'waiting_permission' ? 'permission' : status.state === 'background' ? 'background' : null;
  // 둘째 사람은 단계를 알려 주는 세션처럼 군다.
  const stepped = MEMBERS.indexOf(member) === 1;
  // 첫째 사람은 시간만, 둘째 사람은 단계와 시간을 어림해 준 세션처럼 군다. MOCK_LEFT(초)로 바꾼다(0 이면 어림 없음).
  const told = MEMBERS.indexOf(member) <= 1 ? Number(ENV.MOCK_LEFT ?? 380) : 0;
  const startedAt = Number(ENV.MOCK_ELAPSED ?? 0) * 1000;
  return {
    task_id: 1,
    estimate: told > 0 ? { left_secs: told, at_ms: Math.max(0, startedAt - 20_000) } : null,
    elapsed_ms: Date.now() - workStart.get(member.id),
    running: paused === null,
    paused,
    tools: 2,
    step: stepped ? { index: 2, total: 4, label: '빌드', names: ['읽기', '빌드', '시험', '보고'] } : null,
    history: ETA_HISTORY,
  };
}

function memberJson(member, status) {
  return {
    ...member,
    model: 'claude-sonnet',
    model_choice: null,
    status,
    context: { used_tokens: 42000, window_tokens: 200000 },
    progress: progressJson(member, status),
  };
}

// 접속 하나 몫의 진행기.
class Session {
  constructor(socket, scenario) {
    this.socket = socket;
    this.scenario = scenario;
    // 'solo' 장면은 한 명(팀장)만 있다.
    this.members = scenario === 'solo' ? [{ id: 'lead', name: '팀장', role: '총괄', cwd: 'D:/work' }] : MEMBERS;
    this.nextItemId = 1;
    this.items = new Map(this.members.map((m) => [m.id, []]));
    this.streaming = new Map(this.members.map((m) => [m.id, '']));
    this.status = new Map(this.members.map((m) => [m.id, { state: 'offline' }]));
    // 짝지은 아이폰(설정 「아이폰 앱」 시험용).
    this.phones = [{ id: 'p1', name: '내 iPhone', added_ms: Date.now() - 3 * 24 * 60 * 60 * 1000 }];
    this.timers = new Set();
    this.closed = false;
  }

  send(msg) {
    if (!this.closed && this.socket.readyState === 1) this.socket.send(JSON.stringify(msg));
  }

  after(seconds, fn) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (!this.closed) fn();
    }, seconds * 1000);
    this.timers.add(timer);
  }

  close() {
    this.closed = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  setStatus(index, status) {
    const member = this.members[index];
    this.status.set(member.id, status);
    this.send({ type: 'member_updated', member: memberJson(member, status) });
  }

  addItem(index, kind) {
    const member = this.members[index];
    const item = { id: this.nextItemId++, member_id: member.id, ts_ms: Date.now(), kind };
    this.items.get(member.id).push(item);
    this.send({ type: 'item_added', item });
    return item;
  }

  toolCall(index, name, summary) {
    const item = this.addItem(index, {
      kind: 'tool_call',
      tool_use_id: `toolu_${this.nextItemId}`,
      name,
      summary,
      input: name === 'Bash' ? { command: summary } : { file_path: summary },
      result: null,
    });
    this.setStatus(index, { state: 'using_tool', tool: name });
    return item;
  }

  finishTool(item) {
    item.kind.result = { is_error: false, text: '완료', truncated: false };
    this.send({ type: 'item_updated', item });
  }

  // 답변을 `seconds` 동안 조금씩 흘려 보낸다.
  respond(index, seconds, text = ANSWERS[index % ANSWERS.length]) {
    const member = this.members[index];
    this.setStatus(index, { state: 'responding' });
    const chars = Array.from(text);
    const stepSeconds = 0.12;
    const steps = Math.max(1, Math.floor(seconds / stepSeconds));
    const perStep = Math.max(1, Math.ceil(chars.length / steps));
    for (let i = 0; i < steps; i++) {
      this.after(i * stepSeconds, () => {
        if (this.status.get(member.id).state !== 'responding') return;
        const piece = chars.slice(i * perStep, (i + 1) * perStep).join('');
        if (!piece) return;
        this.streaming.set(member.id, this.streaming.get(member.id) + piece);
        this.send({ type: 'text_delta', member_id: member.id, text: piece });
      });
    }
  }

  // 쓰던 답변을 항목으로 굳히고 턴을 끝낸다.
  finishTurn(index, outcome = { outcome: 'success' }) {
    const member = this.members[index];
    const text = this.streaming.get(member.id);
    if (text) this.addItem(index, { kind: 'assistant_text', text });
    this.streaming.set(member.id, '');
    this.send({ type: 'turn_finished', member_id: member.id, ...outcome, cost_usd: 0.0123, duration_ms: 8400 });
  }

  pushDevices() {
    return { type: 'push_devices', devices: this.phones, relay: true };
  }

  hello() {
    this.send({
      type: 'hello',
      protocol: 14,
      members: this.members.map((m) => memberJson(m, this.status.get(m.id))),
      // MOCK_RATE=1 이면 5시간 칸이 없는 계정처럼 7일 값만 보낸다(위쪽 사용량 표 크기 확인용).
      rate_limit: ENV.MOCK_RATE
        ? { status: 'allowed', five_hour: null, seven_day: 0.71, resets_at: null, limit_type: 'seven_day', five_hour_resets_at: null, seven_day_resets_at: Math.floor(Date.now() / 1000) + 86400, updated_at: Math.floor(Date.now() / 1000) }
        : null,
      codex_rate_limit:
        ENV.MOCK_RATE === '2'
          ? { primary: { used_percent: 23, window_minutes: 300, resets_at: null }, secondary: { used_percent: 88, window_minutes: 10080, resets_at: null }, updated_at: Math.floor(Date.now() / 1000) }
          : null,
      models: [{ id: 'sonnet', label: 'Sonnet' }, { id: 'opus', label: 'Opus' }],
      undoable_merges: (this.merged ?? []).filter((u) => u.until_ms > Date.now()).map(({ from, into, name, until_ms }) => ({ from, into, name, until_ms })),
    });
  }

  history(memberId, limit) {
    const items = this.items.get(memberId);
    if (!items) {
      this.send({ type: 'error', message: `모르는 구성원: ${memberId}` });
      return;
    }
    this.send({
      type: 'history',
      member_id: memberId,
      items: items.slice(-Math.max(1, limit)),
      streaming_text: this.streaming.get(memberId) ?? '',
      pending_permissions: [],
    });
  }

  // 한 사람이 모든 상태를 차례로 도는 한 바퀴. 끝나면 다시 시작한다.
  cycle(index) {
    let t = 0;
    const step = (seconds, fn) => {
      this.after(t, fn);
      t += seconds;
    };
    let read = null;
    let bash = null;
    step(4, () => this.setStatus(index, { state: 'offline' }));
    step(1.5, () => {
      this.addItem(index, { kind: 'user_text', text: '이거 좀 봐 줄래?' });
      this.setStatus(index, { state: 'starting' });
    });
    step(4, () => this.setStatus(index, { state: 'thinking' }));
    step(6, () => this.respond(index, 5.5));
    step(6.5, () => {
      read = this.toolCall(index, 'Read', READS[index % READS.length]);
    });
    step(4, () => {
      if (read) this.finishTool(read);
      this.setStatus(index, { state: 'thinking' });
    });
    step(6, () => {
      bash = this.toolCall(index, 'Bash', BASHES[index % BASHES.length]);
    });
    step(4, () => this.setStatus(index, { state: 'waiting_permission' }));
    step(3, () => this.setStatus(index, { state: 'using_tool', tool: 'Bash' }));
    step(5, () => {
      if (bash) this.finishTool(bash);
      this.respond(index, 4.5, ANSWERS[(index + 1) % ANSWERS.length]);
    });
    step(7, () => {
      this.finishTurn(index);
      this.setStatus(index, { state: 'idle' });
    });
    step(3, () => {
      this.addItem(index, { kind: 'user_text', text: '한 번 더 돌려 봐.' });
      this.setStatus(index, { state: 'thinking' });
    });
    step(5, () => {
      this.addItem(index, { kind: 'notice', level: 'error', text: FAILS[index % FAILS.length] });
      this.finishTurn(index, { outcome: 'error', message: FAILS[index % FAILS.length] });
      this.setStatus(index, { state: 'failed', message: FAILS[index % FAILS.length] });
    });
    step(0, () => this.cycle(index));
  }

  start() {
    // MOCK_NOTICES=1: 알림 모양 확인용(tools/notice-check.mjs). 실제 데몬이 보내는 글 그대로다.
    if (ENV.MOCK_NOTICES) this.after(1, () => NOTICE_SAMPLES.forEach(([level, text]) => this.addItem(0, { kind: 'notice', level, text })));
    const all = (status) => this.members.forEach((_, i) => this.status.set(this.members[i].id, status));
    switch (this.scenario) {
      case 'solo':
      case 'rest':
        all({ state: 'offline' });
        this.hello();
        break;
      case 'idle':
        all({ state: 'idle' });
        this.hello();
        break;
      case 'later-busy':
        // 맨 앞이 아닌 세션만 일한다. 처음 열 때 그 세션 대화를 잡는지 보는 장면.
        all({ state: 'idle' });
        this.status.set(this.members[2 % this.members.length].id, { state: 'thinking' });
        this.hello();
        break;
      case 'handoff': {
        // 첫 사람이 마지막 사람에게 일을 넘기고, 조금 뒤 결과가 돌아온다. 걸어가는 모습 확인용.
        all({ state: 'idle' });
        this.hello();
        const last = this.members.length - 1;
        const [lead, worker] = [this.members[0].id, this.members[last].id];
        const loop = () => {
          const note = { kind: 'handoff', task_id: 1, from: lead, to: worker, text: '이것 좀 찾아 줘', result: false };
          this.addItem(0, note);
          this.addItem(last, note);
          this.after(1.5, () => this.setStatus(last, { state: 'thinking' }));
          this.after(7, () => {
            this.setStatus(last, { state: 'idle' });
            this.addItem(0, { kind: 'handoff', task_id: 1, from: worker, to: lead, text: '찾았어!', result: true });
          });
          this.after(16, loop);
        };
        this.after(2, loop);
        break;
      }
      case 'work': {
        all({ state: 'idle' });
        this.status.set(this.members[0].id, { state: 'responding' });
        this.status.set(this.members[2 % this.members.length].id, { state: 'thinking' });
        this.hello();
        const loopAnswer = () => {
          this.respond(0, 6);
          this.after(8.5, () => this.finishTurn(0));
          this.after(9, loopAnswer);
        };
        loopAnswer();
        this.toolCall(1, 'Read', READS[1]);
        this.toolCall(3, 'Bash', BASHES[3]);
        break;
      }
      case 'walk': {
        all({ state: 'idle' });
        this.hello();
        // 엇갈린 박자로 「한가함 → 일하러 감 → 한가함」을 되풀이한다.
        const loop = (index) => {
          if (index % 2) this.toolCall(index, 'Read', READS[index % READS.length]);
          else this.setStatus(index, { state: 'thinking' });
          this.after(3.6, () => this.setStatus(index, { state: 'idle' }));
          this.after(7.2, () => loop(index));
        };
        this.members.forEach((_, index) => this.after(0.3 + index * 1.7, () => loop(index)));
        break;
      }
      case 'onewalk': {
        all({ state: 'offline' });
        this.status.set('dad', { state: 'idle' });
        this.hello();
        const loop = () => {
          this.setStatus(0, { state: 'thinking' });
          this.after(3.4, () => this.setStatus(0, { state: 'idle' }));
          this.after(6.8, loop);
        };
        this.after(0.3, loop);
        break;
      }
      case 'chatty': {
        // 네 명이 나란히 앉아 동시에 길게 말한다(말풍선 겹침 확인용).
        all({ state: 'responding' });
        this.hello();
        const loop = (index) => {
          this.respond(index, 5, ANSWERS[index % ANSWERS.length]);
          this.after(7.5, () => this.finishTurn(index));
          this.after(8, () => loop(index));
        };
        MEMBERS.forEach((_, index) => loop(index));
        break;
      }
      case 'arrive': {
        // 세 명이 방에 있고, 네 번째가 출입문으로 들어왔다가 잠시 뒤 사라지기를 되풀이한다(문 여닫기 확인용).
        all({ state: 'idle' });
        const last = this.members.length - 1;
        const helloWithout = () =>
          this.send({ type: 'hello', protocol: 14, members: this.members.slice(0, last).map((m) => memberJson(m, this.status.get(m.id))), rate_limit: null, models: [] });
        helloWithout();
        const loop = () => {
          this.after(3, () => this.setStatus(last, { state: 'thinking' }));
          this.after(14, helloWithout);
          this.after(16, loop);
        };
        loop();
        break;
      }
      case 'mixed':
        this.status.set('dad', { state: 'waiting_permission' });
        this.status.set('mom', { state: 'failed', message: FAILS[0] });
        this.status.set('hyung', { state: 'idle' });
        this.status.set('maknae', { state: 'offline' });
        this.hello();
        break;
      case 'alarm': {
        all({ state: 'idle' });
        this.status.set('maknae', { state: 'offline' });
        this.hello();
        this.after(1.0, () => this.respond(0, 30));
        // 책상으로 걸어가다가 중간에 걸린다.
        this.after(1.0, () => this.setStatus(1, { state: 'thinking' }));
        this.after(3.1, () => this.setStatus(1, { state: 'failed', message: FAILS[1] }));
        this.after(1.0, () => this.toolCall(2, 'Bash', BASHES[2]));
        this.after(2.7, () => this.setStatus(2, { state: 'waiting_permission' }));
        break;
      }
      default:
        this.hello();
        // 시간차를 두어 네 가지 행동이 동시에 보이게 한다.
        this.members.forEach((_, index) => this.after(index * 0.2, () => this.skewedCycle(index)));
    }
  }

  // 사람마다 한 바퀴의 다른 지점에서 시작한다.
  skewedCycle(index) {
    const offsets = [0, 15, 30, 44];
    const offset = offsets[index % offsets.length];
    if (offset === 0) {
      this.cycle(index);
      return;
    }
    // 앞부분을 건너뛰는 대신, 한가한 상태로 기다렸다가 제 박자에 합류한다.
    const waits = [0, 9, 17, 25];
    this.setStatus(index, { state: index % 2 ? 'idle' : 'offline' });
    this.after(waits[index % waits.length], () => this.cycle(index));
  }
}

// 접속 하나에 장면 하나. socket 은 readyState(1 이면 열림)와 send(text) 만 있으면 된다.
// 돌려주는 message(text) 에 화면이 보낸 글을, close() 에 끊김을 알린다.
export function attach(socket, scenario = 'cycle') {
  const session = new Session(socket, scenario);
  const message = (data) => {
    let msg;
    try {
      msg = JSON.parse(String(data));
    } catch {
      session.send({ type: 'error', message: 'JSON 이 아닙니다' });
      return;
    }
    if (msg.type === 'list_engines') {
      // 「AI 연결」·처음 안내 시험용. MOCK_CLAUDE=out 이면 Claude 가 로그인 안 된 셈 친다.
      const out = ENV.MOCK_CLAUDE === 'out';
      const engine = (id, name, vendor, supported, logged_in) => ({
        id, name, vendor, supported, path: `/usr/local/bin/${id}`, version: '1.0.0', latest: '1.0.0', outdated: false, logged_in,
        login_method: logged_in ? '구독' : null, install: `npm i -g ${id}`, login: `${id} login`, problem: null,
      });
      session.send({
        type: 'engines',
        engines: [engine('claude', 'Claude Code', 'Anthropic', true, !out), engine('codex', 'Codex CLI', 'OpenAI', true, false)],
      });
    } else if (msg.type === 'list_dirs') {
      // 설정 창 작업 폴더 고르기 시험용 가짜 폴더 나무. 모르는 폴더는 src·docs·tests 를 가진 셈 친다.
      const home = '/Users/me';
      const tree = {
        '/': ['Users', 'Applications'],
        '/Users': ['me'],
        [home]: ['Desktop', 'Documents', 'Downloads', 'projects', 'workspace_side'],
        [`${home}/projects`]: ['blog', 'dashboard', 'godambi', 'side-app'],
        [`${home}/workspace_side`]: ['godambi', 'godambi-work', 'logs', 'reports'],
      };
      const path = !msg.path || msg.path === '~' ? home : String(msg.path).replace(/^~\//, `${home}/`).replace(/\/+$/, '') || '/';
      const parent = path === '/' ? null : path.slice(0, path.lastIndexOf('/')) || '/';
      const absolute = path.startsWith('/');
      session.send({
        type: 'dirs', path, parent, home,
        dirs: absolute ? (tree[path] ?? ['docs', 'src', 'tests']) : [],
        problem: absolute ? null : '절대 경로가 아니에요',
      });
    } else if (msg.type === 'get_remote') {
      // 「다른 기기에서 쓰기」 시험용: 원격 접속이 켜진 셈 친다.
      session.send({
        type: 'remote',
        info: {
          installed: true, version: '1.90.0', logged_in: true, state: 'Running', host: 'macmini.tail1234.ts.net',
          url: 'https://macmini.tail1234.ts.net:9444', allowed: true, peers: [],
          install_url: 'https://tailscale.com/download', problem: null,
        },
      });
    } else if (msg.type === 'list_push_devices') session.send(session.pushDevices());
    else if (msg.type === 'remove_push_device') {
      session.phones = session.phones.filter((d) => d.id !== msg.id);
      session.send(session.pushDevices());
    } else if (msg.type === 'test_push_device') {
      // 중계기가 없으면 데몬처럼 오류로 답한다. 있으면 성공은 따로 답하지 않는다.
      if (!session.phones.some((d) => d.id === msg.id)) session.send({ type: 'error', message: '그런 기기가 없어요' });
    } else if (msg.type === 'get_history') session.history(msg.member_id, Number(msg.limit) || 50);
    else if (msg.type === 'remove_member') {
      // 세션 지우기: 목록에서 빼고 새 목록을 보낸다. 마지막 하나는 지우지 않는다(데몬과 같게).
      const at = session.members.findIndex((m) => m.id === msg.member_id);
      if (at < 0 || session.members.length <= 1) session.send({ type: 'error', message: '지울 수 없는 세션입니다' });
      else {
        session.members.splice(at, 1);
        setTimeout(() => session.hello(), 150);
      }
    }
    else if (msg.type === 'merge') {
      // 합치기: 미리 묻기에는 막는 것 없음으로 답하고, 확정하면 목록에서 빼고 30분 되돌리기 기록을 둔다(데몬과 같게).
      const at = session.members.findIndex((m) => m.id === msg.from);
      const into = session.members.find((m) => m.id === msg.into);
      if (at < 0 || !into || msg.from === msg.into) session.send({ type: 'error', message: '합칠 수 없는 세션입니다' });
      else if (!msg.confirm) session.send({ type: 'merge_plan', from: msg.from, into: msg.into, same_topic: false, requests: 2, blocked: null });
      else {
        const [gone] = session.members.splice(at, 1);
        const until_ms = Date.now() + 30 * 60_000;
        session.merged = [...(session.merged ?? []).filter((u) => u.from !== gone.id), { from: gone.id, into: into.id, name: gone.name, until_ms, member: gone, at }];
        session.addItem(session.members.indexOf(into), { kind: 'notice', level: 'info', text: `「${gone.name}」 을 이 세션으로 합쳤어요. 받은 일과 마지막 보고는 다음 일을 시킬 때 함께 넘겨요.` });
        session.hello();
        session.send({ type: 'merged', from: gone.id, into: into.id, name: gone.name, undo_until_ms: until_ms });
      }
    }
    else if (msg.type === 'unmerge') {
      // 합치기 되돌리기: 원래 자리에 다시 넣는다.
      const record = (session.merged ?? []).find((u) => u.from === msg.from && u.until_ms > Date.now());
      if (!record) session.send({ type: 'error', message: '되돌릴 합치기 기록이 없어요' });
      else {
        session.merged = session.merged.filter((u) => u !== record);
        session.members.splice(Math.min(record.at, session.members.length), 0, record.member);
        const into = session.members.findIndex((m) => m.id === record.into);
        if (into >= 0) session.addItem(into, { kind: 'notice', level: 'info', text: `「${record.name}」 합치기를 되돌렸어요. 그 세션이 다시 열렸어요.` });
        session.hello();
        session.send({ type: 'unmerged', from: record.from, into: record.into, name: record.name });
      }
    }
    else if (msg.type === 'list_memories') {
      // 기억 서랍: 구성원마다 주제 서랍 하나 + 모두가 같이 읽는 공용 층(「시키기」 연출의 서랍 이름표가 쓴다).
      const drawers = [
        ['server', '서버 장애', ['dad']],
        ['web', '화면 고치기', ['mom']],
        ['infra', '배포 정리', ['hyung']],
        ['docs', '설명서', ['maknae']],
        ['money', '가계부', []],
        ['trip', '여행 계획', []],
      ];
      session.send({
        type: 'memories',
        folders: [
          { key: 'shared', cwd: 'D:/work/shared', members: [], notes: [], name: '공용', layer: true },
          ...drawers.map(([key, name, members]) => ({ key, cwd: `D:/work/${key}`, members, notes: [], name })),
        ],
      });
    }
    else if (msg.type === 'send_message') {
      // 보낸 말을 받아 한 턴 일한 셈 친다. 기억 정리 운동 글이면 기억을 읽고 결과 숨은 줄을 남긴다.
      // MOCK_TURN(초)로 턴 길이를 바꾼다(기본 12초).
      const index = session.members.findIndex((m) => m.id === msg.member_id);
      if (index < 0) return;
      const secs = Number(ENV.MOCK_TURN ?? 12);
      const workout = String(msg.text ?? '').includes('기억 정리 운동');
      session.addItem(index, { kind: 'user_text', text: String(msg.text ?? '') });
      session.setStatus(index, { state: 'thinking' });
      let read = null;
      session.after(secs * 0.25, () => {
        read = session.toolCall(index, 'Read', 'memory/MEMORY.md');
      });
      session.after(secs * 0.6, () => {
        if (read) session.finishTool(read);
        const answer = workout ? '합침: 수영장 기억 둘을 하나로\n치움: 끝난 rc5 기억\n<!-- nh-workout: 기억 9→7개 · 합침 1 · 치움 1 -->' : '네, 했어요.';
        session.respond(index, secs * 0.3, answer);
      });
      session.after(secs, () => {
        session.finishTurn(index);
        session.setStatus(index, { state: 'idle' });
      });
    }
    else if (msg.type === 'route') {
      // 「시키기」: 말에 「애매」 가 들어 있으면 분류기가 정하지 못한 셈 치고 앞 두 세션을 후보로 묻는다.
      const text = String(msg.text ?? '');
      const [a, b] = session.members;
      setTimeout(() => {
        if (!msg.target && text.includes('애매') && b) {
          session.send({
            type: 'route_ask',
            text,
            choices: [
              { member_id: a.id, name: a.name, why: `${a.role} — 최근 비슷한 일` },
              { member_id: b.id, name: b.name, why: `${b.role} 쪽 연장일 수도` },
            ],
          });
          return;
        }
        let to = session.members.find((m) => m.id === msg.target) ?? (text.includes('펭귄') && b ? b : a);
        // 말에 「새로」 가 들어 있으면 분류기가 새 세션을 만든 셈 친다(목록에 새 세션을 더해 보내고 그리로 보낸다).
        const created = msg.target === 'new' || (!msg.target && text.includes('새로'));
        if (created) {
          to = { ...a, id: `new-${Date.now().toString(36)}`, name: '새 세션' };
          // 목록은 접속마다 따로 둔다(다른 접속·다음 시험에 새 세션이 남지 않게).
          if (session.members === MEMBERS) session.members = [...MEMBERS];
          session.members.push(to);
          session.items.set(to.id, []);
          session.streaming.set(to.id, '');
          session.status.set(to.id, { state: 'offline' });
          session.hello();
        }
        // 시킬 모델을 직접 골랐으면 데몬처럼 띠 글에 적는다(모델 고르기 시험용).
        const how = (msg.target ? '직접 고름' : '분류기') + (msg.model ? ` · 모델 직접 고름(${msg.model.model})` : '');
        session.send({ type: 'routed', member_id: to.id, name: created ? '새 세션' : to.name, created, how, text });
      }, text.includes('천천히') ? 3500 : 400); // 「천천히」 가 들어 있으면 분류가 오래 걸리는 셈 친다(연출 시험용).
    } else if (msg.type === 'upload_file') {
      // 올린 파일: 저장하지 않고 받은 파일 폴더에 둔 셈 치고 경로만 돌려준다(그림은 시험이 /inbox/ 요청을 가로채 내준다).
      const day = new Date().toISOString().slice(0, 10);
      const name = String(msg.name ?? 'file').replace(/[\\/]/g, '_');
      setTimeout(() => session.send({ type: 'file_saved', path: `C:/mock/inbox/${day}/${Date.now() % 100000}_${name}` }), 50);
    } else if (!ENV.MOCK_QUIET) session.send({ type: 'error', message: `가짜 데몬은 ${msg.type} 을(를) 처리하지 않습니다` });
    // MOCK_QUIET: 둘러보기(데모)에서는 모르는 부탁을 조용히 넘긴다(보는 사람에게 개발용 오류를 띄우지 않게).
  };
  session.start();
  return { message, close: () => session.close() };
}
