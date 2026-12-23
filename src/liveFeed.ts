import {
  applyLiveMessage,
  type DeskState,
  type LiveAgent,
  type LiveMessage,
  liveStatus,
} from '../shared/liveAgents.js';

/** Where session watchers report changes. */
export interface MessageSink {
  postMessage(message: LiveMessage): unknown;
}

export interface LiveTransition {
  agent: LiveAgent;
  from: DeskState;
  to: DeskState;
}

/** Changes arrive in bursts, for example when a tool starts and ends within one read. */
const PUBLISH_DELAY_MS = 50;

/**
 * Holds the state of every live session, whether or not the panel is open. The panel, status bar
 * and notifications all read from here.
 */
export class LiveFeed implements MessageSink {
  agents: LiveAgent[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly publish: (agents: LiveAgent[]) => void,
    private readonly transitioned: (transition: LiveTransition) => void,
  ) {}

  postMessage(message: LiveMessage): void {
    const before = this.agents;
    this.agents = applyLiveMessage(before, message, Date.now());
    if (this.agents === before) return;
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.publish(this.agents);
    }, PUBLISH_DELAY_MS);
    // Learning about a session that already existed is not news.
    if (message.type === 'agentCreated' || message.replay) return;
    const agent = this.agents.find((entry) => entry.id === message.id);
    const previous = before.find((entry) => entry.id === message.id);
    if (!agent || !previous) return;
    const from = liveStatus(previous).state;
    const to = liveStatus(agent).state;
    if (from !== to) this.transitioned({ agent, from, to });
  }

  dispose(): void {
    clearTimeout(this.timer);
  }
}
