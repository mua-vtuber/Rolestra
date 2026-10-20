/**
 * Stored AIs the app does not run (`provider:list-inactive-cli`): an
 * unsupported CLI command (B1, e.g. a retired Gemini CLI row), a config that
 * could not be read (B8), or a row this start's restore could not rebuild
 * (spec 2026-10-20 4-3). They are not in the live roster, so this list keeps
 * them visible with the reason. Rows that failed restore show the cause and
 * can be deleted — they are what keeps the default chat room from being made.
 */
import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';

import { Button } from '../../../../components/primitives/button';
import { notifyError } from '../../../../components/ErrorBoundary';
import { invoke } from '../../../../ipc/invoke';
import { useDefaultRoomStore } from '../../../../stores/default-room-store';
import type {
  InactiveCliProviderInfo,
  InactiveCliReason,
} from '../../../../../shared/provider-types';

function reasonText(t: TFunction, reason: InactiveCliReason): string {
  switch (reason) {
    case 'unsupported-command': return t('settings.ai.inactive.reason.unsupportedCommand');
    case 'corrupt-config': return t('settings.ai.inactive.reason.corruptConfig');
    case 'restore-failed': return t('settings.ai.inactive.reason.restoreFailed');
  }
}

function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

function DeleteStoredAi({ row, onDeleted }: {
  row: InactiveCliProviderInfo;
  onDeleted: (displayName: string) => void;
}): ReactElement {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = async (): Promise<void> => {
    setPending(true);
    setError(null);
    try {
      const { apiKeyCleanup } = await invoke('provider:remove', { id: row.id });
      if (apiKeyCleanup?.status === 'failed') {
        notifyError(t('profile.editor.delete.keyCleanupFailed', { name: row.displayName, message: apiKeyCleanup.message }));
      }
    } catch (reason) {
      setError(t('settings.ai.inactive.delete.failed', { message: messageOf(reason) }));
      setPending(false);
      return;
    }
    onDeleted(row.displayName);
  };

  if (!confirming) {
    return (
      <Button type="button" tone="danger" size="sm" className="self-start" data-testid="settings-ai-inactive-delete"
        onClick={() => setConfirming(true)}>
        {t('settings.ai.inactive.delete.button')}
      </Button>
    );
  }
  return (
    <div data-testid="settings-ai-inactive-delete-confirm-box" className="flex flex-col gap-2">
      <p className="text-sm text-fg">
        {row.reason === 'corrupt-config'
          ? t('settings.ai.inactive.delete.confirmUnreadable', { name: row.displayName })
          : t('settings.ai.inactive.delete.confirm', { name: row.displayName })}
      </p>
      <div className="flex gap-2">
        <Button type="button" tone="danger" size="sm" data-testid="settings-ai-inactive-delete-confirm"
          disabled={pending} onClick={() => void remove()}>
          {t('settings.ai.inactive.delete.confirmButton')}
        </Button>
        <Button type="button" tone="ghost" size="sm" data-testid="settings-ai-inactive-delete-cancel"
          disabled={pending} onClick={() => setConfirming(false)}>
          {t('profile.editor.cancel')}
        </Button>
      </div>
      {error !== null ? (
        <p data-testid="settings-ai-inactive-delete-error" role="alert" className="text-xs text-danger-text">{error}</p>
      ) : null}
    </div>
  );
}

export function InactiveCliList(): ReactElement | null {
  const { t } = useTranslation();
  const [rows, setRows] = useState<InactiveCliProviderInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deletedName, setDeletedName] = useState<string | null>(null);
  const defaultRoomStatus = useDefaultRoomStore((state) => state.status);

  const load = useCallback((isCancelled: () => boolean): void => {
    invoke('provider:list-inactive-cli', undefined).then(
      ({ inactive }) => { if (!isCancelled()) { setError(null); setRows(inactive); } },
      (reason: unknown) => { if (!isCancelled()) setError(messageOf(reason)); },
    );
  }, []);

  useEffect(() => {
    let cancelled = false;
    load(() => cancelled);
    return () => { cancelled = true; };
  }, [load]);

  const handleDeleted = useCallback((displayName: string): void => {
    setDeletedName(displayName);
    load(() => false);
  }, [load]);

  const deletedNotice = deletedName === null ? null : (
    <p data-testid="settings-ai-inactive-deleted" role="status" className="text-xs text-fg-muted">
      {defaultRoomStatus === 'restore_incomplete'
        ? t('settings.ai.inactive.delete.doneRestart', { name: deletedName })
        : t('settings.ai.inactive.delete.done', { name: deletedName })}
    </p>
  );

  if (error !== null) {
    return (
      <p data-testid="settings-ai-inactive-error" role="alert" className="text-xs text-danger-text">
        {t('settings.ai.inactive.loadFailed', { message: error })}
      </p>
    );
  }
  if (rows === null || rows.length === 0) return deletedNotice;

  return (
    <section data-testid="settings-ai-inactive" className="flex max-w-4xl flex-col gap-2">
      <h3 className="text-preview font-semibold text-fg-muted">{t('settings.ai.inactive.title')}</h3>
      {deletedNotice}
      <ul className="flex flex-col gap-2">
        {rows.map((row) => (
          <li key={row.id} data-testid="settings-ai-inactive-row" data-provider-id={row.id} data-reason={row.reason}
            className="flex flex-col gap-0.5 border border-border-soft px-4 py-3 text-fg-muted [clip-path:var(--clip-control)]">
            <span className="text-sm font-semibold text-fg">{row.displayName}</span>
            {row.command !== null ? <span className="font-mono text-xs">{row.command}</span> : null}
            <span className="text-xs">{reasonText(t, row.reason)}</span>
            {row.restoreFailureCause !== null ? (
              <span data-testid="settings-ai-inactive-cause" className="break-all font-mono text-xs">
                {t('settings.ai.inactive.cause', { cause: row.restoreFailureCause })}
              </span>
            ) : null}
            {row.removable ? <DeleteStoredAi row={row} onDeleted={handleDeleted} /> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
