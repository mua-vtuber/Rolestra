/**
 * Stored AI rows that are not in the live registry (settings exception list,
 * `provider:list-inactive-cli`): unsupported CLI rows kept on purpose (B1),
 * rows whose config cannot be read (B8), and rows this boot's restore could
 * not rebuild (spec 2026-10-20 4-3). A restore failure blocks the default
 * room, so those rows carry their cause and are marked removable — the user
 * deletes them through `provider:remove`, and the next start can provision
 * the default room.
 */
import type {
  InactiveCliProviderInfo,
  ProviderConfig,
} from '../../shared/provider-types';
import { isSupportedChatCliCommand } from './factory';
import type { ProviderRestoreReport } from './provider-restore';
import type { ProviderRow } from './provider-repository';

export type StoredConfigRead =
  | { ok: true; config: ProviderConfig }
  | { ok: false; cause: string };

/** Parses a row's stored config JSON, reporting the parse error instead of throwing. */
export function readStoredProviderConfig(configJson: string): StoredConfigRead {
  try {
    return { ok: true, config: JSON.parse(configJson) as ProviderConfig };
  } catch (error) {
    return { ok: false, cause: error instanceof Error ? error.message : String(error) };
  }
}

/** The restore failure recorded for `providerId` this boot, if any. */
export function findRestoreFailure(
  report: ProviderRestoreReport,
  providerId: string,
): ProviderRestoreReport['failed'][number] | undefined {
  return report.failed.find((item) => item.providerId === providerId);
}

/**
 * Builds the exception list from the stored rows. `onUnreadableConfig` is
 * called for each row whose config JSON cannot be parsed, so the caller can
 * log it; the row is still listed (never dropped).
 */
export function listStoredProviderExceptions(
  rows: readonly ProviderRow[],
  report: ProviderRestoreReport,
  onUnreadableConfig: (providerId: string, cause: string) => void,
): InactiveCliProviderInfo[] {
  const exceptions: InactiveCliProviderInfo[] = [];
  for (const row of rows) {
    const failure = findRestoreFailure(report, row.id);
    const failureFields = {
      restoreFailureCause: failure?.cause ?? null,
      removable: failure !== undefined,
    };
    const read = readStoredProviderConfig(row.configJson);
    if (!read.ok) {
      onUnreadableConfig(row.id, read.cause);
      exceptions.push({
        id: row.id, displayName: row.displayName, command: null, reason: 'corrupt-config', ...failureFields,
      });
      continue;
    }
    const { config } = read;
    if (config.type === 'cli' && !isSupportedChatCliCommand(config.command)) {
      exceptions.push({
        id: row.id, displayName: row.displayName, command: config.command,
        reason: 'unsupported-command', ...failureFields,
      });
      continue;
    }
    if (failure === undefined) continue;
    exceptions.push({
      id: row.id, displayName: row.displayName,
      command: config.type === 'cli' ? config.command : null,
      reason: 'restore-failed', ...failureFields,
    });
  }
  return exceptions;
}
