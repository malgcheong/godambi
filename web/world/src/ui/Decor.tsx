// 방 꾸미기 판: 고른 가구 돌리기·빼기·색, 가구 더하기, 바닥·벽 색, 캐릭터 모습, 저장.
// 가구를 끌어 옮기는 일은 방(decor.ts)이 한다. 이 판은 명령만 보낸다.

import { Button } from '@astryxdesign/core/Button';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { useEffect, useRef, useState } from 'react';
import { bridge } from '../bridge';
import { isSpecies, speciesName, type Species } from '../animals';
import { ADDABLE, DEFAULT_FLOOR, DEFAULT_WALL, type DecorCmd, type DecorState } from '../decor';
import { STARTER_LOOK } from './Editor';
import { useStore, type Member } from './state';

const send = (cmd: DecorCmd): void => bridge.decorDo.emit(cmd);
const hex = (value: number): string => `#${value.toString(16).padStart(6, '0')}`;

export function useDecor(): DecorState | null {
  const [state, setState] = useState<DecorState | null>(null);
  useEffect(() => bridge.decor.on(setState, true), []);
  return state;
}

export function startDecor(): void {
  send({ type: 'start' });
}

// 캐릭터 고르기 그림(유령·동물 종류마다 한 장). 처음 쓸 때 방에 찍어 달라고 한다(main.ts sendSamples).
function useSamples(): Record<string, string> {
  const [value, setValue] = useState<Record<string, string>>({});
  useEffect(() => {
    const off = bridge.samples.on(setValue, true);
    bridge.samplesWant.emit();
    return off;
  }, []);
  return value;
}

// 그림 한 장과 이름. 그림이 아직 없으면 이름 첫 글자.
function Pic({ src, name }: { src: string | undefined; name: string }) {
  return <span className="pick-pic">{src ? <img src={src} alt="" /> : <span className="pick-none">{name.slice(0, 1)}</span>}</span>;
}

function useSpecies(): { available: Array<[Species, string]>; drawn: Record<string, Species> } {
  const [value, setValue] = useState<{ available: Array<[Species, string]>; drawn: Record<string, Species> }>({ available: [], drawn: {} });
  useEffect(() => bridge.species.on(setValue, true), []);
  return value;
}

// 구성원의 동물 종류를 바로 저장한다(look.species). 빈 값이면 자동(순서대로).
function saveSpecies(member: Member, species: Species | null): void {
  const look = { ...STARTER_LOOK, ...(member.look ?? {}) };
  if (species) look.species = species;
  else delete look.species;
  bridge.send({
    type: 'save_member',
    member: {
      id: member.id,
      name: member.name,
      role: member.role,
      cwd: member.cwd,
      engine: member.engine ?? 'claude',
      model: member.model_choice,
      approval: member.approval,
      look,
      bubbles: member.bubbles ?? {},
      persona: null,
    },
  });
}

// 구성원마다 동물 고르기. 모델 파일이 있는 동물만 고를 수 있다.
function SpeciesRows({ animal }: { animal: boolean }) {
  const members = useStore((s) => s.members);
  const connected = useStore((s) => s.connected);
  const { available, drawn } = useSpecies();
  const samples = useSamples();
  if (available.length === 0 || members.length === 0) return null;
  return (
    <div className="decor-species">
      <div className="decor-label">세션마다 동물 종류{animal ? '' : ' (동물 모습일 때 보여요)'} · 선택하면 바로 저장돼요</div>
      <div className="decor-species-grid">
      {members.map((member) => {
        const wanted = member.look?.species;
        const chosen = isSpecies(wanted) ? wanted : null;
        const now = drawn[member.id];
        return (
          <div key={member.id} className="decor-species-row pick-row">
            <span className="decor-name">
              {member.name}
              <span className="dim">{chosen ? speciesName(chosen) : `자동${now ? ` · ${speciesName(now)}` : ''}`}{chosen && !available.some(([id]) => id === chosen) ? ' (파일 없음)' : ''}</span>
            </span>
            <div className="pick-chips" role="radiogroup" aria-label={`${member.name} 동물 종류`}>
              <button type="button" role="radio" aria-checked={!chosen} className={`pick-chip auto ${!chosen ? 'on' : ''}`} disabled={!connected} title="자동(순서대로)" onClick={() => saveSpecies(member, null)}>
                자동
              </button>
              {available.map(([id, name]) => (
                <button key={id} type="button" role="radio" aria-checked={chosen === id} aria-label={name} title={name} className={`pick-chip ${chosen === id ? 'on' : ''}`} disabled={!connected} onClick={() => saveSpecies(member, id)}>
                  <Pic src={samples[id]} name={name} />
                </button>
              ))}
            </div>
          </div>
        );
      })}
      </div>
    </div>
  );
}

// 모델 파일이 있는 동물이 하나도 없으면 고를 것이 없으므로 설정의 「캐릭터」 구역부터 보이지 않는다.
export function useAnimalReady(): boolean {
  return useSpecies().available.length > 0;
}

// 설정의 「캐릭터」 구역: 유령·동물과 구성원마다의 동물 종류. 모습을 바꾸면 방이 저장하고 화면을 새로 연다(main.ts).
export function AvatarSettings() {
  const [avatar, setAvatar] = useState<'ghost' | 'animal'>('ghost');
  const [asked, setAsked] = useState<'ghost' | 'animal' | null>(null);
  const connected = useStore((s) => s.connected);
  const samples = useSamples();
  const { available } = useSpecies();
  useEffect(() => bridge.avatar.on(setAvatar, true), []);
  const choose = (value: string): void => {
    const next = value === 'animal' ? 'animal' : 'ghost';
    if (next === avatar || !connected) return;
    setAsked(next);
    bridge.avatarSet.emit(next);
  };
  return (
    <div className="engine-card avatar-card">
      <div className="avatar-row">
        <div className="avatar-row-text">
          <b>모습</b>
          <span className="dim">{asked ? '바꾸는 중이에요' : !connected ? '고담비에 연결되면 바꿀 수 있어요' : '바꾸면 화면이 한 번 새로 열려요'}</span>
        </div>
      </div>
      <div className="pick-kinds" role="radiogroup" aria-label="캐릭터 모습">
        {(
          [
            ['ghost', '유령', samples.ghost],
            ['animal', '동물', samples[available[0]?.[0] ?? 'otter']],
          ] as const
        ).map(([value, name, src]) => (
          <button key={value} type="button" role="radio" aria-checked={(asked ?? avatar) === value} className={`pick-kind ${(asked ?? avatar) === value ? 'on' : ''}`} disabled={!connected} onClick={() => choose(value)}>
            <Pic src={src} name={name} />
            <b>{name}</b>
          </button>
        ))}
      </div>
      <SpeciesRows animal={(asked ?? avatar) === 'animal'} />
    </div>
  );
}

export function DecorPanel({ state }: { state: DecorState }) {
  const selected = state.selected;
  const picker = useRef<HTMLInputElement>(null);
  const pick = (file: File | undefined): void => {
    if (!file) return;
    if (state.dirty && !window.confirm('지금 꾸미던 것은 사라지고 가져온 배치로 바뀌어요. 가져올까요?')) return;
    file.text().then(
      (text) => send({ type: 'import', text }),
      () => send({ type: 'import', text: '' }),
    );
  };
  const cancel = (): void => {
    if (state.dirty && !window.confirm('바꾼 것을 저장하지 않고 취소할까요?')) return;
    send({ type: 'cancel' });
  };
  const reset = (): void => {
    if (window.confirm('가구 배치와 색을 처음 사무실로 되돌릴까요? 바로 저장돼요.')) send({ type: 'reset' });
  };
  return (
    <section className="decor" aria-label="방 꾸미기">
      <header className="decor-head">
        <b>방 꾸미기</b>
        <span className="decor-tip">가구를 끌어 옮겨요 · R 회전 · Delete 삭제</span>
      </header>

      {selected ? (
        <div className="decor-row decor-selected">
          <span className="decor-name">{selected.label}</span>
          <Button size="sm" label="↺ 왼쪽으로" onClick={() => send({ type: 'rotate', by: 45 })} />
          <Button size="sm" label="↻ 오른쪽으로" onClick={() => send({ type: 'rotate', by: -45 })} />
          {selected.variants > 1 && <Button size="sm" label="모양 바꾸기" onClick={() => send({ type: 'variant' })} />}
          {selected.colorable && (
            <label className="decor-color" title="색">
              <input type="color" value={selected.color ?? '#5fa39b'} onChange={(e) => send({ type: 'color', color: e.target.value })} />
            </label>
          )}
          <Button size="sm" label="삭제" variant="ghost" onClick={() => send({ type: 'remove' })} />
        </div>
      ) : (
        <div className="decor-row decor-hint">가구를 누르면 회전하거나 삭제할 수 있어요.</div>
      )}

      <div className="decor-label">추가</div>
      <div className="decor-add">
        {ADDABLE.map((item) => (
          <button key={item.kind} type="button" className="decor-chip" onClick={() => send({ type: 'add', kind: item.kind })}>
            {item.label}
          </button>
        ))}
      </div>

      <div className="decor-row decor-colors">
        <label className="decor-color">
          <span>바닥</span>
          <input type="color" value={state.floor} onChange={(e) => send({ type: 'floor', color: e.target.value })} />
        </label>
        {state.floor !== hex(DEFAULT_FLOOR) && <Button size="sm" variant="ghost" label="원래 바닥" onClick={() => send({ type: 'floor', color: null })} />}
        <label className="decor-color">
          <span>벽</span>
          <input type="color" value={state.wall} onChange={(e) => send({ type: 'wall', color: e.target.value })} />
        </label>
        {state.wall !== hex(DEFAULT_WALL) && <Button size="sm" variant="ghost" label="원래 벽" onClick={() => send({ type: 'wall', color: null })} />}
      </div>

      <div className="decor-row">
        <span className="decor-label inline">캐릭터</span>
        {state.animalReady ? (
          <>
            <SegmentedControl label="캐릭터 모습" value={state.avatar} onChange={(value) => send({ type: 'avatar', avatar: value === 'animal' ? 'animal' : 'ghost' })}>
              <SegmentedControlItem value="ghost" label="유령" />
              <SegmentedControlItem value="animal" label="동물" />
            </SegmentedControl>
            <span className="decor-tip">저장하면 바뀌어요</span>
          </>
        ) : (
          <span className="decor-tip">유령 (동물 모델 파일이 없어요)</span>
        )}
      </div>
      {state.animalReady && <SpeciesRows animal={state.avatar === 'animal'} />}

      <div className="decor-row decor-file">
        <span className="decor-label inline">배치 파일</span>
        <Button size="sm" variant="ghost" label="내보내기" onClick={() => send({ type: 'export' })} />
        <Button size="sm" variant="ghost" label="가져오기" isDisabled={state.saving} onClick={() => picker.current?.click()} />
        <input
          ref={picker}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(event) => {
            pick(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
      </div>

      {state.notice && <div className={state.notice.bad ? 'decor-notice bad' : 'decor-notice'}>{state.notice.text}</div>}

      {state.warnings.length > 0 && (
        <ul className="decor-warn">
          {state.warnings.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      )}

      <footer className="decor-actions">
        <Button size="sm" variant="ghost" label="처음 배치로" isDisabled={state.saving} onClick={reset} />
        <span className="grow" />
        <Button size="sm" label="취소" isDisabled={state.saving} onClick={cancel} />
        <Button
          size="sm"
          variant="primary"
          label={state.saving ? '저장하는 중' : '저장'}
          isLoading={state.saving}
          isDisabled={!state.dirty}
          onClick={() => send({ type: 'save' })}
        />
      </footer>
    </section>
  );
}
