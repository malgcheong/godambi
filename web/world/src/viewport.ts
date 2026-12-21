// 화면 크기를 재서 화면 층(3D 그림·이름표 층·버튼 층)의 폭과 높이를 직접 정한다.
//
// 아이패드 크롬(WebKit)에서 기기를 돌린 뒤, 브라우저가 알려 주는 크기 값들이 저마다 따로 옛 값에 멈춘다.
// 실측(화면 768×1024, 위쪽 막대 138):
//   11-19 23:59 실제 세로(768×886): 창 768×630 · 문서 1024×630           → 창 폭만 새 값
//   11-20 00:13 실제 가로(1024×630): 창 768×630 · 문서 768×886 · 보이는 곳 768×630 · 각도 0(세로)
//                                                                         → 창 높이·보이는 곳 높이만 새 값, 기기 각도도 옛 값
//   11-20 00:14 같은 가로 + 키보드: 문서 1024×151 · 각도 가로            → 문서 값과 각도가 뒤늦게 따라옴
// 어느 한 값만 믿을 수 없다. 대신 「돌리면 새 값으로 바뀐 것은 새 방향을 가리킨다」는 점을 쓴다:
// 값마다 지난번과 비교해서, 이번에 바뀐 값이 가리키는 방향을 지금 방향으로 정한다(바뀌지 않은 값은 옛 값일 수 있어 무시).
// 방향이 정해지면 폭은 화면의 그 방향 변, 높이는 그 방향과 맞는 높이 값(없으면 그 방향에서 배운 위쪽 막대를 뺀 값)을 쓴다.
//
// 창이 화면 한 변을 꽉 채우지 않거나(분할 화면) 기기 각도가 없는 기기(데스크톱)는 창 값을 그대로 쓴다.
// 잰 값은 CSS 변수(--app-w, --app-h)로 넣어 층 크기를 정한다(「창 전체를 채워라」 는 옛 크기에 멈췄다).
//
// 키보드: 글 칸에 초점이 있고 높이 값 중 하나가 크게 줄면, 버튼·대화 창 층만(.ui 의 top·height) 그 높이에 맞춘다.
// 3D 장면은 그대로 둬서 찌그러지지 않게 한다.

export interface ViewSize {
  w: number;
  h: number;
}

type Listener = (size: ViewSize) => void;
type Orient = '세로' | '가로';

interface Sample {
  iw: number;
  ih: number;
  cw: number;
  ch: number;
  vw: number | null;
  vh: number | null;
  vtop: number;
  vscale: number;
  angle: number | null;
  media: Orient;
  screenType: string | null;
}

function sample(): Sample {
  const doc = document.documentElement;
  const vv = window.visualViewport;
  const angle = typeof window.orientation === 'number' ? window.orientation : null;
  return {
    iw: Math.round(window.innerWidth),
    ih: Math.round(window.innerHeight),
    cw: doc.clientWidth,
    ch: doc.clientHeight,
    vw: vv ? Math.round(vv.width) : null,
    vh: vv ? Math.round(vv.height) : null,
    vtop: vv ? Math.max(0, Math.round(vv.offsetTop)) : 0,
    vscale: vv ? vv.scale : 1,
    angle,
    media: window.matchMedia('(orientation: landscape)').matches ? '가로' : '세로',
    screenType: screen.orientation?.type ?? null,
  };
}

function editing(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || el.isContentEditable) return true;
  if (tag !== 'INPUT') return false;
  const type = (el as HTMLInputElement).type;
  return !['button', 'checkbox', 'radio', 'range', 'color', 'file', 'submit', 'reset', 'image'].includes(type);
}

const near = (a: number, b: number): boolean => Math.abs(a - b) <= 2;
function sides(): { short: number; long: number } {
  return { short: Math.min(screen.width, screen.height), long: Math.max(screen.width, screen.height) };
}

// 값 하나가 가리키는 방향(가리키지 않으면 null). 높이 값은 키보드가 뜨면 줄어들어 가로처럼 보이므로 글 쓰는 동안은 쓰지 않는다.
function widthVote(w: number | null): Orient | null {
  if (w === null) return null;
  const { short, long } = sides();
  return near(w, short) ? '세로' : near(w, long) ? '가로' : null;
}
function heightVote(h: number | null, typing: boolean): Orient | null {
  if (h === null || typing) return null;
  const { short, long } = sides();
  // 세로 높이 = 긴 변 − 막대(짧은 변보다 크다), 가로 높이 = 짧은 변 − 막대(짧은 변보다 작다). 막대는 300 미만으로 본다.
  if (h > short + 2 && h <= long + 2) return '세로';
  if (h < short - 2 && h >= short - 300) return '가로';
  return null;
}

const SIGNALS = ['창 폭', '창 높이', '문서 폭', '문서 높이', '보이는 곳 폭', '보이는 곳 높이', '각도', '미디어', '화면 방향'] as const;
type Signal = (typeof SIGNALS)[number];

function votes(s: Sample, typing: boolean): Record<Signal, { raw: string; vote: Orient | null }> {
  return {
    '창 폭': { raw: `${s.iw}`, vote: widthVote(s.iw) },
    '창 높이': { raw: `${s.ih}`, vote: heightVote(s.ih, typing) },
    '문서 폭': { raw: `${s.cw}`, vote: widthVote(s.cw) },
    '문서 높이': { raw: `${s.ch}`, vote: heightVote(s.ch, typing) },
    '보이는 곳 폭': { raw: `${s.vw}`, vote: s.vscale > 1.02 ? null : widthVote(s.vw) },
    '보이는 곳 높이': { raw: `${s.vh}`, vote: s.vscale > 1.02 ? null : heightVote(s.vh, typing) },
    '각도': { raw: `${s.angle}`, vote: s.angle === null ? null : Math.abs(s.angle) === 90 ? '가로' : '세로' },
    // 미디어 방향은 문서 폭·높이를 견준 값이다. 키보드가 문서 높이를 줄이는 브라우저(아이폰 크롬)에서는 세로로 든 채 「가로」가 되므로 글 쓰는 동안은 쓰지 않는다.
    '미디어': { raw: s.media, vote: typing ? null : s.media },
    '화면 방향': {
      raw: `${s.screenType}`,
      vote: s.screenType === null ? null : s.screenType.startsWith('landscape') ? '가로' : '세로',
    },
  };
}

// 지난번 값(바뀐 것을 찾으려고), 지금 방향, 방향마다 배운 위쪽 막대 높이.
let prevRaw: Partial<Record<Signal, string>> = {};
let orient: Orient | null = null;
let because = '';
const bar: Partial<Record<Orient, number>> = {};

function pick(list: Orient[]): Orient | null {
  const land = list.filter((o) => o === '가로').length;
  const port = list.length - land;
  return land > port ? '가로' : port > land ? '세로' : null;
}

interface UiBox {
  top: number;
  h: number;
}
interface Reading {
  size: ViewSize;
  ui: UiBox;
  how: string;
  disagree: boolean;
  s: Sample;
  // 키보드가 내려가는 중(글 칸에서 초점이 빠진 직후).
  leaving: boolean;
}

// 키보드로 보이는 곳이 이만큼 넘게 줄었을 때만 키보드로 본다(주소 막대가 접히는 정도는 무시).
const KEYBOARD_MIN = 80;
function keyboardBox(s: Sample, h: number, typing: boolean): UiBox | null {
  if (!typing || s.vscale > 1.02) return null;
  // 키보드가 줄인 높이는 값마다 따로 늦게 온다(00:14 실측: 문서 높이만 151). 줄어든 값 중 가장 작은 것을 쓴다.
  const shrunk = [s.ih, s.ch, s.vh].filter((v): v is number => v !== null && v >= 80 && v < h - KEYBOARD_MIN);
  if (!shrunk.length) return null;
  return { top: s.vtop, h: Math.min(...shrunk) };
}

// 글 칸에서 초점이 빠진 뒤에도 키보드는 잠깐 더 떠 있다. 그동안 줄어든 높이를 「가로」로 읽지 않게 조금 더 글 쓰는 중으로 본다.
const TYPING_GRACE = 1500;
let typedAt = -Infinity;
// 글 칸에서 초점이 빠지면 키보드가 내려가기 시작한다. 아이폰은 보이는 곳 높이를 키보드가 다 내려간 뒤에야 새 값으로 알려 줘서,
// 그 신호를 기다리면 버튼·대화 창 층이 한 박자 늦게 늘어난다. 초점이 빠진 때부터 이만큼은 줄어든 높이를 믿지 않고 층을 바로 전체 높이로 편다.
// 이 시간이 지나도 높이가 줄어든 채면(키보드가 실제로는 안 내려간 경우) 다시 키보드 위로 맞춘다.
const KEYBOARD_LEAVE = 1000;
let leavingUntil = -Infinity;
// 아이폰 앱은 키보드가 내려가기 시작하는 순간을 직접 알려 준다(ios WorldScreen.swift 의 godambi-keyboard).
// 실제 아이폰에서는 「완료」 로 키보드를 내려도 초점이 제때 빠지지 않아 위의 방법이 먹지 않았다(12-21 화면 녹화: 0.5초쯤 줄어든 채 따라 내려감).
// 초점이 글 칸에 남아 있어도 이 시간 동안은 내려가는 중으로 본다.
let appHideUntil = -Infinity;

function read(): Reading {
  const s = sample();
  const now = performance.now();
  if (editing()) {
    typedAt = now;
    leavingUntil = -Infinity;
  }
  const typing = now - typedAt < TYPING_GRACE;
  const leaving = now < leavingUntil || now < appHideUntil;
  const v = votes(s, typing);
  const { short, long } = sides();
  const fullScreen = s.angle !== null && navigator.maxTouchPoints > 0 && [s.iw, s.cw].some((w) => widthVote(w) !== null);

  // 바뀐 값이 가리키는 방향을 지금 방향으로.
  const changed = SIGNALS.filter((k) => prevRaw[k] !== undefined && prevRaw[k] !== v[k].raw && v[k].vote !== null);
  prevRaw = Object.fromEntries(SIGNALS.map((k) => [k, v[k].raw]));
  const all = SIGNALS.map((k) => v[k].vote).filter((o): o is Orient => o !== null);
  if (orient === null) {
    orient = pick(all) ?? (s.iw > s.ih ? '가로' : '세로');
    because = '처음';
  } else if (changed.length) {
    const next = pick(changed.map((k) => v[k].vote as Orient));
    if (next && next !== orient) {
      orient = next;
      because = `바뀐 값: ${changed.filter((k) => v[k].vote === next).join('·')}`;
    }
  }
  const disagree = all.some((o) => o !== orient);

  if (!fullScreen) {
    // 분할 화면·데스크톱: 창 값. 보이는 곳이 더 크면 그것(창 높이만 옛 값인 경우).
    let h = Math.max(1, s.ih);
    let how = '창';
    if (s.vh !== null && s.vscale <= 1.02 && s.vh > h + 2 && !typing) {
      h = s.vh;
      how = '보이는 곳';
    }
    const size = { w: Math.max(1, s.iw), h };
    return { size, ui: keyboardBox(s, h, typing) ?? { top: 0, h }, how, disagree: false, s, leaving };
  }

  const side = orient === '가로' ? short : long;
  const w = orient === '가로' ? long : short;
  // 높이: 이 방향을 가리키는 높이 값이 있으면 그중 큰 것(새 값)을 쓰고 막대를 배운다. 없으면 배운 막대로 어림.
  const fresh = [s.ih, s.vh, s.ch].filter((h): h is number => h !== null && heightVote(h, typing) === orient);
  let h: number;
  let how: string;
  if (fresh.length) {
    h = Math.max(...fresh);
    bar[orient] = side - h;
    how = '맞는 높이';
  } else {
    const other: Orient = orient === '가로' ? '세로' : '가로';
    const b = bar[orient] ?? bar[other];
    if (b !== undefined) {
      h = side - b;
      how = '어림';
    } else {
      h = Math.max(1, s.ih);
      how = '창';
    }
  }
  return { size: { w, h }, ui: keyboardBox(s, h, typing) ?? { top: 0, h }, how, disagree, s, leaving };
}

const first = read();
let size = first.size;
let ui = first.ui;
let mismatch: string | null = null;
let lastBody = '';
const listeners = new Set<Listener>();

// 버튼·대화 창 층의 자리와 높이는 그 층(.ui)에 직접 준다.
// 문서 뿌리의 CSS 변수로 주면 바꿀 때마다 브라우저가 문서의 모든 요소 스타일을 다시 계산한다. 대화가 길면 그동안 화면이 멈춘다
// (12-22 실측, 대화 150줄: 맥 웹킷에서 변수 206ms · 직접 1ms. 아이폰에서는 키보드가 뜰 때 1.3초, 내릴 때 0.8초 멈췄다.
//  키보드가 뜬 뒤 글 칸이 한동안 가려지고, 내린 뒤 대화 창이 늦게 펴지던 까닭이다).
function applyUi(): void {
  const el = document.querySelector<HTMLElement>('.ui');
  if (!el) return;
  const top = `${ui.top}px`;
  const h = `${ui.h}px`;
  if (el.style.top !== top) el.style.top = top;
  if (el.style.height !== h) el.style.height = h;
}

let appliedW = -1;
let appliedH = -1;
function applyVars(): void {
  // 같은 값이면 다시 넣지 않는다(뿌리 변수는 넣을 때마다 문서 전체를 다시 계산하게 한다).
  if (size.w !== appliedW || size.h !== appliedH) {
    const root = document.documentElement.style;
    root.setProperty('--app-w', `${size.w}px`);
    root.setProperty('--app-h', `${size.h}px`);
    appliedW = size.w;
    appliedH = size.h;
  }
  applyUi();
}

// 값들이 서로 다른 방향을 가리키면(또는 어림했으면) 그때 숫자를 개발자 콘솔에 남긴다(화면에는 띄우지 않는다, 11-27). 무엇이 옛 값이었는지 가르는 증거다.
function detect(r: Reading): void {
  if (!r.disagree && r.how !== '어림') return;
  const s = r.s;
  const body =
    `판단 ${orient}(${because}) · 창 ${s.iw}×${s.ih} · 문서 ${s.cw}×${s.ch}` +
    (s.vw !== null ? ` · 보이는 곳 ${s.vw}×${s.vh}` : '') +
    ` · 각도 ${s.angle} · 미디어 ${s.media} · 화면 방향 ${s.screenType ?? '-'}` +
    ` · 적용 ${r.size.w}×${r.size.h}(${r.how})` +
    (r.ui.h !== r.size.h ? ` · 키보드 위 ${r.ui.h}` : '');
  if (body === lastBody) return;
  lastBody = body;
  mismatch = `화면 크기 어긋남 ${new Date().toTimeString().slice(0, 8)} · ${body}`;
  console.warn(mismatch);
}
detect(first);

function check(): void {
  const r = read();
  detect(r);
  // 키보드가 떠 있는 동안 방향이 그대로면 장면 크기는 키보드 뜨기 전 값을 지킨다.
  const next = (r.ui.h !== r.size.h || r.leaving) && r.size.w === size.w ? size : r.size;
  // 키보드가 내려가는 중이면 층을 바로 문서 맨 위부터 전체 높이로 편다.
  // 키보드가 떠 있는 동안 브라우저가 밀어 올린 문서는 키보드와 같이 제자리로 내려온다. 그래서 층 아래 끝이 키보드 위를 따라 내려가고, 위에 방이 비치지 않는다.
  // (밀린 자리(top)를 지키면 층 윗변이 화면 가운데까지 따라 내려온다.)
  const box = r.leaving ? { top: 0, h: next.h } : r.ui;
  const sizeChanged = next.w !== size.w || next.h !== size.h;
  if (!sizeChanged && box.top === ui.top && box.h === ui.h) {
    // 층이 나중에 생겼거나 다시 만들어졌으면 지금 값을 준다.
    applyUi();
    return;
  }
  size = next;
  ui = box;
  applyVars();
  if (sizeChanged) listeners.forEach((listener) => listener(size));
}

let burst: number[] = [];
function checkSoon(): void {
  burst.forEach((id) => window.clearTimeout(id));
  check();
  burst = [100, 300, 600, 1000].map((ms) => window.setTimeout(check, ms));
}

applyVars();
window.addEventListener('resize', checkSoon);
window.addEventListener('orientationchange', checkSoon);
window.addEventListener('pageshow', checkSoon);
screen.orientation?.addEventListener?.('change', checkSoon);
window.visualViewport?.addEventListener('resize', checkSoon);
// 키보드가 뜨는 동안 브라우저가 문서를 밀어 올리면(scroll) 버튼·대화 창 층도 따라 내려야 한다.
window.visualViewport?.addEventListener('scroll', check);
// 글 칸을 누르거나 떠날 때: 키보드는 조금 늦게 올라오고 내려가므로 몇 번 더 잰다.
document.addEventListener('focusin', checkSoon);
document.addEventListener('focusout', () =>
  window.setTimeout(() => {
    // 다른 글 칸으로 옮겨 간 것이면 키보드는 그대로다.
    if (!editing()) leavingUntil = performance.now() + KEYBOARD_LEAVE;
    checkSoon();
  }, 0),
);
window.addEventListener('godambi-keyboard', (event) => {
  const hide = (event as CustomEvent<string>).detail === 'hide';
  appHideUntil = hide ? performance.now() + KEYBOARD_LEAVE : -Infinity;
  // 다시 올라오면 내려가는 중이 아니다(초점이 안 빠졌으면 focusin 도 오지 않는다).
  if (!hide) leavingUntil = -Infinity;
  checkSoon();
});
// 신호가 아예 오지 않는 경우를 위한 안전망(값 몇 개를 읽을 뿐이라 부담이 없다).
// 바뀐 값을 놓치지 않게 0.5초마다 잰다(값이 바뀐 순간을 잡아야 방향을 가릴 수 있다).
window.setInterval(check, 500);

export function viewSize(): ViewSize {
  return size;
}

export function onViewSize(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

