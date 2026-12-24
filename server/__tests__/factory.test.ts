import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  canClaim,
  extractDecisions,
  MAX_ATTEMPTS,
  parseFactoryDraft,
  parsePlannerOutput,
  readCopilotEvent,
  workstreamUrl,
} from '../../shared/factory.js';
import type { BoardConnection } from '../../src/agensh.js';
import { git, runProcess } from '../../src/factory/process.js';
import type { FactoryWorker } from '../../src/factory/service.js';
import {
  copilotAdvisor,
  copilotWorker,
  FactoryService,
  mcpFlags,
  parseNumstat,
} from '../../src/factory/service.js';
import { FactoryStore } from '../../src/factory/store.js';

const directories: string[] = [];
const services: FactoryService[] = [];
const draft = {
  goal: 'Implement two independent files',
  tasks: ['Implement left', 'Implement right'],
  sequential: false,
  setupCommand: '',
  verifyCommand: 'node check.cjs',
};

async function fixture(
  worker: FactoryWorker,
  check = 'process.exit(0)',
  advisor?: FactoryWorker,
  approveRecording?: (script: string) => Promise<boolean>,
) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel-factory-test-'));
  directories.push(directory);
  await git(directory, ['init']);
  fs.writeFileSync(path.join(directory, 'check.cjs'), check);
  await git(directory, ['add', '--all']);
  await git(directory, [
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@localhost',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-m',
    'Fixture',
  ]);
  const service = await FactoryService.open(directory, () => {}, worker, advisor, approveRecording);
  services.push(service);
  return { directory, service };
}

const writeWorker: FactoryWorker = async ({ cwd, prompt }) => {
  const file = prompt.includes('Your exclusive task: Implement left') ? 'left.txt' : 'right.txt';
  fs.writeFileSync(path.join(cwd, file), 'implemented');
  return `Created ${file}`;
};

// Merges must work for someone who never told Git their name, as on a fresh machine.
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: path.join(os.tmpdir(), 'pixel-factory-no-git-config'),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'user.useConfigOnly',
  GIT_CONFIG_VALUE_0: 'true',
});

async function waitUntil(service: FactoryService, phases: string[]) {
  await vi.waitFor(
    () => {
      expect(service.snapshot().run?.tasks.map((task) => task.phase)).toEqual(phases);
    },
    { timeout: 25_000, interval: 50 },
  );
  // Terminal phases are persisted just before the worker promise releases its slot.
  await new Promise((resolve) => setTimeout(resolve, 100));
}

afterEach(async () => {
  for (const service of services.splice(0)) await service.dispose();
  for (const directory of directories.splice(0))
    fs.rmSync(directory, { recursive: true, force: true });
});

describe('factory harness', () => {
  it('exchanges Agensh notes across concurrent tickets and rejects stale writes', async () => {
    function call(board: BoardConnection, name: string, args = {}) {
      const request = {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      };
      const response = execFileSync(board.command, board.args, {
        input: JSON.stringify(request) + '\n',
        encoding: 'utf8',
        timeout: 5000,
      });
      return JSON.parse(response).result as { isError: boolean; content: { text: string }[] };
    }
    let first: BoardConnection | undefined;
    let read = false;
    const { service } = await fixture(async (request) => {
      const { board, prompt, workerTools } = request;
      if (!board) throw new Error('No Agensh MCP connection.');
      expect(workerTools).toEqual(['pixel-agensh(read_board)', 'pixel-agensh(post_note)']);
      if (prompt.includes('You own PIX-1.')) {
        expect(call(board, 'post_note', { kind: 'FACT', text: 'Checks passed' }).isError).toBe(
          true,
        );
        expect(
          call(board, 'post_note', { kind: 'SUGGESTION', text: 'change=x | evidence=pending' })
            .isError,
        ).toBe(true);
        expect(
          call(board, 'post_note', { kind: 'OBSERVED', text: 'Left uses UTF-8' }).isError,
        ).toBe(false);
        first = board;
        await vi.waitFor(() => expect(read).toBe(true), { timeout: 8000 });
      } else {
        await vi.waitFor(() => expect(first).toBeDefined(), { timeout: 8000 });
        const text = call(board, 'read_board').content[0].text;
        expect(text).toContain('[PIX-1 / CLAIM]');
        expect(text).toContain('[PIX-1 / OBSERVED] Left uses UTF-8');
        await vi.waitFor(() => expect(service.snapshot().run?.peerNotes).toHaveLength(1), {
          timeout: 4000,
        });
        read = true;
      }
      return writeWorker(request);
    });
    await service.create({ ...draft, agensh: true });
    service.start();
    await waitUntil(service, ['review', 'review']);
    expect(service.snapshot().run?.peerNotes).toMatchObject([
      { ticket: 1, attempt: 1, text: 'Left uses UTF-8' },
    ]);
    expect(call(first!, 'post_note', { kind: 'OBSERVED', text: 'late' }).isError).toBe(true);
    service.stop();
    service.archive();
    await service.create(draft);
    expect(service.snapshot().run?.agensh).toBeUndefined();
    expect(call(first!, 'read_board').isError).toBe(true);
  }, 35000);

  it.skipIf(process.env.PIXEL_FACTORY_COPILOT_SMOKE !== '1')(
    'posts through the Agensh MCP tools in an authenticated Copilot session',
    async () => {
      const { service } = await fixture(copilotWorker);
      await service.create({
        ...draft,
        agensh: true,
        goal: 'Check the local team board with synthetic data.',
        tasks: [
          'Call read_board and post_note with kind OBSERVED and text "Greeting ready". Create greeting.txt with hello. Do not edit check.cjs.',
        ],
      });
      service.start();
      await vi.waitFor(
        () => {
          const run = service.snapshot().run!;
          if (run.tasks[0].error) throw new Error(run.tasks[0].error);
          expect(run.tasks[0].phase).toBe('review');
          expect(run.peerNotes).toContainEqual(expect.objectContaining({ text: 'Greeting ready' }));
        },
        { timeout: 100000, interval: 500 },
      );
    },
    120000,
  );

  it('requires a designer asset and human review before an explicit clean branch handoff', async () => {
    const { service, directory } = await fixture(async ({ cwd, prompt }) => {
      expect(prompt).toContain('keyboard navigation');
      fs.writeFileSync(path.join(cwd, 'card.css'), '.card { padding: 8px; }');
      return 'Added card styles.';
    });
    await service.create({
      ...draft,
      tasks: ['Design a card'],
      autoMerge: true,
      plan: [{ role: 'Designer', detail: '', rationale: '', dependsOn: [] }],
    });
    service.start();
    await waitUntil(service, ['review']);
    const run = service.snapshot().run!;
    await service.integrate(run.tasks[0].id);
    expect(await git(directory, ['rev-parse', 'HEAD'])).toBe(run.baseRevision);
    fs.writeFileSync(path.join(directory, 'local.txt'), 'personal work');
    await expect(service.handoff(run.id)).rejects.toThrow('dirty');
    fs.unlinkSync(path.join(directory, 'local.txt'));
    await git(directory, ['switch', '-c', 'unrelated']);
    await expect(service.handoff(run.id)).rejects.toThrow('switched');
    expect(await git(directory, ['rev-parse', 'HEAD'])).toBe(run.baseRevision);
    await git(directory, ['switch', run.sourceBranch!]);
    await service.handoff(run.id);
    expect(await git(directory, ['rev-parse', 'HEAD'])).toBe(
      service.snapshot().run?.deliveryRevision,
    );
    expect(service.snapshot().run?.deliveredTo).toBe(run.sourceBranch);
    await expect(service.handoff(run.id)).rejects.toThrow('No pending');
  }, 60000);

  it('does not execute a declined demo script or silently retry approval', async () => {
    const approve = vi.fn(async () => false);
    const { service } = await fixture(
      async ({ cwd, prompt }) => {
        expect(prompt).toContain('factory-demo.cjs');
        fs.writeFileSync(
          path.join(cwd, 'factory-demo.cjs'),
          "require('fs').writeFileSync('ran.txt','ran')",
        );
        return 'Ready to record';
      },
      'process.exit(0)',
      undefined,
      approve,
    );
    await service.create({
      ...draft,
      tasks: ['Record a demo'],
      plan: [{ role: 'Demo producer', detail: '', rationale: '', dependsOn: [] }],
    });
    service.start();
    await waitUntil(service, ['failed']);
    const task = service.snapshot().run!.tasks[0];
    expect(task.error).toContain('not approved');
    expect(approve).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(path.join(task.worktree!, 'ran.txt'))).toBe(false);
  }, 30000);

  it('provisions three isolated engineers and routes chat to the third worktree', async () => {
    const advisor = vi.fn<FactoryWorker>(async () => 'Ready.');
    const { service } = await fixture(writeWorker, 'process.exit(0)', advisor);
    for (const count of [0, 9, 1.5, '3']) expect(() => service.setEngineerCount(count)).toThrow();
    await expect(service.askMember('devC', 'Ready?')).rejects.toThrow('not on this team');
    service.setEngineerCount(3);
    await service.create({ ...draft, tasks: ['First', 'Second', 'Third'] });
    expect(() => service.setEngineerCount(1)).toThrow();
    service.start();
    expect(service.snapshot().run?.tasks.map((task) => task.worker)).toEqual([1, 2, 3]);
    await waitUntil(service, ['review', 'review', 'review']);
    const run = service.snapshot().run!;
    await service.askMember('devC', 'Ready?');
    expect(advisor.mock.calls[0][0].cwd).toBe(run.tasks[2].worktree);
    expect(advisor.mock.calls[0][0].prompt).toContain('You are Dev C');
    expect(run.audit?.filter((event) => event.action === 'worker session')).toHaveLength(3);
    expect(run.audit).toContainEqual(
      expect.objectContaining({ worker: 3, action: 'ticket check', attempt: 1, exitCode: 0 }),
    );
  }, 60_000);

  it('accepts provider links and rejects lookalike domains, credentials and other schemes', () => {
    expect(workstreamUrl('Jira', 'https://example.atlassian.net/browse/ABC-42')).toContain(
      '/ABC-42',
    );
    expect(workstreamUrl('GitHub Projects', 'https://github.com/orgs/team/projects/1')).toContain(
      '/projects/1',
    );
    expect(workstreamUrl('Azure DevOps', 'https://dev.azure.com/org/My Project/_boards')).toContain(
      'My%20Project',
    );
    for (const url of [
      'https://github.com.example.org/x',
      'https://name@github.com/x',
      'http://github.com/x',
      'command:open',
      'https://dev.azure.com/org',
    ]) {
      expect(() => workstreamUrl('GitHub Projects', url)).toThrow();
    }
  });

  it('grants individual CLI tools without enabling blanket permissions', () => {
    expect(mcpFlags(['docs(search)'], ['docs', 'unused'])).toEqual([
      '--allow-tool=docs(search)',
      '--disable-builtin-mcps',
      '--disable-mcp-server=unused',
    ]);
    expect(mcpFlags([])).toEqual(['--disable-builtin-mcps']);
    expect(mcpFlags(['docs(search)'])).toEqual([
      '--allow-tool=docs(search)',
      '--disable-builtin-mcps',
    ]);
    expect(mcpFlags(['github-mcp-server(issue_read)'])).toEqual([
      '--add-github-mcp-tool',
      'issue_read',
      '--allow-tool=github-mcp-server(issue_read)',
      '--disable-mcp-server',
      'githubiq',
    ]);
    for (const rule of ['shell(cmd)', 'write(file)', 'docs', 'docs(*)', 'docs(a) --allow-all']) {
      expect(() => mcpFlags([rule])).toThrow();
    }
  });

  it.skipIf(process.env.PIXEL_FACTORY_COPILOT_SMOKE !== '1')(
    'runs an authenticated Copilot worker through verified integration',
    async () => {
      const { service } = await fixture(
        copilotWorker,
        "require('node:assert/strict').equal(require('node:fs').readFileSync('greeting.txt','utf8').trim(),'hello factory')",
      );
      await service.create({
        ...draft,
        goal: 'Create a greeting file with a deterministic acceptance check.',
        tasks: [
          'Create greeting.txt containing exactly hello factory and a newline. Do not modify check.cjs.',
        ],
      });
      service.start();
      await vi.waitFor(
        () => {
          const task = service.snapshot().run!.tasks[0];
          if (task.phase === 'failed') throw new Error(task.error);
          expect(task.phase).toBe('review');
        },
        { timeout: 90_000, interval: 250 },
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      await service.integrate(service.snapshot().run!.tasks[0].id);
      expect(service.snapshot().run?.status).toBe('completed');
    },
    120_000,
  );

  it.skipIf(process.env.PIXEL_FACTORY_COPILOT_SMOKE !== '1')(
    'plans a goal with the authenticated read-only Copilot planner',
    async () => {
      const { directory, service } = await fixture(
        copilotWorker,
        "const fs=require('node:fs');process.exit(fs.existsSync('greeting.txt')&&fs.existsSync('farewell.txt')?0:1)",
        copilotAdvisor,
      );
      await service.plan({
        goal: 'Add greeting.txt containing "hello" and farewell.txt containing "bye". check.cjs must pass.',
        setupCommand: '',
        verifyCommand: 'node check.cjs',
      });
      const proposal = service.snapshot().proposal!;
      expect(proposal.tasks.length).toBeGreaterThanOrEqual(1);
      expect(proposal.tasks.every((task) => task.title && task.detail)).toBe(true);
      expect(await git(directory, ['status', '--porcelain'])).toBe('');
      console.log(JSON.stringify(proposal, null, 2));
    },
    300_000,
  );

  it('rejects malformed goals and requires completed dependencies', () => {
    expect(() => parseFactoryDraft({ ...draft, verifyCommand: '' })).toThrow();
    expect(() => parseFactoryDraft({ ...draft, tasks: [''] })).toThrow();
    const task = { id: 'b', title: 'B', phase: 'queued' as const, dependsOn: ['a'], attempt: 0 };
    expect(canClaim(task, [task])).toBe(false);
    expect(canClaim(task, [task, { ...task, id: 'a', phase: 'review', dependsOn: [] }])).toBe(
      false,
    );
    expect(canClaim(task, [task, { ...task, id: 'a', phase: 'done', dependsOn: [] }])).toBe(true);
  });

  it('repairs wrapped planner output and separates worker decisions from summaries', () => {
    const wrapped = `Plan:\n{"summary":"Split work","tasks":[{"title":"Edit src\\Provider.ts","detail":"Touch\nsrc\\Provider.ts","role":"extension","dependsOn":[3],"rationale":"Owns clipboard"},{"title":"UI","dependsOn":[0,0],"role":"webview"}],"decisions":[{"title":"Use extension clipboard","rationale":"Existing API","alternatives":"navigator.clipboard","scale":"major"},{"title":""}]}`;
    const proposal = parsePlannerOutput(wrapped, {
      goal: 'g',
      setupCommand: '',
      verifyCommand: 'npm test',
    });
    expect(proposal.tasks.map((task) => [task.title, task.dependsOn])).toEqual([
      ['Edit src\\Provider.ts', []],
      ['UI', [0]],
    ]);
    expect(proposal.tasks[0].detail).toBe('Touch src\\Provider.ts');
    expect(proposal.decisions).toEqual([
      {
        title: 'Use extension clipboard',
        rationale: 'Existing API',
        alternatives: 'navigator.clipboard',
        scale: 'major',
      },
    ]);
    expect(() => parsePlannerOutput('no plan here', proposal)).toThrow('JSON plan');
    expect(() =>
      parseFactoryDraft({ ...draft, plan: [{ dependsOn: [] }, { dependsOn: [1] }] }),
    ).toThrow('earlier tasks');

    const report = extractDecisions(
      'Added left.txt.\nDECISION major: Plain text file | Simplest check | JSON file\nDone.',
    );
    expect(report.text).toBe('Added left.txt.\nDone.');
    expect(report.decisions).toEqual([
      {
        title: 'Plain text file',
        rationale: 'Simplest check',
        alternatives: 'JSON file',
        scale: 'major',
      },
    ]);

    const reply = JSON.stringify({ a: 'say "hi"', p: 'src\\x.ts' });
    expect(
      readCopilotEvent(JSON.stringify({ type: 'assistant.message', data: { content: reply } })),
    ).toEqual({ kind: 'message', text: reply });
    expect(
      readCopilotEvent(
        JSON.stringify({
          type: 'tool.execution_start',
          data: { toolName: 'view', toolTitle: 'Viewing file', arguments: { path: 'C:\\a\\b.ts' } },
        }),
      ),
    ).toEqual({ kind: 'tool', text: 'Viewing file: b.ts' });
    expect(readCopilotEvent('{"type":"session.start","data":{}}')).toBeNull();
    expect(readCopilotEvent('not json')).toBeNull();
  });

  it('keeps individual chats read-only, separate and available after reload without starting a run', async () => {
    const worker = vi.fn(writeWorker);
    const advisor = vi.fn<FactoryWorker>(async () => 'Read-only reply');
    const { directory, service } = await fixture(worker, undefined, advisor);
    await service.askMember('devA', 'Remember the parser');
    await service.askMember('devB', 'Check the tests');
    expect(advisor.mock.calls[1][0].prompt).not.toContain('Remember the parser');
    await service.dispose();
    const reopened = await FactoryService.open(directory, () => {}, worker, advisor);
    services.push(reopened);
    await reopened.askMember('devA', 'What did we discuss?');
    expect(advisor.mock.calls[2][0]).toMatchObject({ cwd: directory });
    expect(advisor.mock.calls[2][0].prompt).toContain('Remember the parser');
    expect(advisor.mock.calls[2][0].prompt).not.toContain('Check the tests');
    expect(reopened.snapshot().conversations?.devA?.map(({ from }) => from)).toEqual([
      'human',
      'agent',
      'human',
      'agent',
    ]);
    expect(reopened.snapshot().run).toBeNull();
    expect(reopened.snapshot().proposal).toBeNull();
    expect(worker).not.toHaveBeenCalled();
    expect(await git(directory, ['status', '--porcelain'])).toBe('');
  });

  it('plans read-only, then runs the approved plan with dependencies, roles, and decisions', async () => {
    const prompts: string[] = [];
    const advisorCalls: string[] = [];
    const { service } = await fixture(
      async (request) => {
        prompts.push(request.prompt);
        await writeWorker(request);
        return 'Created a file.\nDECISION medium: Write plain text | Matches the check | Generate JSON';
      },
      'process.exit(0)',
      async ({ prompt }) => {
        advisorCalls.push(prompt);
        return JSON.stringify({
          summary: 'Left first, then right.',
          tasks: [
            { title: 'Implement left', role: 'builder', detail: 'Create left.txt', dependsOn: [] },
            { title: 'Implement right', role: 'tester', rationale: 'Needs left', dependsOn: [0] },
          ],
          decisions: [{ title: 'Two tasks', rationale: 'Separate files', scale: 'major' }],
        });
      },
    );
    await service.plan({ goal: draft.goal, setupCommand: '', verifyCommand: 'node check.cjs' });
    const proposal = service.snapshot().proposal!;
    expect(advisorCalls[0]).toContain('ONLY one JSON object');
    expect(service.snapshot().run).toBeNull();
    await service.create({
      ...draft,
      summary: proposal.summary,
      tasks: proposal.tasks.map((task) => task.title),
      plan: proposal.tasks,
      decisions: proposal.decisions,
    });
    let run = service.snapshot().run!;
    expect(service.snapshot().proposal).toBeNull();
    expect(run.tasks[1].dependsOn).toEqual([run.tasks[0].id]);
    expect(run.tasks.map((task) => task.role)).toEqual(['builder', 'tester']);
    service.addNote('[docs] API requires a version.');
    expect(() => service.setWorkerTools('old-run', ['docs(search)'])).toThrow();
    service.setWorkerTools(run.id, ['docs(search)']);
    await service.askMember('lead', 'What did we learn?');
    expect(advisorCalls.at(-1)).toContain('[docs] API requires a version.');
    expect(advisorCalls.at(-1)).not.toContain('docs(search)');
    expect(run.decisions?.map((decision) => [decision.source, decision.title])).toEqual([
      ['planner', 'Two tasks'],
    ]);
    service.start();
    await waitUntil(service, ['review', 'queued']);
    expect(prompts[0]).toContain('Your role: builder');
    expect(prompts[0]).toContain('[docs] API requires a version.');
    expect(prompts[0]).toContain('docs(search)');
    service.setWorkerTools(run.id, []);
    expect(prompts[0]).toContain('Create left.txt');
    expect(prompts[0]).toContain('[major] Two tasks');
    run = service.snapshot().run!;
    expect(run.decisions?.at(-1)).toMatchObject({
      source: 'worker',
      taskId: run.tasks[0].id,
      title: 'Write plain text',
      alternatives: 'Generate JSON',
    });
    expect(run.tasks[0].thread?.some((entry) => entry.text === 'Created a file.')).toBe(true);
    await service.integrate(run.tasks[0].id);
    await waitUntil(service, ['done', 'review']);
    expect(prompts[1]).not.toContain('docs(search)');
    expect(prompts[1]).toContain('Created a file.');
    await service.integrate(run.tasks[1].id);
    expect(service.snapshot().run?.status).toBe('completed');
    for (const file of await service.resultFiles()) {
      expect(path.dirname(file)).toBe(run.worktree);
      expect(fs.readFileSync(file, 'utf8')).toBe('implemented');
    }
  }, 60_000);

  it('answers questions read-only and delivers guidance by restarting an active attempt', async () => {
    let calls = 0;
    const prompts: string[] = [];
    const { service } = await fixture(
      async (request) => {
        prompts.push(request.prompt);
        if (++calls > 1) return writeWorker(request);
        request.onActivity?.('Editing file: left.txt');
        await new Promise<void>((_resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(new Error('cancelled')), {
            once: true,
          });
        });
        return 'unused';
      },
      'process.exit(0)',
      async ({ cwd, prompt }) => `Looking at ${path.basename(cwd)}: ${prompt.includes('Why?')}`,
    );
    await service.create({ ...draft, tasks: ['Implement left'] });
    service.start();
    await vi.waitFor(() => expect(calls).toBe(1), { timeout: 20_000 });
    const task = service.snapshot().run!.tasks[0];
    expect(service.snapshot().activity?.[task.id]?.text).toBe('Editing file: left.txt');
    await service.ask(task.id, 'Why?');
    const answer = service.snapshot().run!.tasks[0].thread!.at(-1)!;
    expect(answer).toMatchObject({ from: 'agent', kind: 'answer' });
    expect(answer.text).toBe(`Looking at ${path.basename(task.worktree!)}: true`);
    expect(service.snapshot().asking).toEqual([]);

    await service.steer(task.id, 'Use uppercase names.', true);
    await waitUntil(service, ['review']);
    const thread = service.snapshot().run!.tasks[0].thread!;
    expect(prompts[1]).toContain('Use uppercase names.');
    expect(thread.find((entry) => entry.kind === 'steer')?.delivered).toBe(true);
    expect(service.snapshot().run!.tasks[0].attempt).toBe(2);
    expect(service.snapshot().activity).toEqual({});
  }, 60_000);

  it('runs two isolated workers, verifies actual commits, and integrates without touching the user branch', async () => {
    const { directory, service } = await fixture(writeWorker);
    const head = await git(directory, ['rev-parse', 'HEAD']);
    fs.writeFileSync(path.join(directory, 'personal.txt'), 'uncommitted user work');
    await service.create(draft);
    service.start();
    service.start();
    await waitUntil(service, ['review', 'review']);
    let run = service.snapshot().run!;
    expect(run.status).not.toBe('completed');
    expect(new Set(run.tasks.map((task) => task.worktree)).size).toBe(2);
    expect(run.tasks.map((task) => task.attempt)).toEqual([1, 1]);
    for (const task of run.tasks) {
      expect(task.evidence?.exitCode).toBe(0);
      expect(task.evidence?.revision).toBe(task.revision);
      expect(fs.existsSync(path.join(task.worktree!, 'personal.txt'))).toBe(false);
      await service.integrate(task.id);
    }
    run = service.snapshot().run!;
    expect(run.status).toBe('completed');
    expect(fs.readFileSync(path.join(run.worktree, 'left.txt'), 'utf8')).toBe('implemented');
    expect(fs.readFileSync(path.join(run.worktree, 'right.txt'), 'utf8')).toBe('implemented');
    expect(await service.resultFiles()).toEqual([
      path.join(run.worktree, 'left.txt'),
      path.join(run.worktree, 'right.txt'),
    ]);
    expect(await git(directory, ['rev-parse', 'HEAD'])).toBe(head);
    expect(fs.readFileSync(path.join(directory, 'personal.txt'), 'utf8')).toBe(
      'uncommitted user work',
    );
    await service.dispose();
    const reopened = await FactoryService.open(directory, () => {}, writeWorker);
    services.push(reopened);
    expect(reopened.snapshot().run?.status).toBe('completed');
    expect(reopened.snapshot().run?.audit).toEqual(run.audit);
    expect(await reopened.verifiedDelivery()).toBe(run.worktree);
    fs.appendFileSync(path.join(run.worktree, 'left.txt'), 'not verified');
    await expect(reopened.resultFiles()).rejects.toThrow('changed since verification');
  }, 60_000);

  it('sends checked work back with review feedback as a new attempt', async () => {
    const prompts: string[] = [];
    const { service } = await fixture(async (request) => {
      prompts.push(request.prompt);
      // Identical work committed within the same second would get the same revision.
      fs.writeFileSync(path.join(request.cwd, 'attempt.txt'), String(prompts.length));
      return writeWorker(request);
    });
    await service.create({ ...draft, tasks: ['Implement left'] });
    service.start();
    await waitUntil(service, ['review']);
    const { id, revision } = service.snapshot().run!.tasks[0];
    expect(() => service.requestChanges(id, '  ')).toThrow('Feedback');
    service.requestChanges(id, 'Use the shared helper.');
    expect(() => service.requestChanges(id, 'Again')).toThrow('in review');
    await waitUntil(service, ['review']);
    const task = service.snapshot().run!.tasks[0];
    expect(task.attempt).toBe(2);
    expect(task.revision).not.toBe(revision);
    expect(prompts[1]).toContain('- Use the shared helper.');
  }, 40_000);

  it('does not accept worker success when the verification command fails', async () => {
    const { service } = await fixture(writeWorker, 'process.exit(7)');
    await service.create({ ...draft, tasks: ['Implement left'] });
    service.start();
    await waitUntil(service, ['failed']);
    expect(
      service
        .snapshot()
        .run?.audit?.filter((event) => event.action === 'ticket check')
        .map((event) => event.exitCode),
    ).toEqual([7, 7, 7]);
    const task = service.snapshot().run!.tasks[0];
    expect(task.evidence?.exitCode).toBe(7);
    expect(() => service.integrate(task.id)).toThrow('verified');
    expect(service.snapshot().run?.status).not.toBe('completed');
  }, 40_000);

  it('rejects verification that changes the candidate', async () => {
    const { service } = await fixture(
      writeWorker,
      "require('fs').writeFileSync('left.txt', 'changed by check')",
    );
    await service.create({ ...draft, tasks: ['Implement left'] });
    service.start();
    await waitUntil(service, ['failed']);
    expect(service.snapshot().run!.tasks[0].error).toContain('modified the candidate');
  }, 40_000);

  it('blocks a combined regression and sends the task back with the failure as guidance', async () => {
    const prompts: string[] = [];
    const { service } = await fixture(async (request) => {
      prompts.push(request.prompt);
      return writeWorker(request);
    }, "const fs=require('fs');process.exit(fs.existsSync('left.txt')&&fs.existsSync('right.txt')?9:0)");
    await service.create(draft);
    service.start();
    await waitUntil(service, ['review', 'review']);
    const run = service.snapshot().run!;
    await service.integrate(run.tasks[0].id);
    const head = await git(run.worktree, ['rev-parse', 'HEAD']);
    await service.integrate(run.tasks[1].id);
    expect(await git(run.worktree, ['rev-parse', 'HEAD'])).toBe(head);
    expect(await git(run.worktree, ['status', '--porcelain'])).toBe('');
    // The regression persists on top of the merged code, so automatic rework stops at the limit.
    await waitUntil(service, ['done', 'failed']);
    const task = service.snapshot().run!.tasks[1];
    expect(service.snapshot().run?.status).toBe('running');
    expect(task.attempt).toBe(MAX_ATTEMPTS);
    expect(prompts.at(-1)).toContain('broke the combined build');
    expect(task.thread?.at(-1)?.text).toContain('Out of automatic attempts');
  }, 60_000);

  it('auto-merges verified work and reworks a merge conflict on the latest code', async () => {
    const { service } = await fixture(async ({ cwd, prompt }) => {
      const mine = prompt.includes('Your exclusive task: Implement left') ? 'left' : 'right';
      const file = path.join(cwd, 'shared.txt');
      const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      fs.writeFileSync(file, `${current}${mine}\n`);
      return `Added ${mine}`;
    });
    await service.create({ ...draft, autoMerge: true });
    service.start();
    await waitUntil(service, ['done', 'done']);
    const run = service.snapshot().run!;
    expect(run.status).toBe('completed');
    const lines = fs
      .readFileSync(path.join(run.worktree, 'shared.txt'), 'utf8')
      .trim()
      .split(/\r?\n/);
    expect(lines.sort()).toEqual(['left', 'right']);
    const reworked = run.tasks.find((task) => task.attempt === 2)!;
    expect(reworked.thread?.some((entry) => entry.text.includes('conflict'))).toBe(true);
    expect(reworked.changes).toEqual({ files: ['shared.txt'], insertions: 1, deletions: 0 });
    expect(parseNumstat('3\t1\ta.ts\n-\t-\tlogo.png\n')).toEqual({
      files: ['a.ts', 'logo.png'],
      insertions: 3,
      deletions: 1,
    });
  }, 60_000);

  it('pauses scheduling, waits for dependencies, and passes shared findings to the next task', async () => {
    const prompts: string[] = [];
    const { service } = await fixture(async (request) => {
      prompts.push(request.prompt);
      return writeWorker(request);
    });
    await service.create({ ...draft, sequential: true });
    service.start();
    await waitUntil(service, ['review', 'queued']);
    service.pause();
    await service.integrate(service.snapshot().run!.tasks[0].id);
    expect(service.snapshot().run!.tasks[1].phase).toBe('queued');
    service.addNote('Prefer a concise implementation.');
    service.start();
    await waitUntil(service, ['done', 'review']);
    expect(prompts[1]).toContain('Prefer a concise implementation.');
  }, 60_000);

  it('cancels a worker, preserves its attempt, and retries in a fresh worktree', async () => {
    let calls = 0;
    const { service } = await fixture(async (request) => {
      if (++calls > 1) return writeWorker(request);
      await new Promise<void>((resolve, reject) => {
        request.signal.addEventListener('abort', () => reject(new Error('cancelled')), {
          once: true,
        });
        if (request.signal.aborted) reject(new Error('cancelled'));
        else fs.writeFileSync(path.join(request.cwd, 'partial.txt'), 'partial work');
        void resolve;
      });
      return 'unused';
    });
    await service.create({ ...draft, tasks: ['Implement left'] });
    service.start();
    await vi.waitFor(() => expect(calls).toBe(1), { timeout: 20_000 });
    const oldPath = service.snapshot().run!.tasks[0].worktree!;
    service.stop();
    await waitUntil(service, ['failed']);
    service.retry(service.snapshot().run!.tasks[0].id);
    service.start();
    await waitUntil(service, ['review']);
    expect(service.snapshot().run!.tasks[0].attempt).toBe(2);
    expect(service.snapshot().run!.tasks[0].worktree).not.toBe(oldPath);
    expect(fs.existsSync(path.join(oldPath, 'partial.txt'))).toBe(true);
  }, 60_000);

  it('enforces a single owner and marks interrupted persisted claims failed', async () => {
    const { directory, service } = await fixture(writeWorker);
    await expect(FactoryService.open(directory, () => {}, writeWorker)).rejects.toThrow(
      'already owned',
    );
    await service.create(draft);
    const state = service.snapshot();
    await service.dispose();
    state.run!.tasks[0].phase = 'working';
    state.run!.status = 'running';
    const common = await git(directory, [
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
    ]);
    const storeDirectory = path.join(common, 'pixel-factory');
    fs.writeFileSync(path.join(storeDirectory, 'state.json'), JSON.stringify(state));
    const store = new FactoryStore(storeDirectory);
    expect(store.snapshot().run?.status).toBe('paused');
    expect(store.snapshot().run!.tasks[0].phase).toBe('failed');
    store.close();
  });

  it('archives a paused goal without deleting its work or preventing a new goal', async () => {
    const { directory, service } = await fixture(writeWorker);
    await service.create(draft);
    service.start();
    expect(() => service.archive()).toThrow('Pause or stop');
    await waitUntil(service, ['review', 'review']);
    service.pause();
    const old = service.snapshot().run!;
    service.archive();
    expect(service.snapshot().run).toBeNull();
    expect(fs.existsSync(old.tasks[0].worktree!)).toBe(true);
    const common = await git(directory, [
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
    ]);
    expect(fs.existsSync(path.join(common, 'pixel-factory', `${old.id}.json`))).toBe(true);
    await service.create({ ...draft, tasks: ['Implement left'] });
    expect(service.snapshot().run?.id).not.toBe(old.id);
  }, 40_000);

  it('refreshes setup after worker changes and after merging the candidate', async () => {
    const { directory, service } = await fixture(async ({ cwd }) => {
      fs.writeFileSync(path.join(cwd, 'version.txt'), 'new');
      return 'Updated version';
    }, "require('node:assert/strict').equal(require('fs').readFileSync('installed.txt','utf8'),require('fs').readFileSync('version.txt','utf8'))");
    fs.writeFileSync(path.join(directory, 'version.txt'), 'old');
    fs.writeFileSync(path.join(directory, '.gitignore'), 'installed.txt\n');
    fs.writeFileSync(
      path.join(directory, 'setup.cjs'),
      "require('fs').copyFileSync('version.txt','installed.txt')",
    );
    await git(directory, ['add', '--all']);
    await git(directory, [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@localhost',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-m',
      'Setup fixture',
    ]);
    await service.create({ ...draft, tasks: ['Update version'], setupCommand: 'node setup.cjs' });
    service.start();
    await waitUntil(service, ['review']);
    await service.integrate(service.snapshot().run!.tasks[0].id);
    expect(service.snapshot().run?.status).toBe('completed');
  }, 40_000);

  it('surfaces missing programs and cancels a real process', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel-factory-process-'));
    directories.push(directory);
    await expect(
      runProcess('pixel-factory-nonexistent-binary', [], { cwd: directory }),
    ).rejects.toThrow();
    const controller = new AbortController();
    const running = runProcess(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {
      cwd: directory,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 200);
    await expect(running).rejects.toThrow('cancelled');
  });

  it('rejects setup that stages changes outside the verified commit', async () => {
    const { directory, service } = await fixture(writeWorker);
    fs.writeFileSync(
      path.join(directory, 'setup.cjs'),
      "require('fs').appendFileSync('generated.txt','x');require('child_process').execFileSync('git',['add','generated.txt'])",
    );
    await git(directory, ['add', '--all']);
    await git(directory, [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@localhost',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-m',
      'Setup fixture',
    ]);
    await service.create({ ...draft, tasks: ['Implement left'], setupCommand: 'node setup.cjs' });
    service.start();
    await waitUntil(service, ['failed']);
    expect(service.snapshot().run!.tasks[0].error).toContain('Setup modified the staged candidate');
  }, 40_000);
});
