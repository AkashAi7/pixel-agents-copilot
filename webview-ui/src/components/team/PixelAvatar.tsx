import { useEffect, useRef, useSyncExternalStore } from 'react';

import { characterFrames, getCharacters, subscribeToCharacters } from '../../characterSprites.js';

interface Props {
  palette: number;
  /** Animates the typing frames while the agent is busy. */
  busy?: boolean;
  scale?: number;
  label: string;
}

const FRAME_MS = 320;

export function PixelAvatar({ palette, busy = false, scale = 2, label }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const sheets = useSyncExternalStore(subscribeToCharacters, getCharacters);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext('2d');
    if (!element || !context) return;
    const frames = characterFrames(sheets, palette, busy);
    let frame = 0;
    const draw = () => {
      const sprite = frames[frame % frames.length];
      element.width = sprite[0].length * scale;
      element.height = sprite.length * scale;
      sprite.forEach((row, y) =>
        row.forEach((color, x) => {
          if (!color) return;
          context.fillStyle = color;
          context.fillRect(x * scale, y * scale, scale, scale);
        }),
      );
      frame++;
    };
    draw();
    if (!busy || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timer = window.setInterval(draw, FRAME_MS);
    return () => window.clearInterval(timer);
  }, [sheets, palette, busy, scale]);

  return <canvas ref={canvas} role="img" aria-label={label} />;
}
