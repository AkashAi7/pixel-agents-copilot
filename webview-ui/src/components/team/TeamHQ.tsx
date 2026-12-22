import './hq.css';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { FactoryMessage } from '../../../../shared/factory.js';
import { isBusyPhase, needsCreativeReview } from '../../../../shared/factory.js';
import { Drawer } from './Drawer.js';
import { Floor, type Seat } from './Floor.js';
import type { Command, ObservedAgent } from './model.js';
import { TeamContext, type TeamContextValue } from './teamContext.js';

interface Props {
  message: FactoryMessage | null;
  pending: boolean;
  command: Command;
  observed: ObservedAgent[];
  workerPalette: (worker: number) => { palette: number; hueShift: number };
  leadPalette: number;
  onNewAgent: () => void;
  onOpenSettings: () => void;
  onFocusAgent: (id: number) => void;
  onMessageAgent: (id: number, text: string) => void;
}

/** Team HQ: the pixel team at their desks, the ticket pipeline, and a drawer for whoever you pick. */
export function TeamHQ(props: Props) {
  const { message, pending, command } = props;
  const root = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  const [seat, setSeat] = useState<Seat | null>(null);
  const [ticket, setTicket] = useState<string | null>(null);

  useEffect(() => {
    if (narrow && (seat || ticket)) {
      root.current?.querySelector('.hq-drawer')?.scrollIntoView({ block: 'start' });
    }
  }, [narrow, seat, ticket]);

  useEffect(() => {
    command('state');
  }, [command]);

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < 760));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const state = message?.state;
  const run = state?.run ?? null;
  const tasks = run?.tasks ?? [];
  const merged = tasks.filter((task) => task.phase === 'done').length;
  const busy = tasks.some((task) => isBusyPhase(task.phase));
  const needsYou = tasks.filter(
    (task) =>
      task.phase === 'failed' ||
      (task.phase === 'review' &&
        (!run?.autoMerge || task.error || needsCreativeReview(task.role))),
  );

  const openTicket = useCallback((taskId: string) => {
    setSeat(null);
    setTicket(taskId);
  }, []);
  const messageTicket = useCallback(
    (taskId: string) => {
      openTicket(taskId);
      window.setTimeout(() => document.getElementById('hq-message')?.focus(), 0);
    },
    [openTicket],
  );

  const context = useMemo<TeamContextValue>(
    () => ({
      state,
      run,
      pending,
      command,
      workerPalette: props.workerPalette,
      leadPalette: props.leadPalette,
      openTicket,
      messageTicket,
    }),
    [
      state,
      run,
      pending,
      command,
      props.workerPalette,
      props.leadPalette,
      openTicket,
      messageTicket,
    ],
  );

  const status = state?.planning
    ? 'planning'
    : run
      ? run.status
      : state?.proposal
        ? 'plan ready'
        : 'idle';

  return (
    <TeamContext.Provider value={context}>
      <div ref={root} className="hq-root" data-narrow={narrow || undefined}>
        <header className="hq-header">
          <span className="hq-brand" aria-hidden>
            <span className="hq-brand-mark" />
            Team HQ
          </span>
          <span
            className="hq-state"
            data-status={message?.unavailable ? 'unavailable' : !message ? 'connecting' : status}
            aria-live="polite"
          >
            {message?.unavailable ? 'unavailable' : !message ? 'connecting' : status}
          </span>
          <h1 title={run?.goal ?? state?.proposal?.goal}>
            {run?.goal ??
              state?.proposal?.goal ??
              state?.planning?.goal ??
              (message?.unavailable
                ? 'Team chat and delivery unavailable'
                : !message
                  ? 'Connecting to the team…'
                  : 'Plan your next delivery')}
          </h1>
          {run && (
            <span className="hq-progress" aria-label={`${merged} of ${tasks.length} merged`}>
              <span className="hq-bar">
                <span style={{ width: `${(merged / Math.max(1, tasks.length)) * 100}%` }} />
              </span>
              {merged}/{tasks.length} merged
              {needsYou.length > 0 && (
                <button className="hq-link" onClick={() => openTicket(needsYou[0].id)}>
                  {needsYou.length} to review
                </button>
              )}
            </span>
          )}
          <span className="hq-controls">
            {run && run.status !== 'completed' && (
              <>
                {run.status === 'running' ? (
                  <button
                    type="button"
                    className="hq-btn"
                    disabled={pending}
                    onClick={() => command('pause')}
                  >
                    Pause
                  </button>
                ) : (
                  <button
                    type="button"
                    className="hq-btn hq-btn-primary"
                    disabled={pending}
                    onClick={() => command('start')}
                  >
                    Start
                  </button>
                )}
                {busy && (
                  <button
                    type="button"
                    className="hq-btn"
                    disabled={pending}
                    onClick={() => command('stop')}
                  >
                    Stop
                  </button>
                )}
                <label
                  className="hq-check"
                  title="Integrate verified tickets locally when checks pass"
                >
                  <input
                    type="checkbox"
                    checked={!!run.autoMerge}
                    onChange={(event) => command('autoMerge', { enabled: event.target.checked })}
                  />
                  Auto-merge
                </label>
              </>
            )}
            {run && !busy && run.status !== 'running' && (
              <button
                type="button"
                className="hq-btn hq-btn-ghost"
                disabled={pending}
                title="Keep all work and evidence; start a new goal"
                onClick={() => command('archive')}
              >
                {run.status === 'completed' ? 'New goal' : 'Archive'}
              </button>
            )}
            {run?.status === 'completed' && (
              <button
                type="button"
                className="hq-btn hq-btn-primary"
                disabled={pending}
                onClick={() => command('openResult')}
              >
                Open results
              </button>
            )}
            <span className="hq-divider" aria-hidden />
            <button
              type="button"
              className="hq-btn hq-btn-ghost"
              title="Launch a separate session. Set factory capacity under Engineers."
              onClick={props.onNewAgent}
            >
              + Agent
            </button>
            <button
              type="button"
              className="hq-btn hq-btn-ghost"
              aria-label="Settings"
              onClick={props.onOpenSettings}
            >
              ⚙
            </button>
          </span>
        </header>
        {message?.error && (
          <p role="alert" className="hq-alert">
            {message.error}
          </p>
        )}
        <div className="hq-body">
          <Floor
            state={state}
            managedDisabled={!message || !!message.unavailable}
            observed={props.observed}
            seat={seat}
            onSeat={(next) => {
              setTicket(null);
              setSeat(next);
            }}
            selectedTicket={ticket}
            onTicket={openTicket}
            workerPalette={props.workerPalette}
          />
          <Drawer
            unavailable={message?.unavailable}
            seat={seat}
            ticket={ticket}
            observed={props.observed}
            onClose={() => {
              setSeat(null);
              setTicket(null);
            }}
            onFocusAgent={props.onFocusAgent}
            onMessageAgent={props.onMessageAgent}
          />
        </div>
      </div>
    </TeamContext.Provider>
  );
}
