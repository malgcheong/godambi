// macOS 권한(데몬 privacy.rs)을 화면에서 다루는 데 쓰는 작은 것들.
// 「설정」 의 맥 권한 구역과 첫 온보딩 쪽지가 같이 쓴다.

import type { MacPermissions } from './state';

// 켤 수 있는 권한 네 가지. 「다른 앱 조작」 은 앱마다 그때그때 묻는 것이라 세지 않는다.
export const COUNTED: Array<keyof Pick<MacPermissions, 'folders' | 'full_disk' | 'screen' | 'accessibility'>> = ['folders', 'full_disk', 'screen', 'accessibility'];

export function permCount(perms: MacPermissions): { on: number; total: number } {
  return { on: COUNTED.filter((key) => perms[key] === true).length, total: COUNTED.length };
}

// 온보딩에서 「설정」 을 열 때 먼저 보일 구역. 설정 화면이 뜨면서 한 번 읽고 비운다.
let wanted: string | null = null;

export function wantSettingsSection(id: string): void {
  wanted = id;
}

export function takeSettingsSection(): string | null {
  const id = wanted;
  wanted = null;
  return id;
}
