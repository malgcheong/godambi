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
import { useEffect, useState, type ReactNode } from 'react';
import { bridge } from '../bridge';
import { TIME_NAMES } from '../daylight';
import { ROOMS, ROOM_BUTTONS, TONE_NAMES, switchRoom, switchTone, toneName, type RoomName, type ToneName } from '../room-choice';
import { AvatarSettings, useAnimalReady } from './Decor';
import { Icon } from './Icon';
import { IN_APP, PhoneSection, RemoteSection, ServerListSection } from './Remote';
import { previewStage, reducedMotion, setStageEnabled, stageEnabled } from './RouteStage';
import { permCount, takeSettingsSection } from './macPerms';
import { startTour } from './Tour';
import { isLoopback } from '../servers';
import { LOCAL_ACCOUNT_NAME, useStore, type EngineInfo, type EngineJob, type MacPermission, type MacPermissions, type UpdateInfo } from './state';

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
  if (!engine.path) return { tone: 'off', label: '설치되어 있지 않아요' };
  if (!engine.supported) return { tone: 'off', label: '설치됨' };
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
  const account = job.engine === 'claude-account';
  const title = account ? '계정 등록' : job.action === 'install' ? '설치' : '로그인';
  const status = running ? `${title}하는 중` : job.state === 'done' ? `${title} 완료` : job.state === 'cancelled' ? '취소했어요' : `${title} 실패`;
  return (
    <div className={`engine-job ${job.state}`}>
      <div className="engine-job-head">
        <strong>{status}</strong>
        <span className="grow" />
        {running && (
          <Button label="취소" variant="ghost" size="sm" onClick={() => bridge.send({ type: 'engine_action', engine: job.engine, action: 'cancel' })} />
        )}
      </div>
      {job.message && <div className="dim engine-job-msg">{job.message}</div>}
      {/* 코드를 넘긴 뒤 도구가 낸 마지막 말(틀린 코드면 이유가 나온다). */}
      {running && job.message && lastLine(job.log) && <div className="engine-job-last">{lastLine(job.log)}</div>}
      {running && job.action === 'login' && job.url && (
        <div className="engine-step">
          <span>{account ? '1. 아래 주소를 열고 등록할 계정으로 로그인해 주세요. 브라우저에 다른 계정이 로그인돼 있으면 먼저 계정을 바꿔 주세요.' : '1. 아래 주소를 아무 기기(휴대폰도 돼요)에서 열고 로그인해 주세요.'}</span>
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

// Claude 계정 여럿을 등록해 두고 바꿔 쓴다. 맨 위는 이 컴퓨터의 로그인(위의 「로그인」 버튼으로 한 것)이다.
// 등록은 고담비가 `claude setup-token` 을 돌려 받은 1년짜리 토큰으로 한다(accounts.rs).
function ClaudeAccounts() {
  const connected = useStore((s) => s.connected);
  const data = useStore((s) => s.claudeAccounts);
  const job = useStore((s) => s.engineJobs['claude-account']);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  // 메일을 고치는 중인 계정과 그 입력 값.
  const [editing, setEditing] = useState<string | null>(null);
  const [editEmail, setEditEmail] = useState('');
  useEffect(() => {
    if (connected) bridge.send({ type: 'list_claude_accounts' });
  }, [connected]);
  if (!data) return null;
  const running = job?.state === 'running';
  const use = (id: string | null): void => bridge.send({ type: 'use_claude_account', id });
  const start = (): void => {
    const text = name.trim();
    if (!text) return;
    bridge.send({ type: 'add_claude_account', name: text, email: email.trim() || null });
    setAdding(false);
    setName('');
    setEmail('');
  };
  const saveEmail = (id: string): void => {
    bridge.send({ type: 'set_claude_account_email', id, email: editEmail.trim() || null });
    setEditing(null);
  };
  // 이 컴퓨터 로그인의 메일은 Claude 가 알려 준다. 등록한 계정의 메일은 토큰으로 알 수 없어 적어 둔 것을 보인다.
  const rows: Array<{ id: string | null; name: string; email: string | null }> = [
    { id: null, name: LOCAL_ACCOUNT_NAME, email: data.localEmail },
    ...data.accounts.map((a) => ({ id: a.id, name: a.name, email: a.email ?? null })),
  ];
  return (
    <div className="acct">
      <div className="acct-head">
        <strong>계정</strong>
      </div>
      <ul className="acct-list">
        {rows.map((row) => {
          const on = row.id === data.active;
          return (
            <li key={row.id ?? 'local'} className={on ? 'acct-row on' : 'acct-row'}>
              <i aria-hidden="true" />
              {/* 이름과 메일은 한 덩어리로 묶는다. 좁으면 메일이 이름 아래로 내려가고, 오른쪽 단추는 제자리에 남는다. */}
              <span className="acct-who">
              <span className="acct-name">{row.name}</span>
              {editing === row.id && row.id ? (
                <input
                  className="engine-code acct-email-input"
                  type="email"
                  value={editEmail}
                  placeholder="이 계정의 이메일"
                  maxLength={100}
                  autoFocus
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setEditEmail(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && row.id) saveEmail(row.id);
                    if (e.key === 'Escape') setEditing(null);
                  }}
                />
              ) : (
                row.email && <span className="acct-email dim">{row.email}</span>
              )}
              </span>
              {editing === row.id && row.id ? (
                <>
                  <Button label="저장" variant="ghost" size="sm" isDisabled={!connected} onClick={() => row.id && saveEmail(row.id)} />
                  <Button label="취소" variant="ghost" size="sm" onClick={() => setEditing(null)} />
                </>
              ) : removing === row.id && row.id ? (
                <>
                  <span className="dim">삭제할까요?</span>
                  <Button label="삭제" variant="ghost" size="sm" isDisabled={!connected} onClick={() => { bridge.send({ type: 'remove_claude_account', id: row.id }); setRemoving(null); }} />
                  <Button label="취소" variant="ghost" size="sm" onClick={() => setRemoving(null)} />
                </>
              ) : (
                <>
                  {on ? <span className="acct-now">사용 중</span> : <Button label="이 계정 쓰기" variant="ghost" size="sm" isDisabled={!connected} onClick={() => use(row.id)} />}
                  {row.id && (
                    <IconButton
                      label={row.email ? '이메일 고치기' : '이메일 적기'}
                      tooltip={row.email ? '이메일 고치기' : '이메일 적기'}
                      size="sm"
                      variant="ghost"
                      icon={<Icon name="edit" size={15} />}
                      onClick={() => { setEditing(row.id); setEditEmail(row.email ?? ''); setRemoving(null); }}
                    />
                  )}
                  {row.id && !on && <IconButton label="삭제" tooltip="삭제" size="sm" variant="ghost" icon={<Icon name="trash" size={15} />} onClick={() => { setRemoving(row.id); setEditing(null); }} />}
                </>
              )}
            </li>
          );
        })}
      </ul>
      {!running &&
        (adding ? (
          <div className="acct-add">
            <input
              className="engine-code"
              value={name}
              placeholder="계정 이름 (예: 회사, 개인 2)"
              maxLength={30}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) start();
              }}
            />
            <input
              className="engine-code"
              type="email"
              value={email}
              placeholder="이메일 (선택)"
              maxLength={100}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setEmail(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) start();
              }}
            />
            <Button label="로그인 시작" variant="primary" size="sm" isDisabled={!name.trim() || !connected} onClick={start} />
            <Button label="취소" variant="ghost" size="sm" onClick={() => setAdding(false)} />
          </div>
        ) : (
          <div className="engine-actions">
            <Button label="계정 추가" variant="ghost" size="sm" isDisabled={!connected} onClick={() => setAdding(true)} />
          </div>
        ))}
      {job && job.state !== 'done' && <JobPanel job={job} />}
    </div>
  );
}

// "2.1.330 (Claude Code)", "codex-cli 0.162.1" 에서 숫자만 보인다.
function versionNumber(version: string): string {
  return version.match(/\d+(\.\d+)+/)?.[0] ?? version;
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
        {!engine.supported && <span className="engine-soon">세션에는 아직 쓸 수 없어요</span>}
      </div>
      <div className={`engine-state ${tone}`}>
        <i aria-hidden="true" />
        {label}
      </div>
      {engine.version && (
        <div className="dim">
          버전 {versionNumber(engine.version)}
          {engine.outdated && engine.latest && ` · 최신 ${engine.latest}`}
        </div>
      )}
      {engine.supported && !running && (
        <div className="engine-actions">
          {!engine.path ? (
            <Button label="설치" variant="primary" size="sm" onClick={() => act('install')} />
          ) : (
            <>
              {/* 옛 버전은 새 모델을 몰라 모델 목록이 옛것으로 나오고, 새 설정 값을 못 읽어 멈추기도 한다. */}
              {engine.outdated && <Button label="업데이트" variant="primary" size="sm" onClick={() => act('install')} />}
              <Button
                label={engine.logged_in === true ? '다시 로그인' : '로그인'}
                variant={engine.logged_in === true ? 'ghost' : 'primary'}
                size="sm"
                onClick={() => act('login')}
              />
            </>
          )}
        </div>
      )}
      {!engine.supported && !engine.path && (
        <div className="engine-step">
          <span>고담비가 실행 중인 컴퓨터의 터미널에서 설치할 수 있어요.</span>
          <Command text={engine.install} />
        </div>
      )}
      {job && <JobPanel job={job} />}
      {engine.id === 'claude' && engine.path && <ClaudeAccounts />}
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
    ? `${engineName}가 ${engine?.path ? '로그인돼 있지 않아요' : '설치되어 있지 않아요'}. 위 「AI 연결」에서 먼저 연결해 주세요.`
    : sessionEngine === 'codex' && !codexList
      ? 'ChatGPT 계정으로 쓸 수 있는 모델을 Codex에 묻는 중이에요.'
      : sessionEngine === 'codex' && codexList?.problem
        ? `모델 목록을 받지 못했어요: ${codexList.problem}`
        : '';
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
          {hint && <span className="dim">{hint}</span>}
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
      {settings.session_approval === 'auto' && <span className="dim">셸 명령·파일 수정을 확인 없이 실행해요.</span>}
    </div>
  );
}

// macOS 시스템 설정의 「전체 디스크 접근 권한」 화면을 데몬 컴퓨터에 연다. 권한은 앱이 대신 켤 수 없다.
export function openDiskAccessSettings(): void {
  bridge.send({ type: 'open_disk_access_settings' });
}

// 맥 권한: 세션(에이전트)이 일하다 macOS 권한 창에 막히지 않게 처음에 몰아서 받는다(2026-12-05).
// 권한은 앱이 스스로 켤 수 없다. 데몬이 허용 창을 띄우거나 시스템 설정의 그 칸을 열고, 스위치는 사람이 켠다.
// 켜고 이 창으로 돌아오면 다시 확인한다.
const PERM_ROWS: Array<{ id: MacPermission; title: string; why: string }> = [
  { id: 'folders', title: '문서·데스크탑·다운로드 폴더', why: '파일 읽기·수정' },
  { id: 'full_disk', title: '전체 디스크 접근', why: '사진·메일 등 보호된 폴더. 켜면 위 폴더도 포함돼요.' },
  { id: 'screen', title: '화면 기록', why: '스크린샷·화면 녹화' },
  { id: 'accessibility', title: '손쉬운 사용', why: '마우스·키보드 조작' },
  { id: 'automation', title: '다른 앱 조작', why: 'macOS가 앱마다 처음 한 번 물어요.' },
];

function permButton(id: MacPermission, value: boolean | null | undefined): string | null {
  if (id === 'automation') return '목록 보기';
  if (value === true) return null;
  if (id === 'folders') return value === false ? null : '허용 창 열기';
  return '시스템 설정 열기';
}

function MacPermissionSettings({ perms }: { perms: MacPermissions }) {
  const settings = useStore((s) => s.settings);
  const connected = useStore((s) => s.connected);
  // 폴더 허용 창에 답하는 동안은 데몬이 답을 기다린다.
  const [asking, setAsking] = useState<MacPermission | null>(null);
  useEffect(() => setAsking(null), [perms]);
  useEffect(() => {
    const recheck = (): void => {
      if (connected) bridge.send({ type: 'get_settings' });
    };
    window.addEventListener('focus', recheck);
    return () => window.removeEventListener('focus', recheck);
  }, [connected]);
  const away = !isLoopback(window.location.origin);
  return (
    <div className="perm-set">
      {away && <span className="dim">허용 창은 고담비가 실행 중인 컴퓨터 화면에 열려요.</span>}
      <ul className="perm-list">
        {PERM_ROWS.map((row) => {
          const value = row.id === 'automation' ? undefined : perms[row.id];
          const state = row.id === 'automation' ? 'each' : value === true ? 'on' : value === false ? 'off' : 'unknown';
          const label = permButton(row.id, value);
          return (
            <li key={row.id} className={`perm-row ${state}`}>
              <span className="perm-dot" aria-hidden="true" />
              <div className="perm-text">
                <b>{row.title}</b>
                <span className="dim">{row.id === 'folders' && value === false ? '허용하지 않았어요. 전체 디스크 접근을 켜면 포함돼요.' : row.why}</span>
              </div>
              <span className="perm-now">{state === 'on' ? '켜짐' : state === 'off' ? '꺼짐' : state === 'unknown' ? '아직 안 물어봄' : '쓸 때 물어봄'}</span>
              {label && (
                <Button
                  label={asking === row.id ? '답변 대기 중' : label}
                  size="sm"
                  variant="secondary"
                  isDisabled={!connected || asking === row.id}
                  onClick={() => {
                    if (row.id === 'folders') setAsking(row.id);
                    bridge.send({ type: 'request_permission', what: row.id });
                  }}
                />
              )}
            </li>
          );
        })}
      </ul>
      {perms.in_app ? (
        <span className="dim">시스템 설정 목록에서 「고담비」를 켜 주세요.</span>
      ) : (
        <>
          <span className="dim">
            시스템 설정 목록에서 아래 파일을 켜 주세요. 목록에 없으면 ＋로 추가해요(⌘⇧G로 경로 붙여 넣기).
          </span>
          {settings?.daemon_exe && <Command text={settings.daemon_exe} />}
        </>
      )}
    </div>
  );
}

// 고담비 새 판. 데몬이 릴리스에서 찾아 받아 두고, 일하는 세션이 없을 때 바꿔 끼운 뒤 다시 켠다(데몬 update.rs).
// 소스에서 띄운 데몬처럼 스스로 올릴 수 없고 알릴 것도 없으면 구역을 보이지 않는다.
function updateShown(update: UpdateInfo | null): update is UpdateInfo {
  return update !== null && (update.state !== 'off' || !!update.message);
}

function updateLine(update: UpdateInfo): string {
  const tag = update.latest ?? '';
  switch (update.state) {
    case 'off':
      return update.message ?? '';
    case 'checking':
      return '새 버전이 있는지 확인하는 중이에요.';
    case 'available':
      return `새 버전(${tag})이 나왔어요.`;
    case 'downloading':
      return `새 버전(${tag})을 받는 중이에요.`;
    case 'ready':
      return update.auto ? `새 버전(${tag})을 받아 두었어요. 모두 쉬면 자동으로 업데이트해요.` : `새 버전(${tag})을 받아 두었어요.`;
    case 'waiting':
      return `일하는 세션 ${update.busy ?? 0}개가 끝나면 새 버전(${tag})으로 업데이트해요.`;
    case 'applying':
      return '업데이트를 설치하는 중이에요. 곧 다시 켜져요.';
    case 'failed':
      return `새 버전(${tag})으로 업데이트하지 못했어요.`;
    default:
      return update.checked_ms ? '최신 버전이에요.' : '아직 새 버전을 확인하지 않았어요.';
  }
}

const sendUpdate = (action: 'check' | 'apply' | 'cancel'): void => bridge.send({ type: 'update_action', action });

function UpdateSettings() {
  const update = useStore((s) => s.update);
  const connected = useStore((s) => s.connected);
  if (!updateShown(update)) return null;
  const { state } = update;
  const canApply = state === 'available' || state === 'ready' || state === 'failed';
  const canCheck = state === 'idle' || state === 'available' || state === 'ready' || state === 'failed';
  return (
    <div className="update-set">
      <div className="update-now">
        {update.current && <b>{update.current}</b>}
        <span>{updateLine(update)}</span>
      </div>
      {state !== 'off' && update.message && <span className="dim update-why">{update.message}</span>}
      {state !== 'off' && (
        <>
          <div className="update-acts">
            {canApply && <Button label={state === 'failed' ? '다시 업데이트' : '지금 업데이트'} size="sm" isDisabled={!connected} onClick={() => sendUpdate('apply')} />}
            {state === 'waiting' && <Button label="취소" size="sm" variant="secondary" isDisabled={!connected} onClick={() => sendUpdate('cancel')} />}
            {canCheck && <Button label="지금 확인" size="sm" variant="secondary" isDisabled={!connected} onClick={() => sendUpdate('check')} />}
          </div>
          <Switch
            size="sm"
            label="모두 쉴 때 자동으로 업데이트"
            value={update.auto}
            isDisabled={!connected}
            onChange={(value) => bridge.send({ type: 'set_auto_update', on: value })}
          />
        </>
      )}
    </div>
  );
}

const UPDATED_SEEN = 'godambi.updatedSeen';

// 체육관 위쪽에 띄우는 새 판 알림 한 줄. 알아서 올리기가 켜져 있으면 받아 둔 것은 조용히 둔다.
export function UpdateBanner() {
  const update = useStore((s) => s.update);
  const connected = useStore((s) => s.connected);
  const [seen, setSeen] = useState(() => {
    try {
      return window.localStorage.getItem(UPDATED_SEEN);
    } catch {
      return null;
    }
  });
  if (!update || !connected) return null;
  const tag = update.latest ?? '';
  const act = (label: string, action: 'apply' | 'cancel') => (
    <button type="button" className="banner-act" onClick={() => sendUpdate(action)}>
      {label}
    </button>
  );
  if (update.state === 'waiting') return <div className="banner update">{updateLine(update)}{act('취소', 'cancel')}</div>;
  if (update.state === 'applying') return <div className="banner update">{updateLine(update)}</div>;
  if (!update.auto && update.state === 'available') return <div className="banner update">새 버전({tag})이 나왔어요.{act('업데이트', 'apply')}</div>;
  if (!update.auto && update.state === 'ready') return <div className="banner update">새 버전({tag})을 받아 두었어요.{act('지금 업데이트', 'apply')}</div>;
  if (update.updated_from && update.current && seen !== update.current) {
    const close = (): void => {
      try {
        window.localStorage.setItem(UPDATED_SEEN, update.current ?? '');
      } catch {
        // 저장이 막혀 있으면 이번에만 닫는다.
      }
      setSeen(update.current);
    };
    return (
      <div className="banner update">
        고담비를 {update.current} 버전으로 업데이트했어요.
        <button type="button" className="banner-act" onClick={close}>
          확인
        </button>
      </div>
    );
  }
  return null;
}

// 「시키기」 연출 켜기·끄기(이 기기에만 저장)와 미리 보기.
function StageSettings({ onChange }: { onChange?: (on: boolean) => void }) {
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
          onChange?.(value);
        }}
      />
      <Button label="미리 보기" size="sm" variant="secondary" onClick={previewStage} />
      {reduced && <span className="dim">이 기기의 「동작 줄이기」가 켜져 있어 연출을 보여 주지 않아요.</span>}
    </div>
  );
}

// 어느 방을 볼지. 원래 체육관 화면 위 줄에 있던 것을 여기로 옮겼다(2026-11-27, 위 줄을 줄이려고).
// 고르면 페이지를 새로 열지 않고 방만 바꾼다. 사무실(`?layout=office`)처럼 목록에 없는 방이면 아무 칸도 골라져 있지 않다.
function RoomSettings() {
  const [current, setCurrent] = useState<RoomName | null>(null);
  const [tone, setTone] = useState<ToneName>(toneName);
  const [inside, setInside] = useState(false);
  const [time, setTime] = useState<string>(() => {
    try {
      return localStorage.getItem('nh.time') ?? 'auto';
    } catch {
      return 'auto';
    }
  });
  useEffect(() => bridge.room.on(setCurrent, true), []);
  useEffect(() => bridge.inside.on(setInside, true), []);
  return (
    <>
      <SegmentedControl label="보기" value={inside ? 'inside' : 'top'} onChange={(next) => (next === 'inside') !== inside && bridge.insideSet.emit(next === 'inside')}>
        <SegmentedControlItem value="top" label="위에서" />
        <SegmentedControlItem value="inside" label="안에서" />
      </SegmentedControl>
      <SegmentedControl
        label="시간"
        value={time}
        onChange={(next) => {
          if (next === time) return;
          setTime(next);
          bridge.timeSet.emit(next);
        }}
      >
        {TIME_NAMES.map(([name, label]) => (
          <SegmentedControlItem key={name} value={name} label={label} />
        ))}
      </SegmentedControl>
      {(ROOM_BUTTONS.length > 1 || (current !== null && !ROOM_BUTTONS.some(([name]) => name === current))) && (
        <SegmentedControl label="방" value={current ?? ''} onChange={(next) => next !== current && switchRoom(next as RoomName)}>
          {ROOM_BUTTONS.map(([name, label]) => (
            <SegmentedControlItem key={name} value={name} label={label} />
          ))}
        </SegmentedControl>
      )}
      {current === 'pool' && (
        <SegmentedControl
          label="색"
          value={tone}
          onChange={(next) => {
            if (next === tone) return;
            setTone(next as ToneName);
            switchTone(next as ToneName);
          }}
        >
          {TONE_NAMES.map(([name, label]) => (
            <SegmentedControlItem key={name} value={name} label={label} />
          ))}
        </SegmentedControl>
      )}
    </>
  );
}

export function SettingsView() {
  const engines = useStore((s) => s.engines);
  const jobs = useStore((s) => s.engineJobs);
  const connected = useStore((s) => s.connected);
  const [checking, setChecking] = useState(false);
  const animalReady = useAnimalReady();

  const check = (): void => {
    setChecking(true);
    bridge.send({ type: 'list_engines' });
  };
  useEffect(() => {
    if (connected) check();
  }, [connected]);
  useEffect(() => setChecking(false), [engines]);

  // macOS 데몬만 맥 권한 구역을 보인다(다른 OS 는 값이 없다).
  const perms = useStore((s) => s.settings?.permissions ?? null);
  const update = useStore((s) => s.update);
  const updateOn = updateShown(update);

  // 왼쪽 목차에 구역 이름과 지금 값을 같이 적는다. 구역을 열지 않아도 설정이 보이게 하려는 것이다(2026-12-05).
  // 구역은 고른 것 하나만 그리므로, 값에 쓸 것은 여기서 미리 받아 둔다.
  const settings = useStore((s) => s.settings);
  const push = useStore((s) => s.push);
  const [room, setRoom] = useState<RoomName | null>(null);
  const [avatar, setAvatar] = useState<'ghost' | 'animal'>('ghost');
  const [stageOn, setStageOn] = useState(stageEnabled);
  useEffect(() => bridge.room.on(setRoom, true), []);
  useEffect(() => bridge.avatar.on(setAvatar, true), []);
  useEffect(() => {
    if (!connected) return;
    bridge.send({ type: 'get_settings' });
    bridge.send({ type: 'list_push_devices' });
  }, [connected]);
  const linked = engines?.filter((engine) => engine.path && engine.logged_in !== false).length;
  const sessionNow = settings
    ? [settings.session_engine === 'codex' ? 'ChatGPT' : settings.session_engine === 'claude' ? 'Claude' : null, settings.session_approval === 'auto' ? '묻지 않음' : '물어봄'].filter(Boolean).join(' · ')
    : '';
  const updateNow = !update
    ? ''
    : update.state === 'available' || update.state === 'ready' || update.state === 'waiting'
      ? `새 버전 ${update.latest ?? ''}`.trim()
      : update.state === 'failed'
        ? '업데이트 실패'
        : (update.current ?? '');
  // [id, 이름, 지금 값]. 값을 아직 모르면 빈 글이다.
  const sections: Array<[string, string, string]> = [
    ['room', '방', ROOMS.find(([name]) => name === room)?.[1] ?? ''],
    ['ai', 'AI 연결', linked === undefined ? '' : linked > 0 ? `${linked}개 연결됨` : '연결 안 됨'],
    ['session', '새 세션', sessionNow],
    ...(perms ? [['perms', '맥 권한', `${permCount(perms).total}개 중 ${permCount(perms).on}개 켜짐`] as [string, string, string]] : []),
    ...(animalReady ? [['avatar', '캐릭터', avatar === 'animal' ? '동물' : '유령'] as [string, string, string]] : []),
    ['stage', '시키기 연출', stageOn && !reducedMotion() ? '켜짐' : '꺼짐'],
    ['remote', '다른 기기', push ? (push.devices.length > 0 ? `휴대폰 ${push.devices.length}대` : '휴대폰 없음') : ''],
    ...(updateOn ? [['update', '업데이트', updateNow] as [string, string, string]] : []),
  ];
  // 온보딩의 「권한 준비」 처럼 구역을 골라서 연 것이면 그 구역부터 보인다.
  const [picked, setPicked] = useState(() => takeSettingsSection() ?? 'room');
  // 고른 구역이 사라지면(예: 캐릭터 파일이 없어짐) 첫 구역을 보인다.
  const cur = sections.some(([id]) => id === picked) ? picked : sections[0][0];

  return (
    <div className="sheet-body settings-view">
      <div className="sheet-head set-top">
        <h2>설정</h2>
        <span className="grow" />
        <button type="button" className="rooms-tidy" onClick={startTour}>
          사용법 둘러보기
        </button>
      </div>
      <div className="set-wrap">
        <nav className="set-rail" aria-label="설정 구역">
          {sections.map(([id, label, now]) => (
            <button key={id} type="button" aria-pressed={id === cur} onClick={() => setPicked(id)}>
              <b>{label}</b>
              {now && <small>{now}</small>}
            </button>
          ))}
        </nav>
        <div className="set-scroll" key={cur}>
          <div className="set-col">
          {cur === 'room' && (
          <Section id="room" title="방" note="이 기기에만 저장돼요.">
            <RoomSettings />
          </Section>
          )}
          {cur === 'ai' && (
          <Section
            id="ai"
            title="AI 연결"
            note="세션을 실행할 AI 도구예요."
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
          )}
          {cur === 'session' && (
          <Section
            id="session"
            title="새 세션"
            note="「시키기」로 새로 만드는 세션에 적용돼요."
          >
            <SessionSettings />
          </Section>
          )}
          {cur === 'perms' && perms && (
            <Section id="perms" title="맥 권한" note="세션이 macOS 허용 창에 막히지 않게 미리 켜 둬요.">
              <MacPermissionSettings perms={perms} />
            </Section>
          )}
          {cur === 'avatar' && (
            <Section id="avatar" title="캐릭터" note="방에 보이는 세션의 모습이에요.">
              <AvatarSettings />
            </Section>
          )}
          {cur === 'stage' && (
          <Section id="stage" title="시키기 연출" note="시킬 때 캐릭터가 들어와 일을 건네줘요. 이 기기에만 저장돼요.">
            <StageSettings onChange={setStageOn} />
          </Section>
          )}
          {cur === 'remote' && (
          <Section id="remote" title="다른 기기에서 쓰기" note="휴대폰이나 다른 컴퓨터에서 이 고담비를 열어요.">
            <div className="engine-list">
              <RemoteSection />
              <PhoneSection />
              {!IN_APP && <ServerListSection />}
            </div>
          </Section>
          )}
          {cur === 'update' && (
            <Section id="update" title="업데이트" note="이 컴퓨터의 고담비 버전이에요.">
              <UpdateSettings />
            </Section>
          )}
          </div>
        </div>
      </div>
    </div>
  );
}
