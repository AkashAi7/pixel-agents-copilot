import { type ReactNode, useId, useRef, useState } from 'react';

import type { NotificationLevel } from '../hooks/useLiveAgents.js';
import { isSoundEnabled, setSoundEnabled } from '../notificationSound.js';
import { vscode } from '../vscodeApi.js';
import { Dialog } from './team/Dialog.js';

interface SettingsModalProps {
  notifications: NotificationLevel;
  onNotifications: (level: NotificationLevel) => void;
  onClose: () => void;
  watchAllSessions: boolean;
  onWatchAllSessions: (enabled: boolean) => void;
  hooksEnabled: boolean;
  onHooksEnabled: (enabled: boolean) => void;
}

function Setting({
  name,
  checked,
  onChange,
  children,
}: {
  name: string;
  checked: boolean;
  onChange: (enabled: boolean) => void;
  children: ReactNode;
}) {
  const detail = useId();
  return (
    <label className="hq-option">
      <input
        type="checkbox"
        aria-label={name}
        aria-describedby={detail}
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>
        <strong>{name}</strong>
        <small id={detail}>{children}</small>
      </span>
    </label>
  );
}

export function SettingsModal(props: SettingsModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [sound, setSound] = useState(isSoundEnabled);
  return (
    <Dialog dialog={dialog} title="Settings" onClose={props.onClose}>
      <div className="hq-form">
        <Setting
          name="Sound notifications"
          checked={sound}
          onChange={(enabled) => {
            setSoundEnabled(enabled);
            setSound(enabled);
            vscode.postMessage({ type: 'setSoundEnabled', enabled });
          }}
        >
          Chime when an agent finishes or needs you, while Team HQ is open.
        </Setting>
        <label className="hq-field">
          Notify me when Team HQ is closed
          <select
            value={props.notifications}
            onChange={(event) => props.onNotifications(event.target.value as NotificationLevel)}
          >
            <option value="needsYou">When an agent needs me</option>
            <option value="all">Also when an agent finishes</option>
            <option value="off">Never</option>
          </select>
        </label>
        <Setting
          name="Show sessions from all workspaces"
          checked={props.watchAllSessions}
          onChange={props.onWatchAllSessions}
        >
          Otherwise only this workspace’s Copilot and Claude sessions appear.
        </Setting>
        <Setting
          name="Claude Code hooks"
          checked={props.hooksEnabled}
          onChange={props.onHooksEnabled}
        >
          Adds entries to ~/.claude/settings.json for faster status. Copilot doesn’t need them.
        </Setting>
        <div className="hq-actions hq-dialog-actions">
          <button
            type="button"
            className="hq-btn"
            onClick={() => {
              vscode.postMessage({ type: 'openSessionsFolder' });
              dialog.current?.close();
            }}
          >
            Open sessions folder
          </button>
        </div>
      </div>
    </Dialog>
  );
}
