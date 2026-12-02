import type { KeyboardEvent } from 'react';

/** 손가락으로 쓰는 기기(휴대폰·태블릿)인가. 화면 키보드에는 Shift+Enter 가 없다. */
export function isTouchDevice(): boolean {
  return window.matchMedia('(pointer: coarse)').matches;
}

/**
 * 입력 칸의 이 키 누름이 「보내기」인가.
 * - 마우스·키보드 기기: Enter 로 보내고 Shift+Enter 로 줄을 바꾼다.
 * - 손가락 기기: Enter 는 줄바꿈이고 보내기 단추로 보낸다. 키보드를 붙였으면 Ctrl/⌘+Enter 로도 보낸다.
 * 한글을 조합하는 중의 Enter 는 글자를 확정하는 것이지 보내는 것이 아니다.
 */
export function isSendKey(event: KeyboardEvent<HTMLElement>): boolean {
  if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return false;
  if (event.ctrlKey || event.metaKey) return true;
  return !isTouchDevice();
}

/** 입력 칸 도움말. */
export function sendHint(): string {
  return isTouchDevice() ? 'Enter 는 줄바꿈이에요. 보내기 단추로 보내요' : 'Enter 로 보내고 Shift+Enter 로 줄을 바꿔요';
}
