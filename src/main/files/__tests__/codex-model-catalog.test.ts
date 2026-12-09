import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { asAbsolutePath, type AbsolutePath } from '../../../shared/absolute-path';
import { createTmpDir } from '../../../test-utils/integration-helpers';
import {
  CodexModelCatalogMissingError, codexModelsCachePath, prepareCodexModelCatalog, resetCodexModelCatalogs,
  wslCodexModelsCachePath,
} from '../codex-model-catalog';

const CACHE = {
  fetched_at: 'x',
  models: [{
    slug: 'model-a', priority: 1, visibility: 'list', tool_mode: 'code_mode_only', multi_agent_version: 'v2',
    multi_agent_reasoning_effort: 'low', apply_patch_tool_type: 'freeform', experimental_supported_tools: ['spawn_agent'],
  }],
};

describe('Codex model catalog override (spec 2026-12-09 C1)', () => {
  let root: AbsolutePath;
  let dir: AbsolutePath;
  let cache: string;

  beforeEach(() => {
    root = createTmpDir('rolestra-codex-catalog-');
    dir = asAbsolutePath(path.join(root, 'chat-cli-instructions'), 'test');
    cache = path.join(root, 'codex-home', 'models_cache.json');
    mkdirSync(path.dirname(cache), { recursive: true });
    resetCodexModelCatalogs(dir);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('reads a WSL Codex cache from inside that distro, once per distro', () => {
    let calls = 0;
    const readEnv = (distro: string): string => {
      calls += 1;
      return distro === 'Ub-A' ? ['PATH=/bin', 'HOME=/home/u', ''].join('\n')
        : ['CODEX_HOME=/opt/cx', 'HOME=/home/v', ''].join('\r\n');
    };
    const unc = (...parts: string[]): string => path.win32.join('\\\\wsl.localhost\\', ...parts);
    const expectedA = unc('Ub-A', 'home', 'u', '.codex', 'models_cache.json');
    expect(expectedA.startsWith('\\\\wsl.localhost\\Ub-A\\')).toBe(true);
    expect(wslCodexModelsCachePath('Ub-A', readEnv)).toBe(expectedA);
    expect(wslCodexModelsCachePath('Ub-A', readEnv)).toBe(expectedA);
    expect(calls).toBe(1);
    expect(wslCodexModelsCachePath('Ub-B', readEnv)).toBe(unc('Ub-B', 'opt', 'cx', 'models_cache.json'));
  });

  it('fails loudly when the WSL environment cannot be read or has no HOME', () => {
    expect(() => wslCodexModelsCachePath('Ub-C', () => { throw new Error('no wsl'); })).toThrow(CodexModelCatalogMissingError);
    expect(() => wslCodexModelsCachePath('Ub-D', () => 'PATH=/bin\n')).toThrow(CodexModelCatalogMissingError);
  });

  it('finds the cache under CODEX_HOME, else <home>/.codex', () => {
    expect(codexModelsCachePath({ CODEX_HOME: 'C:/codex' }, 'C:/home')).toBe(path.join('C:/codex', 'models_cache.json'));
    expect(codexModelsCachePath({}, 'C:/home')).toBe(path.join('C:/home', '.codex', 'models_cache.json'));
  });

  it('drops the tool fields, empties experimental tools and keeps everything else', () => {
    writeFileSync(cache, JSON.stringify(CACHE));
    const file = prepareCodexModelCatalog(dir, cache);
    expect(path.dirname(file)).toBe(dir);
    expect(path.basename(file)).toMatch(/^codex-catalog-[0-9a-f]{32}\.json$/);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      models: [{ slug: 'model-a', priority: 1, visibility: 'list', experimental_supported_tools: [] }],
    });
  });

  it('does not rewrite the copy for the same cache, and builds a new one when the cache changes', () => {
    writeFileSync(cache, JSON.stringify(CACHE));
    const first = prepareCodexModelCatalog(dir, cache);
    const written = statSync(first).mtimeMs;
    utimesSync(cache, new Date(Date.now() + 5_000), new Date(Date.now() + 5_000));
    expect(prepareCodexModelCatalog(dir, cache)).toBe(first);
    expect(statSync(first).mtimeMs).toBe(written);

    writeFileSync(cache, JSON.stringify({ models: [{ slug: 'model-b' }] }));
    utimesSync(cache, new Date(Date.now() + 10_000), new Date(Date.now() + 10_000));
    const second = prepareCodexModelCatalog(dir, cache);
    expect(second).not.toBe(first);
    expect(JSON.parse(readFileSync(second, 'utf8'))).toEqual({ models: [{ slug: 'model-b', experimental_supported_tools: [] }] });
  });

  it.each([
    ['missing', null],
    ['broken JSON', '{nope'],
    ['models not a list', JSON.stringify({ models: {} })],
    ['model not an object', JSON.stringify({ models: [1] })],
  ])('fails with cli-model-catalog-missing when the cache is %s', (_label, body) => {
    if (body !== null) writeFileSync(cache, body);
    let caught: unknown;
    try { prepareCodexModelCatalog(dir, cache); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(CodexModelCatalogMissingError);
    expect((caught as CodexModelCatalogMissingError).failureCause).toBe('cli-model-catalog-missing');
  });

  it('startup reset deletes only catalog copies', () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `codex-catalog-${'a'.repeat(32)}.json`), '{}');
    writeFileSync(path.join(dir, 'codex-catalog-x.json'), '{}');
    writeFileSync(path.join(dir, `${'b'.repeat(32)}.md`), 'persona');
    resetCodexModelCatalogs(dir);
    expect(readdirSync(dir).sort()).toEqual([`${'b'.repeat(32)}.md`, 'codex-catalog-x.json']);
  });
});
