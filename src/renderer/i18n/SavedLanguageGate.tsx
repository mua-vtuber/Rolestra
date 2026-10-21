/**
 * Holds the app back until the saved display language (`config:get-language`)
 * is applied to i18next, so the first screen and the default room request
 * (`room:ensure-default`, named in this language) both use it. A failed read
 * is thrown to the surrounding `ErrorBoundary`, which shows the cause and a
 * retry that mounts this gate again; the app never starts in a language the
 * user did not choose.
 */
import { useEffect, useState, type ReactNode } from 'react';

import { invoke } from '../ipc/invoke';
import { i18next } from '.';

type GateState = { kind: 'loading' } | { kind: 'ready' } | { kind: 'failed'; error: Error };

export function SavedLanguageGate({ children }: { children: ReactNode }): ReactNode {
  const [state, setState] = useState<GateState>({ kind: 'loading' });

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { language } = await invoke('config:get-language', undefined);
        await i18next.changeLanguage(language);
        if (!cancelled) setState({ kind: 'ready' });
      } catch (reason: unknown) {
        if (!cancelled) {
          setState({ kind: 'failed', error: reason instanceof Error ? reason : new Error(String(reason)) });
        }
      }
    })();
    return () => { cancelled = true; };
  }, []);

  if (state.kind === 'failed') throw state.error;
  return state.kind === 'ready' ? children : null;
}
