/**
 * The CLI identity of a stored CLI command (`CliProviderConfig.command`):
 * its last path segment, lower-cased, without a Windows launcher extension
 * (`.cmd` / `.exe` / `.bat`). `C:\tools\Claude.cmd` and `/usr/bin/claude`
 * are both `claude`.
 *
 * Shared so main (`providers/factory.ts`, supported-CLI check and
 * capabilities) and the renderer (settings connection labels) read a
 * command the same way. Pure string work — no `node:path`, which the
 * renderer cannot import.
 */
export function cliCommandKey(command: string): string {
  const segments = command.split(/[\\/]/);
  const last = segments[segments.length - 1] ?? command;
  return last.toLowerCase().replace(/\.(cmd|exe|bat)$/i, '');
}

/**
 * The chat CLIs the app can drive, by command key. One list for main
 * (`providers/factory.ts` supported-CLI check, `cli-detect-handler.ts`
 * detection catalog) and the renderer (AI add dialog) — QA Minor 10.
 */
export const SUPPORTED_CHAT_CLI_COMMANDS = ['claude', 'codex', 'agy'] as const;

export type SupportedChatCli = (typeof SUPPORTED_CHAT_CLI_COMMANDS)[number];

export function isSupportedChatCliKey(key: string): key is SupportedChatCli {
  return (SUPPORTED_CHAT_CLI_COMMANDS as readonly string[]).includes(key);
}

/**
 * The terminal command that logs each supported chat CLI in again (spec
 * 2026-10-08 F3, `cli-login-required` notice). Commands are not translated,
 * so they live here rather than in the i18n catalogs.
 */
export const CLI_LOGIN_COMMANDS: Readonly<Record<SupportedChatCli, string>> = {
  claude: 'claude auth login',
  codex: 'codex login',
  // agy has no login subcommand: run without arguments, it signs in from its
  // interactive screen (spec 2026-12-09 Q2, planner default; not verified).
  agy: 'agy',
};
