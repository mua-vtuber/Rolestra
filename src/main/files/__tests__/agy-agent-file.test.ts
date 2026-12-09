import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { asAbsolutePath, type AbsolutePath } from '../../../shared/absolute-path';
import { createTmpDir } from '../../../test-utils/integration-helpers';
import {
  AgyAgentFile, AgyAgentFolderUnsafeError, agyAgentName, agyAgentsDir, resetAgyAgentFiles,
} from '../agy-agent-file';

describe('agy agent files (spec 2026-12-09 §6)', () => {
  let root: AbsolutePath;
  let consensus: AbsolutePath;

  beforeEach(() => {
    root = createTmpDir('rolestra-agy-agent-');
    consensus = asAbsolutePath(path.join(root, 'consensus'), 'test');
    mkdirSync(consensus, { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const fileOf = (name: string): string => path.join(agyAgentsDir(consensus), `${name}.md`);

  it('writes fixed frontmatter and the persona under <consensus>/.agents/agents', () => {
    const name = new AgyAgentFile().prepare(consensus, 'room:alice', 'You are Alice.\n---\nStay kind.');
    expect(name).toMatch(/^rolestra-[0-9a-f]{32}$/);
    expect(name).toBe(agyAgentName('room:alice', 'You are Alice.\n---\nStay kind.'));
    expect(readFileSync(fileOf(name), 'utf8')).toBe([
      '---', `name: ${name}`, 'description: Rolestra chat persona', 'excludeDefaultComponents: true', 'tools: []',
      '---', 'You are Alice.\n---\nStay kind.',
    ].join('\n'));
  });

  it('names differ per scope and persona', () => {
    const a = agyAgentName('room:alice', 'P');
    expect(agyAgentName('room:bob', 'P')).not.toBe(a);
    expect(agyAgentName('room:alice', 'Q')).not.toBe(a);
  });

  it('reuses the same file for the same scope, rewrites it when it went missing', () => {
    const owner = new AgyAgentFile();
    const name = owner.prepare(consensus, 'room:alice', 'P');
    writeFileSync(fileOf(name), 'changed by hand');
    expect(owner.prepare(consensus, 'room:alice', 'P')).toBe(name);
    expect(readFileSync(fileOf(name), 'utf8')).toBe('changed by hand');
    rmSync(fileOf(name));
    owner.prepare(consensus, 'room:alice', 'P');
    expect(readFileSync(fileOf(name), 'utf8')).toContain('\nP');
  });

  it('deletes the old file when the persona changes, and on discard', () => {
    const owner = new AgyAgentFile();
    const first = owner.prepare(consensus, 'room:alice', 'P');
    const second = owner.prepare(consensus, 'room:alice', 'Q');
    expect(existsSync(fileOf(first))).toBe(false);
    expect(existsSync(fileOf(second))).toBe(true);
    owner.discard();
    expect(existsSync(fileOf(second))).toBe(false);
  });

  it('refuses an empty persona', () => {
    expect(() => new AgyAgentFile().prepare(consensus, 'room:alice', '  '))
      .toThrow('Scoped chat CLI requires a nonempty persona');
  });

  it('refuses a linked .agents folder', () => {
    const elsewhere = path.join(root, 'elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, path.join(consensus, '.agents'), 'junction');
    expect(() => new AgyAgentFile().prepare(consensus, 'room:alice', 'P')).toThrow(AgyAgentFolderUnsafeError);
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it('startup reset deletes exactly the app-made names and creates nothing', () => {
    resetAgyAgentFiles(consensus);
    expect(existsSync(path.join(consensus, '.agents'))).toBe(false);

    const dir = agyAgentsDir(consensus);
    mkdirSync(path.join(dir, 'rolestra-0123456789abcdef0123456789abcdef.md-folder'), { recursive: true });
    const keep = ['user-agent.md', 'rolestra-short.md', 'rolestra-0123456789ABCDEF0123456789ABCDEF.md',
      'rolestra-0123456789abcdef0123456789abcdef.txt'];
    for (const name of keep) writeFileSync(path.join(dir, name), 'x');
    writeFileSync(path.join(dir, 'rolestra-0123456789abcdef0123456789abcdef.md'), 'x');
    resetAgyAgentFiles(consensus);
    expect(readdirSync(dir).sort()).toEqual(
      [...keep, 'rolestra-0123456789abcdef0123456789abcdef.md-folder'].sort());
  });
});
