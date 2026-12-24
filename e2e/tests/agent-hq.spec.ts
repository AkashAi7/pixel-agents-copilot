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

/** Writes a session the way the Copilot agent does. */
function agentSession(home: string, name: string, cwd: string, client: string) {
  const folder = path.join(home, '.copilot', 'session-state', name);
  fs.mkdirSync(folder, { recursive: true });
  const describe = (title: string) =>
    fs.writeFileSync(
      path.join(folder, 'workspace.yaml'),
      `id: ${name}\ncwd: ${cwd}\nclient_name: ${client}\nname: "${title}"\n`,
    );
  describe(name);
  const emit = (type: string, data = {}) =>
    fs.appendFileSync(path.join(folder, 'events.jsonl'), `${JSON.stringify({ type, data })}\n`);
  emit('session.start', { sessionId: name });
  return { emit, describe };
}

test('Agent HQ calls for attention before its panel was ever opened', async ({}, testInfo) => {
  test.setTimeout(180_000);
  const session = await launchVSCode(testInfo.title);
  const { window } = session;
  try {
    await waitForWorkbench(window);
    // Extensions start only after VS Code itself has settled, which is slow on a busy machine.
    const status = window.locator('.statusbar-item').filter({ hasText: /agents?\b/ });
    const agent = agentSession(
      session.tmpHome,
      'Plan the release',
      session.workspaceDir,
      'vscode-agent-host',
    );
    agent.emit('user.message', { content: 'Plan the next release' });
    await expect(status).toContainText('1 agent working', { timeout: 90_000 });
    agent.emit('permission.requested', { requestId: 'permission' });
    await expect(status).toContainText('1 agent needs you', { timeout: 15_000 });
    const toast = window
      .locator('.notification-toast')
      .filter({ hasText: 'Plan the release: Needs your approval' });
    await expect(toast).toBeVisible();
    // Nobody here uses Claude Code, so its settings folder must not appear.
    expect(fs.existsSync(path.join(session.tmpHome, '.claude'))).toBe(false);

    // The second round starts from a panel that was opened before and then hidden.
    for (const round of [1, 2]) {
      await toast.getByRole('button', { name: 'Open' }).click();
      const hq = await getPixelAgentsFrame(window);
      await expect(hq.getByRole('region', { name: 'You asked' })).toContainText(
        'Plan the next release',
      );
      if (round === 2) break;
      agent.emit('permission.completed', { requestId: 'permission' });
      await window.keyboard.press('ControlOrMeta+J');
      await expect(window.locator('.part.panel')).toBeHidden();
      await expect(status).toContainText('1 agent working', { timeout: 15_000 });
      agent.emit('permission.requested', { requestId: 'permission' });
      await expect(toast).toBeVisible({ timeout: 15_000 });
    }
  } finally {
    await session.cleanup();
  }
});

test('Agent HQ picks its terminals up again after a window reload', async ({}, testInfo) => {
  test.setTimeout(300_000);
  const session = await launchVSCode(testInfo.title);
  const { window } = session;
  try {
    await waitForWorkbench(window);
    await openPixelAgentsPanel(window);
    const hq = await getPixelAgentsFrame(window);
    await clickAddAgent(hq);
    await hq.getByRole('radio', { name: 'Claude Code' }).check();
    await hq.getByRole('button', { name: 'Start agent' }).click();
    const status = window.locator('.statusbar-item').filter({ hasText: /\b1 agent\b/ });
    await expect(status).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => fs.existsSync(session.mockLogFile), { timeout: 90_000 }).toBe(true);
    await window.waitForTimeout(3_000);

    await window.keyboard.press('F1');
    await window.keyboard.type('Developer: Reload Window');
    await window.waitForTimeout(500);
    await window.keyboard.press('Enter');
    await expect(status).toBeHidden({ timeout: 20_000 });
    await waitForWorkbench(window);
    await expect(status).toBeVisible({ timeout: 60_000 });
    await openPixelAgentsPanel(window);
    const again = await getPixelAgentsFrame(window);
    await expect(again.getByRole('button', { name: /^Claude Code #1:/ })).toBeVisible();
  } finally {
    await session.cleanup();
  }
});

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

test('Agent HQ runs a custom command and reports how it ended', async ({}, testInfo) => {
  test.setTimeout(240_000);
  const session = await launchVSCode(testInfo.title);
  const { window } = session;
  try {
    await waitForWorkbench(window);
    await openPixelAgentsPanel(window);
    let hq = await getPixelAgentsFrame(window);
    for (const [name, code] of [
      ['Passing job', 0],
      ['Failing job', 3],
    ] as const) {
      await clickAddAgent(hq);
      const dialog = hq.getByRole('dialog', { name: 'Add agent' });
      await expect(dialog.getByText(/room/i)).toHaveCount(0);
      await dialog.getByRole('radio', { name: 'Custom command' }).check();
      await dialog.getByLabel('Command', { exact: true }).fill(`node -e "process.exit(${code})"`);
      await dialog.getByLabel('Name (optional)').fill(name);
      await dialog.getByRole('button', { name: 'Start agent' }).click();
      // Starting a terminal reveals the terminal panel, which hides HQ.
      await expect(window.locator('.terminal-wrapper.active')).toBeVisible({ timeout: 20_000 });
      await openPixelAgentsPanel(window);
      hq = await getPixelAgentsFrame(window);
    }
    await expect(hq.getByRole('button', { name: 'Passing job: Session ended' })).toBeVisible({
      timeout: 60_000,
    });
    await expect(
      hq.getByRole('button', { name: /^Failing job: Stopped with an error/ }),
    ).toBeVisible({ timeout: 60_000 });
  } finally {
    await session.cleanup();
  }
});

test('Agent HQ follows this workspace’s Copilot chats and leaves the others out', async ({}, testInfo) => {
  test.setTimeout(120_000);
  const session = await launchVSCode(testInfo.title);
  const { window } = session;
  try {
    await waitForWorkbench(window);
    await openPixelAgentsPanel(window);
    const hq = await getPixelAgentsFrame(window);
    const storage = path.join(
      path.dirname(session.tmpHome),
      'userdata',
      'User',
      'workspaceStorage',
    );
    const [workspace] = fs
      .readdirSync(storage)
      .filter((entry) => fs.existsSync(path.join(storage, entry, 'workspace.json')));
    const chat = (folder: string, name: string) => {
      const file = path.join(storage, folder, 'chatSessions', `${name}.jsonl`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      return (kind: number, k: unknown[], v: unknown) =>
        fs.appendFileSync(file, `${JSON.stringify({ kind, k, v })}\n`);
    };
    const ask = [{ requestId: 'request' }];

    const unused = chat(workspace, 'unused');
    unused(1, ['inputState', 'inputText'], 'typed but never sent, so this is not an agent yet');
    const other = chat('another-workspace', 'other');
    other(1, ['customTitle'], 'Other workspace chat');
    other(2, ['requests'], ask);
    const mine = chat(workspace, 'mine');
    mine(1, ['customTitle'], 'Fix the login test');
    mine(2, ['requests'], ask);

    const card = (name: RegExp) => hq.getByRole('button', { name });
    await expect(card(/^Fix the login test: Working…/)).toBeVisible({ timeout: 20_000 });
    mine(1, ['requests', 0, 'modelState'], { value: 4 });
    await expect(card(/^Fix the login test: Needs your approval/)).toBeVisible();
    mine(1, ['requests', 0, 'modelState'], { value: 1 });
    await expect(card(/^Fix the login test: Done. Your turn./)).toBeVisible();
    await expect(hq.getByRole('heading', { name: 'Live sessions · 1' })).toBeVisible();

    await card(/^Fix the login test/).click();
    await hq.getByRole('button', { name: 'Hide from HQ' }).click();
    await expect(card(/^Fix the login test/)).toHaveCount(0);
    mine(2, ['requests'], ask);
    unused(1, ['customTitle'], 'Now in use');
    unused(2, ['requests'], ask);
    await expect(card(/^Now in use: Working…/)).toBeVisible({ timeout: 20_000 });
    await expect(hq.getByRole('heading', { name: 'Live sessions · 1' })).toBeVisible();

    // Newer chats and the Copilot CLI keep their sessions in the home directory instead.
    const agent = agentSession(
      session.tmpHome,
      'Plan the release',
      session.workspaceDir,
      'vscode-agent-host',
    );
    const elsewhere = agentSession(
      session.tmpHome,
      'Elsewhere',
      path.dirname(session.workspaceDir),
      'github/cli',
    );
    agent.emit('user.message');
    elsewhere.emit('user.message');
    await expect(card(/^Plan the release: Working…/)).toBeVisible({ timeout: 20_000 });
    agent.emit('tool.execution_start', {
      toolCallId: 'tool',
      toolName: 'view',
      arguments: { path: 'src/notes.md' },
    });
    await expect(card(/^Plan the release: Reading notes\.md/)).toBeVisible();
    agent.emit('permission.requested', { requestId: 'permission' });
    await expect(card(/^Plan the release: Needs your approval/)).toBeVisible();
    agent.emit('permission.completed', { requestId: 'permission' });
    agent.emit('tool.execution_complete', { toolCallId: 'tool' });
    agent.describe('Release: plan');
    agent.emit('session.usage_checkpoint');
    await expect(card(/^Release: plan: Done. Your turn./)).toBeVisible();
    await expect(card(/^Elsewhere/)).toHaveCount(0);
    await expect(hq.getByRole('heading', { name: 'Live sessions · 2' })).toBeVisible();

    await hq.getByRole('button', { name: 'Settings' }).click();
    await hq.getByRole('checkbox', { name: 'Show sessions from all workspaces' }).check();
    await expect(card(/^Elsewhere: Working…/)).toBeVisible({ timeout: 20_000 });
  } finally {
    await session.cleanup();
  }
});

test('Agent HQ prepares a local Agensh board before start approval', async ({}, testInfo) => {
  const session = await launchVSCode(testInfo.title);
  try {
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
    await waitForWorkbench(session.window);
    await openPixelAgentsPanel(session.window);
    const frame = await getPixelAgentsFrame(session.window);
    await frame.getByRole('button', { name: 'Write tickets myself' }).click();
    await frame.getByLabel('Goal and acceptance criteria').fill('Check the board');
    await frame.getByLabel('Tickets, one per line').fill('One\nTwo');
    await frame.getByLabel('Verification command').fill('node --version');
    await frame.getByLabel(/Share a local Agensh board/).check();
    await frame.getByRole('button', { name: 'Create & start' }).click();
    const file = path.join(session.workspaceDir, '.git', 'pixel-factory', 'state.json');
    await expect
      .poll(() => fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).run, {
        timeout: 20000,
      })
      .toMatchObject({ agensh: true, status: 'paused', peerNotes: [] });
    await session.window.keyboard.press('Escape');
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
    await expect(hqFrame.getByRole('dialog', { name: 'Add agent' })).toBeVisible();
    await hqFrame.getByRole('radio', { name: 'Claude Code' }).check();
    await hqFrame.getByLabel('Task (optional)').fill('Summarize this & report back');
    await hqFrame.getByRole('button', { name: 'Start agent' }).click();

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

    expect(fs.existsSync(path.join(session.workspaceDir, '.squad'))).toBe(false);

    // Sending focuses the terminal so the user can read the reply there.
    await openPixelAgentsPanel(window);
    const goalFrame = await getPixelAgentsFrame(window);
    await goalFrame.getByLabel('Goal and acceptance criteria').fill('Prepare a local ticket');
    await goalFrame.getByRole('button', { name: 'Write tickets myself' }).click();
    await goalFrame.getByLabel('Tickets, one per line').fill('Inspect the fixture');
    // The fixture repository has no test command to detect.
    await goalFrame.getByLabel('Verification command').fill('git status');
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
