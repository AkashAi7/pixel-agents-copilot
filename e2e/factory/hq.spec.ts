import { expect, type Page, test } from '@playwright/test';

import type { FactoryState } from '../../shared/factory.js';
import { applyLiveMessage, type LiveAgent, type LiveMessage } from '../../shared/liveAgents.js';

const now = Date.now();
const running: FactoryState = {
  version: 1,
  directories: { repository: 'C:\\repo', storage: 'C:\\repo\\.git\\pixel-factory' },
  activity: { second: { text: 'Editing file: parser.ts', timestamp: now } },
  run: {
    id: 'browser-fixture',
    goal: 'Browser validation fixture (not a live run)',
    summary: 'Parser first, then the interface.',
    status: 'running',
    autoMerge: false,
    baseRevision: 'abc123',
    branch: 'pixel-factory/fixture/integration',
    worktree: 'fixture',
    createdAt: now - 60_000,
    setupCommand: '',
    verifyCommand: 'npm test',
    decisions: [
      {
        id: 'decision',
        title: 'Keep parsing pure',
        rationale: 'Both tickets share one contract.',
        alternatives: 'Parse inside the UI',
        scale: 'major',
        source: 'planner',
        timestamp: now - 59_000,
      },
    ],
    findings: [],
    tasks: [
      {
        id: 'first',
        title: 'Implement parser',
        role: 'backend',
        rationale: 'Everything else depends on parsing.',
        phase: 'review',
        attempt: 1,
        worker: 1,
        worktree: 'C:\\repo\\.git\\pixel-factory\\fixture\\first-1',
        dependsOn: [],
        revision: 'rev1',
        changes: { files: ['src/parser.ts'], insertions: 12, deletions: 3 },
        evidence: {
          command: 'npm test',
          exitCode: 0,
          revision: 'rev1',
          log: 'x',
          finishedAt: now - 10_000,
        },
        thread: [
          {
            id: 'answer',
            from: 'agent',
            kind: 'summary',
            worker: 1,
            text: 'Parser handles empty input now.',
            timestamp: now - 11_000,
          },
        ],
      },
      {
        id: 'second',
        title: 'Validate interface',
        phase: 'working',
        attempt: 1,
        worker: 2,
        dependsOn: [],
      },
      {
        id: 'third',
        title: 'Integrate follow-up',
        phase: 'queued',
        attempt: 0,
        dependsOn: ['first'],
      },
    ],
  },
};

const proposal: FactoryState = {
  version: 1,
  run: null,
  proposal: {
    goal: 'Improve parser correctness',
    summary: 'Three steps',
    setupCommand: '',
    verifyCommand: 'npm test',
    createdAt: now,
    tasks: [
      { title: 'A', detail: '', role: 'x', rationale: '', dependsOn: [] },
      { title: 'B', detail: '', role: 'y', rationale: '', dependsOn: [0] },
      { title: 'C', detail: '', role: 'z', rationale: '', dependsOn: [0, 1] },
    ],
    decisions: [
      { title: 'Split by file', rationale: 'Parallel', alternatives: '', scale: 'medium' },
    ],
  },
};

const completed: FactoryState = {
  ...running,
  run: {
    ...running.run!,
    status: 'completed',
    tasks: running.run!.tasks.map((task) => ({ ...task, phase: 'done' })),
  },
};

/** Emulates the extension bridge, capturing commands and replying with `state`. */
async function bridge(page: Page, state: FactoryState) {
  if (!state.run) state = { suggested: { setupCommand: '', verifyCommand: 'npm test' }, ...state };
  const messages: Array<Record<string, unknown>> = [];
  await page.exposeFunction('captureFactoryCommand', (message: Record<string, unknown>) =>
    messages.push(message),
  );
  await page.addInitScript((reply) => {
    Object.defineProperty(window, 'acquireVsCodeApi', {
      value: () => ({
        postMessage: (message: { type: string }) => {
          void Reflect.get(window, 'captureFactoryCommand')(message);
          if (message.type === 'factoryCommand') {
            window.postMessage({ type: 'factoryState', state: reply }, '*');
          }
        },
      }),
    });
  }, state);
  return (all = false) =>
    all ? messages : messages.filter((message) => message.type === 'factoryCommand');
}

/** Plays the extension host: applies session changes and publishes the result. */
function live(page: Page) {
  let agents: LiveAgent[] = [];
  return async (...messages: LiveMessage[]) => {
    for (const message of messages) agents = applyLiveMessage(agents, message, Date.now());
    await page.evaluate(
      (next) => window.postMessage({ type: 'agents', agents: next }, '*'),
      agents,
    );
  };
}

test('shows a session’s activity, exchange and changed files', async ({ page }) => {
  const commands = await bridge(page, { version: 1, run: null });
  await page.goto('/');
  await expect(page.getByText(/appear here on their own/)).toBeVisible();
  const send = live(page);
  const reply = `Added the export.\n${'Detail. '.repeat(100)}The end.`;
  await send(
    {
      type: 'agentCreated',
      id: 42,
      label: 'Add CSV export',
      agentSource: 'copilot',
      isExternal: true,
      workingDirectory: 'C:\\work\\shop',
    },
    { type: 'agentRecap', id: 42, prompt: 'Export the filtered rows', reply },
    { type: 'agentRecap', id: 42, files: ['C:\\work\\shop\\src\\export.ts'] },
    { type: 'agentToolStart', id: 42, toolId: 'read', status: 'Reading source' },
  );
  await expect(page.getByRole('heading', { name: 'Live sessions · 1' })).toBeVisible();
  await page.getByRole('button', { name: 'Add CSV export: Reading source' }).click();
  const details = page.getByRole('complementary', { name: 'Details' });
  await expect(details.getByRole('region', { name: 'You asked' })).toContainText('filtered rows');
  const latest = details.getByRole('region', { name: 'Latest reply' });
  await expect(latest).not.toContainText('The end.');
  await latest.getByRole('button', { name: 'Show more' }).click();
  await expect(latest).toContainText('The end.');
  await details.getByRole('button', { name: 'src\\export.ts' }).click();
  await expect
    .poll(() => commands(true).at(-1))
    .toEqual({ type: 'openFile', id: 42, path: 'C:\\work\\shop\\src\\export.ts' });

  await send({ type: 'agentRecap', id: 42, prompt: 'Now add tests' });
  await expect(latest).toHaveCount(0);
  await send({ type: 'agentClosed', id: 42 });
  await expect(details.getByText('This session is no longer open.')).toBeVisible();
  await expect(page.getByText(/appear here on their own/)).toBeVisible();
});

test('the host can open a session or the add dialog', async ({ page }) => {
  await bridge(page, { version: 1, run: null });
  await page.goto('/');
  await live(page)({ type: 'agentCreated', id: 7, label: 'Claude Code #1' });
  await page.evaluate(() => window.postMessage({ type: 'selectAgent', id: 7 }, '*'));
  await expect(page.getByRole('heading', { name: 'Claude Code #1 · Claude Code' })).toBeVisible();
  await page.evaluate(() => window.postMessage({ type: 'addAgent' }, '*'));
  await expect(page.getByRole('dialog', { name: 'Add agent' })).toBeVisible();
});

test('adding an agent never asks for a room and reports what happened', async ({ page }) => {
  const commands = await bridge(page, { version: 1, run: null });
  await page.goto('/');
  const open = page.getByRole('button', { name: '+ Agent' });
  const dialog = page.getByRole('dialog', { name: 'Add agent' });
  const reply = (error?: string, requestId = commands(true).at(-1)?.requestId) =>
    page.evaluate(
      (result) => {
        window.postMessage({ type: 'agentLaunchResult', ...result }, '*');
      },
      { error, requestId },
    );

  await open.click();
  await expect(dialog.getByText(/room|office/i)).toHaveCount(0);
  await expect(dialog.getByRole('combobox')).toHaveCount(0);
  await expect(dialog.getByRole('radio', { name: 'Copilot Chat' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(dialog.getByRole('radio', { name: 'Claude Code' })).toBeChecked();
  await dialog.getByLabel('Task (optional)').fill('Fix the login test');
  await dialog.getByRole('button', { name: 'Start agent' }).click();
  await expect
    .poll(() => commands(true).at(-1))
    .toMatchObject({ type: 'launchAgent', target: 'claude', task: 'Fix the login test' });

  await expect(dialog.getByRole('button', { name: 'Starting…' })).toBeDisabled();
  await reply(undefined, 'an-earlier-launch');
  await expect(dialog.getByRole('button', { name: 'Starting…' })).toBeVisible();
  await reply('Copilot Chat is not available.');
  await expect(dialog.getByRole('alert')).toHaveText('Copilot Chat is not available.');
  await expect(dialog.getByLabel('Task (optional)')).toHaveValue('Fix the login test');

  await dialog.getByRole('radio', { name: 'Custom command' }).check();
  await expect(dialog.getByRole('button', { name: 'Start agent' })).toBeDisabled();
  await dialog.getByLabel('Command', { exact: true }).fill('python run.py');
  await dialog.getByRole('button', { name: 'Start agent' }).click();
  await expect
    .poll(() => commands(true).at(-1))
    .toMatchObject({ type: 'launchAgent', target: 'custom', command: 'python run.py', name: '' });
  await reply();
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();

  for (const [width, height] of [
    [1400, 220],
    [320, 300],
  ]) {
    await page.setViewportSize({ width, height });
    await open.click();
    await expect(dialog.getByRole('button', { name: 'Start agent' })).toBeInViewport({ ratio: 1 });
    await dialog.getByLabel('Task (optional)').scrollIntoViewIfNeeded();
    await expect(dialog.getByLabel('Task (optional)')).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
});

test('live sessions say what they need, stay distinguishable and can be dismissed', async ({
  page,
}) => {
  const commands = await bridge(page, { version: 1, run: null });
  await page.goto('/');
  const send = live(page);
  const card = (name: string | RegExp) => page.getByRole('button', { name });
  await expect(page.getByLabel('Goal and acceptance criteria')).toBeVisible();
  const chat = { type: 'agentCreated', agentSource: 'copilot', isExternal: true };
  await send({ ...chat, id: 1, label: 'Fix login' });
  await send({ ...chat, id: 2 });
  await send({ ...chat, id: 3 });
  await expect(card('Copilot Chat (2): No recent activity')).toBeVisible();
  await expect(card('Copilot Chat (3): No recent activity')).toBeVisible();

  await send({ type: 'agentStatus', id: 1, status: 'active' });
  await expect(card('Fix login: Working…')).toBeVisible();
  await send({ type: 'agentToolPermission', id: 1 });
  await expect(card('Fix login: Needs your approval')).toBeVisible();
  await send({ type: 'agentToolPermissionClear', id: 1 });
  await send({ type: 'agentStatus', id: 1, status: 'waiting' });
  await expect(card('Fix login: Done. Your turn.')).toBeVisible();
  await send({ type: 'agentRenamed', id: 1, label: 'Fix sign-in' });
  await card(/^Fix sign-in:/).click();
  await page.getByRole('button', { name: 'Hide from HQ' }).click();
  await expect.poll(() => commands(true).at(-1)).toEqual({ type: 'closeAgent', id: 1 });

  await send({ type: 'agentCreated', id: 4, label: 'Claude Code #1', agentType: 'claude-cli' });
  await send({ type: 'agentStatus', id: 4, status: 'failed' });
  await card(/^Claude Code #1: Stopped with an error/).click();
  await expect(page.getByRole('button', { name: 'Close terminal…' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message Claude Code #1' })).toHaveCount(0);
});

test('re-planning shows progress and cancelling keeps the plan and goal', async ({ page }) => {
  const commands = await bridge(page, { version: 1, run: null });
  await page.goto('/');
  const show = (state: FactoryState) =>
    page.evaluate((next) => window.postMessage({ type: 'factoryState', state: next }, '*'), state);
  const goal = page.getByLabel('Goal and acceptance criteria');
  const planning = { goal: 'Improve parser correctness', startedAt: now };
  await goal.fill('Improve parser correctness');
  await show({ version: 1, run: null, planning });
  await expect(goal).toBeHidden();
  await page.getByRole('button', { name: 'Cancel planning' }).click();
  await expect.poll(() => commands().at(-1)?.action).toBe('cancelPlan');
  await expect(goal).toHaveValue('Improve parser correctness');

  await show(proposal);
  await page.getByRole('button', { name: 'Remove PIX-2' }).click();
  await show({ ...proposal, planning });
  await expect(page.getByRole('region', { name: 'Proposed plan' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Cancel planning' })).toBeVisible();
  await show(proposal);
  await expect(page.getByLabel('Specialist for PIX-2')).toBeVisible();
  await expect(page.getByLabel('Specialist for PIX-3')).toHaveCount(0);
});

test('asks for a check command when the repository has none', async ({ page }) => {
  await bridge(page, {
    version: 1,
    run: null,
    suggested: { setupCommand: '', verifyCommand: '' },
  });
  await page.goto('/');
  await page.getByLabel('Goal and acceptance criteria').fill('Write a guide');
  await expect(page.getByText(/No test command was found/)).toBeVisible();
  const plan = page.getByRole('button', { name: 'Ask Tech Lead to plan' });
  await expect(plan).toBeDisabled();
  await page.getByLabel('Verification command').fill('make check');
  await expect(plan).toBeEnabled();
});

test('keeps settings focused on sessions without leaving Team HQ', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toContainText('requires the VS Code extension');
  await expect(
    page.getByRole('button', { name: /Tech Lead: What should we build next/ }),
  ).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Office' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Layout', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(
    dialog.getByRole('checkbox', { name: 'Show sessions from all workspaces' }),
  ).toBeVisible();
  await expect(dialog.getByText(/layout|furniture|asset directory|room/i)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Settings' })).toBeFocused();
  await expect(page.getByRole('heading', { name: 'Team setup' })).toBeVisible();
  await expect(page.getByLabel('Goal and acceptance criteria')).toHaveCount(0);
});

test('the goal form fits a short panel and asks the lead to plan or creates tickets', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 300 });
  const commands = await bridge(page, { version: 1, run: null });
  await page.goto('/');
  await page.getByLabel('Goal and acceptance criteria').fill('Improve parser correctness');
  const plan = page.getByRole('button', { name: 'Ask Tech Lead to plan' });
  await plan.scrollIntoViewIfNeeded();
  await plan.click();
  expect(commands()).toContainEqual({
    type: 'factoryCommand',
    action: 'plan',
    draft: { goal: 'Improve parser correctness', setupCommand: '', verifyCommand: 'npm test' },
  });
  await page.getByRole('button', { name: 'Write tickets myself' }).click();
  await page.getByLabel('Tickets, one per line').fill('Handle empty inputs\nAdd checks');
  await page.getByRole('button', { name: 'Create & start' }).click();
  expect(commands()).toContainEqual({
    type: 'factoryCommand',
    action: 'create',
    start: true,
    draft: {
      goal: 'Improve parser correctness',
      setupCommand: '',
      verifyCommand: 'npm test',
      sequential: false,
      autoMerge: false,
      tasks: ['Handle empty inputs', 'Add checks'],
    },
  });
});

test('assigns design and demo specialists in delivery order', async ({ page }) => {
  const commands = await bridge(page, { version: 1, run: null });
  await page.goto('/');
  await page.getByLabel('Goal and acceptance criteria').fill('Launch the product page');
  await page.getByRole('button', { name: 'Write tickets myself' }).click();
  await page.getByLabel('Tickets, one per line').fill('Design the page\nRecord a tour');
  await page.getByLabel('Specialist for PIX-1').selectOption('Designer');
  await page.getByLabel('Specialist for PIX-2').selectOption('Demo producer');
  await page.getByLabel('Tickets, one per line').fill('Design the landing page\nRecord a tour');
  await page.getByLabel('Run in order after each local merge').check();
  await page.getByLabel(/Share a local Agensh board/).check();
  await page.getByRole('button', { name: /^Tech Lead:/ }).click();
  await expect(page.getByRole('textbox', { name: 'Message Tech Lead' })).toBeVisible();
  await page.getByRole('button', { name: 'Back to whiteboard' }).click();
  await expect(page.getByLabel('Goal and acceptance criteria')).toHaveValue(
    'Launch the product page',
  );
  await page.getByRole('button', { name: 'Create & start' }).click();
  await expect
    .poll(() => commands().at(-1))
    .toMatchObject({
      action: 'create',
      draft: {
        agensh: true,
        sequential: true,
        plan: [{ role: 'Designer' }, { role: 'Demo producer' }],
      },
    });
});

test('idle members have distinct chats; selecting or messaging one never starts delivery', async ({
  page,
}) => {
  const commands = await bridge(page, {
    version: 1,
    run: null,
    engineerCount: 3,
    conversations: {
      devA: [
        { id: 'one', kind: 'answer', from: 'agent', text: 'Only in Dev A chat', timestamp: now },
      ],
    },
  });
  await page.goto('/');
  for (const [member, name] of [
    ['devA', 'Dev A'],
    ['devB', 'Dev B'],
    ['devC', 'Dev C'],
    ['lead', 'Tech Lead'],
    ['ci', 'CI'],
  ]) {
    await page.getByRole('button', { name: new RegExp(`^${name}:`) }).click();
    await expect(page.getByText('Only in Dev A chat')).toHaveCount(member === 'devA' ? 1 : 0);
    const box = page.getByRole('textbox', { name: `Message ${name}` });
    await box.fill(`Hello ${name}`);
    await box.press('Enter');
    await expect
      .poll(() => commands().at(-1))
      .toEqual({ type: 'factoryCommand', action: 'askMember', member, text: `Hello ${name}` });
  }
  expect(commands().every(({ action }) => action === 'state' || action === 'askMember')).toBe(true);
  await page.getByLabel('Concurrent engineers').selectOption('8');
  await expect
    .poll(() => commands().at(-1))
    .toEqual({ type: 'factoryCommand', action: 'teamSize', count: 8 });
});

test('opens an individual live agent drawer and sends a direct message', async ({ page }) => {
  const commands = await bridge(page, { version: 1, run: null });
  await page.goto('/');
  await expect(
    page.getByRole('button', { name: /Tech Lead: What should we build next/ }),
  ).toBeVisible();
  await live(page)({
    type: 'agentCreated',
    id: 42,
    folderName: 'Live Agent',
    agentSource: 'claude',
    agentType: 'claude-cli',
    workingDirectory: 'C:\\my-project',
  });

  const desk = page.getByRole('button', { name: /Live Agent:/ });
  await expect(desk).toBeVisible();
  await desk.click();
  const details = page.getByRole('complementary', { name: 'Details' });
  const input = details.getByRole('textbox', { name: 'Message Live Agent' });
  await expect(details.getByText('C:\\my-project', { exact: true })).toBeVisible();
  await input.fill('Please inspect this change.');
  await details.getByRole('button', { name: 'Send' }).click();
  expect(commands(true)).toContainEqual({
    type: 'messageAgent',
    id: 42,
    text: 'Please inspect this change.',
  });
});

test('opens verified result files from a completed run', async ({ page }) => {
  const commands = await bridge(page, completed);
  await page.goto('/');
  const openResults = page.getByRole('button', { name: 'Open results' });
  await expect(page.getByRole('region', { name: 'Delivery' })).toContainText(
    completed.run!.worktree,
  );
  await page.getByRole('button', { name: 'Open folder in VS Code' }).click();
  await expect.poll(() => commands().at(-1)?.action).toBe('openDelivery');
  await page.getByText(/Agent insights/).click();
  await page.getByRole('button', { name: 'Open run audit' }).click();
  await expect.poll(() => commands().at(-1)?.action).toBe('audit');
  await expect(openResults).toBeVisible();
  await openResults.click();
  expect(commands()).toContainEqual({
    type: 'factoryCommand',
    action: 'openResult',
  });
});

test('observed Copilot opens only the selected session; transcript-only agents have no send control', async ({
  page,
}) => {
  const commands = await bridge(page, { version: 1, run: null });
  await page.goto('/');
  await expect(page.getByLabel('Goal and acceptance criteria')).toBeVisible();
  await live(page)(
    ...[
      { id: 7, folderName: 'First chat', agentSource: 'copilot' },
      { id: 8, folderName: 'Second chat', agentSource: 'copilot' },
      { id: 9, folderName: 'Transcript', agentSource: 'claude' },
    ].map((agent) => ({ type: 'agentCreated', isExternal: true, ...agent })),
  );
  await page.getByRole('button', { name: /^Second chat:/ }).click();
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Open conversation' }).click();
  expect(commands(true)).toContainEqual({ type: 'focusAgent', id: 8 });
  await page.getByRole('button', { name: /^Transcript:/ }).click();
  await expect(page.getByText(/you can follow it here but not reply/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open conversation' })).toHaveCount(0);
});

test('approving an edited plan starts the team with consistent dependencies', async ({ page }) => {
  const commands = await bridge(page, proposal);
  await page.goto('/');
  const plan = page.getByRole('region', { name: 'Proposed plan' });
  await expect(plan.getByText('after PIX-1, PIX-2')).toBeVisible();
  const autoMerge = plan.getByLabel('Auto-merge when checks pass');
  const board = plan.getByLabel(/Share a local Agensh board/);
  await expect(board).not.toBeChecked();
  await board.check();
  await expect(autoMerge).not.toBeChecked();
  await autoMerge.check();
  await plan.getByRole('button', { name: 'Remove PIX-2' }).click();
  await plan.getByRole('button', { name: 'Approve & start' }).click();
  const create = commands().find((message) => message.action === 'create');
  expect(create?.start).toBe(true);
  expect(create?.draft).toMatchObject({
    agensh: true,
    autoMerge: true,
    tasks: ['A', 'C'],
    plan: [{ dependsOn: [] }, { dependsOn: [0] }],
    decisions: [{ title: 'Split by file' }],
  });
});

test('shows active Agensh claims and links notes to their tickets in a narrow panel', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 620 });
  await bridge(page, {
    ...running,
    run: {
      ...running.run!,
      agensh: true,
      peerNotes: [
        { ticket: 1, attempt: 1, kind: 'OBSERVED', text: 'UTF-8 parser', timestamp: now },
      ],
    },
  });
  await page.goto('/');
  const board = page.getByRole('region', { name: 'Local Agensh board' });
  await expect(board).toContainText('1 active');
  await expect(board).toContainText('Validate interface');
  await expect(board).toContainText('UTF-8 parser');
  expect(await board.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await board.getByRole('button', { name: 'PIX-1' }).click();
  await expect(page.getByRole('heading', { name: 'PIX-1 · Implement parser' })).toBeVisible();
});

test('workspace shortcuts open saved links or request configuration without passing URLs', async ({
  page,
}) => {
  const commands = await bridge(page, { ...running, linkedWorkstreams: ['Jira'] });
  await page.goto('/');
  for (const [name, action, provider] of [
    ['Open Jira', 'openWorkstream', 'Jira'],
    ['Edit Jira link', 'editWorkstream', 'Jira'],
    ['Link GitHub Projects', 'editWorkstream', 'GitHub Projects'],
    ['Link Azure DevOps', 'editWorkstream', 'Azure DevOps'],
  ]) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect
      .poll(() => commands().at(-1))
      .toEqual({ type: 'factoryCommand', action, provider });
  }
  for (const width of [320, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 480 });
    await expect
      .poll(() =>
        page
          .locator('.hq-root, .hq-floor, .hq-header, .hq-drawer-body')
          .evaluateAll((items) => items.every((item) => item.scrollWidth <= item.clientWidth + 1)),
      )
      .toBe(true);
  }
  await page.getByRole('button', { name: /to review/ }).click();
  await expect(page.getByText('Parser handles empty input now.')).toBeVisible();
});

test('MCP controls delegate tool selection and approval to the host', async ({ page }) => {
  const commands = await bridge(page, { ...running, workerTools: ['docs(search)'] });
  await page.goto('/');
  await page.getByText('MCP tools · 1 approved').click();
  await expect(page.getByText(/Next worker attempts/)).toContainText('docs(search)');
  await page.getByRole('button', { name: 'Run tool' }).click();
  expect(commands().at(-1)).toEqual({ type: 'factoryCommand', action: 'runTool' });
  await page.getByRole('button', { name: 'Worker access' }).click();
  expect(commands().at(-1)).toEqual({ type: 'factoryCommand', action: 'workerTools' });
});

test('desks, pipeline, local reviews and messaging work at panel and narrow sizes', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const commands = await bridge(page, running);
  await page.setViewportSize({ width: 1400, height: 320 });
  await page.goto('/');

  await expect(page.getByRole('button', { name: /Dev A: Ready for local review/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Dev B: Editing file: parser\.ts/ })).toBeVisible();
  const pipeline = page.getByRole('list', { name: 'Pipeline' });
  await expect(pipeline.getByRole('listitem', { name: 'Review' })).toContainText('PIX-1');
  await expect(pipeline.getByRole('listitem', { name: 'Planned' })).toContainText('PIX-3');

  const details = page.getByRole('complementary', { name: 'Details' });
  await expect(details.getByText('Keep parsing pure')).toBeVisible();

  await pipeline.getByRole('button', { name: /PIX-1/ }).click();
  await expect(details.getByText('Parser handles empty input now.')).toBeVisible();
  await details.getByText('Working folders', { exact: true }).click();
  await expect(details.getByText(running.run!.tasks[0].worktree!, { exact: true })).toBeVisible();
  await details.getByRole('button', { name: 'Reveal ticket folder' }).click();
  expect(commands()).toContainEqual({
    type: 'factoryCommand',
    action: 'worktree',
    taskId: 'first',
  });
  await details.getByRole('button', { name: 'Open files' }).click();
  expect(commands()).toContainEqual({
    type: 'factoryCommand',
    action: 'openResult',
    taskId: 'first',
  });
  await details.getByRole('button', { name: 'Request changes' }).click();
  await details.getByLabel('What should change?').fill('Handle tabs too.');
  await details.getByRole('button', { name: 'Send back' }).click();
  expect(commands()).toContainEqual({
    type: 'factoryCommand',
    action: 'requestChanges',
    taskId: 'first',
    text: 'Handle tabs too.',
  });
  await details.getByRole('button', { name: 'Merge' }).click();
  expect(commands()).toContainEqual({
    type: 'factoryCommand',
    action: 'integrate',
    taskId: 'first',
  });

  await page.getByRole('button', { name: /Dev B:/ }).click();
  await details.getByRole('button', { name: /View or steer ticket/ }).click();
  const input = details.getByLabel('Message', { exact: true });
  await input.fill('why this approach?');
  await input.press('Enter');
  expect(commands()).toContainEqual({
    type: 'factoryCommand',
    action: 'ask',
    taskId: 'second',
    text: 'why this approach?',
  });
  await details.getByRole('radio', { name: 'Ask' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(details.getByRole('radio', { name: 'Tell' })).toBeChecked();
  await details.getByLabel('restart now').check();
  await input.fill('Use a hand-written parser.');
  await details.getByRole('button', { name: 'Send' }).click();
  expect(commands()).toContainEqual({
    type: 'factoryCommand',
    action: 'steer',
    taskId: 'second',
    text: 'Use a hand-written parser.',
    restart: true,
  });

  for (const [width, height] of [
    [1440, 720],
    [1024, 600],
    [768, 480],
    [320, 640],
    [1400, 280],
    [900, 320],
    [480, 760],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(100);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  }
  await details.getByRole('button', { name: 'Back to whiteboard' }).click();
  await expect(details.getByText('Keep parsing pure')).toBeVisible();
  expect(errors).toEqual([]);
});
