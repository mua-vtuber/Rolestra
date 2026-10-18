/**
 * LicenseDialog — shows the full license text from the About tab.
 *
 * Same Radix Dialog frame as the other confirm windows (panel tokens, header
 * row with a close button); the body is the bundled `LICENSE` file in a
 * scrollable monospace block.
 */
import * as Dialog from '@radix-ui/react-dialog';
import { clsx } from 'clsx';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '../../../components/primitives/button';
import { ABOUT_LICENSE_NAME, ABOUT_LICENSE_TEXT } from './about-credits';

export interface LicenseDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function LicenseDialog({ open, onOpenChange }: LicenseDialogProps): ReactElement {
  const { t } = useTranslation();

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm" />
        <Dialog.Content
          data-testid="settings-about-license-dialog"
          aria-describedby={undefined}
          className={clsx(
            'fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2',
            'w-[min(36rem,calc(100vw-2rem))]',
            'bg-panel-bg text-fg border border-panel-border rounded-panel shadow-panel',
          )}
        >
          <div className="flex items-center justify-between px-5 py-4 border-b border-border-soft bg-panel-header-bg">
            <Dialog.Title className="text-base font-display font-semibold">
              {t('settings.about.licenseDialogTitle', { name: ABOUT_LICENSE_NAME })}
            </Dialog.Title>
            <Dialog.Close asChild>
              <Button
                type="button"
                tone="ghost"
                size="sm"
                data-testid="settings-about-license-close"
                aria-label={t('settings.about.licenseClose')}
              >
                <span aria-hidden="true">{'✕'}</span>
              </Button>
            </Dialog.Close>
          </div>
          <pre
            data-testid="settings-about-license-text"
            className="px-5 py-4 max-h-[60vh] overflow-y-auto whitespace-pre-wrap font-mono text-xs text-fg"
          >
            {ABOUT_LICENSE_TEXT}
          </pre>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
