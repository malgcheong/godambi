// 위쪽의 사용량 표: Claude·ChatGPT 구독 사용률을 한 칸에 줄 맞춰 보인다.
//
//          5시간   7일   Fable 7일
//   Claude   41%   70%   93%   ← 경고 난 칸만 노랗게, 다 쓴 칸은 빨갛게
//   ChatGPT 100%   17%
//
// 쓰는 도구만 줄이 생긴다. 칸에 마우스를 올리면 어떤 상태인지·언제 초기화되는지 나온다. 누르면 사용량 화면이 열린다.

import { codexWindows, period } from './CodexUsage';
import { EngineLogo } from './Engines';
import type { CodexRateLimits, RateLimit } from './state';

type Tone = 'ok' | 'warn' | 'bad';

interface Cell {
  value: string;
  tone: Tone;
  hint: string;
  resetsAt: number | null;
}

interface Row {
  engine: 'claude' | 'codex';
  name: string;
  cells: Map<string, Cell>;
  updatedAt: number | null;
}

// 「2시간 10분 뒤 초기화」. 모르면 빈 글.
function resetHint(resetsAt: number | null | undefined): string {
  if (!resetsAt) return '';
  const minutes = Math.round((resetsAt * 1000 - Date.now()) / 60000);
  if (minutes <= 0) return '';
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  const text = days > 0 ? `${days}일 ${hours}시간` : hours > 0 ? `${hours}시간 ${mins}분` : `${mins}분`;
  return ` · ${text} 뒤 초기화`;
}

// Claude Code 가 준 상태 원문을 사람 말로.
function claudeState(status: string): { tone: Tone; text: string } {
  if (status === 'allowed' || status === '') return { tone: 'ok', text: '' };
  if (status === 'allowed_warning') return { tone: 'warn', text: '한도에 가까워요' };
  if (status === 'rejected') return { tone: 'bad', text: '한도에 걸렸어요' };
  return { tone: 'warn', text: `한도 상태: ${status}` };
}

// type 은 Claude Code 가 그 창을 부르는 이름(limit_type 과 견준다). Fable 은 주간 한도와 따로 세는 모델별 창이다.
const CLAUDE_WINDOWS: Array<{ key: 'five_hour' | 'seven_day' | 'fable'; type: string; label: string; long: string }> = [
  { key: 'five_hour', type: 'five_hour', label: '5시간', long: '5시간 한도' },
  { key: 'seven_day', type: 'seven_day', label: '7일', long: '주간 한도' },
  { key: 'fable', type: 'seven_day_overage_included', label: 'Fable 7일', long: 'Fable 주간 한도' },
];

function claudeRow(info: RateLimit): Row {
  const state = claudeState(info.status);
  const cells = new Map<string, Cell>();
  for (const w of CLAUDE_WINDOWS) {
    const resetsAt = info[`${w.key}_resets_at` as const] ?? (info.limit_type === w.type ? info.resets_at : null);
    // Fable 창은 Fable 로 대화할 때만 새로 온다. 초기화 시각이 지난 값은 다른 모델만 쓰는 동안 계속 남으니 모르는 것으로 친다.
    const stale = w.key === 'fable' && !!resetsAt && resetsAt * 1000 <= Date.now();
    const ratio = stale ? null : info[w.key];
    // 경고·막힘은 그 상태를 정한 창에만 붙인다. 어느 창인지 모르면 둘 다에 붙인다.
    const owns = state.tone !== 'ok' && (!info.limit_type || info.limit_type === w.type);
    const full = ratio !== null && ratio !== undefined && ratio >= 1;
    const tone: Tone = full ? 'bad' : owns ? state.tone : 'ok';
    const used = ratio === null || ratio === undefined ? null : Math.round(ratio * 100);
    const head = owns ? `${w.long}에 ${state.tone === 'bad' ? '걸렸어요' : '가까워요'}` : `${w.long}`;
    cells.set(w.label, {
      value: used === null ? '–' : `${used}%`,
      tone,
      hint: `Claude ${head}${used === null ? ' · 아직 모름' : ` · ${used}% 썼어요`}${resetHint(resetsAt)}`,
      resetsAt: resetsAt ?? null,
    });
  }
  return { engine: 'claude', name: 'Claude', cells, updatedAt: info.updated_at ?? null };
}

function codexRow(info: CodexRateLimits): Row {
  const cells = new Map<string, Cell>();
  for (const w of codexWindows(info)) {
    const label = period(w.window_minutes);
    const used = Math.round(w.used_percent);
    const tone: Tone = used >= 100 ? 'bad' : 'ok';
    cells.set(label, {
      value: `${used}%`,
      tone,
      hint: `ChatGPT ${label} 한도${tone === 'bad' ? '를 다 썼어요' : ''} · ${used}% 썼어요${resetHint(w.resets_at)}`,
      resetsAt: w.resets_at,
    });
  }
  return { engine: 'codex', name: 'ChatGPT', cells, updatedAt: info.updated_at ?? null };
}

// 열 순서: 5시간, 7일 먼저. 그 밖의 기간은 뒤에 붙인다.
// 어느 줄에도 값이 없는 열은 뺀다(5시간 한도가 없는 계정은 늘 「–」 라 자리만 차지한다, 2026-11-27).
function columnsOf(rows: Row[]): string[] {
  const known = (label: string): boolean => rows.some((r) => r.cells.has(label) && r.cells.get(label)!.value !== '–');
  const out = ['5시간', '7일'].filter(known);
  for (const row of rows) for (const label of row.cells.keys()) if (!out.includes(label) && known(label)) out.push(label);
  return out;
}

function limitRows(claude: RateLimit | null, codex: CodexRateLimits | null): Row[] {
  return [claude ? claudeRow(claude) : null, codex ? codexRow(codex) : null].filter((r): r is Row => r !== null);
}

const WEEKDAY = ['일', '월', '화', '수', '목', '금', '토'];

// 「오늘 20:10」·「내일 09:00」·「11/30(일) 09:00」.
function clockOf(unix: number): string {
  const at = new Date(unix * 1000);
  const hm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  const today = new Date();
  const days = Math.round(
    (new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / 86400000,
  );
  if (days === 0) return `오늘 ${hm}`;
  if (days === 1) return `내일 ${hm}`;
  return `${at.getMonth() + 1}/${at.getDate()}(${WEEKDAY[at.getDay()]}) ${hm}`;
}

// 「방금」·「12분 전」·「3시간 전」·「2일 전」.
function ago(unix: number): string {
  const minutes = Math.floor((Date.now() / 1000 - unix) / 60);
  if (minutes < 1) return '방금';
  if (minutes < 60) return `${minutes}분 전`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}시간 전`;
  return `${Math.floor(minutes / 1440)}일 전`;
}

// 사용량 화면 맨 위: 도구·기간마다 쓴 양과 초기화 시각. 값이 언제 것인지도 적는다.
// claudeAccount 는 Claude 값이 어느 계정 것인지(「이름 · 메일」). 계정을 여럿 쓰면 헷갈려서 적는다.
export function LimitDetail({ claude, codex, claudeAccount }: { claude: RateLimit | null; codex: CodexRateLimits | null; claudeAccount?: string | null }) {
  const rows = limitRows(claude, codex);
  if (rows.length === 0) return null;
  const columns = columnsOf(rows);
  return (
    <section className="limit-detail">
      <h3>구독 한도</h3>
      {claude && claudeAccount && <p className="dim limit-account">Claude 계정: {claudeAccount}</p>}
      <table>
        <tbody>
          {rows.flatMap((row) =>
            columns
              .filter((label) => row.cells.has(label))
              .map((label, i) => {
                const cell = row.cells.get(label)!;
                const reset = cell.resetsAt && cell.resetsAt * 1000 > Date.now() ? cell.resetsAt : null;
                // 초기화 시각이 지났으면 이 % 는 지난 창의 값이다. 새 값은 다음 대화 때 온다.
                const passed = !!cell.resetsAt && !reset;
                return (
                  <tr key={`${row.name}-${label}`} className={i === 0 ? 'first' : ''}>
                    <th>{i === 0 ? row.name : ''}</th>
                    <td className="dim">{label}</td>
                    <td className={`num usage-cell ${cell.tone}`}>{cell.value}</td>
                    <td className="limit-reset">
                      {reset ? (
                        <>
                          {clockOf(reset)} 초기화<span className="dim limit-left">{resetHint(reset).replace(' · ', '').replace(' 뒤 초기화', ' 뒤')}</span>
                        </>
                      ) : (
                        <span className="dim">{passed ? '이미 초기화됐어요 · 새 값은 다음 대화 때' : '초기화 시각 모름'}</span>
                      )}
                    </td>
                  </tr>
                );
              }),
          )}
        </tbody>
      </table>
      <p className="dim limit-note">
        {rows.map((r) => `${r.name} ${r.updatedAt ? ago(r.updatedAt) : '언제인지 모르는'} 값`).join(' · ')}. 그 도구로 대화할 때마다 새로 받아요.
      </p>
    </section>
  );
}

// 위쪽 사용량: 도구마다 로고와 가장 많이 쓴 기간의 % 하나만 세로로 쌓는다(탭 줄 옆에 들어가게, 2026-11-27).
// 기간별 값과 초기화 시각은 마우스를 올리면 나오고, 누르면 사용량 화면(LimitDetail)에서 본다.
const RANK: Record<Tone, number> = { ok: 0, warn: 1, bad: 2 };

export function UsageTable({ claude, codex, onOpen }: { claude: RateLimit | null; codex: CodexRateLimits | null; onOpen: () => void }) {
  const rows = limitRows(claude, codex)
    .map((row) => {
      const known = [...row.cells.values()].filter((c) => c.value !== '–');
      if (known.length === 0) return null;
      const top = Math.max(...known.map((c) => parseInt(c.value, 10)));
      const tone = known.reduce<Tone>((worst, c) => (RANK[c.tone] > RANK[worst] ? c.tone : worst), 'ok');
      return { row, top, tone, hints: known.map((c) => c.hint) };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null);
  if (rows.length === 0) {
    return (
      <button type="button" className="usage" onClick={onOpen}>
        사용량
      </button>
    );
  }
  const trouble = rows.some((r) => r.tone !== 'ok');
  return (
    <button
      type="button"
      className={`usage usage-mini ${trouble ? 'has-trouble' : ''}`}
      title={`${rows.flatMap((r) => r.hints).join('\n')}\n누르면 세션별 사용량을 봐요`}
      onClick={onOpen}
    >
      {rows.map(({ row, top, tone }) => [
        <EngineLogo key={`${row.engine}-logo`} id={row.engine} small />,
        <b key={`${row.engine}-pct`} className={`usage-cell ${tone}`}>
          {top}%
        </b>,
      ])}
    </button>
  );
}
