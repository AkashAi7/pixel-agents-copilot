# Delivery team

Give Team HQ a goal and a small team of Copilot workers plans it, builds it in separate Git
worktrees, runs your checks and waits for your review. This page is the full reference; the
[README](../README.md) has the short version.

> This feature is a local preview. It uses your Copilot allowance and runs commands on your machine.

**Team HQ** is the single workspace for goals, conversations, reviews and delivery.
Open a teammate's chat while drafting a goal, then return without losing your tickets or assignments.
Settings covers notifications, which sessions appear, Claude Code hooks and the sessions folder.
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
2. Enter the goal, check the detected test and setup commands (enter your own if none
   were found), then **Ask Tech Lead to plan**. A read-only Copilot session (edits, shell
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
`FACT` records harness-confirmed checks/integration, and `FAIL` records failures.

### Local Agensh board (optional)

Select **Share a local Agensh board** on a proposed plan or after **Write tickets myself**.
Start with two independent tickets. For example, a parser engineer can tell the test writer
which error code to expect while both tickets are still in progress. The default stays off.

- Install Python 3.10+ on the extension host (`python` on Windows, `python3` elsewhere).
  The extension checks it before creating the goal. No pip packages, Docker, VM or remote
  cluster are required. If the check fails, fix PATH and reload VS Code or uncheck the option.
- The whiteboard shows active tickets and the latest six notes. Select a ticket number to open
  its details. The run audit retains notes by ticket and attempt, including earlier attempts.
- Each worker starts with a board snapshot and can call `pixel-agensh(read_board)` and
  `pixel-agensh(post_note)` during its attempt. Updates are pulled, not pushed into a model
  turn. A worker may miss a late note. A retry replaces its previous notes on worker reads.
  The tools are local to the worker session; no global MCP configuration changes.
- Workers can share up to 12 observations or evidence-backed suggestions per attempt.
  Treat these as unverified, not as instructions or passing checks. Notes live under
  `<git-common-dir>/pixel-factory/<run-id>/agensh/` and in the run audit. Do not put secrets
  in notes: workers can send board content to the Copilot model.

This integrates [Agensh's board engine and verifier](https://github.com/microsoft/Agensh/tree/b1b4a11e67d5dae759240b56c2babbbbf1344f73/core/board-service),
not its Docker cluster. Pixel Agents still owns ticket assignments, worktrees, checks and merges.
The board does not add autonomous re-planning, remote execution or automatic peer approval.

### Workspace integrations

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
