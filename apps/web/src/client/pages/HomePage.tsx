import { Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { VideoCard } from '../components/video/VideoCard';
import { useI18n } from '../i18n';
import { apiRequest } from '../lib/api';
import type { CollectionItem, TagItem, VideoSummary } from '../lib/types';

export function HomePage() {
  const { t } = useI18n();
  const [searchParams, setSearchParams] = useSearchParams();

  const q = searchParams.get('q') || '';
  const collection = searchParams.get('collection') || '';
  const tag = searchParams.get('tag') || '';
  const sort = searchParams.get('sort') || 'recorded_desc';

  const [videos, setVideos] = useState<VideoSummary[]>([]);
  const [collections, setCollections] = useState<CollectionItem[]>([]);
  const [tags, setTags] = useState<TagItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [mobileSearch, setMobileSearch] = useState(q);
  const mobileTimerRef = useRef<number | null>(null);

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

  useEffect(() => {
    let cancelled = false;
    setLoading(true);

    const run = async () => {
      try {
        if (q.trim()) {
          const data = await apiRequest<{ videos: VideoSummary[] }>(
            `/api/search?q=${encodeURIComponent(q.trim())}`,
          );
          if (!cancelled) setVideos(data.videos);
        } else {
          const params = new URLSearchParams();
          if (collection) params.set('collection', collection);
          if (tag) params.set('tag', tag);
          if (sort) params.set('sort', sort);
          const data = await apiRequest<{ videos: VideoSummary[] }>(
            `/api/videos?${params.toString()}`,
          );
          if (!cancelled) setVideos(data.videos);
        }
      } catch {
        if (!cancelled) setVideos([]);
      } finally {
        if (!cancelled) {
          setLoading(false);
          setHasLoadedOnce(true);
        }
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [q, collection, tag, sort]);

  const updateParam = (key: string, value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== 'q') next.delete('q');
    setSearchParams(next);
  };

  return (
    <main className="mx-auto max-w-[1680px] px-4 py-6 sm:px-6">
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

      {/* Filters bar */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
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
        <div
          className={`grid grid-cols-1 gap-6 transition-opacity sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 ${
            loading ? 'opacity-60' : 'opacity-100'
          }`}
        >
          {videos.map((v) => (
            <VideoCard key={v.id} video={v} />
          ))}
        </div>
      )}
    </main>
  );
}
