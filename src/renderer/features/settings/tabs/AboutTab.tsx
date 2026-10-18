/**
 * AboutTab — application metadata (name, platform, version) and credits
 * (director, makers, license with a "view license" window).
 *
 * Name and version come from the shared constants main also reports
 * (`app:get-info`); the platform comes from the preload bridge
 * (`window.arena.platform`) so the renderer never imports `electron`
 * directly. A missing bridge is an error, not an "unknown" placeholder.
 * It has no "AI 추가" button: adding an AI lives only in the AI tab
 * (2026-10-01 user decision).
 */
import { useState, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '../../../components/primitives/button';
import { APP_NAME, APP_VERSION } from '../../../../shared/constants';
import { ABOUT_DIRECTOR, ABOUT_LICENSE_NAME, ABOUT_MAKERS } from './about-credits';
import { LicenseDialog } from './LicenseDialog';

function arenaPlatform(): string {
  const arena = (window as unknown as { arena?: { platform?: unknown } }).arena;
  if (typeof arena?.platform !== 'string') {
    throw new Error('AboutTab: window.arena.platform is not available from the preload bridge');
  }
  return arena.platform;
}

export function AboutTab(): ReactElement {
  const { t } = useTranslation();
  const platform = arenaPlatform();
  const [licenseOpen, setLicenseOpen] = useState(false);

  return (
    <section
      data-testid="settings-tab-about"
      className="space-y-4 max-w-xl"
    >
      <header>
        <h2 className="text-sm font-display font-semibold">
          {t('settings.about.title')}
        </h2>
        <p className="text-xs text-fg-muted mt-0.5">
          {t('settings.about.description')}
        </p>
      </header>

      <dl className="text-xs space-y-2">
        <Row label={t('settings.about.appName')}>{APP_NAME}</Row>
        <Row label={t('settings.about.platform')}>
          <span data-testid="settings-about-platform" className="font-mono">
            {platform}
          </span>
        </Row>
        <Row label={t('settings.about.version')}>
          <span data-testid="settings-about-version" className="font-mono">
            {APP_VERSION}
          </span>
        </Row>
        <Row label={t('settings.about.director')}>
          <span data-testid="settings-about-director">{ABOUT_DIRECTOR}</span>
        </Row>
        <Row label={t('settings.about.makers')}>
          <span data-testid="settings-about-makers">{ABOUT_MAKERS.join(', ')}</span>
        </Row>
        <Row label={t('settings.about.license')}>
          <span className="flex items-center gap-2">
            <span data-testid="settings-about-license">{ABOUT_LICENSE_NAME}</span>
            <Button
              type="button"
              tone="ghost"
              size="sm"
              data-testid="settings-about-license-view"
              onClick={() => setLicenseOpen(true)}
            >
              {t('settings.about.viewLicense')}
            </Button>
          </span>
        </Row>
      </dl>

      <LicenseDialog open={licenseOpen} onOpenChange={setLicenseOpen} />
    </section>
  );
}

function Row({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="grid grid-cols-[120px_1fr] gap-2 items-start py-1 border-b border-border-soft">
      <dt className="text-fg-muted">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
