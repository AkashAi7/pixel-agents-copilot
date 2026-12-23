import { rgbaToHex } from './colorUtils.js';
import {
  CHAR_FRAME_H,
  CHAR_FRAME_W,
  CHAR_FRAMES_PER_ROW,
  CHARACTER_DIRECTIONS,
} from './constants.js';
import type { CharacterDirectionSprites } from './types.js';

interface Pixels {
  width: number;
  data: ArrayLike<number>;
}

/** Slices a character sheet (3 direction rows × 7 frames of 16×32) into hex-color frames. */
export function sliceCharacterSheet({ width, data }: Pixels): CharacterDirectionSprites {
  const sprites: CharacterDirectionSprites = { down: [], up: [], right: [] };
  CHARACTER_DIRECTIONS.forEach((direction, directionIndex) => {
    for (let frame = 0; frame < CHAR_FRAMES_PER_ROW; frame++) {
      sprites[direction].push(
        Array.from({ length: CHAR_FRAME_H }, (_, y) =>
          Array.from({ length: CHAR_FRAME_W }, (_, x) => {
            const at = ((directionIndex * CHAR_FRAME_H + y) * width + frame * CHAR_FRAME_W + x) * 4;
            return rgbaToHex(data[at], data[at + 1], data[at + 2], data[at + 3]);
          }),
        ),
      );
    }
  });
  return sprites;
}
