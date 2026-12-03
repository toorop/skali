import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Bell, LogIn, LogOut, Moon, Search, Settings, Sun, X } from 'lucide-react';
import { SkaliLogo } from './SkaliLogo';
import { useI18n } from '../../i18n';
import { useAuth } from '../../lib/auth';
import { useTheme } from '../../lib/theme';

export function Header() {
  const { user, site, draftsCount, logout } = useAuth();
  const { t, locale, setLocale } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const isAdminPage = location.pathname.startsWith('/admin');
  const isCollectionsIndex = location.pathname === '/collections';
  const isCollectionDetail = location.pathname.startsWith('/c/');
  const isContextualSearchRoute =
    location.pathname === '/' || isAdminPage || isCollectionsIndex || isCollectionDetail;

  const urlQuery = isContextualSearchRoute ? searchParams.get('q') || '' : '';
  const [query, setQuery] = useState(urlQuery);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const debounceTimerRef = useRef<number | null>(null);

  const buildSearchTarget = (trimmed: string) => {
    if (isContextualSearchRoute && location.pathname !== '/') {
      const next = new URLSearchParams(searchParams);
      if (trimmed) next.set('q', trimmed);
      else next.delete('q');
      const qs = next.toString();
      return qs ? `${location.pathname}?${qs}` : location.pathname;
    }
    return trimmed ? `/?q=${encodeURIComponent(trimmed)}` : '/';
  };

  // Keep header input synced when URL query or route changes externally
  useEffect(() => {
    if (debounceTimerRef.current === null) {
      setQuery(urlQuery);
    }
  }, [urlQuery]);

  useEffect(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    setQuery(urlQuery);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  // Re-show the draft notice if the number of pending drafts increases
  useEffect(() => {
    if (draftsCount > 0) {
      setBannerDismissed(false);
    }
  }, [draftsCount]);

  const handleQueryChange = (nextValue: string) => {
    setQuery(nextValue);
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }

    const trimmed = nextValue.trim();
    if (!trimmed) {
      if (isContextualSearchRoute && urlQuery) {
        navigate(buildSearchTarget(''), { replace: true });
      }
      return;
    }

    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      navigate(buildSearchTarget(trimmed), {
        replace: isContextualSearchRoute,
      });
    }, 220);
  };

  const onSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const q = query.trim();
    navigate(buildSearchTarget(q), {
      replace: isContextualSearchRoute,
    });
  };

  const clearSearch = () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    setQuery('');
    if (isContextualSearchRoute && urlQuery) {
      navigate(buildSearchTarget(''), { replace: true });
    }
  };

  const searchPlaceholder = isAdminPage
    ? t('admin.searchPlaceholder')
    : isCollectionsIndex
      ? t('collections.searchPlaceholder')
      : isCollectionDetail
        ? t('collections.searchVideosPlaceholder')
        : t('nav.searchPlaceholder');

  const showDraftBanner =
    user?.role === 'admin' &&
    draftsCount > 0 &&
    !bannerDismissed &&
    !location.pathname.startsWith('/admin');

  const draftNoticeLabel =
    draftsCount === 1
      ? t('admin.draftsNoticeOne')
      : t('admin.draftsNoticeMany').replace('{count}', String(draftsCount));

  return (
    <>
      <header className="sticky top-0 z-30 border-b bg-[var(--bg)]/95 backdrop-blur-sm">
        <div className="mx-auto flex h-14 max-w-[1680px] items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-center gap-6">
            <Link
              to="/"
              className="flex items-center gap-2 text-base font-semibold tracking-tight text-[var(--fg)]"
            >
              <SkaliLogo className="h-6 w-6" />
              <span>{site.name}</span>
            </Link>
            <nav className="hidden items-center gap-4 text-sm sm:flex">
              <Link to="/" className="text-[var(--muted)] transition hover:text-[var(--fg)]">
                {t('nav.home')}
              </Link>
              <Link
                to="/collections"
                className="text-[var(--muted)] transition hover:text-[var(--fg)]"
              >
                {t('nav.collections')}
              </Link>
              {user?.role === 'admin' && (
                <Link
                  to="/admin"
                  className="flex items-center gap-1.5 text-[var(--muted)] transition hover:text-[var(--fg)]"
                >
                  <span>{t('nav.admin')}</span>
                  {draftsCount > 0 && (
                    <span
                      title={draftNoticeLabel}
                      className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-amber-600 dark:text-amber-300"
                    >
                      {draftsCount}
                    </span>
                  )}
                </Link>
              )}
            </nav>
          </div>

          <form onSubmit={onSearchSubmit} className="relative hidden max-w-md flex-1 md:block">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--muted)]" />
            <input
              type="text"
              value={query}
              onChange={(e) => handleQueryChange(e.target.value)}
              placeholder={searchPlaceholder}
              className="w-full rounded-md border bg-[var(--surface)] py-1.5 pr-8 pl-9 text-sm text-[var(--fg)] placeholder:text-[var(--muted)] focus:outline-none focus:ring-1 focus:ring-[var(--muted)]"
            />
            {query && (
              <button
                type="button"
                onClick={clearSearch}
                aria-label={t('common.close')}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-[var(--muted)] transition hover:text-[var(--fg)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </form>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setLocale(locale === 'fr' ? 'en' : 'fr')}
              className="rounded px-2 py-1 text-xs font-medium uppercase text-[var(--muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--fg)]"
              title="Language"
            >
              {locale}
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              className="rounded p-1.5 text-[var(--muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--fg)]"
              aria-label="Toggle theme"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            {user?.role === 'admin' && (
              <Link
                to="/admin"
                className="relative rounded p-1.5 text-[var(--muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--fg)] sm:hidden"
                title={t('nav.admin')}
              >
                <Settings className="h-4 w-4" />
                {draftsCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[9px] font-bold text-black">
                    {draftsCount}
                  </span>
                )}
              </Link>
            )}

            {user ? (
              <div className="flex items-center gap-2">
                <span className="hidden text-xs text-[var(--muted)] lg:inline">
                  {user.displayName}
                </span>
                <button
                  type="button"
                  onClick={() => void logout()}
                  className="flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium text-[var(--fg)] transition hover:bg-[var(--surface-hover)]"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{t('nav.logout')}</span>
                </button>
              </div>
            ) : (
              <Link
                to="/login"
                className="flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium text-[var(--fg)] transition hover:bg-[var(--surface-hover)]"
              >
                <LogIn className="h-3.5 w-3.5" />
                <span>{t('nav.login')}</span>
              </Link>
            )}
          </div>
        </div>
      </header>

      {showDraftBanner && (
        <div className="border-b border-amber-500/25 bg-amber-500/10 text-xs">
          <div className="mx-auto flex max-w-[1680px] items-center justify-between gap-3 px-4 py-2 sm:px-6">
            <div className="flex items-center gap-2 text-amber-700 dark:text-amber-200">
              <Bell className="h-3.5 w-3.5 shrink-0" />
              <span>{draftNoticeLabel}</span>
            </div>
            <div className="flex items-center gap-2">
              <Link
                to="/admin"
                className="rounded-md border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 font-medium text-amber-800 transition hover:bg-amber-500/25 dark:text-amber-100"
              >
                {t('admin.reviewDrafts')}
              </Link>
              <button
                type="button"
                onClick={() => setBannerDismissed(true)}
                aria-label={t('common.close')}
                className="rounded p-1 text-amber-700/70 transition hover:bg-amber-500/15 hover:text-amber-800 dark:text-amber-200/70 dark:hover:text-amber-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
