// 「시키기」 칸과 분류 결과 띠.
//
// 여기에 쓴 말은 분류기가 맞는 세션으로 보낸다(없으면 새 세션). 보낸 뒤에는 그 세션의 대화가 열리고,
// 대화 위에 「어디로 갔는지」 가 뜬다. 잘못 갔으면 그 자리에서 다른 세션이나 새 세션으로 옮긴다.
// 분류기가 정하지 못하면 보내지 않고 칸 위 카드로 묻는다(후보 세션 + 「새 세션」, 한 번 누르면 보낸다).

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { bridge } from '../bridge';
import { ChipEditor, messageLine, type EditorHandle } from './Attachments';
import { Icon } from './Icon';
import { isSendKey, isTouchDevice, sendHint } from './touch';
import {
  REPORT_DRAG_TYPE,
  ROUTE_TARGET,
  TASK_DRAG_TYPE,
  acceptsDrop,
  answerRouteAsk,
  cancelRouteAsk,
  clearDraft,
  mergeDraft,
  dismissRoute,
  dismissRouteCard,
  dropItem,
  routeText,
  setDragging,
  setRouteModel,
  uploadFiles,
  getState,
  useStore,
  type Member,
} from './state';

// 「시키기」 버튼 옆 모델 고르기. 기본은 「자동」(보낼 세션이 쓰던 모델 그대로)이고,
// 직접 고르면 그 세션을 그 모델로 바꿔서 보낸다(새 세션이면 그 모델로 만든다). 한 번 보내면 「자동」 으로 돌아간다.
function RouteModelPick({ disabled }: { disabled: boolean }) {
  const chosen = useStore((s) => s.routeModel);
  const claude = useStore((s) => s.models);
  const engines = useStore((s) => s.engines);
  const codexList = useStore((s) => s.engineModels.codex);
  const connected = useStore((s) => s.connected);
  const codex = engines?.find((e) => e.id === 'codex');
  const codexReady = Boolean(codex?.path) && codex?.logged_in !== false;
  useEffect(() => {
    if (connected && engines === null) bridge.send({ type: 'list_engines' });
  }, [connected, engines]);
  useEffect(() => {
    if (connected && codexReady && !codexList) bridge.send({ type: 'list_engine_models', engine: 'codex' });
  }, [connected, codexReady, codexList]);
  const codexModels = codexReady ? (codexList?.models ?? []) : [];
  if (claude.length === 0 && codexModels.length === 0) return null;
  const value = chosen ? `${chosen.engine}:${chosen.model}` : '';
  const label = chosen ? ([...claude, ...codexModels].find((m) => m.id === chosen.model)?.label ?? chosen.model) : '자동';
  return (
    <label className={`route-model ${chosen ? 'on' : ''}`} title="보낼 세션의 모델. 자동이면 세션마다 쓰던 모델 그대로예요.">
      <span className="route-model-text">{label}</span>
      <Icon name="down" size={12} />
      <select
        aria-label="시킬 모델"
        value={value}
        disabled={disabled}
        onChange={(event) => {
          const v = event.target.value;
          const at = v.indexOf(':');
          setRouteModel(at < 0 ? null : { engine: v.slice(0, at), model: v.slice(at + 1) });
        }}
      >
        <option value="">자동 (세션마다 쓰던 모델)</option>
        {claude.length > 0 && (
          <optgroup label="Claude">
            {claude.map((m) => (
              <option key={m.id} value={`claude:${m.id}`}>
                {m.label}
              </option>
            ))}
          </optgroup>
        )}
        {codexModels.length > 0 && (
          <optgroup label="Codex">
            {codexModels.map((m) => (
              <option key={m.id} value={`codex:${m.id}`}>
                {m.label}
              </option>
            ))}
          </optgroup>
        )}
      </select>
    </label>
  );
}

// 「시키기」 칸 위 진행 카드: 고르는 중(초가 올라감) → 어디로 갔는지(잠깐) / 실패 이유.
function RouteCard() {
  const start = useStore((s) => s.routeStart);
  const flash = useStore((s) => s.routeFlash);
  const error = useStore((s) => s.routeError);
  const ask = useStore((s) => s.routeAsk);
  const connected = useStore((s) => s.connected);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!start) return;
    const timer = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [start]);
  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(dismissRouteCard, 2600);
    return () => window.clearTimeout(timer);
  }, [flash]);
  if (start) {
    const seconds = Math.max(0, Math.floor((Date.now() - start.at) / 1000));
    const line = messageLine(start.text);
    return (
      <div className="route-card busy" role="status" aria-live="polite">
        <span className="route-badge" aria-hidden="true">
          <span className="route-spinner" />
        </span>
        <span className="route-card-main">
          <b>어느 세션에 맡길지 선택하는 중</b>
          <span className="route-card-text">{line}</span>
        </span>
        <span className="route-card-time">{seconds}초</span>
      </div>
    );
  }
  if (ask) {
    const line = messageLine(ask.text);
    return (
      <div className="route-card ask" role="group" aria-label="어느 세션에 보낼지 선택">
        <div className="route-ask-head">
          <span className="route-badge" aria-hidden="true">?</span>
          <span className="route-card-main">
            <b>어느 세션에 보낼까요?</b>
            <span className="route-card-text">{line}</span>
          </span>
          <button type="button" className="route-close" aria-label="취소하고 입력창에 돌려놓기" title="취소(쓴 글은 입력창에 돌려놓아요)" onClick={cancelRouteAsk}>
            ×
          </button>
        </div>
        <div className="route-ask-choices">
          {ask.choices.map((c) => (
            <button key={c.member_id} type="button" className="route-ask-choice" disabled={!connected} title={c.why} onClick={() => answerRouteAsk(c.member_id)}>
              <b>{c.name}</b>
              {c.why && <span>{c.why}</span>}
            </button>
          ))}
          <button type="button" className="route-ask-choice new" disabled={!connected} onClick={() => answerRouteAsk('new')}>
            <b>
              <Icon name="plus" size={14} /> 새 세션
            </b>
            <span>새 주제로 시작</span>
          </button>
        </div>
      </div>
    );
  }
  if (error) {
    return (
      <div className="route-card bad" role="alert">
        <span className="route-badge" aria-hidden="true">!</span>
        <span className="route-card-main">
          <b>보내지 못했어요</b>
          <span className="route-card-text">{error.message}</span>
        </span>
        <button type="button" className="route-close" aria-label="닫기" onClick={dismissRouteCard}>
          ×
        </button>
      </div>
    );
  }
  if (flash) {
    return (
      <div className="route-card ok" role="status" aria-live="polite">
        <span className="route-badge" aria-hidden="true">
          <Icon name="check" size={18} />
        </span>
        <span className="route-card-main">
          <b>
            {flash.fork
              ? `세션을 복제했어요 · 「${flash.name}」`
              : flash.created
                ? `새 세션을 만들었어요 · 「${flash.name}」`
                : `「${flash.name}」에 보냈어요`}
          </b>
        </span>
      </div>
    );
  }
  return null;
}

// 칸에 쓰던 글. 폰에서는 대화 판이 열리면 칸이 내려갔다 다시 뜨는데, 그때도 글이 남게 칸 밖에 둔다.
let kept = '';

export function RouteBar({ empty }: { empty: boolean }) {
  const [text, setText] = useState(() => kept);
  useEffect(() => {
    kept = text;
  }, [text]);
  // 글을 쓰기 시작하면 방이 도토 맞을 준비를 한다(엔터를 칠 때 화면이 멈칫하지 않게).
  const writing = text.length > 0;
  useEffect(() => {
    if (writing) bridge.clerkWarm.emit();
  }, [writing]);
  const connected = useStore((s) => s.connected);
  const routing = useStore((s) => s.routing);
  const draft = useStore((s) => s.draft);
  const area = useRef<EditorHandle>(null);
  // 칸이 좁으면(대화 판을 넓게 쓸 때) 안내 글을 줄인다(두 줄로 넘어가지 않게).
  const bar = useRef<HTMLDivElement>(null);
  const [narrowBar, setNarrowBar] = useState(false);
  useEffect(() => {
    const el = bar.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setNarrowBar(el.clientWidth < 520));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const picker = useRef<HTMLInputElement>(null);

  // 끌어 놓은 파일·리포트가 「시키기」 칸으로 온 경우.
  useEffect(() => {
    if (!draft || draft.memberId !== ROUTE_TARGET) return;
    clearDraft();
    if (draft.files) {
      area.current?.insertFiles(draft.files);
      return;
    }
    setText((prev) => mergeDraft(prev, draft));
    requestAnimationFrame(() => area.current?.focusEnd());
  }, [draft]);

  const send = (): void => {
    const body = text.trim();
    if (!body || !connected || routing) return;
    routeText(body, undefined, true, getState().routeModel);
    setRouteModel(null);
    setText('');
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!isSendKey(event)) return;
    event.preventDefault();
    send();
  };

  return (
    <>
    <RouteCard />
    <div
      ref={bar}
      className={`route-bar ${routing ? 'routing' : ''}`}
      onDragOver={(event) => {
        if (acceptsDrop(event.dataTransfer.types)) {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
        }
      }}
      onDrop={(event) => {
        setDragging(false);
        // 입력 칸 위에 그냥 글을 놓으면 브라우저가 넣어 준다. 리포트·업무 카드·파일은 직접 받는다.
        const data = event.dataTransfer;
        const ours = data.files.length > 0 || data.types.includes(REPORT_DRAG_TYPE) || data.types.includes(TASK_DRAG_TYPE);
        if (event.target instanceof Element && event.target.closest('.chip-editor') && !ours) return;
        dropItem(event, ROUTE_TARGET);
      }}
    >
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          if (event.target.files?.length) uploadFiles(Array.from(event.target.files), ROUTE_TARGET);
          event.target.value = '';
        }}
      />
      <button type="button" className="route-attach" aria-label="파일 첨부" title="파일·캡처 첨부" onClick={() => picker.current?.click()}>
        <Icon name="clip" size={18} />
      </button>
      <ChipEditor
        ref={area}
        className="route-input"
        value={text}
        placeholder={
          narrowBar
            ? '무엇을 시킬까요?'
            : empty
              ? '무엇을 시킬까요? 쓰면 알맞은 세션이 생겨요'
              : '무엇을 시킬까요? 알아서 맞는 세션에 보내요'
        }
        title={sendHint()}
        enterKeyHint={isTouchDevice() ? 'enter' : 'send'}
        onChange={setText}
        onKeyDown={onKeyDown}
        onFiles={(files) => uploadFiles(files, ROUTE_TARGET)}
      />
      <RouteModelPick disabled={!connected || routing} />
      <button type="button" className="route-send" disabled={!connected || routing || !text.trim()} onClick={send}>
        시키기
      </button>
    </div>
    </>
  );
}

// 대화 위에 뜨는 「어디로 갔는지」 띠. 잘못 갔으면 옮긴다.
export function RouteNote({ member, members }: { member: Member; members: Member[] }) {
  const route = useStore((s) => s.lastRoute);
  const routing = useStore((s) => s.routing);
  const [choosing, setChoosing] = useState(false);
  if (!route || route.memberId !== member.id) return null;
  const others = members.filter((m) => m.id !== member.id);
  // 잘못 간 세션의 턴을 멈추고 다른 곳으로 보낸다.
  const move = (target: string): void => {
    bridge.send({ type: 'interrupt', member_id: member.id });
    routeText(route.text, target, undefined, route.model ?? null);
    setChoosing(false);
  };
  return (
    <div className="route-note">
      <div className="route-note-line">
        <Icon name="branch" size={14} />
        <span>
          {route.created ? '새 세션' : '세션'} 「{route.name}」에 보냈어요 <span className="dim">· {route.how}</span>
        </span>
        <span className="grow" />
        <button type="button" className="link" disabled={routing} onClick={() => setChoosing(!choosing)}>
          다른 세션으로
        </button>
        <button type="button" className="link" disabled={routing} onClick={() => move('new')}>
          새 세션으로
        </button>
        <button type="button" className="route-close" aria-label="닫기" onClick={dismissRoute}>
          ×
        </button>
      </div>
      {choosing && (
        <div className="route-choices">
          {others.length === 0 ? (
            <span className="dim">다른 세션이 없어요.</span>
          ) : (
            others.map((m) => (
              <button key={m.id} type="button" className="route-choice" onClick={() => move(m.id)}>
                {m.name}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
