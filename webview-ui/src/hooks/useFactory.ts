import { useCallback, useEffect, useState } from 'react';

import type { FactoryMessage } from '../../../shared/factory.js';
import { isBrowserRuntime } from '../runtime.js';
import { vscode } from '../vscodeApi.js';

export function useFactory() {
  const [message, setMessage] = useState<FactoryMessage | null>(null);
  const [pending, setPending] = useState(false);
  const command = useCallback((action: string, payload: Record<string, unknown> = {}) => {
    if (isBrowserRuntime) {
      setMessage({
        type: 'factoryState',
        state: { version: 1, run: null },
        unavailable: {
          reason:
            'Managed execution requires the VS Code extension. Browser preview does not launch workers.',
          recovery: 'preview',
        },
      });
      return;
    }
    setPending(true);
    vscode.postMessage({ type: 'factoryCommand', action, ...payload });
  }, []);

  useEffect(() => {
    const receive = (event: MessageEvent<FactoryMessage>) => {
      if (event.data?.type !== 'factoryState') return;
      setMessage(event.data);
      setPending(false);
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);

  return { message, pending, command };
}
