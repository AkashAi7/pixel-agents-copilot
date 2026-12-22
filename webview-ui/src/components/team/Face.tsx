import type { Author } from './model.js';
import { PixelAvatar } from './PixelAvatar.js';
import { authorName, useTeam } from './teamContext.js';

export function Face({
  author,
  busy = false,
  scale = 1,
}: {
  author: Author;
  busy?: boolean;
  scale?: number;
}) {
  const team = useTeam();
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
  const colors =
    author.type === 'lead'
      ? { palette: team.leadPalette, hueShift: 0 }
      : team.workerPalette(author.worker);
  return (
    <span className="hq-face">
      <PixelAvatar {...colors} busy={busy} scale={scale} label={authorName(author)} />
    </span>
  );
}
