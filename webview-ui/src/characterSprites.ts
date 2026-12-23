import { CHAR_FRAME_H, CHAR_FRAME_W } from '../../shared/assets/constants.js';
import type { CharacterDirectionSprites } from '../../shared/assets/types.js';

/** Rows of hex colors; an empty string is a transparent pixel. */
type Sprite = string[][];

const BLANK: Sprite = Array.from({ length: CHAR_FRAME_H }, () =>
  Array.from({ length: CHAR_FRAME_W }, () => ''),
);
const NONE: CharacterDirectionSprites[] = [];

let characters = NONE;
const listeners = new Set<() => void>();

export function setCharacters(next: CharacterDirectionSprites[]): void {
  characters = next;
  listeners.forEach((listener) => listener());
}

export function subscribeToCharacters(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getCharacters(): CharacterDirectionSprites[] {
  return characters;
}

/** Front-facing frames: a still pose, or the two-frame typing loop while busy. */
export function characterFrames(
  sheets: CharacterDirectionSprites[],
  palette: number,
  busy: boolean,
): Sprite[] {
  if (!sheets.length) return [BLANK];
  const { down } = sheets[palette % sheets.length];
  return busy ? [down[3], down[4]] : [down[0]];
}
