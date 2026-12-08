// 세션(구성원) 설정 창. 대화 머리말의 「…」 를 누르면 화면 가운데에 뜬다.
//
// 생김새를 고치면 저장하기 전에도 방 안의 캐릭터가 바로 바뀌어 보인다(닫으면 원래대로).
// 고르는 색은 하나다: 유령이면 몸 색, 동물(수달 모델)이면 이름표와 선택 고리 색.
// 머리·피부·옷 같은 나머지 생김새 값은 예전 사람 캐릭터의 것으로, 데몬이 같은 모양으로 주고받게 그대로 채워 둔다.

import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { bridge } from '../bridge';
import type { WireLook } from '../proto';
import { useStore, type Member } from './state';
import { EngineLogo } from './Engines';
import { useFaces, useWantFaces } from './Face';
import { Icon } from './Icon';

const ENGINE_NAMES: Record<Draft['engine'], string> = { claude: 'Claude Code', codex: 'Codex (ChatGPT)' };

// 머리를 세션 색으로 칠하므로, 밝은 색(노랑 같은)이면 흰 글씨 대신 먹색 글씨를 쓴다.
function isLightColor(hex: string): boolean {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const lin = (c: number): number => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const y = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return y > 0.3;
}

type Tile = 'engine' | 'model' | 'approval' | 'cwd' | 'also';

// 현재 값 타일. 누르면 아래 고르는 판을 펼치고, 다시 누르면 접는다.
function TileButton({ id, open, setOpen, label, value, icon, className = '', title }: {
  id: Tile; open: Tile | null; setOpen: (tile: Tile | null) => void; label: string; value: string; icon?: ReactNode; className?: string; title?: string;
}) {
  const on = open === id;
  return (
    <button type="button" className={`st-tile ${className} ${on ? 'on' : ''}`} aria-expanded={on} aria-label={`${label}: ${value}`} title={title} onClick={() => setOpen(on ? null : id)}>
      <small>{label}</small>
      <b>{value}</b>
      {icon && <span className="st-tile-ic">{icon}</span>}
    </button>
  );
}

// 고르는 판의 한 줄: 아이콘 · 이름과 설명 · 고른 표시(세션 색 동그라미).
function PickRow({ on, label, hint, icon, risk = false, locked = false, onPick }: { on: boolean; label: string; hint?: string; icon?: ReactNode; risk?: boolean; locked?: boolean; onPick: () => void }) {
  return (
    <button type="button" role="option" aria-selected={on} aria-disabled={locked} disabled={locked} className={`st-pick-row ${on ? 'on' : ''} ${risk ? 'risk' : ''} ${locked ? 'locked' : ''}`} onClick={onPick}>
      {icon !== undefined && <span className="st-pick-ic">{icon}</span>}
      <span className="st-pick-text">
        <b>{label}</b>
        {hint && <small>{hint}</small>}
      </span>
      <span className="st-pick-mark" aria-hidden="true">{on && <Icon name="check" size={13} />}</span>
    </button>
  );
}

// 작업 폴더 고르기: 데몬이 보내 주는 폴더를 한 칸씩 눌러 들어가고, 「이 폴더로」 로 정한다.
// 위에는 지금 위치(누르면 그 칸으로), 그 아래 다른 세션이 쓰는 폴더 바로 가기, 맨 아래 직접 적기.
function FolderBrowser({ value, shortcuts, onPick }: { value: string; shortcuts: string[]; onPick: (path: string) => void }) {
  const list = useStore((s) => s.dirs);
  const connected = useStore((s) => s.connected);
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState(value);
  const go = (path: string | null): void => {
    if (connected) bridge.send({ type: 'list_dirs', path });
  };
  // 열면 지금 폴더부터(비어 있으면 집 폴더).
  useEffect(() => {
    go(value.trim() || null);
    // 붙었을 때 한 번만 묻는다(고르는 중에 바뀐 값으로 다시 묻지 않는다).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);
  // 옛 데몬은 이 명령을 몰라 답이 없다. 잠시 기다려도 안 오면 직접 적기로 돌린다.
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (list) return;
    const timer = window.setTimeout(() => {
      setLate(true);
      setTyping(true);
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [list]);
  const here = list?.path ?? value;
  const home = list?.home ?? '';
  // 지금 위치를 칸으로 나눈다. 집 폴더 아래면 「집」 부터 보인다.
  const underHome = home && (here === home || here.startsWith(`${home}/`));
  const rest = (underHome ? here.slice(home.length) : here).split('/').filter(Boolean);
  const crumbs: Array<[string, string]> = [[underHome ? '홈' : '/', underHome ? home : '/']];
  rest.forEach((name, i) => crumbs.push([name, `${underHome ? home : ''}/${rest.slice(0, i + 1).join('/')}`]));
  const join = (name: string): string => `${here.replace(/\/+$/, '')}/${name}`;

  return (
    <div className="st-folder">
      <div className="st-crumbs">
        {crumbs.map(([name, path], i) => (
          <span key={path} className="st-crumb">
            {i > 0 && <span className="st-crumb-sep">/</span>}
            <button type="button" disabled={i === crumbs.length - 1} onClick={() => go(path)}>{name}</button>
          </span>
        ))}
      </div>
      {shortcuts.length > 0 && (
        <div className="st-shortcuts">
          {shortcuts.map((path) => (
            <button key={path} type="button" className={path === here ? 'on' : ''} title={path} onClick={() => go(path)}>
              {folderName(path)}
            </button>
          ))}
        </div>
      )}
      <div className="st-dirs" role="listbox" aria-label="폴더">
        {!list ? (
          <p className="st-dirs-note">{!connected ? '고담비에 연결되어 있지 않아요' : late ? '폴더 목록을 받지 못했어요. 고담비를 다시 시작하면 보여요. 지금은 아래에 직접 입력해 주세요.' : '폴더를 불러오는 중'}</p>
        ) : list.problem ? (
          <p className="st-dirs-note">{list.problem}</p>
        ) : list.dirs.length === 0 ? (
          <p className="st-dirs-note">안에 폴더가 없어요</p>
        ) : (
          list.dirs.map((name) => (
            <button key={name} type="button" role="option" aria-selected={false} className="st-dir" onClick={() => go(join(name))}>
              <Icon name="folder" size={14} />
              <span>{name}</span>
              <Icon name="chevron" size={12} />
            </button>
          ))
        )}
      </div>
      {typing ? (
        <div className="st-folder-type">
          <TextInput label="직접 입력" value={typed} placeholder="절대 경로 (예: /Users/이름/projects)" width="100%" onChange={setTyped} />
          <Button label="선택" isDisabled={!typed.trim()} onClick={() => onPick(typed.trim())} />
        </div>
      ) : (
        <div className="st-folder-foot">
          <button type="button" className="st-link" onClick={() => setTyping(true)}>직접 입력</button>
          <Button label="이 폴더 선택" variant="primary" className="st-save" isDisabled={!list || !!list.problem} onClick={() => onPick(here)} />
        </div>
      )}
    </div>
  );
}

// 경로의 마지막 폴더 이름(타일에 짧게 보인다).
const folderName = (path: string): string => path.replace(/\/+$/, '').split('/').pop() || path;

// 말풍선 열쇠와 화면에 보일 이름. 열쇠는 `nh_proto::BUBBLE_KEYS` 와 같다.
const BUBBLES: Array<[string, string]> = [
  ['offline', '쉬고 있을 때'],
  ['idle', '대기 중일 때'],
  ['thinking', '생각할 때'],
  ['responding', '답할 때'],
  ['reading', '읽을 때'],
  ['working', '일할 때'],
  ['waiting', '승인 기다릴 때'],
  ['failed', '멈췄을 때'],
];

export const STARTER_LOOK: WireLook = {
  skin: '#f2c9a4',
  hair: '#4a2f1e',
  hair_style: 'short',
  top: '#5b86c9',
  bottom: '#424e68',
  shoes: '#4a3b33',
  long_sleeves: true,
  glasses: false,
  height: 1,
};

// 새 구성원은 무작위 생김새로 시작한다(모두 같은 얼굴로 시작하지 않게).
const PALETTE = {
  skin: ['#f8d9bd', '#f2c9a4', '#ecbf96', '#d9a77f', '#b98463', '#8d5e43'],
  hair: ['#2b2326', '#4a2f1e', '#5d3d2a', '#8f5d38', '#c98d4f', '#4b3a47', '#9aa0aa'],
  top: ['#5b86c9', '#ea8a78', '#e9b44c', '#66b383', '#9b87c4', '#5fb3b0', '#e58fb4', '#d98a52'],
  bottom: ['#424e68', '#6f5f80', '#4f6a90', '#f1e2c8', '#5a4a42', '#3c4b40'],
  shoes: ['#4a3b33', '#fbf7f0', '#d96b5f', '#8c6fb0', '#2f3440'],
};
const pick = <T,>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)];
export function randomLook(): WireLook {
  return {
    skin: pick(PALETTE.skin),
    hair: pick(PALETTE.hair),
    hair_style: pick(['short', 'long', 'bob', 'perm', 'bun', 'spiky']),
    top: pick(PALETTE.top),
    bottom: pick(PALETTE.bottom),
    shoes: pick(PALETTE.shoes),
    long_sleeves: Math.random() < 0.5,
    glasses: Math.random() < 0.3,
    height: 1,
  };
}


interface Draft {
  id: string;
  name: string;
  role: string;
  cwd: string;
  engine: 'claude' | 'codex';
  model: string | null;
  approval: 'auto' | 'ask';
  alsoRead: string[];
  look: WireLook;
  bubbles: Record<string, string>;
  persona: string;
}

function draftOf(member: Member | null, fallbackCwd: string): Draft {
  return {
    id: member?.id ?? '',
    name: member?.name ?? '',
    role: member?.role ?? '',
    cwd: member?.cwd ?? fallbackCwd,
    engine: member?.engine ?? 'claude',
    model: member?.model_choice ?? null,
    approval: member?.approval ?? 'ask',
    alsoRead: [...(member?.also_read ?? [])],
    look: member ? { ...STARTER_LOOK, ...(member.look ?? {}) } : randomLook(),
    bubbles: { ...(member?.bubbles ?? {}) },
    persona: '',
  };
}


/**
 * 설정 창. `memberId` 가 없으면 새로 만든다.
 * `info` 는 제목 아래 한 줄(지난 턴, 작업 폴더 같은 읽기 전용 정보).
 */
export function SettingsDialog({ memberId, info, onClose }: { memberId: string | null; info?: string | null; onClose: () => void }) {
  const members = useStore((s) => s.members);
  const models = useStore((s) => s.models);
  const codexList = useStore((s) => s.engineModels.codex);
  const connected = useStore((s) => s.connected);
  const profile = useStore((s) => s.profile);
  const error = useStore((s) => s.error);
  // 주제 목록은 보고서의 프로젝트 목록과 같은 것이다. 아직 못 받았으면 청한다.
  const allTopics = useStore((s) => s.reportProjects);
  const reportsLoaded = useStore((s) => s.reportsLoaded);
  useEffect(() => {
    if (connected && !reportsLoaded) bridge.send({ type: 'list_reports' });
  }, [connected, reportsLoaded]);
  const existing = useMemo(() => members.find((m) => m.id === memberId) ?? null, [members, memberId]);
  const isNew = memberId === null;

  // 새 구성원의 작업 폴더는 기존 팀(첫 구성원)의 폴더를 물려받는다. 구성원이 아무도 없으면
  // 빈 칸이라 사용자가 직접 고른다. (첫 구성원을 명시해 두면 이후 구성원이 같은 폴더로 따라온다)
  const [draft, setDraft] = useState<Draft>(() => draftOf(existing, members[0]?.cwd ?? ''));
  // 성격 글을 받았는가. 받기 전에 저장하면 성격 글은 건드리지 않는다.
  const [personaReady, setPersonaReady] = useState(isNew);
  const [saving, setSaving] = useState<number | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [openedAt] = useState(() => Date.now());
  // 펼친 타일(고르는 판). 새 세션은 작업 폴더부터 정하게 펼쳐 둔다.
  const [openTile, setOpenTile] = useState<Tile | null>(isNew ? 'cwd' : null);
  // 머리 미리보기 말풍선에 보일 상태(고치고 있는 말풍선 칸을 따라간다).
  const [bubbleKey, setBubbleKey] = useState('idle');
  // 머리의 캐릭터 그림: 방이 찍어 둔 얼굴 사진(세션 칩과 같은 것). 고치는 중인 모습으로 다시 찍혀 따라 바뀐다.
  const faces = useFaces();
  useWantFaces(memberId ?? '');

  // 방이 유령으로 그려지는가, 동물로 그려지는가(main.ts 가 주소와 꾸미기 저장값으로 정해 알린다).
  const [avatar, setAvatar] = useState<'ghost' | 'animal'>('ghost');
  useEffect(() => bridge.avatar.on(setAvatar, true), []);
  const patch = (change: Partial<Draft>): void => setDraft((d) => ({ ...d, ...change }));
  const patchLook = (change: Partial<WireLook>): void => setDraft((d) => ({ ...d, look: { ...d.look, ...change } }));

  // Codex 를 고르면 고를 수 있는 모델 목록을 받아 온다.
  useEffect(() => {
    if (connected && draft.engine === 'codex' && !codexList) bridge.send({ type: 'list_engine_models', engine: 'codex' });
  }, [connected, draft.engine, codexList]);

  // 열 때 성격 글을 달라고 한다.
  useEffect(() => {
    if (memberId) bridge.send({ type: 'get_member_profile', member_id: memberId });
  }, [memberId]);

  // 성격 글이 왔다. 저장을 기다리던 중이었다면 저장이 끝난 것이다.
  useEffect(() => {
    if (!profile || profile.at < openedAt) return;
    const editing = memberId ?? draft.id.trim();
    if (profile.memberId !== editing) return;
    if (saving !== null && profile.at >= saving) {
      onClose();
    } else if (!personaReady) {
      patch({ persona: profile.persona });
      setPersonaReady(true);
    }
    // 저장 중인지와 받은 글만 본다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile]);

  // 저장하던 중에 데몬이 오류를 알려 왔다.
  useEffect(() => {
    if (saving !== null && error && error.at >= saving) {
      setFailure(error.text);
      setSaving(null);
    }
  }, [error, saving]);

  // 고치는 중인 생김새를 방에서 미리 본다. 닫으면 원래대로 돌린다.
  useEffect(() => {
    if (!memberId) return;
    bridge.preview.emit({ memberId, look: draft.look });
  }, [memberId, draft.look]);
  useEffect(() => {
    if (!memberId) return;
    return () => bridge.preview.emit({ memberId, look: null });
  }, [memberId]);

  const save = (): void => {
    if (!connected) return setFailure('고담비에 연결되어 있지 않아 저장할 수 없어요.');
    const bubbles = Object.fromEntries(Object.entries(draft.bubbles).filter(([, text]) => text.trim()));
    const persona = draft.persona.trim();
    setFailure(null);
    setConfirmRemove(false);
    setSaving(Date.now());
    bridge.send({
      type: 'save_member',
      member: {
        id: (memberId ?? draft.id).trim(),
        name: draft.name.trim(),
        role: draft.role.trim(),
        cwd: draft.cwd.trim(),
        engine: draft.engine,
        model: draft.model,
        approval: draft.approval,
        also_read: draft.alsoRead,
        look: draft.look,
        bubbles,
        // 아직 받지 못한 성격 글을 빈 글로 덮어쓰지 않는다. 새 구성원의 빈 글은 기본 글을 쓰게 둔다.
        persona: personaReady && persona ? draft.persona : null,
      },
    });
  };

  // 삭제는 따로 뜨는 확인 창에서 한 번 더 묻는다.
  const remove = (): void => {
    if (!memberId) return;
    setConfirmRemove(false);
    bridge.send({ type: 'remove_member', member_id: memberId });
    onClose();
  };
  const bubbleCount = Object.values(draft.bubbles).filter((text) => text.trim()).length;

  // Claude 는 설정 파일의 모델 목록, Codex 는 그 계정으로 쓸 수 있는 목록(데몬이 Codex 에 물어 받는다).
  const modelOptions = draft.engine === 'claude' ? models : (codexList?.models ?? []);
  const codexDefault = codexList?.default_model ? (codexList.models.find((m) => m.id === codexList.default_model)?.label ?? codexList.default_model) : null;
  const knownModel = draft.model === null || modelOptions.some((option) => option.id === draft.model);

  const title = isNew ? '새 세션' : `${existing?.name ?? memberId} 설정`;
  // 창 밖을 누르거나 Esc 를 누르면 닫힌다(고치기 시작한 뒤에는 창 밖 누르기로는 안 닫힌다: purpose="form").
  const onOpenChange = (open: boolean): void => {
    if (!open) onClose();
  };

  const color = draft.look.top;
  const shownName = draft.name.trim() || (isNew ? '새 세션' : (existing?.name ?? memberId ?? ''));
  const liveFace = memberId ? faces[memberId] : undefined;
  // 동물은 색이 이름표에만 쓰여 얼굴 사진이 달라지지 않는데, 색을 바꾸면 방이 캐릭터를 새로 만들며 모델을 읽는 동안
  // 빈 자리 그림이 한 번 찍혀 온다. 그래서 동물은 창을 열 때의 사진을 그대로 쓰고, 유령(몸 색이 바뀐다)만 따라 바꾼다.
  const [openFace, setOpenFace] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!openFace && liveFace) setOpenFace(liveFace);
  }, [openFace, liveFace]);
  const face = avatar === 'animal' ? (openFace ?? liveFace) : liveFace;
  // 말풍선을 비워 두면 방에서는 하는 일이 보인다. 미리보기에서도 비워 두면 말풍선을 숨긴다.
  const bubble = draft.bubbles[bubbleKey]?.trim() || (bubbleKey === 'idle' ? '' : draft.bubbles.idle?.trim()) || '';
  const chips = [isNew ? null : `id ${memberId}`, ...(info ? info.split(' · ') : [])].filter(Boolean) as string[];
  const auto = draft.approval === 'auto';
  // 자기 주제: 작업 폴더가 같은 주제. 항상 읽으니 맨 위에 고른 채로 두고 끌 수 없게 한다.
  // (옛 데몬은 주제의 작업 폴더를 보내지 않아 폴더 이름과 열쇠가 같은지로 어림한다.)
  const trimDir = (path: string): string => path.trim().replace(/\/+$/, '');
  const ownTopic = allTopics.find((t) => (t.cwd ? trimDir(t.cwd) === trimDir(draft.cwd) : t.key === folderName(draft.cwd)));
  const topics = allTopics.filter((t) => t !== ownTopic);
  const alsoNames = draft.alsoRead.filter((k) => k !== ownTopic?.key).map((k) => topics.find((t) => t.key === k)?.name ?? k);
  const alsoText = alsoNames.length <= 2 ? alsoNames.join(', ') : `${alsoNames[0]} 외 ${alsoNames.length - 1}개`;
  const alsoLabel = ownTopic ? (alsoText ? `${ownTopic.name} + ${alsoText}` : ownTopic.name) : alsoText || '없음';
  // 작업 폴더 고르기: 다른 세션들이 쓰는 폴더(지금 값 먼저, 같은 것은 한 번만).
  const knownFolders = [...new Set([existing?.cwd ?? '', ...members.map((m) => m.cwd)].map((p) => p.trim()).filter(Boolean))];
  const tone = { '--me': color } as CSSProperties;
  const modelLabel = draft.model === null
    ? (draft.engine === 'codex' && codexDefault ? `기본 (${codexDefault})` : '기본 모델')
    : (modelOptions.find((option) => option.id === draft.model)?.label ?? draft.model);

  // 세션 이름표 색으로 칠한 머리: 캐릭터와 말풍선이 방에서처럼 서 있고, 아래에서 고치면 바로 바뀐다.
  // 이름은 오른쪽에 크게 있으니 캐릭터 위 이름표는 그리지 않는다(사용자 요청 11-28).
  const hero = (
    <header className="st-hero">
      <button type="button" className="st-close" aria-label="닫기" onClick={onClose}>
        <Icon name="close" size={16} />
      </button>
      <div className="st-scene">
        <div className="st-pet">
          {bubble && <span className="st-bubble">{bubble}</span>}
          {face ? <img src={face} alt="" /> : <span className="st-pet-empty" />}
        </div>
        <div className="st-who">
          <h2 className="st-name">{shownName}</h2>
          <span className="st-role">{draft.role.trim() || '맡은 일을 한 줄로 적어 주세요'}</span>
          {chips.length > 0 && <span className="st-meta">{chips.join(' · ')}</span>}
        </div>
      </div>
    </header>
  );

  const body = (
    <div className="editor editor-body settings-body">
      {failure && <div className="editor-failure">{failure}</div>}

      {/* 지금 상태를 큰 타일로 보인다. 타일을 누르면 바로 아래에 고르는 판이 펼쳐진다(브라우저 기본 목록 대신). */}
      <div className="st-tiles">
        <TileButton id="engine" open={openTile} setOpen={setOpenTile} label="AI 도구" value={ENGINE_NAMES[draft.engine]} icon={<EngineLogo id={draft.engine} small />} />
        <TileButton id="model" open={openTile} setOpen={setOpenTile} label="모델" value={modelLabel} />
        <TileButton id="approval" open={openTile} setOpen={setOpenTile} className={auto ? 'risk' : ''} label="승인" value={auto ? '묻지 않고 허용' : '화면에서 물어보기'} />
        <TileButton id="cwd" open={openTile} setOpen={setOpenTile} label="작업 폴더" value={draft.cwd.trim() ? folderName(draft.cwd) : '선택해 주세요'} icon={<Icon name="folder" size={15} />} title={draft.cwd} />
        <TileButton id="also" open={openTile} setOpen={setOpenTile} label="읽는 주제" value={alsoLabel} />
      </div>
      {openTile && (
        <div
          className="st-pick"
          role="listbox"
          aria-label={{ engine: 'AI 도구', model: '모델', approval: '승인', cwd: '작업 폴더', also: '읽는 주제' }[openTile]}
          onKeyDown={(e) => {
            // Esc 는 창 대신 이 판만 닫는다.
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setOpenTile(null);
            }
          }}
        >
          {openTile === 'engine' &&
            (['claude', 'codex'] as Draft['engine'][]).map((id) => (
              <PickRow
                key={id}
                on={draft.engine === id}
                icon={<EngineLogo id={id} small />}
                label={ENGINE_NAMES[id]}
                // 도구마다 모델 이름이 달라서, 바꾸면 기본 모델로 돌린다.
                onPick={() => {
                  if (id !== draft.engine) patch({ engine: id, model: null });
                  setOpenTile(null);
                }}
              />
            ))}
          {openTile === 'model' && (
            <>
              <PickRow
                on={draft.model === null}
                label={draft.engine === 'codex' && codexDefault ? `Codex 기본 모델 (${codexDefault})` : { claude: '기본 모델', codex: 'Codex 기본 모델' }[draft.engine]}
                hint="도구가 정한 모델을 따라가요"
                onPick={() => {
                  patch({ model: null });
                  setOpenTile(null);
                }}
              />
              {[...modelOptions, ...(knownModel || draft.model === null ? [] : [{ id: draft.model, label: draft.model }])].map((option) => (
                <PickRow
                  key={option.id}
                  on={draft.model === option.id}
                  label={option.label}
                  onPick={() => {
                    patch({ model: option.id });
                    setOpenTile(null);
                  }}
                />
              ))}
            </>
          )}
          {openTile === 'approval' &&
            ([
              ['ask', '화면에서 물어보기', '파일을 수정하거나 명령을 실행하기 전에 승인을 받아요'],
              ['auto', '묻지 않고 허용', '삭제 같은 작업도 묻지 않아 위험할 수 있어요'],
            ] as const).map(([id, label, hint]) => (
              <PickRow
                key={id}
                on={draft.approval === id}
                risk={id === 'auto'}
                label={label}
                hint={hint}
                onPick={() => {
                  patch({ approval: id });
                  setOpenTile(null);
                }}
              />
            ))}
          {openTile === 'also' && ownTopic && <PickRow on locked label={ownTopic.name} hint="이 세션의 주제" onPick={() => undefined} />}
          {openTile === 'also' &&
            topics.map((t) => (
              <PickRow
                key={t.key}
                on={draft.alsoRead.includes(t.key)}
                label={t.name}
                onPick={() => patch({ alsoRead: draft.alsoRead.includes(t.key) ? draft.alsoRead.filter((k) => k !== t.key) : [...draft.alsoRead, t.key] })}
              />
            ))}
          {openTile === 'cwd' && (
            <FolderBrowser
              value={draft.cwd}
              shortcuts={knownFolders}
              onPick={(path) => {
                patch({ cwd: path });
                setOpenTile(null);
              }}
            />
          )}
        </div>
      )}
      {draft.engine !== (existing?.engine ?? draft.engine) && (
        <p className="ed-note">AI 도구를 바꾸면 지금 대화는 닫고, 인계 요약만 가지고 새 대화로 시작해요.</p>
      )}

      <section className="ed-section">
        <h3>모습</h3>
        {/* 유령은 윗옷 색 하나로 그린다(main.ts ghostLookOf). 수달은 털 색이 정해져 있어 이름표·고리에만 쓴다. */}
        <div className="st-colors" role="radiogroup" aria-label={avatar === 'animal' ? '이름표 색' : '캐릭터 색'}>
          <span className="st-label">{avatar === 'animal' ? '이름표 색' : '캐릭터 색'}</span>
          {PALETTE.top.map((hex) => (
            <button
              key={hex}
              type="button"
              role="radio"
              aria-checked={color.toLowerCase() === hex}
              aria-label={hex}
              className={`st-swatch ${color.toLowerCase() === hex ? 'on' : ''}`}
              style={{ background: hex }}
              onClick={() => patchLook({ top: hex })}
            />
          ))}
          {/* 목록에 없는 색은 마지막 동그라미에서 직접 고른다. */}
          <label className={`st-swatch custom ${PALETTE.top.includes(color.toLowerCase()) ? '' : 'on'}`} title="다른 색 선택">
            <input type="color" value={color} onChange={(e) => patchLook({ top: e.target.value })} />
          </label>
        </div>

        <details className="ed-fold">
          <summary>
            말풍선 한마디
            <span className="ed-fold-meta">{bubbleCount > 0 ? `${bubbleCount}개 정함` : '비워 두면 하는 일이 보여요'}</span>
          </summary>
          <div className="ed-bubbles">
            {BUBBLES.map(([key, name]) => (
              <div key={key} onFocus={() => setBubbleKey(key)}>
                <TextInput
                  label={name}
                  size="sm"
                  value={draft.bubbles[key] ?? ''}
                  width="100%"
                  onChange={(value) => patch({ bubbles: { ...draft.bubbles, [key]: value } })}
                />
              </div>
            ))}
          </div>
        </details>
      </section>

      <section className="ed-section">
        <h3>이름과 역할</h3>
        {isNew && (
          <TextInput
            label="id"
            description="영문 소문자, 숫자, -, _ 만 써요. 만든 뒤에는 바꿀 수 없어요."
            value={draft.id}
            width="100%"
            onChange={(value) => patch({ id: value })}
          />
        )}
        <div className="ed-pair">
          <TextInput label="이름" value={draft.name} width="100%" onChange={(value) => patch({ name: value })} />
          <TextInput label="역할" value={draft.role} placeholder="맡은 일 한 줄" width="100%" onChange={(value) => patch({ role: value })} />
        </div>
      </section>

      <section className="ed-section">
        <details className="ed-fold st-persona">
          <summary>
            성격과 규칙
            <span className="ed-fold-meta">{personaReady ? (draft.persona.trim() ? draft.persona.trim().split('\n')[0] : '비워 두면 기본 글을 써요') : '불러오는 중'}</span>
          </summary>
          <textarea
            className="persona"
            value={draft.persona}
            placeholder={isNew ? '비워 두면 기본 글을 써 드려요' : personaReady ? '' : '성격 글을 불러오는 중'}
            disabled={!personaReady}
            onChange={(e) => patch({ persona: e.target.value })}
          />
        </details>
        <p className="help">작업 폴더·모델·승인·성격 글은 다음 메시지부터 바뀌어요.</p>
      </section>

      {/* 삭제는 저장 옆에 두지 않는다(잘못 누르기 쉽다). 맨 아래까지 내려야 보인다. */}
      {!isNew && (
        <section className="ed-section ed-danger">
          <div className="ed-danger-text">
            <h3>세션 삭제</h3>
            <p className="help">
              {members.length <= 1 ? '마지막 하나는 삭제할 수 없어요.' : '목록과 방에서 빠지고, 실행 중이던 작업은 멈춰요. 대화 기록과 성격 글은 남아요.'}
            </p>
          </div>
          <Button label="삭제" className="ed-remove" isDisabled={members.length <= 1} onClick={() => setConfirmRemove(true)} />
        </section>
      )}
    </div>
  );

  const foot = (
    <div className="editor-foot settings-foot">
      <Button label="닫기" onClick={onClose} />
      <Button label={saving !== null ? '저장하는 중' : '저장'} variant="primary" className="st-save" isLoading={saving !== null} onClick={save} />
    </div>
  );

  return (
    <Dialog isOpen onOpenChange={onOpenChange} purpose="form" width={560} maxHeight="90dvh" padding={0} aria-label={title}>
      {/* 높이를 정해 둬야 머리와 단추 줄은 붙어 있고 가운데만 스크롤된다. */}
      <div className={`settings-shell st-dlg ${isLightColor(color) ? 'light' : ''}`} style={tone}>
        {hero}
        <Layout
          padding={4}
          content={<LayoutContent>{body}</LayoutContent>}
          footer={<LayoutFooter hasDivider>{foot}</LayoutFooter>}
        />
      </div>
      <AlertDialog
        isOpen={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={`「${existing?.name ?? memberId}」 세션을 삭제할까요?`}
        description="목록과 방에서 빠지고, 실행 중이던 작업은 멈춰요. 대화 기록과 성격 글은 데이터 폴더에 남아요."
        cancelLabel="취소"
        actionLabel="삭제"
        onAction={remove}
      />
    </Dialog>
  );
}
