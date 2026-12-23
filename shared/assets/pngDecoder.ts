import { PNG } from 'pngjs';

import { sliceCharacterSheet } from './characterSheet.js';
import type { CharacterDirectionSprites } from './types.js';

export function decodeCharacterPng(pngBuffer: Buffer): CharacterDirectionSprites {
  return sliceCharacterSheet(PNG.sync.read(pngBuffer));
}
