import { expect, test } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

import { git } from '../../src/factory/process.js';
import { FactoryService } from '../../src/factory/service.js';

test('records an approved demo and delivers playable video only after review', async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel-demo-'));
  // Exercise a nested Windows checkout without relying on the workspace's sync provider.
  const repo = path.join(root, 'project'.padEnd(139 - root.length, 'x'));
  fs.mkdirSync(repo);
  await git(repo, ['init']);
  await git(repo, ['config', 'user.name', 'Test']);
  await git(repo, ['config', 'user.email', 'test@localhost']);
  fs.writeFileSync(
    path.join(repo, 'index.html'),
    '<button onclick="this.textContent=\'Saved\'">Save</button>',
  );
  await git(repo, ['add', 'index.html']);
  await git(repo, ['-c', 'commit.gpgsign=false', 'commit', '-m', 'Fixture']);
  const script = `
    const { chromium } = require(${JSON.stringify(require.resolve('playwright'))});
    (async () => {
      const browser = await chromium.launch(${JSON.stringify({ channel: info.project.use.channel })});
      try {
        const page = await browser.newPage({ viewport: { width: 480, height: 320 } });
        await page.goto(require('node:url').pathToFileURL('index.html').href);
        await page.screencast.start({ path: 'demo.webm' });
        try {
          await page.getByRole('button', { name: 'Save' }).click();
          await page.getByText('Saved').waitFor();
          await page.waitForTimeout(800);
        } finally { await page.screencast.stop(); }
      } finally { await browser.close(); }
    })();
  `;
  const service = await FactoryService.open(
    repo,
    () => {},
    async ({ cwd }) => {
      fs.writeFileSync(path.join(cwd, 'factory-demo.cjs'), script);
      return 'Ready to record';
    },
    undefined,
    async (file) => fs.readFileSync(file, 'utf8') === script,
  );
  try {
    await service.create({
      goal: 'Show the Save action',
      tasks: ['Record Save'],
      plan: [{ role: 'Demo producer', detail: '', rationale: '', dependsOn: [] }],
      autoMerge: true,
      sequential: false,
      setupCommand: '',
      verifyCommand: `node -e "require('fs').accessSync('demo.webm')"`,
    });
    service.start();
    const task = () => service.snapshot().run!.tasks[0];
    await expect.poll(() => task().error || task().phase, { timeout: 60_000 }).toBe('review');
    await service.integrate(task().id);
    const folder = await service.verifiedDelivery();
    await page.goto(pathToFileURL(path.join(folder, 'demo.webm')).href);
    const video = page.locator('video');
    await video.evaluate(async (element: HTMLVideoElement) => {
      element.muted = true;
      await element.play();
    });
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
      .toBeGreaterThan(0);
    expect(fs.existsSync(path.join(repo, 'demo.webm'))).toBe(false);
  } finally {
    await page.goto('about:blank');
    await service.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
