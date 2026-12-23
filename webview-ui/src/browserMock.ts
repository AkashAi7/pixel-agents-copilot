/**
 * Browser preview: decodes the bundled character sheets and sends the messages the extension
 * host would. Only imported outside VS Code.
 */
import { sliceCharacterSheet } from '../../shared/assets/characterSheet.js';
import { CHAR_COUNT } from '../../shared/assets/constants.js';
import type { CharacterDirectionSprites } from '../../shared/assets/types.js';

async function loadCharacter(index: number): Promise<CharacterDirectionSprites> {
  const url = `${import.meta.env.BASE_URL}assets/characters/char_${index}.png`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to fetch ${url} (${response.status})`);
  const bitmap = await createImageBitmap(await response.blob());
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas is unavailable.');
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  return sliceCharacterSheet(context.getImageData(0, 0, canvas.width, canvas.height));
}

export async function dispatchMockMessages(): Promise<void> {
  const characters = await Promise.all(
    Array.from({ length: CHAR_COUNT }, (_, i) => loadCharacter(i)),
  );
  window.postMessage({ type: 'characterSpritesLoaded', characters }, '*');
  window.postMessage({ type: 'settingsLoaded', soundEnabled: false }, '*');
}
