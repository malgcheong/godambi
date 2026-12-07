// 업무 화면.
//
// 처음에는 팀장(식구 순서의 첫 사람)에게 시킨 일만 카드로 보인다. 카드를 누르면 그 일을 하면서
// 다른 식구에게 넘긴 일이 함께 펼쳐진다. 팀장을 거치지 않고 다른 식구에게 직접 시킨 일은 아래에 접어 둔다.

import { Button } from '@astryxdesign/core/Button';
import { bridge } from '../bridge';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Switch } from '@astryxdesign/core/Switch';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Icon } from './Icon';
import { ProgressLine } from './Progress';
import { FlowChart, FlowLegend, Flows } from './Flow';
import { Markdown } from './Markdown';
import { Schedules } from './Schedules';
import { Trash } from './Trash';
import { money, tokens, workTime } from './Usage';
import { accentFor, flowGroups, phaseOf, shortTitle, spanLabel, taskDrag, titleOf, whenLabel } from './taskUtil';
import { asksUser } from './state';
import {
  memberName,
  reportsOfTask,
  select,
  showReport,
  startDraft,
  useStore,
  type Member,
  type ReportInfo,
  type Task,
} from './state';

function fromLabel(members: Member[], task: Task): string {
  return task.from === null ? '내가 시킴' : `${memberName(members, task.from)} 세션이 넘김`;
}

interface CardProps {
  task: Task;
  kids: Task[];
  members: Member[];
  onOpen: (id: number) => void;
  // 카드 위에 맡은 식구를 보일까(팀장 칸에서는 다 팀장이라 안 보인다).
  showWho?: boolean;
}

// 한 번 누르면 「지울까요?」로 바뀌고, 다시 누르면 지운다. 3초 안에 다시 누르지 않으면 돌아온다.
function useConfirm(): [boolean, () => void, () => void] {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const timer = window.setTimeout(() => setAsking(false), 3000);
    return () => window.clearTimeout(timer);
  }, [asking]);
  return [asking, () => setAsking(true), () => setAsking(false)];
}

function deleteTask(task: Task): void {
  bridge.send({ type: 'delete_task', task_id: task.id });
}

function Card({ task, kids, members, onOpen, showWho = false }: CardProps) {
  const base = phaseOf(task, kids.filter((k) => k.status === 'open').length);
  const phase = base.tone === 'ok' && task.from === null && asksUser(task.result) ? WAITING : base;
  const span = (task.ended_ms ?? Date.now()) - task.created_ms;
  const [asking, ask, cancel] = useConfirm();
  const busy = task.status === 'open' || kids.some((k) => k.status === 'open');
  return (
    <div className={`task-wrap ${asking ? 'asking' : ''}`} onMouseLeave={cancel}>
    <button
      type="button"
      className={`task ${phase.tone}`}
      style={{ '--accent': accentFor(members, task.to) } as CSSProperties}
      onClick={() => onOpen(task.id)}
      {...taskDrag(task)}
    >
      <span className="task-top">
        <span className="task-id">#{task.id}</span>
        <span className="task-from">
          {showWho && <span className="chip-dot" />}
          {showWho ? memberName(members, task.to) : fromLabel(members, task)}
        </span>
        <span className={`pill ${phase.tone}`}>{phase.label}</span>
      </span>
      <span className="task-title">{titleOf(task.text)}</span>
      {kids.length > 0 && (
        <span className="task-kids">
          {kids.map((kid) => (
            <span key={kid.id} className={`kid ${phaseOf(kid, 0).tone}`}>
              <Icon name="branch" size={12} />
              {memberName(members, kid.to)}
            </span>
          ))}
        </span>
      )}
      {task.status === 'open' && <ProgressLine memberId={task.to} tasks={[task.id]} compact />}
      <span className="task-foot">
        <span>{whenLabel(task.created_ms)}</span>
        <span>{spanLabel(span)}</span>
        {task.tools > 0 && <span>도구 {task.tools}번</span>}
        {task.cost_usd > 0 && <span title="이 일에 든 비용(API 가격으로 계산한 값)">{money(task.cost_usd)}</span>}
        {task.follows !== null && <span className="task-follows">#{task.follows}에 이어서</span>}
      </span>
    </button>
      {!busy && (
        <button
          type="button"
          className="task-delete"
          aria-label={asking ? `업무 #${task.id} 정말 삭제` : `업무 #${task.id} 삭제`}
          title={asking ? '한 번 더 누르면 삭제해요' : '이 업무 카드 삭제'}
          onClick={() => (asking ? deleteTask(task) : ask())}
        >
          <Icon name="trash" size={14} />
          {asking && <span>삭제할까요?</span>}
        </button>
      )}
    </div>
  );
}

// 끝났지만 보고 끝에 내가 정할 것이 남아 있는 상태.
const WAITING: ReturnType<typeof phaseOf> = { label: '답 기다림', tone: 'warn' };

// 흐름의 단계: 사용자가 시킨 일(넘긴 일 말고). 시작한 순서.
function stepsOf(flow: Task[]): Task[] {
  const ids = new Set(flow.map((t) => t.id));
  return flow.filter((t) => t.parent === null || !ids.has(t.parent));
}

// 흐름 전체의 상태: 하는 중인 것이 있으면 하는 중, 마지막 보고가 내 답을 묻고 있으면 답 기다림, 아니면 마지막 단계의 결과.
function flowPhase(flow: Task[]): ReturnType<typeof phaseOf> {
  const steps = stepsOf(flow);
  const last = steps[steps.length - 1] ?? flow[flow.length - 1];
  if (steps.some((t) => t.status === 'open')) return { label: '하는 중', tone: 'busy' };
  if (flow.some((t) => t.status === 'open')) return { label: '넘긴 일 기다림', tone: 'warn' };
  if (last.status === 'done' && asksUser(last.result)) return WAITING;
  return phaseOf(last, 0);
}

interface FlowCardProps {
  flow: Task[];
  members: Member[];
  onOpen: (id: number) => void;
  showWho?: boolean;
}

// 보드의 카드 하나 = 이어진 업무 한 묶음. 제목은 처음 시킨 말, 상태는 지금 흐름의 상태.
function FlowCard({ flow, members, onOpen, showWho = false }: FlowCardProps) {
  const head = flow[0];
  const steps = stepsOf(flow);
  const last = steps[steps.length - 1] ?? head;
  if (flow.length === 1) return <Card task={head} kids={[]} members={members} onOpen={onOpen} showWho={showWho} />;
  const phase = flowPhase(flow);
  const helpers = [...new Set(flow.map((t) => t.to))].filter((id) => id !== head.to);
  const end = Math.max(...flow.map((t) => t.ended_ms ?? (t.status === 'open' ? Date.now() : t.created_ms)));
  const cost = flow.reduce((sum, t) => sum + t.cost_usd, 0);
  const tools = flow.reduce((sum, t) => sum + t.tools, 0);
  return (
    <button
      type="button"
      className={`task flow-card ${phase.tone}`}
      style={{ '--accent': accentFor(members, head.to) } as CSSProperties}
      onClick={() => onOpen(last.id)}
      {...taskDrag(last)}
      title="누르면 흐름과 마지막 단계가 열려요. 끌어서 세션에 놓으면 이어서 시킬 수 있어요"
    >
      <span className="task-top">
        <span className="task-id">{last.id === head.id ? `#${head.id}` : `#${head.id}~#${last.id}`}</span>
        <span className="task-from">
          {showWho && <span className="chip-dot" />}
          {showWho ? memberName(members, head.to) : steps.length > 1 ? `${steps.length}단계` : fromLabel(members, head)}
        </span>
        <span className={`pill ${phase.tone}`}>{phase.label}</span>
      </span>
      <span className="task-title">{titleOf(head.text)}</span>
      {steps.length > 1 && <span className="flow-card-last">마지막: {titleOf(last.text)}</span>}
      {helpers.length > 0 && (
        <span className="task-kids">
          {helpers.map((id) => (
            <span key={id} className="kid">
              <Icon name="branch" size={12} />
              {memberName(members, id)}
            </span>
          ))}
        </span>
      )}
      {flow
        .filter((t) => t.status === 'open')
        .slice(0, 1)
        .map((t) => (
          <ProgressLine key={t.id} memberId={t.to} tasks={[t.id]} compact />
        ))}
      <span className="task-foot">
        <span>{whenLabel(head.created_ms)}</span>
        <span>{spanLabel(end - head.created_ms)}</span>
        {showWho && steps.length > 1 && <span>{steps.length}단계</span>}
        {tools > 0 && <span>도구 {tools}번</span>}
        {cost > 0 && <span title="흐름 전체에 든 비용(API 가격으로 계산한 값)">{money(cost)}</span>}
      </span>
    </button>
  );
}

function ReportLinks({ reports }: { reports: ReportInfo[] }) {
  if (reports.length === 0) return null;
  return (
    <div className="report-links">
      {reports.map((r) => (
        <button key={r.file} type="button" className="report-link" onClick={() => showReport(r.file)} title={r.file}>
          <Icon name="book" size={14} />
          <span>{r.title}</span>
        </button>
      ))}
    </div>
  );
}

interface TreeCtx {
  kidsOf: Map<number, Task[]>;
  members: Member[];
  reports: ReportInfo[];
  onOpen: (id: number) => void;
}

// 넘긴 일 하나와 그 아래로 다시 넘긴 일. 누르면 그 일로 들어간다.
function KidTree({ task, ctx }: { task: Task; ctx: TreeCtx }) {
  const kids = (ctx.kidsOf.get(task.id) ?? []).slice().sort((a, b) => a.id - b.id);
  return (
    <div className="kid-node">
      <Card task={task} kids={[]} members={ctx.members} onOpen={ctx.onOpen} showWho />
      <ReportLinks reports={reportsOfTask(ctx.reports, task, ctx.members)} />
      {kids.length > 0 && (
        <div className="kid-children">
          {kids.map((kid) => (
            <KidTree key={kid.id} task={kid} ctx={ctx} />
          ))}
        </div>
      )}
    </div>
  );
}

interface DetailProps {
  task: Task;
  tasks: Task[];
  members: Member[];
  reports: ReportInfo[];
  kidsOf: Map<number, Task[]>;
  // 이 업무가 든 흐름(시작한 순서). 혼자면 길이 1.
  flow: Task[];
  backLabel: string;
  onOpen: (id: number) => void;
  onBack: () => void;
}

function Detail({ task, tasks, members, reports, kidsOf, flow, backLabel, onOpen, onBack }: DetailProps) {
  const kids = (kidsOf.get(task.id) ?? []).slice().sort((a, b) => a.id - b.id);
  const parent = task.parent === null ? null : (tasks.find((t) => t.id === task.parent) ?? null);
  const phase = phaseOf(task, kids.filter((k) => k.status === 'open').length);
  const files = reportsOfTask(reports, task, members);
  const [asking, ask] = useConfirm();
  const ctx: TreeCtx = { kidsOf, members, reports, onOpen };
  return (
    <div className="sheet-body detail">
      <div className="detail-head">
        <Button label={parent ? '원래 일로' : backLabel} icon={<Icon name="back" />} onClick={() => (parent ? onOpen(parent.id) : onBack())} />
        <span className="detail-title">
          업무 #{task.id} · {memberName(members, task.to)}
        </span>
        <span className={`pill ${phase.tone}`}>{phase.label}</span>
        <span className="grow" />
        <div className="detail-actions">
          <Button label="대화 보기" variant="ghost" size="sm" onClick={() => select(task.to)} />
          {task.status !== 'open' && !kids.some((k) => k.status === 'open') && (
            <Button
              label={asking ? '정말 삭제' : '삭제'}
              variant={asking ? 'destructive' : 'ghost'}
              size="sm"
              tooltip={kids.length > 0 ? '넘긴 일 카드도 같이 삭제돼요. 대화 기록은 남아요.' : '대화 기록은 남아요.'}
              onClick={() => (asking ? deleteTask(task) : ask())}
            />
          )}
          {task.follows !== null && (
            <Button
              label="흐름에서 떼기"
              variant="ghost"
              size="sm"
              tooltip={`앞 업무(#${task.follows})와 떼어 이 업무부터 새 흐름으로 만들어요. 넘긴 일은 그대로 따라와요.`}
              onClick={() => bridge.send({ type: 'detach_task', task_id: task.id })}
            />
          )}
          <Button
            label="이어서 시키기"
            variant="primary"
            size="sm"
            onClick={() => startDraft(task.to, `업무 #${task.id}「${shortTitle(task.text)}」에 이어서 `)}
          />
        </div>
      </div>
      {task.status === 'open' && <ProgressLine memberId={task.to} tasks={[task.id]} diagram />}
      <div className="detail-meta">
        <span>{fromLabel(members, task)}</span>
        <span>시작 {whenLabel(task.created_ms)}</span>
        {task.ended_ms !== null && <span>끝 {whenLabel(task.ended_ms)}</span>}
        <span>{spanLabel((task.ended_ms ?? Date.now()) - task.created_ms)}</span>
        {task.tools > 0 && <span>도구 {task.tools}번</span>}
        {task.work_ms > 0 && <span title="세션이 실제로 일한 시간(기다린 시간 빼고)">일한 시간 {workTime(task.work_ms)}</span>}
        {task.cost_usd > 0 && <span title="API 가격으로 계산한 값. 넘긴 일의 비용은 그 카드에 따로 있어요.">비용 {money(task.cost_usd)}</span>}
        {task.tokens_in + task.tokens_out > 0 && (
          <span>
            토큰 입력 {tokens(task.tokens_in)} · 출력 {tokens(task.tokens_out)}
          </span>
        )}
        {task.worktree && <span title={task.worktree}>작업 폴더 {task.worktree}</span>}
      </div>
      <div className={`detail-grid ${kids.length > 0 ? 'with-kids' : ''}`}>
        {flow.length > 1 && (
          <section className="detail-flow">
            <div className="detail-flow-head">
              <h3>
                흐름 · {flow.length}단계 중 {flow.findIndex((t) => t.id === task.id) + 1}번째
              </h3>
              <FlowLegend />
            </div>
            <FlowChart tasks={flow} members={members} current={task.id} onOpen={onOpen} />
          </section>
        )}
        <section className="detail-main">
          <h3>미션</h3>
          <div className="detail-box">
            <Markdown text={task.text} />
          </div>
          <h3>{task.status === 'open' && task.result ? '보고서 (중간 보고)' : '보고서'}</h3>
          <ReportLinks reports={files} />
          <div className="detail-box">
            {task.result ? <Markdown text={task.result} /> : <span className="dim">아직 없어요. 일이 끝나면 마지막 답이 여기에 남아요.</span>}
          </div>
        </section>
        {kids.length > 0 && (
          <section className="detail-team">
            <h3>함께 한 세션 · 넘긴 일 {kids.length}건</h3>
            <div className="kid-list">
              {kids.map((kid) => (
                <KidTree key={kid.id} task={kid} ctx={ctx} />
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

export function Board() {
  const tasks = useStore((s) => s.tasks);
  const loaded = useStore((s) => s.tasksLoaded);
  const members = useStore((s) => s.members);
  const reports = useStore((s) => s.reports);
  const schedules = useStore((s) => s.schedules);
  const wanted = useStore((s) => s.openTask);
  const [showAll, setShowAll] = useState(false);
  const [showDirect, setShowDirect] = useState(false);
  const [openId, setOpenId] = useState<number | null>(wanted?.id ?? null);
  // 보드, 예약 업무, 휴지통.
  const [mode, setMode] = useState<'board' | 'flow' | 'schedules' | 'trash'>('board');
  const [showSingles, setShowSingles] = useState(false);
  // 다른 화면(리포트, 알림)에서 고른 업무.
  useEffect(() => {
    if (!wanted) return;
    setMode((m) => (m === 'flow' ? m : 'board'));
    setOpenId(wanted.id);
  }, [wanted]);
  // 하는 중인 일의 걸린 시간을 가끔 다시 그린다.
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((n) => n + 1), 15000);
    return () => window.clearInterval(timer);
  }, []);

  const kidsOf = useMemo(() => {
    const map = new Map<number, Task[]>();
    for (const task of tasks) {
      if (task.parent === null) continue;
      const list = map.get(task.parent) ?? [];
      list.push(task);
      map.set(task.parent, list);
    }
    return map;
  }, [tasks]);
  const groups = useMemo(() => flowGroups(tasks), [tasks]);
  const flowOf = (task: Task): Task[] => [...groups.values()].find((list) => list.some((t) => t.id === task.id)) ?? [task];

  // Esc 로 카드에서 보드로 돌아온다.
  useEffect(() => {
    if (openId === null) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpenId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openId]);

  const opened = openId === null ? null : (tasks.find((t) => t.id === openId) ?? null);
  const modes = (
    <SegmentedControl label="업무 화면" size="sm" value={mode} onChange={(next) => { setMode(next as typeof mode); setOpenId(null); }}>
      <SegmentedControlItem value="board" label="보드" />
      <SegmentedControlItem value="flow" label="흐름" />
      <SegmentedControlItem value="schedules" label={schedules.some((x) => x.enabled) ? `예약 ${schedules.filter((x) => x.enabled).length}` : '예약'} />
      <SegmentedControlItem value="trash" label="휴지통" />
    </SegmentedControl>
  );
  if (mode === 'schedules' || mode === 'trash') {
    return (
      <div className="sheet-body">
        <div className="sheet-head">
          <h2>{mode === 'schedules' ? '예약 업무' : '휴지통'}</h2>
          <span className="dim">{mode === 'schedules' ? '정한 시각에 세션에게 대신 시켜요. 고담비가 켜져 있어야 보내요.' : ''}</span>
          <span className="grow" />
          {modes}
        </div>
        {mode === 'schedules' ? <Schedules /> : <Trash />}
      </div>
    );
  }
  if (opened) {
    return (
      <Detail
        task={opened}
        tasks={tasks}
        members={members}
        reports={reports}
        kidsOf={kidsOf}
        flow={flowOf(opened)}
        backLabel={mode === 'flow' ? '흐름으로' : '보드로'}
        onOpen={setOpenId}
        onBack={() => setOpenId(null)}
      />
    );
  }
  if (mode === 'flow') {
    return (
      <div className="sheet-body">
        <div className="sheet-head">
          <h2>업무 흐름</h2>
          <FlowLegend />
          <span className="grow" />
          {modes}
          <Switch size="sm" label="이어진 데 없는 업무도 보기" value={showSingles} onChange={setShowSingles} />
        </div>
        {!loaded ? (
          <div className="empty">업무를 불러오는 중</div>
        ) : (
          <Flows groups={groups} members={members} showSingles={showSingles} onOpen={setOpenId} />
        )}
      </div>
    );
  }

  // 말만 주고받은 턴은 기본으로 감춘다: 툴을 썼거나, 넘긴 일이 있거나, 아직 하는 중인 것만 보인다.
  const worth = (task: Task): boolean => showAll || task.tools > 0 || task.status === 'open' || kidsOf.has(task.id);
  const lead = members[0] ?? null;
  // 이어진 업무 한 묶음(흐름)마다 카드 하나. 넘긴 일과 다음 단계는 카드를 열면 보인다.
  const flows = [...groups.values()];
  const flowWorth = (flow: Task[]): boolean => flow.some(worth);
  const latest = (flow: Task[]): number => Math.max(...flow.map((t) => t.id));
  const order = (list: Task[][]): Task[][] =>
    list.sort((a, b) => Number(b.some((t) => t.status === 'open')) - Number(a.some((t) => t.status === 'open')) || latest(b) - latest(a));
  const leadCards = order(flows.filter((f) => lead !== null && f[0].to === lead.id && flowWorth(f)));
  const direct = order(flows.filter((f) => (lead === null || f[0].to !== lead.id) && flowWorth(f)));
  const hidden = flows.filter((f) => !flowWorth(f)).length;
  const running = leadCards.filter((f) => f.some((t) => t.status === 'open')).length;
  const waiting = [...leadCards, ...direct].filter((f) => flowPhase(f) === WAITING).length;

  return (
    <div className="sheet-body">
      <div className="sheet-head">
        <h2>업무</h2>
        <span className="dim">{lead ? `${lead.name}에게 시킨 일이에요. 이어서 한 말은 한 카드로 묶여요.` : ''}</span>
        <span className="grow" />
        {modes}
        <Switch
          size="sm"
          label={`말만 주고받은 것도 보기${hidden > 0 && !showAll ? ` (${hidden})` : ''}`}
          value={showAll}
          onChange={setShowAll}
        />
      </div>
      {!loaded ? (
        <div className="empty">업무를 불러오는 중</div>
      ) : (
        <div className="lead-board">
          {lead && (
            <header className="lead-head" style={{ '--accent': accentFor(members, lead.id) } as CSSProperties}>
              <span className="chip-dot" />
              <span className="lane-name">{lead.name}</span>
              <span className="lane-count">
                {waiting > 0 ? `답 기다림 ${waiting} · ` : ''}
                {running > 0 ? `하는 중 ${running} · ` : ''}
                {leadCards.length}건
              </span>
            </header>
          )}
          {leadCards.length === 0 ? (
            <div className="lane-empty">아직 시킨 일이 없어요.</div>
          ) : (
            <div className="card-grid">
              {leadCards.map((flow) =>
                flow.length === 1 ? (
                  <Card key={flow[0].id} task={flow[0]} kids={kidsOf.get(flow[0].id) ?? []} members={members} onOpen={setOpenId} />
                ) : (
                  <FlowCard key={flow[0].id} flow={flow} members={members} onOpen={setOpenId} />
                ),
              )}
            </div>
          )}
          {direct.length > 0 && (
            <>
              <button type="button" className="old-toggle" onClick={() => setShowDirect(!showDirect)}>
                {showDirect ? '다른 세션에게 직접 시킨 일 접기' : `다른 세션에게 직접 시킨 일 ${direct.length}건 보기`}
              </button>
              {showDirect && (
                <div className="card-grid">
                  {direct.map((flow) =>
                    flow.length === 1 ? (
                      <Card key={flow[0].id} task={flow[0]} kids={kidsOf.get(flow[0].id) ?? []} members={members} onOpen={setOpenId} showWho />
                    ) : (
                      <FlowCard key={flow[0].id} flow={flow} members={members} onOpen={setOpenId} showWho />
                    ),
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
