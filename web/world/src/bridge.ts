// 3D 방(main.ts)과 그 위의 화면(ui/)을 잇는 다리.
//
// 데몬 접속은 방이 하나만 맺고, 받은 메시지를 여기로 흘려 화면도 같이 본다.
// 화면은 여기로 명령을 보내고, 누구를 골랐는지와 방을 얼마나 가리는지를 방에 알린다.

import type { Species } from './animals';
import type { ClerkCue } from './clerk';
import type { DecorCmd, DecorState } from './decor';
import type { WireLook } from './proto';
import type { RoomName } from './room-choice';

type Listener<T> = (value: T) => void;

class Signal<T> {
  private listeners = new Set<Listener<T>>();
  private last: { value: T } | null = null;

  // `replay` 면 마지막 값을 바로 한 번 알려 준다(늦게 붙은 쪽이 지금 상태를 알 수 있게).
  on(listener: Listener<T>, replay = false): () => void {
    this.listeners.add(listener);
    if (replay && this.last) listener(this.last.value);
    return () => this.listeners.delete(listener);
  }

  emit(value: T): void {
    this.last = { value };
    for (const listener of this.listeners) listener(value);
  }
}

// 하나도 빠뜨리면 안 되는 흐름. 듣는 쪽이 붙기 전에 온 것은 모아 두었다가, 처음 붙을 때 차례대로 넘긴다.
// 데몬 메시지가 그렇다: 접속은 방이 페이지를 열자마자 맺고, 화면(React)은 첫 그리기가 끝나야 듣기 시작한다.
// 느린 기기(아이패드)에서는 그 사이에 hello 가 먼저 와서, 화면이 세션 목록을 영영 못 받았다.
class Stream<T> {
  private listeners = new Set<Listener<T>>();
  private pending: T[] | null = [];

  on(listener: Listener<T>): () => void {
    this.listeners.add(listener);
    const pending = this.pending;
    this.pending = null;
    for (const value of pending ?? []) listener(value);
    return () => this.listeners.delete(listener);
  }

  emit(value: T): void {
    if (this.pending) {
      this.pending.push(value);
      // 화면 없이 방만 띄운 경우(`?ui=0`)에는 아무도 듣지 않으니 끝없이 쌓지 않는다.
      if (this.pending.length > STREAM_BUFFER_MAX) this.pending = null;
    }
    for (const listener of this.listeners) listener(value);
  }
}
const STREAM_BUFFER_MAX = 5000;

export const bridge = {
  // ---- 방 → 화면 ----
  // 데몬이 보낸 메시지 원문.
  message: new Stream<unknown>(),
  // 데몬에 붙어 있는가.
  connection: new Signal<boolean>(),
  // 방에서 캐릭터를 눌러 고른 구성원(빈 곳을 누르면 null).
  picked: new Signal<string | null>(),
  // 밤의 정도(0 은 한낮, 1 은 한밤). 화면 색을 방의 분위기에 맞춘다.
  night: new Signal<number>(),
  // 방의 물건을 눌렀다(화이트보드 → "reports").
  roomAction: new Signal<string>(),
  // 방에서 캐릭터를 집어 다른 캐릭터 위에 놓았다(from 을 into 로 합치자는 뜻. 화면이 확인 카드를 띄운다).
  mergeDrop: new Signal<{ from: string; into: string }>(),
  // 방에서 캐릭터를 집어 출입문에 가져다 놓았다(그 세션을 지우자는 뜻. 화면이 확인 창을 띄운다).
  removeDrop: new Signal<string>(),
  // 도토가 고른 세션에게 일을 건넸다(못 건네고 나갔어도 알린다). 휴대폰은 이때 대화를 연다.
  clerkHanded: new Signal<void>(),
  // 방 꾸미기의 지금 상태(꾸미기 판이 본다).
  decor: new Signal<DecorState>(),
  // 방이 지금 그리는 캐릭터 모습(설정 창이 보일 칸을 고른다).
  avatar: new Signal<'ghost' | 'animal'>(),
  // 고를 수 있는 동물(모델 파일이 있는 것, [id, 이름])과 구성원마다 지금 그린 동물(유령이면 빠진다).
  species: new Signal<{ available: Array<[Species, string]>; drawn: Record<string, Species> }>(),

  // 구성원마다 캐릭터 얼굴 사진(PNG 데이터 주소). 화면이 달라고 할 때(portraitsWant) 찍어 보낸다.
  portraits: new Signal<Record<string, string>>(),
  // 앞의 네 구성원이 어깨동무한 단체 사진(대화 다시 열기 단추). 얼굴 사진과 같이 찍어 보낸다. 아직 못 찍었으면 null.
  groupPhoto: new Signal<string | null>(),

  // 설정의 캐릭터 고르기 그림: 'ghost' 와 동물 종류마다 PNG 데이터 주소(장비 없이). samplesWant 에 답한다.
  samples: new Signal<Record<string, string>>(),

  // 지금 그리는 방(버튼으로 고르는 방일 때만 알린다). 방 바꾸기 버튼이 본다.
  room: new Signal<RoomName>(),
  // 방을 안에서 보고 있는가(방 → 화면), 그렇게 바꿔 달라(화면 → 방).
  inside: new Signal<boolean>(),
  insideSet: new Signal<boolean>(),
  // 설정에서 고른 시간대. 방(main.ts)이 듣고 시각을 고정하거나 푼다.
  timeSet: new Signal<string>(),

  // ---- 화면 → 방 ----
  // 「시키기」 를 분류하는 중인가(방은 출입문 위에 「?」 를 띄운다).
  routing: new Signal<boolean>(),
  // 「시키기」 담당 도토에게 주는 신호(분류 시작·결과·되묻기/실패). 사람이 세션을 직접 고르면 보내지 않는다.
  clerk: new Signal<ClerkCue>(),
  // 「시키기」 칸에 글을 쓰기 시작했다. 방은 도토가 나올 때 쓸 그리기 프로그램을 미리 만들어 둔다(엔터를 칠 때 멈칫하지 않게).
  clerkWarm: new Signal<void>(),
  // 화면이 고른 구성원.
  select: new Signal<string | null>(),
  // 화면이 방의 오른쪽을 가리는 폭(CSS 픽셀). 방은 그만큼을 그리지 않는다.
  inset: new Signal<number>(),
  // 화면이 방을 덮었다(업무·매뉴얼 화면). 덮인 동안 방은 그리기를 쉰다.
  covered: new Signal<boolean>(),
  // 저장하기 전의 생김새를 방에서 미리 보여 준다. `look` 이 null 이면 미리 보기를 끝낸다.
  preview: new Signal<{ memberId: string; look: WireLook | null }>(),
  // 합치기 확인 카드(없으면 null). `sending` 은 「합치기」 를 눌러 데몬 답을 기다리는 중.
  mergeAsk: new Signal<{ from: string; into: string; sending: boolean } | null>(),
  // 문으로 내보내기(지우기) 확인 창(없으면 null). `sending` 은 「삭제」 를 눌러 데몬 답을 기다리는 중.
  removeAsk: new Signal<{ id: string; sending: boolean } | null>(),
  // 방 꾸미기 명령(시작, 저장, 가구 더하기 등).
  decorDo: new Signal<DecorCmd>(),
  // 캐릭터 고르기 창에서 고른 모습. 방이 저장된 배치에 그 모습만 바꿔 넣어 저장한다.
  avatarSet: new Signal<'ghost' | 'animal'>(),

  // 캐릭터 얼굴 사진을 찍어 달라(노트 목차가 열릴 때, 세션이 바뀔 때).
  portraitsWant: new Signal<void>(),

  // 캐릭터 고르기 그림을 찍어 달라(설정의 「캐릭터」 구역이 열릴 때).
  samplesWant: new Signal<void>(),

  // 데몬에 보낸다. 방이 접속을 맺은 뒤에 채운다.
  send: (_msg: unknown): void => {},
};
