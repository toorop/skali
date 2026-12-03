import { Link } from 'react-router-dom';
import { useI18n } from '../../i18n';
import { useAuth } from '../../lib/auth';
import type { SiteLegalInfo } from '../../lib/types';

export function hasConfiguredLegalNotice(legal?: SiteLegalInfo | null): boolean {
  if (!legal) return false;
  return Boolean(
    legal.publisherName.trim() ||
      legal.contactEmail.trim() ||
      legal.publisherDetails.trim() ||
      legal.hostingProvider.trim() ||
      legal.customNotice.trim(),
  );
}

export function Footer() {
  const { t } = useI18n();
  const { site } = useAuth();
  const year = new Date().getFullYear();
  const showLegal = hasConfiguredLegalNotice(site.legal);
  const ownerLabel = site.legal?.publisherName?.trim() || site.name;

  return (
    <footer className="mt-12 border-t border-[var(--border)]/60">
      <div className="mx-auto flex max-w-[1800px] flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-4 text-xs text-[var(--muted)] sm:px-6">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>
            © {year} {ownerLabel}
          </span>
          <span aria-hidden="true" className="opacity-50">
            ·
          </span>
          <a
            href="https://github.com/toorop/skali"
            target="_blank"
            rel="noopener"
            className="transition hover:text-[var(--fg)]"
          >
            {t('footer.poweredBy')}
          </a>
        </div>

        <nav className="flex items-center gap-4">
          {showLegal && (
            <Link to="/legal" className="transition hover:text-[var(--fg)]">
              {t('footer.legal')}
            </Link>
          )}
          <Link to="/privacy" className="transition hover:text-[var(--fg)]">
            {t('footer.privacy')}
          </Link>
        </nav>
      </div>
    </footer>
  );
}
