/**
 * Zod validation schemas for critical IPC channels.
 *
 * These schemas are applied in BOTH development and production modes
 * to ensure type safety for security-sensitive operations.
 *
 * The active chat router also validates its non-critical channel schemas
 * in production before dispatch.
 *
 * D1 (2026-09-28): this file used to also carry zod schemas for every
 * pivot-era work-automation channel (project/handoff/meeting-review/
 * design-checkpoint/meeting(SSM)/approval/queue/dashboard/onboarding/
 * execution/opinion-gather-tally-quickVote-freeDiscussion/run-steps —
 * 75 exports total). None of those channels are registered in
 * `LIVE_IPC_CHANNELS` (src/shared/ipc-types.ts) or wired in
 * src/main/ipc/router.ts, and grepping the whole repo found zero
 * importers of any of those schema exports outside this file (a few
 * were only *mentioned in comments* elsewhere, which is not a real
 * consumer). They were removed along with their shared helper schemas
 * (step1/step25/step3 opinion payload schemas, the opinion response
 * envelope builder, the onboarding step/selection/state schemas, etc.).
 * Only schemas actually referenced by `v3ChannelSchemas` below (the
 * router/handler wiring surface) or by `criticalChannelSchemas` survive.
 */

import { z } from 'zod';
import type { IpcChannel } from './ipc-types';
import { PROVIDER_DISPLAY_NAME_MAX_LENGTH } from './provider-types';
import { MEMBER_CHARACTER_SHEET_MAX_LENGTH } from './member-profile-types';
import { validateUserNickname } from './user-profile-types';
import { APP_LOCALES } from './locale-types';
import { CHAT_ROOM_MAX_PARTICIPANTS, ROOM_CUSTOM_PERSONA_MAX_CHARS } from './chat-room-types';
import { CHAT_USER_MESSAGE_MAX_CHARS } from './chat-message-limits';
import { roomControlRejectedMessage } from './room-control-types';
import {
  AUTO_ROUND_LIMIT_MAX,
  PROGRESSION_MODES,
  WHISPER_VISIBILITIES,
} from './room-options-types';
import { ROOM_SEATS } from './room-seat-types';
import {
  CHAT_VOTE_QUESTION_MAX_CHARS, CHAT_VOTE_USER_REASON_MAX_CHARS, CHAT_VOTE_VALUES,
} from './chat-vote-types';

/** Safe key pattern — alphanumeric, hyphens, underscores, dots. */
const safeKeyPattern = /^[a-zA-Z0-9_.-]{1,128}$/;

/** Schemas for channels that handle secrets, execution, or system-level ops. */
export const criticalChannelSchemas = {
  'config:set-secret': z.object({
    key: z.string().regex(safeKeyPattern, 'Invalid secret key format'),
    value: z.string().min(1, 'Secret value must not be empty').max(8192),
  }),
  'config:delete-secret': z.object({
    key: z.string().regex(safeKeyPattern, 'Invalid secret key format'),
  }),
  // CLI or API only: a local AI is added through provider:add-local, where
  // main finds the Ollama address and sets the Ollama confirmation itself.
  'provider:add': z.object({
    displayName: z.string().trim().min(1).max(PROVIDER_DISPLAY_NAME_MAX_LENGTH),
    config: z.discriminatedUnion('type', [
      z.object({
        type: z.literal('api'),
        endpoint: z.url().max(2048),
        apiKeyRef: z.string().regex(safeKeyPattern),
        model: z.string().min(1).max(256),
      }),
      z.object({
        type: z.literal('cli'),
        command: z.string().min(1).max(2048),
        args: z.array(z.string().max(4096)).max(64),
        inputFormat: z.enum(['stdin-json', 'args', 'pipe']),
        outputFormat: z.enum(['stream-json', 'jsonl', 'raw-stdout']),
        sessionStrategy: z.enum(['persistent', 'per-turn']),
        hangTimeout: z.object({
          first: z.number().int().positive(),
          subsequent: z.number().int().positive(),
        }),
        model: z.string().min(1).max(256),
        wslDistro: z.string().min(1).max(128).optional(),
      }),
    ]),
  }),
  // 2026-10-01 R6-3: the renderer sends a name and an installed model only;
  // main resolves the Ollama address itself, so an address field is refused.
  'provider:add-local': z.strictObject({
    displayName: z.string().trim().min(1).max(PROVIDER_DISPLAY_NAME_MAX_LENGTH),
    model: z.string().min(1).max(256),
  }),
  'provider:remove': z.object({
    id: z.string().min(1).max(128),
  }),
  // R5-5: only the ref of a key already stored via config:set-secret.
  'provider:replace-api-key': z.object({
    id: z.string().min(1).max(128),
    apiKeyRef: z.string().regex(safeKeyPattern, 'Invalid secret key format'),
  }),
  // R5-3: main opens the folder it resolved itself — no payload accepted.
  'arena-root:open-folder': z.undefined(),
} as const;

// ──────────────────────────────────────────────────────────────────
// v3 (Rolestra) chat-app domain schemas — per-channel schemas actually
// referenced by v3ChannelSchemas below. External consumers (router/
// handlers/tests) may import these directly or via v3ChannelSchemas
// for channel-keyed lookup.
// ──────────────────────────────────────────────────────────────────

/** Participants of `room:create` and `room:invite` (spec 2026-10-20 7-7): 1..cap, unique providers. */
const chatRoomParticipantsSchema = z.array(z.object({
  providerId: z.string().min(1).max(128),
  personaSource: z.enum(['default', 'custom']),
  customPersona: z.string().trim().min(1).max(ROOM_CUSTOM_PERSONA_MAX_CHARS).optional(),
})).min(1).max(CHAT_ROOM_MAX_PARTICIPANTS).refine(
  (items) => new Set(items.map((item) => item.providerId)).size === items.length,
  { message: 'room participants must be unique' },
);

export const messageAppendSchema = z.strictObject({
  channelId: z.string().min(1).max(128),
  content: z.string().min(1).max(CHAT_USER_MESSAGE_MAX_CHARS),
  mentions: z.array(z.string().min(1).max(128)).max(64).optional(),
});

export const messageSearchSchema = z.object({
  query: z.string().min(1).max(1000),
  scope: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('channel'), channelId: z.string().min(1).max(128) }),
    z.strictObject({ kind: z.literal('chats') }),
  ]),
  limit: z.number().int().positive().max(500).optional(),
});

export const memberUploadAvatarSchema = z.object({
  providerId: z.string().min(1).max(128),
  sourcePath: z.string().min(1).max(4096),
});

const notificationPrefValueSchema = z
  .object({
    enabled: z.boolean().optional(),
    soundEnabled: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'pref patch must not be empty' });

export const notificationUpdatePrefsSchema = z.object({
  patch: z
    .strictObject({
      new_message: notificationPrefValueSchema.optional(),
      error: notificationPrefValueSchema.optional(),
    })
    .refine((p) => Object.keys(p).length > 0, {
      message: 'patch must update at least one notification kind',
    }),
});

export const notificationTestSchema = z.object({
  kind: z.enum(['new_message', 'error']),
});

export const notificationGetPrefsSchema = z.undefined();

/** R10-Task12: `notification:set-locale` payload validation. */
export const notificationSetLocaleSchema = z.object({
  locale: z.enum(['ko', 'en']),
});

const voteIdSchema = z.string().min(1).max(128);

/**
 * Room vote payloads (spec 2026-10-21 unified-vote §9). The question limit
 * is checked here on the raw text and again by main after trimming; a
 * reason is either null or non-empty text (main rejects one that trims to
 * nothing instead of turning it into null).
 */
export const voteChannelSchemas = {
  'vote:list': z.strictObject({ channelId: voteIdSchema }),
  'vote:get': z.strictObject({ questionId: voteIdSchema }),
  'vote:open': z.strictObject({
    channelId: voteIdSchema,
    question: z.string().min(1).max(CHAT_VOTE_QUESTION_MAX_CHARS),
    participate: z.boolean(),
    proposalId: voteIdSchema.nullable(),
  }),
  'vote:restart': z.strictObject({ questionId: voteIdSchema }),
  'vote:submitBallot': z.strictObject({
    questionId: voteIdSchema,
    vote: z.enum(CHAT_VOTE_VALUES),
    reason: z.string().min(1).max(CHAT_VOTE_USER_REASON_MAX_CHARS).nullable(),
  }),
  'vote:skipBallot': z.strictObject({ questionId: voteIdSchema }),
  'vote:sendResult': z.strictObject({ questionId: voteIdSchema }),
  'vote:listProposals': z.strictObject({ channelId: voteIdSchema }),
  'vote:dismissProposal': z.strictObject({ proposalId: voteIdSchema }),
} as const;

/** Channel-keyed map of v3 schemas for router/handler wiring. */
export const v3ChannelSchemas = {
  'app:ping': z.undefined(),
  'app:get-info': z.undefined(),
  'arena-root:get': z.undefined(),
  'arena-root:open-folder': criticalChannelSchemas['arena-root:open-folder'],
  'provider:list': z.undefined(),
  'provider:add': criticalChannelSchemas['provider:add'],
  'provider:remove': criticalChannelSchemas['provider:remove'],
  'provider:replace-api-key': criticalChannelSchemas['provider:replace-api-key'],
  'provider:validate': z.object({ id: z.string().min(1).max(128) }),
  'provider:detect-cli': z.undefined(),
  'provider:detect-local': z.undefined(),
  'provider:add-local': criticalChannelSchemas['provider:add-local'],
  'provider:list-inactive-cli': z.undefined(),
  'provider:list-models': z.object({
    key: z.string().min(1).max(256),
    apiKeyRef: z.string().regex(safeKeyPattern),
  }),
  'config:get-language': z.undefined(),
  'config:update-settings': z.object({
    // Language only: the Ollama address is not renderer-writable (QA Minor 1).
    patch: z.strictObject({
      language: z.enum(['ko', 'en']).optional(),
    }).refine((patch) => Object.keys(patch).length > 0),
  }),
  'config:set-secret': criticalChannelSchemas['config:set-secret'],
  'config:delete-secret': criticalChannelSchemas['config:delete-secret'],
  'config:take-startup-diagnostics': z.undefined(),
  'user:get-nickname': z.undefined(),
  // The one nickname rule (spec 2026-10-22 4-4); null clears it.
  'user:set-nickname': z.strictObject({
    nickname: z.string().refine((value) => validateUserNickname(value).ok).nullable(),
  }),
  'channel:list-members': z.object({ channelId: z.string().min(1).max(128) }),
  'channel:list-summaries': z.undefined(),
  'channel:mark-read': z.object({
    channelId: z.string().min(1).max(128),
    messageId: z.string().min(1).max(128),
  }),
  'room:create': z.strictObject({
    name: z.string().trim().min(1).max(200),
    participants: chatRoomParticipantsSchema,
    userSeat: z.enum(ROOM_SEATS).default('player'),
    progressionMode: z.enum(PROGRESSION_MODES).default('manual'),
    autoRoundLimit: z.number().int().min(1).max(AUTO_ROUND_LIMIT_MAX).optional(),
  }).superRefine((value, ctx) => {
    if (value.progressionMode === 'auto' && value.autoRoundLimit === undefined) {
      ctx.addIssue({ code: 'custom', message: roomControlRejectedMessage('room_options_invalid', 'new') });
    }
    if (value.progressionMode === 'manual' && value.autoRoundLimit !== undefined) {
      ctx.addIssue({ code: 'custom', message: roomControlRejectedMessage('room_options_invalid', 'new') });
    }
  }),
  'room:list': z.undefined(),
  'room:update-options': z.strictObject({
    channelId: z.string().min(1).max(128),
    whisperVisibility: z.enum(WHISPER_VISIBILITIES).optional(),
    progressionMode: z.enum(PROGRESSION_MODES).optional(),
    autoRoundLimit: z.number().int().min(1).max(AUTO_ROUND_LIMIT_MAX).optional(),
  }),
  'room:set-user-seat': z.strictObject({
    channelId: z.string().min(1).max(128),
    seat: z.enum(ROOM_SEATS),
  }),
  'room:post-narration': z.strictObject({
    channelId: z.string().min(1).max(128),
    text: z.string(),
  }),
  'room:auto-run-start': z.strictObject({
    channelId: z.string().min(1).max(128),
  }),
  'room:auto-run-pause': z.strictObject({
    channelId: z.string().min(1).max(128),
  }),
  'room:get-auto-run': z.strictObject({
    channelId: z.string().min(1).max(128),
  }),
  'room:archive': z.object({ channelId: z.string().min(1).max(128) }),
  'room:delete': z.object({ channelId: z.string().min(1).max(128) }),
  'room:get-members': z.object({ channelId: z.string().min(1).max(128) }),
  'room:invite': z.object({
    channelId: z.string().min(1).max(128),
    participants: chatRoomParticipantsSchema,
  }),
  'room:ensure-default': z.object({ language: z.enum(APP_LOCALES) }),
  'message:append': messageAppendSchema,
  'message:list-by-channel': z.object({
    channelId: z.string().min(1).max(128),
    limit: z.number().int().positive().max(200).optional(),
    beforeCreatedAt: z.number().nonnegative().optional(),
    beforeMessageId: z.string().min(1).max(128).optional(),
  }).refine((data) => data.beforeCreatedAt === undefined || data.beforeMessageId === undefined,
    { message: 'Choose one message cursor' }),
  'message:search': messageSearchSchema,
  'chat:pass-turn': z.object({ channelId: z.string().min(1).max(128) }),
  'chat:send-whisper': z.strictObject({
    channelId: z.string().min(1).max(128),
    recipientProviderId: z.string().min(1).max(128),
    content: z.string().max(CHAT_USER_MESSAGE_MAX_CHARS).refine((value) => value.trim().length > 0),
  }),
  'chat:advance-round': z.strictObject({ channelId: z.string().min(1).max(128) }),
  'chat:list-active-rounds': z.undefined(),
  ...voteChannelSchemas,
  'member:list': z.undefined(),
  'member:get-profile': z.object({ providerId: z.string().min(1).max(128) }),
  'member:update-profile': z.object({
    providerId: z.string().min(1).max(128),
    patch: z.strictObject({
      characterSheet: z.string().max(MEMBER_CHARACTER_SHEET_MAX_LENGTH).optional(),
      avatarKind: z.enum(['default', 'custom']).optional(),
      avatarData: z.string().max(2_000_000).nullable().optional(),
    }).refine((patch) => Object.keys(patch).length > 0),
  }),
  'member:rename': z.object({
    providerId: z.string().min(1).max(128),
    displayName: z.string().trim().min(1).max(PROVIDER_DISPLAY_NAME_MAX_LENGTH),
  }),
  'member:reconnect': z.object({ providerId: z.string().min(1).max(128) }),
  'member:list-avatars': z.undefined(),
  'member:pick-avatar-file': z.undefined(),
  'member:upload-avatar': memberUploadAvatarSchema,
  'notification:get-prefs': notificationGetPrefsSchema,
  'notification:update-prefs': notificationUpdatePrefsSchema,
  'notification:test': notificationTestSchema,
  'notification:set-locale': notificationSetLocaleSchema,
} as const satisfies Record<IpcChannel, z.ZodType>;

export type V3ChannelWithSchema = keyof typeof v3ChannelSchemas;

export type CriticalChannel = keyof typeof criticalChannelSchemas;

/** Set of critical channel names for fast lookup. */
export const CRITICAL_CHANNELS = new Set<string>(
  Object.keys(criticalChannelSchemas),
);

/**
 * Validate a payload against the critical channel schema.
 *
 * @throws {ZodError} If the payload does not match the schema.
 */
export function validateCriticalPayload(channel: string, data: unknown): void {
  if (!CRITICAL_CHANNELS.has(channel)) return;

  const schema = criticalChannelSchemas[channel as CriticalChannel];
  schema.parse(data);
}
