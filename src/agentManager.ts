import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

import { JSONL_POLL_INTERVAL_MS } from '../server/src/constants.js';
import { TERMINAL_NAME_PREFIX, WORKSPACE_KEY_AGENTS } from './constants.js';
import { ensureProjectScan, readNewLines, startFileWatching } from './fileWatcher.js';
import { claudeLaunch, commandName } from './launchCommand.js';
import type { MessageSink } from './liveFeed.js';
import { summarizeClaudeTranscript } from './recap.js';
import { cancelPermissionTimer, cancelWaitingTimer } from './timerManager.js';
import type { AgentState, PersistedAgent } from './types.js';

const RESTORE_MAX_AGE_MS = 30 * 60_000;

function terminalFolder(terminal: vscode.Terminal | undefined): string | undefined {
  const options = terminal?.creationOptions;
  const cwd =
    terminal?.shellIntegration?.cwd ?? (options && 'cwd' in options ? options.cwd : undefined);
  return typeof cwd === 'string' ? cwd : cwd?.fsPath;
}

function newAgent(
  fields: Pick<AgentState, 'id' | 'sessionId' | 'projectDir' | 'jsonlFile'> & Partial<AgentState>,
): AgentState {
  return {
    isExternal: false,
    fileOffset: 0,
    lineBuffer: '',
    activeToolIds: new Set(),
    activeToolStatuses: new Map(),
    activeToolNames: new Map(),
    activeSubagentToolIds: new Map(),
    activeSubagentToolNames: new Map(),
    backgroundAgentToolIds: new Set(),
    isWaiting: false,
    permissionSent: false,
    hadToolsInTurn: false,
    lastDataAt: 0,
    linesProcessed: 0,
    seenUnknownRecordTypes: new Set(),
    hookDelivered: false,
    ...fields,
  };
}

export function setLaunchStatus(
  agent: AgentState,
  status: NonNullable<AgentState['launchStatus']>,
  webview: MessageSink | undefined,
): void {
  agent.launchStatus = status;
  webview?.postMessage({ type: 'agentStatus', id: agent.id, status });
}

/** Once the agent has exited, its terminal is a plain shell. */
export function hasExited(agent: AgentState): boolean {
  return agent.launchStatus === 'finished' || agent.launchStatus === 'failed';
}

/** Whether a shell command that started or ended in this agent's terminal is the agent itself. */
export function isAgentCommand(agent: AgentState, commandLine: string): boolean {
  return commandLine.includes(agent.launchCommand ?? agent.sessionId);
}

const SHELL_READY_TIMEOUT_MS = 10_000;

/**
 * Runs a command once the shell can take it. Text typed while a shell is still starting can be
 * discarded, so typing is only the fallback for shells without VS Code's integration.
 */
function runWhenReady(terminal: vscode.Terminal, command: string): void {
  let done = false;
  const run = (shell?: vscode.TerminalShellIntegration) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    ready.dispose();
    if (terminal.exitStatus) return;
    if (shell) shell.executeCommand(command);
    else terminal.sendText(command);
  };
  const ready = vscode.window.onDidChangeTerminalShellIntegration((event) => {
    if (event.terminal === terminal) run(event.shellIntegration);
  });
  const timer = setTimeout(() => run(), SHELL_READY_TIMEOUT_MS);
  if (terminal.shellIntegration) run(terminal.shellIntegration);
}

/** Runs any command in a terminal and shows it as an agent. It has no transcript to follow. */
export function launchCommandTerminal(
  command: string,
  name: string,
  nextAgentIdRef: { current: number },
  agents: Map<number, AgentState>,
  webview: MessageSink | undefined,
  persistAgents: () => void,
): void {
  const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? os.homedir();
  const label = name || commandName(command);
  const terminal = vscode.window.createTerminal({ name: label, cwd });
  const agent = newAgent({
    id: nextAgentIdRef.current++,
    sessionId: crypto.randomUUID(),
    terminalRef: terminal,
    projectDir: '',
    jsonlFile: '',
    agentType: 'custom',
    label,
    launchCommand: command,
  });
  agents.set(agent.id, agent);
  persistAgents();
  webview?.postMessage({
    type: 'agentCreated',
    id: agent.id,
    label,
    agentType: 'custom',
    workingDirectory: cwd,
  });
  setLaunchStatus(agent, 'terminal', webview);
  terminal.show();
  runWhenReady(terminal, command);
}

export function getProjectDirPath(cwd?: string): string {
  // Fall back to home directory when no workspace folder is open.
  // This is the common case on Linux/macOS when VS Code is launched without a folder
  // (e.g. `code` with no arguments). Claude Code writes JSONL files to
  // ~/.claude/projects/<hash>/ where <hash> is derived from the process cwd, so we
  // must use the same directory as the terminal's working directory.
  const workspacePath = cwd || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || os.homedir();
  const dirName = workspacePath.replace(/[^a-zA-Z0-9-]/g, '-');
  const projectDir = path.join(os.homedir(), '.claude', 'projects', dirName);
  console.log(`[Pixel Agents] Project dir: ${workspacePath} → ${dirName}`);

  // Verify the directory exists; if not, try fuzzy matching against existing dirs
  if (!fs.existsSync(projectDir)) {
    const projectsRoot = path.join(os.homedir(), '.claude', 'projects');
    try {
      if (fs.existsSync(projectsRoot)) {
        const candidates = fs.readdirSync(projectsRoot);
        // Try case-insensitive match (handles Windows drive letter casing)
        const lowerDirName = dirName.toLowerCase();
        const match = candidates.find((c) => c.toLowerCase() === lowerDirName);
        if (match && match !== dirName) {
          const matchedDir = path.join(projectsRoot, match);
          console.log(
            `[Pixel Agents] Project dir not found, using case-insensitive match: ${dirName} → ${match}`,
          );
          return matchedDir;
        }
        if (!match) {
          console.warn(
            `[Pixel Agents] Project dir does not exist: ${projectDir}. ` +
              `Available dirs (${candidates.length}): ${candidates.slice(0, 5).join(', ')}${candidates.length > 5 ? '...' : ''}`,
          );
        }
      }
    } catch {
      // Ignore scan errors
    }
  }
  return projectDir;
}

export async function launchNewTerminal(
  nextAgentIdRef: { current: number },
  nextTerminalIndexRef: { current: number },
  agents: Map<number, AgentState>,
  activeAgentIdRef: { current: number | null },
  knownJsonlFiles: Set<string>,
  fileWatchers: Map<number, fs.FSWatcher>,
  pollingTimers: Map<number, ReturnType<typeof setInterval>>,
  waitingTimers: Map<number, ReturnType<typeof setTimeout>>,
  permissionTimers: Map<number, ReturnType<typeof setTimeout>>,
  jsonlPollTimers: Map<number, ReturnType<typeof setInterval>>,
  projectScanTimerRef: { current: ReturnType<typeof setInterval> | null },
  webview: MessageSink | undefined,
  persistAgents: () => void,
  folderPath?: string,
  initialTask?: string,
): Promise<void> {
  const folders = vscode.workspace.workspaceFolders;
  // Use home directory as fallback cwd when no workspace is open (common on Linux/macOS).
  // This ensures the terminal starts in a predictable location that matches the project
  // dir hash Claude Code will use for JSONL transcript files.
  const cwd = folderPath || folders?.[0]?.uri.fsPath || os.homedir();
  const isMultiRoot = !!(folders && folders.length > 1);
  const idx = nextTerminalIndexRef.current++;
  const label = `${TERMINAL_NAME_PREFIX} #${idx}`;
  const sessionId = crypto.randomUUID();
  const launch = claudeLaunch(sessionId, initialTask, vscode.env.shell);
  const terminal = vscode.window.createTerminal({ name: label, cwd, env: launch.env });

  const projectDir = getProjectDirPath(cwd);

  // Pre-register expected JSONL file so project scan won't treat it as a /clear file
  const expectedFile = path.join(projectDir, `${sessionId}.jsonl`);
  knownJsonlFiles.add(expectedFile);

  // Create agent immediately (before JSONL file exists)
  const id = nextAgentIdRef.current++;
  const folderName = isMultiRoot && cwd ? path.basename(cwd) : undefined;
  const agent = newAgent({
    id,
    sessionId,
    terminalRef: terminal,
    projectDir,
    jsonlFile: expectedFile,
    folderName,
    agentType: 'claude-cli',
    label,
  });

  agents.set(id, agent);
  activeAgentIdRef.current = id;
  persistAgents();
  console.log(`[Pixel Agents] Agent ${id}: created for terminal ${terminal.name}`);
  webview?.postMessage({
    type: 'agentCreated',
    id,
    label,
    folderName,
    agentType: 'claude-cli',
    workingDirectory: cwd,
  });
  setLaunchStatus(agent, 'starting', webview);
  terminal.show();
  runWhenReady(terminal, launch.command);
  if (launch.pasteTask && initialTask) {
    await vscode.env.clipboard.writeText(initialTask);
    void vscode.window.showInformationMessage(
      'Pixel Agents: task copied to the clipboard. Paste it once Claude is ready.',
    );
  }

  ensureProjectScan(
    projectDir,
    knownJsonlFiles,
    projectScanTimerRef,
    activeAgentIdRef,
    nextAgentIdRef,
    agents,
    fileWatchers,
    pollingTimers,
    waitingTimers,
    permissionTimers,
    webview,
    persistAgents,
  );

  // Poll for the specific JSONL file to appear
  let pollCount = 0;
  console.log(`[Pixel Agents] Agent ${id}: waiting for JSONL at ${agent.jsonlFile}`);
  const pollTimer = setInterval(() => {
    pollCount++;
    try {
      if (fs.existsSync(agent.jsonlFile)) {
        console.log(
          `[Pixel Agents] Agent ${id}: found JSONL file ${path.basename(agent.jsonlFile)} (after ${pollCount}s)`,
        );
        clearInterval(pollTimer);
        jsonlPollTimers.delete(id);
        if (agent.launchStatus === 'starting' || agent.launchStatus === 'unconfirmed')
          setLaunchStatus(agent, 'ready', webview);
        startFileWatching(
          id,
          agent.jsonlFile,
          agents,
          fileWatchers,
          pollingTimers,
          waitingTimers,
          permissionTimers,
          webview,
        );
        readNewLines(id, agents, waitingTimers, permissionTimers, webview);
      } else if (pollCount === 20) {
        // Claude writes nothing until its first prompt, so a quiet but running CLI is simply ready.
        if (agent.launchStatus === 'starting')
          setLaunchStatus(
            agent,
            agent.processSeen && !initialTask ? 'ready' : 'unconfirmed',
            webview,
          );
        // After 20s of polling, warn with path details to help diagnose path encoding mismatches
        const dirExists = fs.existsSync(projectDir);
        let dirContents = '';
        if (dirExists) {
          try {
            const files = fs.readdirSync(projectDir).filter((f) => f.endsWith('.jsonl'));
            dirContents =
              files.length > 0
                ? `Dir has ${files.length} JSONL file(s): ${files.slice(0, 3).join(', ')}${files.length > 3 ? '...' : ''}`
                : 'Dir exists but has no JSONL files';
          } catch {
            dirContents = 'Dir exists but unreadable';
          }
        } else {
          dirContents = 'Dir does not exist';
        }
        console.warn(
          `[Pixel Agents] Agent ${id}: JSONL file not found after 20s. ` +
            `Expected: ${agent.jsonlFile}. ${dirContents}`,
        );
      }
    } catch {
      /* file may not exist yet */
    }
  }, JSONL_POLL_INTERVAL_MS);
  jsonlPollTimers.set(id, pollTimer);
}

export function removeAgent(
  agentId: number,
  agents: Map<number, AgentState>,
  fileWatchers: Map<number, fs.FSWatcher>,
  pollingTimers: Map<number, ReturnType<typeof setInterval>>,
  waitingTimers: Map<number, ReturnType<typeof setTimeout>>,
  permissionTimers: Map<number, ReturnType<typeof setTimeout>>,
  jsonlPollTimers: Map<number, ReturnType<typeof setInterval>>,
  persistAgents: () => void,
): void {
  const agent = agents.get(agentId);
  if (!agent) return;

  // Stop JSONL poll timer
  const jpTimer = jsonlPollTimers.get(agentId);
  if (jpTimer) {
    clearInterval(jpTimer);
  }
  jsonlPollTimers.delete(agentId);

  // Stop file watching
  fileWatchers.get(agentId)?.close();
  fileWatchers.delete(agentId);
  const pt = pollingTimers.get(agentId);
  if (pt) {
    clearInterval(pt);
  }
  pollingTimers.delete(agentId);

  // Cancel timers
  cancelWaitingTimer(agentId, waitingTimers);
  cancelPermissionTimer(agentId, permissionTimers);

  // Remove from maps
  agents.delete(agentId);
  persistAgents();
}

export function persistAgents(
  agents: Map<number, AgentState>,
  context: vscode.ExtensionContext,
): void {
  const persisted: PersistedAgent[] = [];
  for (const agent of agents.values()) {
    persisted.push({
      id: agent.id,
      sessionId: agent.sessionId,
      terminalName: agent.terminalRef?.name ?? '',
      isExternal: agent.isExternal || undefined,
      agentSource: agent.agentSource,
      agentType: agent.agentType,
      jsonlFile: agent.jsonlFile,
      projectDir: agent.projectDir,
      folderName: agent.folderName,
      label: agent.label,
      launchCommand: agent.launchCommand,
    });
  }
  context.workspaceState.update(WORKSPACE_KEY_AGENTS, persisted);
}

/** Shows what a session was last asked, answered and doing before it was picked up here. */
export function reportClaudeHistory(agent: AgentState, webview: MessageSink | undefined): void {
  try {
    const { status, ...recap } = summarizeClaudeTranscript(agent.jsonlFile);
    webview?.postMessage({ type: 'agentRecap', id: agent.id, ...recap, replay: true });
    if (!status) return;
    agent.isWaiting = status === 'waiting';
    agent.active = status === 'active';
    webview?.postMessage({ type: 'agentStatus', id: agent.id, status, replay: true });
  } catch {
    // An unreadable history only means that the card starts empty.
  }
}

/**
 * Reattaches sessions from before a window reload. Returns the ones whose terminal VS Code has not
 * brought back yet.
 */
export function restoreAgents(
  persisted: PersistedAgent[],
  nextAgentIdRef: { current: number },
  nextTerminalIndexRef: { current: number },
  agents: Map<number, AgentState>,
  knownJsonlFiles: Set<string>,
  fileWatchers: Map<number, fs.FSWatcher>,
  pollingTimers: Map<number, ReturnType<typeof setInterval>>,
  waitingTimers: Map<number, ReturnType<typeof setTimeout>>,
  permissionTimers: Map<number, ReturnType<typeof setTimeout>>,
  jsonlPollTimers: Map<number, ReturnType<typeof setInterval>>,
  projectScanTimerRef: { current: ReturnType<typeof setInterval> | null },
  activeAgentIdRef: { current: number | null },
  webview: MessageSink | undefined,
  doPersist: () => void,
): PersistedAgent[] {
  const missing: PersistedAgent[] = [];
  if (persisted.length === 0) return missing;

  const liveTerminals = vscode.window.terminals;
  let maxId = 0;
  let maxIdx = 0;
  let restoredProjectDir: string | null = null;

  for (const p of persisted) {
    // The Copilot scanner finds recent conversations again and follows them with its own parser.
    if (p.agentSource === 'copilot') continue;

    let terminal: vscode.Terminal | undefined;
    const isExternal = p.isExternal ?? false;

    if (isExternal) {
      // Only recent ones: the scanner finds an older session again as soon as it is used.
      try {
        if (Date.now() - fs.statSync(p.jsonlFile).mtimeMs > RESTORE_MAX_AGE_MS) continue;
      } catch {
        continue;
      }
    } else {
      // Terminal agents — find matching terminal by name
      const owned = new Set([...agents.values()].map((agent) => agent.terminalRef));
      terminal = liveTerminals.find((t) => t.name === p.terminalName && !owned.has(t));
      if (!terminal) {
        missing.push(p);
        continue;
      }
    }

    const agent = newAgent({
      id: p.id,
      sessionId: p.sessionId || path.basename(p.jsonlFile, '.jsonl'),
      terminalRef: terminal,
      isExternal,
      agentSource: p.agentSource,
      agentType: p.agentType,
      projectDir: p.projectDir,
      jsonlFile: p.jsonlFile,
      folderName: p.folderName,
      label: p.label,
      launchCommand: p.launchCommand,
    });

    agents.set(p.id, agent);
    if (p.jsonlFile) knownJsonlFiles.add(p.jsonlFile);
    webview?.postMessage({
      type: 'agentCreated',
      id: p.id,
      label: p.label,
      folderName: p.folderName,
      agentType: p.agentType,
      isExternal,
      workingDirectory: terminalFolder(terminal),
    });
    if (isExternal) {
      console.log(`[Pixel Agents] Restored external agent ${p.id} → ${path.basename(p.jsonlFile)}`);
    } else {
      console.log(`[Pixel Agents] Restored agent ${p.id} → terminal "${p.terminalName}"`);
    }

    if (p.id > maxId) maxId = p.id;
    // Extract terminal index from name like "Claude Code #3"
    const match = p.terminalName.match(/#(\d+)$/);
    if (match) {
      const idx = parseInt(match[1], 10);
      if (idx > maxIdx) maxIdx = idx;
    }

    if (p.agentType === 'custom') {
      setLaunchStatus(agent, 'terminal', webview);
      continue;
    }

    restoredProjectDir = p.projectDir;

    // Start file watching if JSONL exists, skipping to end of file
    try {
      if (fs.existsSync(p.jsonlFile)) {
        agent.fileOffset = fs.statSync(p.jsonlFile).size;
        reportClaudeHistory(agent, webview);
        startFileWatching(
          p.id,
          p.jsonlFile,
          agents,
          fileWatchers,
          pollingTimers,
          waitingTimers,
          permissionTimers,
          webview,
        );
      } else {
        // Poll for the file to appear
        const pollTimer = setInterval(() => {
          try {
            if (fs.existsSync(agent.jsonlFile)) {
              console.log(`[Pixel Agents] Restored agent ${p.id}: found JSONL file`);
              clearInterval(pollTimer);
              jsonlPollTimers.delete(p.id);
              const stat = fs.statSync(agent.jsonlFile);
              agent.fileOffset = stat.size;
              startFileWatching(
                p.id,
                agent.jsonlFile,
                agents,
                fileWatchers,
                pollingTimers,
                waitingTimers,
                permissionTimers,
                webview,
              );
            }
          } catch {
            /* file may not exist yet */
          }
        }, JSONL_POLL_INTERVAL_MS);
        jsonlPollTimers.set(p.id, pollTimer);
      }
    } catch {
      /* ignore errors during restore */
    }
  }

  // Advance counters past restored IDs
  if (maxId >= nextAgentIdRef.current) {
    nextAgentIdRef.current = maxId + 1;
  }
  if (maxIdx >= nextTerminalIndexRef.current) {
    nextTerminalIndexRef.current = maxIdx + 1;
  }

  // Re-persist cleaned-up list (removes entries whose terminals are gone)
  doPersist();

  // Start project scan for /clear detection
  if (restoredProjectDir) {
    ensureProjectScan(
      restoredProjectDir,
      knownJsonlFiles,
      projectScanTimerRef,
      activeAgentIdRef,
      nextAgentIdRef,
      agents,
      fileWatchers,
      pollingTimers,
      waitingTimers,
      permissionTimers,
      webview,
      doPersist,
    );
  }
  return missing;
}

/** Reports what a session that was already running is doing. `replay` means nothing just happened. */
export function sendCurrentAgentStatuses(
  agents: Map<number, AgentState>,
  webview: MessageSink | undefined,
): void {
  if (!webview) return;
  for (const [id, agent] of agents) {
    for (const [toolId, status] of agent.activeToolStatuses) {
      webview.postMessage({ type: 'agentToolStart', id, toolId, status, replay: true });
    }
    if (agent.permissionSent) {
      webview.postMessage({ type: 'agentToolPermission', id, replay: true });
      continue;
    }
    const status = hasExited(agent)
      ? agent.launchStatus
      : agent.isWaiting
        ? 'waiting'
        : agent.active || agent.hadToolsInTurn
          ? 'active'
          : agent.launchStatus;
    if (status) webview.postMessage({ type: 'agentStatus', id, status, replay: true });
  }
}
