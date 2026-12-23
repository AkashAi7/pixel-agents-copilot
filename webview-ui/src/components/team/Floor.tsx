import type { ReactNode } from 'react';

import type { FactoryRun, FactoryState, FactoryTask } from '../../../../shared/factory.js';
import { ENGINEER_MEMBERS, engineerCount, WORKSTREAMS } from '../../../../shared/factory.js';
import {
  type DeskState,
  elapsedSince,
  liveStatus,
  type ObservedAgent,
} from '../../../../shared/liveAgents.js';
import { useNow } from '../../hooks/useNow.js';
import { Face } from './Face.js';
import {
  type Author,
  currentTicket,
  ENGINEERS,
  LEAD,
  stageOf,
  STAGES,
  statusOf,
  ticketKey,
  workerPalette,
} from './model.js';
import { PixelAvatar } from './PixelAvatar.js';
import { useTeam } from './teamContext.js';

export type Seat =
  | { kind: 'lead' }
  | { kind: 'dev'; worker: number }
  | { kind: 'ci' }
  | { kind: 'live'; id: number };

interface DeskProps {
  avatar: ReactNode;
  name: string;
  role: string;
  bubble: string;
  state: DeskState;
  ticket?: string;
  selected: boolean;
  onClick: () => void;
  live?: boolean;
  disabled?: boolean;
}

function Desk({
  avatar,
  name,
  role,
  bubble,
  state,
  ticket,
  selected,
  onClick,
  live = false,
  disabled,
}: DeskProps) {
  return (
    <li
      className={`hq-desk${live ? ' hq-desk-live' : ''}`}
      data-state={state}
      aria-current={selected || undefined}
    >
      <button
        type="button"
        className="hq-desk-hit"
        onClick={onClick}
        disabled={disabled}
        aria-label={`${name}: ${bubble}`}
      >
        <span className="hq-sprite" aria-hidden>
          {avatar}
        </span>
        <span className="hq-plate">
          <span className="hq-lamp" aria-hidden />
          <strong>{name}</strong>
          {ticket && <span className="hq-key">{ticket}</span>}
        </span>
        <span className="hq-role">{role}</span>
        <span className="hq-bubble" title={bubble}>
          {bubble}
        </span>
      </button>
    </li>
  );
}

interface FloorProps {
  state: FactoryState | undefined;
  managedDisabled: boolean;
  observed: ObservedAgent[];
  seat: Seat | null;
  onSeat: (seat: Seat | null) => void;
  selectedTicket: string | null;
  onTicket: (taskId: string) => void;
}

function clip(text: string, max = 70): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function lastWords(task: FactoryTask | undefined): string | undefined {
  const entry = [...(task?.thread ?? [])].reverse().find((item) => item.from === 'agent');
  return entry ? clip(entry.text) : undefined;
}

function devDesk(run: FactoryRun | null, state: FactoryState | undefined, worker: number) {
  const task = currentTicket(run, worker);
  if (!run || !task) {
    const finished =
      run?.status === 'completed' && run.tasks.some((entry) => entry.worker === worker);
    return {
      bubble: finished ? 'Work merged' : 'Available',
      state: (finished ? 'done' : 'idle') as DeskState,
    };
  }
  const activity = state?.activity?.[task.id]?.text;
  switch (task.phase) {
    case 'gathering':
      return { bubble: 'Setting up a fresh worktree…', state: 'busy' as DeskState, task };
    case 'working':
      return { bubble: activity ? `${activity}…` : 'Coding…', state: 'busy' as DeskState, task };
    case 'verifying':
      return { bubble: `Waiting on \`${run.verifyCommand}\`…`, state: 'checks' as DeskState, task };
    case 'integrating':
      return { bubble: 'Integrating locally…', state: 'checks' as DeskState, task };
    case 'review':
      return {
        bubble: task.error ? 'My merge is blocked — can you look?' : 'Ready for local review',
        state: 'needs' as DeskState,
        task,
      };
    case 'failed':
      return { bubble: 'I’m stuck — out of attempts', state: 'needs' as DeskState, task };
    default:
      return { bubble: lastWords(task) ?? statusOf(task), state: 'idle' as DeskState, task };
  }
}

function Workstreams() {
  const { state, command, pending } = useTeam();
  return (
    <nav className="hq-streams" aria-label="Workstreams">
      <span className="hq-kicker">Workstreams</span>
      {WORKSTREAMS.map((provider) => {
        const linked = state?.linkedWorkstreams?.includes(provider);
        const edit = () => command('editWorkstream', { provider });
        return (
          <span key={provider} className="hq-stream" data-linked={linked || undefined}>
            <button
              disabled={pending}
              aria-label={`${linked ? 'Open' : 'Link'} ${provider}`}
              onClick={linked ? () => command('openWorkstream', { provider }) : edit}
            >
              {provider} <span aria-hidden>{linked ? '↗' : '+'}</span>
            </button>
            {linked && (
              <button
                disabled={pending}
                aria-label={`Edit ${provider} link`}
                title="Edit or remove link"
                onClick={edit}
              >
                …
              </button>
            )}
          </span>
        );
      })}
    </nav>
  );
}

/** Live sessions first, then the delivery team and its ticket pipeline. */
export function Floor({
  state,
  managedDisabled,
  observed,
  seat,
  onSeat,
  selectedTicket,
  onTicket,
}: FloorProps) {
  const run = state?.run ?? null;
  const { command, pending } = useTeam();
  const now = useNow();
  const count = engineerCount(run?.engineerCount ?? state?.engineerCount);
  const tasks = run?.tasks ?? [];
  const merged = tasks.filter((task) => task.phase === 'done').length;
  const is = (candidate: Seat) => JSON.stringify(candidate) === JSON.stringify(seat);

  const lead = state?.planning
    ? {
        bubble: state.planning.activity
          ? `Reading the repo · ${state.planning.activity}`
          : 'Reading the repo…',
        state: 'busy' as DeskState,
      }
    : state?.proposal
      ? { bubble: 'Plan is ready — please review it', state: 'needs' as DeskState }
      : run
        ? run.status === 'completed'
          ? {
              bubble: `Shipped! ${merged}/${tasks.length} tickets merged`,
              state: 'done' as DeskState,
            }
          : {
              bubble: `${merged}/${tasks.length} merged — tracking the team`,
              state: 'idle' as DeskState,
            }
        : { bubble: 'What should we build next?', state: 'idle' as DeskState };

  const checking = tasks.find((task) => task.phase === 'verifying' || task.phase === 'integrating');
  const ci = checking
    ? {
        bubble:
          checking.phase === 'integrating'
            ? `Merging ${ticketKey(run!, checking.id)} and re-running checks…`
            : `Running \`${run!.verifyCommand}\` on ${ticketKey(run!, checking.id)}…`,
        state: 'checks' as DeskState,
        ticket: ticketKey(run!, checking.id),
      }
    : {
        bubble: run
          ? merged
            ? `Integration checks passed · ${merged} merged`
            : 'Waiting for changes'
          : 'Idle',
        state: (merged ? 'done' : 'idle') as DeskState,
      };

  return (
    <div className="hq-floor">
      <section className="hq-section" aria-label="Live sessions">
        <h2 className="hq-kicker">Live sessions{observed.length > 0 && ` · ${observed.length}`}</h2>
        {observed.length === 0 ? (
          <p className="hq-muted">
            None yet. Copilot and Claude Code sessions in this workspace appear here on their own,
            or choose + Agent to start one.
          </p>
        ) : (
          <ul className="hq-desks" aria-label="Live sessions">
            {observed.map((agent) => {
              const { text, state: activity } = liveStatus(agent);
              return (
                <Desk
                  key={agent.id}
                  live
                  avatar={
                    <PixelAvatar
                      palette={agent.palette}
                      busy={activity === 'busy'}
                      scale={2}
                      label={agent.name}
                    />
                  }
                  name={agent.name}
                  role={[agent.kind, activity !== 'idle' && elapsedSince(agent.since, now)]
                    .filter(Boolean)
                    .join(' · ')}
                  bubble={clip(text)}
                  state={activity}
                  selected={is({ kind: 'live', id: agent.id })}
                  onClick={() => onSeat({ kind: 'live', id: agent.id })}
                />
              );
            })}
          </ul>
        )}
      </section>
      <div className="hq-roster">
        <h2 className="hq-kicker">Delivery team · {count + 2}</h2>
        {!managedDisabled && !run && !state?.proposal && !state?.planning && (
          <label>
            Engineers
            <select
              aria-label="Concurrent engineers"
              disabled={pending}
              value={count}
              onChange={(event) => {
                const next = Number(event.target.value);
                if (seat?.kind === 'dev' && seat.worker > next) onSeat(null);
                command('teamSize', { count: next });
              }}
            >
              {ENGINEER_MEMBERS.map((name, index) => (
                <option key={name}>{index + 1}</option>
              ))}
            </select>
          </label>
        )}
        <span className="hq-fine">
          {managedDisabled ? 'Needs a trusted Git repository' : 'Plans, builds and checks tickets'}
        </span>
      </div>
      <ul className="hq-desks" aria-label="Delivery team">
        <Desk
          disabled={managedDisabled}
          avatar={<Face author={{ type: 'lead' }} busy={!!state?.planning} scale={2} />}
          name={LEAD.name}
          role={LEAD.role}
          {...lead}
          selected={is({ kind: 'lead' })}
          onClick={() => onSeat({ kind: 'lead' })}
        />
        {ENGINEER_MEMBERS.slice(0, count).map((_, index) => {
          const worker = index + 1;
          const desk = devDesk(run, state, worker);
          return (
            <Desk
              disabled={managedDisabled}
              key={worker}
              avatar={
                <PixelAvatar
                  palette={workerPalette(worker)}
                  busy={desk.state === 'busy'}
                  scale={2}
                  label={ENGINEERS[worker].name}
                />
              }
              name={ENGINEERS[worker].name}
              role={desk.task?.role || ENGINEERS[worker].role}
              bubble={desk.bubble}
              state={desk.state}
              ticket={desk.task && run ? ticketKey(run, desk.task.id) : undefined}
              selected={is({ kind: 'dev', worker })}
              onClick={() => onSeat({ kind: 'dev', worker })}
            />
          );
        })}
        <Desk
          disabled={managedDisabled}
          avatar={<Face author={{ type: 'ci' } as Author} scale={2} />}
          name="CI"
          role="runs checks & merges"
          {...ci}
          selected={is({ kind: 'ci' })}
          onClick={() => onSeat({ kind: 'ci' })}
        />
      </ul>
      {run && (
        <h2 className="hq-kicker">
          Delivery pipeline · {tasks.length} {tasks.length === 1 ? 'ticket' : 'tickets'}
        </h2>
      )}
      {run && (
        <ol className="hq-pipeline" aria-label="Pipeline">
          {STAGES.map((stage) => {
            const inStage = tasks.filter((task) => stageOf(task.phase) === stage.id);
            return (
              <li key={stage.id} data-stage={stage.id} aria-label={stage.label}>
                <span className="hq-stage">
                  {stage.label} <em>{inStage.length}</em>
                </span>
                <span className="hq-chips">
                  {inStage.map((task) => (
                    <button
                      key={task.id}
                      type="button"
                      className="hq-chip"
                      data-phase={task.phase}
                      aria-current={selectedTicket === task.id || undefined}
                      title={`${ticketKey(run, task.id)} · ${task.title} · ${statusOf(task)}`}
                      onClick={() => onTicket(task.id)}
                    >
                      <span className="hq-chip-key">{ticketKey(run, task.id)}</span>
                      <span className="hq-chip-title">{task.title}</span>
                    </button>
                  ))}
                </span>
              </li>
            );
          })}
        </ol>
      )}
      {!managedDisabled && <Workstreams />}
    </div>
  );
}
