// 대장: 리포트를 프로젝트(서랍) → 주제(쓴 세션) → 리포트로 묶은 목차.
// 왼쪽에서 프로젝트를 고르면 오른쪽에 그 프로젝트의 목차가 나온다. 줄마다 제목 · 날짜 · 결론 앞부분 · 남은 정할 것.
// 번호는 생긴 차례로 매긴다(주제는 첫 리포트가 오래된 것부터 1, 2 …, 리포트는 주제 안에서 오래된 것부터).
// 새 리포트가 생겨도 옛 번호가 바뀌지 않아 「가게 3.4」 처럼 가리킬 수 있다. 보이는 차례는 새것부터다.
// 어느 프로젝트 것인지는 데몬이 리포트를 처음 본 때 적어 둔다. 잘못 든 것은 「여러 개 고르기」 로 골라 옮긴다.

import { useEffect, useMemo, useState } from 'react';
import { bridge } from '../bridge';
import { Icon } from './Icon';
import { isUnread, type ReportInfo, type ReportProject } from './state';

// 프로젝트가 없는 리포트를 모으는 묶음의 열쇠.
const NONE = '';
const NO_TOPIC = '쓴 세션 모름';
const PROJECT_KEY = 'nh.files.ledger.project';
// 프로젝트마다 다른 띠 색(차례대로 돌려 쓴다). 「기타」 는 회색.
const HUES = ['#c9483f', '#2f7f8f', '#b0791a', '#5b63b8', '#4c8a4f', '#a2528f', '#3f7fb5', '#8a6a3c'];
const NONE_HUE = '#7d7379';

export interface LedgerRow {
  report: ReportInfo;
  /** `YYYY-MM-DD HH:MM`. */
  stamp: string;
  /** 주제 안에서의 번호(오래된 것이 1). */
  no: number;
}
export interface LedgerTopic {
  name: string;
  /** 프로젝트 안에서의 번호(먼저 생긴 주제가 1). */
  no: number;
  rows: LedgerRow[];
}
export interface LedgerProject {
  key: string;
  name: string;
  hue: string;
  topics: LedgerTopic[];
  count: number;
  unread: number;
  open: number;
}

function stampOf(report: ReportInfo): string {
  if (report.date && /^\d{4}-\d{2}-\d{2}/.test(report.date)) return report.date;
  const d = new Date(report.modified_ms);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 아직 정하지 않은 것이 남은 리포트인가.
export function isOpen(report: ReportInfo): boolean {
  return Boolean(report.decide) && report.decided !== true;
}

// 리포트를 프로젝트 → 주제로 묶는다. 프로젝트는 서랍 차례대로, 리포트가 없는 프로젝트는 뺀다. 프로젝트 없는 것은 맨 뒤 「기타」.
export function ledgerOf(reports: ReportInfo[], projects: ReportProject[]): LedgerProject[] {
  const known = new Map(projects.map((p, i) => [p.key, { name: p.name, hue: HUES[i % HUES.length] }]));
  const groups = new Map<string, Map<string, LedgerRow[]>>();
  for (const report of reports) {
    const key = report.project ?? NONE;
    const topic = report.topic?.trim() || NO_TOPIC;
    const topics = groups.get(key) ?? new Map<string, LedgerRow[]>();
    groups.set(key, topics);
    topics.set(topic, [...(topics.get(topic) ?? []), { report, stamp: stampOf(report), no: 0 }]);
  }
  const order = [...projects.map((p) => p.key), ...Array.from(groups.keys()).filter((key) => key !== NONE && !known.has(key)), NONE];
  const out: LedgerProject[] = [];
  for (const key of order) {
    const found = groups.get(key);
    if (!found) continue;
    const topics: LedgerTopic[] = Array.from(found, ([name, rows]) => {
      const oldFirst = rows.slice().sort((a, b) => a.stamp.localeCompare(b.stamp) || a.report.file.localeCompare(b.report.file));
      oldFirst.forEach((row, i) => (row.no = i + 1));
      return { name, no: 0, rows: oldFirst.reverse() };
    });
    // 번호는 첫 리포트가 오래된 주제부터, 보이는 차례는 최근에 리포트가 나온 주제부터.
    const first = (t: LedgerTopic): string => t.rows[t.rows.length - 1].stamp;
    topics.sort((a, b) => first(a).localeCompare(first(b)) || a.name.localeCompare(b.name)).forEach((t, i) => (t.no = i + 1));
    topics.sort((a, b) => b.rows[0].stamp.localeCompare(a.rows[0].stamp));
    const all = topics.flatMap((t) => t.rows);
    out.push({
      key,
      name: key === NONE ? '기타' : (known.get(key)?.name ?? key),
      hue: key === NONE ? NONE_HUE : (known.get(key)?.hue ?? NONE_HUE),
      topics,
      count: all.length,
      unread: all.filter((row) => isUnread(row.report)).length,
      open: all.filter((row) => isOpen(row.report)).length,
    });
  }
  return out;
}

const esc = (text: string): string => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);

// 프로젝트 하나의 대장을 혼자 열리는 HTML 한 장으로.
export function ledgerHtml(project: LedgerProject, at: Date = new Date()): string {
  const day = stampOf({ modified_ms: at.getTime() } as ReportInfo);
  const topics = project.topics
    .map(
      (t) => `<section><h2><i>${t.no}</i>${esc(t.name)}<small>${t.rows.length}개</small></h2><ol>${t.rows
        .map(
          ({ report: r, stamp, no }) =>
            `<li><span class="ix">${t.no}.${no}</span><div><p class="t"><b>${esc(r.title)}</b><span class="w">${stamp.slice(0, 10)}</span></p>${r.summary ? `<p class="s">${esc(r.summary)}</p>` : ''}${
              isOpen(r) ? `<p class="d"><em>정할 것</em>${esc(r.decide ?? '')}</p>` : ''
            }<p class="f">${esc(r.file)}</p></div></li>`,
        )
        .join('')}</ol></section>`,
    )
    .join('');
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(project.name)} 대장</title><style>
body{margin:0;background:#fffaf1;color:#2b2530;font:14px/1.55 'Pretendard Variable',Pretendard,'Apple SD Gothic Neo','Malgun Gothic',system-ui,sans-serif}
main{max-width:860px;margin:0 auto;padding:28px 16px 56px}
h1{margin:0;font-size:26px}h1 small{font-size:14px;color:#675c63;margin-left:8px}
.facts{color:#675c63;margin:4px 0 0;padding-bottom:12px;border-bottom:2px solid #2b2530}
h2{display:flex;align-items:baseline;gap:10px;margin:26px 0 0;padding-bottom:6px;border-bottom:1px solid rgba(74,59,51,.2);font-size:17px}
h2 i{font-style:normal;color:${project.hue};min-width:1.4em}h2 small{margin-left:auto;font-size:12px;font-weight:400;color:#675c63}
ol{list-style:none;margin:0;padding:0}li{display:grid;grid-template-columns:3em minmax(0,1fr);gap:0 8px;padding:9px 4px;border-bottom:1px dashed rgba(74,59,51,.2)}
.ix{color:#675c63;font-size:12px;padding-top:2px}p{margin:0}.t{display:flex;gap:10px;justify-content:space-between;align-items:baseline}.w{flex:none;color:#675c63;font-size:12px}
.s{color:#675c63;font-size:13px}.d{margin-top:3px;font-size:13px}.d em{font-style:normal;font-weight:600;font-size:12px;color:#8f5a06;background:rgba(143,90,6,.14);border-radius:999px;padding:1px 8px;margin-right:6px}
.f{font:11px Consolas,monospace;color:#8a7f85;overflow-wrap:anywhere}
</style></head><body><main><h1>${esc(project.name)}<small>대장</small></h1><p class="facts">리포트 ${project.count}개 · 주제 ${project.topics.length}개 · 정할 것 남음 ${project.open}개 · ${day.slice(0, 10)} 기준</p>${topics}</main></body></html>`;
}

function download(name: string, html: string): void {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function savedProject(): string | null {
  try {
    return localStorage.getItem(PROJECT_KEY);
  } catch {
    return null;
  }
}

interface LedgerProps {
  /** 전부(프로젝트 옆의 개수에 쓴다). */
  all: ReportInfo[];
  /** 지금 보일 것(「안 읽음」 으로 거른 뒤). */
  reports: ReportInfo[];
  projects: ReportProject[];
  /** 열어 둔 리포트. */
  file: string | null;
  picking: boolean;
  picked: ReadonlySet<string>;
  /** 목록 칸이 좁다(휴대폰, 옆에 미리보기를 띄운 때). */
  compact: boolean;
  connected: boolean;
  /** 고르기에서 쓰는 이름(폴더로 된 리포트는 폴더). */
  targetOf: (file: string) => string;
  rowProps: (report: ReportInfo) => object;
  onOpen: (file: string) => void;
  onToggle: (targets: string[]) => void;
  /** 지금 보이는 리포트를 보이는 차례대로 알린다(↑↓ 넘기기, 「보이는 것 전부」 에 쓴다). */
  onShown: (files: string[]) => void;
}

export function Ledger({ all, reports, projects, file, picking, picked, compact, connected, targetOf, rowProps, onOpen, onToggle, onShown }: LedgerProps) {
  const [picked_, setPicked] = useState<string | null>(savedProject);
  const [query, setQuery] = useState('');
  const [openOnly, setOpenOnly] = useState(false);
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set());
  // 이름을 고치는 중인 주제와 쓰는 중인 이름.
  const [renaming, setRenaming] = useState<{ topic: string; text: string } | null>(null);

  const whole = useMemo(() => ledgerOf(all, projects), [all, projects]);
  const shownSet = useMemo(() => new Set(reports.map((r) => r.file)), [reports]);
  // 열어 둔 리포트가 있으면 처음에는 그 리포트의 프로젝트를 보인다.
  const current =
    whole.find((p) => p.key === picked_) ?? (file ? whole.find((p) => p.topics.some((t) => t.rows.some((row) => row.report.file === file))) : undefined) ?? whole[0];
  const pick = (key: string): void => {
    setPicked(key);
    setQuery('');
    setOpenOnly(false);
    setRenaming(null);
    try {
      localStorage.setItem(PROJECT_KEY, key);
    } catch {
      // 기억하지 못해도 화면은 바뀐다.
    }
  };

  const needle = query.trim().toLowerCase();
  const topics = useMemo(
    () =>
      (current?.topics ?? [])
        .map((t) => ({
          ...t,
          rows: t.rows.filter(
            ({ report: r }) =>
              shownSet.has(r.file) && (!openOnly || isOpen(r)) && (!needle || `${r.title} ${r.summary ?? ''} ${r.decide ?? ''} ${t.name}`.toLowerCase().includes(needle)),
          ),
        }))
        .filter((t) => t.rows.length > 0),
    [current, shownSet, openOnly, needle],
  );
  const shownFiles = useMemo(() => topics.flatMap((t) => (shut.has(t.name) ? [] : t.rows.map((row) => row.report.file))), [topics, shut]);
  const shownKey = shownFiles.join('\n');
  useEffect(() => {
    onShown(shownFiles);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownKey]);

  if (!current) return <div className="lane-empty fx-wide">아직 리포트가 없어요.</div>;

  const last = current.topics[0]?.rows[0]?.stamp ?? '';
  const toggleShut = (name: string): void => {
    const next = new Set(shut);
    if (!next.delete(name)) next.add(name);
    setShut(next);
  };
  const rename = (topic: LedgerTopic): void => {
    const text = renaming?.text.trim() ?? '';
    setRenaming(null);
    if (!text || text === topic.name) return;
    // 걸러 보는 중에도 그 주제의 리포트를 전부 옮긴다.
    const files = current.topics.find((t) => t.name === topic.name)?.rows.map((row) => row.report.file) ?? [];
    if (files.length > 0) bridge.send({ type: 'file_reports', files, topic: text });
  };

  return (
    <div className={`lg ${compact ? 'compact' : ''}`} style={{ '--lg-hue': current.hue } as React.CSSProperties}>
      <nav className="lg-rail" aria-label="프로젝트">
        {whole.map((p) => (
          <button key={p.key} type="button" className="lg-project" aria-current={p.key === current.key} style={{ '--lg-hue': p.hue } as React.CSSProperties} onClick={() => pick(p.key)}>
            <span className="lg-bar" aria-hidden="true" />
            <span className="lg-project-name">
              {p.name}
              <span className="lg-project-sub">
                주제 {p.topics.length}개{p.open > 0 ? ` · 정할 것 ${p.open}` : ''}
              </span>
            </span>
            <span className={`lg-count ${p.unread > 0 ? 'new' : ''}`}>{p.unread > 0 ? `새 ${p.unread}` : p.count}</span>
          </button>
        ))}
      </nav>
      <div className="lg-book">
        <div className="lg-head">
          <h3>
            {current.name}
            <small>대장</small>
          </h3>
          <span className="lg-facts">
            리포트 <b>{current.count}</b>개 · 주제 <b>{current.topics.length}</b>개 · 정할 것 남음 <b>{current.open}</b>개{last ? ` · 마지막 ${last.slice(5, 16)}` : ''}
          </span>
          <button
            type="button"
            className="fx-action lg-export"
            title="이 대장을 HTML 한 장으로 내려받아요"
            onClick={() => download(`${current.name}-대장-${stampOf({ modified_ms: Date.now() } as ReportInfo).slice(0, 10)}.html`.replace(/[\\/:*?"<>|]/g, '-'), ledgerHtml(current))}
          >
            <Icon name="down" size={14} />
            <span>내보내기</span>
          </button>
        </div>
        <div className="lg-tools">
          <input className="lg-search" type="search" value={query} placeholder="이 프로젝트에서 찾기" aria-label="이 프로젝트에서 찾기" onChange={(e) => setQuery(e.target.value)} />
          {(current.open > 0 || openOnly) && (
            <button type="button" className={`filter-chip ${openOnly ? 'on' : ''}`} aria-pressed={openOnly} onClick={() => setOpenOnly(!openOnly)}>
              정할 것 남음 {current.open}
            </button>
          )}
        </div>
        {current.topics.length > 3 && !compact && !needle && !openOnly && (
          <div className="lg-jump" aria-label="주제로 가기">
            {topics
              .slice()
              .sort((a, b) => a.no - b.no)
              .map((t) => (
              <button key={t.name} type="button" onClick={() => document.getElementById(`lg-topic-${t.no}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
                {t.no}. {t.name}
                <span>{t.rows.length}</span>
              </button>
            ))}
          </div>
        )}
        {topics.length === 0 && <div className="lane-empty">여기에 맞는 리포트가 없어요.</div>}
        {topics.map((t) => {
          const targets = t.rows.map((row) => targetOf(row.report.file));
          const allOn = picking && targets.every((target) => picked.has(target));
          const span = t.rows.length > 1 ? `${t.rows[t.rows.length - 1].stamp.slice(5, 10)} ~ ${t.rows[0].stamp.slice(5, 10)}` : t.rows[0].stamp.slice(5, 10);
          const closed = shut.has(t.name);
          return (
            <section key={t.name} id={`lg-topic-${t.no}`} className={`lg-topic ${closed ? 'shut' : ''}`}>
              <div className="lg-topic-head">
                <span className="lg-no">{t.no}</span>
                {renaming?.topic === t.name ? (
                  <input
                    className="lg-rename"
                    autoFocus
                    value={renaming.text}
                    maxLength={60}
                    aria-label="주제 이름"
                    onChange={(e) => setRenaming({ topic: t.name, text: e.target.value })}
                    onBlur={() => rename(t)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') rename(t);
                      else if (e.key === 'Escape') {
                        e.stopPropagation();
                        setRenaming(null);
                      }
                    }}
                  />
                ) : (
                  <button type="button" className="lg-topic-name" aria-expanded={!closed} onClick={() => toggleShut(t.name)}>
                    <h4>{t.name}</h4>
                  </button>
                )}
                {!picking && !renaming && t.name !== NO_TOPIC && (
                  <button type="button" className="lg-edit" disabled={!connected} title="주제 이름 고치기(같은 이름으로 고치면 합쳐져요)" aria-label={`${t.name} 이름 고치기`} onClick={() => setRenaming({ topic: t.name, text: t.name })}>
                    <Icon name="edit" size={13} />
                  </button>
                )}
                {picking && (
                  <button type="button" className="fx-day-all" aria-label={`${t.name} ${allOn ? '전부 풀기' : '전부 고르기'}`} onClick={() => onToggle(targets)}>
                    {allOn ? '전부 풀기' : '전부 고르기'}
                  </button>
                )}
                <span className="lg-span">
                  {t.rows.length}개 · {span}
                </span>
                <button type="button" className="lg-fold" aria-label={closed ? `${t.name} 펼치기` : `${t.name} 접기`} onClick={() => toggleShut(t.name)}>
                  <Icon name="chevron" size={12} />
                </button>
              </div>
              {!closed && (
                <ol>
                  {t.rows.map(({ report: r, stamp, no }) => {
                    const target = targetOf(r.file);
                    const on = picking && picked.has(target);
                    return (
                      <li key={r.file}>
                        <button
                          type="button"
                          className={`lg-row ${isUnread(r) ? 'unread' : ''} ${on ? 'picked' : ''} ${!picking && file === r.file ? 'selected' : ''}`}
                          data-current={!picking && file === r.file ? 'true' : undefined}
                          aria-pressed={picking ? on : undefined}
                          onClick={() => (picking ? onToggle([target]) : onOpen(r.file))}
                          {...(picking ? {} : rowProps(r))}
                        >
                          <span className="lg-ix">{picking ? <span className="fx-pick">{on && <Icon name="check" size={13} />}</span> : `${t.no}.${no}`}</span>
                          <span className="lg-line">
                            {isUnread(r) && <span className="fx-dot" role="img" aria-label="안 읽음" />}
                            <span className="lg-title">{r.title}</span>
                            <span className="lg-ext">{/\.html?$/i.test(r.file) ? 'html' : 'md'}</span>
                            <span className="lg-lead" aria-hidden="true" />
                            <span className="lg-when">{stamp.slice(5, 10)}</span>
                          </span>
                          {r.summary && <span className="lg-summary">{r.summary}</span>}
                          {isOpen(r) && (
                            <span className="lg-decide">
                              <span className="lg-pill">정할 것</span>
                              <span>{r.decide}</span>
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
