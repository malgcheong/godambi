// 처음 쓰는 사람 안내: 세션이 하나도 없을 때 「시키기」 칸 위에 뜨는 담비 쪽지.
// 왼쪽 노란 칸에서 담비가 맞아 주고, 오른쪽에는 할 일 하나(첫 일 시키기)만 크게 둔다. 예시를 누르면 「시키기」 칸에 채워진다.
// 나머지(AI 연결 상태·승인·휴대폰에서 쓰기)는 맨 아래 한 줄로 줄였다. Claude 가 연결되지 않았으면 예시 위에 연결 안내가 먼저 뜬다.
// 다른 기기(휴대폰·다른 컴퓨터)에서 붙었으면 「PC 와 이어졌어요」 로 맞고 아래 줄은 뺀다. 이미 붙었으니 원격 접속 안내가 필요 없다.
// 세션이 하나라도 생기면 저절로 사라진다. 「닫기」 를 누르면 이 기기에서는 다시 띄우지 않고 짧은 안내만 남긴다.

import { useEffect, useState } from 'react';
import { bridge } from '../bridge';
import { Icon } from './Icon';
import { isTouchDevice } from './touch';
import { isLoopback } from '../servers';
import { permCount, wantSettingsSection } from './macPerms';
import { remoteStage } from './Remote';
import { ROUTE_TARGET, startDraft, useStore, type EngineInfo } from './state';

const DISMISS_KEY = 'nh-simple.onboardingClosed';

export function onboardingClosed(): boolean {
  try {
    return window.localStorage.getItem(DISMISS_KEY) === '1';
  } catch {
    return false;
  }
}

function closeOnboarding(): void {
  try {
    window.localStorage.setItem(DISMISS_KEY, '1');
  } catch {
    // 저장이 막혀 있으면 이번 창에서만 닫는다.
  }
}

const EXAMPLES = [
  '이 폴더에 뭐가 있는지 훑어보고 한 문단으로 정리해 줘',
  '오늘 할 일 목록을 마크다운 보고서로 만들어 줘',
  '간단한 할 일 웹 페이지를 만들어 줘',
];

type Step = 'done' | 'now';

function claudeState(engines: EngineInfo[] | null): { step: Step; text: string } {
  if (engines === null) return { step: 'now', text: '확인하는 중이에요.' };
  const claude = engines.find((e) => e.id === 'claude');
  if (!claude || !claude.path) return { step: 'now', text: 'Claude Code가 설치되어 있지 않아요. 「설정」에서 설치 버튼을 눌러 주세요.' };
  if (claude.logged_in === true) return { step: 'done', text: claude.login_method ? `Claude Code 연결됨 · ${claude.login_method}` : 'Claude Code 연결됨' };
  if (claude.logged_in === false) return { step: 'now', text: 'Claude Code가 설치되어 있지만 로그인이 필요해요.' };
  return { step: 'now', text: 'Claude Code에 로그인했는지 알 수 없어요. 「설정」에서 확인해 주세요.' };
}

export function Onboarding({ onOpenEngines, onTour, onClose }: { onOpenEngines: () => void; onTour: () => void; onClose: () => void }) {
  const engines = useStore((s) => s.engines);
  const connected = useStore((s) => s.connected);
  const [picked, setPicked] = useState<string | null>(null);

  // 이 카드는 「AI 연결」 화면을 열기 전에 뜨므로 여기서도 도구 상태를 묻는다.
  useEffect(() => {
    if (!connected) return;
    bridge.send({ type: 'list_engines' });
    bridge.send({ type: 'get_remote' });
    bridge.send({ type: 'get_settings' });
  }, [connected]);
  // 맥에서만 값이 온다. 에이전트가 일하다 허용 창에 막히지 않게 처음에 권한을 받아 두라고 권한다.
  const settings = useStore((s) => s.settings);
  const perms = settings?.permissions ?? null;
  const permNow = perms ? permCount(perms) : null;
  const openSection = (id: string): void => {
    wantSettingsSection(id);
    onOpenEngines();
  };
  const remote = remoteStage(useStore((s) => s.remote));

  const ai = claudeState(engines);
  const codex = engines?.find((e) => e.id === 'codex');
  const codexOn = codex?.path && codex.logged_in === true;
  const ready = ai.step === 'done';

  const pick = (text: string): void => {
    setPicked(text);
    startDraft(ROUTE_TARGET, text);
  };

  // 이 화면은 서버가 내주므로, 주소가 이 컴퓨터가 아니면 다른 기기에서 붙은 것이다.
  const away = !isLoopback(window.location.origin);
  const sendKey = isTouchDevice() ? '보내기 버튼을' : 'Enter를';

  return (
    <section className={`onboarding ${away ? 'away' : ''}`} aria-label="처음 쓰는 법">
      <div className="onb-side">
        <img className="onb-dambi" src="./icon-512.png" alt="" />
        <div>
          <b className="onb-hi">{away ? 'PC와 연결됐어요!' : '어서 와요!'}</b>
          <span className="onb-sub">{away ? '여기서 시키면 PC가 일해요.' : '저는 담비예요. 일을 주면 알맞은 세션에 맡길게요.'}</span>
        </div>
      </div>
      <div className="onb-main">
        <b className="onb-title">뭐부터 시켜 볼까요?</b>
        {ready ? (
          <span className="onb-lead">{picked ? `아래 입력창에 넣었어요. 수정하고 ${sendKey} 누르면 보내요.` : '하나 고르면 아래 입력창에 채워 드려요. 직접 써도 돼요.'}</span>
        ) : (
          <div className="onb-need">
            <span>
              <b>먼저 AI를 연결해 주세요.</b> {ai.text}
            </span>
            <button type="button" className="onb-action" onClick={onOpenEngines}>
              설정 열기
            </button>
          </div>
        )}
        <div className="onb-examples">
          {EXAMPLES.map((text, i) => (
            <button key={text} type="button" className={`onb-example ${picked === text ? 'on' : ''}`} disabled={!ready} onClick={() => pick(text)}>
              <i>{picked === text ? <Icon name="check" size={14} /> : i + 1}</i>
              <span>{text}</span>
              <em aria-hidden="true">→</em>
            </button>
          ))}
        </div>
        {!away && ready && permNow && permNow.on < permNow.total && (
          <div className="onb-need onb-perm">
            <span>
              <b>맥 권한을 먼저 켜 둘까요?</b> 일하다 허용 창에 막혀 멈추지 않아요. 지금 {permNow.total}개 중 {permNow.on}개 켜짐.
            </span>
            <button type="button" className="onb-action" onClick={() => openSection('perms')}>
              권한 준비
            </button>
          </div>
        )}
        <button type="button" className="onb-tour" onClick={onTour}>
          사용법 둘러보기
        </button>
        {!away && (
          <div className="onb-foot">
            {ready && (
              <span>
                <i className="on" />
                {ai.text}
                {codexOn ? ' · Codex도 연결됨' : ''}
              </span>
            )}
            {permNow && permNow.on === permNow.total && (
              <span>
                <i className="on" />맥 권한 모두 켜짐
              </span>
            )}
            <button
              type="button"
              onClick={() => openSection('session')}
              title={settings?.session_approval === 'auto' ? '세션이 명령 실행과 파일 수정을 묻지 않고 해요. 누르면 바꿀 수 있어요.' : '세션이 명령을 실행하거나 파일을 수정하기 전에 대화 창에 승인 카드가 떠요. 누르면 바꿀 수 있어요.'}
            >
              <i />
              {settings?.session_approval === 'auto' ? '명령은 묻지 않고 해요' : '명령 전에는 먼저 물어봐요'}
            </button>
            <button type="button" onClick={onOpenEngines} title={remote.stage === 4 ? '「설정」에서 휴대폰용 QR을 볼 수 있어요.' : `Tailscale을 설치하고 「설정」에서 원격 접속을 켜면 돼요. 지금: ${remote.label}.`}>
              <i className={remote.stage === 4 ? 'on' : ''} />
              {remote.stage === 4 ? '휴대폰 연결 켜짐' : '휴대폰에서도 쓰기'}
            </button>
          </div>
        )}
      </div>
      <button
        type="button"
        className="onb-close"
        aria-label="안내 닫기"
        title="닫기(이 기기에서는 다시 표시하지 않아요)"
        onClick={() => {
          closeOnboarding();
          onClose();
        }}
      >
        ×
      </button>
    </section>
  );
}
