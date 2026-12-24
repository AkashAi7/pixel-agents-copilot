# Development Guide

Everything you need to build, run, test, and contribute to Pixel Agents.

## Prerequisites

| Tool            | Version  | Notes                            |
| --------------- | -------- | -------------------------------- |
| Node.js         | v22+     | Check with `node -v`             |
| npm             | v10+     | Bundled with Node 22             |
| VS Code         | 1.105.0+ | Or any compatible fork           |
| Claude Code CLI | latest   | Required for integration testing |
| Python          | 3.10+    | Local Agensh board and its tests |

---

## Setup

```bash
git clone https://github.com/AkashAi7/pixel-agents-copilot.git
cd pixel-agents-copilot

# Install all dependencies
npm install
cd webview-ui && npm install && cd ..
cd server && npm install && cd ..

# Build everything
npm run build
```

The first build fetches two pinned Microsoft Agensh board modules and their MIT license
from GitHub. The build checks SHA-256 before packaging, reusing verified files in
`dist/agensh` on later builds. Run `node esbuild.js` after editing the Python adapter.

Press **F5** in VS Code to run the full compile (host, webview, hooks and assets) and open the
workspace in a separate **Extension Development Host**. The build does not update the installed
extension. If the original window already owns the repository's factory, use **Open Git folder…**
in the test window to select a separate test repository.

---

## Project Structure

```
pixel-agents/
├── src/                   Extension backend (Node.js, VS Code API)
├── server/                Standalone HTTP server + hook installer
│   ├── src/
│   └── __tests__/
├── shared/                Code shared between extension + server
│   └── assets/            Character sprite decoding
├── webview-ui/            React + TypeScript frontend (separate Vite project)
│   ├── src/
│   └── public/assets/     Character sprite sheets
├── e2e/                   Playwright end-to-end test suite
├── eslint-rules/          Custom ESLint rules enforced project-wide
├── esbuild.js             Extension + hook bundler configuration
└── docs/                  This documentation
```

---

## Development Workflow

### Option 1: Full watch mode

```bash
npm run watch
```

Starts parallel watchers for esbuild (extension bundling) and TypeScript type-checking. Changes to `src/` are reflected immediately.

> **Note:** The webview (Vite) is **not** included in `watch`. After changing `webview-ui/src/`, run `npm run build:webview` to rebuild, then reload the Extension Development Host window.

### Option 2: Webview dev server (browser preview)

```bash
cd webview-ui && npm run dev
```

Opens the webview at `http://localhost:5173` in a browser with mock agent data. No VS Code instance needed — useful for rapid UI iteration.

You can also start this from the command palette: **Tasks: Run Task → Mocked Pixel Agent Dev Server**.

---

## Build Scripts

### Factory validation

Set `PIXEL_E2E_VSIX` to a local VSIX path when running `npm run test:vscode:hq` to install
and test that package in isolated VS Code windows instead of loading the workspace build.
This does not replace any extensions in your normal profile.

The focused factory suite uses temporary Git repositories and deterministic worker adapters;
it does not call a model by default:

```powershell
npm --prefix server test -- --run __tests__/factory.test.ts
npm run check-types
npm run build:webview
node_modules\.bin\playwright.cmd test --config e2e\factory.config.ts
```

The browser suite checks the goal-command bridge, truthful browser-only behavior, worker/task
states, keyboard focus, and 320/768/1024/1440-pixel layouts. Windows uses installed Microsoft Edge;
other platforms use Playwright Chromium. No model calls are made by the browser suite.

An opt-in smoke test runs the real, authenticated `copilot` CLI against a disposable greeting-file
fixture, verifies the generated file, and integrates it. This uses your Copilot account/quota:

```powershell
$env:PIXEL_FACTORY_COPILOT_SMOKE = '1'
npm --prefix server test -- --run __tests__/factory.test.ts -t "authenticated Copilot"
Remove-Item Env:PIXEL_FACTORY_COPILOT_SMOKE
```

| Command                 | What it does                                               |
| ----------------------- | ---------------------------------------------------------- |
| `npm run build`         | Full production build (type-check + lint + esbuild + vite) |
| `npm run build:webview` | Vite build for webview only                                |
| `npm run watch`         | Watch mode for extension (esbuild + tsc, not webview)      |
| `npm run check-types`   | TypeScript type-check without emitting                     |
| `npm run lint`          | ESLint across all packages                                 |
| `npm run lint:fix`      | ESLint with auto-fix                                       |
| `npm run format`        | Prettier format all source files                           |
| `npm run format:check`  | Prettier check (no writes)                                 |

---

## Testing

### Unit and integration tests

```bash
# All tests (webview + server)
npm test

# Server tests only (Vitest)
npm run test:server

# Webview tests only
npm run test:webview
```

**Server tests** cover:

- `server.test.ts` — HTTP server lifecycle, auth, hook endpoint, `server.json` discovery
- `hookEventHandler.test.ts` — event routing, pre-registration buffering, timer cancellation
- `claudeHookInstaller.test.ts` — hook install/uninstall in `~/.claude/settings.json`
- `claude-hook.test.ts` — integration: spawns the real compiled hook script

> The hook integration test requires a built `dist/hooks/claude-hook.js`. Run `npm run build` before running tests for the first time.

**Webview tests** cover asset loading and integration checks in `webview-ui/test/`.

### End-to-end tests (Playwright)

```bash
# Build first — e2e loads compiled output
npm run build

# Run all e2e tests
npm run e2e

# Step-by-step debug mode
npm run e2e:debug

# Run the repeatable Agent HQ regression
npm run test:agent-hq
```

`npm run test:agent-hq` compiles the extension, runs the factory service tests,
runs the factory webview tests, and then launches an isolated real VS Code
window to verify that Team HQ opens, settings close in place, and an
individual Claude agent can be messaged. The same command is available from
the **Test Agent HQ in VS Code** task.

On the first run, `@vscode/test-electron` downloads a stable VS Code release into `.vscode-test/` (~200 MB). Subsequent runs use the cache.

#### Mock Claude

E2E tests never invoke the real `claude` CLI. A mock script at `e2e/fixtures/mock-claude` is copied into a temp `bin/` directory and prepended to `PATH`. The mock writes a minimal JSONL session file so the extension can detect and track a session.

#### Artifacts

| Path                              | Contents                                                         |
| --------------------------------- | ---------------------------------------------------------------- |
| `test-results/e2e/videos/<test>/` | `.webm` screen recording per test                                |
| `playwright-report/e2e/`          | HTML report (`npx playwright show-report playwright-report/e2e`) |
| `test-results/e2e/*.png`          | Screenshots saved on failure                                     |

---

## Code Guidelines

### No inline constants

All magic numbers and strings must be centralized:

| Location                           | What goes there                                               |
| ---------------------------------- | ------------------------------------------------------------- |
| `src/constants.ts`                 | Extension backend timing, asset parsing, VS Code identifiers  |
| `webview-ui/src/constants.ts`      | Grid sizes, animation speeds, rendering offsets, camera, zoom |
| `webview-ui/src/index.css` `:root` | `--pixel-*` CSS custom properties for UI colors and spacing   |

### TypeScript constraints

- **No `enum`** (`erasableSyntaxOnly` is enabled) — use `as const` objects instead
- **`import type`** for type-only imports (`verbatimModuleSyntax` is enabled)
- **`noUnusedLocals` / `noUnusedParameters`** — no dead code allowed

### UI styling

Pixel Agents uses a strict pixel art aesthetic. All UI components must follow these rules, enforced by custom ESLint rules in `eslint-rules/pixel-agents-rules.mjs`:

| Rule               | Scope               | What it checks                                                                   |
| ------------------ | ------------------- | -------------------------------------------------------------------------------- |
| `no-inline-colors` | Extension + Webview | No hex/rgb/hsl literals outside `constants.ts`                                   |
| `pixel-shadow`     | Webview             | Box shadows must use `var(--pixel-shadow)` or `2px 2px 0px`                      |
| `pixel-font`       | Webview             | Inline font families must reference FS Pixel Sans; prefer inheriting the UI font |

Team HQ styles live in `webview-ui/src/components/team/hq.css`. Neutrals are mixed from VS Code's own
foreground and panel background so every theme works; only the accent and status colors are fixed, with
separate values for light themes. Use the tokens at the top of that file rather than literal colors.

- Reuse `Dialog` for modals: it provides focus handling, Escape, and scrolling in short panels
- Never rely on color alone; pair it with text
- Check light, dark and high contrast, at 320 px wide and 230 px tall

---

## Architecture Quick Reference

- **Extension ↔ Webview**: `postMessage` — see [architecture.md](architecture.md#extension--webview-message-protocol)
- **Agent status tracking**: JSONL polling + `turn_duration` events + optional hook IPC — see [architecture.md](architecture.md#status--idle-detection)

---

## Adding a New Command

1. Register the command in `package.json` under `contributes.commands`
2. Add the handler in `extension.ts` `activate()` using `vscode.commands.registerCommand`
3. Add any new constant IDs to `src/constants.ts`

## Adding a Webview Message Type

1. Add the handler in `PixelAgentsViewProvider.ts` `_view.webview.onDidReceiveMessage`
2. Handle the incoming message in `webview-ui/src/hooks/useLiveAgents.ts`
3. For extension-to-webview messages: call `this._view.webview.postMessage(...)` in the provider and add a handler in the webview's message listener

---

## Releasing

1. Update `version` in `package.json` (and its lockfile) and add a matching `## vX.Y.Z` section to `CHANGELOG.md`.
2. Merge to `main`, then push the tag: `git tag vX.Y.Z && git push origin vX.Y.Z`.

`.github/workflows/release.yml` checks that the tag matches the manifest, builds and tests the
extension, and attaches the VSIX to a GitHub release with that changelog section as its notes. It
also publishes to the VS Code Marketplace or Open VSX when the `VSCE_PAT` or `OVSX_PAT` repository
secret is set.
