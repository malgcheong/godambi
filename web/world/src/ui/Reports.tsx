// 리포트 화면: 세션들이 리포트 폴더에 쓴 보고서를 날짜별로 묶어 보고, 넓게 읽는다.

import { Button } from '@astryxdesign/core/Button';
import { IconButton } from '@astryxdesign/core/IconButton';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { bridge } from '../bridge';
import { Icon } from './Icon';
import { Markdown } from './Markdown';
import { BASE } from './Attachments';
import { Files } from './Files';
import { REPORT_DRAG_TYPE, openChatWith, reportPreText, setDragging, taskOfReport, useStore, type ReportInfo } from './state';

// 데몬과 같은 PC 에서 보고 있는가(탐색기 열기는 데몬 PC 에서만 뜻이 있다).
const onDaemonPc = ['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname);

function openFolder(file: string | null): void {
  bridge.send({ type: 'open_reports_folder', file });
}

// 경로를 클립보드에 복사한다. 막혀 있으면 아무 일도 하지 않는다.
function copyPath(path: string, done: () => void): void {
  navigator.clipboard?.writeText(path).then(done, () => {});
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function whenLabel(report: ReportInfo): string {
  if (report.date) return report.date;
  const d = new Date(report.modified_ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function toneOf(status: string | null): string {
  if (status === '완료') return 'ok';
  if (status === '막힘') return 'bad';
  if (status === '일부') return 'warn';
  return 'quiet';
}

// 머리말(`---` 사이)을 떼고 본문만.
function bodyOf(text: string): string {
  const clean = text.replace(/^﻿/, '');
  if (!clean.startsWith('---')) return clean;
  const end = clean.indexOf('\n---', 3);
  if (end < 0) return clean;
  return clean.slice(clean.indexOf('\n', end + 1) + 1);
}

// 목록 묶음: 오늘 / 어제 / 이번 주 / 그 전(달별).
function groupOf(ms: number): string {
  const day = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const today = day(new Date());
  const that = day(new Date(ms));
  const days = Math.round((today - that) / 86_400_000);
  if (days <= 0) return '오늘';
  if (days === 1) return '어제';
  if (days < 7) return '이번 주';
  const d = new Date(ms);
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월`;
}

// 두 제목이 같은 글인가(빈칸·문장부호·대소문자는 무시).
function sameTitle(a: string, b: string): boolean {
  const norm = (s: string): string => s.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
  return norm(a) !== '' && norm(a) === norm(b);
}

function isHtml(file: string): boolean {
  return /\.html?$/i.test(file);
}

// HTML 리포트의 주소. 같은 폴더의 그림·자료가 따라 보이게 리포트 폴더 기준 경로 그대로.
function reportUrl(file: string): string {
  return `${BASE}/report-files/${file.split('/').map(encodeURIComponent).join('/')}`;
}

const MODE_KEY = 'godambi-files-mode';

// 파일 화면: 「리포트」(쓴 보고서를 날짜별로 읽기)와 「폴더」(쌓아 둔 폴더를 웹하드처럼 둘러보기).
export function Reports() {
  const wanted = useStore((s) => s.openReport);
  const [mode, setMode] = useState<'reports' | 'files'>(() => {
    try {
      return window.localStorage.getItem(MODE_KEY) === 'files' ? 'files' : 'reports';
    } catch {
      return 'reports';
    }
  });
  const pick = (next: 'reports' | 'files'): void => {
    setMode(next);
    try {
      window.localStorage.setItem(MODE_KEY, next);
    } catch {
      // 저장이 막혀 있으면 다음에 리포트부터 연다.
    }
  };
  // 다른 화면에서 리포트를 열어 달라고 하면 리포트 보기로 간다.
  useEffect(() => {
    if (wanted) setMode('reports');
  }, [wanted]);
  const switcher = (
    <div className="fx-mode" role="group" aria-label="보기">
      <button type="button" className={mode === 'reports' ? 'on' : ''} aria-pressed={mode === 'reports'} onClick={() => pick('reports')}>
        리포트
      </button>
      <button type="button" className={mode === 'files' ? 'on' : ''} aria-pressed={mode === 'files'} onClick={() => pick('files')}>
        폴더
      </button>
    </div>
  );
  return mode === 'files' ? <Files switcher={switcher} /> : <ReportList switcher={switcher} />;
}

function ReportList({ switcher }: { switcher: ReactNode }) {
  const reports = useStore((s) => s.reports);
  const loaded = useStore((s) => s.reportsLoaded);
  const dir = useStore((s) => s.reportsDir);
  const doc = useStore((s) => s.reportDoc);
  const wanted = useStore((s) => s.openReport);
  const connected = useStore((s) => s.connected);
  const tasks = useStore((s) => s.tasks);
  const members = useStore((s) => s.members);
  const [copied, setCopied] = useState(false);
  // 지우기 단추를 한 번 누르면 「지울까요?」 로 바뀐다.
  const [confirming, setConfirming] = useState(false);
  // 폰 읽기 화면: 「요청」·파일 경로는 「정보」를 눌러야 펼친다.
  const [info, setInfo] = useState(false);
  const [query, setQuery] = useState('');
  // 쓴 세션으로 거르기(null 이면 전부), 넓게 읽기(목록 접기), 긴 리포트의 목차.
  const [who, setWho] = useState<string | null>(null);
  const [toc, setToc] = useState<{ text: string; level: number; index: number }[]>([]);
  const body = useRef<HTMLDivElement>(null);
  const [file, setFile] = useState<string | null>(wanted?.file ?? null);

  // 들어올 때마다 목록을 새로 받는다(탐색기에서 넣은 파일도 보이게).
  useEffect(() => {
    if (connected) bridge.send({ type: 'list_reports' });
  }, [connected]);
  // 업무 카드에서 고른 리포트.
  useEffect(() => {
    if (wanted) setFile(wanted.file);
  }, [wanted]);
  useEffect(() => {
    setConfirming(false);
    setInfo(false);
  }, [file]);
  // 읽는 중에 Esc 를 누르면 목록으로(입력 칸에 쓰는 중이면 그대로).
  useEffect(() => {
    if (!file) return;
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      if (event.key !== 'Escape' || target?.closest('input, textarea')) return;
      setFile(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [file]);
  // 고른 리포트가 목록에서 사라지면(지웠으면) 목록으로 돌아간다.
  useEffect(() => {
    if (file && loaded && !reports.some((r) => r.file === file)) setFile(null);
  }, [file, loaded, reports]);
  // 고른 리포트의 본문을 받는다(HTML 은 칸 안에서 데몬 주소로 바로 연다).
  useEffect(() => {
    if (file && connected && !isHtml(file)) bridge.send({ type: 'get_report', file });
  }, [file, connected]);

  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return reports.filter((r) => {
      if (who && r.author !== who) return false;
      const hay = `${r.title} ${r.author ?? ''} ${r.request ?? ''} ${r.file}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [reports, query, who]);
  // 거름 칩: 많이 쓴 작성자부터 여섯.
  const authors = useMemo(() => {
    const count = new Map<string, number>();
    for (const r of reports) if (r.author) count.set(r.author, (count.get(r.author) ?? 0) + 1);
    return Array.from(count).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name]) => name);
  }, [reports]);

  const current = file ? (reports.find((r) => r.file === file) ?? null) : null;
  const source = current ? taskOfReport(tasks, current, members) : null;
  // 이 리포트를 쓴 세션: 이름이 같은 세션, 없으면 그 일을 한 세션.
  const writer = (current?.author ? members.find((m) => m.name === current.author) : undefined) ?? (source ? members.find((m) => m.id === source.to) : undefined);
  const fullPath = file ? `${dir}\\${file.replace(/\//g, '\\')}` : '';
  const text = doc && doc.file === file ? doc.text : null;
  const title = current?.title ?? file ?? '';

  // 본문이 그려지면 제목들로 목차를 만든다(제목이 셋 이상일 때만 보여 준다).
  useEffect(() => {
    const el = body.current;
    if (!el || text === null) {
      setToc([]);
      return;
    }
    const heads = Array.from(el.querySelectorAll<HTMLElement>('.md h1, .md h2, .md h3'));
    setToc(heads.map((h, index) => ({ text: h.textContent?.trim() ?? '', level: Number(h.tagName[1]), index })));
    // 본문 첫 제목이 머리 제목과 같으면 표시해 둔다(폰에서는 숨긴다 — 같은 글이 두 번 보이지 않게).
    const first = el.querySelector('.md')?.firstElementChild;
    if (first && /^H[12]$/.test(first.tagName)) first.classList.toggle('dup-title', sameTitle(first.textContent ?? '', title));
  }, [text, file, title]);
  const jump = (index: number): void => {
    body.current?.querySelectorAll<HTMLElement>('.md h1, .md h2, .md h3')[index]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className={`sheet-body reports ${file ? 'reading' : ''}`}>
      <div className="report-split">
        <nav className="report-list">
          <div className="report-top">
          {switcher}
          <div className="report-search">
            <TextInput label="찾기" isLabelHidden size="sm" value={query} placeholder="제목, 작성자, 요청으로 찾기" hasClear onChange={setQuery} width="100%" />
          </div>
          {onDaemonPc && <Button label="폴더 열기" size="sm" variant="ghost" tooltip={dir} isDisabled={!connected} onClick={() => openFolder(null)} />}
          {authors.length > 1 && (
            <div className="report-filters" role="group" aria-label="쓴 세션으로 거르기">
              <button type="button" className={`filter-chip ${who === null ? 'on' : ''}`} onClick={() => setWho(null)}>
                전부
              </button>
              {authors.map((name) => (
                <button key={name} type="button" className={`filter-chip ${who === name ? 'on' : ''}`} onClick={() => setWho(who === name ? null : name)}>
                  {name}
                </button>
              ))}
            </div>
          )}
          </div>
          <div className="report-items">
          {!loaded ? (
            <div className="lane-empty">불러오는 중</div>
          ) : shown.length === 0 ? (
            <div className="lane-empty">{reports.length === 0 ? '아직 리포트가 없어요. 세션에게 「리포트로 정리해 줘」라고 시켜 보세요.' : '찾는 리포트가 없어요.'}</div>
          ) : (
            shown.map((report, i) => (
              <Fragment key={report.file}>
              {(i === 0 || groupOf(shown[i - 1].modified_ms) !== groupOf(report.modified_ms)) && (
                <div className="report-group">{groupOf(report.modified_ms)}</div>
              )}
              <button
                key={report.file}
                type="button"
                className={`report-row ${report.file === file ? 'selected' : ''}`}
                onClick={() => setFile(report.file)}
                draggable
                title="끌어서 채팅이나 세션 칸에 놓으면 이어서 시킬 글이 채워져요"
                onDragStart={(event) => {
                  event.dataTransfer.setData(REPORT_DRAG_TYPE, report.file);
                  event.dataTransfer.setData('text/plain', reportPreText(report));
                  event.dataTransfer.effectAllowed = 'copy';
                  setDragging(true);
                }}
                onDragEnd={() => setDragging(false)}
              >
                <span className="report-title">{report.title}</span>
                <span className="report-meta">
                  <span>{report.author ?? '작성자 모름'}</span>
                  <span>{whenLabel(report)}</span>
                  {report.status && <span className={`pill ${toneOf(report.status)}`}>{report.status}</span>}
                </span>
              </button>
              </Fragment>
            ))
          )}
          </div>
        </nav>
        <article className="report-view">
          {!file ? (
            <div className="empty">왼쪽에서 리포트를 고르세요.</div>
          ) : (
            <>
              <div className={`report-head ${info ? 'info-open' : ''}`}>
                <button type="button" className="report-back" aria-label="목록으로" title="목록으로" onClick={() => setFile(null)}>
                  <Icon name="back" size={16} />
                  <span className="report-back-label">목록으로</span>
                </button>
                <div className="report-title-row">
                  <h3 className="report-heading" title={title}>{title}</h3>
                  {confirming ? (
                    <div className="report-confirm">
                      <span>지운 것 폴더로 옮길까요?</span>
                      <button
                        type="button"
                        className="btn danger"
                        disabled={!connected}
                        onClick={() => {
                          bridge.send({ type: 'delete_report', file });
                          setConfirming(false);
                        }}
                      >
                        옮기기
                      </button>
                      <Button label="취소" size="sm" variant="ghost" onClick={() => setConfirming(false)} />
                    </div>
                  ) : (
                <div className="report-actions">
                  {writer && (
                    <IconButton
                      label={`${writer.name}과 대화`}
                      tooltip={`이 리포트를 쓴 「${writer.name}」 와 대화 열기`}
                      size="sm"
                      variant="ghost"
                      icon={<Icon name="chat" size={17} />}
                      onClick={() => openChatWith(writer.id)}
                    />
                  )}
                  {onDaemonPc && (
                    <IconButton
                      label="탐색기에서 보기"
                      tooltip="탐색기에서 보기"
                      size="sm"
                      variant="ghost"
                      icon={<Icon name="folder" size={17} />}
                      isDisabled={!connected}
                      onClick={() => openFolder(file)}
                    />
                  )}
                  <IconButton
                    label={copied ? '복사했어요' : '경로 복사'}
                    tooltip={copied ? '복사했어요' : '경로 복사'}
                    size="sm"
                    variant="ghost"
                    icon={<Icon name={copied ? 'check' : 'copy'} size={17} />}
                    onClick={() => copyPath(fullPath, () => {
                      setCopied(true);
                      window.setTimeout(() => setCopied(false), 1500);
                    })}
                  />
                  <IconButton
                    label="리포트 지우기"
                    tooltip="지우기(리포트 폴더의 _지운것 으로 옮겨요)"
                    size="sm"
                    variant="ghost"
                    icon={<Icon name="trash" size={17} />}
                    isDisabled={!connected}
                    onClick={() => setConfirming(true)}
                  />
                </div>
                  )}
                </div>
                <div className="report-facts">
                  {current?.author && <span className="report-author">{current.author}</span>}
                  {current && <span>{whenLabel(current)}</span>}
                  {current?.status && <span className={`pill ${toneOf(current.status)}`}>{current.status}</span>}
                  <button type="button" className="report-info-toggle" aria-expanded={info} onClick={() => setInfo(!info)}>
                    {info ? '정보 접기' : '정보'}
                    <Icon name="chevron" size={14} />
                  </button>
                </div>
                {current?.request && (
                  <div className="report-request">
                    <span className="report-label">요청</span>
                    <span>{current.request}</span>
                  </div>
                )}
                <div className="report-path" title={`${dir}/${file}`}>
                  {file}
                </div>
              </div>
              {isHtml(file) ? (
                <iframe
                  key={file}
                  className="report-frame"
                  title={current?.title ?? file}
                  src={reportUrl(file)}
                  sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
                />
              ) : (
                <div className="report-read">
                  <div className="report-body" ref={body}>
                    {text === null ? <div className="dim">불러오는 중</div> : <Markdown text={bodyOf(text)} />}
                  </div>
                  {toc.length >= 3 && (
                    <nav className="report-toc" aria-label="목차">
                      <div className="report-toc-title">목차</div>
                      {toc.map((h) => (
                        <button key={h.index} type="button" className={`toc-item l${h.level}`} onClick={() => jump(h.index)}>
                          {h.text}
                        </button>
                      ))}
                    </nav>
                  )}
                </div>
              )}
            </>
          )}
        </article>
      </div>
    </div>
  );
}
