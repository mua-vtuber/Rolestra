/**
 * NarrationComposer — spectator narration input shown in place of the player
 * speech composer (spec `docs/specs/2026-12-10-participant-spectator-mode.md`
 * §1-4, §6-3).
 */
import { clsx } from 'clsx';
import { useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import {
  NARRATION_MAX_CHARS,
  validateNarrationText,
} from '../../../shared/room-narration-types';
import { notifyError } from '../../components/ErrorBoundary';
import { invoke } from '../../ipc/invoke';
import { channelHasActivity, useChatActivityStore } from '../../stores/chat-activity-store';
import { useTheme } from '../../theme/use-theme';
import { roomControlErrorKey } from '../rooms/room-control-errors';

export interface NarrationComposerProps {
  channelId: string;
  onPosted?: () => void;
  className?: string;
}

export function NarrationComposer({ channelId, onPosted, className }: NarrationComposerProps): ReactElement {
  const { t } = useTranslation();
  const { token } = useTheme();
  const [text, setText] = useState('');
  const [pending, setPending] = useState(false);
  const [switchingSeat, setSwitchingSeat] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const composingRef = useRef(false);
  const submittingRef = useRef(false);

  const roundActive = useChatActivityStore(
    (state) => Boolean(state.activeRounds[channelId]) || channelHasActivity(state, channelId),
  );

  const trimmedLength = Array.from(text.trim()).length;
  const validation = validateNarrationText(text);
  const tooLong = trimmedLength > NARRATION_MAX_CHARS;
  const canPost = !pending && validation.ok;

  const handlePost = async (): Promise<void> => {
    if (!canPost || submittingRef.current) return;
    submittingRef.current = true;
    setPending(true);
    setErrorKey(null);
    try {
      await invoke('room:post-narration', { channelId, text });
      setText('');
      onPosted?.();
    } catch (error) {
      setErrorKey(roomControlErrorKey('narration', error) ?? 'rooms.actionFailed');
    } finally {
      submittingRef.current = false;
      setPending(false);
    }
  };

  const handleSwitchToPlayer = async (): Promise<void> => {
    if (switchingSeat) return;
    setSwitchingSeat(true);
    try {
      await invoke('room:set-user-seat', { channelId, seat: 'player' });
    } catch (error) {
      const key = roomControlErrorKey('seat', error);
      notifyError(key !== null ? t(key) : t('rooms.actionFailed'));
    } finally {
      setSwitchingSeat(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || composingRef.current) return;
    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    void handlePost();
  };

  const logLayout = token.messageLayout === 'log';

  return (
    <div
      data-testid="narration-composer"
      className={clsx(
        'flex shrink-0 flex-col gap-1.5 border-t border-border-soft px-5 py-3',
        logLayout ? 'bg-canvas' : 'bg-elev',
        className,
      )}
    >
      <div className="flex items-end gap-2">
        <textarea
          data-testid="narration-textarea"
          rows={1}
          value={text}
          disabled={pending}
          placeholder={t('messenger.narration.placeholder')}
          aria-label={t('messenger.narration.placeholder')}
          aria-invalid={tooLong}
          onChange={(event) => {
            setText(event.target.value);
            setErrorKey(null);
          }}
          onCompositionStart={() => { composingRef.current = true; }}
          onCompositionEnd={() => { composingRef.current = false; }}
          onKeyDown={handleKeyDown}
          className={clsx(
            'h-11 min-w-0 flex-1 resize-none border border-border bg-narration-bg px-3 py-2.5 text-body text-narration-fg outline-none',
            '[font-style:var(--font-style-narration)] placeholder:text-fg-subtle disabled:cursor-not-allowed disabled:opacity-50',
            !logLayout && '[clip-path:var(--clip-control)]',
          )}
        />
        <button
          type="button"
          data-testid="narration-submit"
          disabled={!canPost}
          onClick={() => { void handlePost(); }}
          className={clsx(
            'h-11 shrink-0 px-4 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40',
            logLayout
              ? 'text-brand-text hover:underline'
              : 'bg-brand text-brand-fg [clip-path:var(--clip-control)]',
          )}
        >
          {t('messenger.narration.submit')}
        </button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-micro text-fg-muted">
        <div className="flex flex-wrap items-center gap-2">
          <span data-testid="composer-spectator-notice">{t('messenger.composer.spectatorDisabled')}</span>
          <button
            type="button"
            data-testid="composer-switch-to-player"
            disabled={switchingSeat}
            onClick={() => { void handleSwitchToPlayer(); }}
            className="font-medium text-brand-text hover:underline disabled:opacity-50"
          >
            {t('messenger.composer.switchToPlayer')}
          </button>
          {roundActive ? (
            <span data-testid="narration-queued-hint" className="text-brand-text">
              {t('messenger.narration.queued')}
            </span>
          ) : null}
        </div>
        <span data-testid="narration-count" className={tooLong ? 'text-danger-text' : 'text-fg-muted'}>
          {`${trimmedLength} / ${NARRATION_MAX_CHARS}`}
        </span>
      </div>
      {errorKey !== null ? (
        <p data-testid="narration-error" role="alert" className="text-xs text-danger-text">
          {errorKey === 'rooms.actionFailed' ? t('rooms.actionFailed') : t(errorKey)}
        </p>
      ) : null}
    </div>
  );
}
