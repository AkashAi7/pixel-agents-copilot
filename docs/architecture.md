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
| `webview-ui/src/hooks/useFactory.ts` | Factory event subscription and managed office characters                                                                                                                                        |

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
│  │  Webview (React + Canvas)                           │    │
│  │  webview-ui/src/  —  game loop, renderer, editor    │    │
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

| File                         | Responsibility                                                                               |
| ---------------------------- | -------------------------------------------------------------------------------------------- |
| `extension.ts`               | Entry point — `activate()` / `deactivate()`                                                  |
| `PixelAgentsViewProvider.ts` | `WebviewViewProvider`: holds the webview, dispatches messages, starts the server             |
| `agentManager.ts`            | Terminal lifecycle — create, restore, remove agents; `workspaceState` persistence            |
| `fileWatcher.ts`             | Polls JSONL files every 500 ms; partial-line buffering; `/clear` detection                   |
| `transcriptParser.ts`        | Parses JSONL records (tool_use / tool_result / turn_duration); emits webview messages        |
| `timerManager.ts`            | Heuristic idle/permission timers for agents that don't emit hook events                      |
| `assetLoader.ts`             | Reads PNGs and `furniture-catalog.json`; builds the in-memory sprite catalog                 |
| `layoutPersistence.ts`       | Reads/writes `~/.pixel-agents/layout.json`; atomic writes; cross-window `fs.watch` + polling |
| `configPersistence.ts`       | Reads/writes `~/.pixel-agents/config.json`; stores external asset directory paths            |
| `constants.ts`               | Extension-only magic numbers and strings                                                     |
| `types.ts`                   | Shared interfaces (`AgentState`, `PersistedAgent`)                                           |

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

| File / Directory     | Responsibility                                                                                                       |
| -------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `App.tsx`            | Composition root — wires hooks, Team HQ, session settings and agent creation                                         |
| `hooks/`             | `useExtensionMessages` (agent/tool state), `useEditorActions` (editor state), `useEditorKeyboard`                    |
| `office/engine/`     | Game loop (`gameLoop.ts`), renderer (`renderer.ts`), character FSM (`characters.ts`), world state (`officeState.ts`) |
| `office/layout/`     | `layoutSerializer.ts`, `tileMap.ts`, `furnitureCatalog.ts`                                                           |
| `office/editor/`     | `editorActions.ts` (pure layout ops), `editorState.ts` (imperative state), `EditorToolbar.tsx`                       |
| `office/sprites/`    | `spriteData.ts` (pixel data), `spriteCache.ts` (offscreen canvas cache)                                              |
| `office/colorize.ts` | Dual-mode colorization: Photoshop-style (floors) and HSL-shift (furniture/characters)                                |
| `constants.ts`       | All webview magic numbers and strings                                                                                |

---

## Agent Lifecycle

```
User clicks "+ Agent"
        │
        ▼
agentManager.launchAgent()
  → opens VS Code terminal running `claude --session-id <uuid>`
  → sends `agentCreated` to webview (character spawns)
  → polls 1 s for <uuid>.jsonl to appear
        │
        ▼ file found
fileWatcher starts polling every 500 ms
        │
        ▼ new JSONL lines
transcriptParser.parseLine()
  → tool_use  → `agentToolStart` to webview
  → tool_result → `agentToolDone` to webview (300 ms delay)
  → turn_duration → `agentStatus: 'idle'` to webview
        │
        ▼ terminal closed
agentManager.removeAgent()
  → sends `agentClosed` to webview (character despawns)
```

### Project-hash → JSONL path

Claude Code stores transcripts at:

```
~/.claude/projects/<project-hash>/<session-id>.jsonl
```

where `<project-hash>` is the workspace path with `:`, `\`, and `/` replaced by `-`.

---

## Extension ↔ Webview Message Protocol

All messages are plain JSON objects passed via `webview.postMessage()` (extension→webview) and `vscode.postMessage()` (webview→extension). The `type` field distinguishes messages.

### Extension → Webview

| `type`                            | Payload                                                         | Description                                                           |
| --------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------- |
| `agentCreated`                    | `{ id, terminalName, palette, hueShift, seatId? }`              | New agent spawned                                                     |
| `agentClosed`                     | `{ id }`                                                        | Agent terminal closed                                                 |
| `existingAgents`                  | `{ agents: AgentState[] }`                                      | Sent on webview ready — restores persisted agents                     |
| `focusAgent`                      | `{ id }`                                                        | Terminal focused in VS Code                                           |
| `messageAgent`                    | `{ id, text }`                                                  | Sends a message to the agent's terminal or opens Copilot Chat with it |
| `agentToolStart`                  | `{ agentId, toolId, toolName, isSubagent, parentId? }`          | Tool call started                                                     |
| `agentToolDone`                   | `{ agentId, toolId }`                                           | Tool call finished                                                    |
| `agentToolClear`                  | `{ agentId }`                                                   | All tool state cleared (e.g. on `/clear`)                             |
| `agentStatus`                     | `{ agentId, status: 'idle'\|'waiting'\|'thinking' }`            | Agent status changed                                                  |
| `layoutLoaded`                    | `{ layout: OfficeLayout }`                                      | Office layout data                                                    |
| `furnitureAssetsLoaded`           | `{ catalog, sprites }`                                          | Furniture catalog + sprite data                                       |
| `floorTilesLoaded`                | `{ tiles }`                                                     | Floor tile sprites                                                    |
| `wallTilesLoaded`                 | `{ tiles }`                                                     | Wall tile sprites                                                     |
| `characterSpritesLoaded`          | `{ sprites }`                                                   | 6 pre-colored character sprite sets                                   |
| `settingsLoaded`                  | `{ soundEnabled, externalAssetDirectories, alwaysShowOverlay }` | User preferences                                                      |
| `externalAssetDirectoriesUpdated` | `{ dirs: string[] }`                                            | After directory add/remove                                            |

### Webview → Extension

| `type`                         | Payload                             | Description                                      |
| ------------------------------ | ----------------------------------- | ------------------------------------------------ |
| `openClaude`                   | `{ skipPermissions?: boolean }`     | User clicked "+ Agent"                           |
| `focusTerminal`                | `{ id }`                            | User clicked a character                         |
| `messageAgent`                 | `{ id, text }`                      | User sent a message from an individual HQ drawer |
| `saveLayout`                   | `{ layout: OfficeLayout }`          | Layout editor saved                              |
| `saveAgentSeats`               | `{ seats: Record<number, string> }` | Agent seat assignments updated                   |
| `exportLayout`                 | `{ layout: OfficeLayout }`          | User clicked Export in Settings                  |
| `importLayout`                 | —                                   | User clicked Import in Settings                  |
| `setSoundEnabled`              | `{ enabled: boolean }`              | Sound toggle changed                             |
| `addExternalAssetDirectory`    | —                                   | User clicked Add Asset Directory                 |
| `removeExternalAssetDirectory` | `{ path: string }`                  | User removed a directory                         |

---

## Status & Idle Detection

Claude Code's JSONL format does not have a definitive "agent idle" event. Pixel Agents uses two complementary signals:

1. **`turn_duration` record** — emitted by Claude Code at the end of most tool-using turns (~98% reliable). On receipt, all tool state is cleared and status is set to `idle`.

2. **Text-idle timer** (`TEXT_IDLE_DELAY_MS = 5 s`) — for text-only turns where `turn_duration` is never emitted. The timer starts only when `hadToolsInTurn` is `false`. Any new JSONL data cancels the timer.

3. **Hook events** — `Stop` (turn complete), `PermissionRequest` (waiting), `Notification` (idle prompt). When `agent.hookDelivered = true`, these take priority over heuristics.

### Permission detection

When an agent (or its sub-agent) calls a non-exempt tool and no new data arrives within 5 s, a permission bubble appears. Sub-agent permission state propagates to the parent agent.

---

## Persistence

| Data                                       | Location                                      | Scope                                 |
| ------------------------------------------ | --------------------------------------------- | ------------------------------------- |
| Agent list (id, palette, hueShift, seatId) | `workspaceState` key `pixel-agents.agents`    | Per VS Code workspace                 |
| Office layout                              | `~/.pixel-agents/layout.json`                 | User-level, shared across all windows |
| Config (external asset dirs)               | `~/.pixel-agents/config.json`                 | User-level, shared across all windows |
| Sound enabled                              | `globalState` key `pixel-agents.soundEnabled` | User-level                            |

Layout writes are atomic: written to a `.tmp` file first, then renamed. A hybrid `fs.watch` + 2 s polling watcher detects cross-window changes and pushes `layoutLoaded` to the webview — skipped if the editor has unsaved changes.

---

## Asset Load Order

Assets are loaded sequentially on webview ready:

```
characterSpritesLoaded
    → floorTilesLoaded
        → wallTilesLoaded
            → furnitureAssetsLoaded   (catalog built synchronously)
                → layoutLoaded
```

The layout is loaded last because it references furniture IDs that must already be in the catalog.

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
