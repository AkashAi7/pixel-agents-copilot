import { useEffect, useRef, useState } from 'react';

import { isBrowserRuntime } from '../../runtime.js';
import { vscode } from '../../vscodeApi.js';
import { Dialog } from './Dialog.js';

const TARGETS = [
  {
    id: 'copilot',
    name: 'Copilot Chat',
    detail: 'Opens a new agent-mode chat in VS Code and sends your task.',
  },
  {
    id: 'claude',
    name: 'Claude Code',
    detail: 'Runs the claude CLI in a terminal. You can reply from here.',
  },
  { id: 'custom', name: 'Custom command', detail: 'Runs any command in a new terminal.' },
] as const;

export function AddAgentDialog({ onClose }: { onClose: () => void }) {
  const [target, setTarget] = useState<(typeof TARGETS)[number]['id']>('copilot');
  const [task, setTask] = useState('');
  const [command, setCommand] = useState('');
  const [name, setName] = useState('');
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const requestId = useRef('');
  const custom = target === 'custom';

  useEffect(() => {
    const receive = ({
      data,
    }: MessageEvent<{ type?: string; requestId?: string; error?: string }>) => {
      // A dialog that was cancelled and reopened must ignore the earlier launch.
      if (data?.type !== 'agentLaunchResult' || data.requestId !== requestId.current) return;
      setStarting(false);
      if (data.error) setError(data.error);
      else dialog.current?.close();
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);

  return (
    <Dialog dialog={dialog} title="Add agent" onClose={onClose}>
      <form
        className="hq-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (isBrowserRuntime) {
            setError('Starting an agent requires the VS Code extension.');
            return;
          }
          setError('');
          setStarting(true);
          requestId.current = crypto.randomUUID();
          vscode.postMessage({
            type: 'launchAgent',
            requestId: requestId.current,
            target,
            ...(custom ? { command: command.trim(), name: name.trim() } : { task: task.trim() }),
          });
        }}
      >
        <fieldset className="hq-options">
          <legend className="sr-only">Agent type</legend>
          {TARGETS.map((option) => (
            <label key={option.id} className="hq-option">
              <input
                type="radio"
                name="agent-target"
                aria-label={option.name}
                aria-describedby={`agent-${option.id}`}
                checked={target === option.id}
                onChange={() => {
                  setTarget(option.id);
                  setError('');
                }}
              />
              <span>
                <strong>{option.name}</strong>
                <small id={`agent-${option.id}`}>{option.detail}</small>
              </span>
            </label>
          ))}
        </fieldset>
        {custom ? (
          <>
            <label className="hq-field">
              Command
              <input
                required
                maxLength={2000}
                value={command}
                placeholder="python scripts/pipeline.py"
                onChange={(event) => setCommand(event.target.value)}
              />
            </label>
            <label className="hq-field">
              Name (optional)
              <input
                maxLength={60}
                value={name}
                placeholder={command.trim().split(/\s+/)[0] || 'Uses the command name'}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
          </>
        ) : (
          <label className="hq-field">
            Task (optional)
            <textarea
              rows={3}
              maxLength={4000}
              value={task}
              placeholder="Example: Find why the login test is flaky and fix it."
              onChange={(event) => setTask(event.target.value)}
            />
          </label>
        )}
        {error && (
          <p role="alert" className="hq-error">
            {error}
          </p>
        )}
        <div className="hq-actions hq-dialog-actions">
          <button type="button" className="hq-btn" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button
            type="submit"
            className="hq-btn hq-btn-primary"
            disabled={starting || (custom && !command.trim())}
          >
            {starting ? 'Starting…' : 'Start agent'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
