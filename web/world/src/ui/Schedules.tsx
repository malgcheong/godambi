// 예약 업무: 정한 시각에 데몬이 식구에게 대신 일을 시킨다(데몬이 켜져 있어야 한다).
// 왼쪽이 목록, 오른쪽이 편집. 보낸 일은 「[예약]」이 붙은 업무 카드가 된다.

import { Button } from '@astryxdesign/core/Button';
import { Selector } from '@astryxdesign/core/Selector';
import { Switch } from '@astryxdesign/core/Switch';
import { useEffect, useState, type CSSProperties } from 'react';
import { bridge } from '../bridge';
import { Icon } from './Icon';
import { accentOf, memberName, useStore, type Member, type Schedule } from './state';

const DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'];
const WEEKDAYS = [1, 2, 3, 4, 5];

type Repeat = 'daily' | 'weekdays' | 'custom' | 'once';

interface Draft {
  id: number | null;
  member_id: string;
  text: string;
  time: string;
  repeat: Repeat;
  weekdays: number[];
  once: string;
  enabled: boolean;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function tomorrow(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function repeatOf(s: Schedule): Repeat {
  if (s.once) return 'once';
  if (s.weekdays.length === 0) return 'daily';
  if (s.weekdays.length === 5 && WEEKDAYS.every((d) => s.weekdays.includes(d))) return 'weekdays';
  return 'custom';
}

function draftOf(s: Schedule): Draft {
  return {
    id: s.id,
    member_id: s.member_id,
    text: s.text,
    time: s.time,
    repeat: repeatOf(s),
    weekdays: s.weekdays,
    once: s.once ?? tomorrow(),
    enabled: s.enabled,
  };
}

function freshDraft(members: Member[]): Draft {
  return { id: null, member_id: members[0]?.id ?? '', text: '', time: '09:00', repeat: 'weekdays', weekdays: WEEKDAYS, once: tomorrow(), enabled: true };
}

// 「평일 09:00」 같은 한 줄.
export function whenText(s: Pick<Schedule, 'time' | 'weekdays' | 'once'>): string {
  if (s.once) {
    const [, m, d] = s.once.split('-');
    return `${Number(m)}/${Number(d)} ${s.time} 한 번`;
  }
  if (s.weekdays.length === 0) return `매일 ${s.time}`;
  if (s.weekdays.length === 5 && WEEKDAYS.every((d) => s.weekdays.includes(d))) return `평일 ${s.time}`;
  if (s.weekdays.length === 2 && s.weekdays.includes(0) && s.weekdays.includes(6)) return `주말 ${s.time}`;
  return `${s.weekdays.map((d) => DAY_NAMES[d]).join('·')} ${s.time}`;
}

function nextLabel(ms: number | null): string {
  if (ms === null) return '다음 예정 없음';
  const d = new Date(ms);
  const today = new Date();
  const tmr = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === today.toDateString()) return `다음: 오늘 ${time}`;
  if (d.toDateString() === tmr.toDateString()) return `다음: 내일 ${time}`;
  return `다음: ${d.getMonth() + 1}/${d.getDate()}(${DAY_NAMES[d.getDay()]}) ${time}`;
}

function firstLine(text: string): string {
  return (text.split('\n').find((l) => l.trim()) ?? '').trim();
}

export function Schedules() {
  const schedules = useStore((s) => s.schedules);
  const loaded = useStore((s) => s.schedulesLoaded);
  const members = useStore((s) => s.members);
  const connected = useStore((s) => s.connected);
  // 고르지 않음(null) 또는 편집 중인 초안.
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState('');

  useEffect(() => {
    if (connected) bridge.send({ type: 'list_schedules' });
  }, [connected]);

  // 저장한 뒤 목록이 오면 새로 만든 것을 고른다.
  useEffect(() => {
    if (draft && draft.id === null && pendingText.current !== null) {
      const made = schedules.find((s) => s.text === pendingText.current);
      if (made) {
        pendingText.current = null;
        setDraft(draftOf(made));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schedules]);

  const pick = (s: Schedule): void => {
    setDraft(draftOf(s));
    setConfirming(false);
    setNote('');
  };
  const change = (patch: Partial<Draft>): void => {
    if (!draft) return;
    setDraft({ ...draft, ...patch });
    setNote('');
  };
  const weekdaysOf = (d: Draft): number[] => (d.repeat === 'daily' ? [] : d.repeat === 'weekdays' ? WEEKDAYS : d.weekdays);
  const save = (): void => {
    if (!draft) return;
    const text = draft.text.trim();
    if (draft.id === null) pendingText.current = text;
    bridge.send({
      type: 'save_schedule',
      schedule: {
        id: draft.id,
        member_id: draft.member_id,
        text,
        time: draft.time,
        weekdays: draft.repeat === 'once' ? [] : weekdaysOf(draft),
        once: draft.repeat === 'once' ? draft.once : null,
        enabled: draft.enabled,
      },
    });
    setNote('저장했어요.');
  };
  const remove = (): void => {
    if (!draft || draft.id === null) return;
    bridge.send({ type: 'remove_schedule', id: draft.id });
    setDraft(null);
    setConfirming(false);
  };
  const runNow = (): void => {
    if (!draft || draft.id === null) return;
    bridge.send({ type: 'run_schedule', id: draft.id });
    setNote(`${memberName(members, draft.member_id)}에게 지금 보냈어요. 업무 보드에서 볼 수 있어요.`);
  };
  const toggle = (s: Schedule): void => {
    bridge.send({
      type: 'save_schedule',
      schedule: { id: s.id, member_id: s.member_id, text: s.text, time: s.time, weekdays: s.weekdays, once: s.once, enabled: !s.enabled },
    });
  };

  const saved = draft && draft.id !== null ? schedules.find((s) => s.id === draft.id) : undefined;
  const valid = draft !== null && draft.text.trim().length > 0 && /^\d\d:\d\d$/.test(draft.time) && draft.member_id !== '' && (draft.repeat !== 'custom' || draft.weekdays.length > 0) && (draft.repeat !== 'once' || /^\d{4}-\d\d-\d\d$/.test(draft.once));

  return (
    <div className={`schedules ${draft ? 'editing' : ''}`}>
      <nav className="schedule-list">
        <Button label="새 예약" variant="primary" size="sm" icon={<Icon name="plus" />} isDisabled={!connected || members.length === 0} onClick={() => { setDraft(freshDraft(members)); setNote(''); }} />
        {!loaded ? (
          <div className="lane-empty">불러오는 중</div>
        ) : schedules.length === 0 ? (
          <div className="lane-empty">아직 예약이 없어요. 매일 아침 정리처럼 되풀이하는 일을 걸어 두세요.</div>
        ) : (
          schedules.map((s) => {
            const index = members.findIndex((m) => m.id === s.member_id);
            return (
              <div key={s.id} className={`schedule-row ${draft?.id === s.id ? 'selected' : ''} ${s.enabled ? '' : 'off'}`} style={{ '--accent': index >= 0 ? accentOf(members[index], index) : '#8a8a8a' } as CSSProperties}>
                <button type="button" className="schedule-pick" onClick={() => pick(s)}>
                  <span className="schedule-when">{whenText(s)}</span>
                  <span className="schedule-text">{firstLine(s.text)}</span>
                  <span className="schedule-meta">
                    <span className="chip-dot" />
                    {memberName(members, s.member_id)} · {s.enabled ? nextLabel(s.next_run_ms) : '꺼 둠'}
                  </span>
                </button>
                <Switch size="sm" label={`${whenText(s)} 예약 켜기`} isLabelHidden value={s.enabled} onChange={() => toggle(s)} />
              </div>
            );
          })
        )}
      </nav>
      {draft === null ? (
        <div className="empty">왼쪽에서 고르거나 새로 만들어 보세요.</div>
      ) : (
        <div className="schedule-edit editor">
          <Button label="목록으로" size="sm" variant="ghost" icon={<Icon name="back" />} onClick={() => setDraft(null)} />
          <div className="schedule-fields">
            <Selector
              label="누구에게"
              value={draft.member_id}
              options={members.map((m) => ({ value: m.id, label: m.name }))}
              onChange={(value) => change({ member_id: value })}
            />
            <label className="sfield">
              <span className="sfield-label">시각</span>
              <input type="time" className="native-input" value={draft.time} onChange={(e) => change({ time: e.target.value })} />
            </label>
            <Selector
              label="반복"
              value={draft.repeat}
              options={[
                { value: 'weekdays', label: '평일' },
                { value: 'daily', label: '매일' },
                { value: 'custom', label: '요일 고르기' },
                { value: 'once', label: '한 번만' },
              ]}
              onChange={(value) => change({ repeat: value as Repeat, weekdays: value === 'custom' && draft.weekdays.length === 0 ? WEEKDAYS : draft.weekdays })}
            />
            {draft.repeat === 'once' && (
              <label className="sfield">
                <span className="sfield-label">날짜</span>
                <input type="date" className="native-input" value={draft.once} onChange={(e) => change({ once: e.target.value })} />
              </label>
            )}
          </div>
          {draft.repeat === 'custom' && (
            <div className="day-picks" role="group" aria-label="요일">
              {DAY_NAMES.map((name, day) => {
                const on = draft.weekdays.includes(day);
                return (
                  <button
                    key={name}
                    type="button"
                    className={`day-pick ${on ? 'on' : ''}`}
                    aria-pressed={on}
                    onClick={() => change({ weekdays: on ? draft.weekdays.filter((d) => d !== day) : [...draft.weekdays, day].sort() })}
                  >
                    {name}
                  </button>
                );
              })}
            </div>
          )}
          <label className="sfield grow-field">
            <span className="sfield-label">시킬 일</span>
            <textarea
              className="manual-body"
              value={draft.text}
              placeholder={'예: 어제 커밋과 열린 이슈를 훑고 오늘 할 일을 리포트로 정리해 줘.'}
              onChange={(e) => change({ text: e.target.value })}
            />
          </label>
          <div className="manual-foot">
            {draft.id !== null &&
              (confirming ? (
                <>
                  <Button label="정말 지우기" variant="destructive" onClick={remove} />
                  <Button label="그만두기" onClick={() => setConfirming(false)} />
                </>
              ) : (
                <Button label="지우기" variant="ghost" isDisabled={!connected} onClick={() => setConfirming(true)} />
              ))}
            {draft.id !== null && <Button label="지금 한 번 보내기" variant="ghost" isDisabled={!connected} onClick={runNow} />}
            <span className="manual-note">{note || (saved ? (saved.enabled ? nextLabel(saved.next_run_ms) : '꺼 둔 예약이에요') : '')}</span>
            <span className="grow" />
            <Switch size="sm" label="켜기" value={draft.enabled} onChange={(value) => change({ enabled: value })} />
            <Button label="저장" variant="primary" isDisabled={!connected || !valid} onClick={save} />
          </div>
        </div>
      )}
    </div>
  );
}

// 새로 만든 예약을 목록에서 찾아 고르려고, 보낸 글을 잠깐 기억한다.
const pendingText: { current: string | null } = { current: null };
