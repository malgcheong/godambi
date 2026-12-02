// 파일 화면: 고담비가 쌓아 둔 폴더(작업물·받은 파일·기억·매뉴얼)를 웹하드처럼 둘러본다.
// 폴더를 타고 들어가고, 파일을 고르면 그림·영상·글·HTML 을 그 자리에서 보고 내려받는다.
// 「작업물」 맨 위에는 달 폴더와 함께 최근 리포트가 날짜별로 나오고, 리포트를 열면 쓴 세션·요청·상태가 같이 보인다.

import { TextInput } from '@astryxdesign/core/TextInput';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { bridge } from '../bridge';
import { BASE } from './Attachments';
import { Icon } from './Icon';
import { Markdown } from './Markdown';
import { REPORT_DRAG_TYPE, openChatWith, reportPreText, setDragging, taskOfReport, useStore, type FileEntry, type ReportInfo } from './state';

type Kind = 'image' | 'video' | 'audio' | 'html' | 'markdown' | 'text' | 'pdf' | 'other';

const KINDS: Record<string, Kind> = {
  png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', gif: 'image', svg: 'image',
  mp4: 'video', webm: 'video', mov: 'video',
  mp3: 'audio', wav: 'audio', m4a: 'audio',
  html: 'html', htm: 'html',
  md: 'markdown',
  txt: 'text', log: 'text', csv: 'text', json: 'text', toml: 'text', yaml: 'text', yml: 'text', js: 'text', mjs: 'text', ts: 'text', tsx: 'text', css: 'text', rs: 'text', py: 'text', sh: 'text',
  pdf: 'pdf',
};

function extOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function kindOf(name: string): Kind {
  return KINDS[extOf(name)] ?? 'other';
}

export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)}KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)}GB`;
}

function dayLabel(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function join(path: string, name: string): string {
  return path ? `${path}/${name}` : name;
}

// 데몬이 내주는 파일 주소. 같은 폴더의 그림·자료가 따라 보이게 폴더 기준 경로 그대로.
function fileUrl(root: string, path: string): string {
  return `${BASE}/files/${root}/${path.split('/').map(encodeURIComponent).join('/')}`;
}

// 머리말(`---` 사이)을 떼고 본문만.
function bodyOf(text: string): string {
  const clean = text.replace(/^﻿/, '');
  if (!clean.startsWith('---')) return clean;
  const end = clean.indexOf('\n---', 3);
  if (end < 0) return clean;
  return clean.slice(clean.indexOf('\n', end + 1) + 1);
}

// 데몬과 같은 PC 에서 보고 있는가(탐색기 열기는 데몬 PC 에서만 뜻이 있다).
const onDaemonPc = ['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname);

function whenLabel(report: ReportInfo): string {
  return report.date ?? dayLabel(report.modified_ms);
}

// 상태 도장에는 첫 낱말만 쓴다(「완료(…덧붙인 말)」 처럼 길게 적힌 것이 카드 밖으로 넘치지 않게).
function shortStatus(status: string): string {
  return status.split(/[\s(（:,·]/)[0] || status;
}

function toneOf(status: string | null): string {
  const word = status ? shortStatus(status) : null;
  if (word === '완료') return 'ok';
  if (word === '막힘') return 'bad';
  if (word === '일부') return 'warn';
  return 'quiet';
}

// 최근 리포트 묶음: 오늘 / 어제 / 이번 주 / 그 전(달별).
function groupOf(ms: number): string {
  const day = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(new Date()) - day(new Date(ms))) / 86_400_000);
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

// 리포트 타일·카드를 끌어 채팅이나 세션 칸에 놓으면 이어서 시킬 글이 채워진다.
function dragProps(report: ReportInfo) {
  return {
    draggable: true,
    onDragStart: (event: React.DragEvent): void => {
      event.dataTransfer.setData(REPORT_DRAG_TYPE, report.file);
      event.dataTransfer.setData('text/plain', reportPreText(report));
      event.dataTransfer.effectAllowed = 'copy';
      setDragging(true);
    },
    onDragEnd: (): void => setDragging(false),
  };
}

const LAST_ROOT = 'godambi-files-root';
// 지운 것을 모아 두는 폴더(뿌리 바로 아래). 이 안에서는 고르거나 지우지 않는다.
const TRASH = '_지운것';
// 화면에서 지울 수 있는 뿌리.
const TRASHABLE = ['reports', 'inbox'];

function savedRoot(): string {
  try {
    return window.localStorage.getItem(LAST_ROOT) ?? 'reports';
  } catch {
    return 'reports';
  }
}

export function Files() {
  const connected = useStore((s) => s.connected);
  const roots = useStore((s) => s.fileRoots);
  const listing = useStore((s) => s.fileList);
  const doc = useStore((s) => s.fileText);
  const filesRev = useStore((s) => s.filesRev);
  const reports = useStore((s) => s.reports);
  const reportsLoaded = useStore((s) => s.reportsLoaded);
  const wanted = useStore((s) => s.openReport);
  const tasks = useStore((s) => s.tasks);
  const members = useStore((s) => s.members);
  const [root, setRoot] = useState(() => (wanted ? 'reports' : savedRoot()));
  const [path, setPath] = useState('');
  // 고른 파일(뿌리 기준 경로). 없으면 폴더를 보는 중이다.
  const [file, setFile] = useState<string | null>(wanted?.file ?? null);
  const [query, setQuery] = useState('');
  // 최근 리포트를 쓴 세션으로 거르기(null 이면 전부).
  const [who, setWho] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // 지우기 단추를 한 번 누르면 「옮길까요?」 로 바뀐다.
  const [confirming, setConfirming] = useState(false);
  // 폰 읽기 화면: 「요청」·파일 경로는 「정보」를 눌러야 펼친다.
  const [info, setInfo] = useState(false);
  // 여러 개 고르기: 켜면 타일을 눌러 고르고 한 번에 지운 것으로 옮긴다. 고른 것은 뿌리 기준 경로.
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [asking, setAsking] = useState(false);
  const [toc, setToc] = useState<{ text: string; level: number; index: number }[]>([]);
  const body = useRef<HTMLDivElement>(null);

  // 폴더 목록은 들어올 때와 리포트 목록이 바뀔 때(지웠을 때) 새로 받는다.
  useEffect(() => {
    // 받은 파일 맨 위는 날짜 폴더를 펼쳐 한꺼번에 받는다.
    if (connected) bridge.send({ type: 'list_files', root, path, deep: root === 'inbox' && path === '' });
  }, [connected, root, path, reports, filesRev]);
  useEffect(() => {
    if (connected) bridge.send({ type: 'list_reports' });
  }, [connected]);
  useEffect(() => {
    setQuery('');
    setPicking(false);
    setPicked(new Set());
    setAsking(false);
  }, [root, path]);
  // 다른 화면(업무 카드)에서 리포트를 열어 달라고 하면 작업물에서 그 리포트를 연다.
  useEffect(() => {
    if (!wanted) return;
    setRoot('reports');
    setFile(wanted.file);
  }, [wanted]);
  useEffect(() => {
    setConfirming(false);
    setInfo(false);
  }, [file]);
  const kind = file ? kindOf(file) : null;
  useEffect(() => {
    if (file && connected && (kind === 'markdown' || kind === 'text')) bridge.send({ type: 'get_file', root, path: file });
  }, [file, kind, root, connected]);
  // 파일을 보는 중에 Esc 를 누르면 폴더로.
  useEffect(() => {
    if (!file) return;
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      if (event.key === 'Escape' && !target?.closest('input, textarea')) setFile(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [file]);

  const inReports = root === 'reports';
  // 리포트 폴더 기준 경로 → 리포트 정보. 작업물 안에서만 쓴다.
  const reportOf = useMemo(() => new Map(reports.map((r) => [r.file, r])), [reports]);
  const reportAt = (entryPath: string, entry: FileEntry): ReportInfo | null =>
    !inReports ? null : (reportOf.get(entry.dir ? `${entryPath}/index.html` : entryPath) ?? null);
  // 작업물 맨 위: 달 폴더 아래에 최근 리포트를 날짜별로 보인다.
  const feed = inReports && path === '';
  // 받은 파일 맨 위: 날짜 폴더를 펼쳐 그림 격자로 한꺼번에 보인다.
  const flat = root === 'inbox' && path === '';
  const inTrash = (file ?? path).split('/')[0] === TRASH;
  const canTrash = TRASHABLE.includes(root) && !inTrash;
  // 지울 때 옮길 것: HTML 리포트 폴더의 첫 화면이면 폴더째.
  const trashTarget = (target: string): string => {
    const parts = target.split('/');
    return inReports && reportOf.has(target) && parts.length >= 3 && /^index\.html$/i.test(parts[parts.length - 1]) ? parts.slice(0, -1).join('/') : target;
  };

  const here = listing && listing.root === root && listing.path === path ? listing.entries : null;
  const words = useMemo(() => query.toLowerCase().split(/\s+/).filter(Boolean), [query]);
  const shown = useMemo(
    () =>
      (here ?? []).filter((e) => {
        const report = reportAt(join(path, e.name), e);
        const hay = `${e.name} ${report ? `${report.title} ${report.author ?? ''}` : ''}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [here, words, reportOf, path, inReports],
  );
  const recent = useMemo(
    () =>
      reports.filter((r) => {
        if (who && r.author !== who) return false;
        const hay = `${r.title} ${r.author ?? ''} ${r.request ?? ''} ${r.file}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      }),
    [reports, who, words],
  );
  // 거름 칩: 많이 쓴 작성자부터 여섯.
  const authors = useMemo(() => {
    const count = new Map<string, number>();
    for (const r of reports) if (r.author) count.set(r.author, (count.get(r.author) ?? 0) + 1);
    return Array.from(count).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name]) => name);
  }, [reports]);
  const total = useMemo(() => (here ?? []).reduce((sum, e) => sum + e.size, 0), [here]);
  // 지금 화면에서 고를 수 있는 것: 뿌리 기준 경로 → 크기.
  const pickable = useMemo(() => {
    const out = new Map<string, number>();
    if (feed) for (const r of recent) out.set(trashTarget(r.file), r.size);
    else for (const e of shown) if (!(flat && e.dir)) out.set(join(path, e.name), e.size);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feed, flat, recent, shown, path, reportOf]);
  const pickedSize = useMemo(() => Array.from(picked).reduce((sum, p) => sum + (pickable.get(p) ?? 0), 0), [picked, pickable]);
  const toggle = (targets: string[]): void => {
    const next = new Set(picked);
    const allOn = targets.every((t) => next.has(t));
    for (const t of targets) {
      if (allOn) next.delete(t);
      else next.add(t);
    }
    setPicked(next);
    setAsking(false);
  };
  const stopPicking = (): void => {
    setPicking(false);
    setPicked(new Set());
    setAsking(false);
  };
  const rootInfo = roots.find((r) => r.key === root);
  const crumbs = path ? path.split('/') : [];

  const go = (nextRoot: string, nextPath: string): void => {
    setRoot(nextRoot);
    setPath(nextPath);
    setFile(null);
    try {
      window.localStorage.setItem(LAST_ROOT, nextRoot);
    } catch {
      // 저장이 막혀 있으면 다음에 작업물부터 연다.
    }
  };
  const open = (entry: FileEntry): void => {
    const target = join(path, entry.name);
    if (!entry.dir) setFile(target);
    // HTML 리포트 폴더는 바로 첫 화면을 연다(폴더 안은 「폴더 안 보기」 로).
    else if (entry.report) setFile(`${target}/index.html`);
    else go(root, target);
  };

  const current = file ? ((here ?? []).find((e) => join(path, e.name) === file) ?? null) : null;
  const report = file && inReports ? (reportOf.get(file) ?? null) : null;
  const name = file ? file.split('/').pop() ?? file : '';
  // 리포트 폴더의 첫 화면을 보는 중이면 폴더 이름이 제목이다.
  const viaFolder = file !== null && current === null && file.endsWith('/index.html');
  const title = report?.title ?? (viaFolder && file ? file.split('/').slice(-2, -1)[0] : name);
  const text = doc && doc.root === root && doc.path === file ? doc.text : null;
  const fullPath = rootInfo && file ? `${rootInfo.dir}/${file}` : '';
  const source = report ? taskOfReport(tasks, report, members) : null;
  // 이 리포트를 쓴 세션: 이름이 같은 세션, 없으면 그 일을 한 세션.
  const writer = report ? ((report.author ? members.find((m) => m.name === report.author) : undefined) ?? (source ? members.find((m) => m.id === source.to) : undefined)) : undefined;

  // 글이 그려지면 제목들로 목차를 만든다(제목이 셋 이상일 때만 보여 준다).
  useEffect(() => {
    const el = body.current;
    if (!el || text === null || kind !== 'markdown') {
      setToc([]);
      return;
    }
    const heads = Array.from(el.querySelectorAll<HTMLElement>('.md h1, .md h2, .md h3'));
    setToc(heads.map((h, index) => ({ text: h.textContent?.trim() ?? '', level: Number(h.tagName[1]), index })));
    // 본문 첫 제목이 머리 제목과 같으면 표시해 둔다(폰에서는 숨긴다 — 같은 글이 두 번 보이지 않게).
    const first = el.querySelector('.md')?.firstElementChild;
    if (first && /^H[12]$/.test(first.tagName)) first.classList.toggle('dup-title', sameTitle(first.textContent ?? '', title));
  }, [text, file, title, kind]);
  const jump = (index: number): void => {
    body.current?.querySelectorAll<HTMLElement>('.md h1, .md h2, .md h3')[index]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const tile = (entry: FileEntry) => {
    const k = entry.dir ? null : kindOf(entry.name);
    const entryPath = join(path, entry.name);
    const rep = reportAt(entryPath, entry);
    return (
      <button
        key={entry.name}
        type="button"
        className={`fx-tile ${entry.dir ? 'fx-dir' : ''} ${picking && picked.has(entryPath) ? 'picked' : ''}`}
        title={entry.name}
        aria-pressed={picking ? picked.has(entryPath) : undefined}
        onClick={() => (picking ? toggle([entryPath]) : open(entry))}
        {...(rep && !picking ? dragProps(rep) : {})}
      >
        <span className="fx-thumb">
          {picking && <span className="fx-pick">{picked.has(entryPath) && <Icon name="check" size={13} />}</span>}
          {entry.dir && entry.cover ? (
            <>
              <img src={fileUrl(root, `${entryPath}/${entry.cover}`)} alt="" loading="lazy" decoding="async" />
              <span className="fx-badge">
                <Icon name={entry.report ? 'book' : 'folder'} size={14} />
              </span>
            </>
          ) : entry.dir ? (
            <Icon name={entry.report ? 'book' : 'folder'} size={30} />
          ) : k === 'image' ? (
            <img src={fileUrl(root, entryPath)} alt="" loading="lazy" decoding="async" />
          ) : (
            <span className="fx-ext">{extOf(entry.name) || '파일'}</span>
          )}
        </span>
        <span className="fx-name">{rep?.title ?? (flat ? entry.name.split('/').pop() : entry.name)}</span>
        <span className="fx-meta">
          <span className="fx-by">{rep ? (rep.author ?? '리포트') : entry.dir ? (entry.report ? '리포트' : `${entry.items ?? 0}개`) : sizeLabel(entry.size)}</span>
          {rep?.status && <span className={`pill ${toneOf(rep.status)}`} title={rep.status}>{shortStatus(rep.status)}</span>}
          <span>{flat ? dayLabel(entry.modified_ms).slice(11, 16) : dayLabel(entry.modified_ms).slice(5, 10)}</span>
        </span>
      </button>
    );
  };
  // 받은 파일을 펼친 격자: 지운 것 폴더는 따로, 파일은 날짜 폴더별로 묶는다.
  const flatDirs = flat ? shown.filter((e) => e.dir) : [];
  // 경로가 `<날짜>/<시각>_<이름>` 이라 이름 역순이 새 것부터다(파일을 옮겨 와 고친 시각이 바뀌어도 맞다).
  const flatFiles = flat ? shown.filter((e) => !e.dir).sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0)) : [];
  const dayOf = (entry: FileEntry): string => (entry.name.includes('/') ? entry.name.split('/')[0] : '날짜 없음');

  return (
    <div className={`sheet-body fx ${file ? 'fx-reading' : ''}`}>
      {!file ? (
        <>
          <div className="fx-top">
            <div className="fx-roots" role="group" aria-label="폴더 고르기">
              {roots.map((r) => (
                <button key={r.key} type="button" className={`filter-chip ${r.key === root ? 'on' : ''}`} title={r.dir} onClick={() => go(r.key, '')}>
                  {r.name}
                </button>
              ))}
            </div>
            <div className="fx-search">
              <TextInput label="찾기" isLabelHidden size="sm" value={query} placeholder={feed ? '제목, 작성자, 요청으로 찾기' : '이 폴더에서 이름으로 찾기'} hasClear onChange={setQuery} width="100%" />
            </div>
          </div>
          <div className="fx-crumbs" aria-label="지금 폴더">
            <button type="button" className="fx-crumb" disabled={crumbs.length === 0} onClick={() => go(root, '')}>
              {rootInfo?.name ?? root}
            </button>
            {crumbs.map((part, i) => (
              <span key={`${i}-${part}`} className="fx-crumb-step">
                <Icon name="chevron" size={11} />
                <button type="button" className="fx-crumb" disabled={i === crumbs.length - 1} onClick={() => go(root, crumbs.slice(0, i + 1).join('/'))}>
                  {part}
                </button>
              </span>
            ))}
            {feed && onDaemonPc && (
              <button type="button" className="fx-crumb fx-reveal" title={rootInfo?.dir} disabled={!connected} onClick={() => bridge.send({ type: 'open_reports_folder', file: null })}>
                탐색기에서 열기
              </button>
            )}
            {here && (
              <span className="fx-count">
                {feed ? `리포트 ${reports.length}건` : `${flat ? flatFiles.length : here.length}개${total > 0 ? ` · ${sizeLabel(total)}` : ''}`}
              </span>
            )}
            {canTrash && !picking && pickable.size > 0 && (
              <button type="button" className="fx-action fx-pick-start" disabled={!connected} onClick={() => setPicking(true)}>
                <Icon name="check" size={14} />
                <span>여러 개 고르기</span>
              </button>
            )}
          </div>
          {picking && (
            <div className="fx-pickbar" role="group" aria-label="고른 것">
              <b className="fx-picked-count">
                {picked.size}개 골랐어요{pickedSize > 0 ? ` · ${sizeLabel(pickedSize)}` : ''}
              </b>
              {asking ? (
                <div className="report-confirm">
                  <span>「{TRASH}」 폴더로 옮길까요?</span>
                  <button
                    type="button"
                    className="btn danger"
                    disabled={!connected}
                    onClick={() => {
                      bridge.send({ type: 'trash_files', root, paths: Array.from(picked) });
                      stopPicking();
                    }}
                  >
                    옮기기
                  </button>
                  <button type="button" className="fx-action" onClick={() => setAsking(false)}>
                    <span>취소</span>
                  </button>
                </div>
              ) : (
                <>
                  <button type="button" className="fx-action" onClick={() => toggle(Array.from(pickable.keys()))}>
                    <span>{pickable.size > 0 && Array.from(pickable.keys()).every((p) => picked.has(p)) ? '전부 풀기' : '보이는 것 전부'}</span>
                  </button>
                  <button type="button" className="fx-action fx-trash" disabled={!connected || picked.size === 0} onClick={() => setAsking(true)}>
                    <Icon name="trash" size={14} />
                    <span>지우기</span>
                  </button>
                  <button type="button" className="fx-action" onClick={stopPicking}>
                    <span>그만</span>
                  </button>
                </>
              )}
            </div>
          )}
          {feed ? (
            <div className="fx-scroll">
              {shown.length > 0 && (
                <div className="fx-shelf" aria-label="폴더">
                  {shown.map((entry) => (
                    <button key={entry.name} type="button" className="fx-folder" title={entry.name} onClick={() => open(entry)}>
                      <Icon name={entry.dir ? 'folder' : 'book'} size={16} />
                      <span className="fx-folder-name">{entry.name}</span>
                      {entry.dir && <span className="fx-folder-count">{entry.items ?? 0}</span>}
                    </button>
                  ))}
                </div>
              )}
              {authors.length > 1 && (
                <div className="fx-who" role="group" aria-label="쓴 세션으로 거르기">
                  <button type="button" className={`filter-chip ${who === null ? 'on' : ''}`} onClick={() => setWho(null)}>
                    전부
                  </button>
                  {authors.map((author) => (
                    <button key={author} type="button" className={`filter-chip ${who === author ? 'on' : ''}`} onClick={() => setWho(who === author ? null : author)}>
                      {author}
                    </button>
                  ))}
                </div>
              )}
              <div className="fx-feed">
                {!reportsLoaded ? (
                  <div className="lane-empty fx-wide">불러오는 중</div>
                ) : recent.length === 0 ? (
                  <div className="lane-empty fx-wide">{reports.length === 0 ? '아직 리포트가 없어요. 세션에게 「리포트로 정리해 줘」라고 시켜 보세요.' : '찾는 리포트가 없어요.'}</div>
                ) : (
                  recent.map((r, i) => (
                    <Fragment key={r.file}>
                      {(i === 0 || groupOf(recent[i - 1].modified_ms) !== groupOf(r.modified_ms)) && <div className="report-group fx-wide">{groupOf(r.modified_ms)}</div>}
                      <button
                        type="button"
                        className={`report-row ${picking && picked.has(trashTarget(r.file)) ? 'picked' : ''}`}
                        title={picking ? r.title : '끌어서 채팅이나 세션 칸에 놓으면 이어서 시킬 글이 채워져요'}
                        aria-pressed={picking ? picked.has(trashTarget(r.file)) : undefined}
                        onClick={() => (picking ? toggle([trashTarget(r.file)]) : setFile(r.file))}
                        {...(picking ? {} : dragProps(r))}
                      >
                        <span className="report-title">{r.title}</span>
                        <span className="report-meta">
                          {picking && <span className="fx-pick">{picked.has(trashTarget(r.file)) && <Icon name="check" size={13} />}</span>}
                          <span>{r.author ?? '작성자 모름'}</span>
                          <span>{whenLabel(r)}</span>
                          {r.status && <span className={`pill ${toneOf(r.status)}`} title={r.status}>{shortStatus(r.status)}</span>}
                        </span>
                      </button>
                    </Fragment>
                  ))
                )}
              </div>
            </div>
          ) : flat ? (
            <div className="fx-scroll">
              {flatDirs.length > 0 && (
                <div className="fx-shelf" aria-label="폴더">
                  {flatDirs.map((entry) => (
                    <button key={entry.name} type="button" className="fx-folder" title={entry.name} onClick={() => open(entry)}>
                      <Icon name="folder" size={16} />
                      <span className="fx-folder-name">{entry.name === TRASH ? '지운 것' : entry.name}</span>
                      <span className="fx-folder-count">{entry.items ?? 0}</span>
                    </button>
                  ))}
                </div>
              )}
              <div className="fx-flat">
                {here === null ? (
                  <div className="lane-empty fx-wide">불러오는 중</div>
                ) : flatFiles.length === 0 ? (
                  <div className="lane-empty fx-wide">{here.length === 0 ? '아직 받은 파일이 없어요. 채팅에 파일을 끌어 놓으면 여기 모여요.' : '찾는 이름이 없어요.'}</div>
                ) : (
                  flatFiles.map((entry, i) => {
                    const day = dayOf(entry);
                    const ofDay = flatFiles.filter((e) => dayOf(e) === day);
                    return (
                      <Fragment key={entry.name}>
                        {(i === 0 || dayOf(flatFiles[i - 1]) !== day) && (
                          <div className="report-group fx-wide fx-day">
                            <span>{day}</span>
                            <span className="fx-day-count">{ofDay.length}개</span>
                            {picking && (
                              <button type="button" className="fx-day-all" onClick={() => toggle(ofDay.map((e) => e.name))}>
                                {ofDay.every((e) => picked.has(e.name)) ? '이 날 풀기' : '이 날 전부'}
                              </button>
                            )}
                          </div>
                        )}
                        {tile(entry)}
                      </Fragment>
                    );
                  })
                )}
              </div>
            </div>
          ) : (
            <div className="fx-grid">
              {crumbs.length > 0 && (
                <button type="button" className="fx-tile fx-up" onClick={() => go(root, crumbs.slice(0, -1).join('/'))}>
                  <span className="fx-thumb">
                    <Icon name="back" size={22} />
                  </span>
                  <span className="fx-name">위 폴더로</span>
                </button>
              )}
              {here === null ? (
                <div className="lane-empty fx-wide">불러오는 중</div>
              ) : shown.length === 0 ? (
                <div className="lane-empty fx-wide">{here.length === 0 ? '빈 폴더예요.' : '찾는 이름이 없어요.'}</div>
              ) : (
                shown.map(tile)
              )}
            </div>
          )}
        </>
      ) : (
        <article className="fx-view">
          <div className={`report-head ${info ? 'info-open' : ''}`}>
            <button type="button" className="report-back" aria-label="폴더로" title="폴더로" onClick={() => setFile(null)}>
              <Icon name="back" size={16} />
              <span className="report-back-label">폴더로</span>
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
                      bridge.send({ type: 'trash_files', root, paths: [trashTarget(file)] });
                      setConfirming(false);
                      setFile(null);
                    }}
                  >
                    옮기기
                  </button>
                  <button type="button" className="fx-action" onClick={() => setConfirming(false)}>
                    <span>취소</span>
                  </button>
                </div>
              ) : (
                <div className="fx-actions">
                  {writer && (
                    <button type="button" className="fx-action" title={`이 리포트를 쓴 「${writer.name}」 와 대화 열기`} aria-label={`${writer.name}과 대화`} onClick={() => openChatWith(writer.id)}>
                      <Icon name="chat" size={15} />
                      <span>대화</span>
                    </button>
                  )}
                  {viaFolder && (
                    <button type="button" className="fx-action" title="폴더 안 보기" aria-label="폴더 안 보기" onClick={() => go(root, file.split('/').slice(0, -1).join('/'))}>
                      <Icon name="folder" size={15} />
                      <span>폴더 안 보기</span>
                    </button>
                  )}
                  <a className="fx-action" href={fileUrl(root, file)} download={name} title="내려받기" aria-label="내려받기">
                    <Icon name="down" size={15} />
                    <span>내려받기</span>
                  </a>
                  <button
                    type="button"
                    className="fx-action"
                    title={fullPath}
                    aria-label="경로 복사"
                    onClick={() => {
                      navigator.clipboard?.writeText(fullPath).then(
                        () => {
                          setCopied(true);
                          window.setTimeout(() => setCopied(false), 1500);
                        },
                        () => {},
                      );
                    }}
                  >
                    <Icon name={copied ? 'check' : 'copy'} size={15} />
                    <span>{copied ? '복사했어요' : '경로 복사'}</span>
                  </button>
                  {inReports && onDaemonPc && (
                    <button type="button" className="fx-action" title="탐색기에서 보기" aria-label="탐색기에서 보기" disabled={!connected} onClick={() => bridge.send({ type: 'open_reports_folder', file })}>
                      <Icon name="folder" size={15} />
                      <span>탐색기</span>
                    </button>
                  )}
                  {canTrash && (
                    <button type="button" className="fx-action" title="지우기(_지운것 폴더로 옮겨요)" aria-label="지우기" disabled={!connected} onClick={() => setConfirming(true)}>
                      <Icon name="trash" size={15} />
                      <span>지우기</span>
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="report-facts">
              {report?.author && <span className="report-author">{report.author}</span>}
              {report ? <span>{whenLabel(report)}</span> : current && <span>{dayLabel(current.modified_ms)}</span>}
              {report?.status && <span className={`pill ${toneOf(report.status)}`} title={report.status}>{shortStatus(report.status)}</span>}
              {!report && current && <span>{sizeLabel(current.size)}</span>}
              <button type="button" className="report-info-toggle" aria-expanded={info} onClick={() => setInfo(!info)}>
                {info ? '정보 접기' : '정보'}
                <Icon name="chevron" size={14} />
              </button>
            </div>
            {report?.request && (
              <div className="report-request">
                <span className="report-label">요청</span>
                <span>{report.request}</span>
              </div>
            )}
            <div className="report-path" title={fullPath}>{`${rootInfo?.name ?? root}/${file}`}</div>
          </div>
          {kind === 'html' ? (
            <iframe key={file} className="report-frame" title={title} src={fileUrl(root, file)} sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads" />
          ) : kind === 'image' ? (
            <div className="fx-stage">
              <img src={fileUrl(root, file)} alt={name} />
            </div>
          ) : kind === 'video' ? (
            <div className="fx-stage">
              <video key={file} src={fileUrl(root, file)} controls playsInline />
            </div>
          ) : kind === 'audio' ? (
            <div className="fx-stage">
              <audio key={file} src={fileUrl(root, file)} controls />
            </div>
          ) : kind === 'pdf' ? (
            <iframe key={file} className="report-frame" title={title} src={fileUrl(root, file)} />
          ) : kind === 'markdown' || kind === 'text' ? (
            <div className="report-read">
              <div className="report-body" ref={body}>
                {text === null ? <div className="dim">불러오는 중</div> : kind === 'markdown' ? <Markdown text={bodyOf(text)} /> : <pre className="fx-text">{text}</pre>}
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
          ) : (
            <div className="fx-stage">
              <div className="fx-none">
                <span className="fx-ext">{extOf(name) || '파일'}</span>
                <span>이 화면에서 미리 볼 수 없는 파일이에요. 내려받아서 여세요.</span>
              </div>
            </div>
          )}
        </article>
      )}
    </div>
  );
}
