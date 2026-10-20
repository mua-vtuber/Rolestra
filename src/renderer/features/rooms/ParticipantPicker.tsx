/**
 * ParticipantPicker — the participant choice shared by the room creation
 * dialog (`CreateRoom.tsx`) and the invite dialog (`InviteMembers.tsx`,
 * spec 2026-10-20 7-6): a checkbox per AI, then the persona source and, for
 * a room-only persona, its text. A candidate with a `disabledReason` keeps
 * its checkbox disabled and shows the reason beside the name.
 */
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import {
  ROOM_CUSTOM_PERSONA_MAX_CHARS,
  type CreateChatRoomParticipant,
} from '../../../shared/chat-room-types';
import type { MemberView } from '../../../shared/member-profile-types';

export interface ParticipantDraft { personaSource: 'default' | 'custom'; customPersona: string }

export interface ParticipantCandidate { member: MemberView; disabledReason: string | null }

export interface ParticipantPickerProps {
  candidates: ReadonlyArray<ParticipantCandidate>;
  value: Record<string, ParticipantDraft>;
  onChange: (next: Record<string, ParticipantDraft>) => void;
  testIdPrefix: 'room' | 'room-invite';
  disabled: boolean;
}

/** Trimmed length of a room-only persona over the IPC limit, or null when it fits. */
function customPersonaOverLimit(draft: ParticipantDraft): number | null {
  if (draft.personaSource !== 'custom') return null;
  const length = draft.customPersona.trim().length;
  return length > ROOM_CUSTOM_PERSONA_MAX_CHARS ? length : null;
}

/**
 * True when at least one AI is chosen and every room-only persona is neither
 * blank nor over `ROOM_CUSTOM_PERSONA_MAX_CHARS` (the picker shows why).
 */
export function isParticipantChoiceValid(entries: ReadonlyArray<[string, ParticipantDraft]>): boolean {
  return entries.length > 0 && entries.every(
    ([, draft]) => draft.personaSource === 'default'
      || (draft.customPersona.trim().length > 0 && customPersonaOverLimit(draft) === null),
  );
}

/** The IPC participant list for the chosen drafts, in choice order. */
export function participantRequests(
  entries: ReadonlyArray<[string, ParticipantDraft]>,
): CreateChatRoomParticipant[] {
  return entries.map(([providerId, draft]) => ({
    providerId, personaSource: draft.personaSource,
    ...(draft.personaSource === 'custom' ? { customPersona: draft.customPersona.trim() } : {}),
  }));
}

export function ParticipantPicker({
  candidates, value, onChange, testIdPrefix, disabled,
}: ParticipantPickerProps): ReactElement {
  const { t } = useTranslation();
  const update = (providerId: string, draft: ParticipantDraft): void => {
    onChange({ ...value, [providerId]: draft });
  };
  const toggle = (member: MemberView, checked: boolean): void => {
    if (!checked) {
      onChange(Object.fromEntries(Object.entries(value).filter(([id]) => id !== member.providerId)));
      return;
    }
    update(member.providerId, { personaSource: 'default', customPersona: member.characterSheet });
  };

  return (
    <>
      {candidates.map(({ member, disabledReason }) => {
        const id = member.providerId;
        const draft = disabledReason === null ? value[id] : undefined;
        const overLimit = draft ? customPersonaOverLimit(draft) : null;
        return (
          <div key={id} className="rounded-panel border border-border p-3">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" data-testid={`${testIdPrefix}-participant-${id}`} checked={draft !== undefined}
                disabled={disabled || disabledReason !== null}
                onChange={(e) => toggle(member, e.target.checked)} />
              {member.displayName}
              {disabledReason !== null ? (
                <span data-testid={`${testIdPrefix}-participant-reason-${id}`} className="text-xs text-fg-muted">
                  {disabledReason}
                </span>
              ) : null}
            </label>
            {draft ? <div className="mt-2 space-y-2">
              <label className="block text-xs text-fg-muted">{t('rooms.personaSource')}
                <select data-testid={`${testIdPrefix}-persona-source-${id}`} value={draft.personaSource}
                  disabled={disabled}
                  className="mt-1 w-full rounded-panel border border-border bg-sunk p-2 text-fg"
                  onChange={(e) => update(id, {
                    ...draft, personaSource: e.target.value === 'custom' ? 'custom' : 'default',
                  })}>
                  <option value="default">{t('rooms.personaDefault')}</option>
                  <option value="custom">{t('rooms.personaCustom')}</option>
                </select>
              </label>
              {draft.personaSource === 'custom' ? <textarea data-testid={`${testIdPrefix}-persona-text-${id}`}
                aria-label={t('rooms.personaFor', { name: member.displayName })} rows={4}
                maxLength={ROOM_CUSTOM_PERSONA_MAX_CHARS} disabled={disabled}
                aria-invalid={overLimit !== null}
                value={draft.customPersona} className="w-full rounded-panel border border-border bg-sunk p-2 text-sm"
                onChange={(e) => update(id, { ...draft, customPersona: e.target.value })} /> : null}
              {overLimit !== null ? (
                <p data-testid={`${testIdPrefix}-persona-too-long-${id}`} role="alert" className="text-xs text-danger-text">
                  {t('rooms.personaTooLong', { max: ROOM_CUSTOM_PERSONA_MAX_CHARS, length: overLimit })}
                </p>
              ) : null}
            </div> : null}
          </div>
        );
      })}
    </>
  );
}
