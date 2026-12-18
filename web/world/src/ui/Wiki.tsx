// 위키 화면: 주제마다 그 프로젝트를 남에게 설명하듯 적어 둔 글을 읽는다.
// 글은 세션이 쓰고 고친다(데몬 wiki.rs). 화면은 읽기만 한다.

import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { bridge } from '../bridge';
import { BASE } from './Attachments';
import { Markdown } from './Markdown';
import { useStore } from './state';

// 글 속 그림(`![설명](파일.svg)`)은 위키 폴더의 파일이다. 데몬이 내주는 주소로 바꾼다.
function withPictures(text: string, drawer: string): string {
  return text.replace(
    /(!\[[^\]\n]*\]\()([\p{L}\p{N}_.-]+\.(?:png|jpe?g|webp|gif|svg))(\))/giu,
    (_, open: string, file: string, close: string) => `${open}${BASE}/wiki-files/${drawer}/${encodeURIComponent(file)}${close}`,
  );
}

export function Wiki({ switcher }: { switcher: ReactNode }) {
  const wikis = useStore((s) => s.wikis);
  const loaded = useStore((s) => s.wikisLoaded);
  const doc = useStore((s) => s.wikiDoc);
  const connected = useStore((s) => s.connected);
  const [at, setAt] = useState<{ drawer: string; file: string } | null>(null);

  const frame = useRef<HTMLIFrameElement>(null);

  const pageOf = (drawer: string, file: string) => wikis.find((w) => w.drawer === drawer)?.pages.find((p) => p.file === file);
  const open = (drawer: string, file: string): void => {
    setAt({ drawer, file });
    // HTML 판이 있는 장은 틀이 직접 받는다.
    if (!pageOf(drawer, file)?.html) bridge.send({ type: 'get_wiki', drawer, file });
  };

  // HTML 판 안에서 다른 장을 누르면 틀이 `{ wikiPage: '<장>' }` 을 보낸다. 지금 보이는 틀이 보낸 것만 듣는다.
  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      if (!at || !frame.current || event.source !== frame.current.contentWindow) return;
      const page = (event.data as { wikiPage?: unknown } | null)?.wikiPage;
      if (typeof page === 'string' && pageOf(at.drawer, page)) open(at.drawer, page);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at, wikis]);

  // 탭을 열 때마다 목록을 새로 받는다(세션이 그사이 고쳤을 수 있다). 보던 장도 다시 받는다.
  useEffect(() => {
    if (!connected) return;
    bridge.send({ type: 'list_wikis' });
    if (at && !pageOf(at.drawer, at.file)?.html) bridge.send({ type: 'get_wiki', drawer: at.drawer, file: at.file });
    // 붙었을 때 한 번만.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);

  // 고르지 않았으면 첫 위키의 첫 장을 연다.
  const first = wikis[0];
  useEffect(() => {
    if (!at && first && connected) open(first.drawer, first.pages[0].file);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first?.drawer, connected]);

  const shown = at && doc && doc.drawer === at.drawer && doc.file === at.file ? doc : null;
  const htmlPage = at ? pageOf(at.drawer, at.file) : undefined;
  const theme = document.body.classList.contains('night') ? 'dark' : 'light';
  // 글 속의 다른 장 링크를 누르면 그 장으로 간다.
  const follow = (event: MouseEvent<HTMLDivElement>): void => {
    if (!at || !(event.target instanceof Element)) return;
    const page = event.target.closest<HTMLElement>('[data-page]')?.dataset.page;
    const wiki = wikis.find((w) => w.drawer === at.drawer);
    if (page && wiki?.pages.some((p) => p.file === page)) {
      open(at.drawer, page);
      event.currentTarget.scrollTop = 0;
    }
  };

  return (
    <div className="sheet-body">
      <div className="sheet-head">
        <h2>노트</h2>
        {switcher}
        <span className="grow" />
      </div>
      {wikis.length === 0 ? (
        <div className="empty">{loaded ? '아직 위키가 없어요. 세션에게 프로젝트 위키를 만들라고 시키면 여기에 생겨요.' : '불러오는 중'}</div>
      ) : (
        <div className="manuals">
          <nav className="manual-list">
            {wikis.map((wiki) => (
              <div className="wiki-group" key={wiki.drawer}>
                {wiki.pages.map((page, i) => (
                  <button
                    key={page.file}
                    type="button"
                    className={`manual-row ${i > 0 ? 'wiki-sub' : ''} ${at?.drawer === wiki.drawer && at.file === page.file ? 'selected' : ''}`}
                    onClick={() => open(wiki.drawer, page.file)}
                  >
                    <span className="manual-name">{page.title}</span>
                  </button>
                ))}
              </div>
            ))}
          </nav>
          {at && htmlPage?.html ? (
            <iframe
              ref={frame}
              key={`${at.drawer}/${at.file}`}
              className="wiki-frame"
              title={htmlPage.title}
              src={`${BASE}/wiki-files/${at.drawer}/${encodeURIComponent(at.file)}.html?v=${htmlPage.modified_ms}&theme=${theme}`}
              sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
            />
          ) : (
            <div className="mread wiki-read" onClick={follow}>
              {shown ? <Markdown text={withPictures(shown.text, shown.drawer)} /> : <p className="empty">불러오는 중</p>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
