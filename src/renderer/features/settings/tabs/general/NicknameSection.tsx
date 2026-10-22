/**
 * "내 이름" (settings "일반", spec 2026-10-22 user-nickname 8-2): the one
 * app-wide nickname the AIs see.
 *
 * Opening reads `user:get-nickname` again through the user-profile store; a
 * failed read is shown with its cause and never pretends a name. The field
 * still opens empty with "기본값으로" beside it, because a broken stored
 * value is fixed exactly here: main fails every AI turn until a valid name is
 * saved over it (spec 4-2, 6-4), and `user:set-nickname` accepts that. Typing checks the value with the shared
 * `validateUserNickname` (the rule main and the IPC schema use too); an
 * empty field is not an error, it only disables "저장" (clearing is "기본값으로").
 * Saving goes through the store, so every screen that shows the name follows
 * at once. A refusal shows its own sentence; nothing is retried silently.
 */
import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';

import { Button } from '../../../../components/primitives/button';
import { useUserProfileStore } from '../../../../stores/user-profile-store';
import { ipcErrorText, readIpcErrorCause } from '../../../../../shared/ipc-error';
import {
  MODEL_USER_DEFAULT_NAME, USER_NICKNAME_MAX_LENGTH, validateUserNickname, type UserNicknameProblem,
} from '../../../../../shared/user-profile-types';
import { SettingsSection } from './SettingsSection';

/** The sentence for a typed value that breaks the rule; `empty` only disables saving. */
function problemText(t: TFunction, problem: UserNicknameProblem): string | null {
  switch (problem) {
    case 'empty': return null;
    case 'too_long': return t('settings.general.nickname.problem.too_long', { max: USER_NICKNAME_MAX_LENGTH });
    case 'invalid_character': return t('settings.general.nickname.problem.invalid_character');
  }
}

function saveFailureText(t: TFunction, reason: unknown): string {
  return readIpcErrorCause(reason) === 'user-name-in-use'
    ? t('settings.general.nickname.nameInUse')
    : t('settings.general.nickname.saveFailed', { message: ipcErrorText(reason) });
}

export function NicknameSection(): ReactElement {
  const { t } = useTranslation();
  const stored = useUserProfileStore((store) => store.state);
  const loadError = useUserProfileStore((store) => store.error);
  const load = useUserProfileStore((store) => store.load);
  const save = useUserProfileStore((store) => store.save);
  // null while the user has not typed since the last load or save: the field shows the stored name.
  const [draft, setDraft] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => { void load(); }, [load]);

  // A failed read still allows writing a new name or clearing it (see above);
  // only the first answer still in flight keeps the field locked.
  const editable = stored !== null || loadError !== null;
  const value = draft ?? stored?.nickname ?? '';
  const checked = validateUserNickname(value);
  const problem = checked.ok ? null : problemText(t, checked.problem);
  const canSave = editable && !pending && checked.ok && checked.value !== stored?.nickname;

  const submit = async (nickname: string | null): Promise<void> => {
    setPending(true);
    setSaveError(null);
    setSaved(false);
    try {
      await save(nickname);
      setDraft(null);
      setSaved(true);
    } catch (reason) {
      setSaveError(saveFailureText(t, reason));
    } finally {
      setPending(false);
    }
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (canSave && checked.ok) void submit(checked.value);
  };

  return (
    <SettingsSection title={t('settings.general.nickname.title')} testId="settings-nickname">
      <form onSubmit={onSubmit} className="flex max-w-3xl flex-wrap items-center gap-2">
        <input data-testid="settings-nickname-input" aria-label={t('settings.general.nickname.inputLabel')}
          value={value} disabled={!editable || pending} aria-invalid={problem !== null}
          onChange={(event) => { setDraft(event.target.value); setSaved(false); setSaveError(null); }}
          className="min-w-0 flex-1 rounded-panel border border-panel-border bg-sunk px-3 py-2 text-sm" />
        <Button type="submit" tone="primary" size="md" data-testid="settings-nickname-save" disabled={!canSave}>
          {t('settings.general.nickname.save')}
        </Button>
        {loadError !== null || (stored !== null && stored.nickname !== null) ? (
          <Button type="button" tone="secondary" size="md" data-testid="settings-nickname-reset"
            disabled={pending} onClick={() => void submit(null)}>
            {t('settings.general.nickname.reset')}
          </Button>
        ) : null}
      </form>
      <p className="text-meta text-fg-muted">{t('settings.general.nickname.help', { name: MODEL_USER_DEFAULT_NAME })}</p>
      {loadError !== null ? (
        <p data-testid="settings-nickname-load-error" role="alert" className="text-xs text-danger-text">
          {t('settings.general.nickname.loadFailed', { message: loadError })}
        </p>
      ) : null}
      {problem !== null ? (
        <p data-testid="settings-nickname-problem" role="alert" className="text-xs text-danger-text">{problem}</p>
      ) : null}
      {saveError !== null ? (
        <p data-testid="settings-nickname-save-error" role="alert" className="text-xs text-danger-text">{saveError}</p>
      ) : null}
      {saved ? (
        <p data-testid="settings-nickname-saved" role="status" className="text-xs text-success">
          {t('settings.general.nickname.saved')}
        </p>
      ) : null}
    </SettingsSection>
  );
}
