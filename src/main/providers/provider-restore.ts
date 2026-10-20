/**
 * Provider Restore — restores persisted providers from DB on app startup.
 *
 * Reads all rows from the `providers` table and re-creates live provider
 * instances via the factory, then registers them in the in-memory registry.
 *
 * Called once during app boot, after migrations and before IPC handlers,
 * with the boot logger (`bootstrap/foundation.ts`), which exists by then.
 */

import type { ProviderConfig } from '../../shared/provider-types';
import type { RoleId } from '../../shared/role-types';
import { loadAllProviders } from './provider-repository';
import { parseDepartmentHeadMap } from './department-head-map';
import { createProvider, isSupportedChatCliCommand } from './factory';
import { providerRegistry } from './registry';
import { resolveStoredApiKey } from './api-key-resolver';
import { maskSecrets } from '../log/mask-secrets';
import type { StructuredLogger } from '../log/structured-logger';
import { LOG_ERROR_CAUSE_MAX_CHARS } from '../channels/chat-limits';

/**
 * R12-S: providers.roles 컬럼 (JSON-serialized RoleId[]) 를 파싱한다.
 * JSON 손상 시 silent fallback 금지 — providerId 와 원본 문자열을 포함한
 * loud throw 로 사용자에게 정확한 위치를 알린다 (CLAUDE.md 절대 규칙).
 */
function parseRoles(rolesJson: string, providerId: string): RoleId[] {
  try {
    const arr = JSON.parse(rolesJson);
    if (!Array.isArray(arr)) {
      throw new Error(`roles JSON is not an array: ${rolesJson}`);
    }
    return arr as RoleId[];
  } catch (err) {
    throw new Error(
      `[provider-restore] failed to parse providers.roles for ${providerId}: ${rolesJson}. ` +
        `Cause: ${(err as Error).message}`,
    );
  }
}

/**
 * R12-S: providers.skill_overrides 컬럼 (JSON-serialized
 * Record<RoleId, string> | null) 를 파싱한다. NULL 은 정상 (default
 * 카탈로그 사용 의미). 그 외 손상은 throw.
 */
function parseSkillOverrides(
  json: string | null,
  providerId: string,
): Partial<Record<RoleId, string>> | null {
  if (json === null) return null;
  try {
    const obj = JSON.parse(json);
    if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
      throw new Error(`skill_overrides JSON is not an object: ${json}`);
    }
    return obj as Partial<Record<RoleId, string>>;
  } catch (err) {
    throw new Error(
      `[provider-restore] failed to parse providers.skill_overrides for ${providerId}: ${json}. ` +
        `Cause: ${(err as Error).message}`,
    );
  }
}

/**
 * What one boot's restore did, by providerId (spec 2026-10-20 4-3).
 * `skipped` rows are kept on purpose (an unsupported CLI registration stays
 * stored for display); `failed` rows hit an error. Each failure keeps the
 * same masked, length-capped cause the log records, so settings can show it
 * next to the stored row and offer to delete it.
 */
export interface ProviderRestoreReport {
  restored: string[];
  skipped: Array<{ providerId: string; reason: 'unsupported_cli' }>;
  failed: Array<{ providerId: string; cause: string }>;
}

export type ProviderRestoreLogger = Pick<StructuredLogger, 'warn' | 'error'>;

/**
 * Restore all providers from DB into the in-memory registry. One row's
 * failure does not stop the others: it is logged through `logger` and listed
 * in the report's `failed`, so callers can refuse work that needs every AI.
 */
export function restoreProvidersFromDb(logger: ProviderRestoreLogger): ProviderRestoreReport {
  const report: ProviderRestoreReport = { restored: [], skipped: [], failed: [] };
  const rows = loadAllProviders();
  if (rows.length === 0) return report;

  console.log(`[provider-restore] Restoring ${rows.length} provider(s) from DB...`);

  for (const row of rows) {
    try {
      const config = JSON.parse(row.configJson) as ProviderConfig;
      if (config.type === 'cli' && !isSupportedChatCliCommand(config.command)) {
        logger.warn({
          component: 'provider-restore',
          action: 'unsupported-cli-skip',
          result: 'failure',
          metadata: { providerId: row.id, command: config.command },
        });
        report.skipped.push({ providerId: row.id, reason: 'unsupported_cli' });
        continue;
      }
      // F3 STEP 3b: no `persona` passed — nothing reads BaseProvider.persona
      // any more (see factory.ts's CreateProviderOptions doc for the full
      // chain that was removed). `row.persona` stays in the DB row
      // untouched; this restore path just no longer copies it into memory.
      const provider = createProvider({
        id: row.id,
        displayName: row.displayName,
        config,
        resolveApiKey: resolveStoredApiKey,
        roles: parseRoles(row.roles, row.id),
        skill_overrides: parseSkillOverrides(row.skillOverrides, row.id),
        isDepartmentHead: parseDepartmentHeadMap(row.isDepartmentHead, row.id),
      });

      providerRegistry.register(provider);
      report.restored.push(row.id);
      // Warmup in background
      void provider.warmup();

      console.log(`[provider-restore] Restored: ${row.displayName} (${row.id})`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const cause = maskSecrets(message).slice(0, LOG_ERROR_CAUSE_MAX_CHARS);
      logger.error({
        component: 'provider-restore',
        action: 'restore-failed',
        result: 'failure',
        metadata: { providerId: row.id, cause },
      });
      report.failed.push({ providerId: row.id, cause });
    }
  }
  return report;
}
