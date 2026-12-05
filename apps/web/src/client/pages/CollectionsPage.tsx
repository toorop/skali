import { Film, Folder, Search, Share2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { SharePanel } from '../components/video/SharePanel';
import { VideoCard } from '../components/video/VideoCard';
import { useI18n } from '../i18n';
import { apiRequest } from '../lib/api';
import { useAuth } from '../lib/auth';
import type { CollectionItem, VideoSummary } from '../lib/types';

function normalizeForFilter(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function CollectionsPage() {
  const { t } = useI18n();
  const [searchParams, setSearchParams] = useSearchParams();
  const [collections, setCollections] = useState<CollectionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const q = (searchParams.get('q') || '').trim();

  useEffect(() => {
    apiRequest<{ collections: CollectionItem[] }>('/api/collections')
      .then((d) => setCollections(d.collections))
      .catch(() => setCollections([]))
      .finally(() => setLoading(false));
  }, []);

  const filteredCollections = useMemo(() => {
    const tokens = normalizeForFilter(q).split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return collections;
    return collections.filter((c) => {
      const haystack = normalizeForFilter(`${c.title} ${c.description || ''}`);
      return tokens.every((tok) => haystack.includes(tok));
    });
  }, [collections, q]);

  const setQueryParam = (val: string) => {
    const next = new URLSearchParams(searchParams);
    if (val) next.set('q', val);
    else next.delete('q');
    setSearchParams(next, { replace: true });
  };

  return (
    <main className="mx-auto max-w-[1800px] px-4 py-6 sm:px-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold">{t('nav.collections')}</h1>
        <div className="flex items-center gap-2">
          <div className="relative md:hidden">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
            <input
              type="text"
              value={searchParams.get('q') || ''}
              onChange={(e) => setQueryParam(e.target.value)}
              placeholder={t('collections.searchPlaceholder')}
              className="w-52 rounded-md border bg-[var(--surface)] py-1.5 pr-7 pl-8 text-xs text-[var(--fg)] placeholder:text-[var(--muted)]"
            />
            {q && (
              <button
                type="button"
                onClick={() => setQueryParam('')}
                aria-label={t('common.close')}
                className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-[var(--muted)] hover:text-[var(--fg)]"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
          {q && (
            <button
              type="button"
              onClick={() => setQueryParam('')}
              className="flex items-center gap-1.5 rounded-md border bg-[var(--surface)] px-2.5 py-1 text-xs text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--fg)]"
            >
              <span>
                « {q} » ({filteredCollections.length}/{collections.length})
              </span>
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <p className="text-sm text-[var(--muted)]">{t('common.loading')}</p>
      ) : filteredCollections.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">{t('common.noResults')}</p>
      ) : (
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          {filteredCollections.map((c) => (
            <Link
              key={c.id}
              to={`/c/${c.slug}`}
              className="group overflow-hidden rounded-lg border bg-[var(--surface)] transition hover:border-[var(--muted)]/50 hover:bg-[var(--surface-hover)]"
            >
              <div className="relative aspect-video w-full overflow-hidden bg-[var(--bg)]">
                {c.coverThumbnailUrl ? (
                  <img
                    src={c.coverThumbnailUrl}
                    alt={c.title}
                    loading="lazy"
                    className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[var(--surface)] to-[var(--bg)]">
                    <Folder className="h-10 w-10 text-[var(--muted)]/50" />
                  </div>
                )}
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-black/75 to-transparent" />
                <span className="absolute right-2.5 bottom-2.5 flex items-center gap-1 rounded bg-black/75 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-xs">
                  <Film className="h-3 w-3 text-amber-400" />
                  <span className="tabular-nums">{c.videoCount ?? 0}</span>
                </span>
                {c.visibility !== 'public' && (
                  <span className="absolute top-2.5 left-2.5 rounded bg-black/70 px-2 py-0.5 text-[10px] font-medium text-white/90 backdrop-blur-xs">
                    {t(`visibility.${c.visibility}`)}
                  </span>
                )}
              </div>
              <div className="p-4">
                <h2 className="truncate text-base font-medium text-[var(--fg)]">{c.title}</h2>
                {c.description && (
                  <p className="mt-1 line-clamp-2 text-xs text-[var(--muted)]">{c.description}</p>
                )}
              </div>
            </Link>
          ))}
        </div>
      )}
    </main>
  );
}

export function CollectionDetailPage() {
  const { slug } = useParams<{ slug: string }>();
  const { t } = useI18n();
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [collection, setCollection] = useState<CollectionItem | null>(null);
  const [videos, setVideos] = useState<VideoSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [showShare, setShowShare] = useState(false);
  const q = (searchParams.get('q') || '').trim();

  useEffect(() => {
    if (!slug) return;
    apiRequest<{ collection: CollectionItem; videos: VideoSummary[] }>(`/api/collections/${slug}`)
      .then((d) => {
        setCollection(d.collection);
        setVideos(d.videos);
      })
      .catch(() => setCollection(null))
      .finally(() => setLoading(false));
  }, [slug]);

  const filteredVideos = useMemo(() => {
    const tokens = normalizeForFilter(q).split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return videos;
    return videos.filter((v) => {
      const haystack = normalizeForFilter(
        `${v.title} ${v.description || ''} ${(v.tags ?? []).join(' ')} ${v.recordedAt || ''}`,
      );
      return tokens.every((tok) => haystack.includes(tok));
    });
  }, [videos, q]);

  const setQueryParam = (val: string) => {
    const next = new URLSearchParams(searchParams);
    if (val) next.set('q', val);
    else next.delete('q');
    setSearchParams(next, { replace: true });
  };

  if (loading) {
    return (
      <main className="mx-auto max-w-[1800px] px-4 py-8 sm:px-6 text-sm text-[var(--muted)]">
        {t('common.loading')}
      </main>
    );
  }

  if (!collection) {
    return (
      <main className="mx-auto max-w-[1800px] px-4 py-16 text-center text-sm text-[var(--muted)]">
        {t('common.noResults')}
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-[1800px] px-4 py-6 sm:px-6">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{collection.title}</h1>
          {collection.description && (
            <p className="mt-1 text-sm text-[var(--muted)]">{collection.description}</p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <div className="relative md:hidden">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
            <input
              type="text"
              value={searchParams.get('q') || ''}
              onChange={(e) => setQueryParam(e.target.value)}
              placeholder={t('collections.searchVideosPlaceholder')}
              className="w-52 rounded-md border bg-[var(--surface)] py-1.5 pr-7 pl-8 text-xs text-[var(--fg)] placeholder:text-[var(--muted)]"
            />
            {q && (
              <button
                type="button"
                onClick={() => setQueryParam('')}
                aria-label={t('common.close')}
                className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-[var(--muted)] hover:text-[var(--fg)]"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
          {q && (
            <button
              type="button"
              onClick={() => setQueryParam('')}
              className="flex items-center gap-1.5 rounded-md border bg-[var(--surface)] px-2.5 py-1 text-xs text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--fg)]"
            >
              <span>
                « {q} » ({filteredVideos.length}/{videos.length})
              </span>
              <X className="h-3 w-3" />
            </button>
          )}
          {(collection.visibility === 'public' || Boolean(user)) && (
            <button
              type="button"
              onClick={() => setShowShare(true)}
              className="flex items-center gap-1.5 rounded-md border bg-[var(--surface)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--surface-hover)]"
            >
              <Share2 className="h-3.5 w-3.5" />
              <span>{t('video.share')}</span>
            </button>
          )}
        </div>
      </div>

      {filteredVideos.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">{t('common.noResults')}</p>
      ) : (
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          {filteredVideos.map((v) => (
            <VideoCard key={v.id} video={v} />
          ))}
        </div>
      )}

      {showShare && (
        <SharePanel
          targetType="collection"
          targetId={collection.id}
          slug={collection.slug}
          title={collection.title}
          visibility={collection.visibility}
          isAdmin={user?.role === 'admin'}
          onClose={() => setShowShare(false)}
        />
      )}
    </main>
  );
}
