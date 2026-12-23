/** The browser preview loads character sheets relative to BASE_URL; check root and subpath. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sheets = fs.readdirSync(path.join(root, 'public/assets/characters'));

for (const [base, port] of [
  ['/', 5174],
  ['/sub/', 5175],
] as const) {
  test(`character sheets are served from ${base}`, async () => {
    const server = await createServer({
      root,
      configFile: path.resolve(root, 'vite.config.ts'),
      base,
      server: { port },
      logLevel: 'silent',
    });
    try {
      await server.listen();
      const address = server.httpServer?.address();
      assert.ok(address && typeof address === 'object');
      assert.ok(sheets.length > 0);
      for (const sheet of sheets) {
        const response = await fetch(
          `http://localhost:${address.port}${base}assets/characters/${sheet}`,
        );
        assert.equal(response.status, 200);
        assert.match(response.headers.get('content-type') ?? '', /image\/png/);
      }
    } finally {
      await server.close();
    }
  });
}
