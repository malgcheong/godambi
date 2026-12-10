// 구성원 상태를 방 안의 자리, 움직임, 동작, 말풍선으로 바꾸는 시뮬레이션.
// 규칙은 픽셀 세계(crates/nh-app/src/world/sim.rs)와 같다. 그림은 모른다.

import type { NavGrid, Point } from './path';
import type { MemberStatus } from './proto';
import type { Seat, Spot } from './room';
import type { PlacesDef, SpotKind } from './scene-data';
import type { ActorInput, WorkoutNote } from './store';

// 걷는 속도(초당 거리).
export const WALK_SPEED = 1.9;
// 목적지가 바뀐 뒤 이만큼 그대로여야 움직이기 시작한다.
export const RETARGET_DEBOUNCE_SECS = 0.5;
// 일하는 중에 옮겨진 구성원이 놓인 곳에서 두리번거리다 자기 자리로 돌아가기까지의 시간(초).
export const PLACED_WORK_SECS = 1.6;
// 말풍선에 넣는 글자 수 상한.
export const BUBBLE_MAX_CHARS = 28;

// 책장으로 가서 읽는 툴.
const READING_TOOLS = ['Read', 'Grep', 'Glob', 'WebFetch', 'WebSearch'];
// 다른 사람에게 다녀올 때: 상대와 떨어져 서는 거리, 서 있는 시간, 포기하기까지의 시간.
const ERRAND_GAP = 0.75;
const ERRAND_STAY_SECS = 1.6;
const ERRAND_MAX_SECS = 14;

// 'wait' 는 턴은 끝났는데 뒤에서 작업이 도는 동안의 모습이다: 일손을 놓고, 머리 위에서 도는 표시를 눈으로 따라간다.
export type Pose = 'sleep' | 'idle' | 'think' | 'wait' | 'type' | 'read' | 'alert' | 'down';
// 'cook' 과 'phone' 은 자리가 정해 주는 동작이다(부엌에서 일하기, 소파에서 일하기).
// 'watch', 'chat', 'stretch', 'play' 는 쉬는 자리에서 돌아가며 하는 일이다(restActivity).
// 'slide', 'loaf', 'honey', 'clam' 은 동물마다 하나씩 있는 쉬는 시간의 고유 활동이다(펭귄 배 미끄럼,
// 고양이 식빵 자세, 곰 꿀 먹기, 수달 조개 두드리기). 일하는 중에는 하지 않는다(상태를 잘못 읽지 않게).
export type Signature = 'slide' | 'loaf' | 'honey' | 'clam';
// 'swim' 은 레인 자리가 정해 주는 동작이다(수영장에서 일하기). 화면에 내보낼 때는 바퀴마다 영법을 바꿔
// 'swimFree'(자유형), 'swimBreast'(평영), 'swimBack'(배영), 'swimFly'(접영) 가운데 하나가 된다.
export type Stroke = 'swimFree' | 'swimBreast' | 'swimBack' | 'swimFly';
// 출발대 레인에서는 'swimStart'(출발대에 올라 웅크렸다가 뛰어들기)로 시작하고,
// 출발 연습을 하는 구성원은 'swimOut'(벽을 짚고 물 밖으로 올라서기)으로 나와 다시 출발대로 간다.
// 뛰어든 뒤에는 'swimGlide'(잠영: 팔을 모아 뻗고 물속으로 미끄러지다 떠오른다)를 거쳐 헤엄으로 넘어간다.
export type SwimMove = 'swimStart' | 'swimGlide' | 'swimOut';
// 운동 맵의 일하는 동작: 볼더링 벽 오르기('climb' 직벽, 'climbSlab' 슬랩, 'climbOver' 오버행, 'climbRoof' 루프),
// 'hang'(행보드 매달리기), 헬스장의 'deadlift'(바벨), 'run'(러닝머신), 'punch'(샌드백), 'curl'(덤벨컬), 'incline'(인클라인 덤벨 프레스). 자리가 정해 준다.
export type Exercise = 'climb' | 'climbSlab' | 'climbOver' | 'climbRoof' | 'hang' | 'deadlift' | 'run' | 'punch' | 'curl' | 'incline';
export type Animation = Pose | 'walk' | 'cook' | 'phone' | 'watch' | 'chat' | 'stretch' | 'play' | 'swim' | Stroke | SwimMove | Exercise | Signature;
const STROKES: Stroke[] = ['swimFree', 'swimBreast', 'swimBack', 'swimFly'];
// 개인혼영(IM) 순서: 접영 → 배영 → 평영 → 자유형. 한 번 끝까지 갈 때마다 다음 영법으로 넘어간다.
const IM: Stroke[] = ['swimFly', 'swimBack', 'swimBreast', 'swimFree'];
// 헤엄치는 빠르기(초당 거리).
const SWIM_SPEED = 0.85;
// 출발(swimStart)의 때(초, 시작부터 잰 누적): 출발대에 올라서기 → 웅크려 「준비」 → 뛰어 날아 물에 닿기.
// ghost.ts·model.ts 의 swimStart 자세가 같은 때를 쓴다.
export const START_AT = { up: 0.55, set: 2.4, fly: 3.0 };
// 잠영(swimGlide): 물에 든 뒤 secs 동안 물속으로 간다. 뛰어든 기세로 헤엄의 boost 배 빠르기에서 시작해
// 헤엄 빠르기까지 줄어들고, rise(비율)부터 떠올라 끝에서 물 위로 나오며 첫 젓기를 시작한다(브레이크아웃).
// ghost.ts·model.ts 의 swimGlide 자세가 같은 때를 쓴다.
export const GLIDE = { secs: 1.8, boost: 2.1, rise: 0.58 };
// 잠영을 시작한 뒤 s 초 동안 간 거리.
const glideDist = (s: number, speed: number): number => {
  const u = Math.min(s, GLIDE.secs);
  return speed * (GLIDE.boost * u - ((GLIDE.boost - 1) * u * u) / (2 * GLIDE.secs));
};
// 웅크릴 때 출발대 앞끝으로 내딛는 거리.
const SET_STEP = 0.08;
// 출발대 윗면 높이(furniture-pool.ts 의 출발대).
export const BLOCK_TOP = 0.375;
// 물에서 올라서는 데(swimOut) 걸리는 때. 앞 40% 동안 벽으로 다가가 짚고, 나머지 동안 올라선다.
export const OUT_SECS = 1.3;
// 출발 연습: 뛰어들어 헤엄쳐 나가는 거리(레인 시작점에서), 나와서 걷는 빠르기, 출발대 뒤에서 숨 고르는 때.
const DRILL_SWIM = 3.9;
const DRILL_WALK = 1.1;
const DRILL_REST = 1.6;
// 자리에서 내려와 바닥에서 하는 활동(앉은 자리를 비운다).
const OFF_SEAT: ReadonlySet<Animation> = new Set<Animation>(['slide']);
// 배 미끄럼에 필요한 빈 바닥 길이: 엎드린 몸(약 0.8)과 미끄러져 나가는 거리(character.ts 의 0.45).
const SLIDE_ROOM = 1.3;

// 쉬는 동안 하는 일 하나의 길이(초). 사람마다 엇갈리게 시작한다.
const REST_SEGMENT_SECS = 42;
// 하던 일을 바꿀 때 기지개를 켜는 시간.
const STRETCH_SECS = 3.2;
// 어른(소파)과 아이(바닥)가 쉴 때 하는 일. 같은 것이 여러 번 들어 있으면 그만큼 자주 한다.
const ADULT_REST: Animation[] = ['sleep', 'watch', 'phone', 'sleep', 'chat', 'read', 'watch', 'phone'];
const KID_REST: Animation[] = ['play', 'watch', 'sleep', 'chat', 'play', 'read', 'watch', 'play'];
// 밤에는 거의 존다(어른은 가끔 휴대폰이나 TV, 아이는 계속 잔다).
const ADULT_NIGHT: Animation[] = ['sleep', 'sleep', 'sleep', 'phone', 'sleep', 'watch'];
const KID_NIGHT: Animation[] = ['sleep'];
let restNight = false;
// 방이 밤인지 알려 준다(main 이 낮밤을 바꿀 때 부른다).
export function setRestNight(night: boolean): void {
  restNight = night;
}

// 확인용: 주소에 `?rest=play` 처럼 주면 쉬는 식구가 모두 그 일만 한다. `?rest=own` 이면 저마다 고유 활동만 한다.
let restOverride: Animation | 'own' | null = null;
export function setRestOverride(animation: Animation | 'own' | null): void {
  restOverride = animation;
}
// 고유 활동은 쉬는 일 열 번에 두 번꼴로 끼운다. 고양이 식빵은 밤에도 한다.
const SIGNATURE_SHARE = 2;
const NIGHT_SIGNATURES: ReadonlySet<Signature> = new Set<Signature>(['loaf']);

// 정수 두 개를 섞어 고르게 흩어진 수로(같은 입력이면 같은 수).
function mixHash(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return h >>> 0;
}

// 쉬는 자리에 앉은(꺼져 있는) 식구가 지금 하는 일. 일정 시간마다 바꾸고, 바꿀 때 가끔 기지개를 켠다.
export function restActivity(index: number, now: number, kid: boolean, own: Signature | null = null): Animation {
  if (restOverride === 'own') return own ?? 'sleep';
  if (restOverride) return restOverride;
  let list = restNight ? (kid ? KID_NIGHT : ADULT_NIGHT) : kid ? KID_REST : ADULT_REST;
  if (own && (!restNight || NIGHT_SIGNATURES.has(own))) {
    // 낮에는 여덟 칸 목록에 둘을 더하고(열에 둘), 밤에는 하나를 더한다.
    const extra = restNight ? 1 : SIGNATURE_SHARE;
    list = [...list, ...Array.from({ length: extra }, () => own)];
  }
  const t = now + index * 17.3;
  const segment = Math.floor(t / REST_SEGMENT_SECS);
  const pick = (k: number): Animation => list[mixHash(k, index) % list.length];
  const current = pick(segment);
  const into = t - segment * REST_SEGMENT_SECS;
  if (into < STRETCH_SECS && pick(segment - 1) !== current && current !== 'sleep' && mixHash(segment, index + 99) % 3 !== 0) {
    return 'stretch';
  }
  return current;
}
export type BubbleTone = 'normal' | 'alert' | 'done' | 'error';

export interface Bubble {
  text: string;
  tone: BubbleTone;
  // 어떤 모양으로 그릴지: 점 셋, 잠, 툴, 보통 글, 도는 고리가 붙은 글(뒤에서 작업이 도는 중).
  style: 'dots' | 'sleep' | 'tool' | 'text' | 'spin';
  // 툴 말풍선이면 툴 이름(나머지 글과 따로 꾸민다).
  tool?: string;
}

// 그릴 때 필요한 한 명의 모습.
export interface ActorView {
  id: string;
  name: string;
  // 구성원 순서. 생김새와 자리 번호를 고를 때 쓴다.
  index: number;
  x: number;
  z: number;
  facing: number;
  animation: Animation;
  // 지금 앉아 있어야 할 자리(자리에 도착해 있을 때만).
  seat: Seat | null;
  // 자기 책상에 앉아 있는가(화면을 켤지 정한다).
  atDesk: boolean;
  // 앉은 자리에 딸린 화면의 번호. 없으면 null.
  screen: number | null;
  // 쉬는 자리에 자리 잡고 깨어 있는가(TV 를 켤지 정한다).
  lounging: boolean;
  bubble: Bubble | null;
}

type Intent = { go: SpotKind; pose: Pose } | { hold: Pose };

// 운동 맵에서 기구(물·출발대·암벽 포함)에 내려놓으면 그 세션이 자기 기억을 정리한다(기억 정리 운동).
// 정리하는 동안은 그 기구에서 운동한다. 일이 금방 끝나도 이만큼(초)은 운동하고 내려온다.
export const WORKOUT_MIN_SECS = 25;
// 내려놓은 지 이만큼(초)이 지나도 세션이 일을 시작하지 않으면(보내기 실패 등) 그만둔다.
const WORKOUT_START_SECS = 20;
// 기구 자리에서 이만큼 안에 놓아야 그 기구에 넣은 것으로 친다(레인은 물길 전체에서 잰다).
const WORKOUT_REACH = 1.15;
// 운동이 끝나고 결과 한마디를 띄워 두는 시간(초), 받지 못한다고 말하는 시간(초).
const WORKOUT_SAY_SECS = 14;
const REFUSE_SAY_SECS = 3.5;
// 결과 한마디의 글자 수 상한(보통 말풍선보다 조금 길게).
const WORKOUT_SAY_CHARS = 40;

// 기억 정리 운동 중인 구성원의 기록.
interface Workout {
  since: number;
  // 세션이 실제로 일하기 시작한 것을 봤는가.
  busySeen: boolean;
  // 시작할 때 이미 있던 결과 한마디의 대화 항목 번호(같으면 새 결과가 아니다).
  noteBefore: number;
}

// 일하는 상태인가(기억 정리 운동을 받지 않는다).
function busyState(status: MemberStatus): boolean {
  return status.state !== 'idle' && status.state !== 'offline';
}

function intentOf(status: MemberStatus): Intent {
  switch (status.state) {
    case 'offline':
      return { go: 'rest', pose: 'sleep' };
    case 'idle':
      return { go: 'lounge', pose: 'idle' };
    case 'starting':
    case 'thinking':
      return { go: 'desk', pose: 'think' };
    case 'background':
      return { go: 'desk', pose: 'wait' };
    case 'responding':
      return { go: 'desk', pose: 'type' };
    case 'using_tool':
      return READING_TOOLS.includes(status.tool) ? { go: 'shelf', pose: 'read' } : { go: 'desk', pose: 'type' };
    case 'waiting_permission':
      return { hold: 'alert' };
    case 'failed':
      return { hold: 'down' };
  }
}

// 확정됐거나 후보인 목적지.
interface Goal {
  kind: SpotKind;
  slot: number;
  x: number;
  z: number;
  facing: number;
  seat: Seat | null;
  act?: Spot['act'];
  screen?: number | null;
  // 헤엄쳐 오가는 거리(레인). 아니면 0.
  lap?: number;
  // 출발대에서 뛰어들어 시작하는 레인이면 그 모양.
  start?: Spot['start'];
  // 자리 배정표로 정한 자리라면 일하는 곳인지 쉬는 곳인지.
  role?: 'work' | 'rest';
  // 사용자가 집어서 내려놓은 곳(원래 자리 대신 여기 서 있는다).
  placed?: boolean;
}

function goalOf(spot: Spot, role?: 'work' | 'rest'): Goal {
  return { kind: spot.kind, slot: spot.slot, x: spot.x, z: spot.z, facing: spot.facing, seat: spot.seat, act: spot.act, screen: spot.screen, lap: spot.lap, start: spot.start, role };
}

function sameGoal(a: Goal, b: Goal): boolean {
  return a.kind === b.kind && a.slot === b.slot;
}

interface Actor {
  id: string;
  name: string;
  index: number;
  status: MemberStatus;
  streamLine: string;
  toolSummary: string;
  bubbles: Record<string, string>;
  // 끝낸 일을 사용자가 아직 보지 않았으면 그것을 처음 본 시각. 봤으면 null.
  unreadSince: number | null;
  x: number;
  z: number;
  facing: number;
  goal: Goal;
  // 바꾸려는 목적지와 그것을 처음 본 시각.
  pending: { goal: Goal; since: number } | null;
  // 남은 경유점.
  route: Point[];
  animation: Animation;
  // 다른 사람에게 다녀오는 중이면 그 내용.
  errand: { say: string; startedAt: number; arrivedAt: number | null } | null;
  // 쉬는 자리에서 지금 하는 일(꺼져 있을 때만).
  rest: Animation | null;
  // 배 미끄럼을 하는 방향(가구가 없는 쪽). 미끄럼 중이 아니면 null.
  slideFacing: number | null;
  // 레인을 헤엄쳐 오가기 시작한 시각. 헤엄치는 중이 아니면 null.
  lapSince: number | null;
  // 사용자가 내려놓은 자리. 같은 목적지(종류·번호)인 동안은 원래 자리 대신 여기로 간다.
  // 상태가 바뀌어 다른 곳으로 가야 하면 잊는다.
  placed: Goal | null;
  // 내려놓인 시각(시뮬레이션 시간).
  placedAt: number;
  // 기억 정리 운동 중이면 그 기록.
  workout: Workout | null;
  // 잠깐 띄우는 한마디(운동 결과, 받지 못하는 까닭)와 내릴 시각.
  say: { text: string; until: number } | null;
  // 세션이 남긴 가장 최근 운동 결과 한마디.
  workoutNote: WorkoutNote | null;
}

// 이 구성원이 지금 가려는 곳과 자세. 기억 정리 운동 중이면 상태와 상관없이 기구에서 운동한다
// (멈춤 상태는 그대로 멈춘다. 읽기 툴을 써도 책장으로 가지 않는다).
function intentFor(actor: Actor): Intent {
  const intent = intentOf(actor.status);
  if (!actor.workout || 'hold' in intent) return intent;
  return { go: 'desk', pose: intent.go === 'desk' || intent.go === 'shelf' ? intent.pose : 'type' };
}

// 확인용: 주소에 `?stroke=swimBack` 처럼 주면 모두 그 영법으로만 헤엄친다.
let strokeOverride: Stroke | null = null;
export function setStrokeOverride(stroke: string | null): void {
  strokeOverride = STROKES.find((s) => s === stroke) ?? null;
}

// 레인을 오가는 중인 구성원의 지금 자리, 몸 방향, 동작. 한 번 끝까지 갈 때마다 개인혼영 순서로 영법을 바꾼다.
// 출발대 레인이면 먼저 출발대에서 뛰어든다. 출발 연습 레인이면 뛰어들어 조금 헤엄쳤다가 돌아와
// 물 밖으로 올라서고, 출발대 뒤로 걸어가 숨을 고른 뒤 다시 출발하기를 되풀이한다.
function lapState(actor: Actor, now: number): { x: number; z: number; facing: number; stroke: Animation } | null {
  const goal = actor.goal;
  const lap = goal.lap ?? 0;
  if (actor.lapSince === null || lap <= 0) return null;
  const dir = goal.facing;
  // 자리 기준 [side, fwd] 를 방 좌표로.
  const at = (side: number, fwd: number): { x: number; z: number } => ({
    x: goal.x + Math.cos(dir) * side + Math.sin(dir) * fwd,
    z: goal.z - Math.sin(dir) * side + Math.cos(dir) * fwd,
  });
  // 저마다 빠르기가 조금씩 달라, 같이 출발해도 곧 흩어진다.
  const speed = SWIM_SPEED * (0.86 + 0.07 * ((actor.index * 3) % 5));
  // 시작점에서 along 만큼(왕복을 펼친 거리) 헤엄쳐 간 모습.
  const swimAt = (origin: { x: number; z: number }, travelled: number) => {
    const count = Math.floor(travelled / lap);
    const into = travelled - count * lap;
    const out = count % 2 === 0;
    const along = out ? into : lap - into;
    const heading = out ? dir : dir + Math.PI;
    const stroke = strokeOverride ?? IM[count % IM.length];
    // 배영은 누워서 머리 쪽으로 간다: 몸을 반대로 돌린다. 뒤로 누운 몸은 뿌리에서 가는 쪽으로 뻗어 있어
    // 엎드린 영법과 같은 물길을 차지한다(자리를 옮기면 레인 끝에서 머리가 벽 밖으로 나간다).
    const facing = stroke === 'swimBack' ? heading + Math.PI : heading;
    return { x: origin.x + Math.sin(dir) * along, z: origin.z + Math.cos(dir) * along, facing, stroke };
  };
  const t = now - actor.lapSince;
  const start = goal.start;
  if (!start) return swimAt({ x: goal.x, z: goal.z }, t * speed);

  const origin = at(start.origin[0], start.origin[1]);
  // 물에 들어간 곳은 레인 시작점보다 조금 앞이다.
  const entered = start.entry - start.origin[1];
  // 물에 든 뒤 잠영으로 간 거리만큼은 헤엄치지 않는다.
  const glided = glideDist(GLIDE.secs, speed);
  const outSwim = Math.max(0, DRILL_SWIM - entered - glided) / speed;
  const backSwim = DRILL_SWIM / speed;
  const [outSide, outFwd] = start.out;
  const walk = [Math.abs(outFwd), Math.abs(outSide)];
  const walkSecs = (walk[0] + walk[1]) / DRILL_WALK;
  const cycle = START_AT.fly + GLIDE.secs + outSwim + backSwim + OUT_SECS + walkSecs + DRILL_REST;
  let c = start.drill ? t % cycle : t;
  if (c < START_AT.fly) {
    const ease = (u: number): number => u * u * (3 - 2 * u);
    let fwd: number;
    let side = 0;
    if (c < START_AT.up) fwd = start.block * ease(c / START_AT.up);
    else if (c < START_AT.set) fwd = start.block + SET_STEP * ease(Math.min(1, (c - START_AT.up) / 0.6));
    else {
      const u = (c - START_AT.set) / (START_AT.fly - START_AT.set);
      fwd = start.block + SET_STEP + (start.entry - start.block - SET_STEP) * u;
      side = start.origin[0] * u;
    }
    return { ...at(side, fwd), facing: dir, stroke: 'swimStart' };
  }
  c -= START_AT.fly;
  if (c < GLIDE.secs) {
    const along = entered + glideDist(c, speed);
    return { x: origin.x + Math.sin(dir) * along, z: origin.z + Math.cos(dir) * along, facing: dir, stroke: 'swimGlide' };
  }
  c -= GLIDE.secs;
  if (!start.drill) return swimAt(origin, entered + glided + c * speed);
  // 출발 연습: 자유형으로 나갔다가 돌아온다.
  if (c < outSwim + backSwim) {
    const along = c < outSwim ? entered + glided + c * speed : DRILL_SWIM - (c - outSwim) * speed;
    const p = { x: origin.x + Math.sin(dir) * along, z: origin.z + Math.cos(dir) * along };
    return { ...p, facing: c < outSwim ? dir : dir + Math.PI, stroke: strokeOverride ?? 'swimFree' };
  }
  c -= outSwim + backSwim;
  if (c < OUT_SECS) {
    // 벽으로 다가가 짚고(앞 40%) 바닥으로 올라선다. 벽을 보고 있다.
    const u = c / OUT_SECS;
    const wall = outFwd + 0.4;
    const side = start.origin[0] + (outSide - start.origin[0]) * Math.min(1, u / 0.4);
    const fwd = u < 0.4 ? start.origin[1] + (wall - start.origin[1]) * (u / 0.4) : wall + (outFwd - wall) * ((u - 0.4) / 0.6);
    return { ...at(side, fwd), facing: dir + Math.PI, stroke: 'swimOut' };
  }
  c -= OUT_SECS;
  if (c < walkSecs) {
    // 출발대 옆을 지나 뒤로 돌아간다: 먼저 뒤로, 그다음 옆으로.
    const d = c * DRILL_WALK;
    if (d < walk[0]) return { ...at(outSide, outFwd - d * Math.sign(outFwd)), facing: dir + Math.PI, stroke: 'walk' };
    const e = d - walk[0];
    const sideDir = -Math.sign(outSide);
    return { ...at(outSide + sideDir * e, 0), facing: dir + (sideDir > 0 ? Math.PI / 2 : -Math.PI / 2), stroke: 'walk' };
  }
  return { ...at(0, 0), facing: dir, stroke: 'idle' };
}

export type Spots = Record<SpotKind, Spot[]>;

export interface SimOptions {
  // 출입문 앞 한 점. 있으면 처음 목록을 받고 조금 지난 뒤에 새로 생긴 구성원은 여기서 걸어 들어온다.
  entry?: Point | null;
  // 읽기 툴을 쓸 때도 책장으로 가지 않고 자기 책상에서 읽는다.
  readAtDesk?: boolean;
  // 구성원마다 쉬는 시간의 고유 활동(동물 모습일 때). 없으면 null.
  signatureOf?: (id: string) => Signature | null;
}

// 처음 목록을 받은 뒤 이만큼(초) 안에 나타난 구성원은 제자리에서 나타난다(화면을 막 연 경우).
const ENTRY_ARM_SECS = 1.5;

export class Sim {
  private now = 0;
  private actors: Actor[] = [];
  private readonly named = new Map<string, Spot>();
  // 자리 배정표에 없는 구성원(손님)의 id. 순서대로 손님 자리를 쓴다.
  private guests: string[] = [];
  // 배정표가 없는 배치: 구성원마다 종류별로 맡아 둔 자리 번호. 다른 사람이 맡은 자리는 피하고,
  // 한 번 맡은 자리는 그 사람이 없어질 때까지 그대로 쓴다(사람이 늘거나 줄어도 남의 자리로 옮겨 가지 않게).
  private readonly claims = new Map<string, Map<SpotKind, number>>();
  // 복제한 세션의 원본(id → 원본 id). 같은 종류의 자리를 처음 맡을 때 원본 옆자리를 고른다.
  private roots = new Map<string, string>();
  // 처음 목록을 받은 실제 시각(초).
  private firstInputsAt: number | null = null;
  private readonly entry: Point | null;
  private readonly readAtDesk: boolean;
  private readonly signatureOf: (id: string) => Signature | null;

  constructor(
    private readonly nav: NavGrid,
    private readonly spots: Spots,
    private readonly center: Point,
    private readonly places: PlacesDef | null = null,
    options: SimOptions = {},
  ) {
    for (const list of Object.values(spots)) for (const spot of list) this.named.set(spot.name, spot);
    this.entry = options.entry ?? null;
    this.readAtDesk = options.readAtDesk ?? false;
    this.signatureOf = options.signatureOf ?? (() => null);
  }

  // 구성원 목록과 상태를 새로 받는다. 순서가 곧 자리 번호다.
  setInputs(inputs: ActorInput[]): void {
    const old = this.actors;
    this.actors = [];
    this.guests = inputs.filter((input) => !this.places?.byId[input.id]).map((input) => input.id);
    this.roots = new Map(inputs.flatMap((input) => (input.root ? [[input.id, input.root] as [string, string]] : [])));
    for (const id of this.claims.keys()) {
      if (!inputs.some((input) => input.id === id)) this.claims.delete(id);
    }
    // 실제 시계로 잰다: 화면을 막 연 동안에는 프레임이 느려 시뮬레이션 시간이 실제보다 느리게 간다.
    const wall = performance.now() / 1000;
    if (this.firstInputsAt === null) this.firstInputsAt = wall;
    const enter = this.entry !== null && wall - this.firstInputsAt > ENTRY_ARM_SECS;
    inputs.forEach((input, index) => {
      const existing = old.find((actor) => actor.id === input.id);
      if (existing) {
        existing.name = input.name;
        existing.index = index;
        existing.status = input.status;
        existing.streamLine = input.streamLine;
        existing.toolSummary = input.toolSummary;
        existing.bubbles = input.bubbles;
        if (!input.unread) existing.unreadSince = null;
        else if (existing.unreadSince === null) existing.unreadSince = this.now;
        existing.workoutNote = input.workoutNote;
        if (existing.workout && busyState(input.status)) existing.workout.busySeen = true;
        this.actors.push(existing);
      } else {
        this.actors.push(this.spawn(index, input, enter));
      }
    });
    // 다른 사람이 어디를 쓰는지 알아야 하므로 모두 넣은 뒤에 목적지를 다시 본다.
    for (const actor of this.actors) this.retarget(actor);
  }

  // 처음 보는 구성원은 걸어오지 않고 제자리에서 나타난다.
  // 단, `enter` 면(화면을 연 뒤에 새로 생긴 구성원) 출입문에서 나타나 자기 자리로 걸어간다.
  private spawn(index: number, input: ActorInput, enter = false): Actor {
    const intent = intentOf(input.status);
    // 멈춰 있어야 하는 상태로 처음 나타나면 책상에 둔다.
    const kind: SpotKind = 'go' in intent ? intent.go : 'desk';
    const goal = this.resolveGoal(kind, input.id, index, this.entry ?? this.center, null);
    const door = enter ? this.entry : null;
    const actor: Actor = {
      id: input.id,
      name: input.name,
      index,
      status: input.status,
      streamLine: input.streamLine,
      toolSummary: input.toolSummary,
      bubbles: input.bubbles,
      // 화면을 열었을 때 이미 안 본 것은 기다리지 않고 바로 띄운다.
      unreadSince: input.unread ? this.now - UNREAD_SAY_DELAY_SECS : null,
      x: door ? door[0] : goal.x,
      z: door ? door[1] : goal.z,
      // 문을 등지고 방 안(+z)을 본다.
      facing: door ? 0 : goal.facing,
      goal,
      pending: null,
      route: [],
      animation: 'idle',
      errand: null,
      rest: null,
      slideFacing: null,
      lapSince: null,
      placed: null,
      placedAt: 0,
      workout: null,
      say: null,
      workoutNote: input.workoutNote,
    };
    if (door) this.routeToGoal(actor);
    actor.animation = chooseAnimation(actor);
    return actor;
  }

  // 한 사람이 다른 사람에게 걸어갔다 온다(일을 넘기러, 또는 결과를 알리러).
  // 가서 잠깐 서 있다가, 자기 상태에 맞는 자리로 돌아간다.
  startErrand(fromId: string, toId: string, result: boolean): void {
    const actor = this.actors.find((a) => a.id === fromId);
    const target = this.actors.find((a) => a.id === toId);
    if (!actor || !target || 'hold' in intentFor(actor)) return;
    // 상대의 바로 옆, 내 쪽으로 한 걸음 떨어진 곳에 선다.
    const dx = actor.x - target.x;
    const dz = actor.z - target.z;
    const distance = Math.hypot(dx, dz);
    if (distance < ERRAND_GAP) return;
    const x = target.x + (dx / distance) * ERRAND_GAP;
    const z = target.z + (dz / distance) * ERRAND_GAP;
    this.leaveLap(actor);
    actor.errand = { say: result ? '다 했어!' : '이것 좀 해 줘', startedAt: this.now, arrivedAt: null };
    actor.pending = null;
    // 보통 자리와 겹치지 않는 번호를 붙여, 같은 목적지로 여기지 않게 한다.
    actor.goal = { kind: 'lounge', slot: -1 - actor.index, x, z, facing: Math.atan2(-dx, -dz), seat: null };
    this.routeToGoal(actor);
  }

  // 사용자가 집어서 내려놓았다: 그 자리(설 수 없는 곳이면 가장 가까운 빈 곳)에 그대로 둔다.
  // 하던 일이 그대로인 동안은 거기 있고, 상태가 바뀌어 다른 곳으로 가야 할 때 거기서부터 걸어간다.
  place(id: string, x: number, z: number): void {
    const actor = this.actors.find((a) => a.id === id);
    if (!actor) return;
    const [px, pz] = this.nav.snap(x, z);
    this.leaveLap(actor);
    // 다녀오던 중이었으면 그만두고, 지금 상태에 맞는 목적지를 기준으로 삼는다.
    const intent = intentFor(actor);
    let base = actor.goal;
    if (actor.errand || actor.goal.placed) {
      actor.errand = null;
      base = actor.placed ?? ('go' in intent ? this.resolveGoal(intent.go, actor.id, actor.index, [px, pz], actor) : actor.goal);
    }
    if (actor.pending) base = actor.pending.goal;
    actor.pending = null;
    actor.route = [];
    actor.x = px;
    actor.z = pz;
    actor.goal = { kind: base.kind, slot: base.slot, x: px, z: pz, facing: actor.facing, seat: null, role: base.role, placed: true };
    actor.placed = actor.goal;
    actor.placedAt = this.now;
  }

  // 운동 맵에서 (x, z) 에 놓았을 때 넣은 기구의 일하는 자리 번호. 기구 가까이가 아니면 null.
  // 기구에 딸린 자리(이름이 「기구 id:번호」)만 친다. 레인은 출발대 뒤부터 물길 끝까지 어디에 놓아도 된다.
  workoutAt(x: number, z: number): number | null {
    let best: number | null = null;
    let bestDist = WORKOUT_REACH;
    for (const spot of this.spots.desk) {
      if (!spot.name.includes(':') || spot.name.startsWith('free:')) continue;
      let dist: number;
      if (spot.lap > 0) {
        const ax = Math.sin(spot.facing);
        const az = Math.cos(spot.facing);
        const along = Math.max(-1, Math.min(spot.lap, (x - spot.x) * ax + (z - spot.z) * az));
        dist = Math.hypot(x - (spot.x + ax * along), z - (spot.z + az * along));
      } else {
        dist = Math.hypot(x - spot.x, z - spot.z);
      }
      if (dist < bestDist) {
        bestDist = dist;
        best = spot.slot;
      }
    }
    return best;
  }

  // 기억 정리 운동을 받는 기구 자리 목록(시험용).
  equipment(): Array<{ slot: number; name: string; x: number; z: number; lap: number; facing: number }> {
    return this.spots.desk
      .filter((spot) => spot.name.includes(':') && !spot.name.startsWith('free:'))
      .map((spot) => ({ slot: spot.slot, name: spot.name, x: spot.x, z: spot.z, lap: spot.lap, facing: spot.facing }));
  }

  // 일하는 자리 하나의 위치(기구에 내려앉힐 곳).
  deskSpot(slot: number): { x: number; z: number } | null {
    const spot = this.spots.desk[slot];
    return spot ? { x: spot.x, z: spot.z } : null;
  }

  // 지금 기억 정리 운동을 받을 수 있는가(쉬거나 꺼져 있고, 운동 중이 아니다).
  canWorkout(id: string): boolean {
    const actor = this.actors.find((a) => a.id === id);
    return !!actor && !actor.workout && !busyState(actor.status);
  }

  // 기구에 넣었다: 그 기구로 옮겨 기억 정리 운동을 시작한다. 일하는 중이면 받지 않고 까닭을 말한다(false).
  // 그 기구를 맡아 두었던 다른 구성원은 이 구성원이 맡았던 자리로 옮긴다.
  startWorkout(id: string, slot: number): boolean {
    const actor = this.actors.find((a) => a.id === id);
    const spot = this.spots.desk[slot];
    if (!actor || !spot) return false;
    if (actor.workout || busyState(actor.status)) {
      actor.say = { text: actor.workout ? '벌써 운동 중이에요' : '지금 일하는 중이에요', until: this.now + REFUSE_SAY_SECS };
      return false;
    }
    let mine = this.claims.get(id);
    if (!mine) {
      mine = new Map();
      this.claims.set(id, mine);
    }
    const before = mine.get('desk');
    for (const [other, theirs] of this.claims) {
      if (other === id || theirs.get('desk') !== slot) continue;
      if (before !== undefined) theirs.set('desk', before);
      else theirs.delete('desk');
    }
    mine.set('desk', slot);
    this.leaveLap(actor);
    actor.errand = null;
    actor.pending = null;
    actor.placed = null;
    actor.route = [];
    actor.say = null;
    actor.workout = { since: this.now, busySeen: false, noteBefore: actor.workoutNote?.id ?? -1 };
    actor.goal = goalOf(spot);
    actor.x = spot.x;
    actor.z = spot.z;
    actor.facing = spot.facing;
    for (const other of this.actors) if (other !== actor) this.retarget(other);
    return true;
  }

  // 기억 정리 운동이 끝났는지 본다. 끝났으면 결과 한마디를 띄우고 원래 갈 곳으로 보낸다.
  private checkWorkout(actor: Actor): void {
    const w = actor.workout;
    if (!w) return;
    const busy = busyState(actor.status);
    const done =
      (w.busySeen && !busy && this.now - w.since >= WORKOUT_MIN_SECS) ||
      (!w.busySeen && this.now - w.since >= WORKOUT_START_SECS) ||
      actor.status.state === 'failed';
    if (!done) return;
    actor.workout = null;
    if (w.busySeen && actor.status.state !== 'failed') {
      const note = actor.workoutNote && actor.workoutNote.id !== w.noteBefore ? actor.workoutNote.text : '정리 끝!';
      actor.say = { text: `💪 ${note}`, until: this.now + WORKOUT_SAY_SECS };
    }
    this.retarget(actor);
  }

  // 레인을 오가던 구성원을 지금 떠 있는 곳에 세운다(자리를 옮기거나 멈출 때 벽으로 순간이동하지 않게).
  private leaveLap(actor: Actor): void {
    const at = lapState(actor, this.now);
    actor.lapSince = null;
    if (!at) return;
    actor.x = at.x;
    actor.z = at.z;
    actor.facing = at.facing;
  }

  // 상태가 바뀐 구성원의 목적지를 다시 본다.
  private retarget(actor: Actor): void {
    const intent = intentFor(actor);
    if ('hold' in intent) {
      // 바로 멈춘다. 목적지는 기억해 두었다가 풀리면 이어 간다.
      actor.route = [];
      actor.pending = null;
      actor.errand = null;
      return;
    }
    // 다녀오는 중에는 자리를 바꾸지 않는다. 돌아온 뒤에 지금 상태에 맞춰 다시 본다.
    if (actor.errand) return;
    // 이미 책장으로 가는 중이면 다른 책장으로 갈아타지 않는다.
    const keep = (goal: Goal): boolean => intent.go === 'shelf' && goal.kind === 'shelf';
    let desired: Goal;
    if (actor.pending && keep(actor.pending.goal)) desired = actor.pending.goal;
    else if (keep(actor.goal)) desired = actor.goal;
    else desired = this.resolveGoal(intent.go, actor.id, actor.index, [actor.x, actor.z], actor);
    // 내려놓은 자리와 같은 목적지면 원래 자리 대신 내려놓은 곳으로.
    if (actor.placed && sameGoal(desired, actor.placed)) desired = actor.placed;

    if (sameGoal(desired, actor.goal)) {
      actor.pending = null;
      // 가다가 멈췄던 경우: 같은 곳이니 기다리지 않고 이어 간다.
      if (!atGoal(actor) && actor.route.length === 0) this.routeToGoal(actor);
    } else if (!actor.pending || !sameGoal(actor.pending.goal, desired)) {
      actor.pending = { goal: desired, since: this.now };
    }
  }

  // 시간을 `dt` 초 흘린다.
  tick(dt: number): void {
    const step = Math.max(0, dt);
    this.now += step;
    for (const actor of this.actors) {
      this.checkWorkout(actor);
      if (actor.say && this.now >= actor.say.until) actor.say = null;
      if (actor.pending && this.now - actor.pending.since >= RETARGET_DEBOUNCE_SECS) {
        this.leaveLap(actor);
        actor.goal = actor.pending.goal;
        actor.pending = null;
        if (actor.placed && !sameGoal(actor.goal, actor.placed)) actor.placed = null;
        this.routeToGoal(actor);
      }
      // 일하는 중에 옮겨졌으면 잠깐 서 있다가 자기 자리로 돌아가 하던 일을 잇는다.
      // 한가하거나 꺼진 구성원은 놓인 곳에 그대로 둔다(사용자 결정 11-23: 내려놓은 곳에 두고 싶다).
      if (actor.placed && actor.goal.placed && !actor.errand && !actor.pending && atGoal(actor) && this.now - actor.placedAt >= PLACED_WORK_SECS) {
        const intent = intentFor(actor);
        if ('go' in intent && intent.go !== 'lounge' && intent.go !== 'rest') {
          actor.placed = null;
          actor.goal = this.resolveGoal(intent.go, actor.id, actor.index, [actor.x, actor.z], actor);
          this.routeToGoal(actor);
        }
      }

      let budget = WALK_SPEED * step;
      while (budget > 0 && actor.route.length > 0) {
        const [tx, tz] = actor.route[0];
        const dx = tx - actor.x;
        const dz = tz - actor.z;
        const distance = Math.hypot(dx, dz);
        if (distance > 1e-4) actor.facing = Math.atan2(dx, dz);
        if (distance <= budget) {
          actor.x = tx;
          actor.z = tz;
          budget -= distance;
          actor.route.shift();
        } else {
          actor.x += (dx / distance) * budget;
          actor.z += (dz / distance) * budget;
          budget = 0;
        }
      }
      if (atGoal(actor) && !actor.pending && 'go' in intentFor(actor)) {
        actor.facing = actor.goal.facing;
      }
      if (actor.errand) {
        const errand = actor.errand;
        if (atGoal(actor) && errand.arrivedAt === null) errand.arrivedAt = this.now;
        const stayed = errand.arrivedAt !== null && this.now - errand.arrivedAt >= ERRAND_STAY_SECS;
        // 길이 막혀 너무 오래 걸리면 그만두고 돌아간다.
        if (stayed || this.now - errand.startedAt >= ERRAND_MAX_SECS) {
          actor.errand = null;
          this.retarget(actor);
        }
      }
      actor.rest = restingNow(actor) ? restActivity(actor.index, this.now, isKidSeat(actor.goal), this.signatureOf(actor.id)) : null;
      if (actor.rest === 'slide') {
        actor.slideFacing ??= this.slideFacing(actor);
        // 미끄러질 빈 바닥이 없으면 그냥 TV 를 본다.
        if (actor.slideFacing === null) actor.rest = 'watch';
      } else {
        actor.slideFacing = null;
      }
      const next = chooseAnimation(actor);
      if (next === 'swim' && (actor.goal.lap ?? 0) > 0) {
        actor.lapSince ??= this.now;
      } else if (actor.lapSince !== null) {
        // 헤엄을 그만둔다(멈춤, 실패 등). 떠 있던 곳에 서고, 제자리로 돌아갈 일이면 거기서부터 간다.
        this.leaveLap(actor);
        if ('go' in intentFor(actor) && !actor.pending && !actor.errand) this.routeToGoal(actor);
      }
      actor.animation = next;
    }
  }

  // 누군가 걷고 있거나, 곧 걸으려고 목적지가 굳기를 기다리는 중이거나, 다녀오는 중인가.
  get busy(): boolean {
    return this.actors.some((actor) => actor.route.length > 0 || actor.pending !== null || actor.errand !== null);
  }

  // 지금 모습. 구성원 순서 그대로다.
  views(): ActorView[] {
    return this.actors.map((actor) => {
      const settled = atGoal(actor);
      const lapping = actor.animation === 'swim' ? lapState(actor, this.now) : null;
      return {
        id: actor.id,
        name: actor.name,
        index: actor.index,
        x: lapping?.x ?? actor.x,
        z: lapping?.z ?? actor.z,
        facing: lapping ? lapping.facing : actor.animation === 'slide' && actor.slideFacing !== null ? actor.slideFacing : actor.facing,
        animation: lapping?.stroke ?? actor.animation,
        seat: settled && !OFF_SEAT.has(actor.animation) ? actor.goal.seat : null,
        atDesk: settled && actor.goal.kind === 'desk',
        screen: settled ? (actor.goal.screen ?? null) : null,
        lounging: settled && actor.goal.role === 'rest' && (actor.animation === 'idle' || actor.animation === 'watch'),
        bubble: bubbleOf(actor, this.now),
      };
    });
  }

  // 자리 앞에서 배 미끄럼을 할 방향: 옆(양쪽), 앞, 뒤 순서로 가구에 닿지 않는 쪽을 찾는다.
  private slideFacing(actor: Actor): number | null {
    const from: Point = [actor.x, actor.z];
    const base = actor.goal.facing;
    for (const turn of [Math.PI / 2, -Math.PI / 2, 0, Math.PI]) {
      const a = base + turn;
      const to: Point = [actor.x + Math.sin(a) * SLIDE_ROOM, actor.z + Math.cos(a) * SLIDE_ROOM];
      if (this.nav.clear(from, to)) return a;
    }
    return null;
  }

  // 그 종류의 자리 가운데 이 구성원 몫을 고른다.
  private resolveGoal(kind: SpotKind, id: string, index: number, from: Point, self: Actor | null): Goal {
    // 집 배치: 사람마다 일하는 곳과 쉬는 곳이 정해져 있다. 읽을 때도 일하는 곳에서 읽는다.
    if (this.places) {
      const role = kind === 'rest' || kind === 'lounge' ? 'rest' : 'work';
      let name = this.places.byId[id]?.[role];
      if (!name) {
        const list = role === 'work' ? this.places.guestWork : this.places.guestRest;
        if (list.length > 0) name = list[Math.max(0, this.guests.indexOf(id)) % list.length];
      }
      const spot = name ? this.named.get(name) : undefined;
      if (spot) return goalOf(spot, role);
    }
    // 책상에서 읽는 배치면 책장 대신 자기 책상으로 간다.
    const wanted: SpotKind = kind === 'shelf' && this.readAtDesk ? 'desk' : kind;
    // 그 종류가 방에 하나도 없으면 다른 종류로 대신한다.
    const fallbacks: SpotKind[] = [wanted, 'desk', 'lounge', 'rest', 'shelf'];
    const usable = fallbacks.find((candidate) => this.spots[candidate].length > 0);
    if (!usable) {
      // 자리가 전혀 없는 방: 지금 있는 곳에 둔다.
      return { kind, slot: 0, x: from[0], z: from[1], facing: 0, seat: null };
    }
    const list = this.spots[usable];
    const slot = usable === 'shelf' ? this.nearestShelf(list, from, self) : this.claim(usable, id, index, list);
    return goalOf(list[slot]);
  }

  // 그 종류의 자리 가운데 이 구성원이 맡은 번호. 처음이면 아무도 맡지 않은 가장 앞 번호를 맡는다.
  // 자리가 모자라면 순서 번호로 나눠 겹쳐 앉는다.
  // 복제한 세션은 원본이 맡은 자리에서 가장 가까운 빈자리를 맡는다(같은 일을 할 때 한데 모여 보이게).
  private claim(kind: SpotKind, id: string, index: number, list: Spot[]): number {
    const count = list.length;
    let mine = this.claims.get(id);
    if (!mine) {
      mine = new Map();
      this.claims.set(id, mine);
    }
    const held = mine.get(kind);
    if (held !== undefined && held < count) return held;
    const taken = new Set<number>();
    for (const [other, theirs] of this.claims) {
      const slot = other === id ? undefined : theirs.get(kind);
      if (slot !== undefined) taken.add(slot);
    }
    let slot = 0;
    while (slot < count && taken.has(slot)) slot++;
    const root = this.roots.get(id);
    const near = root === undefined ? undefined : this.claims.get(root)?.get(kind);
    if (slot < count && near !== undefined && near < count) {
      let best = Infinity;
      list.forEach((spot, candidate) => {
        if (taken.has(candidate)) return;
        const d = Math.hypot(spot.x - list[near].x, spot.z - list[near].z);
        if (d < best) {
          best = d;
          slot = candidate;
        }
      });
    }
    if (slot >= count) slot = index % count;
    mine.set(kind, slot);
    return slot;
  }

  // 걸어서 가장 가까운 책장 자리. 갈 수 있는 곳이 없으면 직선으로 가장 가까운 곳.
  // 다른 사람이 이미 쓰는 자리는 되도록 피한다(같은 자리에 겹쳐 서지 않게).
  private nearestShelf(shelves: Spot[], from: Point, self: Actor | null): number {
    const taken = new Set<number>();
    for (const other of this.actors) {
      if (other === self) continue;
      if (other.goal.kind === 'shelf') taken.add(other.goal.slot);
      if (other.pending?.goal.kind === 'shelf') taken.add(other.pending.goal.slot);
    }
    const pick = (allowTaken: boolean): number | null => {
      let best: number | null = null;
      let bestLength = Infinity;
      shelves.forEach((spot, slot) => {
        if (!allowTaken && taken.has(slot)) return;
        const found = this.nav.findPath(from, [spot.x, spot.z]);
        if (found && found.length < bestLength) {
          bestLength = found.length;
          best = slot;
        }
      });
      return best;
    };
    const byWalk = pick(false) ?? pick(true);
    if (byWalk !== null) return byWalk;
    let best = 0;
    let bestDist = Infinity;
    shelves.forEach((spot, slot) => {
      const dist = (spot.x - from[0]) ** 2 + (spot.z - from[1]) ** 2;
      if (dist < bestDist) {
        bestDist = dist;
        best = slot;
      }
    });
    return best;
  }

  // 확정된 목적지까지 길을 잡는다. 길이 없으면 바로 옮겨 놓는다.
  private routeToGoal(actor: Actor): void {
    actor.route = [];
    if (actor.x === actor.goal.x && actor.z === actor.goal.z) return;
    const found = this.nav.findPath([actor.x, actor.z], [actor.goal.x, actor.goal.z]);
    if (found) {
      actor.route = found.points;
    } else {
      actor.x = actor.goal.x;
      actor.z = actor.goal.z;
      actor.facing = actor.goal.facing;
    }
  }
}

function atGoal(actor: Actor): boolean {
  return actor.route.length === 0 && actor.x === actor.goal.x && actor.z === actor.goal.z;
}

// 꺼진 채 자기 쉬는 자리에 앉아 있는가.
function restingNow(actor: Actor): boolean {
  return actor.status.state === 'offline' && !actor.workout && !actor.errand && atGoal(actor) && !actor.pending && actor.goal.seat !== null;
}

// 바닥에 앉는 자리(아이들 자리).
function isKidSeat(goal: Goal): boolean {
  return goal.seat !== null && goal.seat.height < 0.2;
}

function chooseAnimation(actor: Actor): Animation {
  if (actor.route.length > 0) return 'walk';
  if (actor.rest) return actor.rest;
  // 다녀오는 중에 서 있을 때는 그냥 서 있는 모습이다(책상 자세를 허공에서 하지 않게).
  if (actor.errand) return 'idle';
  const intent = intentFor(actor);
  if ('hold' in intent) return intent.hold;
  if (atGoal(actor) && !actor.pending && actor.goal.placed) {
    // 내려놓은 곳에서는 서 있는다. 일하는 중이면 그 자리에서 생각하는 모습으로.
    return intent.pose === 'sleep' || intent.pose === 'idle' ? 'idle' : intent.pose === 'wait' ? 'wait' : 'think';
  }
  if (atGoal(actor) && !actor.pending) {
    // 자리에 따라 일하는 모습이 다르다(부엌에서는 요리, 소파에서는 휴대폰).
    const swap = actor.goal.act?.[intent.pose as 'think' | 'wait' | 'type' | 'read'];
    return (swap as Animation | undefined) ?? intent.pose;
  }
  // 아직 자리에 가지 않았다(목적지가 굳기를 기다리는 중). 하던 자세를 유지하되,
  // 걷기나 멈춤 자세였다면 서 있는 모습으로 바꾼다.
  const current = actor.animation;
  return current === 'walk' || current === 'alert' || current === 'down' ? 'idle' : current;
}

// 일하는 동안 띄우는 귀여운 한마디. 무엇을 하는지는 채팅에서 본다(사용자 결정 11-19).
const CUTE: Record<string, string[]> = {
  thinking: ['흠흠…', '골똘골똘', '어디 보자…', '생각 중이에요', '음…!'],
  responding: ['톡톡톡', '정리하는 중!', '거의 다 했어요', '쓰는 중이에요'],
  working: ['뚝딱뚝딱', '영차영차', '열심히!', '타닥타닥', '집중!', '쓱싹쓱싹'],
  reading: ['읽는 중…', '어디 있더라', '찾았다…?', '꼼꼼히 보는 중'],
  background: ['뒤에서 도는 중', '기다리는 중…', '돌려 놨어요', '곧 끝나요'],
  workout: ['기억 정리 중…', '영차! 정리 중', '이건 합치고…', '이건 치우고…', '하나 둘, 하나 둘', '목차 다듬는 중'],
};
const CUTE_STEP_SECS = 7;

// 구성원마다 다른 순서로, 몇 초마다 한마디를 바꾼다.
function cute(actor: Actor, key: string, now: number): Bubble {
  const lines = CUTE[key];
  let seed = 0;
  for (const ch of actor.id) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const text = lines[(Math.floor(now / CUTE_STEP_SECS) + seed) % lines.length];
  return { text, tone: 'normal', style: 'text' };
}

// 대화를 보고 있던 세션은 끝나자마자 봤다는 신호가 가므로, 그사이 말풍선이 깜빡 떴다 지지 않게 이만큼(초) 늦게 띄운다.
const UNREAD_SAY_DELAY_SECS = 1.5;

function bubbleOf(actor: Actor, now: number): Bubble | null {
  if (actor.say) return { text: truncate(actor.say.text, WORKOUT_SAY_CHARS), tone: 'normal', style: 'text' };
  if (actor.workout && !('hold' in intentOf(actor.status))) return cute(actor, 'workout', now);
  if (actor.errand) return { text: actor.errand.say, tone: 'normal', style: 'text' };
  const status = actor.status;
  // 구성원이 정해 둔 한마디가 있으면 정보 대신 그것을 띄운다.
  const say = (key: string, tone: BubbleTone = 'normal'): Bubble | null => {
    const text = actor.bubbles[key]?.trim();
    return text ? { text: truncate(text, BUBBLE_MAX_CHARS), tone, style: 'text' } : null;
  };
  // 일을 끝냈는데 아직 보지 않았다: 초록 말풍선. 대화를 보면(어느 기기에서든) 사라진다.
  // 허용을 묻는 노랑(내가 해 줘야 함)과 색으로 갈리게 하고, 급한 일이 아니라 까딱이지 않는다.
  // 막혀서 끝난 것은 막혔다는 말풍선이 이미 알린다.
  if (actor.unreadSince !== null && now - actor.unreadSince >= UNREAD_SAY_DELAY_SECS && (status.state === 'idle' || status.state === 'offline')) {
    return say('done', 'done') ?? { text: '다 했어요!', tone: 'done', style: 'text' };
  }
  switch (status.state) {
    case 'offline':
      // 쉬는 자리에서 다른 일을 하는 동안에는 잠 말풍선을 띄우지 않는다.
      return say('offline') ?? (actor.rest && actor.rest !== 'sleep' ? null : { text: 'zZ', tone: 'normal', style: 'sleep' });
    case 'idle':
      return say('idle');
    case 'starting':
    case 'thinking':
      return say('thinking') ?? cute(actor, 'thinking', now);
    case 'responding':
      return say('responding') ?? cute(actor, 'responding', now);
    case 'using_tool': {
      const key = READING_TOOLS.includes(status.tool) ? 'reading' : 'working';
      return say(key) ?? cute(actor, key, now);
    }
    case 'background':
      return { ...(say('background') ?? cute(actor, 'background', now)), style: 'spin' };
    case 'waiting_permission':
      return say('waiting', 'alert') ?? { text: '봐 주세요!', tone: 'alert', style: 'text' };
    case 'failed':
      return say('failed', 'error') ?? { text: '앗, 막혔어요', tone: 'error', style: 'text' };
  }
}

// 툴 요약을 줄인다. 파일 경로처럼 생겼으면 앞을 잘라 파일 이름이 남게 하고(되도록 폴더 경계에서),
// 그 밖에는 뒤를 자른다.
export function truncateSummary(summary: string, maxChars: number): string {
  const chars = Array.from(summary);
  if (chars.length <= maxChars) return summary;
  const pathLike = !/\s/.test(summary) && /[\\/]/.test(summary);
  if (!pathLike) return truncate(summary, maxChars);
  let tail = chars.slice(chars.length - (maxChars - 1)).join('');
  const cut = tail.search(/[\\/]/);
  if (cut > 0 && cut < tail.length - 1 && cut <= maxChars / 2) tail = tail.slice(cut);
  return `…${tail}`;
}


// 글자 수가 넘치면 자르고 말줄임표를 붙인다.
export function truncate(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return `${chars.slice(0, Math.max(0, maxChars - 1)).join('')}…`;
}
