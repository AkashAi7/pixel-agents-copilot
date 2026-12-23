/** What a live session is doing. */
export type LiveStatus =
  | 'starting'
  | 'ready'
  | 'unconfirmed'
  | 'terminal'
  | 'running'
  | 'active'
  | 'waiting'
  | 'needsInput'
  | 'finished'
  | 'failed';

export interface LiveTool {
  toolId: string;
  status: string;
  done: boolean;
  permissionWait?: boolean;
}

export interface LiveAgent {
  id: number;
  /** Conversation title or terminal name. */
  label?: string;
  folderName?: string;
  source?: string;
  type?: string;
  external?: boolean;
  workingDirectory?: string;
  status?: LiveStatus;
  /** When the session last changed between working, waiting for you, done and idle. */
  since?: number;
  tools: LiveTool[];
  /** The latest exchange, shortened. */
  prompt?: string;
  reply?: string;
  /** Files the session edited, most recent first. */
  files?: string[];
}

/** One change reported by a session watcher. Fields depend on `type`. */
export interface LiveMessage {
  type: string;
  id?: number;
  label?: string;
  folderName?: string;
  agentSource?: string;
  agentType?: string;
  isExternal?: boolean;
  workingDirectory?: string;
  toolId?: string;
  toolName?: string;
  parentToolId?: string;
  status?: string;
  permissionActive?: boolean;
  prompt?: string;
  reply?: string;
  files?: string[];
  /** Describes a state that was already true, so nobody is notified. */
  replay?: boolean;
}

export type DeskState = 'idle' | 'busy' | 'checks' | 'needs' | 'done';

const MAX_TOOLS = 20;
const MAX_FILES = 50;
export const MAX_RECAP = 4_000;
export const ANSWER_TOOL = 'Waiting for your answer';

const STATUS: Record<LiveStatus, { text: string; state: DeskState }> = {
  starting: { text: 'Starting…', state: 'busy' },
  ready: { text: 'Ready for a task', state: 'idle' },
  unconfirmed: { text: 'No activity yet. Check its terminal.', state: 'needs' },
  terminal: { text: 'Open in terminal', state: 'idle' },
  running: { text: 'Running', state: 'busy' },
  active: { text: 'Working…', state: 'busy' },
  waiting: { text: 'Done. Your turn.', state: 'done' },
  needsInput: { text: 'Needs your approval', state: 'needs' },
  finished: { text: 'Session ended', state: 'idle' },
  failed: { text: 'Stopped with an error. Check its terminal.', state: 'needs' },
};

export function liveStatus(agent: LiveAgent): { text: string; state: DeskState } {
  const running = agent.tools.filter((tool) => !tool.done);
  if (running.some((tool) => tool.permissionWait)) return STATUS.needsInput;
  const tool = running.at(-1);
  if (tool && agent.status === 'active')
    return { text: tool.status, state: tool.status === ANSWER_TOOL ? 'needs' : 'busy' };
  return agent.status ? STATUS[agent.status] : { text: 'No recent activity', state: 'idle' };
}

/** A terminal whose agent has exited is just a shell, so it must not receive messages. */
export function hasEnded(agent: LiveAgent): boolean {
  return agent.status === 'finished' || agent.status === 'failed';
}

function change(agent: LiveAgent, message: LiveMessage): LiveAgent {
  switch (message.type) {
    case 'agentRenamed':
      return { ...agent, label: message.label };
    case 'agentStatus':
      return { ...agent, status: message.status as LiveStatus };
    case 'agentToolStart': {
      const tool: LiveTool = {
        toolId: message.toolId ?? '',
        status: message.status ?? '',
        done: false,
        permissionWait: message.permissionActive,
      };
      return {
        ...agent,
        status: 'active',
        tools: [...agent.tools.filter((entry) => entry.toolId !== tool.toolId), tool].slice(
          -MAX_TOOLS,
        ),
      };
    }
    case 'agentToolDone':
      return {
        ...agent,
        tools: agent.tools.map((tool) =>
          tool.toolId === message.toolId ? { ...tool, done: true, permissionWait: false } : tool,
        ),
      };
    case 'agentToolsClear':
      return {
        ...agent,
        tools: agent.tools.map((tool) => ({ ...tool, done: true, permissionWait: false })),
      };
    case 'agentToolPermission':
      return {
        ...agent,
        status: 'needsInput',
        tools: agent.tools.map((tool) => (tool.done ? tool : { ...tool, permissionWait: true })),
      };
    case 'agentToolPermissionClear':
      return {
        ...agent,
        status: agent.status === 'needsInput' ? 'active' : agent.status,
        tools: agent.tools.map((tool) => ({ ...tool, permissionWait: false })),
      };
    case 'agentRecap':
      return {
        ...agent,
        // A new request makes the previous answer out of date.
        ...(message.prompt === undefined
          ? {}
          : { prompt: message.prompt.slice(0, MAX_RECAP), reply: undefined }),
        ...(message.reply === undefined ? {} : { reply: message.reply.slice(0, MAX_RECAP) }),
        ...(message.files?.length
          ? { files: [...new Set([...message.files, ...(agent.files ?? [])])].slice(0, MAX_FILES) }
          : {}),
      };
    default:
      return agent;
  }
}

/** Applies one change. Returns the same array when nothing changed. */
export function applyLiveMessage(
  agents: LiveAgent[],
  message: LiveMessage,
  now: number,
): LiveAgent[] {
  const { id } = message;
  if (id === undefined) return agents;
  if (message.type === 'agentClosed') {
    return agents.some((agent) => agent.id === id)
      ? agents.filter((agent) => agent.id !== id)
      : agents;
  }
  if (message.type === 'agentCreated') {
    const created: LiveAgent = {
      id,
      label: message.label,
      folderName: message.folderName,
      source: message.agentSource,
      type: message.agentType,
      external: message.isExternal,
      workingDirectory: message.workingDirectory,
      since: now,
      tools: [],
    };
    return [...agents.filter((agent) => agent.id !== id), created];
  }
  const index = agents.findIndex((agent) => agent.id === id);
  if (index < 0) return agents;
  const before = agents[index];
  let after = change(before, message);
  if (after === before) return agents;
  if (liveStatus(after).state !== liveStatus(before).state) after = { ...after, since: now };
  return agents.map((agent, position) => (position === index ? after : agent));
}

export interface ObservedAgent extends LiveAgent {
  name: string;
  kind: string;
  palette: number;
}

const PRIORITY: Record<DeskState, number> = { needs: 0, busy: 1, checks: 1, done: 2, idle: 3 };

/** Gives every session a readable, unique name and puts the ones that need you first. */
export function observeAgents(agents: LiveAgent[]): ObservedAgent[] {
  const named = agents.map((agent) => {
    const kind =
      agent.type === 'custom'
        ? 'Custom command'
        : agent.source === 'copilot'
          ? agent.type === 'copilot-cli'
            ? 'Copilot CLI'
            : 'Copilot Chat'
          : 'Claude Code';
    const name = agent.label ?? agent.folderName ?? kind;
    return { ...agent, kind, name, palette: agent.id };
  });
  return named
    .map((agent) =>
      named.some((other) => other.id !== agent.id && other.name === agent.name)
        ? { ...agent, name: `${agent.name} (${agent.id})` }
        : agent,
    )
    .sort((a, b) => PRIORITY[liveStatus(a).state] - PRIORITY[liveStatus(b).state] || a.id - b.id);
}

/** "3m", "2h 05m". Empty for the first minute, when a number would only be noise. */
export function elapsedSince(since: number | undefined, now: number): string {
  const minutes = since === undefined ? 0 : Math.floor((now - since) / 60_000);
  if (minutes < 1) return '';
  return minutes < 60
    ? `${minutes}m`
    : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}
