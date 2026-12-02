// 처음 쓰는 사람 안내: 세션이 하나도 없을 때 방 가운데에 뜨는 카드.
// 1) AI 연결(「시키기」 는 Claude Code 로 분류하고 세션을 띄우므로 Claude 가 연결돼야 한다)
// 2) 첫 일 시키기(예시를 누르면 「시키기」 칸에 채워진다)
// 3) 승인: 새 세션은 명령을 실행하기 전에 대화 판에서 묻는다(config.toml 의 session_approval).
// 4) 휴대폰·다른 컴퓨터에서 쓰기: Tailscale 원격 접속(골라서. Remote.tsx).
// 세션이 하나라도 생기면 저절로 사라진다. 「닫기」 를 누르면 이 기기에서는 다시 띄우지 않고 짧은 안내만 남긴다.

import { useEffect, useState } from 'react';
import { bridge } from '../bridge';
import { Icon } from './Icon';
import { isTouchDevice } from './touch';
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
  '오늘 할 일 목록을 마크다운 리포트로 만들어 줘',
  '간단한 할 일 웹 페이지를 만들어 줘',
];

type Step = 'done' | 'now' | 'later';

function claudeState(engines: EngineInfo[] | null): { step: Step; text: string } {
  if (engines === null) return { step: 'now', text: '확인하는 중이에요.' };
  const claude = engines.find((e) => e.id === 'claude');
  if (!claude || !claude.path) return { step: 'now', text: 'Claude Code 가 깔려 있지 않아요. 「설정」 에서 설치 버튼을 눌러 주세요.' };
  if (claude.logged_in === true) return { step: 'done', text: claude.login_method ? `Claude Code 연결됨 · ${claude.login_method}` : 'Claude Code 연결됨' };
  if (claude.logged_in === false) return { step: 'now', text: 'Claude Code 가 깔려 있지만 로그인이 필요해요.' };
  return { step: 'now', text: 'Claude Code 에 로그인했는지 알 수 없어요. 「설정」 에서 확인해 주세요.' };
}

function Mark({ step, n }: { step: Step; n: number }) {
  return <span className={`onb-mark ${step}`}>{step === 'done' ? <Icon name="check" size={14} /> : n}</span>;
}

export function Onboarding({ onOpenEngines, onClose }: { onOpenEngines: () => void; onClose: () => void }) {
  const engines = useStore((s) => s.engines);
  const connected = useStore((s) => s.connected);
  const [picked, setPicked] = useState<string | null>(null);

  // 이 카드는 「AI 연결」 화면을 열기 전에 뜨므로 여기서도 도구 상태를 묻는다.
  useEffect(() => {
    if (!connected) return;
    bridge.send({ type: 'list_engines' });
    bridge.send({ type: 'get_remote' });
  }, [connected]);
  const remote = remoteStage(useStore((s) => s.remote));

  const ai = claudeState(engines);
  const codex = engines?.find((e) => e.id === 'codex');
  const codexOn = codex?.path && codex.logged_in === true;
  const ready = ai.step === 'done';

  const pick = (text: string): void => {
    setPicked(text);
    startDraft(ROUTE_TARGET, text);
  };

  return (
    <section className="onboarding" aria-label="처음 쓰는 법">
      <div className="onb-head">
        <b>처음 오셨네요</b>
        <button
          type="button"
          className="onb-close"
          aria-label="안내 닫기"
          title="닫기(이 기기에서는 다시 띄우지 않아요)"
          onClick={() => {
            closeOnboarding();
            onClose();
          }}
        >
          ×
        </button>
      </div>
      <span className="onb-lead">아래 칸에 일을 쓰면 주제별 세션(구성원)이 생기고, 그 세션이 이 컴퓨터에서 끝까지 맡아요.</span>

      <ol className="onb-steps">
        <li className={ai.step}>
          <Mark step={ai.step} n={1} />
          <div>
            <b>AI 연결</b>
            <span>{ai.text}</span>
            {codexOn && <span>Codex 도 연결돼 있어요. 세션마다 엔진을 고를 수 있어요.</span>}
            {!ready && (
              <button type="button" className="onb-action" onClick={onOpenEngines}>
                설정 열기
              </button>
            )}
          </div>
        </li>
        <li className={ready ? (picked ? 'done' : 'now') : 'later'}>
          <Mark step={ready ? (picked ? 'done' : 'now') : 'later'} n={2} />
          <div>
            <b>첫 일 시키기</b>
            <span>{picked ? (isTouchDevice() ? '아래 칸에 넣었어요. 고쳐 쓰고 보내기 단추를 누르면 보내요.' : '아래 칸에 넣었어요. 고쳐 쓰고 Enter 를 누르면 보내요.') : '예시를 누르면 아래 칸에 채워요. 직접 써도 돼요.'}</span>
            <div className="onb-examples">
              {EXAMPLES.map((text) => (
                <button key={text} type="button" className={`onb-example ${picked === text ? 'on' : ''}`} disabled={!ready} onClick={() => pick(text)}>
                  {text}
                </button>
              ))}
            </div>
          </div>
        </li>
        <li className="later">
          <Mark step="later" n={3} />
          <div>
            <b>승인하기</b>
            <span>
              세션이 명령을 실행하거나 파일을 고치기 전에 대화 판에 승인 카드가 떠요. 묻지 않게 하려면 데이터 폴더의 <code>config.toml</code> 에{' '}
              <code>session_approval = "auto"</code> 를 넣어요.
            </span>
          </div>
        </li>
        <li className={remote.stage === 4 ? 'done' : 'later'}>
          <Mark step={remote.stage === 4 ? 'done' : 'later'} n={4} />
          <div>
            <b>휴대폰·다른 컴퓨터에서 쓰기 (골라서)</b>
            <span>
              {remote.stage === 4
                ? '원격 접속이 켜져 있어요. 「설정」 에서 휴대폰용 QR 을 볼 수 있어요.'
                : `Tailscale 을 깔고 로그인한 뒤 「설정」 에서 원격 접속을 켜면 휴대폰에서도 쓸 수 있어요. 지금: ${remote.label}.`}
            </span>
            <button type="button" className="onb-action ghost" onClick={onOpenEngines}>
              설정 열기
            </button>
          </div>
        </li>
      </ol>
    </section>
  );
}
