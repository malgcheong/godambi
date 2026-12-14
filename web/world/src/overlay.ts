// 이름표와 말풍선. 3D 지점을 화면 좌표로 옮겨 HTML 로 그린다(한글이 또렷하게 나온다).
// 말풍선끼리, 또는 남의 이름표와 겹치면 옆으로 조금 비키거나 위로 밀어 올리고 가는 줄로 주인과 이어 준다.

import { countdown, etaLine, etaOf, subscribeProgress } from './eta';
import { growthLabel, growthOf, subscribeGrowth } from './growth';
import type { Bubble } from './sim';

interface Entry {
  root: HTMLDivElement;
  tag: HTMLDivElement;
  // 이름 글자와, 그 옆의 남은 시간(「4:32」).
  label: HTMLSpanElement;
  time: HTMLSpanElement;
  // 마지막으로 그린 남은 시간(같으면 DOM 을 건드리지 않는다).
  timeSig: string;
  // 이름 옆의 「기억 3」: 이 수달이 일하는 서랍에 쌓인 기억·맡은 매뉴얼 수.
  grow: HTMLSpanElement;
  // 이름표 모서리의 점: 일을 끝냈는데 아직 보지 않았다.
  // 말풍선을 옮기는 틀(위치만 맡는다. 튀어나오는 움직임은 안쪽 말풍선이 맡는다).
  lift: HTMLDivElement;
  bubble: HTMLDivElement;
  leader: HTMLDivElement;
  // 마지막으로 그린 말풍선 내용(같으면 DOM 을 건드리지 않는다).
  signature: string;
  name: string;
  accent: string;
  selected: boolean;
  // 머리 위 기준점(화면 픽셀).
  x: number;
  y: number;
  // 잰 크기. 내용이 바뀔 때만 다시 잰다.
  tagW: number;
  tagH: number;
  bubbleW: number;
  bubbleH: number;
  measure: boolean;
  // 지금 밀어 올린 높이와 옆으로 비킨 거리, 그리고 가려는 값.
  up: number;
  dx: number;
  wantUp: number;
  wantDx: number;
  // 이름표끼리 겹칠 때 뒤쪽 이름표를 밀어 올린 높이와 가려는 값.
  tagUp: number;
  wantTagUp: number;
  // 말풍선이 막 나타났다(미끄러지지 않고 제자리에서 나타나야 한다).
  fresh: boolean;
  // 새 자리로 미끄러져 가는 중인가.
  chasing: boolean;
  applied: string;
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const GAP = 6;
const EDGE = 8;

function overlaps(a: Box, b: Box, pad: number): boolean {
  return a.left < b.right + pad && a.right > b.left - pad && a.top < b.bottom + pad && a.bottom > b.top - pad;
}

// 위로 비켜야 하는 상대인가. 이미 그 위로 clear 만큼 띄워 올라앉은 상대는 뺀다
// (여유 pad 가 clear 보다 클 때 같은 상대에 걸려 그 위의 것을 못 보고 멈추지 않게).
function blocks(box: Box, other: Box, pad: number, clear: number): boolean {
  return overlaps(box, other, pad) && box.bottom > other.top - clear + 0.01;
}

// CSS 픽셀 값을 실제 픽셀 격자에 맞춘다.
function snap(value: number): number {
  const ratio = window.devicePixelRatio || 1;
  return Math.round(value * ratio) / ratio;
}

export class Overlay {
  private entries = new Map<string, Entry>();
  // 마지막 layout 에서 이름표와 말풍선이 차지한 칸(화면 좌표). 도토 말풍선이 이걸 피해 위로 비킨다.
  private taken: Box[] = [];

  // 이 칸이 이름표·말풍선과 겹치지 않으려면 위로 얼마나 올려야 하나(px). 화면 위로 넘어가면 그만 올린다.
  liftClear(box: Box, pad = 3): number {
    let up = 0;
    for (let pass = 0; pass < 10; pass++) {
      const top = box.top - up;
      const bottom = box.bottom - up;
      const blocker = this.taken.find((b) => overlaps({ left: box.left, right: box.right, top, bottom }, b, pad));
      if (!blocker) break;
      const next = box.bottom - (blocker.top - 5);
      if (box.top - next < EDGE || next <= up) break;
      up = next;
    }
    return up;
  }

  constructor(private readonly host: HTMLElement) {
    // 남은 시간은 그리기와 따로 고친다(가만히 있는 화면은 다시 그리지 않으므로).
    // 초가 바뀌는 때를 놓치지 않게 1초보다 자주 본다. 글자가 같으면 DOM 을 건드리지 않는다.
    window.setInterval(() => this.paintProgress(), 250);
    subscribeProgress(() => this.paintProgress());
    subscribeGrowth(() => this.paintGrowth());
  }

  // 화면의 한 점 아래에 있는 이름표의 주인. 이름표 층은 클릭을 통과시키므로(방을 끌어 옮기기 위해)
  // 방 쪽 고르기가 이걸로 이름표도 캐릭터처럼 맞힌다. 겹치면 위에 그려진 것(고른 사람, 화면 앞쪽 사람)을 고른다.
  tagAt(clientX: number, clientY: number, allow: (id: string) => boolean): string | null {
    return this.tagsAt(clientX, clientY, allow)[0] ?? null;
  }

  // 그 점 아래의 이름표 주인 전부. 위에 그려진 것부터.
  tagsAt(clientX: number, clientY: number, allow: (id: string) => boolean): string[] {
    const found: { id: string; z: number }[] = [];
    for (const [id, entry] of this.entries) {
      if (!allow(id)) continue;
      const rect = entry.tag.getBoundingClientRect();
      if (rect.width === 0 || clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) continue;
      found.push({ id, z: Number(entry.root.style.zIndex) || 0 });
    }
    return found.sort((a, b) => b.z - a.z).map((f) => f.id);
  }

  // 마우스 아래에서 다음에 골라질 사람. 이름표를 맨 위로 올려 누가 골라질지 보이게 한다.
  private hoverId: string | null = null;
  setHover(id: string | null): void {
    if (id === this.hoverId) return;
    if (this.hoverId) this.entries.get(this.hoverId)?.root.classList.remove('hovered');
    this.hoverId = id;
    if (id) this.entries.get(id)?.root.classList.add('hovered');
  }

  private paintGrowth(): void {
    for (const [id, entry] of this.entries) {
      const g = growthOf(id);
      const text = g ? growthLabel(g) : '';
      if (text === entry.grow.textContent) continue;
      entry.grow.textContent = text;
      entry.grow.hidden = text === '';
      entry.grow.title = g ? `일하는 주제에 쌓인 기억 ${g.memories}개${g.manuals ? ` · 맡은 매뉴얼 ${g.manuals}편` : ''}` : '';
      entry.measure = true;
    }
  }

  private paintProgress(): void {
    const now = performance.now();
    for (const [id, entry] of this.entries) {
      const view = etaOf(id, now);
      const text = view ? countdown(view) : null;
      const line = view ? etaLine(view) : '';
      const sig = text === null ? `|${line}` : `${text}|${view!.over}|${view!.paused}|${line}`;
      if (sig === entry.timeSig) continue;
      entry.timeSig = sig;
      if (line) entry.tag.title = line;
      else entry.tag.removeAttribute('title');
      // 글자 수가 바뀌면 이름표 너비가 바뀐다(말풍선 자리를 다시 잡는다).
      if ((text?.length ?? 0) !== (entry.time.textContent?.length ?? 0) || entry.time.hidden !== (text === null)) entry.measure = true;
      entry.time.hidden = text === null;
      entry.time.textContent = text ?? '';
      entry.time.classList.toggle('over', !!view?.over);
      entry.time.classList.toggle('paused', !!view && view.paused !== null);
    }
  }

  // 지금 있는 구성원에 맞춰 표지를 만들거나 없앤다.
  sync(ids: string[]): void {
    for (const [id, entry] of this.entries) {
      if (!ids.includes(id)) {
        entry.root.remove();
        this.entries.delete(id);
      }
    }
    for (const id of ids) {
      if (this.entries.has(id)) continue;
      const root = document.createElement('div');
      root.className = 'actor';
      const leader = document.createElement('div');
      leader.className = 'leader';
      leader.hidden = true;
      const lift = document.createElement('div');
      lift.className = 'lift';
      const bubble = document.createElement('div');
      bubble.className = 'bubble';
      bubble.hidden = true;
      lift.append(bubble);
      const tag = document.createElement('div');
      tag.className = 'tag';
      const label = document.createElement('span');
      const time = document.createElement('span');
      time.className = 'tag-time';
      time.hidden = true;
      const grow = document.createElement('span');
      grow.className = 'tag-grow';
      grow.hidden = true;
      tag.append(label, grow, time);
      root.append(leader, lift, tag);
      this.host.append(root);
      this.entries.set(id, {
        root,
        tag,
        label,
        time,
        timeSig: '',
        grow,
        lift,
        bubble,
        leader,
        signature: '',
        name: '',
        accent: '',
        selected: false,
        x: 0,
        y: 0,
        tagUp: 0,
        wantTagUp: 0,
        tagW: 40,
        tagH: 22,
        bubbleW: 0,
        bubbleH: 0,
        measure: true,
        up: 0,
        dx: 0,
        wantUp: 0,
        wantDx: 0,
        fresh: true,
        chasing: false,
        applied: '',
      });
    }
    this.paintGrowth();
  }

  // 한 사람의 위치와 내용을 받는다. 실제 배치는 모두 받은 뒤 `layout` 에서 한다.
  update(id: string, x: number, y: number, name: string, accent: string, selected: boolean, bubble: Bubble | null): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.x = x;
    entry.y = y;
    entry.root.style.transform = `translate3d(${snap(x)}px, ${snap(y)}px, 0)`;
    // 화면 아래쪽(앞)에 있는 사람이 위에 그려지게 한다. 고른 사람은 맨 위.
    entry.root.style.zIndex = String(id === this.hoverId ? 100001 : selected ? 100000 : Math.round(y));
    if (entry.name !== name) {
      entry.name = name;
      entry.label.textContent = name;
      entry.measure = true;
    }
    if (entry.accent !== accent) {
      entry.accent = accent;
      entry.root.style.setProperty('--accent', accent);
    }
    if (entry.selected !== selected) {
      entry.selected = selected;
      entry.root.classList.toggle('selected', selected);
    }

    const signature = bubble ? `${bubble.style}|${bubble.tone}|${bubble.text}` : '';
    if (signature === entry.signature) return;
    const hadBubble = entry.signature !== '';
    const sameKind = hadBubble && bubble !== null && entry.signature.startsWith(`${bubble.style}|${bubble.tone}|`);
    entry.signature = signature;
    const el = entry.bubble;
    if (!bubble) {
      el.hidden = true;
      entry.leader.hidden = true;
      return;
    }
    if (!hadBubble) entry.fresh = true;
    el.hidden = false;
    const classes = ['bubble'];
    if (bubble.style === 'dots') classes.push('dots');
    if (bubble.style === 'sleep') classes.push('sleep');
    if (bubble.style === 'spin') classes.push('spin');
    if (bubble.tone === 'alert') classes.push('alert');
    if (bubble.tone === 'done') classes.push('done');
    if (bubble.tone === 'error') classes.push('error');
    const className = classes.join(' ');
    if (el.className !== className) el.className = className;
    // 종류가 바뀔 때만 튀어나오는 움직임을 다시 튼다(글자만 바뀔 때는 깜빡이지 않게).
    if (!sameKind) {
      el.style.animation = 'none';
      void el.offsetWidth;
      el.style.animation = '';
    }

    if (bubble.style === 'dots') {
      // 점 셋을 늘 그려 두고, 시뮬레이션이 알려 준 개수만큼만 진하게 켠다(너비가 흔들리지 않는다).
      if (el.childElementCount !== 3 || el.firstElementChild?.tagName !== 'I') {
        el.replaceChildren();
        for (let i = 0; i < 3; i++) el.append(document.createElement('i'));
        entry.measure = true;
      }
      Array.from(el.children).forEach((dot, i) => dot.classList.toggle('on', i < bubble.text.length));
      return;
    }

    el.replaceChildren();
    entry.measure = true;
    if (bubble.style === 'sleep') {
      for (const ch of ['z', 'Z']) {
        const span = document.createElement('span');
        span.textContent = ch;
        el.append(span);
      }
      return;
    }
    // 글은 두 줄까지만 보이고 넘치면 말줄임표로 끝난다.
    const text = document.createElement('span');
    text.className = 'txt';
    if (bubble.style === 'tool' && bubble.tool && bubble.text.startsWith(bubble.tool)) {
      const chip = document.createElement('span');
      chip.className = 'tool';
      chip.textContent = bubble.tool;
      text.append(chip, document.createTextNode(bubble.text.slice(bubble.tool.length).trim()));
    } else {
      text.textContent = bubble.text;
    }
    // 뒤에서 작업이 도는 중: 글 앞에 도는 고리를 붙인다.
    if (bubble.style === 'spin') el.append(document.createElement('i'));
    el.append(text);
  }

  // 말풍선을 서로 겹치지 않게 놓는다. 아직 제자리를 찾아 움직이는 중이면 true 를 돌려준다.
  layout(dt: number, viewW: number): boolean {
    const all = Array.from(this.entries.values());
    for (const entry of all) {
      if (!entry.measure) continue;
      entry.measure = false;
      entry.tagW = entry.tag.offsetWidth || entry.tagW;
      entry.tagH = entry.tag.offsetHeight || entry.tagH;
      if (!entry.bubble.hidden) {
        entry.bubbleW = entry.lift.offsetWidth;
        entry.bubbleH = entry.lift.offsetHeight;
      }
    }

    // 이름표끼리 겹치면 뒤에 있는(화면 위쪽) 사람의 이름표가 위로 비킨다. 고른 사람과 앞사람은 제자리다.
    const tags: { owner: Entry; box: Box }[] = [];
    for (const entry of [...all].sort((a, b) => Number(b.selected) - Number(a.selected) || b.y - a.y)) {
      const left = entry.x - entry.tagW / 2;
      const right = entry.x + entry.tagW / 2;
      // 이미 올라가 있던 이름표는 넉넉히 비어야 내려온다(경계에서 떨지 않게).
      const sticky = entry.wantTagUp > 0 ? 5 : 0;
      let up = 0;
      for (let pass = 0; pass < 10; pass++) {
        const box: Box = { left, right, top: entry.y - up - entry.tagH, bottom: entry.y - up };
        const blocker = tags.find((t) => blocks(box, t.box, 1 + sticky, 3));
        if (!blocker) break;
        const next = entry.y - (blocker.box.top - 3);
        if (next <= up || entry.y - next - entry.tagH < EDGE) break;
        up = next;
      }
      entry.wantTagUp = up;
      tags.push({ owner: entry, box: { left, right, top: entry.y - up - entry.tagH, bottom: entry.y - up } });
    }
    // 앞에 있는(화면 아래쪽) 사람과 고른 사람의 말풍선이 제자리를 먼저 차지하고, 뒤쪽 것이 위로 비킨다.
    const speaking = all
      .filter((entry) => !entry.bubble.hidden && entry.bubbleW > 0)
      .sort((a, b) => Number(b.selected) - Number(a.selected) || b.y - a.y);
    const placed: Box[] = [];
    for (const entry of speaking) {
      const half = entry.bubbleW / 2;
      // 화면 밖으로 나가지 않게 옆으로 비킨다(꼬리는 주인을 계속 가리킨다).
      const limit = Math.max(0, half - 14);
      const clampX = (x: number): number => {
        const inView = Math.min(viewW - EDGE - half, Math.max(EDGE + half, x));
        return Math.min(entry.x + limit, Math.max(entry.x - limit, inView));
      };
      const base = entry.y - entry.wantTagUp - entry.tagH - GAP;
      // 이미 밀려 올라가 있던 말풍선은 넉넉히 비어야 내려온다(경계에서 오르내리며 떨지 않게).
      const sticky = entry.wantUp > 0 ? 7 : 0;
      // 가운데가 cx 일 때 위로 얼마나 올라가야 비는가.
      const liftAt = (cx: number): number => {
        let up = 0;
        for (let pass = 0; pass < 16; pass++) {
          const box: Box = { left: cx - half, right: cx + half, top: base - up - entry.bubbleH, bottom: base - up };
          let blocker: Box | null = null;
          for (const other of placed) {
            if (blocks(box, other, 3 + sticky, 5)) {
              blocker = other;
              break;
            }
          }
          if (!blocker) {
            for (const tagBox of tags) {
              if (tagBox.owner !== entry && blocks(box, tagBox.box, 2 + sticky, 5)) {
                blocker = tagBox.box;
                break;
              }
            }
          }
          if (!blocker) break;
          const next = base - (blocker.top - 5);
          // 화면 위로 넘어가게 되면 더 올리지 않는다(겹치더라도 보이는 쪽이 낫다).
          if (base - next - entry.bubbleH < EDGE || next <= up) break;
          up = next;
        }
        return up;
      };
      // 제자리에서 위로만 비키면 높이 쌓인다. 옆으로 조금 비킨 자리도 재 보고 덜 올라가는 쪽을 고른다.
      // 지금 쓰는 쪽은 넉넉히 봐줘서(12px) 두 자리 사이를 오가며 떨지 않게 한다.
      const home = clampX(entry.x);
      let cx = home;
      let up = liftAt(home);
      if (up > 0 && limit > 6) {
        let best = up + (Math.abs(home - entry.x - entry.wantDx) < 4 ? -12 : 0);
        for (const step of [-1, 1, -0.5, 0.5]) {
          const x = clampX(entry.x + step * limit);
          if (Math.abs(x - home) < 4) continue;
          const u = liftAt(x);
          const cost = u + Math.abs(x - home) * 0.3 + (Math.abs(x - entry.x - entry.wantDx) < 4 ? -12 : 0);
          if (cost < best) {
            best = cost;
            cx = x;
            up = u;
          }
        }
      }
      placed.push({ left: cx - half, right: cx + half, top: base - up - entry.bubbleH, bottom: base - up });
      entry.wantUp = up;
      entry.wantDx = cx - entry.x;
    }
    this.taken = [...tags.map((t) => t.box), ...placed];

    let moving = false;
    const ease = 1 - Math.exp(-dt * 16);
    for (const entry of all) {
      if (entry.tagUp !== entry.wantTagUp) {
        const gap = entry.wantTagUp - entry.tagUp;
        entry.tagUp = Math.abs(gap) < 0.5 ? entry.wantTagUp : entry.tagUp + gap * ease;
        entry.tag.style.bottom = `${snap(entry.tagUp)}px`;
        if (entry.tagUp !== entry.wantTagUp) moving = true;
      }
      if (entry.bubble.hidden) {
        entry.up = 0;
        entry.dx = 0;
        entry.fresh = true;
        continue;
      }
      if (entry.fresh) {
        entry.fresh = false;
        entry.up = entry.wantUp;
        entry.dx = entry.wantDx;
      } else {
        // 숨쉬기로 기준점이 조금씩 흔들리는 정도는 따라가지 않는다(가만히 있는 말풍선이 떨지 않게).
        const gapUp = entry.wantUp - entry.up;
        const gapDx = entry.wantDx - entry.dx;
        if (Math.abs(gapUp) > 2 || entry.chasing) entry.up = Math.abs(gapUp) < 0.5 ? entry.wantUp : entry.up + gapUp * ease;
        if (Math.abs(gapDx) > 2 || entry.chasing) entry.dx = Math.abs(gapDx) < 0.5 ? entry.wantDx : entry.dx + gapDx * ease;
        entry.chasing = (Math.abs(gapUp) > 2 || Math.abs(gapDx) > 2 || entry.chasing) && (entry.up !== entry.wantUp || entry.dx !== entry.wantDx);
        if (entry.chasing) moving = true;
      }
      const tagTop = entry.tagH + entry.tagUp;
      const applied = `${entry.up.toFixed(1)}|${entry.dx.toFixed(1)}|${tagTop.toFixed(1)}`;
      if (applied === entry.applied) continue;
      entry.applied = applied;
      entry.lift.style.bottom = `${tagTop + GAP}px`;
      entry.lift.style.transform = `translate(calc(-50% + ${snap(entry.dx)}px), ${snap(-entry.up)}px)`;
      entry.bubble.style.setProperty('--tail', `${(-entry.dx).toFixed(1)}px`);
      const lifted = entry.up > 3;
      entry.leader.hidden = !lifted;
      if (lifted) {
        entry.leader.style.bottom = `${tagTop + 1}px`;
        entry.leader.style.height = `${(entry.up + GAP - 2).toFixed(1)}px`;
      }
    }
    return moving;
  }
}
