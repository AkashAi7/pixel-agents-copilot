import { useEffect, useMemo, useState } from 'react';

import { observeAgents } from '../../shared/liveAgents.js';
import { SettingsModal } from './components/SettingsModal.js';
import { AddAgentDialog } from './components/team/AddAgentDialog.js';
import { TeamHQ } from './components/team/TeamHQ.js';
import { useFactory } from './hooks/useFactory.js';
import { useLiveAgents } from './hooks/useLiveAgents.js';
import { isBrowserRuntime } from './runtime.js';
import { vscode } from './vscodeApi.js';

export default function App() {
  const live = useLiveAgents();
  const factory = useFactory();
  const [modal, setModal] = useState<'settings' | 'agent' | null>(null);
  const observed = useMemo(() => observeAgents(live.agents), [live.agents]);

  useEffect(() => {
    if (isBrowserRuntime) {
      void import('./browserMock.js').then(({ dispatchMockMessages }) => dispatchMockMessages());
    }
  }, []);

  useEffect(() => {
    const receive = ({ data }: MessageEvent<{ type?: string }>) => {
      if (data?.type === 'addAgent') setModal('agent');
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);

  return (
    <>
      <TeamHQ
        {...factory}
        observed={observed}
        onNewAgent={() => setModal('agent')}
        onOpenSettings={() => setModal('settings')}
        onFocusAgent={(id) => vscode.postMessage({ type: 'focusAgent', id })}
        onCloseAgent={(id) => vscode.postMessage({ type: 'closeAgent', id })}
        onMessageAgent={(id, text) => vscode.postMessage({ type: 'messageAgent', id, text })}
      />
      {modal === 'agent' && <AddAgentDialog onClose={() => setModal(null)} />}
      {modal === 'settings' && <SettingsModal onClose={() => setModal(null)} {...live.settings} />}
    </>
  );
}
