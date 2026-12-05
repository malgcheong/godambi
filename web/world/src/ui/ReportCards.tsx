// 채팅 답이 가리키는 리포트를 답 바로 아래에 카드로 보인다(표지 · 제목 · 결론 · 정할 것).
// 경로 글자를 찾아 누르지 않아도 결과물이 보이게 하려는 것이다. 누르면 리포트 화면에서 연다.

import { memo, useMemo } from 'react';
import { fileUrl } from './Files';
import { reportFilesIn } from './Markdown';
import { showReport, useStore, type ReportInfo } from './state';

export const ReportCards = memo(function ReportCards({ text }: { text: string }) {
  const dir = useStore((s) => s.reportsDir);
  const reports = useStore((s) => s.reports);
  // 리포트 폴더를 알아야 경로를 맞춘다. 폴더가 늦게 와도 다시 찾게 dir 를 본다.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const files = useMemo(() => reportFilesIn(text), [text, dir]);
  if (files.length === 0) return null;
  const found = files.map((file) => reports.find((r) => r.file === file)).filter((r): r is ReportInfo => Boolean(r));
  if (found.length === 0) return null;
  return (
    <div className="chat-reports">
      {found.map((r) => {
        const blurb = (r.summary ?? r.request ?? '').trim();
        const decide = r.decide && !r.decided ? r.decide.trim() : '';
        return (
          <button key={r.file} type="button" className={`chat-report ${r.cover ? 'has-cover' : ''}`} onClick={() => showReport(r.file)} title="리포트 화면에서 열기">
            {r.cover && (
              <span className="chat-report-cover">
                <img src={fileUrl('reports', r.cover)} alt="" loading="lazy" decoding="async" draggable={false} />
              </span>
            )}
            <span className="chat-report-body">
              <span className="chat-report-kind">리포트</span>
              <span className="chat-report-title">{r.title}</span>
              {blurb && <span className="chat-report-blurb">{blurb}</span>}
              {decide && <span className="chat-report-decide">정할 것: {decide}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
});
