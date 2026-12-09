/**
 * IPC channels of the app shell, AI setup, settings, the user's nickname,
 * member profiles and notifications (split out of `ipc-types.ts`, whose
 * `IpcChannelMap` joins this map with the chat channels).
 */
import type {
  ApiKeyCleanup, ApiProviderConfig, CliProviderConfig, ProviderInfo, InactiveCliProviderInfo,
  ModelListFailureReason,
} from './provider-types';
import type { SettingsConfig, SettingsCorruptionInfo } from './config-types';
import type { LocalAiDetection } from './local-ai-types';
import type { AppLocale } from './locale-types';
import type { UserNicknameState } from './user-profile-types';
import type {
  AvatarUploadRequest, AvatarUploadResponse, MemberProfile, MemberView, WorkStatus,
} from './member-profile-types';
import type { NotificationPrefs, ChatNotificationKind } from './notification-types';

export interface DetectedCli {
  command: string;
  displayName: string;
  version?: string;
  path: string;
  wslDistro?: string;
}

/**
 * The settings the renderer may change: the language only. The Ollama
 * address main detects with is never renderer-writable (QA Minor 1) — it
 * comes from the settings file or `OLLAMA_HOST`.
 */
export type ChatSettingsPatch = Partial<Pick<SettingsConfig, 'language'>>;

export type NotificationPrefsPatch = Partial<{
  [K in ChatNotificationKind]: Partial<{ enabled: boolean; soundEnabled: boolean }>;
}>;

export type SetupIpcChannelMap = {
  'app:ping': {
    request: undefined;
    response: { pong: true; timestamp: number };
  };
  'app:get-info': {
    request: undefined;
    response: { name: string; version: string };
  };
  'arena-root:get': {
    request: undefined;
    response: { path: string };
  };
  /**
   * Opens the ArenaRoot (conversation-log folder) in the OS file manager.
   * No path in the request — main opens only the folder it resolved
   * (spec 2026-10-01-messenger-redesign.md R5-3).
   */
  'arena-root:open-folder': {
    request: undefined;
    response: { success: true };
  };
  'provider:list': {
    request: undefined;
    response: { providers: ProviderInfo[] };
  };
  'provider:add': {
    // F3 (QA defect 1, spec 2026-09-29-ai-setup-and-character.md): `persona`
    // was removed — the character sheet (MemberProfile.characterSheet,
    // migration 034) is the ONLY editable persona surface now. A new
    // provider's `providers.persona` column stays empty (the column
    // itself is kept for history; `provider:add` just never populates it).
    /** CLI or API only — a local AI is added through `provider:add-local`. */
    request: { displayName: string; config: ApiProviderConfig | CliProviderConfig };
    response: { provider: ProviderInfo };
  };
  'provider:remove': {
    request: { id: string };
    /** `apiKeyCleanup` is null for an AI without an API key (CLI / local). */
    response: { success: true; apiKeyCleanup: ApiKeyCleanup | null };
  };
  /**
   * Points an API AI at a key stored under `apiKeyRef` (via
   * `config:set-secret`) and releases the previous key unless another AI
   * shares it. Only refs cross IPC, never key text.
   */
  'provider:replace-api-key': {
    request: { id: string; apiKeyRef: string };
    response: { provider: ProviderInfo; previousKeyCleanup: ApiKeyCleanup };
  };
  'provider:validate': {
    request: { id: string };
    response: { valid: boolean; message?: string };
  };
  'provider:detect-cli': {
    request: undefined;
    response: { detected: DetectedCli[] };
  };
  /**
   * Local Ollama status for the AI add dialog (spec 2026-10-01 R6-3). Main
   * resolves the address (settings → OLLAMA_HOST → default); the request
   * carries none. Failures are statuses with causes, never an empty list.
   */
  'provider:detect-local': {
    request: undefined;
    response: { detection: LocalAiDetection };
  };
  /**
   * Adds an installed Ollama model as a local AI at the address main
   * resolves and re-checks; only this channel marks the AI as confirmed
   * Ollama (`LocalProviderConfig.confirmedServer`).
   */
  'provider:add-local': {
    request: { displayName: string; model: string };
    response: { provider: ProviderInfo };
  };
  'provider:list-inactive-cli': {
    request: undefined;
    response: { inactive: InactiveCliProviderInfo[] };
  };
  'provider:list-models': {
    // API providers only, and only with a stored key: there is no keyless
    // or CLI model list (spec 2026-12-09 M1/C4).
    request: { key: string; apiKeyRef: string };
    // F1-6: a live-fetch failure is a FIRST-CLASS success response (never a
    // thrown/rejected promise) so the renderer distinguishes "wrong key"
    // from "service unreachable" from "bad response body" instead of
    // falling back to an empty list — main stores only the reason CODE,
    // never a sentence (ModelListFailureReason, provider-types.ts).
    response:
      | { ok: true; models: string[] }
      | { ok: false; reason: ModelListFailureReason };
  };
  'config:get-language': {
    request: undefined;
    response: { language: AppLocale };
  };
  'config:update-settings': {
    request: { patch: ChatSettingsPatch };
    response: { settings: SettingsConfig };
  };
  'config:set-secret': {
    request: { key: string; value: string };
    response: { success: true };
  };
  'config:delete-secret': {
    request: { key: string };
    response: { success: true };
  };
  'config:take-startup-diagnostics': {
    request: undefined;
    response: { settingsCorruption: SettingsCorruptionInfo | null };
  };
  /** The user's nickname and the name models see (spec 2026-10-22 user-nickname §5). */
  'user:get-nickname': {
    request: undefined;
    response: UserNicknameState;
  };
  /** Saves or clears (`null`) the nickname after the name collision checks. */
  'user:set-nickname': {
    request: { nickname: string | null };
    response: UserNicknameState;
  };
  'member:list': {
    request: undefined;
    response: { members: MemberView[] };
  };
  'member:get-profile': {
    request: { providerId: string };
    response: { profile: MemberProfile };
  };
  'member:update-profile': {
    request: { providerId: string; patch: Partial<Pick<MemberProfile,
      'characterSheet' | 'avatarKind' | 'avatarData'
    >> };
    response: { profile: MemberProfile };
  };
  'member:rename': {
    request: { providerId: string; displayName: string };
    response: { provider: ProviderInfo };
  };
  'member:reconnect': {
    request: { providerId: string };
    response: { status: WorkStatus };
  };
  'member:list-avatars': {
    request: undefined;
    response: { avatars: Array<{ key: string; label: string }> };
  };
  'member:pick-avatar-file': {
    request: undefined;
    response: { sourcePath: string | null };
  };
  'member:upload-avatar': {
    request: AvatarUploadRequest;
    response: AvatarUploadResponse;
  };
  'notification:get-prefs': {
    request: undefined;
    response: { prefs: NotificationPrefs };
  };
  'notification:update-prefs': {
    request: { patch: NotificationPrefsPatch };
    response: { prefs: NotificationPrefs };
  };
  'notification:test': {
    request: { kind: ChatNotificationKind };
    response: { success: true };
  };
  'notification:set-locale': {
    request: { locale: 'ko' | 'en' };
    response: { locale: 'ko' | 'en' };
  };
};
