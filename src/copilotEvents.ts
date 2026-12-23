// Follows sessions of the Copilot agent, which VS Code's newer chats and the Copilot CLI store in
// ~/.copilot/session-state/<id>/events.jsonl. Older VS Code chats use copilotTranscriptParser.ts.

import * as fs from 'fs';
import * as path from 'path';

import { isRecord } from '../shared/factory.js';
import { ANSWER_TOOL } from '../shared/liveAgents.js';
import type { CopilotSessionSummary } from './copilotTranscriptParser.js';
import type { MessageSink } from './liveFeed.js';
import { copilotRecap, type Recap } from './recap.js';
import { cancelWaitingTimer } from './timerManager.js';
import type { AgentState } from './types.js';

export const COPILOT_EVENTS_FILE = 'events.jsonl';

/** Most approval requests are answered by policy at once, so only lasting ones are shown. */
const PERMISSION_DELAY_MS = 1_000;

type CopilotEvent =
  | { type: 'active' | 'done' }
  | { type: 'tool'; id: string; status: string }
  | { type: 'toolDone' | 'permission' | 'permissionDone'; id: string };

function describeTool(name: string, input: unknown): string {
  const target =
    isRecord(input) && typeof input.path === 'string' ? path.win32.basename(input.path) : '';
  switch (name) {
    case 'ask_user':
      return ANSWER_TOOL;
    case 'view':
      return `Reading ${target || 'a file'}`;
    case 'edit':
    case 'create':
    case 'apply_patch':
      return `Editing ${target || 'files'}`;
    case 'rg':
    case 'grep':
    case 'glob':
      return 'Searching the code';
    case 'web_fetch':
    case 'web_search':
      return 'Searching the web';
    case 'task':
      return 'Working with a sub-agent';
    case 'powershell':
    case 'bash':
    case 'run_in_terminal':
      return 'Running a command';
    default:
      return `Using ${name.replace(/[_-]+/g, ' ')}`;
  }
}

export function parseCopilotEvent(line: string): CopilotEvent | null {
  let event: unknown;
  try {
    event = JSON.parse(line);
  } catch {
    return null;
  }
  // Events of a sub-agent carry its id; the card describes the conversation itself.
  if (!isRecord(event) || event.agentId || !isRecord(event.data)) return null;
  const { data } = event;
  switch (event.type) {
    case 'user.message':
    case 'assistant.turn_start':
      return { type: 'active' };
    case 'session.usage_checkpoint':
    case 'session.shutdown':
    case 'session.error':
    case 'abort':
      return { type: 'done' };
    case 'tool.execution_start':
      return {
        type: 'tool',
        id: String(data.toolCallId),
        status: describeTool(String(data.toolName), data.arguments),
      };
    case 'tool.execution_complete':
      return { type: 'toolDone', id: String(data.toolCallId) };
    case 'permission.requested':
      return { type: 'permission', id: String(data.requestId) };
    case 'permission.completed':
      return { type: 'permissionDone', id: String(data.requestId) };
    default:
      return null;
  }
}

const RECAP_LINE =
  /^\{"type":"(user\.message|assistant\.message|tool\.execution_start","data":\{"toolCallId":"[^"]*","toolName":"(edit|create|apply_patch))"/;

function readRecap(line: string, cwd?: string): Recap | null {
  try {
    const event: unknown = JSON.parse(line);
    return isRecord(event) ? copilotRecap(event, cwd) : null;
  } catch {
    return null;
  }
}

/** Reads the latest state and exchange from a session's history without replaying it. */
export async function summarizeCopilotEvents(
  lines: AsyncIterable<string> | Iterable<string>,
  cwd?: string,
): Promise<CopilotSessionSummary> {
  const summary: CopilotSessionSummary = { started: false };
  const permissions = new Set<string>();
  let answer = '';
  for await (const line of lines) {
    if (line.startsWith('{"type":"assistant.message"')) {
      // Only the last answer matters, so parsing waits until the end. A sub-agent's is not it.
      if (!line.slice(-400).includes('"agentId":"')) answer = line;
      continue;
    }
    if (RECAP_LINE.test(line)) {
      const recap = readRecap(line, cwd);
      if (recap?.prompt) {
        summary.prompt = recap.prompt;
        answer = '';
      }
      if (recap?.files) summary.files = [...new Set([...recap.files, ...(summary.files ?? [])])];
    }
    // Tool results and messages hold nearly all of the bytes and nothing needed here.
    if (
      /^\{"type":"(tool|assistant\.message|hook|system|session\.(start|binary|usage_rec))/.test(
        line,
      )
    )
      continue;
    const event = parseCopilotEvent(line);
    if (event?.type === 'active') {
      summary.started = true;
      summary.state = 'active';
    } else if (event?.type === 'done') {
      summary.state = 'waiting';
      permissions.clear();
    } else if (event?.type === 'permission') permissions.add(event.id);
    else if (event?.type === 'permissionDone') permissions.delete(event.id);
  }
  if (permissions.size) summary.state = 'needsInput';
  const reply = answer && readRecap(answer)?.reply;
  if (reply) summary.reply = reply;
  return summary;
}

export interface CopilotWorkspace {
  cwd?: string;
  title?: string;
  /** Started from a VS Code chat rather than a terminal. */
  chat: boolean;
}

/** Reads the flat `key: value` file the Copilot agent keeps beside its events. */
export async function readCopilotWorkspace(eventsFile: string): Promise<CopilotWorkspace> {
  const file = path.join(path.dirname(eventsFile), 'workspace.yaml');
  const lines = (await fs.promises.readFile(file, 'utf8')).split(/\r?\n/);
  const value = (key: string): string | undefined => {
    const index = lines.findIndex((line) => line.startsWith(`${key}:`));
    if (index < 0) return undefined;
    const raw = lines[index].slice(key.length + 1).trim();
    if (/^[|>]/.test(raw)) return lines[index + 1]?.trim() || undefined;
    if (raw.startsWith('"')) {
      try {
        return String(JSON.parse(raw)) || undefined;
      } catch {
        return raw.slice(1, -1);
      }
    }
    if (raw.startsWith("'")) return raw.slice(1, -1).replaceAll("''", "'") || undefined;
    return raw || undefined;
  };
  return {
    cwd: value('cwd'),
    title: (value('name') ?? value('summary'))?.split('\n')[0].slice(0, 200),
    chat: value('client_name') === 'vscode-agent-host',
  };
}

const permissionTimers = new Map<string, ReturnType<typeof setTimeout>>();

function settlePermission(key: string): void {
  clearTimeout(permissionTimers.get(key));
  permissionTimers.delete(key);
}

export function forgetCopilotPermissions(agentId: number): void {
  for (const key of [...permissionTimers.keys()])
    if (key.startsWith(`${agentId}:`)) settlePermission(key);
}

/** Applies one new event to the agent and its card. */
export function processCopilotEvent(
  id: number,
  line: string,
  agents: Map<number, AgentState>,
  waitingTimers: Map<number, ReturnType<typeof setTimeout>>,
  webview: MessageSink | undefined,
): void {
  const agent = agents.get(id);
  if (!agent) return;
  agent.lastDataAt = Date.now();
  agent.linesProcessed++;
  if (RECAP_LINE.test(line)) {
    const recap = readRecap(line, agent.workingDirectory);
    if (recap) webview?.postMessage({ type: 'agentRecap', id, ...recap });
  }
  const event = parseCopilotEvent(line);
  if (!event) return;
  const clearPermission = () => {
    if (!agent.permissionSent) return;
    agent.permissionSent = false;
    webview?.postMessage({ type: 'agentToolPermissionClear', id });
  };
  switch (event.type) {
    case 'active':
      cancelWaitingTimer(id, waitingTimers);
      agent.isWaiting = false;
      agent.active = true;
      clearPermission();
      webview?.postMessage({ type: 'agentStatus', id, status: 'active' });
      break;
    case 'tool':
      agent.isWaiting = false;
      agent.active = true;
      agent.activeToolIds.add(event.id);
      agent.activeToolStatuses.set(event.id, event.status);
      webview?.postMessage({ type: 'agentToolStart', id, toolId: event.id, status: event.status });
      break;
    case 'toolDone':
      agent.activeToolIds.delete(event.id);
      agent.activeToolStatuses.delete(event.id);
      webview?.postMessage({ type: 'agentToolDone', id, toolId: event.id });
      break;
    case 'permission': {
      const key = `${id}:${event.id}`;
      permissionTimers.set(
        key,
        setTimeout(() => {
          permissionTimers.delete(key);
          if (agents.get(id) !== agent) return;
          agent.permissionSent = true;
          webview?.postMessage({ type: 'agentToolPermission', id });
        }, PERMISSION_DELAY_MS),
      );
      break;
    }
    case 'permissionDone':
      settlePermission(`${id}:${event.id}`);
      clearPermission();
      break;
    case 'done':
      forgetCopilotPermissions(id);
      clearPermission();
      agent.activeToolIds.clear();
      agent.activeToolStatuses.clear();
      agent.active = false;
      webview?.postMessage({ type: 'agentToolsClear', id });
      // Closing a finished session must not announce it a second time.
      if (!agent.isWaiting) webview?.postMessage({ type: 'agentStatus', id, status: 'waiting' });
      agent.isWaiting = true;
      break;
  }
}
