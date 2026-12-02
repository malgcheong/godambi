// 노트 화면: 세션들이 쌓은 기억과 매뉴얼을 본다. 기억은 읽고 치우기만, 매뉴얼은 고칠 수도 있다.

import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { useEffect, useState, type ReactNode } from 'react';
import { bridge } from '../bridge';
import { Manuals } from './Manuals';
import { Skills } from './Skills';
import { NoteRooms } from './NoteRooms';
import { useStore } from './state';

export function Notes() {
  const [tab, setTab] = useState<'memory' | 'manuals' | 'skills'>('memory');
  const connected = useStore((s) => s.connected);
  useEffect(() => {
    if (!connected) return;
    bridge.send({ type: 'list_memories' });
    bridge.send({ type: 'list_manuals' });
  }, [connected]);

  const switcher = (
    <SegmentedControl label="노트 종류" size="sm" value={tab} onChange={(next) => {
        setTab(next as typeof tab);
      }}>
      <SegmentedControlItem value="memory" label="기억" />
      <SegmentedControlItem value="manuals" label="매뉴얼" />
      <SegmentedControlItem value="skills" label="스킬" />
    </SegmentedControl>
  );
  if (tab === 'skills') return <Skills switcher={switcher} />;
  return tab === 'memory' ? <Memories switcher={switcher} /> : <Manuals switcher={switcher} />;
}

function Memories({ switcher }: { switcher: ReactNode }) {
  return (
    <div className="sheet-body">
      <div className="sheet-head">
        <h2>노트</h2>
        {switcher}
        <span className="dim">세션이 일하면서 배운 것이에요. 주제(서랍)마다 쌓이고, 세션을 지워도 서랍에 남아 다음 세션이 이어 읽어요.</span>
        <span className="grow" />
      </div>
      <NoteRooms />
    </div>
  );
}
