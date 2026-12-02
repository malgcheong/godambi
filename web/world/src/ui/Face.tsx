// 세션 얼굴 사진(방의 캐릭터를 정면으로 세워 찍은 것, portrait.ts). 세션 칩·대화창 머리에 붙인다.
// 사진이 아직 없으면(모델 파일을 읽는 중) 세션 색 점을 대신 보인다.

import { useEffect, useState } from 'react';
import { bridge } from '../bridge';

// 구성원마다 얼굴 사진(PNG 데이터 주소). 마지막에 찍은 것을 바로 받고, 새로 찍으면 따라 바뀐다.
export function useFaces(): Record<string, string> {
  const [faces, setFaces] = useState<Record<string, string>>({});
  useEffect(() => bridge.portraits.on(setFaces, true), []);
  return faces;
}

// 세션 목록이 바뀌면 방에 얼굴을 다시 찍어 달라고 한다. 한 번 달라고 하면 그 뒤 캐릭터가 바뀔 때마다 방이 알아서 찍는다.
export function useWantFaces(memberIds: string): void {
  useEffect(() => bridge.portraitsWant.emit(), [memberIds]);
}

export function Face({ url, className = '' }: { url: string | undefined; className?: string }) {
  return (
    <span className={`face ${url ? '' : 'empty'} ${className}`} aria-hidden="true">
      {url && <img src={url} alt="" />}
    </span>
  );
}
