# Architecture

This document describes the technical architecture of Pixel Agents — how the extension is structured, how its parts communicate, and how agent state is tracked.

## Overview

### Managed software factory

Observation and managed execution are separate. Existing transcript/hook adapters continue
to drive observed agents. Managed workers use the Copilot CLI in bounded prompt mode,
not chat-window automation.

| Surface                              | Responsibility                                                                                                                                                                                  |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shared/factory.ts`                  | Versioned run/task/evidence/decision/thread contracts, draft and planner-output validation, Copilot JSONL event reading, dependency eligibility                                                 |
| `src/factory/store.ts`               | Single repository owner, atomic persisted snapshots (run and pending proposal), interrupted-run recovery                                                                                        |
| `src/factory/service.ts`             | Read-only planner and advisor, two worker slots, exclusive claims, attempt fencing, per-task threads (ask/guide/restart), decisions, live activity, shared findings, approval-gated integration |
| `src/factory/process.ts`             | Argument-based Git/CLI execution, streamed output, command logs, timeouts and process cancellation                                                                                              |
| `src/factory/controller.ts`          | Trusted-workspace checks, VS Code approval dialogs, typed state messages, evidence and result-file navigation                                                                                   |
| `webview-ui/src/components/team/`    | Team HQ: agent roster and direct chats, ticket pipeline, working folders, plan and local merge review                                                                                           |
| `webview-ui/src/hooks/useFactory.ts` | Factory event subscription                                                                                                                                                                      |

Planning precedes execution: `plan` runs a read-only Copilot session (`--deny-tool=write`,
`shell`, `url`) that returns tasks with roles, earlier-index dependencies, rationale and
major/medium decisions. The proposal is persisted and must be approved (optionally edited)
before it becomes a run. Copilot runs use `--output-format json`; the final
`assistant.message` is the byte-exact reply and `tool.execution_start` events become coalesced,
unpersisted per-task activity.

The lifecycle is `queued -> gathering -> working -> verifying -> review -> integrating -> done`.
Errors become `failed`. Failed checks, merge conflicts and combined-build failures requeue the task with the failure as harness guidance until `MAX_ATTEMPTS` (3); then the task waits for a human retry. Merges run while other workers continue; `autoMerge` merges verified tasks one at a time.
Dependencies require `done`, not merely `review`. Completion requires every task to be
integrated. An idle worker or a successful CLI exit cannot complete a task.

Only one service owns a repository's factory. Claims are synchronously persisted before
dispatch, with a monotonically increasing attempt number. Restarted in-flight attempts become
failed and require explicit retry in a new worktree. There is no distributed lease protocol.

Worker commits are verified in their own worktrees. Approved integration performs a no-commit
merge in a separate integration worktree, verifies the candidate tree, and only then commits.
Failure aborts the pending merge when possible and surfaces any recovery error. The user's
working branch and dirty files are not changed. After completion, the HQ's **Open results** action
opens the verified files from that integration worktree in VS Code. Existing interrupted/dirty
integration worktrees require inspection instead of destructive automatic cleanup.

Each run retains full command logs and revision-bound verification evidence. Recent shared
findings, team decisions, and human guidance are passed to workers at task start; this is not
Agensh's mid-turn message delivery. Questions are answered by a separate read-only session in
the task's worktree, so they never modify the attempt. Member chats use the same read-only
advisor with separate persisted history per repository and member, even without a run.
They do not assign work. Auto-merge is opt-in for both manual tickets and approved plans.
The browser preview can display the interface but cannot execute managed commands.

Pixel Agents is a VS Code extension with three main layers:

```
┌─────────────────────────────────────────────────────────────┐
│  VS Code Extension Host (Node.js)                          │
│  src/  —  agentManager, fileWatcher, assetLoader, etc.     │
│                          │  postMessage / onDidReceiveMessage│
│  ┌────────────────────────▼────────────────────────────┐    │
│  │  Webview (React)                                    │    │
│  │  webview-ui/src/  —  Team HQ, dialogs, hooks        │    │
│  └─────────────────────────────────────────────────────┘    │
│                                                             │
│  server/  —  Standalone HTTP server (hook events)          │
└─────────────────────────────────────────────────────────────┘
              │ reads JSONL files
              ▼
   ~/.claude/projects/<hash>/<session-id>.jsonl
```

### Extension host (`src/`)

Runs in the VS Code extension host process (Node.js). It has access to the full VS Code API and the file system.

| File                         | Responsibility                                                                          |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| `extension.ts`               | Entry point — `activate()` / `deactivate()`                                             |
| `PixelAgentsViewProvider.ts` | `WebviewViewProvider`: holds the webview, dispatches messages, starts the server        |
| `liveFeed.ts`                | Owns the state of every live session and announces changes                              |
| `attention.ts`               | Status bar item, notifications and the Go to Agent picker                               |
| `recap.ts`                   | Reads the last request, reply and changed files from transcripts                        |
| `agentManager.ts`            | Terminal lifecycle — create, restore, remove agents; `workspaceState` persistence       |
| `fileWatcher.ts`             | Polls JSONL files every 500 ms; partial-line buffering; `/clear` detection              |
| `transcriptParser.ts`        | Parses JSONL records (tool_use / tool_result / turn_duration); reports changes          |
| `timerManager.ts`            | Heuristic idle/permission timers for agents that don't emit hook events                 |
| `launchCommand.ts`           | Builds the Claude command line; passes the task through an environment variable         |
| `copilotFileWatcher.ts`      | Finds and follows Copilot conversations, scoped to this workspace unless told otherwise |
| `copilotTranscriptParser.ts` | Reads Copilot tool calls, turn state and titles                                         |
| `copilotEvents.ts`           | Reads sessions of the Copilot agent (newer VS Code chats and the CLI)                   |
| `assetLoader.ts`             | Decodes the character sprite sheets                                                     |
| `configPersistence.ts`       | Reads `~/.pixel-agents/config.json` for extra character sprite directories              |
| `constants.ts`               | Extension-only magic numbers and strings                                                |
| `types.ts`                   | Shared interfaces (`AgentState`, `PersistedAgent`)                                      |

### Standalone server (`server/src/`)

A lightweight HTTP server that runs as a child process. It receives hook events from Claude Code via `~/.pixel-agents/hooks/claude-hook.js` and forwards them to the extension host via an in-process callback.

The server starts regardless of whether hooks are enabled. Hook **installation** is gated by the user's setting.

| File                                    | Responsibility                                                                      |
| --------------------------------------- | ----------------------------------------------------------------------------------- |
| `server.ts`                             | HTTP server — `/hook` endpoint + health check; writes `~/.pixel-agents/server.json` |
| `hookEventHandler.ts`                   | Routes hook events to agents; buffers pre-registration events                       |
| `providers/file/claudeHookInstaller.ts` | Installs / uninstalls entries in `~/.claude/settings.json`                          |
| `providers/file/hooks/claude-hook.ts`   | Hook script — reads stdin, POSTs to the server (bundled to CJS by esbuild)          |

### Webview (`webview-ui/src/`)

A React dashboard with canvas-based pixel avatars. It communicates with the extension host exclusively via `postMessage`.

| File / Directory      | Responsibility                                                       |
| --------------------- | -------------------------------------------------------------------- |
| `App.tsx`             | Composition root — wires hooks, Team HQ, settings and agent creation |
| `hooks/useLiveAgents` | Live session state and user settings from the extension host         |
| `hooks/useFactory`    | Delivery run state and commands                                      |
| `components/team/`    | Team HQ, the shared dialog, and the Add agent dialog                 |
| `characterSprites.ts` | Holds decoded sprites for `PixelAvatar`                              |

---

## Agent Lifecycle

1. **Start** — the Add agent dialog sends `launchAgent`. The host opens a Copilot chat, or a
   terminal for Claude Code or a custom command, and answers with `agentLaunchResult`. The dialog
   stays open with the user's input until it succeeds.
2. **Appear** — the watcher reports `agentCreated`, then a status such as `starting`. For Claude Code the host polls for
   `<uuid>.jsonl`; after 20 seconds without one the card asks the user to check the terminal, unless the CLI is running and simply has no task yet.
3. **Follow** — new transcript lines become `agentToolStart`, `agentToolDone` and `agentStatus`.
   Terminal shell-execution events report when the agent's own process ends, including a missing CLI.
4. **Leave** — closing the terminal, or hiding an observed session, sends `agentClosed`. A quiet
   agent is never treated as a dead one.

### Project-hash → JSONL path

Claude Code stores transcripts at:

```
~/.claude/projects/<project-hash>/<session-id>.jsonl
```

where `<project-hash>` is the workspace path with `:`, `\`, and `/` replaced by `-`.

---

## Session State

Watchers report changes such as `agentCreated`, `agentStatus` and `agentToolStart` to
`src/liveFeed.ts`. It applies them with the reducer in `shared/liveAgents.ts` and is the only
owner of session state. The webview, status bar, badge and notifications all read from it, so they
work whether or not the panel is open. Monitoring starts on `onStartupFinished`.

A change marked `replay` describes something that was already true, such as state restored after a
reload, so it never notifies.

---

## Extension ↔ Webview Message Protocol

All messages are plain JSON objects passed via `webview.postMessage()` (extension→webview) and `vscode.postMessage()` (webview→extension). The `type` field distinguishes messages.

### Extension → Webview

| `type`                   | Payload                                                               | Description                                                             |
| ------------------------ | --------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `agents`                 | `{ agents: LiveAgent[] }`                                             | Complete session list, sent on every change. See `shared/liveAgents.ts` |
| `chime`                  | `{ kind }`                                                            | A session needs you (`attention`) or finished (`done`)                  |
| `selectAgent`            | `{ id }`                                                              | Show one session in the drawer                                          |
| `addAgent`               | —                                                                     | Open the Add agent dialog                                               |
| `agentLaunchResult`      | `{ requestId, error? }`                                               | Outcome of `launchAgent`                                                |
| `characterSpritesLoaded` | `{ characters }`                                                      | Decoded character sprites                                               |
| `settingsLoaded`         | `{ soundEnabled?, watchAllSessions?, hooksEnabled?, notifications? }` | User preferences, also sent when a change could not be applied          |
| `factoryState`           | `FactoryMessage`                                                      | Delivery run state                                                      |

### Webview → Extension

| `type`                                                        | Payload                                         | Description                                                 |
| ------------------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------- |
| `webviewReady`                                                | —                                               | The panel can receive messages                              |
| `launchAgent`                                                 | `{ requestId, target, task?, command?, name? }` | `target` is `copilot`, `claude` or `custom`                 |
| `focusAgent`                                                  | `{ id }`                                        | Open the session's chat or terminal                         |
| `messageAgent`                                                | `{ id, text }`                                  | Send text to a running terminal agent                       |
| `closeAgent`                                                  | `{ id }`                                        | Hide a session, or close its terminal after a prompt        |
| `setSoundEnabled` / `setWatchAllSessions` / `setHooksEnabled` | `{ enabled }`                                   | Settings                                                    |
| `setNotifications`                                            | `{ level }`                                     | `needsYou`, `all` or `off`                                  |
| `openFile`                                                    | `{ id, path }`                                  | Open a file the session changed, as a diff when Git has one |
| `openSessionsFolder`                                          | —                                               | Reveal the Copilot or Claude Code transcripts               |
| `factoryCommand`                                              | `{ action, … }`                                 | Delivery commands handled by `factory/controller`           |

---

## Status & Idle Detection

Claude Code's JSONL format does not have a definitive "agent idle" event. Pixel Agents uses two complementary signals:

1. **`turn_duration` record** — emitted by Claude Code at the end of most tool-using turns (~98% reliable). On receipt, all tool state is cleared and status is set to `idle`.

2. **Text-idle timer** (`TEXT_IDLE_DELAY_MS = 5 s`) — for text-only turns where `turn_duration` is never emitted. The timer starts only when `hadToolsInTurn` is `false`. Any new JSONL data cancels the timer.

3. **Hook events** — `Stop` (turn complete), `PermissionRequest` (waiting), `Notification` (idle prompt). When `agent.hookDelivered = true`, these take priority over heuristics.

### Permission detection

When an agent (or its sub-agent) calls a non-exempt tool and no new data arrives within 5 s, its card shows **Needs your approval**. Copilot reports this state directly.

---

## Persistence

| Data                                    | Location                                   | Scope                 |
| --------------------------------------- | ------------------------------------------ | --------------------- |
| Agent list                              | `workspaceState` key `pixel-agents.agents` | Per VS Code workspace |
| Sound, session scope and hooks settings | `globalState` keys `pixel-agents.*`        | User-level            |
| Extra character sprite directories      | `~/.pixel-agents/config.json`              | User-level            |
| Delivery runs                           | `<git-common-dir>/pixel-factory/`          | Per repository        |

---

## Build Pipeline

```
npm run build
  ├─ tsc --noEmit          (type check extension + server)
  ├─ eslint                 (lint extension + server + webview)
  ├─ node esbuild.js        (bundle extension to dist/extension.js)
  │    └─ buildHooks()          (bundle claude-hook.ts → dist/hooks/claude-hook.js)
  └─ cd webview-ui && vite build
       └─ copies assets/ → dist/assets/
```

Press **F5** in VS Code to launch the Extension Development Host with the built output.
