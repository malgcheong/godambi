// 에이전트가 쓴 글(마크다운)을 그린다.
//
// 이 페이지는 에이전트에게 명령을 내릴 수 있다. 에이전트의 글에 섞인 HTML 이 그대로 실행되면
// 그 권한을 빼앗길 수 있으므로, 만든 HTML 은 반드시 소독한 뒤에만 화면에 넣는다.

import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/common';
import { Marked } from 'marked';
import { memo, useMemo, type KeyboardEvent, type MouseEvent } from 'react';
import { getState, showReport, showTask } from './state';

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

const marked = new Marked({ gfm: true, breaks: true });
marked.use({
  // 물결표 하나(80~89, ~8분)는 범위·어림을 적는 글자다. 취소선은 물결표 둘(~~글~~)일 때만 긋는다.
  // undefined 를 돌려주면 취소선으로 보지 않고, false 를 돌려주면 원래 규칙이 본다.
  tokenizer: {
    del(src: string) {
      return /^~(?!~)/.test(src) ? undefined : false;
    },
  },
  renderer: {
    code({ text, lang }: { text: string; lang?: string }): string {
      const language = (lang ?? '').trim().split(/\s+/)[0];
      let body: string;
      try {
        body = language && hljs.getLanguage(language) ? hljs.highlight(text, { language }).value : escapeHtml(text);
      } catch {
        body = escapeHtml(text);
      }
      const label = language ? `<span class="code-lang">${escapeHtml(language)}</span>` : '';
      return `<pre class="code">${label}<code>${body}</code></pre>`;
    },
  },
});

export function renderMarkdown(text: string): string {
  const html = marked.parse(text, { async: false });
  const clean = DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe'] });
  return linkReports(linkTaskRefs(markLinks(clean)));
}

// 바깥 주소(http·https·mailto)인가. 이런 링크만 새 탭으로 연다.
export function externalHref(href: string | null | undefined): string | null {
  if (!href) return null;
  return /^(https?:|mailto:)/i.test(href.trim()) ? href.trim() : null;
}

// 브라우저는 <a> 안에서 끌기 시작하면 글자를 고르지 않는다(링크를 집어 들거나 아무 일도 없다). 그러면 주소를
// 골라 복사할 수 없으므로 링크를 보통 글자 칸으로 바꾸고, 누르면 openLink 가 새 탭으로 연다.
function markLinks(html: string): string {
  if (!html.includes('<a')) return html;
  const box = document.createElement('template');
  box.innerHTML = html;
  for (const a of Array.from(box.content.querySelectorAll('a'))) {
    const span = document.createElement('span');
    span.append(...Array.from(a.childNodes));
    const href = externalHref(a.getAttribute('href'));
    if (href) {
      span.className = 'ext-link';
      span.dataset.href = href;
      // tabindex 를 붙이면 크롬이 그 안에서 끌어 고르지 못하게 하므로 붙이지 않는다.
      span.setAttribute('role', 'link');
      span.title = href;
    } else {
      // 같은 폴더의 다른 장(`이름.md`)을 가리키는 링크. 위키 화면이 눌림을 받아 그 장을 연다(다른 화면에서는 그냥 글자다).
      const page = /^([\p{L}\p{N}_-]+)\.md$/u.exec((a.getAttribute('href') ?? '').trim());
      if (page) {
        span.className = 'page-link';
        span.dataset.page = page[1];
      }
    }
    a.replaceWith(span);
  }
  return box.innerHTML;
}

// 바깥 주소 칸을 누르면 새 탭으로 연다. 글을 고르려고 끌었던 것이면(고른 글이 있으면) 열지 않는다.
export function openLink(event: { target: EventTarget }): boolean {
  if (!(event.target instanceof Element)) return false;
  const href = event.target.closest<HTMLElement>('[data-href]')?.dataset.href;
  if (!href) return false;
  if ((getSelection()?.toString() ?? '') !== '') return true;
  window.open(href, '_blank', 'noopener,noreferrer');
  return true;
}

// 글 속 리포트 경로(리포트 폴더 안의 .md/.html). 리포트 폴더 기준 경로를 돌려준다.
const REPORT_PATH = /[A-Za-z]:[\\/][^\s`'"<>|]*?\.(?:md|html?)\b|(?:^|[\s(`'"])((?:[\w.-]+[\\/])*reports[\\/][^\s`'"<>|]*?\.(?:md|html?))\b/gi;

export function reportFileOf(raw: string): string | null {
  const path = raw.trim().replace(/\\/g, '/');
  const dir = getState().reportsDir.replace(/\\/g, '/').replace(/\/+$/, '');
  if (dir && path.toLowerCase().startsWith(`${dir.toLowerCase()}/`)) return path.slice(dir.length + 1);
  // 폴더 이름이 같으면(다른 PC 경로로 적힌 경우) 「reports/」 뒤를 쓴다.
  const tail = dir.split('/').pop()?.toLowerCase() ?? 'reports';
  const at = path.toLowerCase().lastIndexOf(`/${tail}/`);
  return at >= 0 ? path.slice(at + tail.length + 2) : null;
}

// 글이 가리키는 리포트 파일(리포트 폴더 기준 경로)을 나온 차례대로, 겹치지 않게 모은다.
// 줄 안의 코드(`경로`), 링크의 주소([글](경로)), 글 속 경로를 본다. 채팅이 답 아래에 리포트 카드를 붙이는 데 쓴다.
export function reportFilesIn(text: string): string[] {
  if (!/\.(md|html?)/i.test(text)) return [];
  const found: string[] = [];
  const add = (raw: string): void => {
    const file = reportFileOf(raw);
    if (file && !found.includes(file)) found.push(file);
  };
  const hits: Array<[number, string]> = [];
  for (const m of text.matchAll(/`([^`\n]+\.(?:md|html?))`/gi)) hits.push([m.index ?? 0, m[1]]);
  for (const m of text.matchAll(/\]\(<?([^)\n>]+\.(?:md|html?))>?\)/gi)) hits.push([m.index ?? 0, m[1]]);
  for (const m of text.matchAll(REPORT_PATH)) hits.push([m.index ?? 0, m[1] ?? m[0]]);
  hits.sort((a, b) => a[0] - b[0]);
  for (const [, raw] of hits) add(raw);
  return found;
}

// 리포트 경로를 누를 수 있게 표시한다: 줄 안의 코드(`경로`)는 그 칸째로, 글 속 경로는 그 부분만.
function linkReports(html: string): string {
  if (!/\.(md|html?)/i.test(html)) return html;
  const box = document.createElement('template');
  box.innerHTML = html;
  const mark = (el: HTMLElement, file: string): void => {
    el.classList.add('report-ref');
    el.dataset.report = file;
    el.setAttribute('role', 'link');
    el.tabIndex = 0;
    el.title = '보고서 화면에서 열기';
  };
  for (const code of Array.from(box.content.querySelectorAll('code'))) {
    if (code.closest('pre')) continue;
    const file = /\.(md|html?)$/i.test(code.textContent?.trim() ?? '') ? reportFileOf(code.textContent ?? '') : null;
    if (file) mark(code as HTMLElement, file);
  }
  const walker = document.createTreeWalker(box.content, NodeFilter.SHOW_TEXT);
  const hits: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('a, code, pre, [data-report]')) continue;
    if (/\.(md|html?)\b/i.test((node as Text).data)) hits.push(node as Text);
  }
  for (const node of hits) {
    const text = node.data;
    const parts = document.createDocumentFragment();
    let last = 0;
    let changed = false;
    REPORT_PATH.lastIndex = 0;
    for (let m = REPORT_PATH.exec(text); m; m = REPORT_PATH.exec(text)) {
      const raw = m[1] ?? m[0];
      const start = m.index + m[0].indexOf(raw);
      const file = reportFileOf(raw);
      if (!file) continue;
      parts.append(text.slice(last, start));
      const ref = document.createElement('span');
      ref.textContent = raw;
      mark(ref, file);
      parts.append(ref);
      last = start + raw.length;
      changed = true;
    }
    if (!changed) continue;
    parts.append(text.slice(last));
    node.replaceWith(parts);
  }
  return box.innerHTML;
}

// 글 속의 업무 번호(#30). 앞이 영문·숫자·#·&·/ 이면(C#1, 색 #c9483f, 주소의 #1) 업무 번호가 아니다.
const TASK_REF = /(^|[^\w&#/])#(\d{1,6})(?!\w)/g;

// 소독을 마친 HTML 에서 업무 번호를 누를 수 있는 표시로 바꾼다. 글은 textContent 로만 넣는다.
function linkTaskRefs(html: string): string {
  if (!html.includes('#')) return html;
  const box = document.createElement('template');
  box.innerHTML = html;
  const walker = document.createTreeWalker(box.content, NodeFilter.SHOW_TEXT);
  const hits: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('a, code, pre')) continue;
    TASK_REF.lastIndex = 0;
    if (TASK_REF.test((node as Text).data)) hits.push(node as Text);
  }
  if (hits.length === 0) return html;
  for (const node of hits) {
    const text = node.data;
    const parts = document.createDocumentFragment();
    let last = 0;
    TASK_REF.lastIndex = 0;
    for (let m = TASK_REF.exec(text); m; m = TASK_REF.exec(text)) {
      const start = m.index + m[1].length;
      parts.append(text.slice(last, start));
      const ref = document.createElement('span');
      ref.className = 'task-ref';
      ref.dataset.task = m[2];
      ref.setAttribute('role', 'link');
      ref.tabIndex = 0;
      ref.title = `업무 #${m[2]} 보기`;
      ref.textContent = `#${m[2]}`;
      parts.append(ref);
      last = start + 1 + m[2].length;
    }
    parts.append(text.slice(last));
    node.replaceWith(parts);
  }
  return box.innerHTML;
}

function taskRefOf(event: { target: EventTarget }): number | null {
  if (!(event.target instanceof Element)) return null;
  const ref = event.target.closest<HTMLElement>('[data-task]');
  return ref ? Number(ref.dataset.task) : null;
}

// 업무 번호를 누르면 그 업무를 연다.
function reportRefOf(event: { target: EventTarget }): string | null {
  if (!(event.target instanceof Element)) return null;
  return event.target.closest<HTMLElement>('[data-report]')?.dataset.report ?? null;
}

function onClick(event: MouseEvent<HTMLDivElement>): void {
  // 링크는 markLinks 가 글자 칸으로 바꿔 두었으므로 이 화면이 다른 곳으로 넘어가지 않는다. 바깥 주소는 새 탭으로.
  if (openLink(event)) return;
  const task = taskRefOf(event);
  if (task !== null) showTask(task);
  const report = reportRefOf(event);
  if (report !== null) showReport(report);
}

function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
  if (event.key !== 'Enter') return;
  const task = taskRefOf(event);
  if (task !== null) showTask(task);
  const report = reportRefOf(event);
  if (report !== null) showReport(report);
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  return <div className="md" onClick={onClick} onKeyDown={onKeyDown} dangerouslySetInnerHTML={{ __html: html }} />;
});
