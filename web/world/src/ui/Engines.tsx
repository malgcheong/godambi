// 설정 화면: 방(room-choice.ts), AI 연결, 새 세션(승인 방식), 캐릭터(Decor.tsx), 시키기 연출(RouteStage.tsx), 다른 기기에서 쓰기(원격 접속·서버 목록은 Remote.tsx).
// AI 연결: 구성원을 돌릴 수 있는 AI 도구(Claude Code, Codex)가
// 데몬이 도는 컴퓨터에 깔려 있고 로그인돼 있는지 본다.
//
// 「설치」·「로그인」 버튼은 데몬이 정해진 명령만 돌린다(connect_job.rs). 로그인 주소는 아무 기기에서나 열 수 있고,
// Codex 는 거기에 일회용 코드를 넣고, Claude 는 받은 코드를 여기 붙여 넣는다.

import { Button } from '@astryxdesign/core/Button';
import { IconButton } from '@astryxdesign/core/IconButton';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { Switch } from '@astryxdesign/core/Switch';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { bridge } from '../bridge';
import { ROOMS, switchRoom, type RoomName } from '../room-choice';
import { AvatarSettings, useAnimalReady } from './Decor';
import { Icon } from './Icon';
import { IN_APP, PhoneSection, RemoteSection, ServerListSection } from './Remote';
import { previewStage, reducedMotion, setStageEnabled, stageEnabled } from './RouteStage';
import { useStore, type EngineInfo, type EngineJob } from './state';

type Tone = 'ok' | 'warn' | 'off';

// 도구마다 로고(public/brands, 출처는 거기 README). Codex 는 OpenAI 로고.
const LOGO: Record<string, string> = { claude: 'brands/claude.svg', codex: 'brands/openai.svg' };

// small: 고르기 목록·대화창 머리·세션 카드에 붙이는 작은 것.
export function EngineLogo({ id, small = false }: { id: string; small?: boolean }) {
  const src = LOGO[id];
  if (!src) return null;
  return (
    <span className={`engine-logo ${small ? 'small' : ''}`} aria-hidden="true">
      <img src={src} alt="" />
    </span>
  );
}

function stateOf(engine: EngineInfo): { tone: Tone; label: string } {
  if (!engine.path) return { tone: 'off', label: '깔려 있지 않아요' };
  if (!engine.supported) return { tone: 'off', label: '깔려 있음' };
  if (engine.logged_in === true) return { tone: 'ok', label: engine.login_method ? `연결됨 · ${engine.login_method}` : '연결됨' };
  if (engine.logged_in === false) return { tone: 'warn', label: '로그인이 필요해요' };
  return { tone: 'warn', label: '로그인했는지 알 수 없어요' };
}

function Command({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = (): void => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => undefined);
  };
  return (
    <span className="engine-cmd">
      <code>{text}</code>
      <button type="button" className="engine-copy" onClick={copy}>
        {copied ? '복사함' : '복사'}
      </button>
    </span>
  );
}

function lastLine(log: string): string {
  const lines = log.split('\n').map((l) => l.replace(/^Paste code here if prompted >\s*/, '').trim()).filter(Boolean);
  return lines[lines.length - 1] ?? '';
}

export function JobPanel({ job }: { job: EngineJob }) {
  const [code, setCode] = useState('');
  const running = job.state === 'running';
  const send = (): void => {
    const text = code.trim();
    if (!text) return;
    bridge.send({ type: 'engine_login_code', engine: job.engine, code: text });
    setCode('');
  };
  const title = job.action === 'install' ? '깔기' : '로그인';
  const status = running ? `${title} 하는 중` : job.state === 'done' ? `${title} 끝` : job.state === 'cancelled' ? '그만뒀어요' : `${title} 실패`;
  return (
    <div className={`engine-job ${job.state}`}>
      <div className="engine-job-head">
        <strong>{status}</strong>
        <span className="grow" />
        {running && (
          <Button label="그만" variant="ghost" size="sm" onClick={() => bridge.send({ type: 'engine_action', engine: job.engine, action: 'cancel' })} />
        )}
      </div>
      {job.message && <div className="dim engine-job-msg">{job.message}</div>}
      {/* 코드를 넘긴 뒤 도구가 낸 마지막 말(틀린 코드면 이유가 나온다). */}
      {running && job.message && lastLine(job.log) && <div className="engine-job-last">{lastLine(job.log)}</div>}
      {running && job.action === 'login' && job.url && (
        <div className="engine-step">
          <span>1. 아래 주소를 아무 기기(휴대폰도 돼요)에서 열고 로그인해 주세요.</span>
          <a className="engine-link" href={job.url} target="_blank" rel="noreferrer">
            {job.url}
          </a>
          {job.user_code && (
            <>
              <span>2. 그 페이지에 이 일회용 코드를 넣어 주세요. 다 되면 여기가 저절로 바뀌어요.</span>
              <Command text={job.user_code} />
            </>
          )}
          {job.wants_code && (
            <>
              <span>2. 로그인이 끝나면 나오는 코드를 통째로(가운데 # 까지) 복사해 여기에 붙여 넣어 주세요.</span>
              <span className="engine-cmd">
                <input
                  className="engine-code"
                  value={code}
                  placeholder="인증 코드"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setCode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') send();
                  }}
                />
                <Button label="보내기" variant="primary" size="sm" isDisabled={!code.trim()} onClick={send} />
              </span>
            </>
          )}
        </div>
      )}
      {job.log.trim() && (
        <details className="engine-log" open={job.state === 'failed'}>
          <summary className="dim">{job.command}</summary>
          <pre>{job.log}</pre>
        </details>
      )}
    </div>
  );
}

function EngineCard({ engine, job }: { engine: EngineInfo; job: EngineJob | undefined }) {
  const { tone, label } = stateOf(engine);
  const running = job?.state === 'running';
  const act = (action: 'install' | 'login'): void => bridge.send({ type: 'engine_action', engine: engine.id, action });
  return (
    <section className={`engine-card ${tone}`}>
      <div className="engine-top">
        <EngineLogo id={engine.id} />
        <h3>{engine.name}</h3>
        <span className="dim">{engine.vendor}</span>
        <span className="grow" />
        {!engine.supported && <span className="engine-soon">구성원으로는 아직 못 써요</span>}
      </div>
      <div className={`engine-state ${tone}`}>
        <i aria-hidden="true" />
        {label}
      </div>
      {engine.version && (
        <div className="dim">
          버전 {engine.version}
          {engine.outdated && engine.latest && ` · 최신은 ${engine.latest}`}
        </div>
      )}
      {engine.supported && engine.outdated && !running && (
        // 옛 버전은 새 모델을 몰라 모델 목록이 옛것으로 나오고, 새 설정 값을 못 읽어 멈추기도 한다.
        <div className="engine-step">
          <span>옛 버전이에요. 새 모델이 안 보이거나 설정을 못 읽어 멈출 수 있어요.</span>
          <div className="engine-actions">
            <Button label="업데이트" variant="primary" size="sm" onClick={() => act('install')} />
            <span className="dim">{engine.path}</span>
          </div>
        </div>
      )}
      {engine.supported && !running && (
        <div className="engine-actions">
          {!engine.path ? (
            <Button label="설치" variant="primary" size="sm" onClick={() => act('install')} />
          ) : (
            <Button
              label={engine.logged_in === true ? '다시 로그인' : '로그인'}
              variant={engine.logged_in === true ? 'ghost' : 'primary'}
              size="sm"
              onClick={() => act('login')}
            />
          )}
          <span className="dim">{!engine.path ? engine.install : engine.login}</span>
        </div>
      )}
      {!engine.supported && !engine.path && (
        <div className="engine-step">
          <span>데몬이 도는 컴퓨터의 터미널에서 깔 수 있어요.</span>
          <Command text={engine.install} />
        </div>
      )}
      {job && <JobPanel job={job} />}
      {engine.problem && <div className="engine-problem">{engine.problem}</div>}
    </section>
  );
}

// 설정의 한 구역: 제목, 한 줄 설명, 오른쪽 단추.
function Section({ id, title, note, action, children }: { id: string; title: string; note: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="set-section" id={`set-${id}`} aria-labelledby={`set-${id}-title`}>
      <header className="set-head">
        <div className="set-head-text">
          <h3 id={`set-${id}-title`}>{title}</h3>
          <span className="dim">{note}</span>
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}

// 새 세션을 맡길 수 있는 AI 제공업체.
const PROVIDERS = [
  { value: 'claude', label: 'Claude (Anthropic)', icon: <EngineLogo id="claude" small /> },
  { value: 'codex', label: 'ChatGPT (OpenAI · Codex)', icon: <EngineLogo id="codex" small /> },
];

// 「시키기」 가 새로 만드는 세션의 제공업체·모델과 승인 방식. 데몬의 config.toml 에 저장돼 모든 기기에 같다.
function SessionSettings() {
  const settings = useStore((s) => s.settings);
  const connected = useStore((s) => s.connected);
  const models = useStore((s) => s.models);
  const engines = useStore((s) => s.engines);
  const engineModels = useStore((s) => s.engineModels);
  useEffect(() => {
    if (connected) bridge.send({ type: 'get_settings' });
  }, [connected]);
  // 옛 데몬은 도구·모델 값을 보내지 않는다. 그때는 모델 고르기를 숨긴다(데몬을 다시 켜면 보인다).
  const sessionEngine = settings?.session_engine;
  const sessionModel = settings?.session_model ?? null;
  // Codex 를 고르면 그 계정으로 쓸 수 있는 모델 목록을 받아 온다(데몬이 한 번 받으면 기억한다).
  const codexList = engineModels.codex;
  useEffect(() => {
    if (connected && sessionEngine === 'codex' && !codexList) bridge.send({ type: 'list_engine_models', engine: 'codex' });
  }, [connected, sessionEngine, codexList]);
  if (settings === null) return <div className="empty">불러오는 중</div>;

  const list = sessionEngine === 'codex' ? (codexList?.models ?? []) : models;
  const labelOf = (id: string | null): string | null => (id ? (list.find((option) => option.id === id)?.label ?? id) : null);
  const modelOptions = [
    // Codex 는 모델을 비워 두면 그 계정의 기본 모델을 쓴다. Claude 는 비우면 데몬이 정한 세션 모델이라 따로 두지 않는다.
    ...(sessionEngine === 'codex' ? [{ value: '', label: codexList?.default_model ? `기본 모델 (${labelOf(codexList.default_model)})` : '기본 모델' }] : []),
    ...list.map((option) => ({ value: option.id, label: option.label })),
  ];
  const current = sessionModel ?? '';
  // 설정 파일에 목록에 없는 값이 적혀 있으면 그대로 보여 준다.
  if (!modelOptions.some((option) => option.value === current)) modelOptions.push({ value: current, label: current });

  const engine = engines?.find((info) => info.id === sessionEngine);
  const engineName = sessionEngine === 'codex' ? 'Codex' : 'Claude Code';
  const notReady = engine !== undefined && (!engine.path || engine.logged_in === false);
  const hint = notReady
    ? `${engineName} 가 ${engine?.path ? '로그인돼 있지 않아요' : '깔려 있지 않아요'}. 위 「AI 연결」 에서 먼저 연결해 주세요.`
    : sessionEngine === 'codex' && !codexList
      ? 'ChatGPT 계정으로 쓸 수 있는 모델을 Codex 에 묻는 중이에요.'
      : sessionEngine === 'codex' && codexList?.problem
        ? `모델 목록을 받지 못했어요: ${codexList.problem}`
        : '일하는 세션에서 갈라져 나오는 세션은 원래 세션의 제공업체·모델을 따라요.';
  return (
    <div className="session-set">
      {sessionEngine && (
        <>
          <Selector
            label="AI 제공업체"
            value={sessionEngine}
            isDisabled={!connected}
            options={[
              ...PROVIDERS,
              ...(PROVIDERS.some((p) => p.value === sessionEngine) ? [] : [{ value: sessionEngine, label: sessionEngine, icon: <EngineLogo id={sessionEngine} small /> }]),
            ]}
            // 제공업체마다 모델 이름이 달라서, 바꾸면 그 업체의 기본 모델로 돌린다.
            onChange={(value) => {
              if (value !== sessionEngine) bridge.send({ type: 'set_session_model', engine: value, model: null });
            }}
          />
          <Selector
            label="모델"
            value={current}
            isDisabled={!connected}
            options={modelOptions}
            onChange={(value) => {
              if (value !== current) bridge.send({ type: 'set_session_model', engine: sessionEngine, model: value === '' ? null : value });
            }}
          />
          <span className="dim">{hint}</span>
        </>
      )}
      <Selector
        label="새 세션 승인"
        value={settings.session_approval}
        isDisabled={!connected}
        options={[
          { value: 'ask', label: '화면에서 물어보기' },
          { value: 'auto', label: '묻지 않고 허용 (위험)' },
        ]}
        onChange={(value) => {
          if (value !== settings.session_approval) bridge.send({ type: 'set_session_approval', approval: value });
        }}
      />
      <span className="dim">
        {settings.session_approval === 'auto'
          ? '새 세션이 셸 명령·파일 고치기를 확인 없이 바로 해요. 무엇을 했는지는 대화의 툴 카드에 남아요.'
          : '새 세션이 셸 명령·파일 고치기 전에 화면에 승인 창을 띄우고 답을 기다려요. 읽기만 하는 명령은 묻지 않아요.'}
      </span>
    </div>
  );
}

// macOS 시스템 설정의 「전체 디스크 접근 권한」 화면을 데몬 컴퓨터에 연다. 권한은 앱이 대신 켤 수 없다.
export function openDiskAccessSettings(): void {
  bridge.send({ type: 'open_disk_access_settings' });
}

// 데몬의 「전체 디스크 접근 권한」. 없으면 세션이 바탕화면·사진·보관함 같은 폴더에서 막히거나,
// 화면 밖에 뜬 권한 창을 기다리며 멈춘다(사용자 제보 11-29). 켜고 돌아오면 다시 확인한다.
function DiskAccessSettings() {
  const settings = useStore((s) => s.settings);
  const connected = useStore((s) => s.connected);
  useEffect(() => {
    const recheck = (): void => {
      if (connected) bridge.send({ type: 'get_settings' });
    };
    window.addEventListener('focus', recheck);
    return () => window.removeEventListener('focus', recheck);
  }, [connected]);
  const on = settings?.disk_access === true;
  return (
    <div className="disk-set">
      <div className={`disk-state ${on ? 'ok' : 'warn'}`}>
        <span className="disk-dot" aria-hidden="true" />
        {on ? '켜져 있어요. 세션이 보호 폴더도 읽을 수 있어요.' : '꺼져 있어요. 세션이 바탕화면·사진 같은 폴더에서 막히거나 권한 창을 기다리며 멈출 수 있어요.'}
      </div>
      {!on && (
        <>
          <Button label="시스템 설정 열기" size="sm" variant="secondary" isDisabled={!connected} onClick={openDiskAccessSettings} />
          <span className="dim">
            데몬 컴퓨터에 「전체 디스크 접근 권한」 화면이 열려요. ＋ 를 눌러 아래 파일을 더하고 켜 주세요(파일 고르기 창에서 ⌘⇧G 로 경로를 붙여 넣어요).
            켠 뒤에는 데몬을 다시 켜야 적용될 수 있어요.
          </span>
          {settings?.daemon_exe && <Command text={settings.daemon_exe} />}
        </>
      )}
    </div>
  );
}

// 「시키기」 연출 켜기·끄기(이 기기에만 저장)와 미리 보기.
function StageSettings() {
  const [on, setOn] = useState(stageEnabled);
  const reduced = reducedMotion();
  return (
    <div className="stage-set">
      <Switch
        size="sm"
        label="시키기 연출 보기"
        value={on && !reduced}
        isDisabled={reduced}
        onChange={(value) => {
          setStageEnabled(value);
          setOn(value);
        }}
      />
      <Button label="미리 보기" size="sm" variant="secondary" onClick={previewStage} />
      {reduced && <span className="dim">이 기기의 「동작 줄이기」 가 켜져 있어 연출을 띄우지 않아요.</span>}
    </div>
  );
}

// 어느 방을 볼지. 원래 체육관 화면 위 줄에 있던 것을 여기로 옮겼다(2026-11-27, 위 줄을 줄이려고).
// 고르면 페이지를 새로 열지 않고 방만 바꾼다. 사무실(`?layout=office`)처럼 목록에 없는 방이면 아무 칸도 골라져 있지 않다.
function RoomSettings() {
  const [current, setCurrent] = useState<RoomName | null>(null);
  useEffect(() => bridge.room.on(setCurrent, true), []);
  return (
    <SegmentedControl label="방" value={current ?? ''} onChange={(next) => next !== current && switchRoom(next as RoomName)}>
      {ROOMS.map(([name, label]) => (
        <SegmentedControlItem key={name} value={name} label={label} />
      ))}
    </SegmentedControl>
  );
}

export function SettingsView() {
  const engines = useStore((s) => s.engines);
  const jobs = useStore((s) => s.engineJobs);
  const connected = useStore((s) => s.connected);
  const [checking, setChecking] = useState(false);
  const animalReady = useAnimalReady();
  const scroll = useRef<HTMLDivElement>(null);

  const check = (): void => {
    setChecking(true);
    bridge.send({ type: 'list_engines' });
  };
  useEffect(() => {
    if (connected) check();
  }, [connected]);
  useEffect(() => setChecking(false), [engines]);

  // macOS 데몬만 디스크 권한 구역을 보인다(옛 데몬·다른 OS 는 값이 없다).
  const diskKnown = useStore((s) => typeof s.settings?.disk_access === 'boolean');
  const sections: Array<[string, string]> = [['room', '방'], ['ai', 'AI 연결'], ['session', '새 세션'], ...(diskKnown ? [['disk', '디스크 권한'] as [string, string]] : []), ...(animalReady ? [['avatar', '캐릭터'] as [string, string]] : []), ['stage', '시키기 연출'], ['remote', '다른 기기']];
  const jump = (id: string): void => scroll.current?.querySelector(`#set-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  return (
    <div className="sheet-body settings-view">
      <div className="sheet-head set-top">
        <h2>설정</h2>
        <nav className="set-nav" aria-label="설정 구역">
          {sections.map(([id, label]) => (
            <button key={id} type="button" onClick={() => jump(id)}>
              {label}
            </button>
          ))}
        </nav>
      </div>
      <div className="set-scroll" ref={scroll}>
        <div className="set-col">
          <Section id="room" title="방" note="체육관 화면에 어느 방을 띄울지 골라요. 이 기기에만 저장돼요.">
            <RoomSettings />
          </Section>
          <Section
            id="ai"
            title="AI 연결"
            note="구성원을 돌릴 AI 도구를 데몬이 도는 컴퓨터에 깔고 로그인해요. 터미널은 필요 없어요."
            action={
              <IconButton
                label={checking ? '확인하는 중' : '다시 확인'}
                tooltip={checking ? '확인하는 중' : '다시 확인'}
                size="sm"
                variant="ghost"
                icon={<span className={checking ? 'set-refresh on' : 'set-refresh'}><Icon name="refresh" size={17} /></span>}
                isDisabled={checking || !connected}
                onClick={check}
              />
            }
          >
            {engines === null ? (
              <div className="empty">확인하는 중</div>
            ) : (
              <div className="engine-list">
                {engines.map((engine) => (
                  <EngineCard key={engine.id} engine={engine} job={jobs[engine.id]} />
                ))}
              </div>
            )}
          </Section>
          <Section
            id="session"
            title="새 세션"
            note="「시키기」 로 새로 생기는 세션이 쓸 모델과, 일하기 전에 물어볼지 정해요. 이미 있는 구성원은 구성원 고치기에서 각자 정해요."
          >
            <SessionSettings />
          </Section>
          {diskKnown && (
            <Section id="disk" title="디스크 권한" note="macOS 가 바탕화면·문서·사진 같은 폴더를 지켜요. 세션이 이 폴더들을 읽으려면 데몬에 권한을 줘야 해요.">
              <DiskAccessSettings />
            </Section>
          )}
          {animalReady && (
            <Section id="avatar" title="캐릭터" note="방에 보이는 구성원의 모습을 골라요.">
              <AvatarSettings />
            </Section>
          )}
          <Section id="stage" title="시키기 연출" note={`시킬 때 배달꾼이 방에 들어와 맞는 세션을 골라 일을 건네줘요. 세션을 직접 고르면 오지 않아요. 이 기기에만 저장돼요.`}>
            <StageSettings />
          </Section>
          <Section id="remote" title="다른 기기에서 쓰기" note="휴대폰이나 다른 컴퓨터에서 이 고담비를 열고, 여러 컴퓨터의 고담비를 오가요.">
            <div className="engine-list">
              <RemoteSection />
              <PhoneSection />
              {!IN_APP && <ServerListSection />}
            </div>
          </Section>
        </div>
      </div>
    </div>
  );
}
