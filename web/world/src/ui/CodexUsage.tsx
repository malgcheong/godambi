import type { CodexRateLimits, CodexLimitWindow } from './state';

export function period(minutes: number | null): string {
  if (!minutes) return '집계 기간';
  if (minutes % 1440 === 0) return `${minutes / 1440}일`;
  if (minutes % 60 === 0) return `${minutes / 60}시간`;
  return `${minutes}분`;
}

export function codexWindows(info: CodexRateLimits): CodexLimitWindow[] {
  return [info.primary, info.secondary].filter((w): w is CodexLimitWindow => w !== null);
}
