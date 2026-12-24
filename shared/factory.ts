export const ENGINEER_MEMBERS = [
  'devA',
  'devB',
  'devC',
  'devD',
  'devE',
  'devF',
  'devG',
  'devH',
] as const;
export const DEFAULT_ENGINEERS = 2;

export function engineerCount(value: unknown): number {
  if (value === undefined) return DEFAULT_ENGINEERS;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > ENGINEER_MEMBERS.length
  )
    throw new Error(`Choose between 1 and ${ENGINEER_MEMBERS.length} engineers.`);
  return value;
}
export const FACTORY_PHASES = [
  'queued',
  'gathering',
  'working',
  'verifying',
  'review',
  'integrating',
  'done',
  'failed',
] as const;
export type FactoryPhase = (typeof FACTORY_PHASES)[number];

export const FACTORY_MEMBERS = {
  lead: 'Tech Lead',
  devA: 'Dev A',
  devB: 'Dev B',
  devC: 'Dev C',
  devD: 'Dev D',
  devE: 'Dev E',
  devF: 'Dev F',
  devG: 'Dev G',
  devH: 'Dev H',
  ci: 'CI',
} as const;
export type FactoryMember = keyof typeof FACTORY_MEMBERS;

export function isFactoryMember(value: unknown): value is FactoryMember {
  return typeof value === 'string' && Object.hasOwn(FACTORY_MEMBERS, value);
}

export type DecisionScale = 'major' | 'medium';

export const SPECIALISTS = {
  Engineer:
    'Implement the smallest maintainable change. Follow existing conventions and explain how to verify it.',
  Designer:
    'Deliver usable UI or original visual assets, not just a design brief. Cover keyboard navigation, contrast, responsive layouts, empty and failure states. Give concrete preview steps.',
  'QA engineer':
    'Add executable regression coverage for acceptance criteria and edge cases. Explain what should fail before the fix. Do not weaken or skip existing checks.',
  'Demo producer':
    'Create factory-demo.cjs at the repository root using the project’s Playwright installation. Capture the actual local app with assertions, clear chapters and synthetic data. Save a short WebM as demo.webm at the root, close all processes and exit nonzero on failed assertions. Never use real accounts, external services or simulated successes. The host requests approval before running node factory-demo.cjs.',
  'Technical writer':
    'Deliver user-facing documentation with a runnable example, prerequisites, expected output, and recovery steps. Verify claims against the source.',
} as const;

export function specialistBrief(role?: string): string {
  return role && Object.hasOwn(SPECIALISTS, role)
    ? SPECIALISTS[role as keyof typeof SPECIALISTS]
    : SPECIALISTS.Engineer;
}

export function needsCreativeReview(role?: string): boolean {
  return role === 'Designer' || role === 'Demo producer';
}

/** Tickets that cannot continue until a person reviews, merges or retries them. */
export function ticketsForYou(run: FactoryRun | null | undefined): FactoryTask[] {
  return (run?.tasks ?? []).filter(
    (task) =>
      task.phase === 'failed' ||
      (task.phase === 'review' &&
        (!run?.autoMerge || !!task.error || needsCreativeReview(task.role))),
  );
}

/** Planner-supplied context for one task. `dependsOn` holds indexes of earlier tasks. */
export interface FactoryTaskPlan {
  detail: string;
  role: string;
  rationale: string;
  dependsOn: number[];
}

export interface FactoryDecisionDraft {
  title: string;
  rationale: string;
  alternatives: string;
  scale: DecisionScale;
}

export interface FactoryDecision extends FactoryDecisionDraft {
  id: string;
  source: 'planner' | 'worker' | 'human';
  taskId?: string;
  timestamp: number;
}

export interface FactoryDraft {
  agensh?: boolean;
  goal: string;
  tasks: string[];
  sequential: boolean;
  autoMerge?: boolean;
  setupCommand: string;
  verifyCommand: string;
  summary?: string;
  plan?: FactoryTaskPlan[];
  decisions?: FactoryDecisionDraft[];
}

/** A plan produced by the read-only planner, awaiting human review before it becomes a run. */
export interface FactoryProposal {
  goal: string;
  summary: string;
  setupCommand: string;
  verifyCommand: string;
  tasks: Array<FactoryTaskPlan & { title: string }>;
  decisions: FactoryDecisionDraft[];
  createdAt: number;
}

export interface FactoryThreadEntry {
  id: string;
  from: 'human' | 'agent' | 'system';
  kind: 'ask' | 'answer' | 'steer' | 'summary' | 'status';
  text: string;
  timestamp: number;
  /** Steering is delivered at the next attempt boundary. */
  delivered?: boolean;
  /** Worker slot that produced or received this entry, when known. */
  worker?: number;
}

export interface FactoryChanges {
  files: string[];
  insertions: number;
  deletions: number;
}

/** Attempts allowed per task before automatic rework stops and the task fails. */
export const MAX_ATTEMPTS = 3;

export interface FactoryEvidence {
  command: string;
  exitCode: number;
  revision: string;
  log: string;
  finishedAt: number;
}

export interface FactoryTask {
  id: string;
  title: string;
  dependsOn: string[];
  phase: FactoryPhase;
  attempt: number;
  worker?: number;
  branch?: string;
  worktree?: string;
  revision?: string;
  error?: string;
  evidence?: FactoryEvidence;
  integrationEvidence?: FactoryEvidence;
  startedAt?: number;
  finishedAt?: number;
  detail?: string;
  role?: string;
  rationale?: string;
  thread?: FactoryThreadEntry[];
  /** Diff of the verified revision against the base it was built on. */
  changes?: FactoryChanges;
}

export interface FactoryFinding {
  id: string;
  taskId: string;
  kind: 'FACT' | 'FAIL' | 'NOTE';
  text: string;
  timestamp: number;
}

export interface PeerNote {
  ticket: number;
  attempt: number;
  kind: 'OBSERVED' | 'SUGGESTION';
  text: string;
  timestamp: number;
}

export interface FactoryEvent {
  at: number;
  action: string;
  taskId?: string;
  worker?: number;
  attempt?: number;
  revision?: string;
  log?: string;
  exitCode?: number;
  tools?: string[];
}

export interface FactoryRun {
  agensh?: boolean;
  peerNotes?: PeerNote[];
  sourceBranch?: string;
  deliveredTo?: string;
  deliveryRevision?: string;
  engineerCount?: number;
  audit?: FactoryEvent[];
  id: string;
  goal: string;
  setupCommand: string;
  verifyCommand: string;
  status: 'paused' | 'running' | 'completed';
  branch: string;
  worktree: string;
  baseRevision: string;
  createdAt: number;
  tasks: FactoryTask[];
  findings: FactoryFinding[];
  summary?: string;
  decisions?: FactoryDecision[];
  /** Merge verified work automatically instead of waiting for approval. */
  autoMerge?: boolean;
}

export const WORKSTREAMS = ['Jira', 'GitHub Projects', 'Azure DevOps'] as const;
export type Workstream = (typeof WORKSTREAMS)[number];

export function workstreamUrl(provider: Workstream, value: string): string {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  const host = url?.hostname;
  const matches =
    host &&
    (provider === 'Jira'
      ? host.endsWith('.atlassian.net')
      : provider === 'GitHub Projects'
        ? host === 'github.com'
        : host === 'dev.azure.com' || host.endsWith('.visualstudio.com'));
  if (
    !url ||
    !matches ||
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    url.pathname === '/'
  ) {
    throw new Error(`Enter an HTTPS ${provider} board, project or ticket URL without credentials.`);
  }
  return url.href;
}

export interface FactoryState {
  engineerCount?: number;
  linkedWorkstreams?: Workstream[];
  version: 1;
  run: FactoryRun | null;
  workerTools?: string[];
  directories?: { repository: string; storage: string };
  /** Commands recognised from the repository's own project files. */
  suggested?: { setupCommand: string; verifyCommand: string };
  conversations?: Partial<Record<FactoryMember, FactoryThreadEntry[]>>;
  planning?: { goal: string; startedAt: number; activity?: string } | null;
  proposal?: FactoryProposal | null;
  /** Task or member ids with a question currently being answered. */
  asking?: string[];
  /** Latest live tool activity per busy task (not persisted). */
  activity?: Record<string, { text: string; timestamp: number }>;
}

/**
 * Interprets one line of `copilot --output-format json` (JSONL). Returns the assistant's raw
 * reply text or a short description of a tool the agent started.
 */
export function readCopilotEvent(
  line: string,
): { kind: 'message' | 'tool' | 'session'; text: string } | null {
  let event: unknown;
  try {
    event = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(event) || !isRecord(event.data)) return null;
  const data = event.data;
  if (event.type === 'session.start' && typeof data.sessionId === 'string')
    return { kind: 'session', text: data.sessionId };
  if (event.type === 'assistant.message' && typeof data.content === 'string' && data.content.trim())
    return { kind: 'message', text: data.content };
  if (event.type === 'tool.execution_start') {
    const title =
      typeof data.toolTitle === 'string' ? data.toolTitle : String(data.toolName ?? 'tool');
    const args = isRecord(data.arguments) ? data.arguments : {};
    const target = typeof args.path === 'string' ? args.path.split(/[\\/]/).pop() : undefined;
    return { kind: 'tool', text: target ? `${title}: ${target}` : title };
  }
  return null;
}

export interface FactoryMessage {
  type: 'factoryState';
  state: FactoryState;
  error?: string;
  unavailable?: { reason: string; recovery: 'workspace' | 'trust' | 'preview' };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseFactoryDraft(value: unknown): FactoryDraft {
  if (
    !isRecord(value) ||
    typeof value.goal !== 'string' ||
    !value.goal.trim() ||
    value.goal.length > 4000 ||
    !Array.isArray(value.tasks) ||
    value.tasks.length < 1 ||
    value.tasks.length > 20 ||
    !value.tasks.every(
      (task): task is string =>
        typeof task === 'string' && task.trim().length > 0 && task.length <= 4000,
    ) ||
    typeof value.sequential !== 'boolean' ||
    typeof value.setupCommand !== 'string' ||
    value.setupCommand.length > 2000 ||
    typeof value.verifyCommand !== 'string' ||
    !value.verifyCommand.trim() ||
    value.verifyCommand.length > 2000
  ) {
    throw new Error('Provide a goal, 1-20 nonempty tasks, and a verification command.');
  }
  return {
    goal: value.goal.trim(),
    tasks: value.tasks.map((task) => task.trim()),
    sequential: value.sequential,
    setupCommand: value.setupCommand.trim(),
    verifyCommand: value.verifyCommand.trim(),
    ...(value.agensh === true ? { agensh: true } : {}),
    ...(value.autoMerge === true ? { autoMerge: true } : {}),
    ...(typeof value.summary === 'string' && value.summary.trim()
      ? { summary: value.summary.trim().slice(0, 4000) }
      : {}),
    ...(value.plan === undefined ? {} : { plan: parsePlan(value.plan, value.tasks.length) }),
    ...(value.decisions === undefined ? {} : { decisions: parseDecisions(value.decisions) }),
  };
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function parsePlan(value: unknown, count: number): FactoryTaskPlan[] {
  if (!Array.isArray(value) || value.length !== count) {
    throw new Error('The plan must describe every task.');
  }
  return value.map((entry: unknown, index) => planEntry(entry, index, false));
}

function planEntry(entry: unknown, index: number, lenient: boolean): FactoryTaskPlan {
  if (!isRecord(entry)) throw new Error('Malformed plan entry.');
  const isEarlier = (dependency: unknown): dependency is number =>
    Number.isSafeInteger(dependency) && Number(dependency) >= 0 && Number(dependency) < index;
  let dependsOn = Array.isArray(entry.dependsOn) ? entry.dependsOn : [];
  if (lenient) dependsOn = dependsOn.filter(isEarlier);
  else if (!dependsOn.every(isEarlier)) {
    throw new Error(`Task ${index + 1} may only depend on earlier tasks.`);
  }
  return {
    detail: text(entry.detail, 4000),
    role: text(entry.role, 80),
    rationale: text(entry.rationale, 2000),
    dependsOn: [...new Set(dependsOn as number[])],
  };
}

export function parseDecisions(value: unknown): FactoryDecisionDraft[] {
  if (!Array.isArray(value)) throw new Error('Decisions must be a list.');
  return value
    .filter(isRecord)
    .map((entry) => ({
      title: text(entry.title, 200),
      rationale: text(entry.rationale, 2000),
      alternatives: text(entry.alternatives, 2000),
      scale: (entry.scale === 'major' ? 'major' : 'medium') as DecisionScale,
    }))
    .filter((entry) => entry.title.length > 0)
    .slice(0, 30);
}

/**
 * Extracts the planner's JSON object from its reply. Replies may include surrounding prose,
 * raw line breaks inside strings, or unescaped Windows path separators; these are repaired.
 */
export function parsePlannerOutput(
  output: string,
  base: Pick<FactoryProposal, 'goal' | 'setupCommand' | 'verifyCommand'>,
): FactoryProposal {
  const start = output.indexOf('{');
  const end = output.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('The planner did not return a JSON plan.');
  const raw = output.slice(start, end + 1);
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    try {
      value = JSON.parse(raw.replace(/\r?\n/g, ' ').replace(/\\(?!["\\/bfnrtu])/g, '\\\\'));
    } catch {
      throw new Error('The planner returned malformed JSON. Try planning again.');
    }
  }
  if (!isRecord(value) || !Array.isArray(value.tasks) || value.tasks.length === 0) {
    throw new Error('The planner returned no tasks.');
  }
  const entries = value.tasks.filter(isRecord).slice(0, 20);
  const tasks = entries.map((entry, index) => ({
    title: text(entry.title, 300),
    ...planEntry(entry, index, true),
  }));
  if (tasks.some((task) => !task.title)) throw new Error('The planner returned an untitled task.');
  return {
    ...base,
    summary: text(value.summary, 4000),
    tasks,
    decisions: parseDecisions(Array.isArray(value.decisions) ? value.decisions : []),
    createdAt: Date.now(),
  };
}

const DECISION_LINE = /^\s*[-*]?\s*DECISION\s*\(?\s*(major|medium)\s*\)?\s*:\s*(.+)$/i;

/** Splits a worker summary into prose and `DECISION <scale>: title | rationale | alternatives` lines. */
export function extractDecisions(summary: string): {
  text: string;
  decisions: FactoryDecisionDraft[];
} {
  const decisions: FactoryDecisionDraft[] = [];
  const kept: string[] = [];
  for (const line of summary.split(/\r?\n/)) {
    const match = DECISION_LINE.exec(line);
    if (!match) {
      kept.push(line);
      continue;
    }
    const [title = '', rationale = '', alternatives = ''] = match[2]
      .split('|')
      .map((part) => part.trim());
    if (title)
      decisions.push({
        title: title.slice(0, 200),
        rationale: rationale.slice(0, 2000),
        alternatives: alternatives.slice(0, 2000),
        scale: match[1].toLowerCase() === 'major' ? 'major' : 'medium',
      });
  }
  return { text: kept.join('\n').trim(), decisions: decisions.slice(0, 10) };
}

export function isBusyPhase(phase: FactoryPhase): boolean {
  return (
    phase === 'gathering' || phase === 'working' || phase === 'verifying' || phase === 'integrating'
  );
}

export function canClaim(task: FactoryTask, tasks: FactoryTask[]): boolean {
  return (
    task.phase === 'queued' &&
    task.dependsOn.every((id) =>
      tasks.some((dependency) => dependency.id === id && dependency.phase === 'done'),
    )
  );
}
