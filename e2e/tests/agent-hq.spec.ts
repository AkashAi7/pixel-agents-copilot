/**
 * E2E: Agent HQ's user-facing flow in a real VS Code window.
 *
 * This intentionally covers the extension host, webview, VS Code terminal,
 * and the mocked Claude process together. The factory UI contract is covered
 * separately by e2e/factory/hq.spec.ts.
 */
import { expect, test } from '@playwright/test';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

import { launchVSCode, waitForWorkbench } from '../helpers/launch';
import { clickAddAgent, getPixelAgentsFrame, openPixelAgentsPanel } from '../helpers/webview';

test('Agent HQ explains an empty window without offering a broken chat or goal', async ({}, testInfo) => {
  const session = await launchVSCode(testInfo.title, { emptyWindow: true });
  try {
    await waitForWorkbench(session.window);
    await openPixelAgentsPanel(session.window);
    const hq = await getPixelAgentsFrame(session.window);
    await expect(hq.getByRole('status')).toContainText('Open a Git repository');
    await expect(hq.getByRole('button', { name: 'Open Git folder…' })).toBeEnabled();
    await expect(hq.getByRole('button', { name: /^Dev A:/ })).toBeDisabled();
    await expect(hq.getByLabel('Goal and acceptance criteria')).toHaveCount(0);
    await expect(hq.getByRole('button', { name: '+ Agent', exact: true })).toBeEnabled();
  } finally {
    await session.cleanup();
  }
});

test('Agent HQ opens settings in place and messages an individual agent', async ({}, testInfo) => {
  const session = await launchVSCode(testInfo.title);
  const { window, mockLogFile } = session;
  const runVideo = window.video();

  test.setTimeout(120_000);

  try {
    await waitForWorkbench(window);
    await openPixelAgentsPanel(window);

    const frame = await getPixelAgentsFrame(window);
    await expect(frame.locator('.hq-brand')).toContainText('Team HQ');
    await expect(frame.getByRole('button', { name: 'Office', exact: true })).toHaveCount(0);
    const avatar = frame.getByRole('button', { name: /^Dev A:/ }).locator('canvas');
    await expect
      .poll(() =>
        avatar.evaluate((canvas: HTMLCanvasElement) =>
          canvas
            .getContext('2d')
            ?.getImageData(0, 0, canvas.width, canvas.height)
            .data.some((value, index) => index % 4 === 3 && value > 0),
        ),
      )
      .toBe(true);

    await expect(frame.getByRole('status')).toContainText(/not a git repository/i);
    expect(fs.existsSync(path.join(session.workspaceDir, '.squad'))).toBe(false);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: session.workspaceDir });
    git('init', '--quiet');
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@localhost',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--allow-empty',
      '-qm',
      'Fixture',
    );
    await frame.getByRole('button', { name: 'Try again' }).click();
    await frame.getByText('Working folders', { exact: true }).click();
    await expect(frame.locator('.hq-folders')).toContainText(session.workspaceDir);
    await frame.getByRole('button', { name: /^Dev A:/ }).click();
    await expect(frame.getByText('Direct chat with Dev A.', { exact: false })).toBeVisible();
    await frame.getByRole('button', { name: 'Back to whiteboard' }).click();

    await expect(frame.getByRole('button', { name: 'Layout', exact: true })).toHaveCount(0);
    await frame.getByRole('button', { name: 'Settings' }).click();
    await expect(frame.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await frame.getByRole('button', { name: 'Close settings' }).click();
    const hqFrame = await getPixelAgentsFrame(window);
    await expect(hqFrame.locator('.hq-brand')).toContainText('Team HQ');

    await clickAddAgent(hqFrame);
    await expect(hqFrame.getByRole('heading', { name: 'Spawn Agent', exact: true })).toBeVisible();
    await hqFrame.getByRole('button', { name: /Claude Code \(CLI\)/ }).click();
    await hqFrame.getByRole('button', { name: 'Launch Agent' }).click();

    await expect
      .poll(
        () => {
          try {
            return fs.readFileSync(mockLogFile, 'utf8').trim().length > 0;
          } catch {
            return false;
          }
        },
        {
          message: `Expected the mock Claude process to start and write ${mockLogFile}`,
          timeout: 20_000,
          intervals: [500, 1000],
        },
      )
      .toBe(true);

    // Starting a terminal intentionally focuses the VS Code terminal panel.
    // Reopen Pixel Agents before interacting with the live-agent drawer.
    await openPixelAgentsPanel(window);
    const liveFrame = await getPixelAgentsFrame(window);
    const liveDesk = liveFrame.locator('li.hq-desk-live button').first();
    await expect(liveDesk).toBeVisible({ timeout: 20_000 });
    await liveDesk.click();

    const details = liveFrame.getByRole('complementary', { name: 'Details' });
    const sessionId = /session-id=([\w-]+)/.exec(fs.readFileSync(mockLogFile, 'utf8'))?.[1];
    expect(sessionId).toBeTruthy();
    const inbox = path.join(path.dirname(mockLogFile), `${sessionId}.stdin`);
    const message = details.getByRole('textbox');
    await message.fill('Please inspect this change.');
    await details.getByRole('button', { name: 'Send' }).click();

    await expect
      .poll(() => (fs.existsSync(inbox) ? fs.readFileSync(inbox, 'utf8').trim() : ''), {
        timeout: 15_000,
        message: 'Selected CLI session should receive the exact message',
      })
      .toBe('Please inspect this change.');

    // Sending focuses the terminal so the user can read the reply there.
    await openPixelAgentsPanel(window);
    const goalFrame = await getPixelAgentsFrame(window);
    await goalFrame.getByLabel('Goal and acceptance criteria').fill('Prepare a local ticket');
    await goalFrame.getByRole('button', { name: 'Write tickets myself' }).click();
    await goalFrame.getByLabel('Tickets, one per line').fill('Inspect the fixture');
    await goalFrame.getByRole('button', { name: 'Create & start' }).click();
    const stateFile = path.join(session.workspaceDir, '.git', 'pixel-factory', 'state.json');
    await expect
      .poll(() => fs.existsSync(stateFile) && JSON.parse(fs.readFileSync(stateFile, 'utf8')).run)
      .toMatchObject({
        goal: 'Prepare a local ticket',
        status: 'paused',
        tasks: [{ title: 'Inspect the fixture', phase: 'queued', attempt: 0 }],
      });
    await window.keyboard.press('Escape');
  } finally {
    const screenshotPath = path.join(
      __dirname,
      '../../test-results/e2e',
      `agent-hq-final-${Date.now()}.png`,
    );
    try {
      fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
      await window.screenshot({ path: screenshotPath });
      await testInfo.attach('final-screenshot', {
        path: screenshotPath,
        contentType: 'image/png',
      });
    } catch {
      // Screenshot evidence is best-effort; cleanup must still run.
    }

    await session.cleanup();

    if (runVideo) {
      try {
        const videoPath = testInfo.outputPath('run-video.webm');
        await runVideo.saveAs(videoPath);
        await testInfo.attach('run-video', {
          path: videoPath,
          contentType: 'video/webm',
        });
      } catch {
        // Video attachment is best-effort.
      }
    }
  }
});
