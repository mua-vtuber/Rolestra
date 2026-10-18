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
 * "@" stays plain text in the general channel and DMs):
 * - A leading "@" opens the participant list; arrows move, Enter/Tab/click
 *   pick (never send), Escape closes the list until the text changes.
 * - Typing an exact name + space picks it (`resolveTypedRecipient`), never
 *   while IME composition is active.
 * - The recipient chip lives in `whisper-draft-store` per room; the input
 *   turns `data-whisper="true"` with whisper tokens and "귓속말: 이름".
 *   Backspace at position 0 or the chip's remove button clears it.
 * - Secrecy: with no drawn chip, a message whose first non-space character
 *   is "@" — or a room whose stored recipient is not drawn — is blocked,
 *   never sent public. A chip that drops out of the candidates goes back
 *   into the text as "@name " so it stays blocked. The body is reset when
 *   the room changes so a whisper draft never lands in another room.
 *
 * hex literal 금지.
 */
import { clsx } from 'clsx';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';

import { LineIcon } from '../../components/shell/LineIcon';
import { useChannelMessages } from '../../hooks/use-channel-messages';
import { useWhisperDraftStore } from '../../stores/whisper-draft-store';
import { useTheme } from '../../theme/use-theme';
import {
  leadingMentionQuery,
  matchWhisperCandidates,
  resolveTypedRecipient,
  startsWithMention,
  whisperSendErrorText,
  type WhisperCandidate,
} from './whisper-input';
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
   * The room's participants a whisper can go to (spec 2026-10-18 10-1).
   * Null or absent turns whisper input off (general channel, DM, read-only).
   */
  whisperCandidates?: readonly WhisperCandidate[] | null;
  className?: string;
}

interface ShownChip {
  channelId: string;
  providerId: string;
  name: string;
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
}: ComposerProps): ReactElement {
  const { t } = useTranslation();
  const { themeKey, token } = useTheme();
  const { send, sendWhisper } = useChannelMessages(channelId);

  const [value, setValue] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listDismissed, setListDismissed] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [boundChannelId, setBoundChannelId] = useState(channelId);
  if (boundChannelId !== channelId) {
    // A draft (whisper body included) belongs to the room it was typed in.
    setBoundChannelId(channelId);
    setValue('');
    setError(null);
    setListDismissed(false);
    setHighlight(0);
  }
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
  const shownChipRef = useRef<ShownChip | null>(null);

  const storedRecipientId = useWhisperDraftStore((state) => state.recipientByChannel[channelId] ?? null);
  const setRecipient = useWhisperDraftStore((state) => state.setRecipient);
  const clearRecipient = useWhisperDraftStore((state) => state.clearRecipient);
  const focusRequest = useWhisperDraftStore((state) => state.focusRequest);
  const seenFocusRequestRef = useRef(focusRequest);

  const logLayout = token.messageLayout === 'log';
  const candidates = !readOnly && !workflowDisabled ? whisperCandidates : null;
  const whisperOn = candidates !== null;
  const chip = whisperOn && storedRecipientId !== null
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
    if (storedRecipientId === null) {
      shownChipRef.current = null;
      return;
    }
    if (!whisperOn) return;
    if (chip !== null) {
      shownChipRef.current = { channelId, providerId: chip.providerId, name: chip.displayName };
      return;
    }
    // The stored recipient is not a participant here: drop the chip. If the
    // user saw it, put "@name " back so the body stays blocked, not public.
    const shown = shownChipRef.current;
    shownChipRef.current = null;
    clearRecipient(channelId);
    if (shown !== null && shown.channelId === channelId && shown.providerId === storedRecipientId) {
      setValue((current) => (current.length > 0 ? `@${shown.name} ${current}` : current));
    }
  }, [whisperOn, storedRecipientId, chip, channelId, clearRecipient]);

  useEffect(() => {
    if (focusRequest === seenFocusRequestRef.current) return;
    seenFocusRequestRef.current = focusRequest;
    textareaRef.current?.focus();
  }, [focusRequest]);

  const applyText = (next: string): void => {
    setListDismissed(false);
    setHighlight(0);
    if (candidates !== null && chip === null && !composingRef.current) {
      const resolved = resolveTypedRecipient(next, candidates);
      if (resolved !== null) {
        setRecipient(channelId, resolved.recipient.providerId);
        setValue(resolved.body);
        return;
      }
    }
    setValue(next);
  };

  const pickRecipient = (candidate: WhisperCandidate): void => {
    setRecipient(channelId, candidate.providerId);
    setValue('');
    setListDismissed(false);
    setHighlight(0);
    textareaRef.current?.focus();
  };

  const handleSend = useCallback(async (): Promise<void> => {
    if (readOnly || workflowDisabled || submitting) return;
    const content = value.trim();
    if (content.length === 0) return;
    if (chip === null && whisperOn && (startsWithMention(value) || storedRecipientId !== null)) {
      // Never public: a leading "@" without a drawn chip cannot be sent.
      setError(t('messenger.composer.whisperNoMatch'));
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      if (chip !== null) {
        await sendWhisper({ recipientProviderId: chip.providerId, content });
        clearRecipient(channelId);
      } else {
        await send({ content });
      }
      setValue('');
      onSendSuccess?.();
    } catch (reason) {
      // Preserve `value` (and the chip) so the user can retry without retyping.
      setError(chip !== null
        ? whisperSendErrorText(t, reason)
        : t('messenger.composer.errorSend', { reason: toMessage(reason) }));
    } finally {
      setSubmitting(false);
    }
  }, [readOnly, workflowDisabled, submitting, value, chip, whisperOn, storedRecipientId, t,
    sendWhisper, clearRecipient, channelId, send, onSendSuccess]);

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
        const step = event.key === 'ArrowDown' ? 1 : -1;
        setHighlight((activeIndex + step + matches.length) % matches.length);
        return;
      }
      if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
        event.preventDefault();
        pickRecipient(matches[activeIndex]);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setListDismissed(true);
        return;
      }
    }
    if (event.key === 'Backspace' && chip !== null) {
      const input = event.currentTarget;
      if (input.selectionStart === 0 && input.selectionEnd === 0) {
        event.preventDefault();
        clearRecipient(channelId);
      }
      return;
    }
    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    void handleSend();
  };

  const handleCompositionEnd = (event: React.CompositionEvent<HTMLTextAreaElement>): void => {
    composingRef.current = false;
    applyText((event.target as HTMLTextAreaElement).value);
  };

  const inputDisabled = readOnly || workflowDisabled || submitting;
  const canSend = !inputDisabled && value.trim().length > 0;
  const whisperState = chip !== null;
  const chipElement = chip !== null
    ? <WhisperChip name={chip.displayName} disabled={inputDisabled} onRemove={() => { clearRecipient(channelId); }} />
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
      onChange={(event) => { applyText(event.target.value); }}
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
