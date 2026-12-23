import * as vscode from 'vscode';

import {
  elapsedSince,
  type LiveAgent,
  liveStatus,
  observeAgents,
  type ObservedAgent,
} from '../shared/liveAgents.js';
import { COMMAND_GO_TO_AGENT } from './constants.js';
import type { LiveTransition } from './liveFeed.js';

export type NotificationLevel = 'needsYou' | 'all' | 'off';

export function notificationLevel(): NotificationLevel {
  const value = vscode.workspace.getConfiguration('pixelAgents').get<string>('notifications');
  return value === 'all' || value === 'off' ? value : 'needsYou';
}

export async function setNotificationLevel(level: unknown): Promise<void> {
  if (level !== 'needsYou' && level !== 'all' && level !== 'off') return;
  await vscode.workspace
    .getConfiguration('pixelAgents')
    .update('notifications', level, vscode.ConfigurationTarget.Global);
}

const ICONS = {
  needs: '$(bell-dot)',
  busy: '$(sync)',
  checks: '$(sync)',
  done: '$(check)',
  idle: '$(circle-outline)',
};

/** How long a window waits for one that is better placed to notify. */
const DEFER_MS = 3_000;

/** Tells the user about their agents while Team HQ is closed. */
export class Attention implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem(
    'pixelAgents.sessions',
    vscode.StatusBarAlignment.Right,
    90,
  );
  /** Agents with a notification on screen, so a repeat does not stack another one. */
  private readonly notified = new Set<number>();
  private readonly deferred = new Set<ReturnType<typeof setTimeout>>();

  constructor(
    private readonly open: (id: number) => Promise<void>,
    private readonly isWatching: (id: number) => boolean,
    /** Whether this window is the best one to notify, because the agent or the user is here. */
    private readonly isNearest: (id: number) => boolean,
    /** Whether no other window has already notified about this change. */
    private readonly claim: (id: number, state: string) => boolean,
  ) {
    this.item.name = 'Pixel Agents sessions';
    this.item.command = COMMAND_GO_TO_AGENT;
  }

  private agents: LiveAgent[] = [];
  private tickets: string[] = [];

  /** Returns how many agents and tickets need the user. */
  update(agents: LiveAgent[] = this.agents): number {
    this.agents = agents;
    const states = agents.map((agent) => liveStatus(agent).state);
    const waiting = states.filter((state) => state === 'needs').length;
    const needs = waiting + this.tickets.length;
    const busy = states.filter((state) => state === 'busy').length;
    if (!agents.length && !needs) {
      this.item.hide();
      return 0;
    }
    this.item.text = needs
      ? `$(bell-dot) ${needs} ${this.tickets.length ? 'waiting for' : needs === 1 ? 'agent needs' : 'agents need'} you`
      : busy
        ? `$(sync~spin) ${busy} ${busy === 1 ? 'agent' : 'agents'} working`
        : `$(hubot) ${agents.length} ${agents.length === 1 ? 'agent' : 'agents'}`;
    this.item.backgroundColor = needs
      ? new vscode.ThemeColor('statusBarItem.warningBackground')
      : undefined;
    const tooltip = new vscode.MarkdownString();
    for (const ticket of this.tickets) {
      tooltip.appendText(`${ticket}: waiting for your review`);
      tooltip.appendMarkdown('\n\n');
    }
    for (const agent of observeAgents(agents).slice(0, 10)) {
      tooltip.appendText(`${agent.name}: ${liveStatus(agent).text}`);
      tooltip.appendMarkdown('\n\n');
    }
    this.item.tooltip = tooltip;
    this.item.show();
    return needs;
  }

  notify({ agent, from, to }: LiveTransition, agents: LiveAgent[], deferred = false): void {
    const level = notificationLevel();
    if (level === 'off' || (to !== 'needs' && !(level === 'all' && to === 'done'))) return;
    if (this.notified.has(agent.id)) return;
    if (this.isWatching(agent.id)) {
      // Another window must not announce what the user is already looking at.
      this.claim(agent.id, to);
      return;
    }
    if (!this.isNearest(agent.id) && !deferred) {
      const timer = setTimeout(() => {
        this.deferred.delete(timer);
        const current = this.agents.find(({ id }) => id === agent.id);
        if (current && liveStatus(current).state === to)
          this.notify({ agent: current, from, to }, this.agents, true);
      }, DEFER_MS);
      this.deferred.add(timer);
      return;
    }
    if (!this.claim(agent.id, to)) return;
    const name = observeAgents(agents).find(({ id }) => id === agent.id)?.name;
    this.notified.add(agent.id);
    void vscode.window
      .showInformationMessage(`${name}: ${liveStatus(agent).text}`, 'Open')
      .then((choice) => (choice === 'Open' ? this.open(agent.id) : undefined))
      .then(undefined, (error: unknown) => console.error('[Pixel Agents]', error))
      .then(() => this.notified.delete(agent.id));
  }

  /** Tracks delivery tickets waiting for review; `showPanel` opens them. */
  updateTickets(tickets: string[], visible: boolean, showPanel: () => Promise<void>): void {
    const added = tickets.filter((ticket) => !this.tickets.includes(ticket));
    this.tickets = tickets;
    if (!added.length || visible || notificationLevel() === 'off') return;
    void vscode.window
      .showInformationMessage(
        added.length === 1
          ? `${added[0]} is waiting for your review.`
          : `${added.length} tickets are waiting for your review.`,
        'Open Team HQ',
      )
      .then((choice) => (choice ? showPanel() : undefined))
      .then(undefined, (error: unknown) => console.error('[Pixel Agents]', error));
  }

  async pick(agents: LiveAgent[], showPanel: () => Promise<void>): Promise<void> {
    // With only tickets waiting there is nothing to choose between.
    if (!agents.length) return showPanel();
    const now = Date.now();
    const choice = await vscode.window.showQuickPick(
      observeAgents(agents).map((agent: ObservedAgent) => {
        const { text, state } = liveStatus(agent);
        return {
          label: `${ICONS[state]} ${agent.name}`,
          description: [agent.kind, elapsedSince(agent.since, now)].filter(Boolean).join(' · '),
          detail: text,
          id: agent.id,
        };
      }),
      {
        title: 'Go to agent',
        placeHolder: 'Agents that need you are first',
        matchOnDescription: true,
        matchOnDetail: true,
      },
    );
    if (choice) await this.open(choice.id);
  }

  dispose(): void {
    for (const timer of this.deferred) clearTimeout(timer);
    this.item.dispose();
  }
}
