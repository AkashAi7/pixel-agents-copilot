<h1 align="center">
    <img src="webview-ui/public/banner.png" alt="Pixel Agents">
</h1>

<h2 align="center" style="padding-bottom: 20px;">
  The game interface where AI agents build real things — now with GitHub Copilot support
</h2>

<div align="center" style="margin-top: 25px;">

[![stars](https://img.shields.io/github/stars/AkashAi7/pixel-agents-copilot?logo=github&color=0183ff&style=flat)](https://github.com/AkashAi7/pixel-agents-copilot/stargazers)
[![license](https://img.shields.io/github/license/AkashAi7/pixel-agents-copilot?color=0183ff&style=flat)](https://github.com/AkashAi7/pixel-agents-copilot/blob/main/LICENSE)

</div>

<div align="center">
<a href="https://github.com/AkashAi7/pixel-agents-copilot/issues">🐛 Issues</a> • <a href="CONTRIBUTING.md">🤝 Contributing</a> • <a href="CHANGELOG.md">📋 Changelog</a>
</div>

> **Fork of [pablodelucca/pixel-agents](https://github.com/pablodelucca/pixel-agents)** — all credit for the original pixel art office concept, architecture, character sprites, and Claude Code adapter belongs to [@pablodelucca](https://github.com/pablodelucca) and contributors. This fork adds a **GitHub Copilot Chat adapter** so the same animated office works with GHCP agent sessions.

<br/>

Pixel Agents opens a team roster where you can talk to individual agents, see what they are doing, and follow a coding goal through verification and local integration.
Team HQ does not require an office layout; existing sessions can appear as soon as they are detected.

This fork extends the original to support **both Claude Code and GitHub Copilot Chat (Agent mode)**.

![Pixel Agents screenshot](webview-ui/public/Screenshot.jpg)

## What's New in This Fork — GitHub Copilot Support

The original extension only works with Claude Code. This fork adds a complete **Copilot Chat adapter** (`src/copilotTranscriptParser.ts` + `src/copilotFileWatcher.ts`) that watches GitHub Copilot Chat JSONL session files and drives the same character animations.

| Feature                           | Claude Code | GitHub Copilot Chat |
| --------------------------------- | ----------- | ------------------- |
| Spawn character automatically     | ✅          | ✅                  |
| Animate per tool call             | ✅          | ✅                  |
| Show tool status in speech bubble | ✅          | ✅                  |
| Waiting / idle state              | ✅          | ✅                  |
| Dismiss character with ×          | ✅          | ✅                  |

**How the Copilot adapter works:** VS Code Copilot Chat writes JSONL delta-patch session logs to `%APPDATA%\Code\User\workspaceStorage\<hash>\chatSessions\<id>.jsonl`. The adapter scans these files every 3 s, polls active ones every 500 ms, and parses `toolInvocationSerialized` records (kind 2) to fire animation events — the exact same `AgentState` machine that the Claude Code adapter uses.

Supported Copilot tool IDs include: `copilot_readFile`, `copilot_semanticSearch`, `copilot_grepSearch`, `copilot_replaceString`, `copilot_createFile`, `copilot_runInTerminal`, `copilot_getErrors`, `copilot_runTests`, and 15+ more.

### Demo script

```powershell
# Simulates two concurrent Copilot sessions with realistic tool sequences
.\scripts\demo-copilot-session.ps1
```

Then open the Pixel Agents panel in the Extension Development Host to watch two characters animate live.

## Features

### Team HQ and the software factory (local preview)

**Team HQ** is the single workspace for goals, conversations, reviews and delivery.
Open a teammate's chat while drafting a goal, then return without losing your tickets or assignments.
Settings covers notifications, session detection and the sessions folder.
Existing Claude/Copilot observation stays available in the HQ.
In an empty window, use **Open Git folder…**. If the folder becomes a Git repository
while HQ is open, or another window releases it, use **Try again**.

- **Team** — before planning, choose **Engineers** (1–8, default 2). This sets the repository's
  maximum concurrent Copilot workers, not the number of permanent processes. Each active worker
  consumes local resources and Copilot usage. Dependencies may limit parallelism. **+ Agent**
  opens a separate session outside the factory. Select Tech Lead, any engineer or CI for a read-only Copilot conversation
  even before creating a goal. Chat history is saved per member in this repository. A message
  does not create tickets, start workers, or merge code.
- **Pipeline** — every ticket (PIX-1…) moving through Planned → Building → Checks → Review →
  Merging → Merged.
- **Drawer** — select a ticket to see its brief, rationale,
  local merge review (files, +/−, checks, diff, Merge) and conversation. During a run the default is the
  **whiteboard** of major/medium decisions with rationale and alternatives.

1. Open a trusted Git repository with at least one commit. Install and authenticate the
   `copilot` CLI (the adapter uses prompt mode with JSONL output, not the VS Code Chat clipboard).
2. Enter the goal, the command that proves it's done (default `npm test`) and optionally a setup
   command, then **Ask Tech Lead to plan**. A read-only Copilot session (edits, shell
   and web denied) reads the repository and proposes tickets, dependencies, rationale and
   decisions. Tickets that run in parallel must not edit the same files. Remove tickets or read
   the "why", then **Approve & start**, **Re-plan**, or **Discard**. **Write tickets myself**
   skips planning.
3. Approve the displayed commands and Copilot usage. Engineers pick up tickets as their
   dependencies merge.
4. On a ticket, **Ask** gets a read-only answer about its worktree. **Tell** queues instructions
   for the next attempt; **restart now** cancels the active attempt and requeues it. For observed
   agents, an attached Claude terminal accepts messages directly. For local Copilot Chat, choose
   **Open conversation** and reply in that session. Transcript-only sessions require their original UI.
   Live agents show the terminal working directory when known; these are not factory worktrees.
5. Verified tickets wait for **Merge** unless you explicitly enable **Auto-merge**.
   The merge is local, not a GitHub pull request. It goes to a dedicated
   `pixel-factory/<run-id>/integration` branch and reruns checks on the combined result while
   the rest of the team keeps working. When the run completes, **Open results** opens the verified
   result files in VS Code. It does not modify your branch or push to a remote.
6. The completed whiteboard shows the absolute integration directory, branch and commit.
   **Open folder in VS Code** opens the checked integration worktree in a new window;
   **Reveal folder** locates it even if edits have changed it. By default it lives under
   `.git/pixel-factory/<run-id>/integration`. The source checkout stays unchanged by default.
   Review the integration branch, then optionally select **Update local branch…**. After
   confirmation this fast-forwards only a clean, unchanged original branch to the verified
   commit. It does not push. Detached, switched, dirty or diverged checkouts require manual review.

**Specialists** are per-ticket assignments, not additional permanent processes. Choose Engineer,
Designer, QA engineer, Technical writer or Demo producer on proposed or manual tickets. Use
**Run in order** when a manual ticket depends on earlier work. Designers must deliver more
than a written brief. Designer and Demo producer tickets always require human review before
local integration, even with auto-merge enabled.

**Demo producer** targets local projects with Playwright and a browser installed. The worker
writes `factory-demo.cjs`; review it and its dependencies before approving `node factory-demo.cjs`
in the task worktree. The command runs with your machine permissions, not in a sandbox.
Use synthetic data only. Reserve `demo.webm` at the root for the recording. The harness
checks the WebM header and includes the recording and script in Git even if ignored.
Use **Open video** to review actual playback; a valid header alone cannot prove the content.
The verification command still runs on both the ticket and combined result.

**Agent insights** shows the latest 20 recorded events for the run, engineer or ticket.
**Open run audit** opens a JSON snapshot for Save As, including transitions, attempts, worker
IDs, effective tool grants at launch, checks, revisions, log paths, findings, decisions and
ticket threads. Separate direct chats and raw process logs are not embedded. Review for sensitive
data before sharing. This is a local operational history, not tamper-proof compliance logging.
Old runs do not have retroactive events. Use **Reveal logs & archives** for retained files.
Opening HQ no longer scaffolds `.squad` in new repositories; use the explicit Squad init command.

Failures are handled like a team would: a failing check, a merge conflict, or a combined-build
break sends the ticket back to an engineer with the failure as guidance, on top of the latest
merged code, up to 3 attempts. After that the ticket waits for you (**Try again**).

The factory starts from committed `HEAD`; uncommitted changes are not copied. Each attempt
gets its own Git worktree. Setup runs in each new worktree, so dependencies must be installed
there when needed. Setup is repeated on the worker's candidate and on each merged candidate
so changed dependencies are installed before verification. Commands must exit zero without modifying tracked or nonignored candidate
files to produce accepted evidence. Build outputs should be ignored by Git. Because each ticket
is verified on its own, the planner keeps work that cannot pass the check alone together.

**Pause** stops new pickups while active engineers finish. **Stop** also cancels active
processes. Prior attempts remain for inspection. Reloaded/interrupted runs recover paused,
never as completed. One extension window owns a repository's factory at a time.
Use **Archive** (or **New goal** when finished) to retain the current run and start a different
goal. Archiving does not delete code or evidence.

Findings are durable and supplied at the next ticket boundary: `NOTE` is an unverified report,
`FACT` records harness-confirmed checks/integration, and `FAIL` records failures. This
version does not implement mid-turn peer messaging, dynamic re-planning during a run, an Agensh
cluster connection, remote deployment, or token/cost accounting.

**Workstreams:** In a trusted Git workspace, select **+** beside Jira Cloud, GitHub Projects,
or Azure DevOps to save a board, project or ticket URL. Select the linked name to open it
in your browser. Use **…** to edit, or clear the URL and press Enter to unlink. Each workspace
stores one HTTPS shortcut per provider in VS Code. Use ordinary links without access tokens.
Shortcuts do not sync items or send URLs to agents.

**MCP tools:** With a goal on the board, expand **MCP tools** in the details drawer.
**Run tool** lists tools exposed by VS Code, including available MCP tools. Start the server
in VS Code if needed. Enter JSON, confirm the call, then review the text and share an edited
note or press Esc to skip sharing. Recent findings go to subsequent team chats and worker
attempts, not already running prompts.

**Worker access** is separate: enter exact Copilot CLI rules such as `github-mcp-server(issue_read)`.
Use a recent Copilot CLI supporting `copilot mcp list --json`. Each session discovers configured
servers and disables unselected ones for that invocation, without changing global settings.
Other servers must already be available to the CLI in the worker worktree. VS Code server
settings are not copied. All engineers can call approved tools without further prompts,
including on retries. Approvals expire on goal change or extension reload. Clear the list
to revoke for future attempts. Planners and chat do not receive these grants. Tools may
send data or modify external systems; review permissions, inputs and outputs before approving.

**Safety:** worktrees isolate changes, not machine access. Use trusted repositories and
commands only. Setup and verification execute locally with your permissions. Copilot workers
are allowed file edits but denied shell and URL permissions; no blanket approval flags are
used. Review your CLI configuration and repository instructions before starting. The factory's
completion indicator means all listed tasks integrated with the configured check passing;
it is not a guarantee of arbitrary natural-language requirements.

Expand **Working folders** to see the absolute source and storage paths. On a ticket you can
reveal its working directory. The factory stores `state.json`, planner and conversation logs,
and retained runs under `<git-common-dir>/pixel-factory/` (normally `.git/pixel-factory/`).
Each new run contains `t<ticket-number>-<attempt>/` for each engineer's files, `logs/` for process and check
logs, and `integration/` for merged output. No automatic worktree deletion occurs.
Copilot itself may retain native session history according to its configuration.

- **One agent, one character** — every Claude Code terminal or active Copilot Chat session gets its own animated character
- **Live activity tracking** — characters animate based on what the agent is actually doing (writing, reading, running commands)
- **GitHub Copilot Chat support** — Copilot agent sessions auto-detected and visualized, no configuration needed
- **Team status** — see who is working, waiting for input or ready for review
- **Sound notifications** — optional chime when an agent finishes its turn
- **Sub-agent visualization** — Task tool sub-agents spawn as separate characters linked to their parent
- **Diverse characters** — 6 diverse characters. These are based on the amazing work of [JIK-A-4, Metro City](https://jik-a-4.itch.io/metrocity-free-topdown-character-pack).

<p align="center">
  <img src="webview-ui/public/characters.png" alt="Pixel Agents characters" width="320" height="72" style="image-rendering: pixelated;">
</p>

## Requirements

- VS Code 1.105.0 or later
- For **Claude Code** agents: [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code) installed and configured
- For **GitHub Copilot** agents: [GitHub Copilot Chat](https://marketplace.visualstudio.com/items?itemName=GitHub.copilot-chat) extension installed and signed in; use Agent mode so tool calls fire
- For Team HQ planning and delivery: a trusted Git repository with a commit and an installed, authenticated `copilot` CLI
- **Platform**: Windows, Linux, and macOS are supported

## Getting Started

### Install from source

```bash
git clone https://github.com/AkashAi7/pixel-agents-copilot.git
cd pixel-agents-copilot
npm install
cd webview-ui && npm install && cd ..
npm run build
```

Press **F5** to rebuild and launch the Extension Development Host. Building from source does
not update the extension in ordinary VS Code windows. For those, use **Extensions: Install
from VSIX…** with the new package, then **Developer: Reload Window** and **Pixel Agents: Show Panel**.

### Usage

1. Open the **Pixel Agents** panel (it appears in the bottom panel area alongside your terminal)
2. **For Claude Code** — click **+ Agent** to spawn a new Claude Code terminal and its character
3. **For GitHub Copilot** — just start a Copilot Chat conversation in Agent mode; the extension auto-detects active sessions within ~3 seconds and spawns characters automatically
4. Watch characters react to tool calls in real time
5. Select a teammate for details or a ticket to review changes and checks.

Session observation does not require a Git repository or the factory CLI. Session discovery depends
on the supported provider writing local transcripts; use **Settings** to adjust session detection.

Characters are based on the amazing work of [JIK-A-4, Metro City](https://jik-a-4.itch.io/metrocity-free-topdown-character-pack).

## How It Works

### Claude Code adapter (original)

Pixel Agents watches Claude Code's JSONL transcript files to track what each agent is doing. When an agent uses a tool (like writing a file or running a command), the extension detects it and updates the character's animation accordingly. No modifications to Claude Code are needed.

### GitHub Copilot adapter (this fork)

VS Code Copilot Chat writes JSONL delta-patch session logs to `workspaceStorage/<hash>/chatSessions/<id>.jsonl`. The Copilot adapter (`src/copilotFileWatcher.ts` + `src/copilotTranscriptParser.ts`) scans these files, parses `toolInvocationSerialized` records, and drives the same `AgentState` machine — so Copilot agents animate identically to Claude agents.

Team HQ renders pixel avatars on individual canvases. Busy teammates animate unless reduced motion is enabled.

## Tech Stack

- **Extension**: TypeScript, VS Code Webview API, esbuild
- **Webview**: React 19, TypeScript, Vite, Canvas 2D

## Known Limitations

- **Agent-terminal sync** — the way agents are connected to Claude Code terminal instances is not super robust and sometimes desyncs, especially when terminals are rapidly opened/closed or restored across sessions.
- **Heuristic-based status detection** — Claude Code's JSONL transcript format does not provide clear signals for when an agent is waiting for user input or when it has finished its turn. The current detection is based on heuristics (idle timers, turn-duration events) and often misfires — agents may briefly show the wrong status or miss transitions.
- **Linux/macOS tip** — if you launch VS Code without a folder open (e.g. bare `code` command), agents will start in your home directory. This is fully supported; just be aware your Claude sessions will be tracked under `~/.claude/projects/` using your home directory as the project root.

## Troubleshooting

If your agent appears stuck on idle or doesn't spawn:

1. **Session detection** — Check **Settings → Watch all sessions** and use **Open sessions folder** to inspect the available transcripts.
2. **Debug Console** — If you're running from source (Extension Development Host via F5), open VS Code's **View > Debug Console**. Search for `[Pixel Agents]` to see detailed logs: project directory resolution, JSONL polling status, path encoding mismatches, and unrecognized JSONL record types.

## Where This Is Going

The long-term vision is an interface where managing AI agents feels like playing the Sims, but the results are real things built.

- **Agents as characters** you can see, assign, monitor, and redirect, each with visible roles (designer, coder, writer, reviewer), stats, context usage, and tools.
- **Desks as directories** — drag an agent to a desk to assign it to a project or working directory.
- **An office as a project** — with a Kanban board on the wall where idle agents can pick up tasks autonomously.
- **Deep inspection** — click any agent to see its model, branch, system prompt, and full work history. Interrupt it, chat with it, or redirect it.
- **Token health bars** — rate limits and context windows visualized as in-game stats.
- **Fully customizable** — upload your own character sprites, themes, and office assets. Eventually maybe even move beyond pixel art into 3D or VR.

For this to work, the architecture needs to be modular at every level:

- **Platform-agnostic**: VS Code extension today, Electron app, web app, or any other host environment tomorrow.
- **Agent-agnostic**: Claude Code today, but built to support Codex, OpenCode, Gemini, Cursor, Copilot, and others through composable adapters.
- **Theme-agnostic**: community-created assets, skins, and themes from any contributor.

We're actively working on the core module and adapter architecture that makes this possible. If you're interested to talk about this further, please visit our [Discussions Section](https://github.com/pablodelucca/pixel-agents/discussions).

## Community & Contributing

Use **[Issues](https://github.com/AkashAi7/pixel-agents-copilot/issues)** to report bugs or request features.

See [CONTRIBUTING.md](CONTRIBUTING.md) for instructions on how to contribute.

Please read our [Code of Conduct](CODE_OF_CONDUCT.md) before participating.

## Credits & Attribution

This project is a fork of **[pablodelucca/pixel-agents](https://github.com/pablodelucca/pixel-agents)** by [@pablodelucca](https://github.com/pablodelucca).

All original work — the pixel art office concept, Claude Code adapter, webview rendering engine, office layout editor, furniture catalog, character sprites, and the full VS Code extension infrastructure — belongs to the original author and contributors.

This fork adds the GitHub Copilot Chat adapter (`src/copilotFileWatcher.ts`, `src/copilotTranscriptParser.ts`) and the demo simulation script (`scripts/demo-copilot-session.ps1`).

Character sprites are based on the amazing work of [JIK-A-4, Metro City](https://jik-a-4.itch.io/metrocity-free-topdown-character-pack).

## License

This project is licensed under the [MIT License](LICENSE). Original work copyright © pablodelucca and contributors.
