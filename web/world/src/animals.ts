// 동물 모습의 종류와 고유 활동. 동물은 밖(Tripo)에서 만든 모델 파일로 그린다(model.ts).
// 새 동물은 모델 파일(GLB)을 public/ 에 두고 ModelSpec 을 만들어 MODELS 에 더하면 된다.
// 파일이 이 컴퓨터에 없는 동물은 고를 수 없고 자동 배정에서도 빠진다.

import { DAMBI, OTTER, PENGUIN, POLAR_BEAR, RED_PANDA, type ModelSpec } from './model';
import type { Signature } from './sim';

export type Species = 'otter' | 'penguin' | 'redpanda' | 'polarbear' | 'dambi' | 'cat';
// 자동 배정 순서이기도 하다.
export const SPECIES: Array<[Species, string]> = [
  ['otter', '수달'],
  ['penguin', '펭귄'],
  ['redpanda', '레서판다'],
  ['polarbear', '북극곰'],
  ['dambi', '담비'],
  ['cat', '고양이'],
];
export const isSpecies = (value: unknown): value is Species => SPECIES.some(([id]) => id === value);
export const speciesName = (species: Species): string => SPECIES.find(([id]) => id === species)?.[1] ?? species;

// 종류마다 모델. 모델이 아직 없는 종류는 비워 둔다.
export const MODELS: Partial<Record<Species, ModelSpec>> = {
  otter: OTTER,
  penguin: PENGUIN,
  redpanda: RED_PANDA,
  polarbear: POLAR_BEAR,
  dambi: DAMBI,
};

// 쉬는 시간에 하는 그 동물만의 활동(sim.ts 의 Signature). 없는 동물은 보통 쉬기만 한다.
// TODO: 펭귄 slide, 고양이 loaf 는 소품과 동작을 만든 뒤에 넣는다.
export const SIGNATURE: Partial<Record<Species, Signature>> = {
  otter: 'clam',
};

/**
 * 구성원이 그려질 동물. `available` 은 모델 파일이 있는 종류(SPECIES 순서), 비었으면 null(유령으로 그린다).
 * 골라 둔 종류(look.species)가 있고 쓸 수 있으면 그것, 골라 둔 종류의 파일이 없으면 수달,
 * 고르지 않았으면 구성원 순서대로 쓸 수 있는 종류를 돌아가며 준다.
 */
export function speciesFor(wanted: string | null | undefined, index: number, available: readonly Species[]): Species | null {
  if (available.length === 0) return null;
  if (isSpecies(wanted)) {
    if (available.includes(wanted)) return wanted;
    if (available.includes('otter')) return 'otter';
  }
  return available[index % available.length];
}
