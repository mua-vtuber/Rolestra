/**
 * v3 migration chain (Rolestra).
 *
 * Files 001~011 are populated in Phase R2 Tasks 1-3.
 * v2 migrations were archived prior to R11 and are no longer in tree.
 *
 * IMPORTANT: Never reorder or remove entries once added.
 * Migrations are forward-only and immutable once applied.
 */

import type { Migration } from '../migrator';
import { migration as m001 } from './001-core';
import { migration as m002 } from './002-projects';
import { migration as m003 } from './003-channels';
import { migration as m004 } from './004-meetings';
import { migration as m005 } from './005-messages';
import { migration as m006 } from './006-approval-inbox';
import { migration as m007 } from './007-queue';
import { migration as m008 } from './008-memory';
import { migration as m009 } from './009-audit';
import { migration as m010 } from './010-remote';
import { migration as m011 } from './011-notifications';
import { migration as m012 } from './012-circuit-breaker-state';
import { migration as m013 } from './013-onboarding-state';
import { migration as m014 } from './014-llm-cost-audit-log';
import { migration as m015 } from './015-approval-circuit-breaker-kind';
import { migration as m016 } from './016-meeting-paused-and-kind';
import { migration as m017 } from './017-providers-roles-skills';
import { migration as m018 } from './018-channels-role-purpose-handoff';
import { migration as m019 } from './019-opinion-tables';
import { migration as m020 } from './020-run-step';
import { migration as m021 } from './021-opinion-vote-light';
import { migration as m022 } from './022-handoff-dispatch';
import { migration as m023 } from './023-channel-permissions';
import { migration as m024 } from './024-meeting-review-gate';
import { migration as m025 } from './025-design-wireframe-checkpoint';
import { migration as m026 } from './026-planning-design-check';
import { migration as m027 } from './027-planning-design-check-context';
import { migration as m028 } from './028-department-audit-role';
import { migration as m029 } from './029-notification-kinds-r12c2';
import { migration as m030 } from './030-chat-rooms';
import { migration as m031 } from './031-chat-votes';
import { migration as m032 } from './032-whispers';
import { migration as m033 } from './033-whisper-pairs';
import { migration as m034 } from './034-character-sheet';
import { migration as m035 } from './035-whisper-threads';
import { migration as m036 } from './036-channel-read-state';
import { migration as m037 } from './037-vote-result-message';
import { migration as m038 } from './038-cli-command-name';
import { migration as m039 } from './039-install-markers';
import { migration as m040 } from './040-chat-vote-error-cause';
import { migration as m041 } from './041-user-whispers';
import { migration as m042 } from './042-default-room-and-invites';
import { migration as m043 } from './043-unified-vote';
import { migration as m044 } from './044-cli-session-user-name';
import { migration as m045 } from './045-remove-dm-channels';
import { migration as m046 } from './046-participant-spectator-mode';

/**
 * Ordered list of all v3 migrations.
 * The migrator will apply them sequentially, skipping any already applied.
 */
export const migrations: Migration[] = [
  m001,
  m002,
  m003,
  m004,
  m005,
  m006,
  m007,
  m008,
  m009,
  m010,
  m011,
  m012,
  m013,
  m014,
  m015,
  m016,
  m017,
  m018,
  m019,
  m020,
  m021,
  m022,
  m023,
  m024,
  m025,
  m026,
  m027,
  m028,
  m029,
  m030,
  m031,
  m032,
  m033,
  m034,
  m035,
  m036,
  m037,
  m038,
  m039,
  m040,
  m041,
  m042,
  m043,
  m044,
  m045,
  m046,
];
