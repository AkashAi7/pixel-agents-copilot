import { type Author, LEAD_PALETTE, workerPalette } from './model.js';
import { PixelAvatar } from './PixelAvatar.js';
import { authorName } from './teamContext.js';

export function Face({
  author,
  busy = false,
  scale = 1,
}: {
  author: Author;
  busy?: boolean;
  scale?: number;
}) {
  if (author.type === 'ci') {
    return (
      <span className="hq-face hq-face-ci" aria-hidden>
        CI
      </span>
    );
  }
  if (author.type === 'you') {
    return (
      <span className="hq-face hq-face-you" aria-hidden>
        YOU
      </span>
    );
  }
  const palette = author.type === 'lead' ? LEAD_PALETTE : workerPalette(author.worker);
  return (
    <span className="hq-face">
      <PixelAvatar palette={palette} busy={busy} scale={scale} label={authorName(author)} />
    </span>
  );
}
