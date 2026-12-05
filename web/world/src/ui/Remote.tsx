// 「설정」 화면의 원격 접속과 서버 목록, 그리고 위쪽 줄의 서버 고르기.
//
// 원격 접속: 데몬이 도는 컴퓨터의 Tailscale 로 이 데몬을 Tailscale 망 안의 다른 기기(휴대폰 등)에 연다(remote.rs).
// 순서는 깔기(내려받기 주소) → 로그인(「AI 연결」 과 같은 로그인 칸) → 켜기(버튼 하나로 tailscale serve + 허용 주소).
// 서버 목록: 여러 컴퓨터의 고담비를 골라 옮겨 간다(servers.ts).

import { Button } from '@astryxdesign/core/Button';
import { IconButton } from '@astryxdesign/core/IconButton';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import qrcode from 'qrcode-generator';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { bridge } from '../bridge';
import {
  addServer,
  defaultName,
  findGodambi,
  isLoopback,
  normalizeUrl,
  looksLikeGodambi,
  portLabel,
  removeServer,
  renameServer,
  servers,
  subscribeServers,
  switchTo,
  type Server,
} from '../servers';
import { JobPanel } from './Engines';
import { Icon } from './Icon';
import { useStore, type PushDevice, type RemoteInfo } from './state';

type Tone = 'ok' | 'warn' | 'off';
type QrFor = 'app' | 'browser';

// 원격 접속이 어디까지 됐는지: 1 깔기, 2 로그인, 3 켜기, 4 끝.
export function remoteStage(info: RemoteInfo | null): { stage: 0 | 1 | 2 | 3 | 4; tone: Tone; label: string } {
  if (!info) return { stage: 0, tone: 'warn', label: '확인하는 중이에요' };
  if (!info.installed) return { stage: 1, tone: 'off', label: 'Tailscale 이 깔려 있지 않아요' };
  if (info.logged_in !== true) {
    return { stage: 2, tone: 'warn', label: info.state === 'Stopped' ? 'Tailscale 이 꺼져 있어요' : 'Tailscale 에 로그인이 필요해요' };
  }
  if (!info.url) return { stage: 3, tone: 'warn', label: '원격 접속이 꺼져 있어요' };
  if (!info.allowed) return { stage: 3, tone: 'warn', label: '주소는 열렸지만 이 데몬이 아직 받아 주지 않아요' };
  return { stage: 4, tone: 'ok', label: '켜짐' };
}

// 아이폰 앱 안의 화면인가(앱이 화면 파일을 godambi://app 으로 내준다). 앱 안에서는 설정의 서버 목록·짝짓기 QR 을 감추고,
// 위쪽 줄의 서버 고르기는 앱이 기억한 맥 목록으로 그린다(AppServerSwitch).
export const IN_APP = location.protocol === 'godambi:';

// 앱이 페이지가 뜰 때 넘기는 것(ios/Godambi/WorldScreen.swift appInfo): 둘러보기인지, 지금 붙은 맥, 기억한 맥 목록.
interface AppInfo {
  demo: boolean;
  current?: string;
  servers: Server[];
}
type AppWindow = {
  __godambiApp?: AppInfo | null;
  webkit?: { messageHandlers?: { godambi?: { postMessage: (msg: unknown) => void } } };
};
const APP: AppInfo | null = IN_APP ? ((window as unknown as AppWindow).__godambiApp ?? null) : null;

// 앱에 시킨다: switch(옮기기)·add(PC 더하기)·forget(빼기)·exit_demo(둘러보기 끝내기).
function tellApp(type: 'switch' | 'add' | 'forget' | 'exit_demo', url?: string): void {
  (window as unknown as AppWindow).webkit?.messageHandlers?.godambi?.postMessage(url ? { type, url } : { type });
}

// 아이폰 앱 짝짓기 링크. 기본 카메라로 찍어도 고담비 앱이 열린다(ios/Godambi/Pairing.swift).
export function pairLink(url: string): string {
  return `godambi://pair?url=${encodeURIComponent(url)}`;
}

export function useServers(): Server[] {
  return useSyncExternalStore(subscribeServers, servers);
}

// 이 페이지를 내준 서버인가(이 컴퓨터 주소로 열었으면 이 데몬의 Tailscale 주소도 같은 서버다).
function isCurrent(server: Server, remote: RemoteInfo | null): boolean {
  return server.url === location.origin || (!!remote?.url && server.url === remote.url);
}

function Qr({ text }: { text: string }) {
  const path = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 2} ${r + 2}h1v1h-1z`;
    return { d, size: n + 4 };
  }, [text]);
  return (
    <svg className="remote-qr" viewBox={`0 0 ${path.size} ${path.size}`} role="img" aria-label={`${text} 로 가는 QR 코드`} shapeRendering="crispEdges">
      <rect width={path.size} height={path.size} fill="#fff" />
      <path d={path.d} fill="#000" />
    </svg>
  );
}

function Step({ n, state, title, children }: { n: number; state: 'done' | 'now' | 'later'; title: string; children?: React.ReactNode }) {
  return (
    <li className={`remote-step ${state}`}>
      <span className="remote-mark">{state === 'done' ? '✓' : n}</span>
      <div>
        <b>{title}</b>
        {children}
      </div>
    </li>
  );
}

export function RemoteSection() {
  const info = useStore((s) => s.remote);
  const job = useStore((s) => s.engineJobs.tailscale);
  const connected = useStore((s) => s.connected);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const check = (): void => {
    setChecking(true);
    bridge.send({ type: 'get_remote' });
  };
  useEffect(() => {
    if (connected) check();
  }, [connected]);
  useEffect(() => {
    setBusy(false);
    setChecking(false);
  }, [info]);
  // 답이 안 와도 새로고침 표시가 계속 돌지 않게 잠시 뒤 멈춘다.
  useEffect(() => {
    if (!checking) return;
    const t = window.setTimeout(() => setChecking(false), 4000);
    return () => window.clearTimeout(t);
  }, [checking]);
  // 실패하면 데몬이 오류만 보내므로 잠시 뒤 단추를 다시 살린다.
  useEffect(() => {
    if (!busy) return;
    const timer = window.setTimeout(() => setBusy(false), 25000);
    return () => window.clearTimeout(timer);
  }, [busy]);

  const { stage, tone, label } = remoteStage(info);
  const act = (action: 'enable' | 'disable'): void => {
    setBusy(true);
    bridge.send({ type: 'remote_action', action });
  };
  const loggingIn = job?.state === 'running';
  // 켜진 뒤 QR 하나로 아이폰 앱 짝짓기와 브라우저 열기를 고른다. 기본은 앱.
  const [qrFor, setQrFor] = useState<QrFor>('app');
  const at = (n: number): 'done' | 'now' | 'later' => (stage > n ? 'done' : stage === n ? 'now' : 'later');

  return (
    <section className={`engine-card remote-card ${tone}`}>
      <div className="engine-top">
        <h3>원격 접속</h3>
        <span className="dim">Tailscale</span>
        <span className="grow" />
        <IconButton
          label={checking ? '확인하는 중' : '다시 확인'}
          tooltip={checking ? '확인하는 중' : '다시 확인'}
          size="sm"
          variant="ghost"
          icon={<span className={checking ? 'set-refresh on' : 'set-refresh'}><Icon name="refresh" size={17} /></span>}
          isDisabled={checking || !connected}
          onClick={check}
        />
      </div>
      <div className={`engine-state ${tone}`}>
        <i aria-hidden="true" />
        {label}
      </div>
      <span className="dim">
        아이폰 앱이나 다른 기기의 브라우저에서 이 고담비를 쓰게 해요. 주소는 같은 Tailscale 계정에 로그인한 기기에서만 열려요.
      </span>
      {info && (
        <ol className="remote-steps">
          <Step n={1} state={at(1)} title="Tailscale 깔기">
            {stage === 1 ? (
              <>
                <span>데몬이 도는 컴퓨터에 Tailscale 을 깔아 주세요. 다 깔면 위의 새로고침 단추를 눌러요.</span>
                <a className="engine-link" href={info.install_url} target="_blank" rel="noreferrer">
                  {info.install_url}
                </a>
              </>
            ) : (
              info.version && <span className="dim">버전 {info.version.split('\n')[0]}</span>
            )}
          </Step>
          <Step n={2} state={at(2)} title="로그인">
            {stage === 2 && !loggingIn && (
              <div className="engine-actions">
                <Button label="로그인" variant="primary" size="sm" onClick={() => bridge.send({ type: 'engine_action', engine: 'tailscale', action: 'login' })} />
                <span className="dim">휴대폰에서도 같은 계정으로 Tailscale 앱에 로그인해 두세요.</span>
              </div>
            )}
            {stage > 2 && info.host && <span className="dim">{info.host}</span>}
            {job && (stage === 2 || loggingIn) && <JobPanel job={job} />}
          </Step>
          <Step n={3} state={at(3)} title="원격 접속 켜기">
            {stage === 3 && (
              <div className="engine-actions">
                <Button label={busy ? '켜는 중' : '켜기'} variant="primary" size="sm" isDisabled={busy || !connected} onClick={() => act('enable')} />
                <span className="dim">tailscale serve 로 이 데몬을 열고 그 주소를 허용 목록에 넣어요.</span>
              </div>
            )}
            {stage === 4 && info.url && (
              <>
                {!IN_APP && (
                  <div className="remote-pick">
                    <SegmentedControl label="QR 로 열 곳" size="sm" value={qrFor} onChange={(next) => setQrFor(next as QrFor)}>
                      <SegmentedControlItem value="app" label="아이폰 앱" />
                      <SegmentedControlItem value="browser" label="브라우저" />
                    </SegmentedControl>
                  </div>
                )}
                <div className="remote-open">
                  {!IN_APP && <Qr text={qrFor === 'app' ? pairLink(info.url) : info.url} />}
                  <div className="remote-open-text">
                    {IN_APP ? (
                      <span>이 앱이 지금 이 주소로 맥에 이어져 있어요.</span>
                    ) : qrFor === 'app' ? (
                      <>
                        <span>아이폰 카메라로 찍으면 고담비 앱이 열리고 이 맥과 이어져요. 앱의 「QR로 맥과 연결」 로 찍어도 돼요.</span>
                        <span className="dim">앱이 없으면 「브라우저」 QR 을 찍어 Safari 로 열어요.</span>
                      </>
                    ) : (
                      <span>휴대폰 카메라로 찍거나 아래 주소를 열어요.</span>
                    )}
                    <a className="engine-link" href={info.url} target="_blank" rel="noreferrer">
                      {info.url}
                    </a>
                    <div className="engine-actions">
                      <Button label={busy ? '끄는 중' : '끄기'} variant="ghost" size="sm" isDisabled={busy || !connected} onClick={() => act('disable')} />
                    </div>
                  </div>
                </div>
              </>
            )}
          </Step>
        </ol>
      )}
      {info?.problem && <div className="engine-problem">{info.problem}</div>}
    </section>
  );
}

const DAY = 24 * 60 * 60 * 1000;

function addedLabel(ms: number): string {
  const days = Math.floor((Date.now() - ms) / DAY);
  if (days <= 0) return '오늘 짝지음';
  if (days < 30) return `${days}일 전 짝지음`;
  const d = new Date(ms);
  return `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()} 짝지음`;
}

// 짝지은 기기 한 줄: 이름, 짝지은 때, 시험 알림·지우기.
function DeviceRow({ device, relay }: { device: PushDevice; relay: boolean }) {
  const connected = useStore((s) => s.connected);
  const error = useStore((s) => s.error);
  // 시험 알림: 보낸 때. 성공하면 데몬이 따로 답하지 않으므로, 잠시 오류가 없으면 보냈다고 본다.
  const [sentAt, setSentAt] = useState<number | null>(null);
  const [result, setResult] = useState<'sent' | 'failed' | null>(null);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    if (sentAt === null) return;
    if (error && error.at >= sentAt) {
      setResult('failed');
      setSentAt(null);
      return;
    }
    const t = window.setTimeout(() => {
      setResult('sent');
      setSentAt(null);
    }, 4000);
    return () => window.clearTimeout(t);
  }, [sentAt, error]);
  useEffect(() => {
    if (!result) return;
    const t = window.setTimeout(() => setResult(null), 6000);
    return () => window.clearTimeout(t);
  }, [result]);
  const test = (): void => {
    setResult(null);
    setSentAt(Date.now());
    bridge.send({ type: 'test_push_device', id: device.id });
  };
  return (
    <li className="server-row push-row">
      <span className="push-icon" aria-hidden="true">
        <Icon name="bell" size={16} />
      </span>
      <div className="server-text">
        <b className="push-name">{device.name || '이름 없는 기기'}</b>
        <span className="dim">
          {result === 'sent' ? '시험 알림을 보냈어요. 아이폰을 확인해 주세요.' : result === 'failed' ? '시험 알림을 보내지 못했어요(아래 오류 줄).' : addedLabel(device.added_ms)}
        </span>
      </div>
      {confirm ? (
        <>
          <Button
            label="지우기"
            variant="primary"
            size="sm"
            isDisabled={!connected}
            onClick={() => {
              setConfirm(false);
              bridge.send({ type: 'remove_push_device', id: device.id });
            }}
          />
          <Button label="그대로 두기" variant="ghost" size="sm" onClick={() => setConfirm(false)} />
        </>
      ) : (
        <>
          <Button
            label={sentAt !== null ? '보내는 중' : '시험 알림'}
            variant="ghost"
            size="sm"
            isDisabled={!connected || !relay || sentAt !== null}
            onClick={test}
          />
          <Button label="지우기" variant="ghost" size="sm" isDisabled={!connected} onClick={() => setConfirm(true)} />
        </>
      )}
    </li>
  );
}

// 「알림 받는 기기」: 아이폰 앱으로 짝지은 기기를 보고, 시험 알림을 보내고, 지운다. 짝짓기 QR 은 원격 접속 칸에 있다.
// 짝지은 기기가 없으면 칸을 감춘다.
export function PhoneSection() {
  const push = useStore((s) => s.push);
  const connected = useStore((s) => s.connected);
  useEffect(() => {
    if (connected) bridge.send({ type: 'list_push_devices' });
  }, [connected]);
  const devices = push?.devices ?? [];
  if (devices.length === 0) return null;
  return (
    <section className="engine-card remote-card ok">
      <div className="engine-top">
        <h3>알림 받는 기기</h3>
        <span className="dim">아이폰 앱</span>
      </div>
      <div className="engine-state ok">
        <i aria-hidden="true" />
        {`짝지은 기기 ${devices.length}대`}
      </div>
      <span className="dim">승인을 기다리거나 일이 끝나면 이 기기들의 고담비 앱으로 알림을 보내요.</span>
      <ul className="server-list">
        {devices.map((d) => (
          <DeviceRow key={d.id} device={d} relay={push?.relay ?? false} />
        ))}
      </ul>
      {push && !push.relay && (
        <span className="dim">알림 중계기 주소(config.toml 의 push_relay)가 없어서 아직 알림은 보내지 않아요. 화면 보기는 그대로 돼요.</span>
      )}
    </section>
  );
}

// 서버 하나의 줄: 이름(고쳐 쓰기), 주소, 고담비가 답하는지, 옮겨 가기·빼기.
function ServerRow({ server, current }: { server: Server; current: boolean }) {
  const [alive, setAlive] = useState<boolean | null>(current ? true : null);
  const [name, setName] = useState(server.name);
  useEffect(() => setName(server.name), [server.name]);
  useEffect(() => {
    if (current) return;
    let live = true;
    // 아무 서비스나 답한다고 초록으로 두지 않는다. 포트를 틀리게 넣은 서버가 바로 드러나야 한다.
    void looksLikeGodambi(server.url).then((ok) => live && setAlive(ok));
    return () => {
      live = false;
    };
  }, [server.url, current]);
  const state = alive === null ? '확인 중' : alive ? '고담비가 답해요' : '고담비가 답하지 않아요';
  return (
    <li className={`server-row ${current ? 'current' : ''}`}>
      <i className={`server-dot ${alive === null ? '' : alive ? 'ok' : 'bad'}`} title={state} aria-label={state} />
      <div className="server-text">
        <input
          className="server-name"
          value={name}
          aria-label="서버 이름"
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name.trim() !== server.name && renameServer(server.url, name)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
        />
        <span className="dim server-url" title={server.url}>
          <span className="server-host">{server.url.replace(/^https:\/\//, '').replace(/:\d+$/, '')}</span>
          <span className="server-port">{portLabel(server.url)}</span>
        </span>
      </div>
      {current ? (
        <span className="server-here">지금 여기</span>
      ) : (
        <>
          <Button label="옮겨 가기" variant="primary" size="sm" onClick={() => switchTo(server.url)} />
          <Button label="빼기" variant="ghost" size="sm" onClick={() => removeServer(server.url)} />
        </>
      )}
    </li>
  );
}

export function ServerListSection() {
  const list = useServers();
  const remote = useStore((s) => s.remote);
  const [text, setText] = useState('');
  const [bad, setBad] = useState(false);
  // 같은 Tailscale 망의 켜진 컴퓨터. 원격 접속 포트는 컴퓨터마다 다를 수 있어서, 후보 포트를 두드려 고담비가 답하는 주소를 찾는다.
  const ownPort = remote?.url ? Number(new URL(remote.url).port) || 443 : undefined;
  const peers = useMemo(() => (remote?.peers ?? []).filter((p) => p.online && !['iOS', 'android'].includes(p.os)), [remote?.peers]);
  const peerKey = peers.map((p) => p.host).join(' ');
  // 기기 이름 → 찾은 주소(없으면 null, 아직 찾는 중이면 없음).
  const [found, setFound] = useState<Record<string, string | null>>({});
  useEffect(() => {
    let live = true;
    setFound({});
    for (const peer of peers) {
      void findGodambi(peer.host, ownPort).then((url) => live && setFound((prev) => ({ ...prev, [peer.host]: url })));
    }
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peerKey, ownPort]);
  const guesses = peers.flatMap((peer) => {
    const url = found[peer.host];
    return url && !list.some((s) => s.url === url) ? [{ peer, url }] : [];
  });
  const searching = peers.filter((p) => !(p.host in found));
  const missing = peers.filter((p) => found[p.host] === null && !list.some((s) => s.url.startsWith(`https://${p.host}`)));
  const add = (): void => {
    const url = normalizeUrl(text);
    if (!url) {
      setBad(true);
      return;
    }
    addServer(url);
    setText('');
    setBad(false);
  };
  // 이 컴퓨터 주소로 열었고 Tailscale 주소가 따로 있으면, 이 컴퓨터 줄 하나만 보인다.
  const shown = list.filter((s) => !(remote?.url && s.url === remote.url && isLoopback(location.origin)));
  return (
    <section className="engine-card server-card">
      <div className="engine-top">
        <h3>서버 목록</h3>
        <span className="dim">이 기기에 저장</span>
      </div>
      <span className="dim">여러 컴퓨터에서 고담비를 돌리면 여기에 모아 두고 옮겨 다녀요. 두 개 이상이면 위쪽 줄에 서버 고르기가 생겨요.</span>
      <ul className="server-list">
        {shown.map((server) => (
          <ServerRow key={server.url} server={server} current={isCurrent(server, remote)} />
        ))}
      </ul>
      <div className="server-add">
        <input
          className={`engine-code ${bad ? 'bad' : ''}`}
          value={text}
          placeholder="주소 (예: laptop.tail1234.ts.net:9444)"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setText(e.target.value);
            setBad(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') add();
          }}
        />
        <Button label="추가" variant="ghost" size="sm" isDisabled={!text.trim()} onClick={add} />
      </div>
      {bad && <span className="engine-problem">주소를 읽지 못했어요.</span>}
      {(guesses.length > 0 || searching.length > 0 || missing.length > 0) && (
        <div className="server-guess">
          {guesses.length > 0 && (
            <>
              <span className="dim">같은 Tailscale 망에서 고담비가 열려 있는 컴퓨터예요. 누르면 그 주소로 추가해요.</span>
              <div className="server-guess-list">
                {guesses.map(({ peer, url }) => (
                  <button key={url} type="button" className="server-guess" title={url} onClick={() => addServer(url, defaultName(url))}>
                    + {peer.name || defaultName(url)} <span className="server-guess-port">{portLabel(url)}</span>
                  </button>
                ))}
              </div>
            </>
          )}
          {searching.length > 0 && <span className="dim">같은 Tailscale 망의 컴퓨터에서 고담비를 찾는 중이에요…</span>}
          {missing.length > 0 && (
            <span className="dim">
              {missing.map((p) => p.name || defaultName(`https://${p.host}`)).join(', ')}: 켜져 있지만 고담비 주소를 찾지 못했어요. 그 컴퓨터에서 원격 접속을 켰는지 보고, 켰다면
              거기 나온 주소를 위에 적어 추가해요.
            </span>
          )}
        </div>
      )}
    </section>
  );
}

// 위쪽 줄의 서버 고르기. 옮겨 갈 다른 서버가 있을 때만 보인다.
export function ServerSwitch() {
  const list = useServers();
  const remote = useStore((s) => s.remote);
  const connected = useStore((s) => s.connected);
  // 이 데몬의 Tailscale 주소를 알아야 목록에서 「지금 여기」 를 가린다.
  useEffect(() => {
    if (connected && remote === null && list.length > 1) bridge.send({ type: 'get_remote' });
  }, [connected, remote, list.length]);
  const current = list.find((s) => isCurrent(s, remote) && s.url === location.origin);
  const others = list.filter((s) => !isCurrent(s, remote));
  if (APP) return <AppServerSwitch app={APP} />;
  if (IN_APP || others.length === 0) return null;
  return (
    <label className="usage server-switch" title="다른 컴퓨터의 고담비로 옮겨 가요">
      <span className="server-switch-name">{current?.name ?? defaultName(location.origin)}</span>
      <span aria-hidden="true">▾</span>
      <select
        aria-label="서버 고르기"
        value=""
        onChange={(e) => {
          if (e.target.value) switchTo(e.target.value);
        }}
      >
        <option value="" disabled>
          옮겨 갈 서버
        </option>
        {others.map((s) => (
          <option key={s.url} value={s.url}>
            {s.name}
          </option>
        ))}
      </select>
    </label>
  );
}

// 아이폰 앱 안의 PC 고르기: 지금 붙은 맥 이름을 누르면 기억한 맥으로 옮기고, PC 를 더하거나 빼고, 새로 고친다.
// 맥이 한 대뿐이어도 늘 보인다(새로 고침과 PC 더하기가 여기에만 있다).
function AppServerSwitch({ app }: { app: AppInfo }) {
  const here = app.servers.find((s) => s.url === app.current);
  const others = app.servers.filter((s) => s.url !== app.current);
  const pick = (value: string): void => {
    if (value === 'add') tellApp('add');
    else if (value === 'reload') location.reload();
    else if (value === 'exit') tellApp('exit_demo');
    else if (value === 'forget') {
      if (app.current && window.confirm(`${here?.name ?? '이 PC'}를 목록에서 뺄까요? 다시 쓰려면 QR 을 새로 찍어야 해요.`)) tellApp('forget', app.current);
    } else if (value.startsWith('go:')) tellApp('switch', value.slice(3));
  };
  return (
    <label className="usage server-switch" title="다른 PC 의 고담비로 옮겨 가요">
      <span className="server-switch-name">{app.demo ? '둘러보기' : (here?.name ?? 'PC')}</span>
      <span aria-hidden="true">▾</span>
      <select
        aria-label="PC 고르기"
        value=""
        onChange={(e) => {
          const value = e.target.value;
          e.target.value = '';
          pick(value);
        }}
      >
        <option value="" disabled>
          {app.demo ? '둘러보기 · PC 없이 보는 예시' : `지금: ${here?.name ?? 'PC'}`}
        </option>
        {others.length > 0 && (
          <optgroup label={app.demo ? '내 PC 로 가기' : '옮겨 갈 PC'}>
            {others.map((s) => (
              <option key={s.url} value={`go:${s.url}`}>
                {s.name}
              </option>
            ))}
          </optgroup>
        )}
        <optgroup label="관리">
          <option value="add">＋ PC 추가</option>
          <option value="reload">새로 고침</option>
          {app.demo ? <option value="exit">둘러보기 끝내기</option> : <option value="forget">이 PC 빼기</option>}
        </optgroup>
      </select>
    </label>
  );
}
