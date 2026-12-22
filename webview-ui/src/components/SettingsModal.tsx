import { useEffect, useRef, useState } from 'react';

import { isSoundEnabled, setSoundEnabled } from '../notificationSound.js';
import { vscode } from '../vscodeApi.js';

interface SettingsModalProps {
  onClose: () => void;
  watchAllSessions: boolean;
  onToggleWatchAllSessions: () => void;
  hooksEnabled: boolean;
  onToggleHooksEnabled: () => void;
}

export function SettingsModal({
  onClose,
  watchAllSessions,
  onToggleWatchAllSessions,
  hooksEnabled,
  onToggleHooksEnabled,
}: SettingsModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [sound, setSound] = useState(isSoundEnabled);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="hq-settings-title"
      className="hq-settings"
      onClose={onClose}
    >
      <header className="hq-drawer-head">
        <h2 id="hq-settings-title">Settings</h2>
        <button
          className="hq-icon"
          aria-label="Close settings"
          onClick={() => dialog.current?.close()}
        >
          ×
        </button>
      </header>
      <label>
        Sound notifications
        <input
          type="checkbox"
          checked={sound}
          onChange={(event) => {
            const enabled = event.target.checked;
            setSoundEnabled(enabled);
            setSound(enabled);
            vscode.postMessage({ type: 'setSoundEnabled', enabled });
          }}
        />
      </label>
      <label>
        Watch all sessions
        <input type="checkbox" checked={watchAllSessions} onChange={onToggleWatchAllSessions} />
      </label>
      <label>
        Instant detection (hooks)
        <input type="checkbox" checked={hooksEnabled} onChange={onToggleHooksEnabled} />
      </label>
      <button
        className="hq-btn"
        onClick={() => {
          vscode.postMessage({ type: 'openSessionsFolder' });
          dialog.current?.close();
        }}
      >
        Open sessions folder
      </button>
    </dialog>
  );
}
