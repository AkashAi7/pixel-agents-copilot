import * as fs from 'fs';

const NEWLINE = 10;
const CHUNK_BYTES = 64 * 1024;

/**
 * Reads the complete lines after `offset`. A line that is still being written is left for the next
 * read, which also keeps a character from being split between two reads.
 */
export function readCompleteLines(
  file: string,
  offset: number,
): { lines: string[]; offset: number } {
  const fd = fs.openSync(file, 'r');
  try {
    const length = fs.fstatSync(fd).size - offset;
    if (length <= 0) return { lines: [], offset };
    const buffer = Buffer.alloc(length);
    const read = fs.readSync(fd, buffer, 0, length, offset);
    const end = buffer.subarray(0, read).lastIndexOf(NEWLINE) + 1;
    if (!end) return { lines: [], offset };
    return {
      lines: buffer.toString('utf-8', 0, end - 1).split('\n'),
      offset: offset + end,
    };
  } finally {
    fs.closeSync(fd);
  }
}

/** Where the last complete line within the first `size` bytes ends, or 0 when there is none. */
export async function endOfCompleteLines(file: string, size: number): Promise<number> {
  const handle = await fs.promises.open(file, 'r');
  try {
    const buffer = Buffer.alloc(CHUNK_BYTES);
    for (let end = size; end > 0; ) {
      const start = Math.max(0, end - CHUNK_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, end - start, start);
      const index = buffer.subarray(0, bytesRead).lastIndexOf(NEWLINE);
      if (index >= 0) return start + index + 1;
      end = start;
    }
    return 0;
  } finally {
    await handle.close();
  }
}
