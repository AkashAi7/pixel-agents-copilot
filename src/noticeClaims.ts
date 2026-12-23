import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/** Windows notice the same change within a few seconds of each other. */
const CLAIM_MS = 15_000;
const KEEP_MS = 24 * 60 * 60 * 1_000;

/** Lets only one VS Code window notify about a change that several of them can see. */
export class NoticeClaims {
  constructor(
    private readonly directory: string,
    private readonly owner: string,
  ) {}

  /** Whether this window should notify. Without a usable directory every window does. */
  claim(subject: string, now = Date.now()): boolean {
    const name = createHash('sha256').update(subject).digest('hex').slice(0, 32);
    const file = path.join(this.directory, name);
    try {
      fs.mkdirSync(this.directory, { recursive: true });
      try {
        fs.writeFileSync(file, this.owner, { flag: 'wx' });
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      const recent = now - fs.statSync(file).mtimeMs < CLAIM_MS;
      if (recent && fs.readFileSync(file, 'utf-8') !== this.owner) return false;
      fs.writeFileSync(file, this.owner);
      return true;
    } catch {
      // A repeated notification is better than a missed one.
      return true;
    }
  }

  prune(now = Date.now()): void {
    try {
      for (const name of fs.readdirSync(this.directory)) {
        const file = path.join(this.directory, name);
        if (now - fs.statSync(file).mtimeMs > KEEP_MS) fs.rmSync(file, { force: true });
      }
    } catch {
      // Nothing has been claimed yet, or another window is pruning too.
    }
  }
}
