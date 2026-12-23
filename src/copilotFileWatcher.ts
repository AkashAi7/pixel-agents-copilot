// copilotFileWatcher.ts
//
// Watches GitHub Copilot Chat session JSONL files and drives AgentState/webview
// messages — the Copilot equivalent of fileWatcher.ts (which does the same for
// Claude Code JSONL transcripts).
//
// File location (per platform):
//   Windows : %APPDATA%\Code\User\workspaceStorage\<hash>\chatSessions\<id>.jsonl
//   macOS   : ~/Library/Application Support/Code/User/workspaceStorage/<hash>/chatSessions/<id>.jsonl
//   Linux   : ~/.config/Code/User/workspaceStorage/<hash>/chatSessions/<id>.jsonl

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as readline from 'readline';
import * as vscode from 'vscode';

import { sendCurrentAgentStatuses } from './agentManager.js';
import type { CopilotWorkspace } from './copilotEvents.js';
import {
  COPILOT_EVENTS_FILE,
  forgetCopilotPermissions,
  processCopilotEvent,
  readCopilotWorkspace,
  summarizeCopilotEvents,
} from './copilotEvents.js';
import type { CopilotSessionSummary } from './copilotTranscriptParser.js';
import { processCopilotLine, summarizeCopilotSession } from './copilotTranscriptParser.js';
import { ownSessions } from './factory/ownSessions.js';
import { endOfCompleteLines, readCompleteLines } from './jsonl.js';
import type { MessageSink } from './liveFeed.js';
import type { AgentState } from './types.js';

// ── Constants ───────────────────────────────────────────────────────────────

/** Only adopt files modified within this window (avoids re-showing stale old sessions) */
const COPILOT_ACTIVE_THRESHOLD_MS = 30 * 60 * 1_000; // 30 minutes

/** Remove idle Copilot agents after this long; they return as soon as the chat is used again. */
const COPILOT_STALE_TIMEOUT_MS = COPILOT_ACTIVE_THRESHOLD_MS;

/** A turn that stopped writing this long ago was interrupted rather than still running. */
const COPILOT_TURN_TIMEOUT_MS = 2 * 60 * 1_000;

const COPILOT_POLL_INTERVAL_MS = 2_000;

/** Session folders checked at the same time on startup. */
const FOLDER_BATCH = 32;

/** Minimum file size to consider a session worth tracking */
const COPILOT_MIN_SIZE_BYTES = 50;

// ── Platform path helper ───────────────────────────────────────────────────

/**
 * Returns the root workspaceStorage directory for the current VS Code installation.
 * Supports the stable "Code" and Insiders "Code - Insiders" builds.
 */
function getCopilotChatStorageRoot(): string[] {
  const home = os.homedir();
  const roots: string[] = [];

  if (process.platform === 'win32') {
    const appData = process.env['APPDATA'] ?? path.join(home, 'AppData', 'Roaming');
    roots.push(
      path.join(appData, 'Code', 'User', 'workspaceStorage'),
      path.join(appData, 'Code - Insiders', 'User', 'workspaceStorage'),
    );
  } else if (process.platform === 'darwin') {
    const base = path.join(home, 'Library', 'Application Support');
    roots.push(
      path.join(base, 'Code', 'User', 'workspaceStorage'),
      path.join(base, 'Code - Insiders', 'User', 'workspaceStorage'),
    );
  } else {
    // Linux
    const configDir = process.env['XDG_CONFIG_HOME'] ?? path.join(home, '.config');
    roots.push(
      path.join(configDir, 'Code', 'User', 'workspaceStorage'),
      path.join(configDir, 'Code - Insiders', 'User', 'workspaceStorage'),
    );
  }

  return roots.filter((r) => {
    try {
      return fs.existsSync(r);
    } catch {
      return false;
    }
  });
}

/** Every chatSessions directory under the given workspaceStorage roots. */
function chatSessionDirs(storageRoots: string[]): string[] {
  return storageRoots.flatMap((root) => {
    try {
      return fs
        .readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.join(root, entry.name, 'chatSessions'));
    } catch {
      return [];
    }
  });
}

/** Sessions of the Copilot agent live in their own folder, next to a description of their origin. */
function usesEvents(file: string): boolean {
  return path.basename(file) === COPILOT_EVENTS_FILE;
}

function sessionFiles(directory: string): string[] {
  try {
    return fs
      .readdirSync(directory)
      .filter((file) => file.endsWith('.jsonl'))
      .map((file) => path.join(directory, file));
  } catch {
    return [];
  }
}

// ── Internal state ─────────────────────────────────────────────────────────

/** One key per file: VS Code and Node report Windows drive letters in different cases. */
function fileKey(file: string): string {
  const resolved = path.resolve(file);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Tracks which Copilot session files are already being watched */
const trackedCopilotFiles = new Set<string>();

/** Conversations hidden by the user, until this window reloads */
const dismissedCopilotFiles = new Set<string>();

/** FSWatcher disposables keyed by agentId — replaces the setInterval polling approach */
const copilotFileWatcherDisposables = new Map<number, vscode.Disposable>();

/**
 * One-time probe: activate the GitHub.copilot-chat extension and log its exported API surface.
 * When Copilot Chat exposes native tool call events, this is the integration point to replace
 * file-based scraping with zero-latency event subscriptions (full Claude parity).
 */
export async function probeGitHubCopilotChatAPI(): Promise<void> {
  const ext = vscode.extensions.getExtension('GitHub.copilot-chat');
  if (!ext) {
    console.log('[Pixel Agents] GitHub.copilot-chat not installed — file-based fallback active');
    return;
  }
  console.log(`[Pixel Agents] GitHub.copilot-chat v${String(ext.packageJSON.version)} found`);
  try {
    const api = await ext.activate();
    if (api && typeof api === 'object') {
      const keys = Object.keys(api as object);
      console.log(
        `[Pixel Agents] GitHub.copilot-chat API exports: ${
          keys.length > 0 ? keys.join(', ') : '(none — file-based fallback active)'
        }`,
      );
      // Future integration point: if api exposes onToolCallStarted / onDidInvokeTool,
      // subscribe here and replace the FSWatcher approach with native events.
    } else {
      console.log(
        '[Pixel Agents] GitHub.copilot-chat has no exported API — file-based fallback active',
      );
    }
  } catch (e) {
    console.log(`[Pixel Agents] GitHub.copilot-chat probe error: ${e}`);
  }
}

// ── Per-agent file watching ─────────────────────────────────────────────────

function startCopilotFilePolling(
  agentId: number,
  jsonlFile: string,
  agents: Map<number, AgentState>,
  _copilotPollingTimers: Map<number, ReturnType<typeof setInterval>>,
  waitingTimers: Map<number, ReturnType<typeof setTimeout>>,
  webview: MessageSink | undefined,
): void {
  // Use VS Code's FSWatcher for instant OS-level change notification.
  // This replaces the 500ms setInterval poll — reactions are now immediate.
  const dir = vscode.Uri.file(path.dirname(jsonlFile));
  const filename = path.basename(jsonlFile);
  const fsWatcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(dir, filename),
    true, // ignoreCreateEvents — file already exists when we start watching
    false, // DO react to change events — this is the trigger
    true, // ignoreDeleteEvents
  );
  fsWatcher.onDidChange(() => {
    if (!agents.has(agentId)) {
      fsWatcher.dispose();
      copilotFileWatcherDisposables.delete(agentId);
      return;
    }
    readCopilotNewLines(agentId, agents, waitingTimers, webview);
  });
  copilotFileWatcherDisposables.set(agentId, fsWatcher);
}

function readCopilotNewLines(
  agentId: number,
  agents: Map<number, AgentState>,
  waitingTimers: Map<number, ReturnType<typeof setTimeout>>,
  webview: MessageSink | undefined,
): void {
  const agent = agents.get(agentId);
  if (!agent) return;

  try {
    if (fs.statSync(agent.jsonlFile).size <= agent.fileOffset) return; // no new data

    const { lines, offset } = readCompleteLines(agent.jsonlFile, agent.fileOffset);
    agent.fileOffset = offset;

    for (const line of lines) {
      if (!line.trim()) continue;
      if (usesEvents(agent.jsonlFile))
        processCopilotEvent(agentId, line, agents, waitingTimers, webview);
      else processCopilotLine(agentId, line, agents, waitingTimers, webview);
    }
  } catch {
    // File may have been deleted or moved — ignore silently
  }
}

// ── Agent creation ─────────────────────────────────────────────────────────

function createCopilotAgent(
  jsonlFile: string,
  summary: CopilotSessionSummary,
  read: { end: number; mtimeMs: number },
  workspace: CopilotWorkspace | undefined,
  nextAgentIdRef: { current: number },
  agents: Map<number, AgentState>,
  copilotPollingTimers: Map<number, ReturnType<typeof setInterval>>,
  waitingTimers: Map<number, ReturnType<typeof setTimeout>>,
  webview: MessageSink | undefined,
  persistAgents: () => void,
): void {
  const id = nextAgentIdRef.current++;
  const sessionId = workspace
    ? path.basename(path.dirname(jsonlFile))
    : path.basename(jsonlFile, '.jsonl');
  const agentType = !workspace ? 'copilot-chat' : workspace.chat ? 'copilot-agent' : 'copilot-cli';

  // Follow on from where the summary stopped reading.
  const fileOffset = read.end;
  const interrupted =
    summary.state === 'active' && Date.now() - read.mtimeMs > COPILOT_TURN_TIMEOUT_MS;
  const state = interrupted ? undefined : summary.state;

  const agent: AgentState = {
    id,
    sessionId,
    terminalRef: undefined,
    isExternal: true,
    agentSource: 'copilot',
    agentType,
    label: workspace?.title ?? summary.title,
    workingDirectory: workspace?.cwd,
    projectDir: path.dirname(jsonlFile),
    jsonlFile,
    fileOffset,
    lineBuffer: '',
    activeToolIds: new Set(),
    activeToolStatuses: new Map(),
    activeToolNames: new Map(),
    activeSubagentToolIds: new Map(),
    activeSubagentToolNames: new Map(),
    backgroundAgentToolIds: new Set(),
    isWaiting: state === 'waiting',
    permissionSent: state === 'needsInput',
    hadToolsInTurn: false,
    active: state === 'active',
    hookDelivered: false,
    lastDataAt: Date.now(),
    linesProcessed: 0,
    seenUnknownRecordTypes: new Set(),
    folderName: undefined,
  };

  agents.set(id, agent);
  persistAgents();

  console.log(`[Pixel Agents] Copilot agent ${id} created for ${path.basename(jsonlFile)}`);

  webview?.postMessage({
    type: 'agentCreated',
    id,
    isExternal: true,
    agentSource: 'copilot',
    agentType,
    label: agent.label,
    workingDirectory: agent.workingDirectory,
  });
  const { prompt, reply, files } = summary;
  webview?.postMessage({ type: 'agentRecap', id, prompt, reply, files, replay: true });
  sendCurrentAgentStatuses(new Map([[id, agent]]), webview);

  startCopilotFilePolling(id, jsonlFile, agents, copilotPollingTimers, waitingTimers, webview);
  readCopilotNewLines(id, agents, waitingTimers, webview);
}

// ── Stale agent removal ────────────────────────────────────────────────────

function forgetCopilotAgent(
  agentId: number,
  agents: Map<number, AgentState>,
  copilotPollingTimers: Map<number, ReturnType<typeof setInterval>>,
  waitingTimers: Map<number, ReturnType<typeof setTimeout>>,
  persistAgents: () => void,
  webview: MessageSink | undefined,
): void {
  const agent = agents.get(agentId);
  if (!agent) return;
  trackedCopilotFiles.delete(fileKey(agent.jsonlFile));
  copilotFileWatcherDisposables.get(agentId)?.dispose();
  copilotFileWatcherDisposables.delete(agentId);
  clearInterval(copilotPollingTimers.get(agentId));
  copilotPollingTimers.delete(agentId);
  clearTimeout(waitingTimers.get(agentId));
  waitingTimers.delete(agentId);
  forgetCopilotPermissions(agentId);
  agents.delete(agentId);
  persistAgents();
  webview?.postMessage({ type: 'agentClosed', id: agentId });
}

function removeStaleCopilotAgents(
  agents: Map<number, AgentState>,
  copilotPollingTimers: Map<number, ReturnType<typeof setInterval>>,
  waitingTimers: Map<number, ReturnType<typeof setTimeout>>,
  webview: MessageSink | undefined,
  persistAgents: () => void,
): void {
  const now = Date.now();

  for (const [id, agent] of agents) {
    if (agent.agentSource !== 'copilot') continue;

    // Check if the file has gone stale
    const timeSinceData = now - agent.lastDataAt;
    if (timeSinceData < COPILOT_STALE_TIMEOUT_MS) continue;

    // Also check file mtime to be sure
    try {
      const stat = fs.statSync(agent.jsonlFile);
      if (now - stat.mtimeMs < COPILOT_STALE_TIMEOUT_MS) continue;
    } catch {
      // File deleted — always remove
    }

    console.log(`[Pixel Agents] Removing stale Copilot agent ${id}`);

    forgetCopilotAgent(id, agents, copilotPollingTimers, waitingTimers, persistAgents, webview);
  }
}

// ── Main scanner ───────────────────────────────────────────────────────────

export interface CopilotScanner {
  /** Applies a changed "all workspaces" setting: hides out-of-scope chats, finds new ones. */
  rescan: () => void;
  dispose: () => void;
}

/**
 * Discovers Copilot conversations and follows them. Only this window's own chats are shown unless
 * the user asked for every workspace.
 */
export function startCopilotSessionScanning(
  currentDir: string,
  watchAll: { current: boolean },
  nextAgentIdRef: { current: number },
  agents: Map<number, AgentState>,
  copilotPollingTimers: Map<number, ReturnType<typeof setInterval>>,
  waitingTimers: Map<number, ReturnType<typeof setTimeout>>,
  webview: MessageSink | undefined,
  persistAgents: () => void,
): CopilotScanner {
  const storageRoots = getCopilotChatStorageRoot();
  let disposed = false;
  const agentRoot = path.join(os.homedir(), '.copilot', 'session-state');
  const inScope = (file: string, cwd?: string) => {
    if (watchAll.current) return true;
    if (!usesEvents(file)) return path.relative(currentDir, path.dirname(file)) === '';
    return (vscode.workspace.workspaceFolders ?? []).some(({ uri }) => {
      const relative = cwd && path.relative(uri.fsPath, cwd);
      return relative !== undefined && !/^\.\.|^[a-z]:/i.test(relative);
    });
  };

  const reading = new Set<string>();

  // A chat without a request yet is picked up by a later check.
  async function tryAdoptFile(candidate: string): Promise<void> {
    const file = path.resolve(candidate);
    const key = fileKey(candidate);
    let workspace: CopilotWorkspace | undefined;
    const wanted = () =>
      (inScope(file, workspace?.cwd) || (usesEvents(file) && !workspace)) &&
      !ownSessions.has(path.basename(path.dirname(file))) &&
      !trackedCopilotFiles.has(key) &&
      !dismissedCopilotFiles.has(key);
    if (!wanted() || reading.has(key)) return;
    reading.add(key);
    try {
      const { size, mtimeMs } = await fs.promises.stat(file);
      if (size < COPILOT_MIN_SIZE_BYTES || Date.now() - mtimeMs > COPILOT_ACTIVE_THRESHOLD_MS)
        return;
      if (usesEvents(file)) {
        workspace = await readCopilotWorkspace(file);
        const worktree = workspace.cwd?.includes(`${path.sep}pixel-factory${path.sep}`);
        if (worktree || !wanted()) return;
      }
      const end = await endOfCompleteLines(file, size);
      if (!end) return;
      // Histories can exceed 100 MB, so they are streamed rather than read in one blocking call.
      const lines = readline.createInterface({
        input: fs.createReadStream(file, { end: end - 1 }),
        crlfDelay: Infinity,
      });
      const summary = usesEvents(file)
        ? await summarizeCopilotEvents(lines, workspace?.cwd)
        : await summarizeCopilotSession(lines);
      if (disposed || !summary.started || !wanted()) return;
      trackedCopilotFiles.add(key);
      createCopilotAgent(
        file,
        summary,
        { end, mtimeMs },
        workspace,
        nextAgentIdRef,
        agents,
        copilotPollingTimers,
        waitingTimers,
        webview,
        persistAgents,
      );
    } catch {
      // The file was removed or is locked; the next check tries again.
    } finally {
      reading.delete(key);
    }
  }

  function scan(): void {
    const directories = new Set([
      currentDir,
      ...(watchAll.current ? chatSessionDirs(storageRoots) : []),
    ]);
    for (const directory of directories)
      for (const file of sessionFiles(directory)) void tryAdoptFile(file);
  }

  // Changes matter as much as creation: an old conversation can be picked up again at any time.
  const patterns = storageRoots.map(
    (root) => new vscode.RelativePattern(vscode.Uri.file(root), '**/chatSessions/*.jsonl'),
  );
  if (!storageRoots.some((root) => !path.relative(root, currentDir).startsWith('..'))) {
    patterns.push(new vscode.RelativePattern(vscode.Uri.file(currentDir), '*.jsonl'));
  }
  const disposables: vscode.Disposable[] = patterns.map((pattern) => {
    const watcher = vscode.workspace.createFileSystemWatcher(pattern, false, false, true);
    watcher.onDidCreate((uri) => void tryAdoptFile(uri.fsPath));
    watcher.onDidChange((uri) => void tryAdoptFile(uri.fsPath));
    return watcher;
  });
  scan();

  async function refreshTitle(id: number, agent: AgentState): Promise<void> {
    try {
      const { title } = await readCopilotWorkspace(agent.jsonlFile);
      if (!title || title === agent.label || agents.get(id) !== agent) return;
      agent.label = title;
      webview?.postMessage({ type: 'agentRenamed', id, label: title });
    } catch {
      // The title is cosmetic; the next change tries again.
    }
  }

  // There can be thousands of these folders, so those that already exist are checked once and then
  // left to the file watcher. Only new ones, which it can miss, are checked again.
  const knownFolders = new Set<string>();
  let checkedExisting = false;
  const newFolders = new Map<string, number>();
  let listing = false;
  async function scanAgentSessions(): Promise<void> {
    if (listing) return;
    listing = true;
    try {
      const added = (await fs.promises.readdir(agentRoot)).filter(
        (folder) => !knownFolders.has(folder),
      );
      for (const folder of added) knownFolders.add(folder);
      if (!checkedExisting) {
        checkedExisting = true;
        for (let i = 0; i < added.length && !disposed; i += FOLDER_BATCH)
          await Promise.all(
            added
              .slice(i, i + FOLDER_BATCH)
              .map((folder) => tryAdoptFile(path.join(agentRoot, folder, COPILOT_EVENTS_FILE))),
          );
        return;
      }
      for (const folder of added) newFolders.set(folder, Date.now());
      for (const [folder, since] of newFolders) {
        const file = path.join(agentRoot, folder, COPILOT_EVENTS_FILE);
        await tryAdoptFile(file);
        if (trackedCopilotFiles.has(fileKey(file)) || Date.now() - since > COPILOT_TURN_TIMEOUT_MS)
          newFolders.delete(folder);
      }
    } catch {
      // Copilot has not been used on this machine yet, so every folder that appears is new.
      checkedExisting = true;
    } finally {
      listing = false;
    }
  }
  const agentWatcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(vscode.Uri.file(agentRoot), `*/${COPILOT_EVENTS_FILE}`),
    false,
    false,
    true,
  );
  agentWatcher.onDidCreate((uri) => void tryAdoptFile(uri.fsPath));
  agentWatcher.onDidChange((uri) => void tryAdoptFile(uri.fsPath));
  disposables.push(agentWatcher);
  void scanAgentSessions();

  // File events are not reliable for a folder that does not exist yet, which is the case before a
  // workspace's first chat, so this window's own chats are also checked directly.
  const pollTimer = setInterval(() => {
    void scanAgentSessions();
    for (const file of sessionFiles(currentDir)) void tryAdoptFile(file);
    for (const [id, agent] of agents) {
      if (agent.agentSource !== 'copilot') continue;
      readCopilotNewLines(id, agents, waitingTimers, webview);
      // A chat is often named after its last event, so the title is checked every time.
      if (usesEvents(agent.jsonlFile)) void refreshTitle(id, agent);
    }
  }, COPILOT_POLL_INTERVAL_MS);

  const staleTimer = setInterval(() => {
    removeStaleCopilotAgents(agents, copilotPollingTimers, waitingTimers, webview, persistAgents);
  }, 60_000);

  return {
    rescan() {
      for (const [id, agent] of [...agents]) {
        if (agent.agentSource === 'copilot' && !inScope(agent.jsonlFile, agent.workingDirectory))
          forgetCopilotAgent(
            id,
            agents,
            copilotPollingTimers,
            waitingTimers,
            persistAgents,
            webview,
          );
      }
      scan();
      knownFolders.clear();
      newFolders.clear();
      checkedExisting = false;
      void scanAgentSessions();
    },
    dispose() {
      disposed = true;
      for (const disposable of disposables) disposable.dispose();
      clearInterval(pollTimer);
      clearInterval(staleTimer);
    },
  };
}

/** Hides a conversation until this window reloads. The conversation itself is untouched. */
export function dismissCopilotAgent(
  agentId: number,
  agents: Map<number, AgentState>,
  copilotPollingTimers: Map<number, ReturnType<typeof setInterval>>,
  waitingTimers: Map<number, ReturnType<typeof setTimeout>>,
  persistAgents: () => void,
  webview: MessageSink | undefined,
): void {
  const agent = agents.get(agentId);
  if (!agent || agent.agentSource !== 'copilot') return;

  dismissedCopilotFiles.add(fileKey(agent.jsonlFile));
  forgetCopilotAgent(agentId, agents, copilotPollingTimers, waitingTimers, persistAgents, webview);
}
