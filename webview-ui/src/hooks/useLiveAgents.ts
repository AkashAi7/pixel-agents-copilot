import { useEffect, useState } from 'react';

import type { CharacterDirectionSprites } from '../../../shared/assets/types.js';
import type { LiveAgent } from '../../../shared/liveAgents.js';
import { setCharacters } from '../characterSprites.js';
import { playDoneSound, playPermissionSound, setSoundEnabled } from '../notificationSound.js';
import { vscode } from '../vscodeApi.js';

export type NotificationLevel = 'needsYou' | 'all' | 'off';

type HostMessage =
  | { type: 'agents'; agents: LiveAgent[] }
  | { type: 'chime'; kind: 'attention' | 'done' }
  | { type: 'characterSpritesLoaded'; characters: CharacterDirectionSprites[] }
  | {
      type: 'settingsLoaded';
      soundEnabled?: boolean;
      watchAllSessions?: boolean;
      hooksEnabled?: boolean;
      notifications?: NotificationLevel;
    };

/** Displays the sessions the extension host is following. The host owns their state. */
export function useLiveAgents() {
  const [agents, setAgents] = useState<LiveAgent[]>([]);
  const [watchAllSessions, setWatchAllSessions] = useState(false);
  const [hooksEnabled, setHooksEnabled] = useState(true);
  const [notifications, setNotifications] = useState<NotificationLevel>('needsYou');

  useEffect(() => {
    const receive = ({ data: message }: MessageEvent<HostMessage>) => {
      switch (message?.type) {
        case 'agents':
          setAgents(message.agents);
          break;
        case 'chime':
          void (message.kind === 'attention' ? playPermissionSound() : playDoneSound());
          break;
        case 'characterSpritesLoaded':
          setCharacters(message.characters);
          break;
        case 'settingsLoaded':
          if (message.soundEnabled !== undefined) setSoundEnabled(message.soundEnabled);
          if (message.watchAllSessions !== undefined) setWatchAllSessions(message.watchAllSessions);
          if (message.hooksEnabled !== undefined) setHooksEnabled(message.hooksEnabled);
          if (message.notifications !== undefined) setNotifications(message.notifications);
          break;
      }
    };
    window.addEventListener('message', receive);
    vscode.postMessage({ type: 'webviewReady' });
    return () => window.removeEventListener('message', receive);
  }, []);

  return {
    agents,
    settings: {
      watchAllSessions,
      onWatchAllSessions: (enabled: boolean) => {
        setWatchAllSessions(enabled);
        vscode.postMessage({ type: 'setWatchAllSessions', enabled });
      },
      hooksEnabled,
      onHooksEnabled: (enabled: boolean) => {
        setHooksEnabled(enabled);
        vscode.postMessage({ type: 'setHooksEnabled', enabled });
      },
      notifications,
      onNotifications: (level: NotificationLevel) => {
        setNotifications(level);
        vscode.postMessage({ type: 'setNotifications', level });
      },
    },
  };
}
