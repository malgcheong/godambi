// 캐릭터(유령, 수달 모델)가 한 프레임마다 받는 값.
// 예전에는 코드로 그린 사람 캐릭터가 여기 있었다(지금은 지웠다).

import type { Seat } from './room';
import type { Animation } from './sim';

export interface CharacterInput {
  x: number;
  z: number;
  facing: number;
  animation: Animation;
  seat: Seat | null;
  // 물에 들어가 있는 정도(수영장). 0 이면 뭍, 1 이면 물속.
  water?: number;
  selected: boolean;
  // 카메라가 있는 쪽(수평 방향, 방 좌표).
  cameraDir: [number, number];
}
