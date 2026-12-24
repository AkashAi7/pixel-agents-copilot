<p align="center">
  <img src="docs/media/banner.png" alt="Pixel Agents" width="620">
</p>

<h3 align="center">Every Copilot and Claude Code agent you have running, in one VS Code panel.</h3>

<p align="center">
  <a href="https://github.com/AkashAi7/pixel-agents-copilot/releases/latest"><img src="https://img.shields.io/github/v/release/AkashAi7/pixel-agents-copilot?label=download&color=2ea88a" alt="Latest release"></a>
  <a href="https://github.com/AkashAi7/pixel-agents-copilot/actions/workflows/ci.yml"><img src="https://github.com/AkashAi7/pixel-agents-copilot/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/AkashAi7/pixel-agents-copilot?color=2ea88a" alt="MIT license"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#what-you-get">Features</a> ·
  <a href="#the-delivery-team">Delivery team</a> ·
  <a href="#troubleshooting">Troubleshooting</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <a href="docs/media/demo.mp4"><img src="docs/media/demo.gif" alt="Two agents work in the background. One needs approval, so a notification opens its card. The other finishes, and its reply and code diff are one click away." width="900"></a>
</p>
<p align="center"><sub>The real extension in VS Code, following scripted demo sessions. <a href="docs/media/demo.mp4">Watch as video</a></sub></p>

You start an agent, switch to something else, and ten minutes later find it was waiting for a
yes. Pixel Agents watches your sessions from the moment VS Code opens and tells you when one needs
you. **There is nothing to set up.**

## Install

1. Download the `.vsix` file from the [latest release](https://github.com/AkashAi7/pixel-agents-copilot/releases/latest).
2. In VS Code, run **Extensions: Install from VSIX…** from the Command Palette and choose the file.
3. Use Copilot or Claude Code as you always do. Your sessions appear in the **Pixel Agents** panel, next to the terminal.

Works on Windows, macOS and Linux with VS Code 1.105 or later.

## What you get

|                                    |                                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------ |
| 🔔 **Know when you are needed**    | A status bar item, a badge and notifications, even if you never open the panel.            |
| 👀 **See what everyone is doing**  | Each session has a card with its current step: reading, editing, waiting for you, or done. |
| ⚡ **Catch up in seconds**         | Your last request, the latest reply and every changed file, with its diff.                 |
| 🎯 **Jump straight there**         | `Ctrl+K A` (`Cmd+K A` on macOS) lists your agents, with the ones that need you first.      |
| ➕ **Start agents from one place** | Copilot Chat, Claude Code or any command, with a task if you like.                         |
| 🎨 **At home in your editor**      | Follows light, dark and high contrast themes, and respects reduced motion.                 |

### Supported agents

|                                       | Copilot Chat   | Copilot CLI     | Claude Code    |
| ------------------------------------- | -------------- | --------------- | -------------- |
| Appears on its own                    | ✅             | ✅              | ✅             |
| Current step and approval requests    | ✅             | ✅              | ✅             |
| Last request, reply and changed files | ✅             | ✅              | ✅             |
| Start from Pixel Agents               | ✅             | Custom command  | ✅             |
| Reply                                 | Opens the chat | In its terminal | From the panel |

## The delivery team

Have a bigger goal? Describe it, and a Tech Lead splits it into tickets. Copilot engineers build
them in parallel, each in its own Git worktree. Your checks run on every ticket, and nothing is
merged until you say so.

<p align="center">
  <img src="docs/media/delivery.png" alt="A goal split into tickets moving through planned, building, checks, review, merging and merged, with a review waiting for approval" width="900">
</p>
<p align="center"><sub>Sample data.</sub></p>

- **You approve the plan** before any code is written.
- **Workers can share findings as they go.** Enable **Share a local Agensh board** when
  reviewing a plan or writing tickets. Follow claims and notes on the whiteboard.
  This optional feature needs Python 3.10+ but no Docker or second machine.
- **You review each ticket**: merge it, request changes, or ask the engineer why.
- **Your branch stays untouched** until you choose to update it. Nothing is pushed.

It needs a Git repository and a signed-in `copilot` CLI, and it uses your Copilot allowance. This
feature is a preview; see the [delivery team guide](docs/delivery-team.md) for how it works and
what it is allowed to do.

## Settings

| Setting                               | Where                                        | Options                            |
| ------------------------------------- | -------------------------------------------- | ---------------------------------- |
| Notifications                         | `pixelAgents.notifications` or the panel's ⚙ | `needsYou` (default), `all`, `off` |
| Sessions from other workspaces        | ⚙ in the panel                               | Off by default                     |
| Sound                                 | ⚙ in the panel                               | On by default                      |
| Claude Code hooks, for faster updates | ⚙ in the panel                               | On by default                      |

## Privacy

Pixel Agents reads the session files that Copilot and Claude Code already keep on your machine. It
has no telemetry and sends them nowhere. If you use Claude Code, it adds hooks to
`~/.claude/settings.json` so updates arrive faster; you can turn that off in the panel's settings.

## Troubleshooting

<details>
<summary><b>A session is missing</b></summary>

Only this workspace's sessions are shown. For others, turn on **Show sessions from all
workspaces** in the panel's settings. Copilot chats appear after their first message, and sessions
that have been quiet for 30 minutes are hidden until they are used again.

</details>

<details>
<summary><b>A card says "Check its terminal"</b></summary>

The command is usually missing, signed out or waiting for an answer in its terminal.

</details>

<details>
<summary><b>Claude Code shows the wrong status for a moment</b></summary>

Claude Code does not always record when it is waiting, so without hooks the status is partly
inferred. Turn on Claude Code hooks in the panel's settings.

</details>

Something else? [Open an issue](https://github.com/AkashAi7/pixel-agents-copilot/issues).

## Contributing

```bash
git clone https://github.com/AkashAi7/pixel-agents-copilot.git
cd pixel-agents-copilot
npm install && npm install --prefix webview-ui && npm install --prefix server
npm run build
```

Press **F5** to try your changes in a second VS Code window. See [CONTRIBUTING.md](CONTRIBUTING.md),
the [development guide](docs/development.md) and the [architecture](docs/architecture.md).

## Credits

Pixel Agents began as [pablodelucca/pixel-agents](https://github.com/pablodelucca/pixel-agents) by
[@pablodelucca](https://github.com/pablodelucca) and contributors, who created the original pixel
art office, the Claude Code adapter and the extension it all runs on. This fork adds GitHub Copilot
support and replaces the office with Team HQ.

The optional local board uses the shared-context engine and note verifier from
[Microsoft Agensh](https://github.com/microsoft/Agensh) under the MIT license.

The characters are based on [Metro City](https://jik-a-4.itch.io/metrocity-free-topdown-character-pack) by JIK-A-4.

<p align="center">
  <img src="docs/media/characters.png" alt="The six Pixel Agents characters" width="320">
</p>

<p align="center"><a href="LICENSE">MIT License</a></p>
