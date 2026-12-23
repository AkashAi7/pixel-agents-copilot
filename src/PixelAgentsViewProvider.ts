import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

import type { HookEvent } from '../server/src/hookEventHandler.js';
import { HookEventHandler } from '../server/src/hookEventHandler.js';
import {
  areHooksInstalled,
  copyHookScript,
  installHooks,
  uninstallHooks,
} from '../server/src/providers/file/claudeHookInstaller.js';
import { PixelAgentsServer } from '../server/src/server.js';
import { ticketsForYou } from '../shared/factory.js';
import {
  getProjectDirPath,
  hasExited,
  isAgentCommand,
  launchCommandTerminal,
  launchNewTerminal,
  persistAgents,
  removeAgent,
  restoreAgents,
  setLaunchStatus,
} from './agentManager.js';
import type { LoadedCharacterSprites } from './assetLoader.js';
import {
  loadCharacterSprites,
  loadExternalCharacterSprites,
  mergeCharacterSprites,
  sendCharacterSpritesToWebview,
} from './assetLoader.js';
import { Attention, notificationLevel, setNotificationLevel } from './attention.js';
import { readConfig } from './configPersistence.js';
import {
  GLOBAL_KEY_HOOKS_ENABLED,
  GLOBAL_KEY_SOUND_ENABLED,
  GLOBAL_KEY_WATCH_ALL_SESSIONS,
  VIEW_ID,
  WORKSPACE_KEY_AGENTS,
} from './constants.js';
import type { CopilotScanner } from './copilotFileWatcher.js';
import {
  dismissCopilotAgent,
  probeGitHubCopilotChatAPI,
  startCopilotSessionScanning,
} from './copilotFileWatcher.js';
import { FactoryController } from './factory/controller.js';
import {
  dismissedJsonlFiles,
  ensureProjectScan,
  startExternalSessionScanning,
  startStaleExternalAgentCheck,
} from './fileWatcher.js';
import { LiveFeed } from './liveFeed.js';
import { NoticeClaims } from './noticeClaims.js';
import { cancelPermissionTimer, cancelWaitingTimer } from './timerManager.js';
import type { AgentState, PersistedAgent } from './types.js';

export class PixelAgentsViewProvider implements vscode.WebviewViewProvider {
  nextAgentId = { current: 1 };
  nextTerminalIndex = { current: 1 };
  agents = new Map<number, AgentState>();
  webviewView: vscode.WebviewView | undefined;

  // Per-agent timers
  fileWatchers = new Map<number, fs.FSWatcher>();
  pollingTimers = new Map<number, ReturnType<typeof setInterval>>();
  waitingTimers = new Map<number, ReturnType<typeof setTimeout>>();
  jsonlPollTimers = new Map<number, ReturnType<typeof setInterval>>();
  permissionTimers = new Map<number, ReturnType<typeof setTimeout>>();

  // Copilot Chat session polling timers (separate from Claude Code timers)
  copilotPollingTimers = new Map<number, ReturnType<typeof setInterval>>();
  copilotScanner: CopilotScanner | null = null;

  // /clear detection: project-level scan for new JSONL files
  activeAgentId = { current: null as number | null };
  knownJsonlFiles = new Set<string>();
  projectScanTimer = { current: null as ReturnType<typeof setInterval> | null };

  // External session detection (VS Code extension panel, etc.)
  externalScanTimer: ReturnType<typeof setInterval> | null = null;
  staleCheckTimer: ReturnType<typeof setInterval> | null = null;

  // Global session scanning (opt-in "Watch All Sessions" toggle)
  watchAllSessions = { current: false };
  globalDismissedFiles = new Set<string>();

  // Root path of bundled assets (set once on first load)
  private assetsRoot: string | null = null;

  // Pixel Agents Server (hook event reception)
  private pixelAgentsServer: PixelAgentsServer | null = null;
  // ServerConfig is not stored as a field; use this.pixelAgentsServer?.getConfig() if needed.
  private hookEventHandler: HookEventHandler | null = null;

  private readonly factory: FactoryController;

  private readonly attention = new Attention(
    (id) => this.openAgent(id),
    (id) => this.isWatching(id),
    (id) => vscode.window.state.focused || !!this.agents.get(id)?.terminalRef,
    (id, state) => this.claims.claim(`${this.agents.get(id)?.sessionId ?? id}:${state}`),
  );
  private readonly claims: NoticeClaims;
  /** VS Code keeps reporting a terminal as active after the user has moved on to an editor. */
  private inTerminal = false;
  /** State of every live session. Watchers report here; the panel only displays it. */
  private readonly feed = new LiveFeed(
    (agents) => {
      this.showBadge(this.attention.update(agents));
      void this.webview?.postMessage({ type: 'agents', agents });
    },
    (transition) => {
      if (transition.to === 'needs') this.chime('attention');
      else if (transition.to === 'done') this.chime('done');
      this.attention.notify(transition, this.feed.agents);
    },
  );
  /** Something the panel should show as soon as it is ready. */
  private pendingView: { type: 'selectAgent'; id: number } | { type: 'addAgent' } | undefined;
  private viewReady = false;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.claims = new NoticeClaims(
      path.join(context.globalStorageUri.fsPath, 'notices'),
      `${process.pid}`,
    );
    this.claims.prune();
    context.subscriptions.push(
      vscode.window.onDidChangeActiveTerminal((terminal) => (this.inTerminal = !!terminal)),
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (editor) this.inTerminal = false;
      }),
      vscode.window.onDidChangeTextEditorSelection(() => (this.inTerminal = false)),
    );
    this.factory = new FactoryController(context.workspaceState, (message) => {
      void this.webview?.postMessage(message);
      const { run } = message.state;
      this.attention.updateTickets(
        ticketsForYou(run).map((task) => `PIX-${run!.tasks.indexOf(task) + 1} · ${task.title}`),
        !!this.webviewView?.visible,
        () => this.showPanel(),
      );
      this.showBadge(this.attention.update());
    });
    this.initHooks();
  }

  private get extensionUri(): vscode.Uri {
    return this.context.extensionUri;
  }

  private get webview(): vscode.Webview | undefined {
    return this.webviewView?.webview;
  }

  private persistAgents = (): void => {
    persistAgents(this.agents, this.context);
  };

  private initHooks(): void {
    this.hookEventHandler = new HookEventHandler(
      this.agents,
      this.waitingTimers,
      this.permissionTimers,
      () => this.feed,
    );

    this.pixelAgentsServer = new PixelAgentsServer();
    this.pixelAgentsServer.onHookEvent((providerId, event) => {
      this.hookEventHandler?.handleEvent(providerId, event as HookEvent);
    });

    this.pixelAgentsServer
      .start()
      .then((config) => {
        // Server always starts regardless of hooks-enabled state.
        // It's the foundation for WebSocket transport and health monitoring.
        // Only hook installation/script-copy is gated by the toggle.
        const hooksEnabled = this.context.globalState.get<boolean>(GLOBAL_KEY_HOOKS_ENABLED, true);
        // Someone who does not use Claude Code should not get a ~/.claude folder.
        if (hooksEnabled && fs.existsSync(path.join(os.homedir(), '.claude'))) {
          installHooks();
          copyHookScript(this.context.extensionPath);
        }
        console.log(`[Pixel Agents] Server ready on port ${config.port}`);
      })
      .catch((e) => {
        console.error(`[Pixel Agents] Failed to start server: ${e}`);
      });

    this.context.subscriptions.push(...this.watchAgentProcesses());
  }

  /** Register an agent with the hook event handler for session->agent mapping.
   *  hookDelivered is NOT set here. It is set only in hookEventHandler.handleEvent()
   *  when an actual hook event arrives, preserving heuristic fallback for agents
   *  where hooks aren't working (older Claude, hooks not installed, etc.) */
  registerAgentHook(agent: AgentState): void {
    this.hookEventHandler?.registerAgent(agent.sessionId, agent.id);
  }

  /** Unregister an agent from the hook event handler */
  unregisterAgentHook(agent: AgentState): void {
    this.hookEventHandler?.unregisterAgent(agent.sessionId);
  }

  resolveWebviewView(webviewView: vscode.WebviewView) {
    this.webviewView = webviewView;
    webviewView.webview.options = { enableScripts: true };
    webviewView.webview.html = getWebviewContent(webviewView.webview, this.extensionUri);

    this.viewReady = false;
    this.showBadge(this.attention.update());
    // VS Code unloads a hidden panel and loads it again without calling this method.
    webviewView.onDidChangeVisibility(() => {
      if (!webviewView.visible) this.viewReady = false;
    });
    webviewView.onDidDispose(() => {
      if (this.webviewView === webviewView) this.webviewView = undefined;
    });
    webviewView.webview.onDidReceiveMessage(async (message) => {
      if (await this.factory.handle(message)) return;
      if (message.type === 'launchAgent') {
        await this.launchAgent(message);
      } else if (message.type === 'focusAgent') {
        await this.focusAgent(message.id);
      } else if (message.type === 'messageAgent') {
        const id = typeof message.id === 'number' ? message.id : Number(message.id);
        const text = typeof message.text === 'string' ? message.text.trim() : '';
        const agent = Number.isSafeInteger(id) ? this.agents.get(id) : undefined;
        if (!agent) {
          void vscode.window.showErrorMessage('Pixel Agents: that agent is no longer available.');
        } else if (!text || text.length > 2000) {
          void vscode.window.showErrorMessage(
            'Pixel Agents: enter a message between 1 and 2000 characters.',
          );
        } else if (agent.terminalRef && hasExited(agent)) {
          void vscode.window.showWarningMessage(
            'Pixel Agents: this session has ended, so the message was not sent.',
          );
        } else if (agent.terminalRef) {
          agent.terminalRef.show();
          // Without shell integration nothing reports that the agent has exited.
          const seenWorking = agent.agentType !== 'custom' && agent.linesProcessed > 0;
          if (!agent.processSeen && !seenWorking) {
            const answer = await vscode.window.showWarningMessage(
              'Is the agent still running in this terminal?',
              {
                modal: true,
                detail:
                  'Pixel Agents cannot tell. If the agent has exited, your message would run as a shell command.',
              },
              'Send message',
            );
            if (answer !== 'Send message') return;
          }
          agent.terminalRef.sendText(text, true);
        } else {
          void vscode.window.showErrorMessage(
            'Pixel Agents: no writable terminal for this session. Send the message in its original conversation.',
          );
        }
      } else if (message.type === 'closeAgent') {
        const agent = this.agents.get(message.id);
        if (agent) {
          if (agent.terminalRef) {
            const answer = hasExited(agent)
              ? 'Close terminal'
              : await vscode.window.showWarningMessage(
                  `Close ${agent.label ?? 'this terminal'}?`,
                  { modal: true, detail: 'This stops the agent running in it.' },
                  'Close terminal',
                );
            if (answer === 'Close terminal') agent.terminalRef.dispose();
          } else if (agent.agentSource === 'copilot') {
            // Copilot agent — use dedicated dismissal so the scanner won't re-adopt it
            dismissCopilotAgent(
              message.id,
              this.agents,
              this.copilotPollingTimers,
              this.waitingTimers,
              this.persistAgents,
              this.feed,
            );
          } else {
            // External Claude Code agent — remove from tracking and dismiss the file
            // so the external scanner doesn't re-adopt it
            dismissedJsonlFiles.set(agent.jsonlFile, Date.now());
            removeAgent(
              message.id,
              this.agents,
              this.fileWatchers,
              this.pollingTimers,
              this.waitingTimers,
              this.permissionTimers,
              this.jsonlPollTimers,
              this.persistAgents,
            );
            this.feed.postMessage({ type: 'agentClosed', id: message.id });
          }
        }
      } else if (message.type === 'setSoundEnabled') {
        this.context.globalState.update(GLOBAL_KEY_SOUND_ENABLED, message.enabled);
      } else if (message.type === 'setNotifications') {
        await setNotificationLevel(message.level);
      } else if (message.type === 'openFile') {
        await this.openAgentFile(message.id, message.path);
      } else if (message.type === 'setHooksEnabled') {
        const enabled = message.enabled as boolean;
        if (enabled) {
          installHooks();
          copyHookScript(this.context.extensionPath);
        } else {
          uninstallHooks();
        }
        const installed = areHooksInstalled();
        await this.context.globalState.update(GLOBAL_KEY_HOOKS_ENABLED, installed);
        if (installed !== enabled) {
          this.webview?.postMessage({ type: 'settingsLoaded', hooksEnabled: installed });
          void vscode.window.showErrorMessage(
            `Pixel Agents: could not ${enabled ? 'add' : 'remove'} the hooks in ~/.claude/settings.json.`,
          );
        }
      } else if (message.type === 'setWatchAllSessions') {
        const enabled = message.enabled as boolean;
        this.context.globalState.update(GLOBAL_KEY_WATCH_ALL_SESSIONS, enabled);
        this.watchAllSessions.current = enabled;
        if (enabled) {
          // Clear only toggle-specific dismissals so global agents can be re-adopted
          for (const file of this.globalDismissedFiles) {
            dismissedJsonlFiles.delete(file);
          }
          this.globalDismissedFiles.clear();
        } else {
          // Remove all external agents not from the current workspace folders
          const workspaceDirs = new Set<string>();
          for (const folder of vscode.workspace.workspaceFolders ?? []) {
            const dir = getProjectDirPath(folder.uri.fsPath);
            if (dir) workspaceDirs.add(dir);
          }
          const toRemove: number[] = [];
          for (const [id, agent] of this.agents) {
            if (
              agent.isExternal &&
              agent.agentSource !== 'copilot' &&
              !workspaceDirs.has(agent.projectDir)
            ) {
              toRemove.push(id);
            }
          }
          for (const id of toRemove) {
            const agent = this.agents.get(id);
            if (agent) {
              dismissedJsonlFiles.set(agent.jsonlFile, Date.now());
              this.globalDismissedFiles.add(agent.jsonlFile);
              this.knownJsonlFiles.delete(agent.jsonlFile);
            }
            removeAgent(
              id,
              this.agents,
              this.fileWatchers,
              this.pollingTimers,
              this.waitingTimers,
              this.permissionTimers,
              this.jsonlPollTimers,
              this.persistAgents,
            );
            this.feed.postMessage({ type: 'agentClosed', id });
          }
        }
        this.copilotScanner?.rescan();
      } else if (message.type === 'webviewReady') {
        this.webview?.postMessage({
          type: 'settingsLoaded',
          soundEnabled: this.context.globalState.get<boolean>(GLOBAL_KEY_SOUND_ENABLED, true),
          watchAllSessions: this.watchAllSessions.current,
          hooksEnabled: this.context.globalState.get<boolean>(GLOBAL_KEY_HOOKS_ENABLED, true),
          notifications: notificationLevel(),
        });
        this.webview?.postMessage({ type: 'agents', agents: this.feed.agents });
        this.viewReady = true;
        this.showPending();
        void this.sendCharacters();
      } else if (message.type === 'openSessionsFolder') {
        await this.openSessionsFolder();
      }
    });
  }

  /** Starts following sessions. Runs once per window, before and regardless of the panel. */
  startMonitoring(): void {
    this.watchAllSessions.current = this.context.globalState.get<boolean>(
      GLOBAL_KEY_WATCH_ALL_SESSIONS,
      false,
    );
    this.context.subscriptions.push(
      vscode.window.onDidChangeActiveTerminal((terminal) => {
        this.activeAgentId.current = null;
        if (!terminal) return;
        for (const [id, agent] of this.agents) {
          if (agent.terminalRef && agent.terminalRef === terminal) {
            this.activeAgentId.current = id;
            break;
          }
        }
      }),
      vscode.window.onDidCloseTerminal((closed) => {
        for (const [id, agent] of this.agents) {
          if (agent.terminalRef && agent.terminalRef === closed) {
            if (this.activeAgentId.current === id) {
              this.activeAgentId.current = null;
            }
            // Dismiss JSONL so external scanner doesn't re-adopt it
            dismissedJsonlFiles.set(agent.jsonlFile, Date.now());
            this.unregisterAgentHook(agent);
            removeAgent(
              id,
              this.agents,
              this.fileWatchers,
              this.pollingTimers,
              this.waitingTimers,
              this.permissionTimers,
              this.jsonlPollTimers,
              this.persistAgents,
            );
            this.feed.postMessage({ type: 'agentClosed', id });
          }
        }
      }),
    );

    let waiting = this.restore(
      this.context.workspaceState.get<PersistedAgent[]>(WORKSPACE_KEY_AGENTS, []),
    );
    if (waiting.length) {
      // VS Code brings terminals back one by one after a reload.
      const reopened = vscode.window.onDidOpenTerminal(() => {
        waiting = this.restore(waiting);
      });
      this.context.subscriptions.push(reopened);
      setTimeout(() => reopened.dispose(), 60_000);
    }

    const wsFolders = vscode.workspace.workspaceFolders;
    // Ensure project scan runs even with no restored agents (to adopt external terminals)
    const projectDir = getProjectDirPath();
    console.log(`[Pixel Agents] Platform: ${process.platform}, arch: ${process.arch}`);
    console.log('[Extension] projectDir:', projectDir);
    ensureProjectScan(
      projectDir,
      this.knownJsonlFiles,
      this.projectScanTimer,
      this.activeAgentId,
      this.nextAgentId,
      this.agents,
      this.fileWatchers,
      this.pollingTimers,
      this.waitingTimers,
      this.permissionTimers,
      this.feed,
      this.persistAgents,
      (agent) => this.registerAgentHook(agent),
    );

    // Start external session scanning (detects VS Code extension panel sessions)
    if (!this.externalScanTimer) {
      this.externalScanTimer = startExternalSessionScanning(
        projectDir,
        this.knownJsonlFiles,
        this.nextAgentId,
        this.agents,
        this.fileWatchers,
        this.pollingTimers,
        this.waitingTimers,
        this.permissionTimers,
        this.jsonlPollTimers,
        this.feed,
        this.persistAgents,
        this.watchAllSessions,
      );

      // In multi-root workspaces, also scan project dirs for all other folders
      // so agents running in any workspace folder are discovered
      if (wsFolders && wsFolders.length > 1) {
        for (const folder of wsFolders) {
          const folderProjectDir = getProjectDirPath(folder.uri.fsPath);
          if (folderProjectDir && folderProjectDir !== projectDir) {
            console.log(`[Pixel Agents] Registering additional project dir: ${folderProjectDir}`);
            ensureProjectScan(
              folderProjectDir,
              this.knownJsonlFiles,
              this.projectScanTimer,
              this.activeAgentId,
              this.nextAgentId,
              this.agents,
              this.fileWatchers,
              this.pollingTimers,
              this.waitingTimers,
              this.permissionTimers,
              this.feed,
              this.persistAgents,
            );
          }
        }
      }
    }
    if (!this.staleCheckTimer) {
      this.staleCheckTimer = startStaleExternalAgentCheck(
        this.agents,
        this.knownJsonlFiles,
        this.fileWatchers,
        this.pollingTimers,
        this.waitingTimers,
        this.permissionTimers,
        this.jsonlPollTimers,
        this.feed,
        this.persistAgents,
      );
    }

    // Probe GitHub.copilot-chat extension API (one-time, logs exported API surface)
    void probeGitHubCopilotChatAPI();

    // Start Copilot Chat session scanning (auto-discovers active chat sessions)
    if (!this.copilotScanner) {
      this.copilotScanner = startCopilotSessionScanning(
        this.copilotSessionDir,
        this.watchAllSessions,
        this.nextAgentId,
        this.agents,
        this.copilotPollingTimers,
        this.waitingTimers,
        this.feed,
        this.persistAgents,
      );
    }
  }

  private restore(persisted: PersistedAgent[]): PersistedAgent[] {
    const missing = restoreAgents(
      persisted,
      this.nextAgentId,
      this.nextTerminalIndex,
      this.agents,
      this.knownJsonlFiles,
      this.fileWatchers,
      this.pollingTimers,
      this.waitingTimers,
      this.permissionTimers,
      this.jsonlPollTimers,
      this.projectScanTimer,
      this.activeAgentId,
      this.feed,
      this.persistAgents,
    );
    for (const agent of this.agents.values()) this.registerAgentHook(agent);
    return missing;
  }

  private async sendCharacters(): Promise<void> {
    try {
      const root = path.join(this.extensionUri.fsPath, 'dist');
      this.assetsRoot = root;
      const sprites = await this.loadAllCharacterSprites();
      if (sprites && this.webview) sendCharacterSpritesToWebview(this.webview, sprites);
    } catch (error) {
      // Sprites are decoration; nothing else depends on them.
      console.error('[Pixel Agents] Could not load character sprites:', error);
    }
  }

  private chime(kind: 'attention' | 'done'): void {
    void this.webview?.postMessage({ type: 'chime', kind });
  }

  /** The user can already see this agent, so a notification would only repeat it. */
  private isWatching(id: number): boolean {
    if (!vscode.window.state.focused) return false;
    const terminal = this.agents.get(id)?.terminalRef;
    return (
      !!this.webviewView?.visible ||
      (this.inTerminal && !!terminal && vscode.window.activeTerminal === terminal)
    );
  }

  private async show(view: NonNullable<typeof this.pendingView>): Promise<void> {
    this.pendingView = view;
    await this.showPanel();
    this.showPending();
  }

  private showPending(): void {
    if (!this.viewReady || !this.pendingView) return;
    void this.webview?.postMessage(this.pendingView);
    this.pendingView = undefined;
  }

  showAddAgent(): Promise<void> {
    return this.show({ type: 'addAgent' });
  }

  pickAgent(): Promise<void> {
    return this.attention.pick(this.feed.agents, () => this.showPanel());
  }

  private async showPanel(): Promise<void> {
    await vscode.commands.executeCommand(`${VIEW_ID}.focus`);
  }

  private showBadge(value: number): void {
    if (this.webviewView)
      this.webviewView.badge = value ? { value, tooltip: `${value} waiting for you` } : undefined;
  }

  /** Goes where the user can act: the conversation itself, or its card when there is none here. */
  private async openAgent(id: number): Promise<void> {
    const agent = this.agents.get(id);
    if (!agent) return;
    if (agent.terminalRef) agent.terminalRef.show();
    else await this.show({ type: 'selectAgent', id });
  }

  private async openAgentFile(id: unknown, file: unknown): Promise<void> {
    const agent = this.feed.agents.find((entry) => entry.id === id);
    // Only files the session itself reported can be opened from the panel.
    if (typeof file !== 'string' || !agent?.files?.includes(file)) return;
    const uri = vscode.Uri.file(file);
    try {
      await vscode.workspace.fs.stat(uri);
    } catch {
      void vscode.window.showWarningMessage(`${path.basename(file)} no longer exists.`);
      return;
    }
    await vscode.commands.executeCommand(
      hasUncommittedChanges(uri) ? 'git.openChange' : 'vscode.open',
      uri,
    );
  }

  private async focusAgent(id: number): Promise<void> {
    const agent = this.agents.get(id);
    if (agent?.terminalRef) {
      agent.terminalRef.show();
      return;
    }
    if (agent?.agentSource !== 'copilot') {
      void vscode.window.showWarningMessage(
        'This session has no attached conversation in this window.',
      );
      return;
    }
    if (agent.agentType === 'copilot-cli') {
      void vscode.window.showWarningMessage(
        'This Copilot session runs in a terminal. Continue it there.',
      );
      return;
    }
    const modern = agent.agentType === 'copilot-agent';
    if (!modern && path.relative(this.copilotSessionDir, path.dirname(agent.jsonlFile)) !== '') {
      void vscode.window.showWarningMessage('Open this session in its original VS Code workspace.');
      return;
    }
    const resource = modern
      ? vscode.Uri.from({ scheme: 'agent-host-copilotcli', path: `/${agent.sessionId}` })
      : vscode.Uri.from({
          scheme: 'vscode-chat-session',
          authority: 'local',
          path: `/${Buffer.from(agent.sessionId).toString('base64url')}`,
        });
    try {
      await vscode.commands.executeCommand('vscode.open', resource);
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Could not open the selected Copilot conversation: ${String(error)}`,
      );
    }
  }

  private get copilotSessionDir(): string {
    const { storageUri, globalStorageUri } = this.context;
    return storageUri
      ? path.join(path.dirname(storageUri.fsPath), 'chatSessions')
      : path.join(path.dirname(globalStorageUri.fsPath), 'emptyWindowChatSessions');
  }

  private async openSessionsFolder(): Promise<void> {
    const folders = [
      { label: 'Copilot Chat', folder: this.copilotSessionDir },
      { label: 'Claude Code', folder: getProjectDirPath() },
    ].filter(({ folder }) => fs.existsSync(folder));
    if (!folders.length) {
      void vscode.window.showInformationMessage(
        'Pixel Agents: this workspace has no Copilot or Claude Code sessions yet.',
      );
      return;
    }
    const choice =
      folders.length === 1
        ? folders[0]
        : await vscode.window.showQuickPick(
            folders.map((entry) => ({ ...entry, description: entry.folder })),
            { title: 'Open sessions folder' },
          );
    if (choice) await vscode.env.openExternal(vscode.Uri.file(choice.folder));
  }

  /** Starts an agent for the Add agent dialog, which stays open until this reports the outcome. */
  private async launchAgent(message: Record<string, unknown>): Promise<void> {
    const text = (key: string) => (typeof message[key] === 'string' ? message[key].trim() : '');
    let error: string | undefined;
    try {
      if (message.target === 'copilot') await this.launchCopilot(text('task'));
      else if (message.target === 'claude') await this.launchClaude(text('task'));
      else if (message.target === 'custom') {
        const command = text('command');
        if (!command || /[\r\n]/.test(command)) throw new Error('Enter a one-line command.');
        launchCommandTerminal(
          command,
          text('name'),
          this.nextAgentId,
          this.agents,
          this.feed,
          this.persistAgents,
        );
      } else throw new Error('Choose an agent type.');
    } catch (reason) {
      error = reason instanceof Error ? reason.message : String(reason);
    }
    this.webview?.postMessage({
      type: 'agentLaunchResult',
      requestId: message.requestId,
      error,
    });
  }

  private async launchCopilot(task: string): Promise<void> {
    const commands = new Set(await vscode.commands.getCommands(true));
    if (!commands.has('workbench.action.chat.open')) {
      throw new Error('Copilot Chat is not available. Install or enable GitHub Copilot Chat.');
    }
    // A new conversation gets its own transcript, which is how it becomes its own agent.
    const create = ['workbench.action.chat.newChat', 'workbench.action.chat.new'].find((id) =>
      commands.has(id),
    );
    await vscode.commands.executeCommand('workbench.action.chat.open', { mode: 'agent' });
    if (create) await vscode.commands.executeCommand(create);
    if (task) {
      await vscode.commands.executeCommand('workbench.action.chat.open', {
        mode: 'agent',
        query: task,
      });
    }
  }

  private async launchClaude(task: string): Promise<void> {
    await launchNewTerminal(
      this.nextAgentId,
      this.nextTerminalIndex,
      this.agents,
      this.activeAgentId,
      this.knownJsonlFiles,
      this.fileWatchers,
      this.pollingTimers,
      this.waitingTimers,
      this.permissionTimers,
      this.jsonlPollTimers,
      this.projectScanTimer,
      this.feed,
      this.persistAgents,
      undefined,
      task,
    );
  }

  /** Follows the agent's own process, so a missing CLI or an exit is visible on its card. */
  private watchAgentProcesses(): vscode.Disposable[] {
    const find = (terminal: vscode.Terminal, execution: vscode.TerminalShellExecution) =>
      [...this.agents.values()].find(
        (agent) =>
          agent.terminalRef === terminal && isAgentCommand(agent, execution.commandLine.value),
      );
    return [
      vscode.window.onDidStartTerminalShellExecution(({ terminal, execution }) => {
        const agent = find(terminal, execution);
        if (!agent) return;
        agent.processSeen = true;
        if (agent.agentType === 'custom') setLaunchStatus(agent, 'running', this.feed);
      }),
      vscode.window.onDidEndTerminalShellExecution(({ terminal, execution, exitCode }) => {
        const agent = find(terminal, execution);
        if (!agent) return;
        cancelWaitingTimer(agent.id, this.waitingTimers);
        cancelPermissionTimer(agent.id, this.permissionTimers);
        agent.permissionSent = false;
        this.feed.postMessage({ type: 'agentToolsClear', id: agent.id });
        setLaunchStatus(agent, exitCode ? 'failed' : 'finished', this.feed);
      }),
    ];
  }

  private async loadAllCharacterSprites(): Promise<LoadedCharacterSprites | null> {
    if (!this.assetsRoot) return null;
    let chars = await loadCharacterSprites(this.assetsRoot);
    const config = readConfig();
    for (const extraDir of config.externalAssetDirectories) {
      console.log('[Extension] Loading external character sprites from:', extraDir);
      const extra = await loadExternalCharacterSprites(extraDir);
      if (extra) {
        chars = chars ? mergeCharacterSprites(chars, extra) : extra;
      }
    }
    return chars;
  }

  dispose() {
    this.factory.dispose();
    this.pixelAgentsServer?.stop();
    this.pixelAgentsServer = null;
    this.hookEventHandler?.dispose();
    this.hookEventHandler = null;
    // The saved list stays as it is, so that a reload can pick these sessions up again.
    const keepSaved = () => undefined;
    for (const id of [...this.agents.keys()]) {
      removeAgent(
        id,
        this.agents,
        this.fileWatchers,
        this.pollingTimers,
        this.waitingTimers,
        this.permissionTimers,
        this.jsonlPollTimers,
        keepSaved,
      );
    }
    this.feed.dispose();
    this.attention.dispose();
    if (this.projectScanTimer.current) {
      clearInterval(this.projectScanTimer.current);
      this.projectScanTimer.current = null;
    }
    if (this.externalScanTimer) {
      clearInterval(this.externalScanTimer);
      this.externalScanTimer = null;
    }
    if (this.staleCheckTimer) {
      clearInterval(this.staleCheckTimer);
      this.staleCheckTimer = null;
    }
    this.copilotScanner?.dispose();
    this.copilotScanner = null;
    for (const timer of this.copilotPollingTimers.values()) {
      clearInterval(timer);
    }
    this.copilotPollingTimers.clear();
  }
}

/** Whether Git has a diff to show, using VS Code's built-in Git extension. */
function hasUncommittedChanges(uri: vscode.Uri): boolean {
  interface GitApi {
    getRepository(
      uri: vscode.Uri,
    ): { state: { workingTreeChanges: Array<{ uri: vscode.Uri }> } } | null;
  }
  const git = vscode.extensions.getExtension<{ getAPI(version: 1): GitApi }>('vscode.git');
  if (!git?.isActive) return false;
  try {
    const changes = git.exports.getAPI(1).getRepository(uri)?.state.workingTreeChanges ?? [];
    return changes.some((change) => change.uri.toString() === uri.toString());
  } catch {
    return false;
  }
}

function getWebviewContent(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const distPath = vscode.Uri.joinPath(extensionUri, 'dist', 'webview');
  const indexPath = vscode.Uri.joinPath(distPath, 'index.html').fsPath;

  let html = fs.readFileSync(indexPath, 'utf-8');

  html = html.replace(/(href|src)="\.\/([^"]+)"/g, (_match, attr, filePath) => {
    const fileUri = vscode.Uri.joinPath(distPath, filePath);
    const webviewUri = webview.asWebviewUri(fileUri);
    return `${attr}="${webviewUri}"`;
  });

  // The panel shows text from transcripts, so it may only load what ships with the extension.
  const own = webview.cspSource;
  const policy = [
    "default-src 'none'",
    `script-src ${own}`,
    `style-src ${own} 'unsafe-inline'`,
    `img-src ${own} data:`,
    `font-src ${own}`,
  ].join('; ');
  return html.replace(
    '<head>',
    `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`,
  );
}
