// 노트 화면: 세션들이 쌓은 기억과 매뉴얼, 프로젝트 위키를 본다. 기억은 읽고 치우기만, 매뉴얼은 고칠 수도 있다.

import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { useEffect, useState, type ReactNode } from 'react';
import { bridge } from '../bridge';
import { Manuals } from './Manuals';
import { Skills } from './Skills';
import { Wiki } from './Wiki';
import { NoteRooms } from './NoteRooms';
import { useStore } from './state';

export function Notes() {
  const [tab, setTab] = useState<'memory' | 'wiki' | 'manuals' | 'skills'>('memory');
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
      <SegmentedControlItem value="wiki" label="위키" />
      <SegmentedControlItem value="manuals" label="매뉴얼" />
      <SegmentedControlItem value="skills" label="스킬" />
    </SegmentedControl>
  );
  if (tab === 'skills') return <Skills switcher={switcher} />;
  if (tab === 'wiki') return <Wiki switcher={switcher} />;
  return tab === 'memory' ? <Memories switcher={switcher} /> : <Manuals switcher={switcher} />;
}

function Memories({ switcher }: { switcher: ReactNode }) {
  return (
    <div className="sheet-body">
      <div className="sheet-head">
        <h2>노트</h2>
        {switcher}
        <span className="grow" />
      </div>
      <NoteRooms />
    </div>
  );
}
