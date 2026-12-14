// 사용법 둘러보기: 화면의 실제 요소를 하나씩 짚으며 한두 줄로 설명한다.
// 세션이 하나도 없어도 끝까지 넘겨 볼 수 있다. 짚을 요소가 화면에 없으면(세션 칩·대화 창) 카드만 가운데에 띄운다.
// 여는 곳: 첫 실행 쪽지의 「사용법 둘러보기」, 「설정」 머리의 같은 버튼(startTour). 단계마다 App 이 화면을 바꿔 준다.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';

export type TourView = 'room' | 'reports' | 'notes' | 'usage' | 'settings';

export interface TourStep {
  title: string;
  lines: string[];
  // 짚을 요소. 앞에서부터 찾아 처음 보이는 것을 쓴다.
  targets: string[];
  view: TourView;
  // true 면 대화 창을 열고, false 면 좁은 화면에서 닫는다.
  panel?: boolean;
  // 세션이 있어야 보이는 자리.
  needsSession?: boolean;
}

export const TOUR_STEPS: TourStep[] = [
  {
    title: '시키기',
    lines: [
      '할 일을 쓰고 「시키기」를 누르면 주제가 맞는 세션으로 보내요. 맞는 세션이 없으면 새로 만들어요.',
      '어디로 보낼지 정하지 못하면 후보 세션을 보여 주고 물어요.',
    ],
    targets: ['.route-bar'],
    view: 'room',
    panel: false,
  },
  {
    title: '모델 고르기',
    lines: ['「자동」은 그 세션이 쓰던 모델 그대로 보내요.', '모델을 직접 고르면 이번 한 번만 그 모델로 보내고 다시 「자동」으로 돌아가요.'],
    targets: ['.route-model', '.route-bar'],
    view: 'room',
    panel: false,
  },
  {
    title: '세션',
    lines: [
      '세션 하나가 주제 하나를 맡아요. 칩에는 상태와 대화 길이가 보이고, 누르면 대화 창이 열려요.',
      '칩을 다른 칩 위에 끌어 놓으면 두 세션을 합치고, 사이에 놓으면 순서를 바꿔요.',
    ],
    targets: ['.dock'],
    view: 'room',
    needsSession: true,
  },
  {
    title: '대화 창',
    lines: [
      '세션에 직접 말하면 하던 일에 이어서 해요. 이름 아래에 진행 단계와 남은 시간이 보여요.',
      '이름 줄의 버튼은 차례로 설정(이름·작업 폴더·모델·승인), 세션 복제, 합치기, 닫기예요.',
    ],
    targets: ['.chat-head'],
    view: 'room',
    panel: true,
    needsSession: true,
  },
  {
    title: '승인 요청',
    lines: [
      '세션이 명령을 실행하거나 파일을 수정하기 전에 대화 창에 「승인 요청」 카드가 떠요. 「허용」이나 「거절」을 눌러요.',
      '「설정」의 「새 세션」에서 묻지 않고 하도록 바꿀 수 있어요.',
    ],
    targets: ['.permissions', '.composer'],
    view: 'room',
    panel: true,
    needsSession: true,
  },
  {
    title: '방',
    lines: [
      '세션마다 방에 캐릭터가 하나씩 있어요. 캐릭터를 누르면 그 세션의 대화 창이 열려요.',
      '캐릭터를 다른 캐릭터 위에 끌면 합치고, 출입문에 놓으면 세션을 삭제할지 물어요.',
    ],
    targets: ['.top-row .decor-open'],
    view: 'room',
    panel: false,
  },
  {
    title: '파일',
    lines: [
      '세션이 쓴 보고서가 모여요. 안 읽은 보고서에는 점이 붙어요.',
      '보고서를 「시키기」 입력창이나 대화 창에 끌어 놓으면 그 보고서를 첨부해 이어서 시킬 수 있어요.',
    ],
    targets: ['.sheet .fx-top', '.sheet'],
    view: 'reports',
  },
  {
    title: '노트',
    lines: ['세션이 일하면서 저장한 기억, 매뉴얼, 스킬을 봐요.', '기억은 읽고 정리할 수 있고, 매뉴얼은 직접 수정할 수 있어요.'],
    targets: ['.sheet .sheet-head', '.sheet'],
    view: 'notes',
  },
  {
    title: '사용량',
    lines: ['구독 사용률이 위쪽에 항상 보여요.', '누르면 세션별 비용·일한 시간·토큰과 최근 30일 그래프가 열려요.'],
    targets: ['.top-row button.usage:not(.decor-open)'],
    view: 'usage',
  },
  {
    title: '설정',
    lines: [
      '「AI 연결」에서 Claude Code와 Codex를 설치하고 로그인해요. 「새 세션」에서 기본 AI와 승인 방식을 정해요.',
      '「다른 기기」에서 원격 접속을 켜면 휴대폰에서 QR로 접속할 수 있어요.',
    ],
    targets: ['.set-rail', '.sheet .sheet-head'],
    view: 'settings',
  },
];

// 「설정」 처럼 App 밖에서 둘러보기를 연다.
export const TOUR_EVENT = 'nh-tour-start';
export function startTour(): void {
  window.dispatchEvent(new Event(TOUR_EVENT));
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

function findBox(targets: string[]): Box | null {
  for (const selector of targets) {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  }
  return null;
}

const same = (a: Box | null, b: Box | null): boolean =>
  a === b || (a !== null && b !== null && Math.abs(a.left - b.left) < 1 && Math.abs(a.top - b.top) < 1 && Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1);

const CARD_W = 340;
const EDGE = 12;
const PAD = 6;

export function Tour({ index, hasSession, onStep, onClose }: { index: number; hasSession: boolean; onStep: (next: number) => void; onClose: () => void }) {
  const step = TOUR_STEPS[index];
  const last = index === TOUR_STEPS.length - 1;
  const [box, setBox] = useState<Box | null>(null);
  const next = useRef<HTMLButtonElement>(null);

  // 화면이 바뀌고 대화 창이 미끄러져 들어오는 동안 자리가 변하므로 잠깐씩 다시 잰다.
  useLayoutEffect(() => {
    const measure = (): void => setBox((prev) => {
      const found = findBox(step.targets);
      return same(prev, found) ? prev : found;
    });
    measure();
    const timer = window.setInterval(measure, 150);
    window.addEventListener('resize', measure);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('resize', measure);
    };
  }, [step]);

  useEffect(() => {
    next.current?.focus();
  }, [index]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
      else if (event.key === 'ArrowRight' && !last) onStep(index + 1);
      else if (event.key === 'ArrowLeft' && index > 0) onStep(index - 1);
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [index, last, onStep, onClose]);

  const W = window.innerWidth;
  const H = window.innerHeight;
  const width = Math.min(CARD_W, W - EDGE * 2);
  let card: CSSProperties;
  if (!box) {
    card = { left: (W - width) / 2, top: '50%', transform: 'translateY(-50%)', width };
  } else {
    const left = Math.max(EDGE, Math.min(W - width - EDGE, box.left + box.width / 2 - width / 2));
    const above = box.top;
    const below = H - (box.top + box.height);
    if (Math.max(above, below) < 190) {
      // 짚은 자리가 화면을 거의 다 차지하면 그 안 아래쪽에 둔다.
      card = { left, bottom: EDGE + 8, width };
    } else if (below >= above) {
      card = { left, top: box.top + box.height + PAD + 10, width };
    } else {
      card = { left, bottom: H - box.top + PAD + 10, width };
    }
  }

  return (
    <div className="tour" role="dialog" aria-modal="true" aria-label="사용법 둘러보기">
      {box ? (
        <div className="tour-ring" style={{ left: box.left - PAD, top: box.top - PAD, width: box.width + PAD * 2, height: box.height + PAD * 2 }} />
      ) : (
        <div className="tour-dim" />
      )}
      <section className="tour-card" style={card}>
        <div className="tour-head">
          <b>{step.title}</b>
          <span className="tour-count">
            {index + 1} / {TOUR_STEPS.length}
          </span>
          <button type="button" className="tour-close" aria-label="둘러보기 닫기" title="닫기(Esc)" onClick={onClose}>
            ×
          </button>
        </div>
        {step.lines.map((line) => (
          <p key={line}>{line}</p>
        ))}
        {step.needsSession && !hasSession && <p className="tour-note">세션이 생기면 이 자리에 보여요.</p>}
        <div className="tour-actions">
          {index > 0 && (
            <button type="button" className="tour-btn" onClick={() => onStep(index - 1)}>
              이전
            </button>
          )}
          <span className="grow" />
          <button type="button" className="tour-btn main" ref={next} onClick={() => (last ? onClose() : onStep(index + 1))}>
            {last ? '끝' : '다음'}
          </button>
        </div>
      </section>
    </div>
  );
}
