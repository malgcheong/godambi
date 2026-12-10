// 데몬이 흘려 주는 사건을 모아 「구성원마다 지금 어떤 모습인가」로 정리한다.

import { noteProgress } from './eta';
import type { ChatItem, Member, MemberStatus, ServerMsg, WireLook } from './proto';
import { workoutNoteOf } from './workout';

// 기억 정리 운동 결과 한 줄과 그 줄이 나온 대화 항목 번호(같은 글이 다시 와도 새 결과인지 알게).
export interface WorkoutNote {
  id: number;
  text: string;
}

// 시뮬레이션에 넘기는 구성원 한 명의 지금 모습.
export interface ActorInput {
  id: string;
  name: string;
  status: MemberStatus;
  // 지금 쓰고 있는 답변의 마지막 줄.
  streamLine: string;
  // 가장 최근 툴 호출의 한 줄 요약.
  toolSummary: string;
  // 설정된 생김새. 없으면 순서에 따른 기본 모습을 쓴다.
  look: WireLook | null;
  // 상태별 한마디. 없는 열쇠는 기본 표시를 쓴다.
  bubbles: Record<string, string>;
  // 컨텍스트 사용률(0~1). 아직 모르면 null.
  context: number | null;
  // 세션이 남긴 가장 최근 기억 정리 운동 결과 한 줄(workout.ts)과 그 대화 항목 번호. 없으면 null.
  workoutNote: WorkoutNote | null;
  // 끝낸 일을 사용자가 아직 보지 않았다(노란 말풍선으로 알린다). 다시 일하는 동안은 찍지 않는다.
  unread: boolean;
  // 복제한 세션이면 원본 세션의 id(그 세션이 지금 있을 때만). 아니면 null.
  root: string | null;
}

interface MemberState {
  member: Member;
  streaming: string;
  // 가장 최근 툴 호출(항목 번호가 가장 큰 것).
  lastTool: { id: number; summary: string } | null;
  // 가장 최근 기억 정리 운동 결과 한 줄.
  workoutNote: WorkoutNote | null;
}

// 글의 마지막 비어 있지 않은 줄.
export function lastNonEmptyLine(text: string): string {
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    // 데몬이 읽는 숨은 줄(세션 이름, 진행 단계)은 말풍선에 띄우지 않는다.
    if (line && !line.startsWith('<!--')) return line;
  }
  return '';
}

// 누가 누구에게 걸어가야 하는가(일을 넘기러, 또는 결과를 알리러).
export interface Errand {
  from: string;
  to: string;
  // 결과를 알리러 가는 길인가.
  result: boolean;
}

export class WorldStore {
  private order: string[] = [];
  private states = new Map<string, MemberState>();
  private errands: Errand[] = [];

  // 쌓인 심부름을 꺼낸다. 꺼낸 것은 다시 나오지 않는다.
  takeErrands(): Errand[] {
    const out = this.errands;
    this.errands = [];
    return out;
  }

  // 메시지를 적용한다. 접속 직후 인사(hello)였으면 구성원 id 목록을 돌려준다.
  apply(msg: ServerMsg): string[] | null {
    switch (msg.type) {
      case 'hello': {
        const next = new Map<string, MemberState>();
        this.order = msg.members.map((m) => m.id);
        for (const member of msg.members) {
          noteProgress(member.id, member.progress);
          const old = this.states.get(member.id);
          next.set(member.id, { member, streaming: old?.streaming ?? '', lastTool: old?.lastTool ?? null, workoutNote: old?.workoutNote ?? null });
        }
        this.states = next;
        return this.order.slice();
      }
      case 'history': {
        // 그 구성원에 대해 가진 것을 통째로 바꾼다.
        const state = this.states.get(msg.member_id);
        if (!state) return null;
        state.streaming = msg.streaming_text ?? '';
        state.lastTool = null;
        for (const item of msg.items ?? []) noteTool(state, item);
        return null;
      }
      case 'member_updated': {
        noteProgress(msg.member.id, msg.member.progress);
        const state = this.states.get(msg.member.id);
        if (state) {
          state.member = msg.member;
        } else {
          this.order.push(msg.member.id);
          this.states.set(msg.member.id, { member: msg.member, streaming: '', lastTool: null, workoutNote: null });
        }
        return null;
      }
      case 'item_added':
      case 'item_updated': {
        const kind = msg.item.kind;
        // 새로 생긴 넘긴 일만 걸음으로 보여 준다(기록을 다시 받을 때는 걷지 않는다).
        // 넘긴 일은 양쪽 대화에 다 남으므로, 맡긴 사람 쪽 기록에서 한 번만 센다.
        if (msg.type === 'item_added' && kind.kind === 'handoff' && kind.from) {
          const owner = msg.item.member_id;
          if (!kind.result && owner === kind.from) this.errands.push({ from: kind.from, to: kind.to, result: false });
          if (kind.result && owner === kind.to) this.errands.push({ from: kind.from, to: kind.to, result: true });
        }
        const state = this.states.get(msg.item.member_id);
        if (!state) return null;
        if (msg.item.kind.kind === 'assistant_text') state.streaming = '';
        noteTool(state, msg.item);
        return null;
      }
      case 'text_delta': {
        const state = this.states.get(msg.member_id);
        if (state) {
          state.streaming += msg.text;
          // 말풍선에는 마지막 줄만 쓰므로 끝부분만 남겨도 된다.
          if (state.streaming.length > 4000) state.streaming = state.streaming.slice(-2000);
        }
        return null;
      }
      case 'turn_finished': {
        const state = this.states.get(msg.member_id);
        if (state) state.streaming = '';
        return null;
      }
      default:
        return null;
    }
  }

  // 구성원 순서 그대로. 순서가 곧 자리 번호다.
  inputs(): ActorInput[] {
    const out: ActorInput[] = [];
    for (const id of this.order) {
      const state = this.states.get(id);
      if (!state) continue;
      out.push({
        id,
        name: state.member.name,
        status: state.member.status,
        streamLine: lastNonEmptyLine(state.streaming),
        toolSummary: state.lastTool?.summary ?? '',
        look: state.member.look ?? null,
        bubbles: state.member.bubbles ?? {},
        context: contextRatio(state.member.context),
        workoutNote: state.workoutNote,
        unread: state.member.unread === true && ['idle', 'failed', 'offline'].includes(state.member.status.state),
        root: state.member.root && state.member.root !== id && this.states.has(state.member.root) ? state.member.root : null,
      });
    }
    return out;
  }
}

function contextRatio(context: { used_tokens: number; window_tokens: number } | null | undefined): number | null {
  if (!context || context.window_tokens <= 0) return null;
  return Math.min(1, Math.max(0, context.used_tokens / context.window_tokens));
}

// 툴 호출이면 「가장 최근 것」을 갱신한다. 같은 번호가 다시 와도 결과가 같다.
function noteTool(state: MemberState, item: ChatItem): void {
  if (item.kind.kind === 'assistant_text') {
    const note = workoutNoteOf(item.kind.text);
    if (note && (!state.workoutNote || item.id >= state.workoutNote.id)) state.workoutNote = { id: item.id, text: note };
    return;
  }
  if (item.kind.kind !== 'tool_call') return;
  if (!state.lastTool || item.id >= state.lastTool.id) {
    state.lastTool = { id: item.id, summary: item.kind.summary ?? '' };
  }
}
