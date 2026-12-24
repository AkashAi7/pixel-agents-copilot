import { useEffect, useRef, useState } from 'react';

import type { FactoryMember, FactoryProposal } from '../../../../shared/factory.js';
import { needsCreativeReview, specialistBrief, SPECIALISTS } from '../../../../shared/factory.js';
import { Face } from './Face.js';
import { engineerName, LEAD, type Message, ticketKey, timeOf } from './model.js';
import { authorName, useTeam } from './teamContext.js';

export function PullRequestCard({ taskId }: { taskId: string }) {
  const { run, pending, command } = useTeam();
  const [changes, setChanges] = useState<string | null>(null);
  const task = run?.tasks.find((entry) => entry.id === taskId);
  if (!run || !task) return null;
  const merged = task.phase === 'done';
  const merging = task.phase === 'integrating';
  const files = task.changes?.files ?? [];
  return (
    <div className="hq-pr" data-state={merged ? 'merged' : merging ? 'merging' : 'open'}>
      <p className="hq-pr-head">
        <strong>Local merge review</strong>
        <span className="hq-pill" data-phase={task.phase}>
          {merged ? 'Merged' : merging ? 'Merging…' : task.error ? 'Merge blocked' : 'Open'}
        </span>
      </p>
      <p className="hq-pr-stats">
        <span className="hq-ok">✓ checks passed</span>
        {task.changes && (
          <span>
            {files.length} file{files.length === 1 ? '' : 's'}{' '}
            <span className="hq-add">+{task.changes.insertions}</span>{' '}
            <span className="hq-del">−{task.changes.deletions}</span>
          </span>
        )}
        <span>by {engineerName(task.worker)}</span>
      </p>
      {files.length > 0 && (
        <ul className="hq-files">
          {files.slice(0, 8).map((file) => (
            <li key={file}>
              <code>{file}</code>
            </li>
          ))}
          {files.length > 8 && <li className="hq-muted">+{files.length - 8} more</li>}
        </ul>
      )}
      {task.error && <p className="hq-error">{task.error}</p>}
      {needsCreativeReview(task.role) && task.phase === 'review' && (
        <p>Creative review required. Inspect the output before merging.</p>
      )}
      <div className="hq-actions">
        {task.phase === 'review' && !task.error && (
          <button
            type="button"
            className="hq-btn hq-btn-primary"
            disabled={pending}
            onClick={() => command('integrate', { taskId: task.id })}
          >
            Merge
          </button>
        )}
        {task.phase === 'review' && task.error && (
          <button
            type="button"
            className="hq-btn"
            disabled={pending}
            onClick={() => command('retry', { taskId: task.id })}
          >
            Send back for rework
          </button>
        )}
        {task.phase === 'review' && !task.error && (
          <button
            type="button"
            className="hq-btn"
            aria-expanded={changes !== null}
            onClick={() => setChanges(changes === null ? '' : null)}
          >
            Request changes
          </button>
        )}
        {task.role === 'Demo producer' && (
          <button
            type="button"
            className="hq-btn"
            onClick={() => command('previewDemo', { taskId: task.id })}
          >
            Open video
          </button>
        )}
        <button
          type="button"
          className="hq-btn hq-btn-ghost"
          onClick={() => command('diff', { taskId: task.id })}
        >
          View diff
        </button>
        <button
          type="button"
          className="hq-btn hq-btn-ghost"
          onClick={() => command('openResult', { taskId: task.id })}
        >
          Open files
        </button>
        <button
          type="button"
          className="hq-btn hq-btn-ghost"
          onClick={() => command('log', { taskId: task.id })}
        >
          Check log
        </button>
      </div>
      {changes !== null && task.phase === 'review' && !task.error && (
        <form
          className="hq-form"
          onSubmit={(event) => {
            event.preventDefault();
            command('requestChanges', { taskId: task.id, text: changes.trim() });
            setChanges(null);
          }}
        >
          <label className="hq-field">
            What should change?
            <textarea
              rows={2}
              autoFocus
              required
              maxLength={2000}
              value={changes}
              onChange={(event) => setChanges(event.target.value)}
            />
          </label>
          <p className="hq-fine">
            Starts a new attempt from the latest merged code with your feedback.
          </p>
          <div className="hq-actions">
            <button
              type="submit"
              className="hq-btn hq-btn-primary"
              disabled={pending || !changes.trim()}
            >
              Send back
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function Specialist({
  index,
  role,
  onChange,
}: {
  index: number;
  role: string;
  onChange: (role: string) => void;
}) {
  return (
    <select
      aria-label={`Specialist for PIX-${index + 1}`}
      title={specialistBrief(role)}
      value={role || 'Engineer'}
      onChange={(event) => onChange(event.target.value)}
    >
      {role && !Object.hasOwn(SPECIALISTS, role) && <option>{role}</option>}
      {Object.keys(SPECIALISTS).map((name) => (
        <option key={name}>{name}</option>
      ))}
    </select>
  );
}

function AgenshOption({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="hq-check hq-agensh-option">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>
        <strong>Share a local Agensh board</strong>
        <span className="hq-muted">
          Workers can exchange findings while they edit. Requires Python 3.10+.
        </span>
      </span>
    </label>
  );
}

export function ProposalPanel({ proposal }: { proposal: FactoryProposal }) {
  const { pending, command } = useTeam();
  const [tasks, setTasks] = useState(proposal.tasks);
  const [agensh, setAgensh] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [autoMerge, setAutoMerge] = useState(false);
  const remove = (index: number) =>
    setTasks((current) =>
      current
        .filter((_, position) => position !== index)
        .map((task) => ({
          ...task,
          dependsOn: task.dependsOn
            .filter((dependency) => dependency !== index)
            .map((dependency) => (dependency > index ? dependency - 1 : dependency)),
        })),
    );
  return (
    <section className="hq-proposal" aria-label="Proposed plan">
      <p className="hq-kicker">{LEAD.name} · proposed plan</p>
      <h2>{proposal.goal}</h2>
      {proposal.summary && <p className="hq-muted">{proposal.summary}</p>}
      <ol className="hq-plan">
        {tasks.map((task, index) => (
          <li key={`${index}-${task.title}`}>
            <div className="hq-plan-row">
              <span className="hq-key">PIX-{index + 1}</span>
              <span className="hq-plan-title">{task.title}</span>
              <button
                type="button"
                className="hq-icon"
                aria-expanded={open === index}
                aria-label={`Why PIX-${index + 1}`}
                onClick={() => setOpen(open === index ? null : index)}
              >
                ?
              </button>
              <button
                type="button"
                className="hq-icon"
                aria-label={`Remove PIX-${index + 1}`}
                disabled={tasks.length === 1}
                onClick={() => remove(index)}
              >
                ×
              </button>
            </div>
            <p className="hq-plan-meta">
              <Specialist
                role={task.role}
                index={index}
                onChange={(role) =>
                  setTasks((current) =>
                    current.map((entry, i) => (i === index ? { ...entry, role } : entry)),
                  )
                }
              />
              <span data-kind={task.dependsOn.length ? 'after' : 'parallel'}>
                {task.dependsOn.length
                  ? `after ${task.dependsOn.map((dependency) => `PIX-${dependency + 1}`).join(', ')}`
                  : 'Ready for assignment'}
              </span>
            </p>
            {task.role === 'Demo producer' && (
              <p className="hq-muted">
                Needs Playwright and separate approval to record demo.webm.
              </p>
            )}
            {open === index && (
              <div className="hq-plan-detail">
                {task.detail && <p>{task.detail}</p>}
                {task.rationale && (
                  <p className="hq-why">
                    <strong>Why:</strong> {task.rationale}
                  </p>
                )}
              </div>
            )}
          </li>
        ))}
      </ol>
      {proposal.decisions.length > 0 && (
        <>
          <p className="hq-kicker">Decisions</p>
          <ul className="hq-notes">
            {proposal.decisions.map((decision, index) => (
              <li key={index} className="hq-note" data-scale={decision.scale}>
                <strong>{decision.title}</strong>
                <span>{decision.rationale}</span>
                {decision.alternatives && <em>Considered: {decision.alternatives}</em>}
              </li>
            ))}
          </ul>
        </>
      )}
      <AgenshOption checked={agensh} onChange={setAgensh} />
      <label className="hq-check">
        <input
          type="checkbox"
          checked={autoMerge}
          onChange={(event) => setAutoMerge(event.target.checked)}
        />
        Auto-merge when checks pass
      </label>
      <div className="hq-actions hq-sticky">
        <button
          type="button"
          className="hq-btn hq-btn-primary"
          disabled={pending}
          onClick={() =>
            command('create', {
              start: true,
              draft: {
                goal: proposal.goal,
                setupCommand: proposal.setupCommand,
                verifyCommand: proposal.verifyCommand,
                sequential: false,
                ...(agensh ? { agensh } : {}),
                autoMerge,
                summary: proposal.summary,
                tasks: tasks.map((task) => task.title),
                plan: tasks.map(({ detail, role, rationale, dependsOn }) => ({
                  detail,
                  role,
                  rationale,
                  dependsOn,
                })),
                decisions: proposal.decisions,
              },
            })
          }
        >
          Approve &amp; start
        </button>
        <button
          type="button"
          className="hq-btn"
          disabled={pending}
          onClick={() =>
            command('plan', {
              draft: {
                goal: proposal.goal,
                setupCommand: proposal.setupCommand,
                verifyCommand: proposal.verifyCommand,
              },
            })
          }
        >
          Re-plan
        </button>
        <button
          type="button"
          className="hq-btn hq-btn-ghost"
          disabled={pending}
          onClick={() => command('discardProposal')}
        >
          Discard
        </button>
      </div>
    </section>
  );
}

export function GoalForm() {
  const { state, pending, command } = useTeam();
  const suggested = state?.suggested;
  const [goal, setGoal] = useState('');
  const [verifyCommand, setVerify] = useState(suggested?.verifyCommand ?? '');
  const [setupCommand, setSetup] = useState(suggested?.setupCommand ?? '');
  const [manual, setManual] = useState(false);
  const [taskText, setTaskText] = useState('');
  const [roles, setRoles] = useState<string[]>([]);
  const [sequential, setSequential] = useState(false);
  const [agensh, setAgensh] = useState(false);
  const tickets = (text: string) =>
    text
      .split('\n')
      .map((task) => task.trim())
      .filter(Boolean);
  const tasks = tickets(taskText);
  const selected = tasks.map((_, index) => roles[index] || 'Engineer');
  function editTickets(text: string) {
    const next = tickets(text);
    if (next.length !== tasks.length) {
      const remaining = [...tasks];
      setRoles(
        next.map((title) => {
          const index = remaining.indexOf(title);
          if (index < 0) return 'Engineer';
          remaining[index] = '';
          return selected[index];
        }),
      );
    }
    setTaskText(text);
  }
  const [autoMerge, setAutoMerge] = useState(false);
  const ready = goal.trim() && verifyCommand.trim() && (!manual || taskText.trim());
  return (
    <form
      className="hq-goal"
      aria-label="New goal"
      onSubmit={(event) => {
        event.preventDefault();
        const draft = { goal, setupCommand, verifyCommand };
        if (manual) {
          command('create', {
            start: true,
            draft: {
              ...draft,
              sequential,
              ...(agensh ? { agensh } : {}),
              autoMerge,
              tasks,
              ...(selected.some((role) => role !== 'Engineer')
                ? { plan: selected.map((role) => ({ role, dependsOn: [] })) }
                : {}),
            },
          });
        } else command('plan', { draft });
      }}
    >
      <label htmlFor="hq-goal">Goal and acceptance criteria</label>
      <textarea
        id="hq-goal"
        rows={3}
        maxLength={4000}
        value={goal}
        placeholder="Example: Add CSV export to the reports page. Include only filtered rows."
        onChange={(event) => setGoal(event.target.value)}
      />
      {manual && (
        <>
          <label htmlFor="hq-tasks">Tickets, one per line</label>
          <textarea
            id="hq-tasks"
            rows={3}
            value={taskText}
            onChange={(event) => editTickets(event.target.value)}
          />
          {tasks.map((task, index) => (
            <div className="hq-plan-meta" key={index}>
              <span className="hq-plan-title" title={task}>
                PIX-{index + 1} · {task}
              </span>
              <Specialist
                role={selected[index]}
                index={index}
                onChange={(role) =>
                  setRoles(selected.map((current, i) => (i === index ? role : current)))
                }
              />
            </div>
          ))}
          {selected.includes('Demo producer') && (
            <p className="hq-muted">
              Requires project Playwright. Review the generated script before recording demo.webm.
              Run in order if the video depends on earlier work.
            </p>
          )}
          {tasks.length > 1 && (
            <label className="hq-check">
              <input
                type="checkbox"
                checked={sequential}
                onChange={(event) => setSequential(event.target.checked)}
              />
              Run in order after each local merge
            </label>
          )}
          <AgenshOption checked={agensh} onChange={setAgensh} />
          <label className="hq-check">
            <input
              type="checkbox"
              checked={autoMerge}
              onChange={(event) => setAutoMerge(event.target.checked)}
            />
            Auto-merge when checks pass
          </label>
        </>
      )}
      <div className="hq-row">
        <label className="hq-field">
          Verification command
          <input
            aria-label="Verification command"
            aria-describedby="hq-verify-help"
            value={verifyCommand}
            placeholder="How to check the work"
            maxLength={2000}
            onChange={(event) => setVerify(event.target.value)}
          />
        </label>
        <label className="hq-field">
          Setup (optional)
          <input
            aria-label="Setup command"
            value={setupCommand}
            placeholder="Install dependencies"
            maxLength={2000}
            onChange={(event) => setSetup(event.target.value)}
          />
        </label>
      </div>
      <p id="hq-verify-help" className="hq-fine">
        {suggested?.verifyCommand
          ? 'Detected from this repository. '
          : 'No test command was found in this repository, so enter one. '}
        Runs on each ticket and again after merging. A failed check blocks delivery.
      </p>
      <div className="hq-actions">
        <button type="submit" className="hq-btn hq-btn-primary" disabled={pending || !ready}>
          {manual ? 'Create & start' : 'Ask Tech Lead to plan'}
        </button>
        <button type="button" className="hq-btn hq-btn-ghost" onClick={() => setManual(!manual)}>
          {manual ? 'Let Tech Lead plan' : 'Write tickets myself'}
        </button>
      </div>
      <p className="hq-fine">
        Planning is read-only. Nothing is edited until you approve. Work happens in git worktrees;
        updating your branch requires a separate approval.
      </p>
    </form>
  );
}

export function Thread({ messages, empty }: { messages: Message[]; empty: string }) {
  const { run, openTicket } = useTeam();
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    list.current?.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }, [messages.length]);
  if (!messages.length) return <p className="hq-muted hq-empty">{empty}</p>;
  return (
    <ol className="hq-thread" ref={list} aria-live="polite">
      {messages.map((message) => (
        <li
          key={message.id}
          className="hq-msg"
          data-tone={message.tone}
          data-author={message.author.type}
        >
          <Face author={message.author} />
          <div>
            <p className="hq-msg-meta">
              <strong>{authorName(message.author)}</strong>
              {message.taskId && run && (
                <button
                  type="button"
                  className="hq-key hq-key-btn"
                  onClick={() => openTicket(message.taskId!)}
                >
                  {ticketKey(run, message.taskId)}
                </button>
              )}
              {message.tone === 'decision' && <span className="hq-tag">decision</span>}
              {message.tone === 'steer' && (
                <span className="hq-tag hq-tag-warn">
                  {message.author.type === 'you' ? 'instruction' : 'sent back'}
                </span>
              )}
              <time>{timeOf(message.at)}</time>
            </p>
            <p className="hq-msg-text">{message.text}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Ask (read-only answer) or Tell (instruction for the next attempt) the dev working a ticket. */
export function MessageBox({
  taskId,
  member,
  who,
}: {
  taskId?: string;
  member?: FactoryMember;
  who: string;
}) {
  const { run, state, pending, command } = useTeam();
  const [mode, setMode] = useState<'ask' | 'tell'>('ask');
  const [text, setText] = useState('');
  const [restart, setRestart] = useState(false);
  const task = run?.tasks.find((entry) => entry.id === taskId);
  if (!member && (!task || task.phase === 'done')) {
    return <p className="hq-box hq-muted">{who} has no open ticket to talk about right now.</p>;
  }
  const busy = !!task && ['gathering', 'working', 'verifying'].includes(task.phase);
  const asking = (state?.asking ?? []).includes(member ?? taskId!);
  const send = () => {
    const body = text.trim();
    if (!body || pending || (mode === 'ask' && asking)) return;
    if (member) command('askMember', { member, text: body });
    else if (mode === 'ask') command('ask', { taskId, text: body });
    else command('steer', { taskId, text: body, restart: restart && busy });
    setText('');
    setRestart(false);
  };
  return (
    <form
      className="hq-box"
      aria-label={`Message ${who}`}
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      {member ? (
        <p className="hq-fine">
          Direct chat with {who}. Replies are read-only; chatting does not start work.
        </p>
      ) : (
        <div className="hq-row">
          <div className="hq-seg" role="radiogroup" aria-label="Message type">
            {(['ask', 'tell'] as const).map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="hq-message-mode"
                  checked={mode === value}
                  onChange={() => setMode(value)}
                />
                {value === 'ask' ? 'Ask' : 'Tell'}
              </label>
            ))}
          </div>
          {mode === 'tell' && busy && (
            <label className="hq-check">
              <input
                type="checkbox"
                checked={restart}
                onChange={(event) => setRestart(event.target.checked)}
              />
              restart now
            </label>
          )}
          <span className="hq-muted hq-grow">{run && task && ticketKey(run, task.id)}</span>
        </div>
      )}
      <div className="hq-row">
        <label htmlFor="hq-message" className="sr-only">
          {member ? `Message ${who}` : 'Message'}
        </label>
        <textarea
          id="hq-message"
          rows={2}
          maxLength={2000}
          value={text}
          placeholder={
            mode === 'ask'
              ? `Ask ${who} why or how… (read-only answer)`
              : `Tell ${who} what to change… (applied next attempt)`
          }
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              send();
            }
          }}
        />
        <button
          type="submit"
          className="hq-btn hq-btn-primary"
          disabled={pending || !text.trim() || (mode === 'ask' && asking)}
        >
          {asking ? 'Answering…' : 'Send'}
        </button>
      </div>
    </form>
  );
}
