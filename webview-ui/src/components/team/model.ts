import type {
  FactoryPhase,
  FactoryRun,
  FactoryState,
  FactoryTask,
} from '../../../../shared/factory.js';
import { ENGINEER_MEMBERS, FACTORY_MEMBERS } from '../../../../shared/factory.js';

export type Command = (action: string, payload?: Record<string, unknown>) => void;

export interface ObservedAgent {
  id: number;
  name: string;
  kind: string;
  source?: string;
  external?: boolean;
  workingDirectory?: string;
  palette: number;
  hueShift: number;
  status?: string;
  tools: Array<{ toolId: string; status: string; done: boolean; permissionWait?: boolean }>;
}

export const LEAD = { name: 'Tech Lead', role: 'plans & splits work' };
export const ENGINEERS: Record<number, { name: string; role: string }> = Object.fromEntries(
  ENGINEER_MEMBERS.map((member, index) => [
    index + 1,
    { name: FACTORY_MEMBERS[member], role: 'engineer' },
  ]),
);

export type Stage = 'planned' | 'building' | 'checks' | 'review' | 'merging' | 'merged';

export const STAGES: Array<{ id: Stage; label: string }> = [
  { id: 'planned', label: 'Planned' },
  { id: 'building', label: 'Building' },
  { id: 'checks', label: 'Checks' },
  { id: 'review', label: 'Review' },
  { id: 'merging', label: 'Merging' },
  { id: 'merged', label: 'Merged' },
];

export function stageOf(phase: FactoryPhase): Stage {
  switch (phase) {
    case 'queued':
      return 'planned';
    case 'gathering':
    case 'working':
      return 'building';
    case 'verifying':
      return 'checks';
    case 'review':
    case 'failed':
      return 'review';
    case 'integrating':
      return 'merging';
    case 'done':
      return 'merged';
  }
}

export function engineerName(worker: number | undefined): string {
  return worker === undefined ? 'Unassigned' : (ENGINEERS[worker]?.name ?? `Engineer ${worker}`);
}

export type Author =
  | { type: 'you' }
  | { type: 'lead' }
  | { type: 'worker'; worker: number }
  | { type: 'ci' };

export function ticketKey(run: FactoryRun, taskId: string): string {
  return `PIX-${run.tasks.findIndex((task) => task.id === taskId) + 1}`;
}

const STATUS: Record<FactoryPhase, string> = {
  queued: 'To do',
  gathering: 'Setting up',
  working: 'Coding',
  verifying: 'Running checks',
  review: 'Local review',
  integrating: 'Merging',
  done: 'Merged',
  failed: 'Blocked',
};

export function statusOf(task: FactoryTask): string {
  if (task.phase === 'review' && task.error) return 'Merge blocked';
  return STATUS[task.phase];
}

/** The ticket an engineer is on now, or the last one they touched that is still open. */
export function currentTicket(run: FactoryRun | null, worker: number): FactoryTask | undefined {
  if (!run) return undefined;
  const mine = run.tasks.filter((task) => task.worker === worker);
  return (
    mine.find((task) =>
      ['gathering', 'working', 'verifying', 'integrating'].includes(task.phase),
    ) ?? [...mine].reverse().find((task) => task.phase !== 'done')
  );
}

export interface Message {
  kind: 'message';
  id: string;
  at: number;
  author: Author;
  text: string;
  taskId?: string;
  tone?: 'ask' | 'answer' | 'steer' | 'summary' | 'status' | 'decision' | 'note';
  /** Who a human message was addressed to. */
  to?: string;
  scale?: 'major' | 'medium';
}

export type TimelineItem =
  | Message
  | { kind: 'plan'; id: string; at: number }
  | { kind: 'pr'; id: string; at: number; taskId: string };

/** Turns factory state into a chronological team conversation. */
export function buildTimeline(state: FactoryState): TimelineItem[] {
  const run = state.run;
  const items: TimelineItem[] = [];
  if (!run) {
    const goal = state.planning?.goal ?? state.proposal?.goal;
    const at = state.planning?.startedAt ?? state.proposal?.createdAt ?? 0;
    if (goal)
      items.push({
        kind: 'message',
        id: 'goal',
        at,
        author: { type: 'you' },
        text: goal,
        to: LEAD.name,
      });
    if (state.proposal) items.push({ kind: 'plan', id: 'proposal', at: at + 1 });
    return items;
  }
  items.push({
    kind: 'message',
    id: 'goal',
    at: run.createdAt - 2,
    author: { type: 'you' },
    text: run.goal,
    to: LEAD.name,
  });
  items.push({ kind: 'plan', id: 'plan', at: run.createdAt - 1 });
  for (const task of run.tasks) {
    for (const entry of task.thread ?? []) {
      const worker = entry.worker ?? task.worker;
      const author: Author =
        entry.from === 'human'
          ? { type: 'you' }
          : entry.from === 'agent' && worker !== undefined
            ? { type: 'worker', worker }
            : { type: 'ci' };
      items.push({
        kind: 'message',
        id: entry.id,
        at: entry.timestamp,
        author,
        text: entry.text,
        taskId: task.id,
        tone: entry.kind,
        ...(entry.from === 'human' ? { to: engineerName(task.worker) } : {}),
      });
    }
    if (
      task.evidence?.exitCode === 0 &&
      task.revision &&
      (task.phase === 'review' || task.phase === 'integrating' || task.phase === 'done')
    ) {
      items.push({
        kind: 'pr',
        id: `pr-${task.id}-${task.attempt}`,
        at: task.evidence.finishedAt + 1,
        taskId: task.id,
      });
    }
  }
  for (const decision of run.decisions ?? []) {
    if (decision.source === 'planner') continue;
    const task = run.tasks.find((entry) => entry.id === decision.taskId);
    items.push({
      kind: 'message',
      id: decision.id,
      at: decision.timestamp,
      author:
        decision.source === 'human'
          ? { type: 'you' }
          : task?.worker !== undefined
            ? { type: 'worker', worker: task.worker }
            : { type: 'ci' },
      text: `${decision.title}${decision.rationale ? ` — ${decision.rationale}` : ''}`,
      taskId: decision.taskId,
      tone: 'decision',
      scale: decision.scale,
    });
  }
  for (const finding of run.findings) {
    if (finding.kind !== 'NOTE' || finding.taskId) continue;
    items.push({
      kind: 'message',
      id: finding.id,
      at: finding.timestamp,
      author: { type: 'you' },
      text: finding.text,
      tone: 'note',
      to: 'team',
    });
  }
  return items.sort((a, b) => a.at - b.at);
}

export function timeOf(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function elapsed(since: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
