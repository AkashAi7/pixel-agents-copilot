import { expect, type Page, test } from '@playwright/test';

import type { FactoryState } from '../../shared/factory.js';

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

test('shows existing live sessions and activity without loading an office layout', async ({
  page,
}) => {
  await bridge(page, { version: 1, run: null });
  await page.goto('/');
  await page.evaluate(() => {
    window.postMessage(
      {
        type: 'existingAgents',
        agents: [42],
        folderNames: { 42: 'example-project' },
        agentSources: { 42: 'copilot' },
      },
      '*',
    );
    window.postMessage(
      { type: 'agentToolStart', id: 42, toolId: 'read', status: 'Reading source' },
      '*',
    );
  });
  await expect(page.getByRole('button', { name: 'example-project: Reading source' })).toBeVisible();
  await expect(page.getByText('1 live session', { exact: true })).toBeVisible();
  await page.evaluate(() => window.postMessage({ type: 'agentClosed', id: 42 }, '*'));
  await expect(page.getByRole('button', { name: /example-project:/ })).toHaveCount(0);
  await expect(page.getByText('Live sessions are detected automatically')).toBeVisible();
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
  await expect(dialog.getByRole('checkbox', { name: 'Watch all sessions' })).toBeVisible();
  await expect(dialog.getByText(/layout|furniture|asset directory/i)).toHaveCount(0);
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
      draft: { sequential: true, plan: [{ role: 'Designer' }, { role: 'Demo producer' }] },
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
  await page.evaluate(() => {
    window.postMessage(
      {
        type: 'agentCreated',
        id: 42,
        folderName: 'Live Agent',
        agentSource: 'claude',
        agentType: 'claude-cli',
        workingDirectory: 'C:\\my-project',
        roomId: 'general',
      },
      '*',
    );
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
  await page.evaluate(() => {
    for (const [id, folderName, agentSource] of [
      [7, 'First chat', 'copilot'],
      [8, 'Second chat', 'copilot'],
      [9, 'Transcript', 'claude'],
    ]) {
      window.postMessage(
        { type: 'agentCreated', id, folderName, agentSource, isExternal: true },
        '*',
      );
    }
  });
  await page.getByRole('button', { name: /^Second chat:/ }).click();
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Open conversation' }).click();
  expect(commands(true)).toContainEqual({ type: 'focusAgent', id: 8 });
  await page.getByRole('button', { name: /^Transcript:/ }).click();
  await expect(page.getByText(/Transcript only/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open conversation' })).toHaveCount(0);
});

test('approving an edited plan starts the team with consistent dependencies', async ({ page }) => {
  const commands = await bridge(page, proposal);
  await page.goto('/');
  const plan = page.getByRole('region', { name: 'Proposed plan' });
  await expect(plan.getByText('after PIX-1, PIX-2')).toBeVisible();
  const autoMerge = plan.getByLabel('Auto-merge when checks pass');
  await expect(autoMerge).not.toBeChecked();
  await autoMerge.check();
  await plan.getByRole('button', { name: 'Remove PIX-2' }).click();
  await plan.getByRole('button', { name: 'Approve & start' }).click();
  const create = commands().find((message) => message.action === 'create');
  expect(create?.start).toBe(true);
  expect(create?.draft).toMatchObject({
    autoMerge: true,
    tasks: ['A', 'C'],
    plan: [{ dependsOn: [] }, { dependsOn: [0] }],
    decisions: [{ title: 'Split by file' }],
  });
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
  await details.getByRole('radio', { name: 'Tell' }).click();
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
