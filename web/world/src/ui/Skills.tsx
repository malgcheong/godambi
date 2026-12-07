// 파일에서 읽는 스킬 목록. 캐시 파일이 있다는 이유로 활성화됐다고 표시하지 않는다.
// 고담비가 띄운 세션이 기본으로 읽는 스킬에는 엔진 이름을 붙인다(데몬이 폴더 규칙으로 알려 준다).
import { Button } from '@astryxdesign/core/Button';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useEffect, useState, type ReactNode } from 'react';
import { bridge } from '../bridge';
import { Markdown } from './Markdown';
import { useStore, type SkillInfo } from './state';

const ENGINE_NAME: Record<string, string> = { claude: 'Claude', codex: 'Codex' };
const engines = (used: string[] | undefined): string => (used ?? []).map((e) => ENGINE_NAME[e] ?? e).join(' · ');

// 쓰임이 붙어 오면 목록 대신 도구 벽으로 그린다: 써 본 것은 벽에, 안 쓴 것은 선반과 창고에.
type Skill = SkillInfo;
const DAY = 86_400_000;
const isPlugin = (s: Skill): boolean => s.locations.length > 0 && s.locations.every((l) => l.source.includes('플러그인 파일'));
const sources = (s: Skill): string => [...new Set(s.locations.map((l) => l.source))].join(' · ');
const lastUsed = (ms: number): string => {
  const days = Math.floor((Date.now() - ms) / DAY);
  if (days < 1) return '오늘';
  if (days < 30) return `${days}일 전`;
  const d = new Date(ms);
  return `${d.getMonth() + 1}월 ${d.getDate()}일`;
};

export function Skills({ switcher }: { switcher: ReactNode }) {
  const skills = useStore((s) => s.skills);
  const loaded = useStore((s) => s.skillsLoaded);
  const warnings = useStore((s) => s.skillWarnings);
  const doc = useStore((s) => s.skillDoc);
  const connected = useStore((s) => s.connected);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(true);
  const [timedOut, setTimedOut] = useState(false);
  const [docTimedOut, setDocTimedOut] = useState(false);
  const [raw, setRaw] = useState(false);
  // 고담비 세션이 기본으로 읽는 것만 보기.
  const [usedOnly, setUsedOnly] = useState(false);
  // 옛 데몬은 읽는 엔진을 보내지 않는다. 그때는 표시와 거르기를 숨긴다.
  const marked = skills.some((s) => s.used_by !== undefined);
  const usedCount = skills.filter((s) => s.used_by?.length).length;
  const selected = skills.find((s) => s.id === picked);
  const shown = doc?.id === picked ? doc.text : null;
  const needle = query.trim().toLocaleLowerCase();
  const rows = skills
    .filter((s) => (!usedOnly || !marked || s.used_by?.length) && `${s.name} ${s.description} ${engines(s.used_by)} ${s.locations.map((l) => `${l.source} ${l.path}`).join(' ')}`.toLocaleLowerCase().includes(needle))
    // 기본으로 읽는 것을 위로. 그 안에서는 데몬이 준 이름 순서 그대로.
    .map((s, i) => ({ s, i }))
    .sort((a, b) => Number(Boolean(b.s.used_by?.length)) - Number(Boolean(a.s.used_by?.length)) || a.i - b.i)
    .map(({ s }) => s);

  // 쓰임을 센 데몬이면 도구 벽. 세기 전이거나 옛 데몬이면 아래 목록 그대로.
  const counted = skills.some((s) => s.usage !== undefined);
  const [storeOpen, setStoreOpen] = useState(false);
  const hung = rows.filter((s) => s.usage?.sessions).sort((a, b) => (b.usage?.sessions ?? 0) - (a.usage?.sessions ?? 0) || (b.usage?.last_ms ?? 0) - (a.usage?.last_ms ?? 0));
  const shelf = rows.filter((s) => !s.usage?.sessions && !isPlugin(s));
  const store = rows.filter((s) => !s.usage?.sessions && isPlugin(s));
  const most = Math.max(1, ...hung.map((s) => s.usage?.sessions ?? 0));
  const twins = new Set(hung.map((s) => s.name).filter((n, i, all) => all.indexOf(n) !== i));
  const total = hung.length + shelf.length + store.length;

  const refresh = (): void => {
    setRefreshing(true);
    setTimedOut(false);
    bridge.send({ type: 'list_skills' });
  };
  useEffect(() => { if (connected) refresh(); }, [connected]);
  useEffect(() => { if (loaded) setRefreshing(false); }, [skills, warnings, loaded]);
  useEffect(() => {
    if (!refreshing || !connected) return;
    const timer = window.setTimeout(() => { setTimedOut(true); setRefreshing(false); }, 12000);
    return () => window.clearTimeout(timer);
  }, [refreshing, connected]);
  useEffect(() => {
    setDocTimedOut(false);
    if (!picked || shown !== null || !connected) return;
    const timer = window.setTimeout(() => setDocTimedOut(true), 12000);
    return () => window.clearTimeout(timer);
  }, [picked, shown, connected]);
  const open = (id: string): void => {
    setPicked(id);
    setRaw(false);
    setDocTimedOut(false);
    bridge.send({ type: 'get_skill', id });
  };

  const detail = <section className="manual-edit skills-detail" aria-label="스킬 내용">
        {!picked ? <p className="empty">목록에서 스킬을 선택하면 사용 조건과 지침을 볼 수 있어요.</p> : !selected ? <p className="empty">이 스킬은 목록에서 사라졌어요. 다른 스킬을 선택해 주세요.</p> : <>
          {counted && <div><Button label="목록으로 돌아가기" size="sm" onClick={() => setPicked(null)} /></div>}
          <div className="memory-meta"><b>{selected.name}</b><p>{selected.description}</p></div>
          {selected.usage && <p className="peg-used-line">{selected.usage.sessions
            ? <><b>세션 {selected.usage.sessions}곳</b>에서 썼어요. 최근 30일에는 {selected.usage.recent}곳, 마지막은 {lastUsed(selected.usage.last_ms)} {ENGINE_NAME[selected.usage.last_engine] ?? selected.usage.last_engine}{selected.usage.last_cwd ? <> · <span className="dim">{selected.usage.last_cwd}</span></> : null}</>
            : <span className="dim">아직 어느 세션도 쓰지 않았어요.</span>}</p>}
          {marked && <p className={selected.used_by?.length ? 'skill-used-line' : 'dim'}>{selected.used_by?.length ? <><span className="skill-used">고담비 기본</span>고담비가 시작한 {engines(selected.used_by)} 세션이 기본으로 읽어요.</> : '파일만 있고, 고담비가 시작한 세션은 기본으로 읽지 않아요.'}</p>}
          <details className="skill-locations"><summary>파일 위치 {selected.locations.length}곳</summary>
            {selected.locations.map((l) => <p key={`${l.source}/${l.path}`}><b>{l.source}</b><br /><span>{l.path}</span></p>)}
          </details>
          <div><Button label={raw ? '읽기 편하게 보기' : '원문 보기'} size="sm" onClick={() => setRaw(!raw)} /></div>
          {shown === null ? <p role={docTimedOut ? 'alert' : 'status'}>{!connected ? '연결되면 스킬을 다시 선택해 주세요.' : docTimedOut ? '본문을 받지 못했어요. 목록을 새로고침하고 스킬을 선택해 주세요.' : '본문을 읽고 있어요.'}</p> : <div className="manual-preview">{raw ? <pre className="skill-raw">{shown}</pre> : <Markdown text={shown.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '')} />}</div>}
        </>}
      </section>;

  return <div className="sheet-body skills-sheet">
    <div className="sheet-head">
      <h2>노트</h2>{switcher}
      <span className="dim">스킬은 세션이 필요할 때 읽는 작업 지침과 도구예요.</span>
      <span className="grow" />
      <Button label="새로고침" size="sm" isDisabled={!connected || refreshing} onClick={refresh} />
    </div>
    <div className="skills-toolbar">
      <TextInput label="스킬 찾기" placeholder="이름, 설명, 위치로 찾아요" value={query} width="100%" onChange={setQuery} />
      <span className="dim" role="status">{refreshing ? '목록을 읽고 있어요' : loaded ? `${skills.length}개 중 ${rows.length}개 표시` : '목록을 기다리고 있어요'}</span>
      {marked && <button type="button" className={`skill-filter ${usedOnly ? 'on' : ''}`} aria-pressed={usedOnly} onClick={() => setUsedOnly(!usedOnly)}>고담비 기본만 <span>{usedCount}</span></button>}
      <p className="dim">찾은 스킬 파일 목록이에요. 같은 파일로 연결된 항목은 하나로 모았어요.{marked && ' 「고담비 기본」은 고담비가 시작한 세션이 따로 설정하지 않아도 읽는 스킬이고, 옆에 읽는 엔진을 적었어요. Claude 세션은 사용자 폴더와 플러그인의 스킬을 읽지 않아요(작업 폴더의 스킬과 Claude Code 내장 스킬만 써요).'}</p>
      {!connected && <p role="status">연결이 끊겼어요. 다시 연결되면 목록을 읽어요.</p>}
      {timedOut && <p role="alert">목록을 받지 못했어요. 고담비가 스킬 목록을 지원하는 버전인지 확인하고 새로고침해 주세요.</p>}
      {warnings.map((warning) => <p key={warning} role="status">{warning}</p>)}
    </div>
    {counted ? <div className={`peg-layout ${picked ? 'picked' : ''}`}>
      <div className="peg-scroll">
        {total > 0 && <div className="peg-sum" aria-label="스킬 쓰임 요약">
          <span className="peg-bar" aria-hidden="true">
            {hung.length > 0 && <i className="hung" style={{ flexGrow: hung.length }} />}
            {shelf.length > 0 && <i className="shelf" style={{ flexGrow: shelf.length }} />}
            {store.length > 0 && <i className="store" style={{ flexGrow: store.length }} />}
          </span>
          <span><b>{hung.length}</b> 사용함</span><span><b>{shelf.length}</b> 설치됨(미사용)</span><span><b>{store.length}</b> 플러그인 스킬</span>
        </div>}
        {hung.length > 0 && <section className="peg-board" aria-label="사용한 스킬">
          {hung.map((skill) => {
            const u = skill.usage!;
            const size = u.sessions >= 3 && u.sessions === most ? 'big' : u.sessions >= 3 ? 'mid' : '';
            return <button type="button" key={skill.id} className={`peg ${size} ${u.recent ? '' : 'rest'} ${picked === skill.id ? 'on' : ''}`} aria-pressed={picked === skill.id} onClick={() => open(skill.id)}>
              <span className="peg-name">{skill.name}</span>
              {size && skill.description && <span className="peg-desc">{skill.description}</span>}
              <span className="peg-count"><b>{u.sessions}</b>곳에서 씀</span>
              <span className="peg-pips" aria-hidden="true">{Array.from({ length: Math.min(u.sessions, 12) }, (_, i) => <i key={i} className={i < u.recent ? 'hot' : ''} />)}</span>
              <span className="peg-foot">{u.recent ? lastUsed(u.last_ms) : `${lastUsed(u.last_ms)}부터 쉼`} · {ENGINE_NAME[u.last_engine] ?? u.last_engine}{twins.has(skill.name) ? ` · ${sources(skill)}` : ''}</span>
            </button>;
          })}
        </section>}
        {hung.length > 0 && <p className="peg-legend dim"><span className="peg-pips" aria-hidden="true"><i className="hot" /></span>최근 30일에 쓴 세션 <span className="peg-pips" aria-hidden="true"><i /></span>그 전에 쓴 세션 · 점선 패는 30일 넘게 쉰 도구예요.</p>}
        {shelf.length > 0 && <section className="peg-shelf" aria-label="설치됨(미사용)">
          <h3>설치됨(미사용) <span>아직 사용하지 않은 스킬 {shelf.length}</span></h3>
          <div className="peg-chips">{shelf.map((skill) => <button type="button" key={skill.id} className={`peg-chip ${picked === skill.id ? 'on' : ''}`} aria-pressed={picked === skill.id} title={skill.description} onClick={() => open(skill.id)}>{skill.name}</button>)}</div>
        </section>}
        {store.length > 0 && <details className="peg-shelf store" open={storeOpen || Boolean(needle)} onToggle={(e) => setStoreOpen(e.currentTarget.open)}>
          <summary><b>플러그인 스킬</b> <span>플러그인에 포함된 파일 {store.length} · 켜져 있는지는 알 수 없어요</span></summary>
          <div className="peg-chips">{store.map((skill) => <button type="button" key={skill.id} className={`peg-chip ${picked === skill.id ? 'on' : ''}`} aria-pressed={picked === skill.id} title={skill.description} onClick={() => open(skill.id)}>{skill.name}</button>)}</div>
        </details>}
        {loaded && !total && <p className="lane-empty">{needle ? '맞는 스킬이 없어요. 다른 단어로 찾아보세요.' : '찾은 스킬이 없어요. 설치한 뒤 새로고침해 주세요.'}</p>}
      </div>
      {picked && detail}
    </div> : <div className="manuals skills-layout">
      <nav className="manual-list" aria-label="스킬 목록">
        {rows.map((skill) => <button type="button" key={skill.id} className={`manual-row ${picked === skill.id ? 'selected' : ''}`} aria-pressed={picked === skill.id} onClick={() => open(skill.id)}>
          <span className="manual-name">{skill.name}</span>
          <span className="manual-desc">{skill.description || '설명이 없는 스킬이에요.'}</span>
          <span className="manual-owner">{skill.used_by?.length ? <span className="skill-used">고담비 기본 · {engines(skill.used_by)}</span> : null}{[...new Set(skill.locations.map((l) => l.source))].join(' · ')}</span>
        </button>)}
        {loaded && !rows.length && <p className="lane-empty">{needle ? '맞는 스킬이 없어요. 다른 단어로 찾아보세요.' : '찾은 스킬이 없어요. 설치한 뒤 새로고침해 주세요.'}</p>}
      </nav>
      {detail}
    </div>}
  </div>;
}
