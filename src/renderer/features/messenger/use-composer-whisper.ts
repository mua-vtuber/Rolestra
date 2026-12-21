/**
 * useComposerWhisper — the composer's user-whisper state
 * (spec 2026-10-18 user-whispers 10-1). The composer keeps the text, the
 * keys and the send; this hook keeps the recipient chip, the "@" list and
 * the rule that decides when a send must be blocked.
 *
 * Candidates arrive in one of three states (`WhisperCandidatesState`), or
 * `null` when whisper input is off:
 * - ready: the chip is drawn when its recipient is in the list. A stored
 *   recipient missing from a ready list is dropped; if the user saw that
 *   chip, "@name " goes back in front of the text so it stays blocked.
 * - loading / failed: the stored chip is kept but not drawn (its name is not
 *   known yet), and any send that could be a whisper is blocked — failed
 *   shows the load failure's cause.
 * Typed text and chips are per room (`whisper-draft-store`), so switching
 * rooms keeps each room's state.
 */
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useRoomStateStore } from '../../stores/room-state-store';
import { useWhisperDraftStore } from '../../stores/whisper-draft-store';
import {
  leadingMentionQuery,
  matchWhisperCandidates,
  resolveTypedRecipient,
  startsWithMention,
  type WhisperCandidate,
  type WhisperCandidatesState,
} from './whisper-input';

export interface ComposerWhisper {
  /** The drawn recipient chip, or null for public input. */
  chip: WhisperCandidate | null;
  /** The "@" list entries (empty when closed). */
  matches: WhisperCandidate[];
  listOpen: boolean;
  activeIndex: number;
  /** Stores the typed text, picking a typed `@name ` unless `composing`. */
  applyText: (next: string, composing: boolean) => void;
  pick: (candidate: WhisperCandidate) => void;
  moveHighlight: (step: 1 | -1) => void;
  dismissList: () => void;
  removeChip: () => void;
  /** Translated reason a send of `text` must not go out, or null. */
  blockReason: (text: string) => string | null;
}

/** Fallback mark put back when a dropped chip's name was never shown. */
const UNKNOWN_RECIPIENT_MARK = '@ ';

export function useComposerWhisper(
  channelId: string,
  state: WhisperCandidatesState | null,
): ComposerWhisper {
  const { t } = useTranslation();
  const isSpectator = useRoomStateStore((store) => store.rooms[channelId]?.userSeat === 'spectator');
  const effectiveState = isSpectator ? null : state;
  const storedRecipientId = useWhisperDraftStore((store) => store.recipientByChannel[channelId] ?? null);
  const value = useWhisperDraftStore((store) => store.textByChannel[channelId] ?? '');
  const setRecipient = useWhisperDraftStore((store) => store.setRecipient);
  const clearRecipient = useWhisperDraftStore((store) => store.clearRecipient);
  const setText = useWhisperDraftStore((store) => store.setText);

  const [listDismissed, setListDismissed] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [boundChannelId, setBoundChannelId] = useState(channelId);
  if (boundChannelId !== channelId) {
    setBoundChannelId(channelId);
    setListDismissed(false);
    setHighlight(0);
  }
  // channelId → the chip the user last saw there (name for the put-back).
  const shownChipsRef = useRef(new Map<string, WhisperCandidate>());

  const candidates = effectiveState?.status === 'ready' ? effectiveState.candidates : null;
  const chip = candidates !== null && storedRecipientId !== null
    ? candidates.find((candidate) => candidate.providerId === storedRecipientId) ?? null
    : null;
  const matches = useMemo<WhisperCandidate[]>(() => {
    if (candidates === null || chip !== null) return [];
    const query = leadingMentionQuery(value);
    return query === null ? [] : matchWhisperCandidates(query, candidates);
  }, [candidates, chip, value]);
  const listOpen = matches.length > 0 && !listDismissed;
  const activeIndex = Math.min(highlight, matches.length - 1);

  useLayoutEffect(() => {
    const shownChips = shownChipsRef.current;
    if (storedRecipientId === null) {
      shownChips.delete(channelId);
      return;
    }
    if (candidates === null) return;
    if (chip !== null) {
      shownChips.set(channelId, chip);
      return;
    }
    // A ready list without the stored recipient: drop the chip, and keep the
    // body blocked by putting the mention back in front of it.
    const shown = shownChips.get(channelId);
    shownChips.delete(channelId);
    clearRecipient(channelId);
    const current = useWhisperDraftStore.getState().textByChannel[channelId] ?? '';
    if (current.length === 0) return;
    const mark = shown !== undefined && shown.providerId === storedRecipientId
      ? `@${shown.displayName} ` : UNKNOWN_RECIPIENT_MARK;
    setText(channelId, `${mark}${current}`);
  }, [candidates, chip, storedRecipientId, channelId, clearRecipient, setText]);

  const applyText = (next: string, composing: boolean): void => {
    setListDismissed(false);
    setHighlight(0);
    if (candidates !== null && chip === null && !composing) {
      const resolved = resolveTypedRecipient(next, candidates);
      if (resolved !== null) {
        setRecipient(channelId, resolved.recipient.providerId);
        setText(channelId, resolved.body);
        return;
      }
    }
    setText(channelId, next);
  };

  const pick = (candidate: WhisperCandidate): void => {
    setRecipient(channelId, candidate.providerId);
    setText(channelId, '');
    setListDismissed(false);
    setHighlight(0);
  };

  const blockReason = (text: string): string | null => {
    if (effectiveState === null || chip !== null) return null;
    if (!startsWithMention(text) && storedRecipientId === null) return null;
    // Never public: a possible whisper without a drawn chip cannot be sent.
    if (effectiveState.status === 'failed') {
      return t('messenger.composer.whisperParticipantsFailed', { reason: effectiveState.cause });
    }
    if (effectiveState.status === 'loading') return t('messenger.composer.whisperParticipantsLoading');
    return t('messenger.composer.whisperNoMatch');
  };

  return {
    chip,
    matches,
    listOpen,
    activeIndex,
    applyText,
    pick,
    moveHighlight: (step) => { setHighlight((activeIndex + step + matches.length) % matches.length); },
    dismissList: () => { setListDismissed(true); },
    removeChip: () => { clearRecipient(channelId); },
    blockReason,
  };
}
