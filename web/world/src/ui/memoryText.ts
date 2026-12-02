// 기억 화면들(배치도·리스트)이 같이 쓰는 글자 다듬기.

export const KIND_LABEL: Record<string, string> = {
  user: '사용자',
  feedback: '일하는 법',
  project: '프로젝트',
  reference: '참고',
};

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

export function dayLabel(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function timeLabel(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 기억 파일 하나에 두 벌: 본문 위 `<!-- 사람용 요약 -->` … `<!-- /사람용 요약 -->` 사이가 사람이 읽을 짧은 글,
// 나머지가 세션(AI)이 읽는 원본이다. 요약이 없으면 summary 가 null.
const SUMMARY_OPEN = '<!-- 사람용 요약 -->';
const SUMMARY_CLOSE = '<!-- /사람용 요약 -->';
export function splitSummary(body: string): { summary: string | null; original: string } {
  const start = body.indexOf(SUMMARY_OPEN);
  const end = start < 0 ? -1 : body.indexOf(SUMMARY_CLOSE, start);
  if (end < 0) return { summary: null, original: body };
  const summary = body.slice(start + SUMMARY_OPEN.length, end).trim();
  const original = (body.slice(0, start) + body.slice(end + SUMMARY_CLOSE.length)).replace(/^\s*\n/, '');
  return { summary: summary || null, original };
}

// 머리말(--- 사이)은 위 칸에 따로 보이므로 본문에서 뺀다.
export function stripFrontMatter(text: string): string {
  if (!text.startsWith('---')) return text;
  const end = text.indexOf('\n---', 3);
  return end < 0 ? text : text.slice(end + 4).replace(/^\s*\n/, '');
}
