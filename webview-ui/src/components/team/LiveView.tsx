import { useState } from 'react';

import {
  elapsedSince,
  hasEnded,
  liveStatus,
  type ObservedAgent,
} from '../../../../shared/liveAgents.js';
import { useNow } from '../../hooks/useNow.js';
import { vscode } from '../../vscodeApi.js';

const LONG_TEXT = 600;

function Quote({ title, text }: { title: string; text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > LONG_TEXT;
  return (
    <section className="hq-section" aria-label={title}>
      <h3 className="hq-kicker">{title}</h3>
      <p className="hq-quote">{long && !open ? `${text.slice(0, LONG_TEXT)}…` : text}</p>
      {long && (
        <button
          type="button"
          className="hq-link"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </section>
  );
}

function Files({ agent }: { agent: ObservedAgent }) {
  if (!agent.files?.length) return null;
  const root = agent.workingDirectory?.replace(/[\\/]+$/, '');
  return (
    <section className="hq-section" aria-label="Files changed">
      <h3 className="hq-kicker">Files changed · {agent.files.length}</h3>
      <ul className="hq-filelist">
        {agent.files.map((file) => (
          <li key={file}>
            <button
              type="button"
              className="hq-link"
              title={file}
              onClick={() => vscode.postMessage({ type: 'openFile', id: agent.id, path: file })}
            >
              {root && file.toLowerCase().startsWith(root.toLowerCase())
                ? file.slice(root.length + 1)
                : file}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function LiveView({
  agent,
  onFocusAgent,
  onCloseAgent,
  onMessageAgent,
}: {
  agent: ObservedAgent;
  onFocusAgent: (id: number) => void;
  onCloseAgent: (id: number) => void;
  onMessageAgent: (id: number, text: string) => void;
}) {
  const [text, setText] = useState('');
  const now = useNow();
  const { text: status, state } = liveStatus(agent);
  const ended = hasEnded(agent);
  const terminal = !agent.external && agent.source !== 'copilot';
  const chat = agent.source === 'copilot' && agent.type !== 'copilot-cli';
  const elapsed = elapsedSince(agent.since, now);
  const recent = agent.tools
    .filter((tool) => tool.done)
    .slice(-8)
    .reverse();
  return (
    <>
      <p className="hq-live-status" data-state={state} role="status">
        <span className="hq-lamp" aria-hidden />
        {status}
        {elapsed && <span className="hq-fine">{elapsed}</span>}
      </p>
      <p className="hq-muted">
        {chat
          ? 'Reply in this Copilot conversation in VS Code.'
          : agent.external
            ? 'Started in another terminal or window, so you can follow it here but not reply.'
            : ended
              ? 'This session has ended. Its terminal is still open for you to read.'
              : 'Messages go to this agent’s terminal. Replies appear there.'}
      </p>
      <div className="hq-actions">
        {(terminal || chat) && (
          <button
            type="button"
            className="hq-btn hq-btn-primary"
            onClick={() => onFocusAgent(agent.id)}
          >
            {terminal ? 'Open terminal' : 'Open conversation'}
          </button>
        )}
        <button
          type="button"
          className="hq-btn"
          title={terminal ? undefined : 'The session itself keeps running'}
          onClick={() => onCloseAgent(agent.id)}
        >
          {terminal ? 'Close terminal…' : 'Hide from HQ'}
        </button>
      </div>
      {agent.prompt && <Quote key={agent.prompt} title="You asked" text={agent.prompt} />}
      {agent.reply && <Quote key={agent.reply} title="Latest reply" text={agent.reply} />}
      <Files agent={agent} />
      {recent.length > 0 && (
        <details className="hq-folders">
          <summary>Recent activity</summary>
          <ul className="hq-tools hq-done">
            {recent.map((tool) => (
              <li key={tool.toolId}>{tool.status}</li>
            ))}
          </ul>
        </details>
      )}
      {agent.workingDirectory && (
        <p className="hq-folders">
          Working directory: <code>{agent.workingDirectory}</code>
        </p>
      )}
      {terminal && !ended && (
        <form
          className="hq-box"
          aria-label={`Message ${agent.name}`}
          onSubmit={(event) => {
            event.preventDefault();
            const body = text.trim();
            if (!body) return;
            onMessageAgent(agent.id, body);
            setText('');
          }}
        >
          <div className="hq-row">
            <textarea
              aria-label={`Message ${agent.name}`}
              rows={2}
              maxLength={2000}
              value={text}
              placeholder={`Message ${agent.name}…`}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }}
            />
            <button type="submit" className="hq-btn hq-btn-primary" disabled={!text.trim()}>
              Send
            </button>
          </div>
        </form>
      )}
    </>
  );
}
