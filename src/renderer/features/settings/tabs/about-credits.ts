/**
 * Credits shown in the About tab. Names are proper nouns, so they are kept
 * here once instead of in the translation catalog; only the row labels go
 * through t().
 *
 * The license text is the repository's own `LICENSE` file, bundled at build
 * time (Vite `?raw`), so the About tab always shows the file that ships with
 * the source.
 */
import licenseText from '../../../../../LICENSE?raw';

export const ABOUT_DIRECTOR = 'Mua_VTuber';
export const ABOUT_MAKERS: readonly string[] = ['Claude Code', 'Codex'];
export const ABOUT_LICENSE_NAME = 'MIT';
export const ABOUT_LICENSE_TEXT: string = licenseText;
