// 사용량 화면: 식구들이 쓴 비용·토큰·시간을 날짜와 식구별로 본다.
//
// 비용은 Claude Code 가 API 가격으로 셈한 값이다. 구독으로 쓰면 실제로 나가는 돈이 아니라 「얼마나 썼나」의 잣대다.
// 기록은 이 기능을 넣은 뒤의 턴부터 쌓인다.

import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { bridge } from '../bridge';
import { LimitDetail } from './UsageTable';
import { accentOf, claudeAccountLabel, memberName, USAGE_DAYS, useStore, type Member, type UsageDay } from './state';

type Range = 'today' | 'week' | 'month';
const RANGE_DAYS: Record<Range, number> = { today: 1, week: 7, month: 30 };

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// 오늘부터 거꾸로 n 일의 날짜 열쇠(오래된 것부터).
function lastDays(n: number): string[] {
  const out: string[] = [];
  const now = new Date();
  for (let k = n - 1; k >= 0; k -= 1) {
    out.push(dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - k)));
  }
  return out;
}

export function money(usd: number): string {
  if (usd === 0) return '$0';
  if (usd < 0.01) return '<$0.01';
  return usd < 100 ? `$${usd.toFixed(2)}` : `$${Math.round(usd).toLocaleString()}`;
}

export function tokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}K`;
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 2 : 1)}M`;
}

export function workTime(ms: number): string {
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return ms > 0 ? '1분 미만' : '0분';
  return minutes < 60 ? `${minutes}분` : `${Math.floor(minutes / 60)}시간 ${minutes % 60}분`;
}

interface Sum {
  turns: number;
  cost: number;
  tin: number;
  tout: number;
  work: number;
}
const zero = (): Sum => ({ turns: 0, cost: 0, tin: 0, tout: 0, work: 0 });
function add(sum: Sum, d: UsageDay): void {
  sum.turns += d.turns;
  sum.cost += d.cost_usd;
  sum.tin += d.tokens_in;
  sum.tout += d.tokens_out;
  sum.work += d.work_ms;
}

function shortDay(key: string): string {
  const [, m, d] = key.split('-');
  return `${Number(m)}/${Number(d)}`;
}

// 30일 동안의 하루 비용. 한 계열이라 범례 없이 제목이 이름이다. 막대에 올리면 그날의 식구별 내역이 뜬다.
function DailyBars({ days, byDay, members }: { days: string[]; byDay: Map<string, UsageDay[]>; members: Member[] }) {
  const [hover, setHover] = useState<string | null>(null);
  const totals = days.map((day) => (byDay.get(day) ?? []).reduce((s, d) => s + d.cost_usd, 0));
  const max = Math.max(...totals, 0);
  const shown = hover ?? days[days.length - 1];
  const detail = (byDay.get(shown) ?? []).slice().sort((a, b) => b.cost_usd - a.cost_usd);
  return (
    <section className="usage-chart">
      <h3>하루 비용 · 최근 30일</h3>
      <div className="bars" onMouseLeave={() => setHover(null)} role="img" aria-label="최근 30일 하루 비용 막대 그래프. 아래 표에 같은 내용이 있어요.">
        {days.map((day, i) => (
          <button
            key={day}
            type="button"
            className={`bar-hit ${day === shown ? 'on' : ''}`}
            onMouseEnter={() => setHover(day)}
            onFocus={() => setHover(day)}
            onClick={() => setHover(day)}
            aria-label={`${shortDay(day)} ${money(totals[i])}`}
          >
            <i className="bar" style={{ height: max > 0 ? `${Math.max(totals[i] > 0 ? 3 : 0, (totals[i] / max) * 100)}%` : '0%' }} />
          </button>
        ))}
      </div>
      <div className="bars-axis">
        <span>{shortDay(days[0])}</span>
        <span>{max > 0 ? `가장 많은 날 ${money(max)}` : ''}</span>
        <span>오늘</span>
      </div>
      <div className="bars-tip" aria-live="polite">
        <b>{shortDay(shown)}</b>
        <span>{money(totals[days.indexOf(shown)] ?? 0)}</span>
        {detail.length === 0 ? (
          <span className="dim">기록 없음</span>
        ) : (
          detail.map((d) => (
            <span key={d.member_id} className="tip-member">
              {memberName(members, d.member_id)} {money(d.cost_usd)} · {workTime(d.work_ms)}
            </span>
          ))
        )}
      </div>
    </section>
  );
}

export function UsageView() {
  const usage = useStore((s) => s.usage);
  const loaded = useStore((s) => s.usageLoaded);
  const members = useStore((s) => s.members);
  const connected = useStore((s) => s.connected);
  const rateLimit = useStore((s) => s.rateLimit);
  const codexRateLimit = useStore((s) => s.codexRateLimit);
  const claudeAccounts = useStore((s) => s.claudeAccounts);
  const [range, setRange] = useState<Range>('week');

  // 한도 값이 어느 계정 것인지 적으려고 계정 목록을 받아 둔다.
  useEffect(() => {
    if (connected) bridge.send({ type: 'list_claude_accounts' });
  }, [connected]);

  useEffect(() => {
    if (connected) bridge.send({ type: 'get_usage', days: USAGE_DAYS });
  }, [connected]);

  const byDay = useMemo(() => {
    const map = new Map<string, UsageDay[]>();
    for (const d of usage) map.set(d.day, [...(map.get(d.day) ?? []), d]);
    return map;
  }, [usage]);

  const window30 = lastDays(30);
  const inRange = new Set(lastDays(RANGE_DAYS[range]));
  const total = zero();
  const perMember = new Map<string, Sum>();
  for (const d of usage) {
    if (!inRange.has(d.day)) continue;
    add(total, d);
    const sum = perMember.get(d.member_id) ?? zero();
    add(sum, d);
    perMember.set(d.member_id, sum);
  }
  // 식구 순서대로, 지금 없는 식구의 기록은 뒤에.
  const rows = [
    ...members.map((m, i) => ({ id: m.id, name: m.name, accent: accentOf(m, i) })),
    ...[...perMember.keys()].filter((id) => !members.some((m) => m.id === id)).map((id) => ({ id, name: id, accent: '#8a8a8a' })),
  ];
  const maxCost = Math.max(0, ...[...perMember.values()].map((s) => s.cost));

  return (
    <div className="sheet-body usage-view">
      <div className="sheet-head">
        <span className="dim">비용은 API 가격으로 계산한 값이에요.</span>
        <span className="grow" />
        <SegmentedControl label="기간" size="sm" value={range} onChange={(v) => setRange(v as Range)}>
          <SegmentedControlItem value="today" label="오늘" />
          <SegmentedControlItem value="week" label="7일" />
          <SegmentedControlItem value="month" label="30일" />
        </SegmentedControl>
      </div>
      <LimitDetail claude={rateLimit} codex={codexRateLimit} claudeAccount={claudeAccountLabel(claudeAccounts)} />
      {!loaded ? (
        <div className="empty">불러오는 중</div>
      ) : (
        <>
          <div className="stat-row">
            <div className="stat">
              <span className="stat-label">비용</span>
              <b className="stat-value">{money(total.cost)}</b>
              <span className="stat-sub">응답 {total.turns}번</span>
            </div>
            <div className="stat">
              <span className="stat-label">일한 시간</span>
              <b className="stat-value">{workTime(total.work)}</b>
              <span className="stat-sub">세션들의 시간을 더한 것</span>
            </div>
            <div className="stat">
              <span className="stat-label">토큰</span>
              <b className="stat-value">{tokens(total.tin + total.tout)}</b>
              <span className="stat-sub">
                입력 {tokens(total.tin)} · 출력 {tokens(total.tout)}
              </span>
            </div>
          </div>
          <div className="usage-grid">
            <section className="usage-table">
              <h3>세션별</h3>
              <table>
                <thead>
                  <tr>
                    <th>세션</th>
                    <th className="num">비용</th>
                    <th className="num">일한 시간</th>
                    <th className="num">응답</th>
                    <th className="num">입력</th>
                    <th className="num">출력</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const sum = perMember.get(row.id) ?? zero();
                    return (
                      <tr key={row.id} style={{ '--accent': row.accent } as CSSProperties}>
                        <td>
                          <span className="who">
                            <span className="chip-dot" />
                            {row.name}
                          </span>
                          <span className="share">
                            <i style={{ width: maxCost > 0 ? `${(sum.cost / maxCost) * 100}%` : '0%' }} />
                          </span>
                        </td>
                        <td className="num">{money(sum.cost)}</td>
                        <td className="num">{workTime(sum.work)}</td>
                        <td className="num">{sum.turns}</td>
                        <td className="num">{tokens(sum.tin)}</td>
                        <td className="num">{tokens(sum.tout)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
            <DailyBars days={window30} byDay={byDay} members={members} />
          </div>
        </>
      )}
    </div>
  );
}
