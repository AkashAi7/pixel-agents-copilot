import { useEffect, useMemo, useState } from 'react';

import type { FactoryMember, FactoryMessage, FactoryTask } from '../../../../shared/factory.js';
import {
  ENGINEER_MEMBERS,
  FACTORY_MEMBERS,
  isBusyPhase,
  MAX_ATTEMPTS,
} from '../../../../shared/factory.js';
import type { ObservedAgent } from '../../../../shared/liveAgents.js';
import type { Seat } from './Floor.js';
import { LiveView } from './LiveView.js';
import {
  buildTimeline,
  currentTicket,
  elapsed,
  engineerName,
  ENGINEERS,
  LEAD,
  type Message,
  statusOf,
  ticketKey,
  timeOf,
} from './model.js';
import { GoalForm, MessageBox, ProposalPanel, PullRequestCard, Thread } from './pieces.js';
import { useTeam } from './teamContext.js';

interface Props {
  unavailable?: FactoryMessage['unavailable'];
  seat: Seat | null;
  ticket: string | null;
  observed: ObservedAgent[];
  onClose: () => void;
  onFocusAgent: (id: number) => void;
  onCloseAgent: (id: number) => void;
  onMessageAgent: (id: number, text: string) => void;
}

/** Details for the selected person or ticket, or the decision whiteboard. */
export function Drawer({
  unavailable,
  seat,
  ticket,
  observed,
  onClose,
  onFocusAgent,
  onCloseAgent,
  onMessageAgent,
}: Props) {
  const { state, run, openTicket, command, pending } = useTeam();
  const messages = useMemo(
    () =>
      state ? buildTimeline(state).filter((item): item is Message => item.kind === 'message') : [],
    [state],
  );

  let title = 'Whiteboard';
  let body = <Whiteboard />;
  const intake = state && !unavailable && !run;
  const task = ticket ? run?.tasks.find((entry) => entry.id === ticket) : undefined;

  if ((!state || unavailable) && seat?.kind !== 'live') {
    title = unavailable ? 'Team setup' : 'Connecting';
    body = unavailable ? (
      <>
        <p role="status">{unavailable.reason}</p>
        {unavailable.recovery !== 'preview' && (
          <div className="hq-actions">
            {unavailable.recovery === 'trust' ? (
              <button className="hq-btn" disabled={pending} onClick={() => command('manageTrust')}>
                Manage Workspace Trust
              </button>
            ) : (
              <button className="hq-btn" disabled={pending} onClick={() => command('openFolder')}>
                Open Git folder…
              </button>
            )}
            <button className="hq-btn" disabled={pending} onClick={() => command('state')}>
              Try again
            </button>
          </div>
        )}
      </>
    ) : (
      <p role="status">Checking workspace…</p>
    );
  } else if (!run && !seat) {
    title = state?.planning ? 'Planning' : state?.proposal ? 'Review the plan' : 'New goal';
    body = <></>;
  } else if (task && run) {
    title = `${ticketKey(run, task.id)} · ${task.title}`;
    body = (
      <TicketView task={task} messages={messages.filter((message) => message.taskId === task.id)} />
    );
  } else if (seat?.kind === 'dev') {
    const who = ENGINEERS[seat.worker].name;
    const assigned = currentTicket(run, seat.worker);
    title = `${who} · ${assigned?.role || ENGINEERS[seat.worker].role}`;
    body = (
      <>
        <MemberChat key={seat.worker} member={ENGINEER_MEMBERS[seat.worker - 1]} />
        {assigned && run && (
          <button className="hq-btn" onClick={() => openTicket(assigned.id)}>
            {ticketKey(run, assigned.id)} · {assigned.title} · View or steer ticket
          </button>
        )}
      </>
    );
  } else if (seat?.kind === 'lead') {
    title = LEAD.name;
    body = (
      <>
        <MemberChat member="lead" />
        {run && <LeadView messages={messages} />}
      </>
    );
  } else if (seat?.kind === 'ci') {
    title = 'CI · checks & merges';
    body = (
      <>
        <MemberChat member="ci" />
        <Thread
          messages={messages.filter((message) => message.author.type === 'ci')}
          empty="No checks have run yet."
        />
      </>
    );
  } else if (seat?.kind === 'live') {
    const agent = observed.find((entry) => entry.id === seat.id);
    title = 'Session closed';
    body = <p className="hq-muted">This session is no longer open.</p>;
    if (agent) {
      title = agent.name === agent.kind ? agent.name : `${agent.name} · ${agent.kind}`;
      body = (
        <LiveView
          key={agent.id}
          agent={agent}
          onFocusAgent={onFocusAgent}
          onCloseAgent={onCloseAgent}
          onMessageAgent={onMessageAgent}
        />
      );
    }
  }

  return (
    <aside className="hq-drawer" aria-label="Details">
      <header className="hq-drawer-head">
        <h2 title={title}>{title}</h2>
        {(seat || ticket) && (
          <button
            type="button"
            className="hq-icon"
            aria-label="Back to whiteboard"
            onClick={onClose}
          >
            ×
          </button>
        )}
      </header>
      {intake && (
        <div className="hq-drawer-body" hidden={!!seat}>
          {/* Hidden rather than unmounted, so cancelling a plan keeps what was typed. */}
          {state.planning && <Planning />}
          {state.proposal && (
            <div hidden={!!state.planning}>
              <ProposalPanel key={state.proposal.createdAt} proposal={state.proposal} />
            </div>
          )}
          <div hidden={!!state.planning || !!state.proposal}>
            <GoalForm />
          </div>
          {state.directories && <WorkFolders />}
        </div>
      )}
      {(!intake || seat) && (
        <div className="hq-drawer-body" key={ticket ?? JSON.stringify(seat)}>
          {run && !task && !seat && run.status === 'completed' && (
            <section className="hq-delivery" aria-label="Delivery">
              <strong>Local delivery · {run.tasks.length} merged</strong>
              <span>Integration folder</span>
              <code>{run.worktree}</code>
              <span>Branch</span>
              <code>{run.branch}</code>
              {run.deliveryRevision && <code>{run.deliveryRevision}</code>}
              <div className="hq-actions">
                <button
                  className="hq-btn hq-btn-primary"
                  disabled={pending}
                  onClick={() => command('openDelivery')}
                >
                  Open folder in VS Code
                </button>
                <button className="hq-btn" onClick={() => command('worktree')}>
                  Reveal folder
                </button>
              </div>
              {run.deliveredTo ? (
                <strong>Delivered to {run.deliveredTo}</strong>
              ) : (
                run.sourceBranch &&
                run.deliveryRevision && (
                  <button className="hq-btn" disabled={pending} onClick={() => command('handoff')}>
                    Update local branch…
                  </button>
                )
              )}
              <span>Local only. Nothing pushed to your remote.</span>
            </section>
          )}
          {run && seat?.kind !== 'live' && (
            <RunInsights task={task} worker={seat?.kind === 'dev' ? seat.worker : undefined} />
          )}
          {state?.directories && seat?.kind !== 'live' && (
            <WorkFolders
              task={task ?? (seat?.kind === 'dev' ? currentTicket(run, seat.worker) : undefined)}
            />
          )}
          {run && seat?.kind !== 'live' && (
            <details className="hq-folders">
              <summary>MCP tools · {state?.workerTools?.length ?? 0} approved</summary>
              <p className="hq-muted">
                Run a VS Code tool and review its result before sharing with the team.
              </p>
              <div className="hq-actions">
                <button className="hq-btn" disabled={pending} onClick={() => command('runTool')}>
                  Run tool
                </button>
                <button
                  className="hq-btn"
                  disabled={pending}
                  onClick={() => command('workerTools')}
                >
                  Worker access
                </button>
              </div>
              <p className="hq-muted">
                Next worker attempts (Copilot CLI):{' '}
                {state?.workerTools?.join(', ') || 'No tools approved'}
              </p>
            </details>
          )}
          {body}
        </div>
      )}
    </aside>
  );
}

function RunInsights({ task, worker }: { task?: FactoryTask; worker?: number }) {
  const { run, command, openTicket } = useTeam();
  if (!run) return null;
  const events = (run.audit ?? []).filter((event) =>
    task ? event.taskId === task.id : !worker || event.worker === worker,
  );
  const sessions = events.filter((event) => event.action === 'worker session').length;
  const checks = events.filter((event) => event.exitCode !== undefined);
  return (
    <details className="hq-folders">
      <summary>
        Agent insights · {sessions} {sessions === 1 ? 'session' : 'sessions'} · {checks.length}{' '}
        {checks.length === 1 ? 'check' : 'checks'}
      </summary>
      <div className="hq-actions">
        <button className="hq-btn" onClick={() => command('audit')}>
          Open run audit
        </button>
        <button className="hq-btn" onClick={() => command('worktree', { location: 'storage' })}>
          Reveal logs &amp; archives
        </button>
      </div>
      <p className="hq-fine">
        Save the JSON snapshot from VS Code. Includes ticket conversations, paths and findings.
      </p>
      <ol className="hq-history" aria-label="Recent activity">
        {events
          .slice(-20)
          .reverse()
          .map((event, index) => (
            <li key={index}>
              <time title={new Date(event.at).toLocaleString()}>{timeOf(event.at)}</time>
              {event.taskId && (
                <button
                  className="hq-link"
                  onClick={() => event.taskId && openTicket(event.taskId)}
                >
                  {ticketKey(run, event.taskId)}
                </button>
              )}
              {event.worker && (
                <span>
                  {engineerName(event.worker)} · #{event.attempt}
                </span>
              )}
              <span>
                {event.action}
                {event.exitCode !== undefined ? ` · exit ${event.exitCode}` : ''}
              </span>
            </li>
          ))}
      </ol>
    </details>
  );
}

function MemberChat({ member }: { member: FactoryMember }) {
  const { state } = useTeam();
  const who = FACTORY_MEMBERS[member];
  const messages: Message[] = (state?.conversations?.[member] ?? []).map((entry) => ({
    id: entry.id,
    kind: 'message',
    at: entry.timestamp,
    text: entry.text,
    tone: entry.kind,
    author:
      entry.from === 'human'
        ? { type: 'you' }
        : entry.from === 'system' || member === 'ci'
          ? { type: 'ci' }
          : member === 'lead'
            ? { type: 'lead' }
            : { type: 'worker', worker: ENGINEER_MEMBERS.indexOf(member) + 1 },
  }));
  return (
    <>
      <Thread messages={messages} empty={`No direct messages with ${who} yet.`} />
      <MessageBox member={member} who={who} />
    </>
  );
}

function WorkFolders({ task }: { task?: FactoryTask }) {
  const { state, run, command } = useTeam();
  const directories = state?.directories;
  if (!directories) return null;
  return (
    <details className="hq-folders">
      <summary>Working folders</summary>
      <dl>
        <dt>Source repository</dt>
        <dd>
          <code>{directories.repository}</code>
        </dd>
        <dt>Factory storage (state, logs and retained work)</dt>
        <dd>
          <code>{directories.storage}</code>
          <button className="hq-link" onClick={() => command('worktree', { location: 'storage' })}>
            Reveal storage
          </button>
        </dd>
        {task?.worktree && (
          <>
            <dt>Ticket working directory · attempt {task.attempt}</dt>
            <dd>
              <code>{task.worktree}</code>
              <button className="hq-link" onClick={() => command('worktree', { taskId: task.id })}>
                Reveal ticket folder
              </button>
            </dd>
          </>
        )}
        {run && (
          <>
            <dt>Integration output · {run.branch}</dt>
            <dd>
              <code>{run.worktree}</code>
              {run.tasks.some((item) => item.phase === 'done') ? (
                <button className="hq-link" onClick={() => command('worktree')}>
                  Reveal integrated work
                </button>
              ) : (
                ' (created at first merge)'
              )}
            </dd>
          </>
        )}
      </dl>
    </details>
  );
}

function Planning() {
  const { state, command } = useTeam();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  if (!state?.planning) return null;
  return (
    <div className="hq-planning" aria-live="polite">
      <p className="hq-kicker">{LEAD.name} is reading the repo (read-only)</p>
      <h2>{state.planning.goal}</h2>
      <p className="hq-now">
        <span className="hq-pulse" aria-hidden />
        {state.planning.activity ?? 'Getting started…'} · {elapsed(state.planning.startedAt, now)}
      </p>
      <p className="hq-muted">Usually 1–2 minutes. You'll review the plan before anything runs.</p>
      <button type="button" className="hq-btn" onClick={() => command('cancelPlan')}>
        Cancel planning
      </button>
    </div>
  );
}

function TicketView({ task, messages }: { task: FactoryTask; messages: Message[] }) {
  const { run, state, pending, command } = useTeam();
  const [showBrief, setShowBrief] = useState(true);
  if (!run) return null;
  const busy = isBusyPhase(task.phase);
  const activity = state?.activity?.[task.id]?.text;
  const decisions = (run.decisions ?? []).filter((decision) => decision.taskId === task.id);
  return (
    <>
      <dl className="hq-fields">
        <dt>Status</dt>
        <dd>
          <span className="hq-pill" data-phase={task.phase}>
            {statusOf(task)}
          </span>
        </dd>
        <dt>Assignee</dt>
        <dd>{task.worker !== undefined ? engineerName(task.worker) : 'next free dev'}</dd>
        <dt>Specialist</dt>
        <dd>{task.role || 'Engineer'}</dd>
        {task.dependsOn.length > 0 && (
          <>
            <dt>After</dt>
            <dd>{task.dependsOn.map((id) => ticketKey(run, id)).join(', ')}</dd>
          </>
        )}
        {task.attempt > 0 && (
          <>
            <dt>Attempt</dt>
            <dd>
              {task.attempt} of {MAX_ATTEMPTS}
            </dd>
          </>
        )}
      </dl>
      {busy && (
        <p className="hq-now">
          <span className="hq-pulse" aria-hidden />
          {activity ?? `${statusOf(task)}…`}
        </p>
      )}
      {(task.detail || task.rationale) && (
        <section className="hq-brief">
          <button
            type="button"
            className="hq-disclosure"
            aria-expanded={showBrief}
            onClick={() => setShowBrief(!showBrief)}
          >
            Brief &amp; why
          </button>
          {showBrief && (
            <>
              {task.detail && <p>{task.detail}</p>}
              {task.rationale && <p className="hq-why">{task.rationale}</p>}
            </>
          )}
        </section>
      )}
      {task.revision && task.evidence?.exitCode === 0 && <PullRequestCard taskId={task.id} />}
      {task.phase === 'failed' && (
        <section className="hq-blocked">
          <p className="hq-error">{task.error}</p>
          <div className="hq-actions">
            <button
              type="button"
              className="hq-btn hq-btn-primary"
              disabled={pending}
              onClick={() => command('retry', { taskId: task.id })}
            >
              Try again
            </button>
            {task.evidence && (
              <button
                type="button"
                className="hq-btn hq-btn-ghost"
                onClick={() => command('log', { taskId: task.id })}
              >
                Check log
              </button>
            )}
          </div>
        </section>
      )}
      {decisions.length > 0 && (
        <ul className="hq-notes">
          {decisions.map((decision) => (
            <li key={decision.id} className="hq-note" data-scale={decision.scale}>
              <strong>{decision.title}</strong>
              <span>{decision.rationale}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="hq-kicker">Conversation</p>
      <Thread messages={messages} empty="Nothing said about this ticket yet." />
      <MessageBox taskId={task.id} who={engineerName(task.worker)} />
    </>
  );
}

function LeadView({ messages }: { messages: Message[] }) {
  const { run, pending, command, openTicket } = useTeam();
  const [note, setNote] = useState('');
  if (!run) return null;
  return (
    <>
      {run.summary && <p className="hq-muted">{run.summary}</p>}
      <ul className="hq-tickets">
        {run.tasks.map((task) => (
          <li key={task.id}>
            <button type="button" className="hq-ticket" onClick={() => openTicket(task.id)}>
              <span className="hq-key">{ticketKey(run, task.id)}</span>
              <span className="hq-grow">{task.title}</span>
              <span className="hq-pill" data-phase={task.phase}>
                {statusOf(task)}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <p className="hq-kicker">Team notes</p>
      <Thread
        messages={messages.filter((message) => message.tone === 'note')}
        empty="No notes shared yet."
      />
      <form
        className="hq-box"
        aria-label="Share a note with the team"
        onSubmit={(event) => {
          event.preventDefault();
          command('note', { text: note });
          setNote('');
        }}
      >
        <label htmlFor="hq-note" className="sr-only">
          Note for the team
        </label>
        <div className="hq-row">
          <textarea
            id="hq-note"
            rows={2}
            maxLength={2000}
            value={note}
            placeholder="Share context every dev gets on their next ticket…"
            onChange={(event) => setNote(event.target.value)}
          />
          <button
            type="submit"
            className="hq-btn hq-btn-primary"
            disabled={pending || !note.trim()}
          >
            Share
          </button>
        </div>
      </form>
    </>
  );
}

function AgenshBoard() {
  const { run, openTicket } = useTeam();
  if (!run?.agensh) return null;
  const active = run.tasks.filter((task) =>
    ['gathering', 'working', 'verifying'].includes(task.phase),
  );
  const notes = [...(run.peerNotes ?? [])].sort((a, b) => b.timestamp - a.timestamp);
  return (
    <section className="hq-agensh" aria-label="Local Agensh board">
      <p className="hq-kicker">
        Agensh · {active.length} active · {notes.length} notes
      </p>
      {active.map((task) => (
        <button key={task.id} className="hq-link" onClick={() => openTicket(task.id)}>
          {ticketKey(run, task.id)} · {engineerName(task.worker)} · {task.title}
        </button>
      ))}
      {!notes.length && <p className="hq-muted">No peer notes yet.</p>}
      <ul className="hq-notes" aria-live="polite">
        {notes.slice(0, 6).map((note) => {
          const task = run.tasks[note.ticket - 1];
          return (
            <li className="hq-note" key={`${note.ticket}-${note.attempt}-${note.timestamp}`}>
              <small>
                {task && (
                  <button className="hq-link" onClick={() => openTicket(task.id)}>
                    PIX-{note.ticket}
                  </button>
                )}
                {' · '}
                {note.kind === 'SUGGESTION' ? 'Suggestion' : 'Observation'} ·{' '}
                {timeOf(note.timestamp)}
              </small>
              <span>{note.text}</span>
            </li>
          );
        })}
      </ul>
      {notes.length > 6 && (
        <p className="hq-muted">Showing the latest six. Open run audit for all notes.</p>
      )}
    </section>
  );
}

function Whiteboard() {
  const { run, command, openTicket } = useTeam();
  const [title, setTitle] = useState('');
  const [rationale, setRationale] = useState('');
  const [adding, setAdding] = useState(false);
  const decisions = [...(run?.decisions ?? [])].reverse();
  return (
    <div className="hq-whiteboard">
      <AgenshBoard />
      <p className="hq-muted">
        Select a team member for a direct conversation, or a ticket to review its files and checks.
      </p>
      <div className="hq-row">
        <p className="hq-kicker hq-grow">
          Decisions {decisions.length ? `· ${decisions.length}` : ''}
        </p>
        {run && (
          <button type="button" className="hq-link" onClick={() => setAdding(!adding)}>
            {adding ? 'Cancel' : '+ Record'}
          </button>
        )}
      </div>
      {adding && (
        <form
          className="hq-box"
          onSubmit={(event) => {
            event.preventDefault();
            command('decide', { decision: { title, rationale, scale: 'major', alternatives: '' } });
            setTitle('');
            setRationale('');
            setAdding(false);
          }}
        >
          <input
            aria-label="Decision"
            required
            placeholder="Decision"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
          <textarea
            aria-label="Rationale"
            rows={2}
            placeholder="Why"
            value={rationale}
            onChange={(event) => setRationale(event.target.value)}
          />
          <button type="submit" className="hq-btn hq-btn-primary">
            Record decision
          </button>
        </form>
      )}
      {decisions.length === 0 && <p className="hq-muted hq-empty">No decisions yet.</p>}
      <ul className="hq-notes">
        {decisions.map((decision) => {
          const task = run?.tasks.find((entry) => entry.id === decision.taskId);
          const who =
            decision.source === 'planner'
              ? LEAD.name
              : decision.source === 'human'
                ? 'You'
                : engineerName(task?.worker);
          return (
            <li key={decision.id} className="hq-note" data-scale={decision.scale}>
              <strong>{decision.title}</strong>
              {decision.rationale && <span>{decision.rationale}</span>}
              {decision.alternatives && <em>Considered: {decision.alternatives}</em>}
              <small>
                {decision.scale} · {who} · {timeOf(decision.timestamp)}
                {task && run && (
                  <>
                    {' · '}
                    <button type="button" className="hq-link" onClick={() => openTicket(task.id)}>
                      {ticketKey(run, task.id)}
                    </button>
                  </>
                )}
              </small>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
