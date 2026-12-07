import { Loader2, Search, SlidersHorizontal, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { VideoCard } from '../components/video/VideoCard';
import { useI18n } from '../i18n';
import { apiRequest } from '../lib/api';
import type { CollectionItem, TagItem, VideoSummary } from '../lib/types';

const PAGE_SIZE = 24;

export function HomePage() {
  const { t } = useI18n();
  const [searchParams, setSearchParams] = useSearchParams();

  const q = searchParams.get('q') || '';
  const collection = searchParams.get('collection') || '';
  const tag = searchParams.get('tag') || '';
  const sort = searchParams.get('sort') || 'recorded_desc';

  const [videos, setVideos] = useState<VideoSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [collections, setCollections] = useState<CollectionItem[]>([]);
  const [tags, setTags] = useState<TagItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [mobileSearch, setMobileSearch] = useState(q);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const mobileTimerRef = useRef<number | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const requestSeqRef = useRef(0);
  const loadingMoreRef = useRef(false);

  useEffect(() => {
    setMobileSearch(q);
  }, [q]);

  useEffect(() => {
    return () => {
      if (mobileTimerRef.current !== null) {
        window.clearTimeout(mobileTimerRef.current);
      }
    };
  }, []);

  const handleMobileSearchChange = (nextValue: string) => {
    setMobileSearch(nextValue);
    if (mobileTimerRef.current !== null) {
      window.clearTimeout(mobileTimerRef.current);
      mobileTimerRef.current = null;
    }
    const trimmed = nextValue.trim();
    if (!trimmed) {
      const next = new URLSearchParams(searchParams);
      next.delete('q');
      setSearchParams(next, { replace: true });
      return;
    }
    mobileTimerRef.current = window.setTimeout(() => {
      mobileTimerRef.current = null;
      const next = new URLSearchParams(searchParams);
      next.set('q', trimmed);
      setSearchParams(next, { replace: true });
    }, 220);
  };

  useEffect(() => {
    Promise.all([
      apiRequest<{ collections: CollectionItem[] }>('/api/collections').catch(() => ({
        collections: [],
      })),
      apiRequest<{ tags: TagItem[] }>('/api/videos/tags').catch(() => ({ tags: [] })),
    ]).then(([colData, tagData]) => {
      setCollections(colData.collections);
      setTags(tagData.tags);
    });
  }, []);

  const fetchPage = useCallback(
    async (offset: number) => {
      if (q.trim()) {
        const params = new URLSearchParams();
        params.set('q', q.trim());
        params.set('limit', String(PAGE_SIZE));
        params.set('offset', String(offset));
        return apiRequest<{ videos: VideoSummary[]; total: number }>(
          `/api/search?${params.toString()}`,
        );
      }
      const params = new URLSearchParams();
      if (collection) params.set('collection', collection);
      if (tag) params.set('tag', tag);
      if (sort) params.set('sort', sort);
      params.set('limit', String(PAGE_SIZE));
      params.set('offset', String(offset));
      return apiRequest<{ videos: VideoSummary[]; total: number }>(
        `/api/videos?${params.toString()}`,
      );
    },
    [q, collection, tag, sort],
  );

  useEffect(() => {
    const seq = ++requestSeqRef.current;
    loadingMoreRef.current = false;
    setLoading(true);
    setLoadingMore(false);

    const run = async () => {
      try {
        const data = await fetchPage(0);
        if (requestSeqRef.current !== seq) return;
        setVideos(data.videos);
        setTotal(typeof data.total === 'number' ? data.total : data.videos.length);
      } catch {
        if (requestSeqRef.current !== seq) return;
        setVideos([]);
        setTotal(0);
      } finally {
        if (requestSeqRef.current === seq) {
          setLoading(false);
          setHasLoadedOnce(true);
        }
      }
    };

    void run();
  }, [fetchPage]);

  const hasMore = videos.length < total;

  const loadMore = useCallback(async () => {
    if (loading || loadingMoreRef.current || videos.length >= total) return;
    const seq = requestSeqRef.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const data = await fetchPage(videos.length);
      if (requestSeqRef.current !== seq) return;
      setVideos((prev) => {
        const seen = new Set(prev.map((v) => v.id));
        const next = data.videos.filter((v) => !seen.has(v.id));
        return next.length > 0 ? [...prev, ...next] : prev;
      });
      if (typeof data.total === 'number') {
        setTotal(data.total);
      }
    } catch {
      // Keep already-loaded videos visible; user can retry via the fallback button
    } finally {
      if (requestSeqRef.current === seq) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [fetchPage, loading, videos.length, total]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore || loading) return;
    if (typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void loadMore();
        }
      },
      { rootMargin: '400px 0px' },
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [hasMore, loading, loadMore]);

  const updateParam = (key: string, value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== 'q') next.delete('q');
    setSearchParams(next);
  };

  const resetCatalogFilters = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('collection');
    next.delete('tag');
    next.delete('sort');
    setSearchParams(next);
  };

  const activeFilterCount =
    (collection ? 1 : 0) + (tag ? 1 : 0) + (!q && sort !== 'recorded_desc' ? 1 : 0);
  const activeCollectionTitle =
    collections.find((c) => c.slug === collection)?.title || collection;
  const activeTagName = tags.find((tg) => tg.slug === tag)?.name || tag;
  const hasAnyMobileFilters = collections.length > 0 || tags.length > 0 || !q;

  return (
    <main className="mx-auto max-w-[1800px] px-4 py-6 sm:px-6">
      {/* Mobile search bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          updateParam('q', mobileSearch.trim());
        }}
        className="relative mb-4 md:hidden"
      >
        <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--muted)]" />
        <input
          type="text"
          value={mobileSearch}
          onChange={(e) => handleMobileSearchChange(e.target.value)}
          placeholder={t('nav.searchPlaceholder')}
          className="w-full rounded-md border bg-[var(--surface)] py-2 pr-8 pl-9 text-sm"
        />
        {mobileSearch && (
          <button
            type="button"
            onClick={() => {
              setMobileSearch('');
              updateParam('q', '');
            }}
            aria-label={t('common.close')}
            className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-0.5 text-[var(--muted)] hover:text-[var(--fg)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </form>

      {/* Mobile compact filters toggle & active chips */}
      {(hasAnyMobileFilters || q) && (
        <div className="mb-4 md:hidden">
          <div className="flex flex-wrap items-center gap-2">
            {hasAnyMobileFilters && (
              <button
                type="button"
                onClick={() => setMobileFiltersOpen((v) => !v)}
                aria-expanded={mobileFiltersOpen}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition ${
                  mobileFiltersOpen || activeFilterCount > 0
                    ? 'border-[var(--accent)]/60 bg-[var(--surface)] text-[var(--fg)]'
                    : 'bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span>{t('home.filters')}</span>
                {activeFilterCount > 0 && (
                  <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--accent)] px-1 text-[10px] font-semibold text-[var(--accent-fg)]">
                    {activeFilterCount}
                  </span>
                )}
              </button>
            )}

            {q && (
              <button
                type="button"
                onClick={() => updateParam('q', '')}
                className="inline-flex items-center gap-1 rounded-md border bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--muted)] hover:text-[var(--fg)]"
              >
                <span>« {q} »</span>
                <X className="h-3 w-3" />
              </button>
            )}

            {collection && (
              <button
                type="button"
                onClick={() => updateParam('collection', '')}
                className="inline-flex items-center gap-1 rounded-md border bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--fg)]"
              >
                <span className="max-w-[140px] truncate">{activeCollectionTitle}</span>
                <X className="h-3 w-3 text-[var(--muted)]" />
              </button>
            )}

            {tag && (
              <button
                type="button"
                onClick={() => updateParam('tag', '')}
                className="inline-flex items-center gap-1 rounded-md border bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--fg)]"
              >
                <span className="max-w-[140px] truncate">#{activeTagName}</span>
                <X className="h-3 w-3 text-[var(--muted)]" />
              </button>
            )}
          </div>

          {mobileFiltersOpen && hasAnyMobileFilters && (
            <div className="mt-2.5 space-y-2.5 rounded-lg border bg-[var(--surface)] p-3">
              {collections.length > 0 && (
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-[var(--muted)]">
                    {t('home.filterCollection')}
                  </span>
                  <select
                    value={collection}
                    onChange={(e) => updateParam('collection', e.target.value)}
                    className="w-full rounded-md border bg-[var(--bg)] px-2.5 py-2 text-xs text-[var(--fg)]"
                  >
                    <option value="">{t('home.allCollections')}</option>
                    {collections.map((c) => (
                      <option key={c.id} value={c.slug}>
                        {c.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {tags.length > 0 && (
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-[var(--muted)]">
                    {t('home.filterTag')}
                  </span>
                  <select
                    value={tag}
                    onChange={(e) => updateParam('tag', e.target.value)}
                    className="w-full rounded-md border bg-[var(--bg)] px-2.5 py-2 text-xs text-[var(--fg)]"
                  >
                    <option value="">{t('home.allTags')}</option>
                    {tags.map((tg) => (
                      <option key={tg.id} value={tg.slug}>
                        #{tg.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {!q && (
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-[var(--muted)]">
                    {t('home.filterSort')}
                  </span>
                  <select
                    value={sort}
                    onChange={(e) => updateParam('sort', e.target.value)}
                    className="w-full rounded-md border bg-[var(--bg)] px-2.5 py-2 text-xs text-[var(--fg)]"
                  >
                    <option value="recorded_desc">{t('home.sortRecordedDesc')}</option>
                    <option value="recorded_asc">{t('home.sortRecordedAsc')}</option>
                    <option value="created_desc">{t('home.sortCreatedDesc')}</option>
                    <option value="views_desc">{t('home.sortViewsDesc')}</option>
                  </select>
                </label>
              )}

              {activeFilterCount > 0 && (
                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={resetCatalogFilters}
                    className="text-xs font-medium text-[var(--accent)] hover:underline"
                  >
                    {t('home.resetFilters')}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Desktop filters bar */}
      <div className="mb-6 hidden flex-wrap items-center justify-between gap-3 md:flex">
        <div className="flex flex-wrap items-center gap-2">
          {collections.length > 0 && (
            <select
              value={collection}
              onChange={(e) => updateParam('collection', e.target.value)}
              className="rounded-md border bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--fg)]"
            >
              <option value="">{t('home.allCollections')}</option>
              {collections.map((c) => (
                <option key={c.id} value={c.slug}>
                  {c.title}
                </option>
              ))}
            </select>
          )}

          {tags.length > 0 && (
            <select
              value={tag}
              onChange={(e) => updateParam('tag', e.target.value)}
              className="rounded-md border bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--fg)]"
            >
              <option value="">{t('home.allTags')}</option>
              {tags.map((tg) => (
                <option key={tg.id} value={tg.slug}>
                  #{tg.name}
                </option>
              ))}
            </select>
          )}

          {q && (
            <button
              type="button"
              onClick={() => updateParam('q', '')}
              className="rounded-md border bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--muted)] hover:text-[var(--fg)]"
            >
              « {q} » ×
            </button>
          )}
        </div>

        {!q && (
          <select
            value={sort}
            onChange={(e) => updateParam('sort', e.target.value)}
            className="rounded-md border bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--fg)]"
          >
            <option value="recorded_desc">{t('home.sortRecordedDesc')}</option>
            <option value="recorded_asc">{t('home.sortRecordedAsc')}</option>
            <option value="created_desc">{t('home.sortCreatedDesc')}</option>
            <option value="views_desc">{t('home.sortViewsDesc')}</option>
          </select>
        )}
      </div>

      {loading && !hasLoadedOnce ? (
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="space-y-2">
              <div className="aspect-video animate-pulse rounded-lg bg-[var(--surface)]" />
              <div className="h-4 w-3/4 animate-pulse rounded bg-[var(--surface)]" />
            </div>
          ))}
        </div>
      ) : videos.length === 0 ? (
        <div className="rounded-lg border bg-[var(--surface)] px-6 py-16 text-center">
          <p className="text-sm font-medium text-[var(--fg)]">
            {q ? t('common.noResults') : t('home.emptyTitle')}
          </p>
          {!q && <p className="mt-1.5 text-xs text-[var(--muted)]">{t('home.emptyHint')}</p>}
        </div>
      ) : (
        <>
          <div
            className={`grid grid-cols-1 gap-6 transition-opacity sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 ${
              loading ? 'opacity-60' : 'opacity-100'
            }`}
          >
            {videos.map((v) => (
              <VideoCard key={v.id} video={v} />
            ))}
          </div>

          {hasMore && (
            <div ref={sentinelRef} className="mt-8 flex flex-col items-center gap-2 py-4">
              {loadingMore ? (
                <div className="flex items-center gap-2 text-xs text-[var(--muted)]">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>{t('common.loading')}</span>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => void loadMore()}
                  className="rounded-md border bg-[var(--surface)] px-4 py-1.5 text-xs font-medium text-[var(--fg)] transition hover:bg-[var(--surface-hover)]"
                >
                  {t('home.loadMore')}
                </button>
              )}
              <span className="text-[11px] tabular-nums text-[var(--muted)]">
                {t('home.showingCount')
                  .replace('{shown}', String(videos.length))
                  .replace('{total}', String(total))}
              </span>
            </div>
          )}
        </>
      )}
    </main>
  );
}
