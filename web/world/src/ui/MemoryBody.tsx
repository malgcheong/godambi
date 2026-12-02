// 기억 내용: 사람용 요약을 먼저 보이고, 「원본 보기」 로 세션(AI)이 읽는 전체 글을 펼친다.
// 요약이 아직 없는 기억은 원본을 바로 보인다.

import { useState } from 'react';
import { Markdown } from './Markdown';
import { splitSummary, stripFrontMatter } from './memoryText';

export function MemoryBody({ text }: { text: string }) {
  const { summary, original } = splitSummary(stripFrontMatter(text));
  const [raw, setRaw] = useState(false);
  if (!summary) {
    return (
      <div className="mem-body">
        <div className="mem-nosum">아직 사람용 요약이 없어서 원본을 보여요.</div>
        <Markdown text={original} />
      </div>
    );
  }
  return (
    <div className="mem-body">
      <div className="mem-sum">
        <Markdown text={summary} />
      </div>
      <button type="button" className="mem-raw-toggle" aria-expanded={raw} onClick={() => setRaw(!raw)}>
        {raw ? '원본 접기' : '원본 보기 · 세션이 읽는 전체 글'}
      </button>
      {raw && (
        <div className="mem-raw">
          <Markdown text={original} />
        </div>
      )}
    </div>
  );
}
