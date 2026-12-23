import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  applyLiveMessage,
  elapsedSince,
  type LiveAgent,
  liveStatus,
  observeAgents,
} from '../../shared/liveAgents.js';
import {
  processCopilotEvent,
  readCopilotWorkspace,
  summarizeCopilotEvents,
} from '../../src/copilotEvents.js';
import { summarizeCopilotSession } from '../../src/copilotTranscriptParser.js';
import { detectProjectCommands } from '../../src/factory/projectCommands.js';
import { endOfCompleteLines, readCompleteLines } from '../../src/jsonl.js';
import { claudeLaunch, commandName } from '../../src/launchCommand.js';
import { LiveFeed } from '../../src/liveFeed.js';
import { NoticeClaims } from '../../src/noticeClaims.js';
import { claudeRecap, copilotRecap, summarizeClaudeTranscript } from '../../src/recap.js';
import type { AgentState } from '../../src/types.js';

describe('claudeLaunch', () => {
  it('never puts task text on the command line', () => {
    const task = 'fix it; rm -rf ~ $(whoami) `id` & echo hi';
    for (const shell of [
      '/bin/zsh',
      'C:\\Windows\\System32\\cmd.exe',
      'pwsh.exe',
      '/usr/bin/fish',
    ]) {
      const launch = claudeLaunch('abc', task, shell);
      expect(launch.command).toMatch(/^claude --session-id abc "[%$\w:]+"$/);
      expect(launch.env).toEqual({ PIXEL_AGENTS_TASK: task });
    }
  });

  it('asks for a paste instead of altering a task the shell cannot carry', () => {
    const paste = { command: 'claude --session-id abc', pasteTask: true };
    for (const task of ['use {"a": 1}', 'first\nsecond', 'print %PATH%', 'look in C:\\src\\'])
      expect(claudeLaunch('abc', task, 'powershell.exe')).toEqual(paste);
    expect(claudeLaunch('abc', 'first\n"second"', '/bin/bash').env).toEqual({
      PIXEL_AGENTS_TASK: 'first\n"second"',
    });
    expect(claudeLaunch('abc', 'task', '/usr/bin/nu')).toEqual(paste);
    expect(claudeLaunch('abc', '  ', '/bin/bash')).toEqual({ command: paste.command });
  });

  it.runIf(process.platform === 'win32')('reaches the program intact through real shells', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-launch-'));
    try {
      fs.writeFileSync(
        path.join(directory, 'claude.cmd'),
        '@node -e "console.log(JSON.stringify(process.argv.slice(1)))" -- %*\r\n',
      );
      const task = "it's 100% done & echo pwned | more; $env:PATH `whoami` ^>";
      for (const [shell, flags] of [
        ['powershell.exe', ['-NoProfile', '-Command']],
        ['cmd.exe', ['/d', '/s', '/c']],
      ] as const) {
        const launch = claudeLaunch('abc', task, shell);
        const { stdout } = spawnSync(shell, [...flags, launch.command], {
          env: { ...process.env, ...launch.env, PATH: `${directory};${process.env.PATH}` },
          encoding: 'utf8',
          windowsVerbatimArguments: shell === 'cmd.exe',
        });
        expect(JSON.parse(stdout.trim())).toEqual(['--session-id', 'abc', task]);
      }
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('derives a readable name from a command', () => {
    expect(commandName('"C:\\Program Files\\nodejs\\node.exe" run.js')).toBe('node');
    expect(commandName('./scripts/run.sh --fast')).toBe('run.sh');
  });
});

describe('summarizeCopilotSession', () => {
  const summarize = (text: string) => summarizeCopilotSession(text.split('\n'));
  const line = (kind: number, k: unknown[], v: unknown) => JSON.stringify({ kind, k, v });
  const opened = JSON.stringify({ kind: 0, v: { version: 3, requests: [] } });
  const asked = line(2, ['requests'], [{ requestId: 'r' }]);

  it('ignores a chat that was opened but never used', async () => {
    expect(await summarize(`${opened}\n${line(1, ['inputState', 'inputText'], 'hi')}\n`)).toEqual({
      started: false,
    });
  });

  it('reads a compacted history from its snapshot', async () => {
    const requests = [{ modelState: { value: 1 } }, { modelState: { value: 4 } }];
    const snapshot = JSON.stringify({ kind: 0, v: { customTitle: 'Old chat', requests } });
    expect(await summarize(snapshot)).toEqual({
      started: true,
      title: 'Old chat',
      state: 'needsInput',
    });
  });

  it('reports the latest title and state', async () => {
    const state = (value: number) => line(1, ['requests', 0, 'modelState'], { value });
    const titled = [opened, asked, line(1, ['customTitle'], 'Fix login')].join('\n');
    expect(await summarize(titled)).toEqual({
      started: true,
      title: 'Fix login',
      state: 'active',
    });
    expect((await summarize(`${titled}\n${state(4)}`)).state).toBe('needsInput');
    expect((await summarize(`${titled}\n${state(4)}\n${state(0)}`)).state).toBe('active');
    for (const ended of [1, 2, 3])
      expect((await summarize(`${titled}\n${state(ended)}`)).state).toBe('waiting');
    expect((await summarize(`${titled}\n${state(1)}\n${asked}`)).state).toBe('active');
  });
});

describe('Copilot agent sessions', () => {
  const event = (type: string, data = {}, agentId?: string) =>
    JSON.stringify({ type, data, agentId });
  const asked = event('user.message');
  const permission = event('permission.requested', { requestId: 'p' });
  const allowed = event('permission.completed', { requestId: 'p' });
  const finished = event('session.usage_checkpoint');

  it('summarizes the conversation, not its sub-agents', async () => {
    const started = event('session.start', { sessionId: 's' });
    expect(await summarizeCopilotEvents([started])).toEqual({ started: false });
    expect((await summarizeCopilotEvents([started, asked, permission])).state).toBe('needsInput');
    expect((await summarizeCopilotEvents([asked, permission, allowed])).state).toBe('active');
    const nested = event('session.usage_checkpoint', {}, 'child');
    expect((await summarizeCopilotEvents([asked, nested])).state).toBe('active');
    expect((await summarizeCopilotEvents([asked, finished])).state).toBe('waiting');
  });

  it('announces a finished turn once and ignores approvals that settle themselves', () => {
    vi.useFakeTimers();
    try {
      const agent = {
        activeToolIds: new Set(),
        activeToolStatuses: new Map(),
        linesProcessed: 0,
      } as unknown as AgentState;
      const posted: Array<{ type: string; status?: string }> = [];
      const webview = { postMessage: (message: { type: string }) => posted.push(message) };
      const send = (...lines: string[]) => {
        posted.length = 0;
        for (const line of lines)
          processCopilotEvent(1, line, new Map([[1, agent]]), new Map(), webview as never);
        return posted.map(({ type, status }) => (status ? `${type}:${status}` : type));
      };
      const tool = { toolCallId: 't', toolName: 'view', arguments: { path: 'C:\\a\\notes.md' } };
      expect(send(asked, event('tool.execution_start', tool))).toEqual([
        'agentStatus:active',
        'agentToolStart:Reading notes.md',
      ]);
      send(permission, allowed);
      vi.advanceTimersByTime(5_000);
      expect(posted).toEqual([]);
      send(permission);
      vi.advanceTimersByTime(5_000);
      expect(posted.map(({ type }) => type)).toEqual(['agentToolPermission']);
      expect(send(allowed)).toEqual(['agentToolPermissionClear']);
      expect(send(finished)).toEqual(['agentToolsClear', 'agentStatus:waiting']);
      expect(send(event('session.shutdown'))).toEqual(['agentToolsClear']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads titles however the file quotes them', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-workspace-'));
    try {
      const read = (yaml: string) => {
        fs.writeFileSync(path.join(folder, 'workspace.yaml'), yaml);
        return readCopilotWorkspace(path.join(folder, 'events.jsonl'));
      };
      expect(
        await read(
          'cwd: C:\\work\\shop\nclient_name: vscode-agent-host\nname: "Fix: \\"login\\""\n',
        ),
      ).toEqual({ cwd: 'C:\\work\\shop', title: 'Fix: "login"', chat: true });
      expect((await read("name: 'It''s done'\n")).title).toBe("It's done");
      expect(await read('client_name: github/cli\nsummary: |-\n  First line\n  Second\n')).toEqual({
        cwd: undefined,
        title: 'First line',
        chat: false,
      });
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('live feed', () => {
  afterEach(() => vi.useRealTimers());

  it('reports real changes once, and neither history nor repeats', () => {
    vi.useFakeTimers();
    const published: LiveAgent[][] = [];
    const changes: string[] = [];
    const feed = new LiveFeed(
      (agents) => published.push(agents),
      ({ agent, from, to }) => changes.push(`${agent.id}:${from}>${to}`),
    );
    feed.postMessage({ type: 'agentCreated', id: 1 });
    feed.postMessage({ type: 'agentToolPermission', id: 1, replay: true });
    feed.postMessage({ type: 'agentStatus', id: 1, status: 'active' });
    feed.postMessage({ type: 'agentToolStart', id: 1, toolId: 'a', status: 'Reading' });
    feed.postMessage({ type: 'agentToolPermission', id: 1 });
    feed.postMessage({ type: 'agentToolPermission', id: 1 });
    feed.postMessage({ type: 'agentToolPermissionClear', id: 1 });
    feed.postMessage({ type: 'agentStatus', id: 1, status: 'waiting' });
    feed.postMessage({ type: 'agentStatus', id: 99, status: 'waiting' });
    expect(changes).toEqual(['1:needs>busy', '1:busy>needs', '1:needs>busy', '1:busy>done']);
    expect(published).toHaveLength(0);
    vi.advanceTimersByTime(100);
    expect(published).toHaveLength(1);
    expect(liveStatus(published[0][0]).text).toBe('Done. Your turn.');
  });

  it('times how long a session has been in its state, not its last tool', () => {
    let agents = applyLiveMessage([], { type: 'agentCreated', id: 1 }, 0);
    agents = applyLiveMessage(agents, { type: 'agentStatus', id: 1, status: 'active' }, 1_000);
    agents = applyLiveMessage(agents, { type: 'agentToolStart', id: 1, toolId: 'a' }, 90_000);
    expect(agents[0].since).toBe(1_000);
    expect(elapsedSince(agents[0].since, 50_000)).toBe('');
    expect(elapsedSince(agents[0].since, 1_000 + 65 * 60_000)).toBe('1h 05m');
  });

  it('lists sessions that need you first', () => {
    const agent = (id: number, status: LiveAgent['status']) => ({ id, status, tools: [] });
    const order = observeAgents([agent(1, 'waiting'), agent(2, 'active'), agent(3, 'needsInput')]);
    expect(order.map(({ id }) => id)).toEqual([3, 2, 1]);
  });
});

describe('reading a transcript while it is written', () => {
  it('keeps a half-written record until it is complete', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel-jsonl-'));
    try {
      const file = path.join(dir, 'events.jsonl');
      const record = Buffer.from('{"text":"done 🎉"}\n');
      const cut = record.indexOf(Buffer.from('🎉')) + 2;
      fs.writeFileSync(file, Buffer.concat([Buffer.from('{"a":1}\n'), record.subarray(0, cut)]));

      const end = await endOfCompleteLines(file, fs.statSync(file).size);
      expect(end).toBe(8);
      expect(readCompleteLines(file, end)).toEqual({ lines: [], offset: 8 });

      fs.appendFileSync(file, record.subarray(cut));
      expect(readCompleteLines(file, end)).toEqual({
        lines: ['{"text":"done 🎉"}'],
        offset: 8 + record.length,
      });

      fs.writeFileSync(file, `first\n${'x'.repeat(200_000)}`);
      expect(await endOfCompleteLines(file, fs.statSync(file).size)).toBe(6);
      fs.writeFileSync(file, 'unfinished');
      expect(await endOfCompleteLines(file, 10)).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('notifications from several windows', () => {
  it('lets one window announce a change, and a later change be announced again', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel-claims-'));
    try {
      const first = new NoticeClaims(path.join(dir, 'notices'), 'first');
      const second = new NoticeClaims(path.join(dir, 'notices'), 'second');
      expect(first.claim('session:needs')).toBe(true);
      expect(second.claim('session:needs')).toBe(false);
      expect(first.claim('session:needs')).toBe(true);
      expect(second.claim('session:done')).toBe(true);
      expect(second.claim('session:needs', Date.now() + 60_000)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('recaps', () => {
  it('reads Claude prompts, answers and edits, but not injected text', () => {
    const user = (content: unknown, extra = {}) =>
      claudeRecap({ type: 'user', message: { content }, ...extra });
    expect(user('Fix the login test')).toEqual({ prompt: 'Fix the login test' });
    expect(user([{ type: 'text', text: 'Fix it' }])).toEqual({ prompt: 'Fix it' });
    expect(user('<command-name>/clear</command-name>')).toBeNull();
    expect(user([{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }])).toBeNull();
    expect(user('Reminder', { isMeta: true })).toBeNull();
    expect(user('Child task', { isSidechain: true })).toBeNull();
    const content = [
      { type: 'text', text: 'Done.' },
      { type: 'tool_use', name: 'Edit', input: { file_path: '/repo/a.ts' } },
      { type: 'tool_use', name: 'Read', input: { file_path: '/repo/b.ts' } },
    ];
    expect(claudeRecap({ type: 'assistant', message: { content } })).toEqual({
      reply: 'Done.',
      files: ['/repo/a.ts'],
    });
  });

  it('finds Copilot edits, including every file of a patch', () => {
    const cwd = path.resolve('/repo');
    const tool = (toolName: string, args: unknown) =>
      copilotRecap({ type: 'tool.execution_start', data: { toolName, arguments: args } }, cwd);
    expect(tool('edit', { path: 'src/a.ts' })).toEqual({ files: [path.join(cwd, 'src', 'a.ts')] });
    const patch = '*** Begin Patch\n*** Update File: one.ts\n@@\n*** Add File: two.ts\n+x';
    expect(tool('apply_patch', patch)?.files).toEqual([
      path.join(cwd, 'two.ts'),
      path.join(cwd, 'one.ts'),
    ]);
    expect(tool('view', { path: 'src/a.ts' })).toBeNull();
  });

  it('summarizes the end of a Claude transcript that is already running', () => {
    const file = path.join(os.tmpdir(), `claude-transcript-${process.pid}.jsonl`);
    const write = (...records: object[]) =>
      fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n'));
    const ask = { type: 'user', message: { content: 'Second question' } };
    const answer = { type: 'assistant', message: { content: 'First answer' } };
    try {
      write(answer, { type: 'system', subtype: 'turn_duration' }, ask);
      expect(summarizeClaudeTranscript(file)).toEqual({
        prompt: 'Second question',
        status: 'active',
      });
      write(ask, answer);
      const old = new Date(Date.now() - 5 * 60_000);
      fs.utimesSync(file, old, old);
      expect(summarizeClaudeTranscript(file)).toMatchObject({
        reply: 'First answer',
        status: 'waiting',
      });
    } finally {
      fs.rmSync(file, { force: true });
    }
  });

  it('keeps the last Copilot exchange and ignores a sub-agent’s answer', async () => {
    const event = (type: string, data = {}, agentId?: string) =>
      JSON.stringify({ type, data, agentId });
    expect(
      await summarizeCopilotEvents([
        event('user.message', { content: 'Old' }),
        event('assistant.message', { content: 'Old answer' }),
        event('user.message', { content: 'New' }),
        event('assistant.message', { content: 'New answer' }),
        event('assistant.message', { content: 'Child answer' }, 'child'),
        event('session.usage_checkpoint'),
      ]),
    ).toMatchObject({ prompt: 'New', reply: 'New answer', state: 'waiting' });
  });
});

describe('detectProjectCommands', () => {
  const directories: string[] = [];
  const project = (files: Record<string, string>) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'project-commands-'));
    directories.push(directory);
    for (const [name, text] of Object.entries(files))
      fs.writeFileSync(path.join(directory, name), text);
    return detectProjectCommands(directory);
  };
  afterEach(() => {
    for (const directory of directories.splice(0))
      fs.rmSync(directory, { recursive: true, force: true });
  });

  it('uses the package manager and script the repository has', () => {
    const tested = JSON.stringify({ scripts: { test: 'vitest run' } });
    expect(project({ 'package.json': tested, 'package-lock.json': '' })).toEqual({
      setupCommand: 'npm ci',
      verifyCommand: 'npm test',
    });
    expect(project({ 'package.json': tested, 'pnpm-lock.yaml': '' }).verifyCommand).toBe(
      'pnpm test',
    );
    const placeholder = { test: 'echo "Error: no test specified" && exit 1', build: 'tsc' };
    expect(
      project({ 'package.json': JSON.stringify({ scripts: placeholder }) }).verifyCommand,
    ).toBe('npm run build');
  });

  it('recognises other ecosystems and admits when it cannot tell', () => {
    expect(project({ 'go.mod': '' }).verifyCommand).toBe('go test ./...');
    expect(project({ 'App.csproj': '' }).verifyCommand).toBe('dotnet test');
    expect(project({ 'pyproject.toml': '[tool.pytest.ini_options]' }).verifyCommand).toBe(
      'python -m pytest',
    );
    expect(project({ 'package.json': '{ not json', 'README.md': '' })).toEqual({
      setupCommand: '',
      verifyCommand: '',
    });
  });
});
