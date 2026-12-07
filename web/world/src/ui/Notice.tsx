// 대화 사이에 끼는 알림(오류·모델 변경·압축 등). 한 줄 요약만 보이고, 원문·링크는 「자세히」 를 눌러야 나온다.
// 데몬은 알림을 글 한 덩어리로 보내므로 여기서 글을 풀어 쓴다. 그래서 지난 대화 기록에도 똑같이 적용된다.
import { EngineLogo } from './Engines';
import { openLink } from './Markdown';

type Level = 'info' | 'warning' | 'error';
type Side = { engine: string; provider: string; model: string };
type Link = { label: string; url: string };
export type NoticeView = { title: string; sub?: string; detail?: string; links?: Link[]; swap?: { from: Side; to: Side } };

// 데몬 member.rs 의 model_change_notice 가 쓰는 이름.
const ENGINE_OF: Record<string, string> = { Claude: 'claude', ChatGPT: 'codex' };
const sideOf = (label: string): Side => {
  const [provider, ...rest] = label.trim().split(' · ');
  return { engine: ENGINE_OF[provider] ?? '', provider, model: rest.join(' · ') || '기본 모델' };
};

const MODEL_CHANGE = /^모델 설정 변경: (.+?) → ([^\n]+)(?:\n([\s\S]*))?$/;
const ERROR_HEAD = /^(Codex 오류|API 오류|턴이 오류로 끝났어요|턴이 오류로 끝났습니다|응답이 오류로 끝났어요|응답이 오류로 끝났습니다): ([\s\S]+)$/;
const URL_IN_TEXT = /https?:\/\/[^\s<>"'`]+/g;
const SHORT = 64;

// 오류 알림의 머리말을 뗀 본문. 같은 오류가 머리말만 달리 두 번 올 때 하나로 합치는 데 쓴다.
export function errorBody(level: Level, text: string): string | null {
  if (level !== 'error') return null;
  return ERROR_HEAD.exec(text)?.[2].trim() ?? null;
}

function linksOf(body: string): Link[] {
  const out: Link[] = [];
  for (const m of body.matchAll(URL_IN_TEXT)) {
    const url = m[0].replace(/[.,;:!?)\]}」』]+$/, '');
    if (out.some((l) => l.url === url)) continue;
    let label = url;
    try {
      const u = new URL(url);
      label = /usage|billing/i.test(u.pathname) ? '사용량 보기' : /pro|upgrade|pricing|plans/i.test(u.pathname) ? '요금제 보기' : u.hostname;
    } catch {}
    out.push({ label, url });
  }
  return out;
}

// "6:32 PM" → "오후 6:32". 모르는 꼴은 그대로 둔다.
function koTime(raw: string): string {
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(raw.trim());
  return m ? `${m[3].toUpperCase() === 'AM' ? '오전' : '오후'} ${m[1]}:${m[2]}` : raw.trim();
}

const SERVICE: Record<string, string> = { 'Codex 오류': 'ChatGPT ', 'API 오류': 'Claude ' };

export function parseNotice(level: Level, text: string): NoticeView {
  const model = MODEL_CHANGE.exec(text);
  if (model) {
    return { title: '모델을 바꿨어요', swap: { from: sideOf(model[1]), to: sideOf(model[2]) }, detail: model[3]?.trim() || undefined };
  }
  if (text.startsWith('컨텍스트가 가득 차서 자동 압축됐어요')) {
    return { title: '대화를 자동으로 압축했어요', sub: '앞선 세부가 빠졌을 수 있어요' };
  }
  const error = level === 'error' ? ERROR_HEAD.exec(text) : null;
  if (error) {
    const [, head, raw] = error;
    const body = raw.trim();
    const links = linksOf(body);
    if (/usage limit|rate limit|quota/i.test(body)) {
      const again = /try again (?:at|in) ([^.\n]+(?:\.\d+[^.\n]*)?)/i.exec(body)?.[1];
      return {
        title: `${SERVICE[head] ?? ''}사용 한도에 걸렸어요`,
        sub: again ? `${koTime(again)}부터 다시 쓸 수 있어요` : undefined,
        detail: body,
        links,
      };
    }
    if (body.length <= SHORT && !body.includes('\n') && links.length === 0) return { title: head, sub: body };
    const first = body.split('\n')[0];
    return { title: head, sub: first.length > SHORT ? `${first.slice(0, SHORT)}…` : first, detail: body, links };
  }
  const cut = text.indexOf('\n');
  if (cut > 0) return { title: text.slice(0, cut), detail: text.slice(cut + 1).trim() || undefined };
  return { title: text };
}

function Swap({ from, to }: { from: Side; to: Side }) {
  const sameEngine = from.engine === to.engine;
  return (
    <span className="notice-swap">
      <span className="notice-side" title={`${from.provider} · ${from.model}`}>
        <EngineLogo id={from.engine} small />
        {from.model}
      </span>
      <span className="notice-arrow" aria-label="에서">→</span>
      <span className="notice-side" title={`${to.provider} · ${to.model}`}>
        {!sameEngine && <EngineLogo id={to.engine} small />}
        {to.model}
      </span>
    </span>
  );
}

export function NoticeLine({ level, text }: { level: Level; text: string }) {
  const view = parseNotice(level, text);
  const plain = !view.sub && !view.swap && !view.detail;
  const head = (
    <>
      {!(plain && level === 'info') && <i className="notice-dot" />}
      {plain ? <span>{view.title}</span> : <b>{view.title}</b>}
      {view.swap && <Swap {...view.swap} />}
      {view.sub && <span className="notice-sub">· {view.sub}</span>}
    </>
  );
  if (!view.detail && !view.links?.length) return <span className={`notice ${level}`}>{head}</span>;
  return (
    <details className={`notice fold ${level}`}>
      <summary>
        {head}
        <span className="notice-more">자세히</span>
      </summary>
      <div className="notice-body" onClick={openLink}>
        {view.detail && <div className={level === 'error' ? 'notice-raw' : undefined}>{view.detail}</div>}
        {!!view.links?.length && (
          <div className="notice-links">
            {view.links.map((link) => (
              <span key={link.url} className="notice-link" data-href={link.url} role="link" title={link.url}>
                {link.label} ↗
              </span>
            ))}
          </div>
        )}
      </div>
    </details>
  );
}
