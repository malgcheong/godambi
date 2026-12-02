// 파일 화면의 「폴더」 보기: 고담비가 쌓아 둔 폴더(작업물·받은 파일·기억·매뉴얼)를 웹하드처럼 둘러본다.
// 폴더를 타고 들어가고, 파일을 고르면 그림·영상·글·HTML 을 그 자리에서 보고 내려받는다. 고치거나 지우지 않는다.

import { TextInput } from '@astryxdesign/core/TextInput';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { bridge } from '../bridge';
import { BASE } from './Attachments';
import { Icon } from './Icon';
import { Markdown } from './Markdown';
import { useStore, type FileEntry } from './state';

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

const LAST_ROOT = 'godambi-files-root';

function savedRoot(): string {
  try {
    return window.localStorage.getItem(LAST_ROOT) ?? 'reports';
  } catch {
    return 'reports';
  }
}

export function Files({ switcher }: { switcher: ReactNode }) {
  const connected = useStore((s) => s.connected);
  const roots = useStore((s) => s.fileRoots);
  const listing = useStore((s) => s.fileList);
  const doc = useStore((s) => s.fileText);
  const [root, setRoot] = useState(savedRoot);
  const [path, setPath] = useState('');
  // 고른 파일(뿌리 기준 경로). 없으면 폴더를 보는 중이다.
  const [file, setFile] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (connected) bridge.send({ type: 'list_files', root, path });
  }, [connected, root, path]);
  useEffect(() => {
    setQuery('');
  }, [root, path]);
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

  const here = listing && listing.root === root && listing.path === path ? listing.entries : null;
  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return (here ?? []).filter((e) => words.every((w) => e.name.toLowerCase().includes(w)));
  }, [here, query]);
  const total = useMemo(() => (here ?? []).reduce((sum, e) => sum + e.size, 0), [here]);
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
  const name = file ? file.split('/').pop() ?? file : '';
  // 리포트 폴더의 첫 화면을 보는 중이면 폴더 이름이 제목이다.
  const viaFolder = file !== null && current === null && file.endsWith('/index.html');
  const title = viaFolder ? file.split('/').slice(-2, -1)[0] : name;
  const text = doc && doc.root === root && doc.path === file ? doc.text : null;
  const fullPath = rootInfo && file ? `${rootInfo.dir}/${file}` : '';

  return (
    <div className={`sheet-body fx ${file ? 'fx-reading' : ''}`}>
      {!file ? (
        <>
          <div className="fx-top">
            {switcher}
            <div className="fx-roots" role="group" aria-label="폴더 고르기">
              {roots.map((r) => (
                <button key={r.key} type="button" className={`filter-chip ${r.key === root ? 'on' : ''}`} title={r.dir} onClick={() => go(r.key, '')}>
                  {r.name}
                </button>
              ))}
            </div>
            <div className="fx-search">
              <TextInput label="찾기" isLabelHidden size="sm" value={query} placeholder="이 폴더에서 이름으로 찾기" hasClear onChange={setQuery} width="100%" />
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
            {here && (
              <span className="fx-count">
                {here.length}개{total > 0 ? ` · ${sizeLabel(total)}` : ''}
              </span>
            )}
          </div>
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
              shown.map((entry) => {
                const k = entry.dir ? null : kindOf(entry.name);
                return (
                  <button key={entry.name} type="button" className={`fx-tile ${entry.dir ? 'fx-dir' : ''}`} title={entry.name} onClick={() => open(entry)}>
                    <span className="fx-thumb">
                      {entry.dir && entry.cover ? (
                        <>
                          <img src={fileUrl(root, `${join(path, entry.name)}/${entry.cover}`)} alt="" loading="lazy" decoding="async" />
                          <span className="fx-badge">
                            <Icon name={entry.report ? 'book' : 'folder'} size={14} />
                          </span>
                        </>
                      ) : entry.dir ? (
                        <Icon name={entry.report ? 'book' : 'folder'} size={30} />
                      ) : k === 'image' ? (
                        <img src={fileUrl(root, join(path, entry.name))} alt="" loading="lazy" decoding="async" />
                      ) : (
                        <span className="fx-ext">{extOf(entry.name) || '파일'}</span>
                      )}
                    </span>
                    <span className="fx-name">{entry.name}</span>
                    <span className="fx-meta">
                      {entry.dir ? (entry.report ? '리포트' : `${entry.items ?? 0}개`) : sizeLabel(entry.size)}
                      <span>{dayLabel(entry.modified_ms).slice(5, 10)}</span>
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </>
      ) : (
        <article className="fx-view">
          <div className="report-head">
            <button type="button" className="report-back" aria-label="폴더로" title="폴더로" onClick={() => setFile(null)}>
              <Icon name="back" size={16} />
              <span className="report-back-label">폴더로</span>
            </button>
            <div className="report-title-row">
              <h3 className="report-heading" title={title}>{title}</h3>
              <div className="fx-actions">
                {viaFolder && (
                  <button type="button" className="fx-action" onClick={() => go(root, file.split('/').slice(0, -1).join('/'))}>
                    <Icon name="folder" size={15} />
                    폴더 안 보기
                  </button>
                )}
                <a className="fx-action" href={fileUrl(root, file)} download={name}>
                  <Icon name="down" size={15} />
                  내려받기
                </a>
                <button
                  type="button"
                  className="fx-action"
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
                  {copied ? '복사했어요' : '경로 복사'}
                </button>
              </div>
            </div>
            <div className="report-facts">
              {current && <span>{sizeLabel(current.size)}</span>}
              {current && <span>{dayLabel(current.modified_ms)}</span>}
              <span className="report-path">{`${rootInfo?.name ?? root}/${file}`}</span>
            </div>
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
            <div className="report-body">
              {text === null ? <div className="dim">불러오는 중</div> : kind === 'markdown' ? <Markdown text={bodyOf(text)} /> : <pre className="fx-text">{text}</pre>}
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
