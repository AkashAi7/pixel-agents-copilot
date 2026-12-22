import { useCallback, useEffect, useMemo, useState } from 'react';

import { FACTORY_WORKER_IDS } from '../../shared/factory.js';
import { CreateAgentModal } from './components/CreateAgentModal.js';
import { SettingsModal } from './components/SettingsModal.js';
import type { ObservedAgent } from './components/team/model.js';
import { TeamHQ } from './components/team/TeamHQ.js';
import { useExtensionMessages } from './hooks/useExtensionMessages.js';
import { useFactory } from './hooks/useFactory.js';
import { OfficeState } from './office/engine/officeState.js';
import { isBrowserRuntime } from './runtime.js';
import { vscode } from './vscodeApi.js';

// Session events and avatar palettes share the same character registry.
let officeState: OfficeState;
function getOfficeState() {
  return (officeState ??= new OfficeState());
}

export default function App() {
  const {
    agents,
    agentTools,
    agentStatuses,
    watchAllSessions,
    setWatchAllSessions,
    hooksEnabled,
    setHooksEnabled,
    rooms,
    agentSources,
    externalAgents,
    workingDirectories,
    agentTypes,
    squadState,
  } = useExtensionMessages(getOfficeState);
  const factory = useFactory();
  const [modal, setModal] = useState<'settings' | 'agent' | null>(null);

  useEffect(() => {
    if (isBrowserRuntime) {
      void import('./browserMock.js').then(({ dispatchMockMessages }) => dispatchMockMessages());
    }
  }, []);

  const observedAgents = useMemo<ObservedAgent[]>(() => {
    const os = getOfficeState();
    return agents
      .filter((id) => !FACTORY_WORKER_IDS.some((worker) => worker === id))
      .map((id) => {
        const character = os.characters.get(id);
        return {
          id,
          name:
            squadState?.agentNames?.[id] ??
            character?.label ??
            character?.folderName ??
            `Agent ${id}`,
          kind: agentTypes[id] ?? 'Agent',
          source: agentSources[id],
          external: externalAgents[id],
          workingDirectory: workingDirectories[id],
          palette: character?.palette ?? id % 6,
          hueShift: character?.hueShift ?? 0,
          status: agentStatuses[id],
          tools: agentTools[id] ?? [],
        };
      });
  }, [
    agents,
    agentSources,
    externalAgents,
    workingDirectories,
    agentTools,
    agentStatuses,
    agentTypes,
    squadState,
  ]);

  const workerPalette = useCallback((worker: number) => ({ palette: worker - 1, hueShift: 0 }), []);

  return (
    <div className="w-full h-full relative overflow-hidden">
      <TeamHQ
        {...factory}
        observed={observedAgents}
        workerPalette={workerPalette}
        leadPalette={2}
        onNewAgent={() => setModal('agent')}
        onOpenSettings={() => setModal('settings')}
        onFocusAgent={(id) => vscode.postMessage({ type: 'focusAgent', id })}
        onMessageAgent={(id, text) => vscode.postMessage({ type: 'messageAgent', id, text })}
      />
      {modal === 'agent' && (
        <CreateAgentModal rooms={rooms} selectedRoomId={null} onClose={() => setModal(null)} />
      )}
      {modal === 'settings' && (
        <SettingsModal
          onClose={() => setModal(null)}
          watchAllSessions={watchAllSessions}
          onToggleWatchAllSessions={() => {
            setWatchAllSessions(!watchAllSessions);
            vscode.postMessage({ type: 'setWatchAllSessions', enabled: !watchAllSessions });
          }}
          hooksEnabled={hooksEnabled}
          onToggleHooksEnabled={() => {
            setHooksEnabled(!hooksEnabled);
            vscode.postMessage({ type: 'setHooksEnabled', enabled: !hooksEnabled });
          }}
        />
      )}
    </div>
  );
}
