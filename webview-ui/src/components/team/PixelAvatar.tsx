import { useEffect, useRef, useSyncExternalStore } from 'react';

import { getCharacterSprites, subscribeToCharacters } from '../../office/sprites/spriteData.js';
import { Direction } from '../../office/types.js';

interface Props {
  palette: number;
  hueShift?: number;
  /** Animates the typing frames while the agent is busy. */
  busy?: boolean;
  scale?: number;
  label: string;
}

const FRAME_MS = 320;

/** Renders an office character sprite so every agent keeps its pixel identity outside the floor. */
export function PixelAvatar({ palette, hueShift = 0, busy = false, scale = 2, label }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const sprites = useSyncExternalStore(subscribeToCharacters, () =>
    getCharacterSprites(palette, hueShift),
  );

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext('2d');
    if (!element || !context) return;
    const frames = busy ? sprites.typing[Direction.DOWN] : [sprites.walk[Direction.DOWN][0]];
    let frame = 0;
    const draw = () => {
      const sprite = frames[frame % frames.length];
      const rows = sprite.length;
      const columns = sprite[0]?.length ?? 0;
      element.width = columns * scale;
      element.height = rows * scale;
      context.clearRect(0, 0, element.width, element.height);
      for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++) {
          const color = sprite[row][column];
          if (!color) continue;
          context.fillStyle = color;
          context.fillRect(column * scale, row * scale, scale, scale);
        }
      }
      frame++;
    };
    draw();
    if (!busy || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timer = window.setInterval(draw, FRAME_MS);
    return () => window.clearInterval(timer);
  }, [sprites, busy, scale]);

  return <canvas ref={canvas} className="mc-avatar" role="img" aria-label={label} />;
}
