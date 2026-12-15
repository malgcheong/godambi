// 파일 화면: 고담비가 쌓아 둔 작업물(리포트)과 받은 파일을 본다. 기억·매뉴얼은 노트 화면에 있다.
// 「작업물」 맨 위에는 최근 리포트가 날짜별로, 「받은 파일」 맨 위에는 받은 그림·파일이 날짜별로 나온다.
// 묶음 머리의 「전부 고르기」 로 그 날(묶음) 것을 한 번에 고른다. 지운 것 폴더는 목록 맨 아래에서 연다.
// 파일을 고르면 그림·영상·글·HTML 을 그 자리에서 본다.
// 리포트 카드에는 제목과 날짜·시간만 보이고, 안 읽은 것에는 채운 점이 붙는다. 머리 줄 단추로 대장(프로젝트별 목차)·달력으로 바꿔 본다.
// 넓은 화면에서는 목록을 왼쪽에 둔 채 고른 파일을 오른쪽에 보이고, ↑↓ 로 넘겨 본다.

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { bridge } from '../bridge';
import { BASE } from './Attachments';
import { Icon } from './Icon';
import { Ledger } from './Ledger';
import { Markdown } from './Markdown';
import { REPORT_DRAG_TYPE, isLiving, isPending, isUnread, openChatWith, reportPreText, setDragging, taskOfReport, useStore, type FileEntry, type ReportInfo } from './state';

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
export function fileUrl(root: string, path: string): string {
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

// 리포트의 날짜·시간 글(`YYYY-MM-DD HH:MM`, 시간은 없을 수 있다). 머리말 날짜가 그 꼴이 아니면 고친 시각으로.
function stampOf(report: ReportInfo): string {
  const stamp = whenLabel(report);
  return /^\d{4}-\d{2}-\d{2}/.test(stamp) ? stamp : dayLabel(report.modified_ms);
}

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const dateOf = (day: string): Date => new Date(`${day}T00:00:00`);
function dayKey(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
const monthDay = (day: string): string => `${dateOf(day).getMonth() + 1}월 ${dateOf(day).getDate()}일`;
// 그 달(`YYYY-MM`)의 달력 칸: 일요일부터 한 주씩, 그 달 밖은 null.
function monthCells(month: string): (string | null)[] {
  const first = dateOf(`${month}-01`);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const cells: (string | null)[] = Array.from({ length: first.getDay() }, () => null);
  for (let d = 1; d <= last; d++) cells.push(`${month}-${String(d).padStart(2, '0')}`);
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

// 작업물 목록 모양: 카드 / 달력. 보는 사람 브라우저에만 기억한다.
type Shape = 'cards' | 'ledger' | 'month';
const SHAPES = [
  ['cards', 'grid', '카드로 보기'],
  ['ledger', 'book', '프로젝트별 보기'],
  ['month', 'calendar', '달력으로 보기'],
] as const;
const SHAPE_KEY = 'nh.files.shape';
function savedShape(): Shape {
  try {
    const saved = localStorage.getItem(SHAPE_KEY);
    return saved === 'month' || saved === 'ledger' ? saved : 'cards';
  } catch {
    return 'cards';
  }
}

// 보고서 종류로 거르기: 전부 / 확인용(답하면 치움) / 참고용(두고 다시 봄) / 이어 쓰는 것(계속 고쳐 감). 보는 사람 브라우저에만 기억한다.
type KindPick = 'all' | 'temp' | 'once' | 'living';
const KIND_PICKS = [
  ['all', '전체', '종류를 가리지 않고 보기'],
  ['temp', '확인용', '보고 답하면 끝나는 보고서만 보기'],
  ['once', '참고용', '두고 다시 보는 보고서만 보기'],
  ['living', '이어 쓰는', '계속 고쳐 가며 이어 쓰는 보고서만 보기'],
] as const;
const KIND_KEY = 'nh.files.kind';
function savedKind(): KindPick {
  try {
    const saved = localStorage.getItem(KIND_KEY);
    return saved === 'living' || saved === 'once' || saved === 'temp' ? saved : 'all';
  } catch {
    return 'all';
  }
}
function pickOf(report: ReportInfo): Exclude<KindPick, 'all'> {
  return isLiving(report) ? 'living' : report.temp ? 'temp' : 'once';
}
function inKind(report: ReportInfo, kind: KindPick): boolean {
  return kind === 'all' || pickOf(report) === kind;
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

// 받은 파일 이름에서 저장할 때 붙인 시각(`163157_`)을 뗀다. 붙여 넣은 그림은 원래 이름이 모두 같아서 그렇다고 쓴다.
export function inboxName(file: string): string {
  const base = file.split('/').pop() ?? file;
  const name = base.replace(/^\d{6}_/, '');
  return /^(?:\d+_)?(?:image|clipboard)\.png$/i.test(name) ? '붙여 넣은 그림' : name;
}

// 받은 파일을 저장한 시각(이름 앞의 `HHMMSS_`). 파일을 옮겨 와 고친 시각이 바뀌어도 맞다.
function inboxTime(file: string): string | null {
  const m = /^(\d{2})(\d{2})\d{2}_/.exec(file.split('/').pop() ?? '');
  return m ? `${m[1]}:${m[2]}` : null;
}

// 목록 옆에 미리보기를 같이 띄우는 폭(파일 화면 칸의 너비).
const SPLIT_MIN = 980;

// 지운 것을 모아 두는 폴더(뿌리 바로 아래). 이 안에서는 고르거나 지우지 않는다.
const TRASH = '_지운것';
// 화면에서 지울 수 있는 뿌리.
const TRASHABLE = ['reports', 'inbox'];


export function Files() {
  const connected = useStore((s) => s.connected);
  const roots = useStore((s) => s.fileRoots);
  const listing = useStore((s) => s.fileList);
  const doc = useStore((s) => s.fileText);
  const filesRev = useStore((s) => s.filesRev);
  const reports = useStore((s) => s.reports);
  const reportProjects = useStore((s) => s.reportProjects);
  const reportsLoaded = useStore((s) => s.reportsLoaded);
  const wanted = useStore((s) => s.openReport);
  const tasks = useStore((s) => s.tasks);
  const members = useStore((s) => s.members);
  const [root, setRoot] = useState('reports');
  const [path, setPath] = useState('');
  // 고른 파일(뿌리 기준 경로). 없으면 폴더를 보는 중이다.
  const [file, setFile] = useState<string | null>(wanted?.file ?? null);
  // 안 읽은 것만 보기(null 이면 전부).
  const [only, setOnly] = useState<'unread' | null>(null);
  // 보고서 종류로 거르기.
  const [kindPick, setKindPick] = useState<KindPick>(savedKind);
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
  // 넓으면 목록 옆에 고른 파일을 같이 보인다.
  const frame = useRef<HTMLDivElement>(null);
  const [split, setSplit] = useState(false);
  // 좁으면 달력 칸에 제목 대신 개수만 보인다.
  const [narrow, setNarrow] = useState(false);
  const [shape, setShape] = useState<Shape>(savedShape);
  // 달력에서 보는 달(`YYYY-MM`)과 고른 날. null 이면 가장 최근 달, 그 달에서 작업물이 있는 가장 최근 날.
  const [month, setMonth] = useState<string | null>(null);
  const [dayPick, setDayPick] = useState<string | null>(null);
  // 대장에서 지금 보이는 리포트(보이는 차례대로).
  const [ledgerShown, setLedgerShown] = useState<string[]>([]);
  useEffect(() => {
    const el = frame.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = (): void => {
      setSplit(el.clientWidth >= SPLIT_MIN);
      setNarrow(el.clientWidth < 720);
    };
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    measure();
    return () => watch.disconnect();
  }, []);

  // 폴더 목록은 들어올 때와 리포트 목록이 바뀔 때(지웠을 때) 새로 받는다.
  useEffect(() => {
    // 받은 파일 맨 위는 날짜 폴더를 펼쳐 한꺼번에 받는다.
    if (connected) bridge.send({ type: 'list_files', root, path, deep: root === 'inbox' && path === '' });
  }, [connected, root, path, reports, filesRev]);
  useEffect(() => {
    if (connected) bridge.send({ type: 'list_reports' });
  }, [connected]);
  useEffect(() => {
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
  // 열어 둔 리포트가 다시 고쳐지면 본문도 새로 받는다(옛 글을 보고 있지 않게).
  const openRev = file && root === 'reports' ? (reports.find((r) => r.file === file)?.modified_ms ?? 0) : 0;
  useEffect(() => {
    if (file && connected && (kind === 'markdown' || kind === 'text')) bridge.send({ type: 'get_file', root, path: file });
  }, [file, kind, root, connected, openRev]);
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
  const shown = here ?? [];
  const recent = useMemo(
    () =>
      reports.filter((r) => {
        // 지금 보고 있는 것은 읽자마자 목록에서 사라지지 않게 남긴다.
        if (r.file === file) return true;
        return !(only === 'unread' && !isUnread(r)) && inKind(r, kindPick);
      }),
    [reports, only, kindPick, file],
  );
  const kindCount = useMemo(() => {
    const count = { all: reports.length, temp: 0, once: 0, living: 0 };
    for (const r of reports) count[pickOf(r)] += 1;
    return count;
  }, [reports]);
  const pickKind = (next: KindPick): void => {
    setKindPick(next);
    try {
      localStorage.setItem(KIND_KEY, next);
    } catch {
      // 기억하지 못해도 화면은 바뀐다.
    }
  };
  // 새것부터. 날짜·시간은 리포트 머리말의 것을 먼저 쓴다.
  const sorted = useMemo(() => recent.map((r) => ({ r, stamp: stampOf(r) })).sort((a, b) => b.stamp.localeCompare(a.stamp)), [recent]);
  // 리포트가 있는 달과 이번 달(새것부터).
  const months = useMemo(() => {
    const all = new Set(sorted.map((x) => x.stamp.slice(0, 7)));
    all.add(dayKey(new Date()).slice(0, 7));
    return Array.from(all).sort().reverse();
  }, [sorted]);
  const monthAt = month && months.includes(month) ? month : months[0];
  const inMonth = useMemo(() => sorted.filter((x) => x.stamp.slice(0, 7) === monthAt), [sorted, monthAt]);
  const dayAt = dayPick && dayPick.slice(0, 7) === monthAt ? dayPick : (inMonth[0]?.stamp.slice(0, 10) ?? null);
  // 지금 목록에 보이는 것: 카드는 전부, 달력은 고른 날 것, 대장은 고른 프로젝트에서 펼쳐진 것.
  const visible = useMemo(
    () =>
      shape === 'month'
        ? inMonth.filter((x) => x.stamp.slice(0, 10) === dayAt).map((x) => x.r)
        : shape === 'ledger'
          ? ledgerShown.flatMap((f) => reportOf.get(f) ?? [])
          : recent,
    [shape, inMonth, dayAt, recent, ledgerShown, reportOf],
  );
  const unread = useMemo(() => reports.filter(isUnread), [reports]);
  // 거를 것이 없어지면 거르기를 푼다(빈 목록에 갇히지 않게).
  useEffect(() => {
    if (only === 'unread' && unread.length === 0 && !file) setOnly(null);
  }, [only, unread.length, file]);
  // 세션 고르기 목록: 리포트를 많이 쓴 세션부터.
  const total = useMemo(() => (here ?? []).reduce((sum, e) => sum + e.size, 0), [here]);
  // 지금 화면에서 고를 수 있는 것: 뿌리 기준 경로 → 크기.
  const pickable = useMemo(() => {
    const out = new Map<string, number>();
    if (feed) for (const r of visible) out.set(trashTarget(r.file), r.size);
    else for (const e of shown) if (!(flat && e.dir)) out.set(join(path, e.name), e.size);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feed, flat, visible, shown, path, reportOf]);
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
  // 대장에서 고른 리포트를 다른 프로젝트로 옮긴다(`-` 는 어느 프로젝트에도 넣지 않기).
  const moveTo = (key: string): void => {
    const files = reports.filter((r) => picked.has(trashTarget(r.file))).map((r) => r.file);
    if (files.length > 0) bridge.send({ type: 'file_reports', files, project: key === '-' ? '' : key });
    stopPicking();
  };
  const rootInfo = roots.find((r) => r.key === root);
  const crumbs = path ? path.split('/') : [];
  // 받은 파일은 탭 대신 작업물 목록 맨 아래의 작은 링크로 들어간다.
  const inboxCount = roots.find((r) => r.key === 'inbox')?.count ?? null;
  const atTop = path === '';
  // 받은 파일을 붙인 세션 이름: 그 세션이 아직 있으면 지금 이름으로.
  const fromOf = (entry: FileEntry | null): string | null => (entry ? ((entry.from_id ? members.find((m) => m.id === entry.from_id)?.name : undefined) ?? entry.from ?? null) : null);
  const inInbox = root === 'inbox';

  const go = (nextRoot: string, nextPath: string): void => {
    setRoot(nextRoot);
    setPath(nextPath);
    setFile(null);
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
  // 리포트를 열면 읽은 것으로 적는다(고쳐진 판마다 한 번. 「안 읽음으로」 돌려놓은 것을 다시 읽음으로 바꾸지 않게).
  // 열어 둔 채 리포트가 고쳐지면 새 본문을 보게 되므로 다시 읽은 것으로 적는다.
  const markedRead = useRef<string | null>(null);
  useEffect(() => {
    const seen = report ? `${report.file}:${report.modified_ms}` : null;
    if (!report || !connected || markedRead.current === seen) return;
    markedRead.current = seen;
    if (isUnread(report)) bridge.send({ type: 'mark_reports', files: [report.file], read: true });
  }, [report, connected]);
  useEffect(() => {
    if (!file) markedRead.current = null;
  }, [file]);
  const name = file ? file.split('/').pop() ?? file : '';
  // 리포트 폴더의 첫 화면을 보는 중이면 폴더 이름이 제목이다.
  const viaFolder = file !== null && current === null && file.endsWith('/index.html');
  const title = report?.title ?? (viaFolder && file ? file.split('/').slice(-2, -1)[0] : root === 'inbox' ? inboxName(name) : name);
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
        className={`fx-tile ${entry.dir ? 'fx-dir' : ''} ${picking && picked.has(entryPath) ? 'picked' : ''} ${!picking && file !== null && (entryPath === file || (entry.report && `${entryPath}/index.html` === file)) ? 'current' : ''}`}
        title={inInbox && !entry.dir ? `${entry.name.split('/').pop()}${fromOf(entry) ? ` · ${fromOf(entry)}에 첨부` : ''}` : entry.name}
        aria-pressed={picking ? picked.has(entryPath) : undefined}
        data-current={!picking && file !== null && (entryPath === file || (entry.report && `${entryPath}/index.html` === file)) ? 'true' : undefined}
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
        <span className="fx-name">{rep?.title ?? (inInbox && !entry.dir ? inboxName(entry.name) : entry.name)}</span>
        <span className="fx-meta">
          <span className="fx-by">{rep ? (rep.author ?? '보고서') : entry.dir ? (entry.report ? '보고서' : `${entry.items ?? 0}개`) : (fromOf(entry) ?? sizeLabel(entry.size))}</span>
          <span className="fx-when">{flat ? (inboxTime(entry.name) ?? dayLabel(entry.modified_ms).slice(11, 16)) : dayLabel(entry.modified_ms).slice(5, 10)}</span>
        </span>
      </button>
    );
  };
  // 받은 파일을 펼친 격자: 지운 것 폴더는 따로, 파일은 날짜 폴더별로 묶는다.
  // 경로가 `<날짜>/<시각>_<이름>` 이라 이름 역순이 새 것부터다(파일을 옮겨 와 고친 시각이 바뀌어도 맞다).
  // 사진(대부분 화면 캡처)이 아닌 파일은 다시 찾을 일이 있어 맨 위에 따로 모은다.
  const isPhoto = (entry: FileEntry): boolean => kindOf(entry.name) === 'image';
  const newestFirst = flat ? shown.filter((e) => !e.dir).sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0)) : [];
  const flatFiles = [...newestFirst.filter((e) => !isPhoto(e)), ...newestFirst.filter(isPhoto)];
  const dayOf = (entry: FileEntry): string => (!isPhoto(entry) ? '사진이 아닌 파일' : entry.name.includes('/') ? entry.name.split('/')[0] : '날짜 없음');

  // 날짜(묶음) 머리: 이름 · 개수 · 그 묶음을 한 번에 고르는 단추. 누르면 고르기가 켜진다.
  const groupHead = (label: string, targets: string[]) => {
    const allOn = picking && targets.every((t) => picked.has(t));
    return (
      <div className="report-group fx-wide fx-day">
        <span>{label}</span>
        <span className="fx-day-count">{targets.length}개</span>
        {canTrash && picking && (
          <button
            type="button"
            className="fx-day-all"
            disabled={!connected}
            aria-label={`${label} ${allOn ? '전체 해제' : '전체 선택'}`}
            onClick={() => {
              setPicking(true);
              toggle(targets);
            }}
          >
            {allOn ? '전체 해제' : '전체 선택'}
          </button>
        )}
      </div>
    );
  };
  // 작업물 카드: 표지(사진 또는 결론 앞부분을 적은 쪽지) · 제목 · 날짜·시간.
  // 사진은 자르지 않고 통째로 보인다(위쪽만 자르면 빈 화면만 남는 캡처가 많다).
  // 목록이 좁을 때(휴대폰, 옆 미리보기)는 사진 없는 리포트에 쪽지를 만들지 않아 글만 보인다.
  const reportCard = (r: ReportInfo) => {
    const target = trashTarget(r.file);
    const on = picking && picked.has(target);
    const lead = r.file === leadFile;
    const blurb = (r.summary ?? r.request ?? '').trim();
    const paper = !r.cover && !compact;
    return (
      <button
        key={r.file}
        type="button"
        className={`report-row ${r.cover ? 'has-cover' : ''} ${lead ? 'lead' : ''} ${on ? 'picked' : ''} ${!picking && file === r.file ? 'selected' : ''} ${isUnread(r) ? 'unread' : ''}`}
        data-current={!picking && file === r.file ? 'true' : undefined}
        title={picking ? r.title : '끌어서 채팅이나 세션에 놓으면 이어서 시킬 글이 채워져요'}
        aria-pressed={picking ? on : undefined}
        onClick={() => (picking ? toggle([target]) : setFile(r.file))}
        {...(picking ? {} : dragProps(r))}
      >
        {r.cover && (
          <span className="report-cover">
            <img src={fileUrl('reports', r.cover)} alt="" loading="lazy" decoding="async" draggable={false} />
          </span>
        )}
        {paper && (
          <span className="report-cover paper" aria-hidden="true">
            {blurb ? <span className="report-paper-text">{blurb}</span> : <span className="fx-ext">{extOf(r.file) || '글'}</span>}
          </span>
        )}
        <span className="report-title">
          {isUnread(r) && <span className="fx-dot" role="img" aria-label="안 읽음" />}
          {isLiving(r) && <span className="fx-living">이어 씀</span>}
          {r.title}
        </span>
        {lead && blurb && <span className="report-blurb">{blurb}</span>}
        <span className="report-meta">
          {picking && <span className="fx-pick">{on && <Icon name="check" size={13} />}</span>}
          <span>{whenLabel(r)}</span>
          {r.temp && <span title="답하면 휴지통으로 가요">확인용</span>}
        </span>
      </button>
    );
  };
  const today = dayKey(new Date());
  const monthIndex = months.indexOf(monthAt);
  const compact = narrow || (split && !!file);
  // 카드 목록의 맨 앞(오늘 가장 최근 것)에 사진이 있으면 한 줄을 다 쓰는 큰 카드로 보인다. 좁을 때는 키우지 않는다.
  const leadFile = shape === 'cards' && !compact && recent[0]?.cover && groupOf(recent[0].modified_ms) === '오늘' ? recent[0].file : null;
  const pickShape = (next: Shape): void => {
    setShape(next);
    try {
      localStorage.setItem(SHAPE_KEY, next);
    } catch {
      // 기억하지 못해도 화면은 바뀐다.
    }
  };
  // 지운 것 폴더(있을 때만 목록 맨 아래에서 연다).
  const trashDir = atTop ? ((here ?? []).find((e) => e.dir && e.name === TRASH) ?? null) : null;
  const trashLink = trashDir && !picking && (
    <button type="button" className="fx-trash-link" onClick={() => open(trashDir)}>
      <Icon name="trash" size={14} />
      <span>휴지통</span>
      <span className="fx-folder-count">{trashDir.items ?? 0}</span>
    </button>
  );

  // 지금 목록에 보이는 차례대로의 파일(↑↓ 로 넘겨 볼 때 쓴다).
  const order = feed
    ? visible.map((r) => r.file)
    : (flat ? flatFiles : shown).flatMap((e) => (!e.dir ? [join(path, e.name)] : e.report ? [`${join(path, e.name)}/index.html`] : []));
  const at = file ? order.indexOf(file) : -1;
  const step = (by: number): void => {
    const next = order[at + by];
    if (at >= 0 && next !== undefined) setFile(next);
  };
  // 옆 미리보기에서 ↑↓ 로 이전·다음 파일.
  useEffect(() => {
    if (!file || !split) return;
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select') || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      step(event.key === 'ArrowDown' ? 1 : -1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, split, order.join('\n')]);
  // 고른 파일이 목록에서 보이게.
  useEffect(() => {
    if (file && split) frame.current?.querySelector('[data-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [file, split]);

  const listPane = (
        <>
          <div className="fx-top">
            {inInbox && (
              <button type="button" className="fx-action fx-home" title="보고서로 돌아가기" onClick={() => go('reports', '')}>
                <Icon name="back" size={14} />
                <span>보고서</span>
              </button>
            )}
            {inInbox && <b className="fx-here">받은 파일</b>}
            {feed && reports.length > 0 && (
              <div className="fx-only" role="group" aria-label="필터">
                {(kindCount.living > 0 || kindCount.temp > 0 || kindPick !== 'all') &&
                  KIND_PICKS.map(([key, label, hint]) => (
                    <button
                      key={key}
                      type="button"
                      className={`filter-chip ${kindPick === key ? 'on' : ''}`}
                      aria-pressed={kindPick === key}
                      title={hint}
                      onClick={() => pickKind(key)}
                    >
                      {key === 'living' && <Icon name="refresh" size={12} />}
                      {label} {kindCount[key]}
                    </button>
                  ))}
                {(unread.length > 0 || only === 'unread') && (
                  <button type="button" className={`filter-chip ${only === 'unread' ? 'on' : ''}`} aria-pressed={only === 'unread'} onClick={() => setOnly(only === 'unread' ? null : 'unread')}>
                    <span className="fx-dot" aria-hidden="true" />
                    안 읽음 {unread.length}
                  </button>
                )}
                {only === 'unread' && unread.length > 0 && (
                  <button type="button" className="fx-day-all" disabled={!connected} onClick={() => bridge.send({ type: 'mark_reports', files: unread.map((r) => r.file), read: true })}>
                    전부 읽음
                  </button>
                )}
              </div>
            )}
            {feed && (
              <div className="fx-shapes" role="group" aria-label="보기 방식">
                {SHAPES.map(([key, icon, label]) => (
                  <button key={key} type="button" className={`fx-action fx-shape ${shape === key ? 'on' : ''}`} title={label} aria-label={label} aria-pressed={shape === key} onClick={() => pickShape(key)}>
                    <Icon name={icon} size={14} />
                  </button>
                ))}
              </div>
            )}
            {canTrash && !picking && pickable.size > 0 && (
              <button type="button" className="fx-action fx-pick-start" disabled={!connected} title="여러 개를 선택해 한 번에 삭제해요" aria-label="여러 개 선택" onClick={() => setPicking(true)}>
                <Icon name="check" size={14} />
                <span>여러 개 선택</span>
              </button>
            )}
          </div>
          {!atTop && (
          <div className="fx-crumbs" aria-label="지금 폴더">
            <button type="button" className="fx-crumb" disabled={crumbs.length === 0} onClick={() => go(root, '')}>
              {rootInfo?.name ?? root}
            </button>
            {crumbs.map((part, i) => (
              <span key={`${i}-${part}`} className="fx-crumb-step">
                <Icon name="chevron" size={11} />
                <button type="button" className="fx-crumb" disabled={i === crumbs.length - 1} onClick={() => go(root, crumbs.slice(0, i + 1).join('/'))}>
                  {i === 0 && part === TRASH ? '휴지통' : part}
                </button>
              </span>
            ))}
            {here && (
              <span className="fx-count">
                {`${here.length}개${total > 0 ? ` · ${sizeLabel(total)}` : ''}`}
              </span>
            )}
          </div>
          )}
          {picking && (
            <div className="fx-pickbar" role="group" aria-label="선택한 항목">
              <b className="fx-picked-count">
                {picked.size}개 선택했어요{pickedSize > 0 ? ` · ${sizeLabel(pickedSize)}` : ''}
              </b>
              {asking ? (
                <div className="report-confirm">
                  <span>휴지통으로 옮길까요?</span>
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
                    <span>{pickable.size > 0 && Array.from(pickable.keys()).every((p) => picked.has(p)) ? '전체 해제' : '보이는 것 전체'}</span>
                  </button>
                  {feed && shape === 'ledger' && (
                    <select className="fx-action lg-move" aria-label="선택한 항목을 다른 프로젝트로 옮기기" disabled={!connected || picked.size === 0} value="" onChange={(e) => moveTo(e.target.value)}>
                      <option value="" disabled>
                        프로젝트로 옮기기
                      </option>
                      {reportProjects.map((p) => (
                        <option key={p.key} value={p.key}>
                          {p.name}
                        </option>
                      ))}
                      <option value="-">기타(프로젝트 없음)</option>
                    </select>
                  )}
                  <button type="button" className="fx-action fx-trash" disabled={!connected || picked.size === 0} onClick={() => setAsking(true)}>
                    <Icon name="trash" size={14} />
                    <span>삭제</span>
                  </button>
                  <button type="button" className="fx-action" onClick={stopPicking}>
                    <span>취소</span>
                  </button>
                </>
              )}
            </div>
          )}
          {feed ? (
            <div className="fx-scroll">
              {!reportsLoaded ? (
                <div className="lane-empty fx-wide">불러오는 중</div>
              ) : recent.length === 0 ? (
                <div className="lane-empty fx-wide">{reports.length === 0 ? '아직 보고서가 없어요.' : '안 읽은 보고서가 없어요.'}</div>
              ) : shape === 'ledger' ? (
                <Ledger
                  all={reports}
                  reports={recent}
                  projects={reportProjects}
                  file={file}
                  picking={picking}
                  picked={picked}
                  compact={compact}
                  connected={connected}
                  targetOf={trashTarget}
                  rowProps={dragProps}
                  onOpen={setFile}
                  onToggle={toggle}
                  onShown={setLedgerShown}
                />
              ) : shape === 'month' ? (
                <>
                  <div className="fx-cal-head">
                    <button type="button" className="fx-action fx-flip" aria-label="이전 달" title="이전 달" disabled={monthIndex >= months.length - 1} onClick={() => (setMonth(months[monthIndex + 1]), setDayPick(null))}>
                      <Icon name="chevron" size={13} />
                    </button>
                    <b>
                      {dateOf(`${monthAt}-01`).getFullYear()}년 {dateOf(`${monthAt}-01`).getMonth() + 1}월
                    </b>
                    <button type="button" className="fx-action" aria-label="다음 달" title="다음 달" disabled={monthIndex <= 0} onClick={() => (setMonth(months[monthIndex - 1]), setDayPick(null))}>
                      <Icon name="chevron" size={13} />
                    </button>
                  </div>
                  <div className={`fx-cal ${compact ? 'compact' : ''}`}>
                    {WEEKDAYS.map((name) => (
                      <div key={name} className="fx-cal-wd">
                        {name}
                      </div>
                    ))}
                    {monthCells(monthAt).map((day, i) => {
                      if (!day) return <div key={`x${i}`} className="fx-cal-cell fx-cal-out" />;
                      const items = inMonth.filter((x) => x.stamp.slice(0, 10) === day);
                      return (
                        <button
                          key={day}
                          type="button"
                          className={`fx-cal-cell ${day === dayAt ? 'on' : ''} ${day === today ? 'fx-now' : ''} ${items.length === 0 ? 'fx-none-day' : ''}`}
                          disabled={items.length === 0}
                          aria-pressed={day === dayAt}
                          aria-label={`${monthDay(day)} ${items.length}개`}
                          onClick={() => setDayPick(day)}
                        >
                          <span className="fx-cal-num">
                            <b>{dateOf(day).getDate()}</b>
                            {items.some((x) => isUnread(x.r)) && <span className="fx-dot" role="img" aria-label="안 읽은 것 있음" />}
                            {items.length > 0 && <i>{items.length}</i>}
                          </span>
                          {!compact &&
                            items.slice(0, 2).map((x) => (
                              <span key={x.r.file} className="fx-cal-line">
                                {x.r.title}
                              </span>
                            ))}
                        </button>
                      );
                    })}
                  </div>
                  {dayAt && (
                    <div className="fx-feed">
                      {groupHead(
                        `${monthDay(dayAt)} ${WEEKDAYS[dateOf(dayAt).getDay()]}요일`,
                        visible.map((r) => trashTarget(r.file)),
                      )}
                      {visible.map(reportCard)}
                    </div>
                  )}
                </>
              ) : (
                <div className="fx-feed">
                  {recent.map((r, i) => (
                    <Fragment key={r.file}>
                      {(i === 0 || groupOf(recent[i - 1].modified_ms) !== groupOf(r.modified_ms)) &&
                        groupHead(
                          groupOf(r.modified_ms),
                          recent.filter((x) => groupOf(x.modified_ms) === groupOf(r.modified_ms)).map((x) => trashTarget(x.file)),
                        )}
                      {reportCard(r)}
                    </Fragment>
                  ))}
                </div>
              )}
              <div className="fx-foot">
                {!picking && roots.some((r) => r.key === 'inbox') && (
                  <button type="button" className="fx-trash-link" title="채팅에 첨부해 보낸 사진과 파일" onClick={() => go('inbox', '')}>
                    <Icon name="clip" size={14} />
                    <span>받은 파일</span>
                    {inboxCount !== null && <span className="fx-folder-count">{inboxCount}</span>}
                  </button>
                )}
                {trashLink}
              </div>
            </div>
          ) : flat ? (
            <div className="fx-scroll">
              <div className="fx-flat">
                {here === null ? (
                  <div className="lane-empty fx-wide">불러오는 중</div>
                ) : flatFiles.length === 0 ? (
                  <div className="lane-empty fx-wide">{'아직 받은 파일이 없어요.'}</div>
                ) : (
                  flatFiles.map((entry, i) => {
                    const day = dayOf(entry);
                    const ofDay = flatFiles.filter((e) => dayOf(e) === day);
                    return (
                      <Fragment key={entry.name}>
                        {(i === 0 || dayOf(flatFiles[i - 1]) !== day) && groupHead(day, ofDay.map((e) => e.name))}
                        {tile(entry)}
                      </Fragment>
                    );
                  })
                )}
              </div>
              {trashLink}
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
                <div className="lane-empty fx-wide">{'빈 폴더예요.'}</div>
              ) : (
                shown.map(tile)
              )}
            </div>
          )}
        </>
  );
  const viewPane = !file ? null : (
        <article className="fx-view">
          <div className={`report-head ${info ? 'info-open' : ''}`}>
            <button type="button" className="report-back" aria-label="목록으로" title="목록으로(Esc)" onClick={() => setFile(null)}>
              <Icon name="back" size={16} />
              <span className="report-back-label">{split ? '닫기' : '목록으로'}</span>
            </button>
            <div className="report-title-row">
              <h3 className="report-heading" title={title}>{title}</h3>
              {confirming ? (
                <div className="report-confirm">
                  <span>휴지통으로 옮길까요?</span>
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
                  {report && report.read !== undefined && (
                    <button
                      type="button"
                      className="fx-action"
                      title={isUnread(report) ? '읽은 것으로 표시' : '나중에 다시 보게 안 읽은 것으로 돌려놓기'}
                      aria-label={isUnread(report) ? '읽음으로' : '안 읽음으로'}
                      disabled={!connected}
                      onClick={() => bridge.send({ type: 'mark_reports', files: [report.file], read: isUnread(report) })}
                    >
                      <span className={`fx-dot ${isUnread(report) ? '' : 'hollow'}`} aria-hidden="true" />
                      <span>{isUnread(report) ? '읽음으로' : '안 읽음으로'}</span>
                    </button>
                  )}
                  {report && isPending(report) && (
                    <button
                      type="button"
                      className="fx-action"
                      title={report.temp ? '정할 것을 정했어요. 확인용 보고서라 지운 파일로 옮겨요' : '정할 것을 정했어요'}
                      aria-label="정했어요"
                      disabled={!connected}
                      onClick={() => {
                        bridge.send({ type: 'mark_reports', files: [report.file], decided: true });
                        // 확인용 보고서는 정하면 지운 파일로 옮겨지니 목록으로 돌아간다.
                        if (report.temp) setFile(null);
                      }}
                    >
                      <Icon name="check" size={15} />
                      <span>정했어요</span>
                    </button>
                  )}
                  {report && report.living !== undefined && (
                    <button
                      type="button"
                      className={`fx-action ${isLiving(report) ? 'on' : ''}`}
                      title={isLiving(report) ? '계속 고쳐 가는 보고서예요. 누르면 이어 쓰지 않는 보고서로 바꿔요' : report.temp ? '보고 답하면 끝나는 보고서예요. 누르면 이어 쓰는 보고서로 바꿔요' : '두고 다시 보는 보고서예요. 누르면 이어 쓰는 보고서로 바꿔요'}
                      aria-label={isLiving(report) ? '이어 쓰지 않는 보고서로' : '이어 쓰는 보고서로'}
                      aria-pressed={isLiving(report)}
                      disabled={!connected}
                      onClick={() => bridge.send({ type: 'mark_reports', files: [report.file], living: !isLiving(report) })}
                    >
                      <Icon name="refresh" size={15} />
                      <span>{isLiving(report) ? '이어 쓰는 보고서' : report.temp ? '확인용 보고서' : '참고용 보고서'}</span>
                    </button>
                  )}
                  {writer && (
                    <button type="button" className="fx-action" title={`이 보고서를 쓴 「${writer.name}」 세션과 대화 열기`} aria-label={`${writer.name} 세션과 대화`} onClick={() => openChatWith(writer.id)}>
                      <Icon name="chat" size={15} />
                      <span>대화</span>
                    </button>
                  )}
                  {viaFolder && !onDaemonPc && (
                    <button type="button" className="fx-action" title="폴더 안 보기" aria-label="폴더 안 보기" onClick={() => go(root, file.split('/').slice(0, -1).join('/'))}>
                      <Icon name="folder" size={15} />
                      <span>폴더 안 보기</span>
                    </button>
                  )}
                  <a className="fx-action" href={fileUrl(root, file)} download={name} title="다운로드" aria-label="다운로드">
                    <Icon name="down" size={15} />
                    <span>다운로드</span>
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
                    <button type="button" className="fx-action" title="삭제(휴지통으로 옮겨요)" aria-label="삭제" disabled={!connected} onClick={() => setConfirming(true)}>
                      <Icon name="trash" size={15} />
                      <span>삭제</span>
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="report-facts">
              {report?.author && <span className="report-author">{report.author}</span>}
              {report ? <span>{whenLabel(report)}</span> : current && <span>{dayLabel(current.modified_ms)}</span>}
              {!report && current && <span>{sizeLabel(current.size)}</span>}
              {inInbox && current && <span>{fromOf(current) ? `${fromOf(current)}에 첨부` : '받은 곳 모름'}</span>}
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
            <iframe key={`${file}:${openRev}`} className="report-frame" title={title} src={openRev ? `${fileUrl(root, file)}?v=${openRev}` : fileUrl(root, file)} sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads" />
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
                <span>이 화면에서 미리 볼 수 없는 파일이에요. 다운로드해서 여세요.</span>
              </div>
            </div>
          )}
        </article>
  );
  return (
    <div ref={frame} className={`sheet-body fx ${file ? (split ? 'fx-split' : 'fx-reading') : ''}`}>
      {(!file || split) && <div className="fx-list">{listPane}</div>}
      {viewPane}
    </div>
  );
}
