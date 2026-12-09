/**
 * Codex model catalog override (spec 2026-12-09 §4.6, C1).
 *
 * codex-cli 0.174.0 turns tools on from the model info, not only from
 * feature flags: `tool_mode: "code_mode_only"`, `multi_agent_version: "v2"`
 * and `experimental_supported_tools` add code execution, sub-agents and
 * more. Feature flags removed only `clock/sleep` (experiment C, 2026-12-09,
 * fake Responses server). Sub-agent calls leave no trace in the JSONL
 * output, so the tools have to be removed, not watched.
 *
 * This module copies the user's own Codex model cache
 * (`<CODEX_HOME>/models_cache.json`, written by Codex itself), drops the
 * tool fields below from every model and writes the copy for
 * `-c model_catalog_json=<file>` (`providers/cli/chat-cli-isolation.ts`).
 * It lives with the other app-written files under `files/`. No model name is written in code; every
 * other field (including `priority` / `visibility`, which pick the default
 * model) is kept, so the user's default model does not change (measured:
 * still the same default model without `model` set).
 *
 * A missing or broken cache fails the call with `cli-model-catalog-missing`.
 * There is no fallback that runs Codex without the override.
 *
 * `models_cache.json` and `model_catalog_json` are internal Codex formats,
 * not public documentation: re-run experiment C whenever Codex updates.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AbsolutePath } from '../../shared/absolute-path';
import { joinAbsolute } from './absolute-path-node';
import { isPathWithin } from './path-within';
import { ProviderCallError } from '../providers/provider-call-error';

/** Codex home override env var (Codex's own name). */
const CODEX_HOME_ENV = 'CODEX_HOME';
/** Codex home under the user's home folder when the env var is not set. */
const CODEX_HOME_DEFAULT_DIR = '.codex';
/** Codex's own model cache file name. */
const CODEX_MODELS_CACHE_FILE = 'models_cache.json';

/**
 * Model fields that turn tools on (codex-cli 0.174.0, experiment C,
 * 2026-12-09). Each is deleted from every model of the copy.
 */
export const CODEX_TOOL_MODEL_FIELDS: readonly string[] = [
  'tool_mode',
  'multi_agent_version',
  'multi_agent_reasoning_effort',
  'apply_patch_tool_type',
];
/** Set to an empty list in every model of the copy (same experiment). */
export const CODEX_EXPERIMENTAL_TOOLS_FIELD = 'experimental_supported_tools';

const CATALOG_FILE_PREFIX = 'codex-catalog-';
const CATALOG_FILE_HASH_LENGTH = 32;
const CATALOG_FILE_EXTENSION = '.json';
/** Exactly the names {@link prepareCodexModelCatalog} writes. */
const CATALOG_FILE_NAME = new RegExp(
  `^${CATALOG_FILE_PREFIX}[0-9a-f]{${CATALOG_FILE_HASH_LENGTH}}\\${CATALOG_FILE_EXTENSION}$`);

/** The Codex model cache is missing, unreadable or not the expected shape. */
export class CodexModelCatalogMissingError extends ProviderCallError {
  constructor(readonly cachePath: string, reason: string) {
    super(`Codex model cache unusable (${reason}): ${cachePath}`, 'cli-model-catalog-missing', null);
    this.name = 'CodexModelCatalogMissingError';
  }
}

/** `<CODEX_HOME>/models_cache.json`, or `<home>/.codex/models_cache.json`. */
export function codexModelsCachePath(env: NodeJS.ProcessEnv = process.env, homeDir: string = os.homedir()): string {
  const home = env[CODEX_HOME_ENV]?.trim() ? env[CODEX_HOME_ENV] as string : path.join(homeDir, CODEX_HOME_DEFAULT_DIR);
  return path.join(home, CODEX_MODELS_CACHE_FILE);
}

/** WSL launcher, the same one `providers/cli/windows-command.ts` spawns. */
const WSL_EXE = 'wsl.exe';
/** Upper bound for the one-time WSL environment read. */
const WSL_ENV_READ_TIMEOUT_MS = 15_000;
/** Windows-side root of a WSL distro's file system. */
const WSL_UNC_ROOT = '\\\\wsl.localhost\\';
const wslCachePaths = new Map<string, string>();

/**
 * The model cache of the Codex that runs inside WSL distro `distro`
 * (spec 2026-12-09 §4.6, WSL). Reads that distro's own `CODEX_HOME` / `HOME`
 * once per distro and app run (`wsl.exe -d <distro> --exec env`, no shell)
 * and maps the Linux path to `\\wsl.localhost\<distro>\...`. The Windows
 * cache is never used for a WSL Codex. A failed read throws
 * {@link CodexModelCatalogMissingError}.
 */
export function wslCodexModelsCachePath(distro: string,
  readEnv: (distro: string) => string = readWslEnv): string {
  const cached = wslCachePaths.get(distro);
  if (cached) return cached;
  const label = path.win32.join(WSL_UNC_ROOT, distro);
  let envText: string;
  try {
    envText = readEnv(distro);
  } catch {
    throw new CodexModelCatalogMissingError(label, 'WSL environment not readable');
  }
  const env: Record<string, string> = {};
  for (const line of envText.split(/\r?\n/)) {
    const eq = line.indexOf('=');
    if (eq > 0) env[line.slice(0, eq)] = line.slice(eq + 1);
  }
  const home = env[CODEX_HOME_ENV]?.trim()
    || (env.HOME?.trim() ? path.posix.join(env.HOME.trim(), CODEX_HOME_DEFAULT_DIR) : '');
  if (!home.startsWith('/')) throw new CodexModelCatalogMissingError(label, 'WSL HOME not set');
  const linuxFile = path.posix.join(home, CODEX_MODELS_CACHE_FILE);
  const file = path.win32.join(label, ...linuxFile.split('/').filter((part) => part !== ''));
  wslCachePaths.set(distro, file);
  return file;
}

function readWslEnv(distro: string): string {
  return execFileSync(WSL_EXE, ['-d', distro, '--exec', 'env'],
    { encoding: 'utf8', timeout: WSL_ENV_READ_TIMEOUT_MS, windowsHide: true });
}

/** The cache with the tool fields removed from every model. Throws on a bad shape. */
export function stripCodexToolFields(cachePath: string, raw: string): { models: unknown[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CodexModelCatalogMissingError(cachePath, 'invalid JSON');
  }
  const models = typeof parsed === 'object' && parsed !== null ? (parsed as { models?: unknown }).models : undefined;
  if (!Array.isArray(models)) throw new CodexModelCatalogMissingError(cachePath, '"models" is not a list');
  return {
    models: models.map((model: unknown) => {
      if (typeof model !== 'object' || model === null) {
        throw new CodexModelCatalogMissingError(cachePath, 'a model entry is not an object');
      }
      const copy = Object.fromEntries(Object.entries(model as Record<string, unknown>)
        .filter(([field]) => !CODEX_TOOL_MODEL_FIELDS.includes(field)));
      copy[CODEX_EXPERIMENTAL_TOOLS_FIELD] = [];
      return copy;
    }),
  };
}

interface CatalogCacheEntry {
  sourcePath: string;
  sourceMtimeMs: number;
  file: AbsolutePath;
}
let lastCatalog: CatalogCacheEntry | null = null;

/**
 * Makes sure the override file for the current Codex model cache exists in
 * `dir` (the chat CLI instructions folder) and returns its path. Checked
 * every turn: a changed cache modification time builds a new file; the same
 * cache content is never written twice.
 */
export function prepareCodexModelCatalog(dir: AbsolutePath, cachePath: string = codexModelsCachePath()): AbsolutePath {
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(cachePath).mtimeMs;
  } catch {
    throw new CodexModelCatalogMissingError(cachePath, 'file not found');
  }
  if (lastCatalog && lastCatalog.sourcePath === cachePath && lastCatalog.sourceMtimeMs === mtimeMs
    && path.dirname(lastCatalog.file) === dir && fs.existsSync(lastCatalog.file)) {
    return lastCatalog.file;
  }
  let raw: string;
  try {
    raw = fs.readFileSync(cachePath, 'utf8');
  } catch {
    throw new CodexModelCatalogMissingError(cachePath, 'file not readable');
  }
  const stripped = stripCodexToolFields(cachePath, raw);
  const digest = createHash('sha256').update(raw).digest('hex').slice(0, CATALOG_FILE_HASH_LENGTH);
  const file = joinAbsolute(dir, `${CATALOG_FILE_PREFIX}${digest}${CATALOG_FILE_EXTENSION}`);
  fs.mkdirSync(dir, { recursive: true });
  // The folder must exist for the containment check (`isPathWithin`).
  if (!isPathWithin(dir, file)) throw new Error(`[codex-model-catalog] path escapes ${dir}: ${file}`);
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(stripped), 'utf8');
  lastCatalog = { sourcePath: cachePath, sourceMtimeMs: mtimeMs, file };
  return file;
}

/** Removes override files left by an earlier run (exact names only). */
export function resetCodexModelCatalogs(dir: AbsolutePath): void {
  lastCatalog = null;
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && CATALOG_FILE_NAME.test(entry.name)) fs.unlinkSync(path.join(dir, entry.name));
  }
}
