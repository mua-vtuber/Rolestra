import { describe, expect, it } from 'vitest';
import { chatCliInstructionArgs, chatCliIsolationArgs } from '../chat-cli-isolation';
import {
  AntigravityPermissionAdapter,
  ClaudePermissionAdapter,
  CodexPermissionAdapter,
} from '../permission-adapter';

const CWD = 'C:\\Users\\Example\\Rolestra\\consensus';
const INSTRUCTION_FILE = 'C:\\Users\\Example\\AppData\\Rolestra\\chat-cli-instructions\\abc.md';
const CATALOG_FILE = 'C:\\Users\\Example\\AppData\\Rolestra\\chat-cli-instructions\\codex-catalog-abc.json';
const AGENT_NAME = 'rolestra-0123456789abcdef0123456789abcdef';

describe('scoped Codex project trust', () => {
  it.each([
    'C:\\Users\\Example\\chat room',
    '/mnt/c/Users/Example/chat room',
    'C:\\Users\\Example\\say "hello"',
  ])('marks the exact CLI-visible cwd untrusted: %s', (cwd) => {
    const args = chatCliIsolationArgs(new CodexPermissionAdapter(), cwd, { codexModelCatalogFile: CATALOG_FILE });
    expect(args).toContain(`projects.${JSON.stringify(cwd)}.trust_level="untrusted"`);
  });
});

describe('chat CLI isolation + instruction argv snapshots (spec 2026-12-09 §8)', () => {
  it('Claude', () => {
    const adapter = new ClaudePermissionAdapter();
    expect([...chatCliIsolationArgs(adapter, CWD), ...chatCliInstructionArgs(adapter, INSTRUCTION_FILE)])
      .toMatchSnapshot();
  });

  it('Codex', () => {
    const adapter = new CodexPermissionAdapter();
    const argv = [
      ...chatCliIsolationArgs(adapter, CWD, { codexModelCatalogFile: CATALOG_FILE }),
      ...chatCliInstructionArgs(adapter, INSTRUCTION_FILE),
    ];
    expect(argv).toMatchSnapshot();
    expect(argv).toContain('features.sleep_tool=false');
    expect(argv).toContain('features.multi_agent=false');
    expect(argv).not.toContain('features.skill_search=false');
    expect(argv).toContain('include_apply_patch_tool=false');
    expect(argv).toContain(`model_catalog_json=${JSON.stringify(CATALOG_FILE)}`);
  });

  it('agy', () => {
    const adapter = new AntigravityPermissionAdapter();
    const argv = [...chatCliIsolationArgs(adapter, CWD), ...chatCliInstructionArgs(adapter, AGENT_NAME)];
    expect(argv).toMatchSnapshot();
    expect(argv).toEqual([
      '--settings', '{"toolPermission":"strict"}', '--disable-slash-commands', '--agent', AGENT_NAME,
    ]);
  });

  it('refuses a Codex chat without the model catalog override', () => {
    expect(() => chatCliIsolationArgs(new CodexPermissionAdapter(), CWD))
      .toThrow(/model catalog override/);
  });
});
