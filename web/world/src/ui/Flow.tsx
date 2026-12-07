// 업무 흐름: 넘긴 일과 이어서 시킨 일로 이어진 업무들을 순서대로 그린다.
//
// 왼쪽에서 오른쪽으로 시작한 순서, 위아래 줄은 맡은 식구다. 업무마다 순서 번호를 붙이고,
// 넘긴 일은 실선 화살표, 이어서 시킨 일은 점선 화살표로 잇는다. 화살표는 늘 오른쪽(나중)으로 간다.

import { useEffect, useId, useMemo, useRef, type CSSProperties } from 'react';
import { Icon } from './Icon';
import { workTime } from './Usage';
import { memberName, type Member, type Task } from './state';
import { accentFor, phaseOf, taskDrag, titleOf, whenLabel } from './taskUtil';

// 카드에 보일 제목: 넘긴 일 카드의 「목표:」 머리는 뗀다.
function nodeTitle(text: string): string {
  return titleOf(text).replace(/^목표\s*[:：]\s*/, '');
}

// 꺾이는 곳을 둥글린 꺾은선.
function rounded(points: [number, number][], r = 8): string {
  let d = `M ${points[0][0]} ${points[0][1]}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = points[i - 1];
    const [cx, cy] = points[i];
    const [nx, ny] = points[i + 1];
    const inLen = Math.hypot(cx - px, cy - py);
    const outLen = Math.hypot(nx - cx, ny - cy);
    const k = Math.min(r, inLen / 2, outLen / 2);
    if (k < 0.5) {
      d += ` L ${cx} ${cy}`;
      continue;
    }
    const ax = cx - ((cx - px) / inLen) * k;
    const ay = cy - ((cy - py) / inLen) * k;
    const bx = cx + ((nx - cx) / outLen) * k;
    const by = cy + ((ny - cy) / outLen) * k;
    d += ` L ${ax} ${ay} Q ${cx} ${cy} ${bx} ${by}`;
  }
  const [lx, ly] = points[points.length - 1];
  return `${d} L ${lx} ${ly}`;
}

// 칸 크기(CSS 픽셀).
const NODE_W = 184;
const NODE_H = 90;
const GAP_X = 40;
const ROW = 124;
const LABEL_W = 78;
// 위 여백: 같은 줄에서 건너뛰는 화살표가 카드 위로 넘어갈 자리.
const PAD_TOP = 30;
const PAD = 12;

interface Edge {
  from: Task;
  to: Task;
  kind: 'handoff' | 'follow';
}

export interface FlowChartProps {
  tasks: Task[];
  members: Member[];
  // 지금 보고 있는 업무(강조).
  current?: number;
  onOpen: (id: number) => void;
}

export function FlowChart({ tasks, members, current, onOpen }: FlowChartProps) {
  const marker = useId().replace(/:/g, '');
  const layout = useMemo(() => {
    // 줄: 이 흐름에 나오는 식구를 식구 순서대로.
    const order = (id: string): number => {
      const i = members.findIndex((m) => m.id === id);
      return i < 0 ? members.length : i;
    };
    const lanes = [...new Set(tasks.map((t) => t.to))].sort((a, b) => order(a) - order(b));
    const column = new Map(tasks.map((t, i) => [t.id, i]));
    const laneOf = new Map(tasks.map((t) => [t.id, lanes.indexOf(t.to)]));
    const ids = new Set(tasks.map((t) => t.id));
    const edges: Edge[] = [];
    for (const task of tasks) {
      if (task.parent !== null && ids.has(task.parent)) edges.push({ from: tasks.find((t) => t.id === task.parent) as Task, to: task, kind: 'handoff' });
      if (task.follows !== null && ids.has(task.follows)) edges.push({ from: tasks.find((t) => t.id === task.follows) as Task, to: task, kind: 'follow' });
    }
    const x = (id: number): number => LABEL_W + PAD + (column.get(id) ?? 0) * (NODE_W + GAP_X);
    const y = (id: number): number => PAD_TOP + (laneOf.get(id) ?? 0) * ROW;
    const width = LABEL_W + PAD * 2 + tasks.length * (NODE_W + GAP_X) - GAP_X;
    const height = PAD_TOP + PAD + (lanes.length - 1) * ROW + NODE_H;
    return { lanes, edges, x, y, width, height, column, laneOf };
  }, [tasks, members]);

  const { lanes, edges, x, y, width, height, column, laneOf } = layout;
  // 지금 보고 있는 업무가 화면 밖이면 그 자리로 옮겨 둔다.
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = scroller.current;
    if (!box || current === undefined || !column.has(current)) return;
    const left = x(current);
    if (left + NODE_W > box.scrollLeft + box.clientWidth || left < box.scrollLeft + LABEL_W) {
      box.scrollLeft = Math.max(0, left - box.clientWidth / 2 + NODE_W / 2);
    }
  }, [current, column, x]);
  const kidsOpen = (task: Task): number => tasks.filter((t) => t.parent === task.id && t.status === 'open').length;

  // 화살표 길: 카드를 가로지르지 않게, 카드 사이의 빈 칸으로만 다닌다.
  // 바로 옆(같은 줄, 사이에 카드 없음)이면 곧게 잇고, 아니면 내 오른쪽 틈 → 받는 사람 줄 위의 틈 → 받는 카드 왼쪽으로 꺾는다.
  // 한 사람이 여러 일을 넘기면 같은 줄기에서 갈라져 나가 보인다.
  const path = (edge: Edge): string => {
    const a = edge.from.id;
    const b = edge.to.id;
    const sx = x(a) + NODE_W;
    const sy = y(a) + NODE_H / 2;
    const tx = x(b) - 4;
    const ty = y(b) + NODE_H / 2;
    const sameLane = laneOf.get(a) === laneOf.get(b);
    const between = tasks.some((t) => {
      const c = column.get(t.id) ?? 0;
      return laneOf.get(t.id) === laneOf.get(a) && c > (column.get(a) ?? 0) && c < (column.get(b) ?? 0);
    });
    if (sameLane && !between) return `M ${sx} ${sy} L ${tx} ${ty}`;
    const out = sx + 14;
    const into = x(b) - 18;
    const gap = y(b) - (ROW - NODE_H) / 2 - 1;
    return rounded([
      [sx, sy],
      [out, sy],
      [out, gap],
      [into, gap],
      [into, ty],
      [tx, ty],
    ]);
  };

  return (
    <div className="flow-scroll" ref={scroller}>
      <div className="flow-canvas" style={{ width, height }}>
        {lanes.map((id, i) => (
          <div
            key={id}
            className="flow-lane"
            style={{ top: PAD_TOP + i * ROW - (ROW - NODE_H) / 2, height: ROW, '--accent': accentFor(members, id) } as CSSProperties}
          >
            <span className="flow-lane-name">
              <span className="chip-dot" />
              {memberName(members, id)}
            </span>
          </div>
        ))}
        <svg className="flow-lines" width={width} height={height} aria-hidden="true">
          <defs>
            <marker id={`${marker}-arrow`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" className="flow-arrow" />
            </marker>
          </defs>
          {edges.map((edge) => (
            <path
              key={`${edge.from.id}-${edge.to.id}-${edge.kind}`}
              d={path(edge)}
              className={`flow-line ${edge.kind}`}
              markerEnd={`url(#${marker}-arrow)`}
            />
          ))}
        </svg>
        {tasks.map((task, i) => {
          const phase = phaseOf(task, kidsOpen(task));
          return (
            <button
              key={task.id}
              type="button"
              className={`flow-node ${phase.tone} ${task.id === current ? 'current' : ''}`}
              style={{ left: x(task.id), top: y(task.id), width: NODE_W, height: NODE_H, '--accent': accentFor(members, task.to) } as CSSProperties}
              onClick={() => onOpen(task.id)}
              {...taskDrag(task)}
              title={titleOf(task.text)}
            >
              <span className="flow-node-top">
                <span className="flow-step">{i + 1}</span>
                <span className="task-id">#{task.id}</span>
                <span className="flow-how">
                  {task.follows !== null && tasks.some((t) => t.id === task.follows)
                    ? '이어서'
                    : task.parent !== null && tasks.some((t) => t.id === task.parent)
                      ? '넘겨받음'
                      : task.from === null
                        ? '내가 시킴'
                        : ''}
                </span>
                <span className={`flow-dot ${phase.tone}`} title={phase.label} />
              </span>
              <span className="flow-title">{nodeTitle(task.text)}</span>
              <span className="flow-foot">
                {whenLabel(task.created_ms)}
                {task.work_ms > 0 ? ` · ${workTime(task.work_ms)}` : ''}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// 화살표 뜻 풀이.
export function FlowLegend() {
  return (
    <span className="flow-legend">
      <span>
        <svg width="26" height="8" aria-hidden="true">
          <line x1="1" y1="4" x2="25" y2="4" className="flow-line handoff" />
        </svg>
        넘긴 일
      </span>
      <span>
        <svg width="26" height="8" aria-hidden="true">
          <line x1="1" y1="4" x2="25" y2="4" className="flow-line follow" />
        </svg>
        이어서 시킨 일
      </span>
      <span>
        <span className="flow-step">1</span>
        시작한 순서
      </span>
    </span>
  );
}

// 마지막으로 움직인 시각(시작이나 끝 중 늦은 것).
function lastActivity(list: Task[]): number {
  return Math.max(...list.map((t) => Math.max(t.created_ms, t.ended_ms ?? 0)));
}

// 기본으로 보여 주는 기간.
const FLOW_DAYS = 30;

interface FlowsProps {
  groups: Map<number, Task[]>;
  members: Member[];
  showSingles: boolean;
  onOpen: (id: number) => void;
}

// 「흐름」 보기: 최근 흐름을 새것부터.
export function Flows({ groups, members, showSingles, onOpen }: FlowsProps) {
  const since = Date.now() - FLOW_DAYS * 24 * 3600 * 1000;
  const flows = [...groups.values()]
    .filter((list) => (showSingles || list.length > 1) && lastActivity(list) >= since)
    .sort((a, b) => lastActivity(b) - lastActivity(a));
  if (flows.length === 0) {
    return (
      <div className="empty flow-empty">
        아직 이어진 업무가 없어요. 세션이 다른 세션에게 일을 넘기거나, 업무 카드에서 「이어서 시키기」로 시키면 여기에 흐름으로 이어져요.
      </div>
    );
  }
  return (
    <div className="flows">
      {flows.map((list) => {
        const open = list.filter((t) => t.status === 'open').length;
        const who = new Set(list.map((t) => t.to)).size;
        const first = list[0];
        const last = list[list.length - 1];
        return (
          <section key={first.id} className="flow">
            <header className="flow-head">
              <Icon name="branch" size={15} />
              <span className="flow-name">{titleOf(first.text)}</span>
              <span className="flow-meta">
                업무 {list.length}건 · 세션 {who}개 · {whenLabel(first.created_ms)}
                {list.length > 1 ? ` ~ ${whenLabel(last.ended_ms ?? last.created_ms)}` : ''}
                {open > 0 ? ` · 하는 중 ${open}` : ''}
              </span>
            </header>
            <FlowChart tasks={list} members={members} onOpen={onOpen} />
          </section>
        );
      })}
    </div>
  );
}
