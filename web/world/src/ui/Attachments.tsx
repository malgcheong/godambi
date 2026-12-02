// 붙인 파일: 글 속 노란 표 「[사진 1]」 와 글 끝의 「첨부(사진 1): <경로>」 줄.
//
// 세션·데몬이 받는 것은 그냥 글이다. 쓴 말 안의 [사진 N] 이 어느 파일인지는 끝의 첨부 줄이 알려 준다.
// 입력 칸(ChipEditor)은 첨부 줄을 숨기고, 표 자리에 노란 형광 「[사진 1]」 을, 칸 윗변에 같은 번호의 폴라로이드를 그린다(E안).
// 보낸 말(SentMessage)은 작은 사진이 붙은 표와 그 아래 번호 단 사진 줄로 그린다(D안).
// 예전 형식 「첨부: <경로>」(번호 없음)도 읽는다. 그림은 데몬이 받은 파일 폴더에서 `/inbox/<날짜>/<파일>` 로 내준다.

import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';

const ATTACH_LINE = /^첨부(?:\((사진|파일) (\d+)\))?:\s*(.+?)\s*$/;
const TOKEN = /\[(사진|파일) (\d+)\]/g;
const IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i;

// 데몬 주소. 데몬이 내준 페이지면 같은 출처(빈 문자열), 개발 서버면 ?ws= 의 주소를 http 로 바꿔 쓴다.
export const BASE = (() => {
  try {
    const ws = new URLSearchParams(window.location.search).get('ws');
    // 둘러보기(`demo:`)는 데몬이 없다. 같은 출처로 두면 그림만 안 뜬다.
    if (!ws || ws.startsWith('demo:')) return '';
    return ws.replace(/^ws(s?):/, 'http$1:').replace(/\/+$/, '');
  } catch {
    return '';
  }
})();

export type AttachKind = '사진' | '파일';

export interface Attachment {
  kind: AttachKind;
  // 글 속 표 번호. 예전 형식 줄은 번호가 없다.
  n: number | null;
  path: string;
  name: string;
  // 그림이면 미리보기 주소.
  url: string | null;
}

function imageUrl(path: string): string | null {
  const match = /\/inbox\/(\d{4}-\d{2}-\d{2})\/([^/]+)$/.exec(path);
  if (!match || !IMAGE_EXT.test(match[2])) return null;
  return `${BASE}/inbox/${match[1]}/${encodeURIComponent(match[2])}`;
}

function attachmentOf(path: string, kind?: AttachKind, n?: number): Attachment {
  const clean = path.replace(/\\/g, '/');
  const name = clean.slice(clean.lastIndexOf('/') + 1);
  return { kind: kind ?? (IMAGE_EXT.test(name) ? '사진' : '파일'), n: n ?? null, path, name, url: imageUrl(clean) };
}

// 글과 첨부 줄을 나눈다. 첨부 줄은 어디에 있어도 첨부로 친다.
export function splitMessage(full: string): { text: string; files: Attachment[] } {
  const files: Attachment[] = [];
  const rest: string[] = [];
  for (const line of full.split('\n')) {
    const match = ATTACH_LINE.exec(line);
    if (match) files.push(attachmentOf(match[3], match[1] as AttachKind | undefined, match[2] ? Number(match[2]) : undefined));
    else rest.push(line);
  }
  return { text: rest.join('\n').replace(/\s+$/, ''), files };
}

// 글 끝에 첨부 줄을 붙인다.
export function joinMessage(text: string, files: { kind: AttachKind; n: number; path: string }[]): string {
  if (files.length === 0) return text;
  const lines = files.map((f) => `첨부(${f.kind} ${f.n}): ${f.path}`).join('\n');
  const body = text.replace(/\s+$/, '');
  return body.trim() ? `${body}\n\n${lines}` : lines;
}

// 한 줄 요약(카드 등): 글 첫 줄, 글이 없으면 「사진 2장」.
export function messageLine(full: string): string {
  const { text, files } = splitMessage(full);
  const line = (text.split('\n').find((l) => l.trim()) ?? '').trim();
  if (line) return line;
  const photos = files.filter((f) => f.kind === '사진').length;
  return photos > 0 ? `사진 ${photos}장` : files.length > 0 ? `파일 ${files.length}개` : '';
}

type Segment = { text: string } | { file: Attachment };

// 글을 글 조각과 표로 나눈다. 같은 번호의 첨부가 있는 표만 표가 되고, 표 하나에 첨부 하나가 붙는다.
function segmentsOf(text: string, files: Attachment[]): { segments: Segment[]; loose: Attachment[] } {
  const used = new Set<Attachment>();
  const segments: Segment[] = [];
  let last = 0;
  for (const match of text.matchAll(TOKEN)) {
    const file = files.find((f) => !used.has(f) && f.kind === match[1] && f.n === Number(match[2]));
    if (!file) continue;
    const at = match.index ?? 0;
    if (at > last) segments.push({ text: text.slice(last, at) });
    segments.push({ file });
    used.add(file);
    last = at + match[0].length;
  }
  if (last < text.length) segments.push({ text: text.slice(last) });
  return { segments, loose: files.filter((f) => !used.has(f)) };
}

// 크게 보기. 아무 데나 누르거나 Esc 로 닫는다.
function Lightbox({ src, name, onClose }: { src: string; name: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div className="lightbox" role="dialog" aria-label={name} onClick={onClose}>
      <img src={src} alt={name} />
      <span className="lightbox-name">{name}</span>
    </div>,
    document.body,
  );
}

// 표에 마우스를 올리면 그 사진을 표 위에 띄운다. 칸이 스크롤로 잘라도 보이게 문서 맨 위에 그린다.
function useChipPreview() {
  const [tip, setTip] = useState<{ url: string; x: number; y: number } | null>(null);
  const over = (event: MouseEvent): void => {
    const chip = (event.target as HTMLElement).closest<HTMLElement>('.tok[data-url]');
    if (!chip?.dataset.url) {
      setTip(null);
      return;
    }
    const rect = chip.getBoundingClientRect();
    const x = Math.max(8, Math.min(rect.left, window.innerWidth - 248));
    const url = chip.dataset.url;
    setTip((prev) => (prev && prev.url === url && prev.x === x && prev.y === rect.top ? prev : { url, x, y: rect.top }));
  };
  const hide = (): void => setTip(null);
  const node = tip
    ? createPortal(<img className="tok-pop" src={tip.url} alt="" style={{ left: tip.x, top: tip.y }} />, document.body)
    : null;
  return { over, hide, node };
}

// ---- 입력 칸 ----

export interface EditorHandle {
  // 칸에 커서를 두고 글 끝으로 옮긴다.
  focusEnd(): void;
  // 올린 파일을 커서 자리(없으면 글 끝)에 표로 끼운다.
  insertFiles(paths: string[]): void;
}

function makeChip(file: Attachment): HTMLElement {
  const chip = document.createElement('span');
  chip.className = `tok ${file.url ? 'photo' : 'file'}`;
  chip.contentEditable = 'false';
  chip.dataset.kind = file.kind;
  chip.dataset.path = file.path;
  chip.dataset.name = file.name;
  if (file.url) {
    chip.dataset.url = file.url;
    const img = document.createElement('img');
    img.src = file.url;
    img.alt = '';
    chip.append(img);
  } else {
    chip.title = file.name;
  }
  chip.append(document.createElement('b'));
  const x = document.createElement('button');
  x.type = 'button';
  x.className = 'tok-x';
  x.tabIndex = -1;
  x.textContent = '×';
  chip.append(x);
  return chip;
}

function numberChip(chip: HTMLElement, label: string): void {
  const b = chip.querySelector('b');
  if (b && b.textContent !== label) b.textContent = label;
  const x = chip.querySelector('.tok-x');
  if (x && x.getAttribute('aria-label') !== `${label} 빼기`) x.setAttribute('aria-label', `${label} 빼기`);
}

// 칸 안을 글로 읽는다. 표는 놓인 차례대로 번호를 다시 매긴다(빼거나 옮기면 번호가 당겨진다).
function readEditor(root: HTMLElement): string {
  const counts: Record<AttachKind, number> = { 사진: 0, 파일: 0 };
  const files: { kind: AttachKind; n: number; path: string }[] = [];
  let text = '';
  const walk = (node: Node): void => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        text += child.nodeValue ?? '';
      } else if (child instanceof HTMLElement) {
        if (child.classList.contains('tok') && child.dataset.path !== undefined) {
          const kind = child.dataset.kind === '파일' ? '파일' : '사진';
          const n = ++counts[kind];
          numberChip(child, `${kind} ${n}`);
          files.push({ kind, n, path: child.dataset.path });
          text += `[${kind} ${n}]`;
        } else if (child.tagName === 'BR') {
          // 맨 끝 줄바꿈을 보이게 하려고 브라우저가 덧붙인 <br> 은 글이 아니다.
          if (child !== root.lastChild) text += '\n';
        } else {
          if ((child.tagName === 'DIV' || child.tagName === 'P') && text && !text.endsWith('\n')) text += '\n';
          walk(child);
        }
      }
    }
  };
  walk(root);
  // 다 지우고 남은 <br> 을 치워야 빈 칸 안내 글이 보인다.
  if (text === '' && files.length === 0 && root.childNodes.length > 0) root.replaceChildren();
  return joinMessage(text, files);
}

function renderEditor(root: HTMLElement, value: string): void {
  const { text, files } = splitMessage(value);
  const { segments, loose } = segmentsOf(text, files);
  const frag = document.createDocumentFragment();
  for (const seg of segments) {
    if ('file' in seg) frag.append(makeChip(seg.file));
    else if (seg.text) frag.append(document.createTextNode(seg.text));
  }
  // 글 속 표가 없는 첨부(예전 형식 등)는 글 끝에 표로 붙인다.
  for (const file of loose) {
    if (frag.textContent && !/\s$/.test(frag.textContent)) frag.append(document.createTextNode(' '));
    frag.append(makeChip(file));
  }
  root.replaceChildren(frag);
}

function placeCaret(node: Node, offset: number): void {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

// 붙인 파일의 표 이름(「사진 1」). 글 속 표와 폴라로이드를 잇는 열쇠다.
const labelOf = (file: { kind: AttachKind; n: number | null }): string => `${file.kind} ${file.n ?? ''}`.trim();
// 폴라로이드 사이 간격(ui.css .polaroids gap 과 같게). 칸 폭에 들어가는 만큼만 펼치고, 넘치면 마지막 자리에 겹쳐 쌓고 「+N」 을 붙인다.
const TRAY_GAP = 14;

// 입력 칸 윗변에 테이프로 붙인 폴라로이드(E안, 사용자 결정 11-26). 글 속 표와 같은 번호를 달고,
// 마우스를 올리면 서로를 비춘다. × 로 빼면 글 속 표도 같이 빠진다.
function PolaroidTray({
  files,
  lit,
  onLit,
  onRemove,
  onOpen,
}: {
  files: Attachment[];
  lit: string | null;
  onLit: (label: string | null) => void;
  onRemove: (label: string) => void;
  onOpen: (file: Attachment) => void;
}) {
  const tray = useRef<HTMLDivElement>(null);
  // 칸 폭에 나란히 들어가는 폴라로이드 수. 칸 폭이 바뀌면(대화 판 끌기 등) 다시 잰다.
  const [fit, setFit] = useState(4);
  const shown = files.length > 0;
  useLayoutEffect(() => {
    const el = tray.current;
    const host = el?.parentElement;
    if (!el || !host) return;
    const measure = (): void => {
      const first = el.querySelector<HTMLElement>('.polaroid');
      const pitch = (first?.offsetWidth ?? 110) + TRAY_GAP;
      const next = Math.max(2, Math.floor((host.clientWidth - el.offsetLeft - 12 + TRAY_GAP) / pitch));
      setFit((prev) => (prev === next ? prev : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, [shown]);
  if (!shown) return null;
  const open = files.length > fit ? files.slice(0, fit - 1) : files;
  const stacked = files.slice(open.length);
  const photo = (file: Attachment, i: number, extra = '') => {
    const label = labelOf(file);
    return (
      <div
        key={`${file.path}-${i}`}
        className={`polaroid ${file.url ? 'photo' : 'file'} ${lit === label ? 'lit' : ''} ${extra}`}
        data-label={label}
        title={file.name}
        onMouseEnter={() => onLit(label)}
        onMouseLeave={() => onLit(null)}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => file.url && onOpen(file)}
      >
        {file.url ? <img src={file.url} alt="" /> : <span className="polaroid-paper">{file.name}</span>}
        <span className="polaroid-cap">{label}</span>
        <button
          type="button"
          className="polaroid-x"
          tabIndex={-1}
          aria-label={`${label} 빼기`}
          onClick={(event) => {
            event.stopPropagation();
            onRemove(label);
          }}
        >
          ×
        </button>
      </div>
    );
  };
  return (
    <div className="polaroids" ref={tray}>
      {open.map((file, i) => photo(file, i))}
      {stacked.length > 0 && (
        <div className="polaroid-stack" title={stacked.map(labelOf).join(', ')}>
          {stacked.map((file, i) => photo(file, open.length + i, 'stacked'))}
          <span className="polaroid-more">+{stacked.length}</span>
        </div>
      )}
    </div>
  );
}

export function ChipEditor({
  value,
  onChange,
  onKeyDown,
  onFiles,
  placeholder,
  title,
  enterKeyHint,
  className = '',
  ref,
}: {
  value: string;
  onChange: (value: string) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  // 붙여 넣은 파일·캡처.
  onFiles?: (files: File[]) => void;
  placeholder?: string;
  title?: string;
  enterKeyHint?: 'enter' | 'send';
  className?: string;
  ref?: Ref<EditorHandle>;
}) {
  const box = useRef<HTMLDivElement>(null);
  // 칸이 마지막으로 알린 글. value 가 이것과 다르면 밖에서 바꾼 것이라 칸을 다시 그린다.
  const last = useRef<string | null>(null);
  const changed = useRef(onChange);
  changed.current = onChange;
  // 칸 밖을 눌러도 기억하는 마지막 커서 자리(붙인 파일을 거기에 끼운다).
  const caret = useRef<Range | null>(null);
  const [open, setOpen] = useState<{ url: string; name: string } | null>(null);
  // 마우스가 올라간 표·폴라로이드(「사진 1」). 둘 다 같이 빛난다.
  const [lit, setLit] = useState<string | null>(null);
  const files = splitMessage(value).files;

  // 글 속 표는 DOM 을 직접 그리므로 빛나는 표시도 직접 단다.
  useEffect(() => {
    for (const chip of box.current?.querySelectorAll<HTMLElement>('.tok') ?? []) {
      chip.classList.toggle('lit', lit !== null && chip.querySelector('b')?.textContent === lit);
    }
  }, [lit, value]);

  const removeChip = (chip: HTMLElement): void => {
    // 표 뒤의 빈칸 하나도 같이 뺀다.
    const next = chip.nextSibling;
    if (next?.nodeType === Node.TEXT_NODE && next.nodeValue?.startsWith(' ')) next.nodeValue = next.nodeValue.slice(1);
    chip.remove();
    setLit(null);
    emit();
  };

  const emit = (): void => {
    const el = box.current;
    if (!el) return;
    const next = readEditor(el);
    if (next === last.current) return;
    last.current = next;
    changed.current(next);
  };

  useLayoutEffect(() => {
    const el = box.current;
    if (!el || value === last.current) return;
    renderEditor(el, value);
    last.current = value;
    emit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  useEffect(() => {
    const onSelection = (): void => {
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0) return;
      const range = selection.getRangeAt(0);
      if (box.current?.contains(range.startContainer)) caret.current = range.cloneRange();
    };
    document.addEventListener('selectionchange', onSelection);
    return () => document.removeEventListener('selectionchange', onSelection);
  }, []);

  useImperativeHandle(ref, () => ({
    focusEnd() {
      const el = box.current;
      if (!el) return;
      el.focus();
      placeCaret(el, el.childNodes.length);
    },
    insertFiles(paths: string[]) {
      const el = box.current;
      if (!el || paths.length === 0) return;
      let range = caret.current && el.contains(caret.current.startContainer) ? caret.current.cloneRange() : null;
      if (!range) {
        range = document.createRange();
        range.selectNodeContents(el);
      }
      range.collapse(false);
      const before = document.createRange();
      before.setStart(el, 0);
      before.setEnd(range.startContainer, range.startOffset);
      const frag = document.createDocumentFragment();
      if (before.toString() && !/\s$/.test(before.toString())) frag.append(document.createTextNode(' '));
      for (const path of paths) {
        frag.append(makeChip(attachmentOf(path)));
        frag.append(document.createTextNode(' '));
      }
      const end = frag.lastChild!;
      range.insertNode(frag);
      el.focus();
      placeCaret(end, 1);
      emit();
    },
  }));

  return (
    <>
      <PolaroidTray
        files={files}
        lit={lit}
        onLit={setLit}
        onOpen={(file) => file.url && setOpen({ url: file.url, name: file.name })}
        onRemove={(label) => {
          const chip = Array.from(box.current?.querySelectorAll<HTMLElement>('.tok') ?? []).find((c) => c.querySelector('b')?.textContent === label);
          if (chip) removeChip(chip);
        }}
      />
      <div
        ref={box}
        className={`chip-editor ${className}`}
        contentEditable="plaintext-only"
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label={placeholder}
        data-placeholder={placeholder}
        title={title}
        enterKeyHint={enterKeyHint}
        spellCheck={false}
        onInput={emit}
        onKeyDown={onKeyDown}
        onPaste={(event) => {
          const files = Array.from(event.clipboardData.files);
          if (files.length === 0) return;
          event.preventDefault();
          onFiles?.(files);
        }}
        onMouseDown={(event) => {
          // × 나 표를 눌러도 커서가 튀지 않게 한다.
          if ((event.target as HTMLElement).closest('.tok')) event.preventDefault();
        }}
        onClick={(event) => {
          const target = event.target as HTMLElement;
          const chip = target.closest<HTMLElement>('.tok');
          if (!chip) return;
          if (target.closest('.tok-x')) {
            removeChip(chip);
            return;
          }
          if (chip.dataset.url) setOpen({ url: chip.dataset.url, name: chip.dataset.name ?? '' });
        }}
        onMouseOver={(event) => {
          // 표에 올리면 같은 번호 폴라로이드가 빛난다(사진은 윗변에 이미 보이므로 따로 띄우지 않는다).
          const label = (event.target as HTMLElement).closest('.tok')?.querySelector('b')?.textContent ?? null;
          if (label !== lit) setLit(label);
        }}
        onMouseLeave={() => setLit(null)}
      />
      {open && <Lightbox src={open.url} name={open.name} onClose={() => setOpen(null)} />}
    </>
  );
}

// ---- 보낸 말 ----

function Chip({ file }: { file: Attachment }) {
  const label = file.n !== null ? `${file.kind} ${file.n}` : file.name;
  return (
    <span className={`tok ${file.url ? 'photo' : 'file'}`} data-url={file.url ?? undefined} data-name={file.name} title={file.url ? undefined : file.path}>
      {file.url && <img src={file.url} alt="" loading="lazy" />}
      <b>{label}</b>
    </span>
  );
}

// 보낸 말: 표가 끼워진 말풍선 + 그 아래 번호 스티커를 단 사진들.
export function SentMessage({ text, renderText, onBubbleClick }: { text: string; renderText: (text: string) => ReactNode; onBubbleClick?: (event: MouseEvent) => void }) {
  const [open, setOpen] = useState<Attachment | null>(null);
  const preview = useChipPreview();
  const { text: body, files } = splitMessage(text);
  const { segments, loose } = segmentsOf(body, files);
  const looseFiles = loose.filter((f) => f.url === null);
  const photos = files.filter((f) => f.url !== null);
  const hasBody = segments.some((s) => 'file' in s || s.text.trim()) || looseFiles.length > 0;
  return (
    <>
      {hasBody && (
        <div
          className="bubble-mine"
          onClick={(event) => {
            const chip = (event.target as HTMLElement).closest<HTMLElement>('.tok[data-url]');
            if (chip) {
              const file = files.find((f) => f.url === chip.dataset.url);
              if (file) setOpen(file);
              return;
            }
            onBubbleClick?.(event);
          }}
          onMouseOver={preview.over}
          onMouseLeave={preview.hide}
        >
          {segments.map((seg, i) => ('file' in seg ? <Chip key={i} file={seg.file} /> : <span key={i}>{renderText(seg.text)}</span>))}
          {looseFiles.map((file, i) => (
            <span key={`loose-${i}`}>
              {(segments.length > 0 || i > 0) && ' '}
              <Chip file={file} />
            </span>
          ))}
        </div>
      )}
      {photos.length > 0 && (
        <div className="attach-strip sent">
          {photos.map((file, i) => (
            <button key={`${file.path}-${i}`} type="button" className="attach-photo" title={file.name} aria-label={`${file.name} 크게 보기`} onClick={() => setOpen(file)}>
              <img src={file.url!} alt={file.name} loading="lazy" />
              {file.n !== null && <span className="attach-no">{file.n}</span>}
            </button>
          ))}
        </div>
      )}
      {preview.node}
      {open?.url && <Lightbox src={open.url} name={open.name} onClose={() => setOpen(null)} />}
    </>
  );
}
