/**
 * Composer — 대화 입력칸 (spec 2026-10-01-messenger-redesign.md R3-7,
 * spec 2026-10-18-user-whispers.md 10-1).
 *
 * - 말풍선 방식: 입력칸 + 넘기기(`actions`) + 보내기 아이콘 버튼.
 * - 로그 방식: `나>` 프롬프트 + 입력칸 + `[넘기기] [보내기]`.
 * "@ 멘션 ⌘ 명령" 안내 줄은 없다. readOnly 면 입력 비활성 + 배지만.
 *
 * Key handling:
 * - Enter            → `use-channel-messages().send(content)` 호출. 성공 시
 *                      입력 클리어 + onSendSuccess 콜백.
 * - Shift+Enter      → 기본 textarea 개행(preventDefault 안 함).
 * - 한글 조합 중에는 어떤 키도 가로채지 않는다(Enter 로 보내지 않음).
 * - send 실패 시 입력 유지 + 원인 문구를 inline 표면.
 *
 * User whispers (rooms only — `whisperCandidates` null turns them off, so
 * "@" stays plain text in a read-only conversation). The chip, the "@"
 * list and the block rule live in `useComposerWhisper`; this component maps
 * keys onto them:
 * - list open: arrows move, Enter/Tab pick (never send), Escape closes it.
 * - Backspace at position 0 or the chip's remove button clears the chip.
 * - A typed `@name ` is picked in onChange / onCompositionEnd, never while
 *   IME composition is active.
 * - Secrecy: a send the hook blocks (a possible whisper without a drawn
 *   chip) never reaches IPC; its reason shows under the input.
 * The typed text is per room (`whisper-draft-store`), so switching rooms
 * keeps each room's draft and never carries text into another room. The
 * same holds for a send in flight and its error line: both are kept by room,
 * so a send that ends after a room switch shows its result in its own room
 * and never locks or marks the room now open.
 *
 * hex literal 금지.
 */
import { clsx } from 'clsx';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';

import { LineIcon } from '../../components/shell/LineIcon';
import { useChannelMessages } from '../../hooks/use-channel-messages';
import { useRoomStateStore } from '../../stores/room-state-store';
import { useWhisperDraftStore } from '../../stores/whisper-draft-store';
import { useTheme } from '../../theme/use-theme';
import { roomControlErrorKey } from '../rooms/room-control-errors';
import { NarrationComposer } from './NarrationComposer';
import { useComposerWhisper } from './use-composer-whisper';
import { whisperSendErrorText, type WhisperCandidate, type WhisperCandidatesState } from './whisper-input';
import { WhisperChip } from './WhisperChip';
import { WhisperRecipientList } from './WhisperRecipientList';

export interface ComposerProps {
  channelId: string;
  readOnly?: boolean;
  /**
   * R12-C T11 — 워크플로우 비활성 상태의 부서 채널을 disabled 표면으로
   * 잠근다. readOnly 와 별개 — 시스템 채널 readonly 배지와 다른 메시지를
   * 보여줘야 하므로 분리. true 면 textarea + send 모두 비활성.
   */
  workflowDisabled?: boolean;
  /**
   * workflowDisabled === true 일 때 표시할 placeholder i18n 키. 미지정
   * 시 기본 `messenger.composer.placeholder` 가 그대로 노출된다.
   */
  disabledPlaceholderKey?: string | null;
  onSendSuccess?: () => void;
  /** Controls shown next to the input, e.g. the pass button (spec 2026-10-01 F1). */
  actions?: ReactNode;
  /**
   * The room's whisper recipients (spec 2026-10-18 10-1): ready, loading or
   * failed. Null or absent turns whisper input off (a read-only
   * conversation). Never pass null for an open room — "@" would go public.
   */
  whisperCandidates?: WhisperCandidatesState | null;
  className?: string;
}

function toMessage(reason: unknown): string {
  if (reason instanceof Error) return reason.message;
  return String(reason);
}

export function Composer({
  channelId,
  readOnly = false,
  workflowDisabled = false,
  disabledPlaceholderKey = null,
  onSendSuccess,
  actions,
  whisperCandidates = null,
  className,
}: ComposerProps): ReactElement | null {
  const { t } = useTranslation();
  const { themeKey, token } = useTheme();
  const roomControl = useRoomStateStore((state) => state.rooms[channelId] ?? null);
  const { send, sendWhisper } = useChannelMessages(channelId);

  const value = useWhisperDraftStore((state) => state.textByChannel[channelId] ?? '');
  const setText = useWhisperDraftStore((state) => state.setText);
  const clearRecipient = useWhisperDraftStore((state) => state.clearRecipient);
  const focusRequest = useWhisperDraftStore((state) => state.focusRequest);
  // Rooms with a send in flight, and each room's error line: a send belongs
  // to the room it was made in, even after the user switched rooms.
  const [submittingChannels, setSubmittingChannels] = useState<ReadonlySet<string>>(() => new Set());
  const [errorByChannel, setErrorByChannel] = useState<Readonly<Record<string, string>>>({});
  const submitting = submittingChannels.has(channelId);
  const error = errorByChannel[channelId] ?? null;
  const setChannelError = useCallback((targetChannelId: string, message: string | null): void => {
    setErrorByChannel((previous) => {
      if (message !== null) return { ...previous, [targetChannelId]: message };
      if (!(targetChannelId in previous)) return previous;
      const { [targetChannelId]: _cleared, ...rest } = previous;
      return rest;
    });
  }, []);
  const setChannelSubmitting = useCallback((targetChannelId: string, active: boolean): void => {
    setSubmittingChannels((previous) => {
      const next = new Set(previous);
      if (active) next.add(targetChannelId);
      else next.delete(targetChannelId);
      return next;
    });
  }, []);
  // Tracks IME composition (Korean/Japanese/Chinese syllable assembly).
  // While true, Enter is suppressed because most IMEs use Enter to
  // finalize the candidate — firing `send` on that keystroke would
  // post the half-finished syllable before the IME commits. We do
  // NOT skip `change` updates: with a controlled textarea, dropping
  // the setState during composition makes React revert the rendered
  // value to the prior state on every keystroke, so the user sees
  // typing as a no-op (especially on Windows where having a Korean
  // IME installed can fire compositionstart even for ASCII keys).
  const composingRef = useRef<boolean>(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const seenFocusRequestRef = useRef(focusRequest);

  const logLayout = token.messageLayout === 'log';
  const isSpectator = !readOnly && roomControl?.userSeat === 'spectator';
  const whisper = useComposerWhisper(
    channelId,
    !readOnly && !workflowDisabled && !isSpectator ? whisperCandidates : null,
  );
  const { chip, matches, listOpen, activeIndex, blockReason } = whisper;

  useEffect(() => {
    if (focusRequest === seenFocusRequestRef.current) return;
    seenFocusRequestRef.current = focusRequest;
    textareaRef.current?.focus();
  }, [focusRequest]);

  const pickRecipient = (candidate: WhisperCandidate): void => {
    whisper.pick(candidate);
    textareaRef.current?.focus();
  };

  const handleSend = useCallback(async (): Promise<void> => {
    if (readOnly || workflowDisabled || submitting) return;
    const content = value.trim();
    if (content.length === 0) return;
    const blocked = blockReason(value);
    if (blocked !== null) {
      setChannelError(channelId, blocked);
      return;
    }

    // `channelId` is this send's room for its whole life, even after a room switch.
    setChannelSubmitting(channelId, true);
    setChannelError(channelId, null);
    try {
      if (chip !== null) {
        await sendWhisper({ recipientProviderId: chip.providerId, content });
        clearRecipient(channelId);
      } else {
        await send({ content });
      }
      setText(channelId, '');
      onSendSuccess?.();
    } catch (reason) {
      // Preserve the text (and the chip) so the user can retry without retyping.
      if (chip !== null) {
        setChannelError(channelId, whisperSendErrorText(t, reason));
      } else {
        const controlKey = roomControlErrorKey('composer', reason);
        setChannelError(
          channelId,
          controlKey !== null ? t(controlKey) : t('messenger.composer.errorSend', { reason: toMessage(reason) }),
        );
      }
    } finally {
      setChannelSubmitting(channelId, false);
    }
  }, [readOnly, workflowDisabled, submitting, value, blockReason, chip, t, setChannelError, setChannelSubmitting,
    sendWhisper, clearRecipient, channelId, send, setText, onSendSuccess]);

  const placeholderKey =
    workflowDisabled && disabledPlaceholderKey !== null
      ? disabledPlaceholderKey
      : logLayout ? 'messenger.composer.placeholderLog' : 'messenger.composer.placeholder';
  const placeholder = chip !== null
    ? t('messenger.composer.whisperPlaceholder', { name: chip.displayName })
    : t(placeholderKey);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    // IME composition guard: keys that commit or move a Korean candidate
    // must not send, pick or remove a chip. `nativeEvent.isComposing` is
    // the standard signal; some Electron versions surface `keyCode === 229`.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (composingRef.current) return;
    if (listOpen) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        whisper.moveHighlight(event.key === 'ArrowDown' ? 1 : -1);
        return;
      }
      if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
        event.preventDefault();
        pickRecipient(matches[activeIndex]);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        whisper.dismissList();
        return;
      }
    }
    if (event.key === 'Backspace' && chip !== null) {
      const input = event.currentTarget;
      if (input.selectionStart === 0 && input.selectionEnd === 0) {
        event.preventDefault();
        whisper.removeChip();
      }
      return;
    }
    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    void handleSend();
  };

  const handleCompositionEnd = (event: React.CompositionEvent<HTMLTextAreaElement>): void => {
    composingRef.current = false;
    whisper.applyText((event.target as HTMLTextAreaElement).value, false);
  };

  const inputDisabled = readOnly || workflowDisabled || submitting;
  const canSend = !inputDisabled && value.trim().length > 0;
  const whisperState = chip !== null;

  if (roomControl?.seatError !== null && roomControl?.seatError !== undefined) {
    return (
      <div
        data-testid="composer-seat-error"
        role="alert"
        className={clsx('border-t border-border-soft px-5 py-3 text-xs text-danger-text', className)}
      >
        {t('rooms.list.seatError')}
      </div>
    );
  }
  if (roomControl?.gameOwner !== null && roomControl?.gameOwner !== undefined) {
    return null;
  }
  if (isSpectator) {
    return <NarrationComposer channelId={channelId} onPosted={onSendSuccess} className={className} />;
  }
  const chipElement = chip !== null
    ? <WhisperChip name={chip.displayName} disabled={inputDisabled} onRemove={whisper.removeChip} />
    : null;
  const textarea = (
    <textarea
      ref={textareaRef}
      data-testid="composer-textarea"
      data-whisper={whisperState ? 'true' : 'false'}
      value={value}
      rows={1}
      disabled={inputDisabled}
      placeholder={placeholder}
      onChange={(event) => { whisper.applyText(event.target.value, composingRef.current); }}
      onCompositionStart={() => { composingRef.current = true; }}
      onCompositionEnd={handleCompositionEnd}
      onKeyDown={handleKeyDown}
      aria-label={t('messenger.composer.inputAriaLabel')}
      className={clsx(
        'h-11 min-w-0 flex-1 resize-none text-body text-fg outline-none',
        'placeholder:text-fg-subtle disabled:cursor-not-allowed disabled:text-fg-muted',
        logLayout && !whisperState && 'bg-transparent py-2.5',
        logLayout && whisperState && 'border border-whisper-border bg-whisper-bg px-2 py-2.5',
        !logLayout && 'border px-3.5 py-3 [clip-path:var(--clip-control)]',
        !logLayout && (whisperState ? 'border-whisper-border bg-whisper-bg' : 'border-border bg-sunk'),
      )}
    />
  );

  return (
    <div
      data-testid="composer"
      data-theme-variant={themeKey}
      data-layout={token.messageLayout}
      data-readonly={readOnly ? 'true' : 'false'}
      data-workflow-disabled={workflowDisabled ? 'true' : 'false'}
      data-channel-id={channelId}
      className={clsx(
        'flex shrink-0 flex-col gap-1.5 border-t border-border-soft px-5 pb-4 pt-3 [background:var(--color-topbar-bg)]',
        className,
      )}
    >
      {readOnly ? (
        <div data-testid="composer-readonly-badge" className="text-xs font-semibold text-fg-muted">
          {t('messenger.composer.readOnlyBadge')}
        </div>
      ) : null}

      {workflowDisabled && !readOnly ? (
        <div data-testid="composer-workflow-disabled-badge" className="text-xs font-semibold text-fg-muted">
          {t(placeholderKey)}
        </div>
      ) : null}

      {listOpen ? (
        <WhisperRecipientList candidates={matches} highlightIndex={activeIndex} onPick={pickRecipient} />
      ) : null}

      {chip !== null ? (
        <div data-testid="composer-whisper-mode" className="text-xs font-semibold text-whisper-fg">
          {t('messenger.composer.whisperMode', { name: chip.displayName })}
        </div>
      ) : null}

      {logLayout ? (
        <div data-testid="composer-input-row" className="flex items-center gap-3 text-body">
          <span data-testid="composer-prompt" aria-hidden="true" className="shrink-0 font-bold text-brand-text">
            {t('messenger.composer.logPrompt')}
          </span>
          {chipElement}
          {textarea}
          {actions}
          <button type="button" data-testid="composer-send" disabled={!canSend}
            onClick={() => { void handleSend(); }}
            className="h-11 shrink-0 px-1.5 font-bold text-brand-text disabled:opacity-40">
            {t('messenger.composer.sendLog')}
          </button>
        </div>
      ) : (
        <div data-testid="composer-input-row" className="flex items-start gap-2.5">
          {chipElement}
          {textarea}
          {actions}
          <button type="button" data-testid="composer-send" disabled={!canSend}
            aria-label={t('messenger.composer.send')} onClick={() => { void handleSend(); }}
            className="flex h-11 w-11 shrink-0 items-center justify-center bg-brand text-brand-fg disabled:opacity-40 [clip-path:var(--clip-control)]">
            <LineIcon name="send" size={18} stroke={2} />
          </button>
        </div>
      )}

      {error !== null && (
        <p role="alert" data-testid="composer-error" className="text-xs text-danger-text">
          {error}
        </p>
      )}
    </div>
  );
}
