// 방 위의 화면을 붙인다. 주소에 `?ui=0` 을 주면 붙이지 않는다(방만 보인다).

import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import '@astryxdesign/theme-chocolate/theme.css';
import '@fontsource/jua/index.css';
import 'pretendard/dist/web/variable/pretendardvariable.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { getState, notify, showTask } from './state';
import './ui.css';
import './nametag.css';

export function mountUi(): void {
  const host = document.createElement('div');
  host.id = 'ui-root';
  document.body.appendChild(host);
  createRoot(host).render(<App />);
  // 확인 도구(webshot)가 알림 모양을 찍을 때 쓴다.
  (window as unknown as { __ui: unknown }).__ui = { notify, showTask, tasks: () => getState().tasks };
}
