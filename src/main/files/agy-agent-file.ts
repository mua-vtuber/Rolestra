/**
 * agy (Antigravity CLI) agent files (spec 2026-12-09 §6).
 *
 * agy takes its chat persona as a named agent, not as a prompt file: the
 * `--agent <name>` flag picks `<cwd>/.agents/agents/<name>.md`. The agent
 * file turns off agy's default components and all tools, and its body is
 * the persona.
 *
 * Exception to the "instruction files live outside the CLI working folder"
 * rule (`chat-cli-instructions.ts`): agy looks up agent definitions only in
 * the working folder's `.agents/agents/`, so this one kind of file lives at
 * `<consensus>/.agents/agents/`. What keeps that safe:
 * - one name per room × character (vote × character) and persona,
 *   `rolestra-<sha256(scopeKey NUL persona) prefix>`, so two live clones
 *   never share a file;
 * - every leftover file is removed at app start ({@link resetAgyAgentFiles});
 * - a linked `.agents` or `agents` folder (symlink or junction) is refused;
 * - no chat CLI can read the folder: agy runs with no tools (agent file,
 *   strict tool permission, tool-call watch), Claude with `--tools ''`,
 *   Codex read-only with its tools removed.
 *
 * Lifecycle (same as `ChatCliInstructionFile`): written before the spawn that
 * needs it (again only if it went missing), deleted in the provider's
 * `cooldown()` — clone eviction, room archive/delete, app shutdown and the
 * end of each vote participant.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AbsolutePath } from '../../shared/absolute-path';
import { joinAbsolute } from './absolute-path-node';
import { isPathWithin } from './path-within';
import { ProviderCallError } from '../providers/provider-call-error';

/** Folder agy reads agent definitions from, relative to its working folder. */
const AGY_AGENTS_DIR_SEGMENTS = ['.agents', 'agents'] as const;
const AGY_AGENT_NAME_PREFIX = 'rolestra-';
const AGY_AGENT_HASH_LENGTH = 32;
const AGY_AGENT_FILE_EXTENSION = '.md';
const AGY_AGENT_DESCRIPTION = 'Rolestra chat persona';

/** Exactly the file names {@link agyAgentName} produces. */
const AGY_AGENT_FILE_NAME = new RegExp(
  `^${AGY_AGENT_NAME_PREFIX}[0-9a-f]{${AGY_AGENT_HASH_LENGTH}}\\${AGY_AGENT_FILE_EXTENSION}$`);

/**
 * A `.agents` / `agents` folder that is a link, or a file path outside it.
 * Cause `cli-failed`; the path goes to the log only.
 */
export class AgyAgentFolderUnsafeError extends ProviderCallError {
  constructor(readonly folder: string) {
    super(`[agy-agent-file] unsafe agent folder (link or outside the CLI working folder): ${folder}`,
      'cli-failed', null);
    this.name = 'AgyAgentFolderUnsafeError';
  }
}

/** `<consensus>/.agents/agents`. */
export function agyAgentsDir(consensusDir: AbsolutePath): AbsolutePath {
  return joinAbsolute(consensusDir, ...AGY_AGENTS_DIR_SEGMENTS);
}

/** Deterministic agent name for one chat scope and persona text. */
export function agyAgentName(scopeKey: string, persona: string): string {
  const digest = createHash('sha256').update(`${scopeKey}\0${persona}`).digest('hex');
  return `${AGY_AGENT_NAME_PREFIX}${digest.slice(0, AGY_AGENT_HASH_LENGTH)}`;
}

/** Agent file text: fixed app-made frontmatter, then the persona as is. */
export function agyAgentFileContent(agentName: string, persona: string): string {
  return [
    '---',
    `name: ${agentName}`,
    `description: ${AGY_AGENT_DESCRIPTION}`,
    'excludeDefaultComponents: true',
    'tools: []',
    '---',
    persona,
  ].join('\n');
}

/** Refuses a link at `.agents` or `agents`; a missing folder is fine. */
function assertNotLinked(consensusDir: AbsolutePath): void {
  let current: string = consensusDir;
  for (const segment of AGY_AGENTS_DIR_SEGMENTS) {
    current = path.join(current, segment);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new AgyAgentFolderUnsafeError(current);
  }
}

/**
 * Removes agent files left by an earlier run (each belongs to a live CLI
 * clone, so none is in use at startup). Only regular files named exactly
 * `rolestra-<32 hex>.md` are deleted; folders, links and other files stay.
 * A missing folder is left missing. A linked folder is not entered.
 */
export function resetAgyAgentFiles(consensusDir: AbsolutePath): void {
  const dir = agyAgentsDir(consensusDir);
  if (!fs.existsSync(dir)) return;
  assertNotLinked(consensusDir);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && AGY_AGENT_FILE_NAME.test(entry.name)) {
      fs.unlinkSync(path.join(dir, entry.name));
    }
  }
}

/** The one agy agent file a CLI provider instance owns at a time. */
export class AgyAgentFile {
  private current: AbsolutePath | null = null;

  /**
   * Makes sure this scope's agent file holds `persona` before a spawn and
   * returns the agent name. Writes only when the file is new for this owner
   * or went missing; a different name replaces (and deletes) the old file.
   */
  prepare(consensusDir: AbsolutePath, scopeKey: string, persona: string): string {
    if (!persona.trim()) throw new Error('Scoped chat CLI requires a nonempty persona');
    const agentName = agyAgentName(scopeKey, persona);
    const dir = agyAgentsDir(consensusDir);
    const file = joinAbsolute(dir, `${agentName}${AGY_AGENT_FILE_EXTENSION}`);
    if (!isPathWithin(consensusDir, file) || path.dirname(file) !== dir) {
      throw new AgyAgentFolderUnsafeError(dir);
    }
    assertNotLinked(consensusDir);
    if (this.current !== null && this.current !== file) this.discard();
    if (this.current !== file || !fs.existsSync(file)) {
      fs.mkdirSync(dir, { recursive: true });
      // A link created between the check and mkdir is caught here.
      assertNotLinked(consensusDir);
      fs.writeFileSync(file, agyAgentFileContent(agentName, persona), 'utf8');
      this.current = file;
    }
    return agentName;
  }

  /** Deletes the owned file. A failed delete throws; the next start's reset removes it. */
  discard(): void {
    const file = this.current;
    if (file === null) return;
    this.current = null;
    fs.rmSync(file, { force: true });
  }
}
