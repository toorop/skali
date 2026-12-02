import { Folder } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { VideoCard } from '../components/video/VideoCard';
import { useI18n } from '../i18n';
import { apiRequest } from '../lib/api';
import type { CollectionItem, VideoSummary } from '../lib/types';

export function CollectionsPage() {
  const { t } = useI18n();
  const [collections, setCollections] = useState<CollectionItem[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiRequest<{ collections: CollectionItem[] }>('/api/collections')
      .then((d) => setCollections(d.collections))
      .catch(() => setCollections([]))
      .finally(() => setLoading(false));
  }, []);

  return (
    <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
      <h1 className="mb-6 text-lg font-semibold">{t('nav.collections')}</h1>
      {loading ? (
        <p className="text-sm text-[var(--muted)]">{t('common.loading')}</p>
      ) : collections.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">{t('common.noResults')}</p>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {collections.map((c) => (
            <Link
              key={c.id}
              to={`/c/${c.slug}`}
              className="rounded-lg border bg-[var(--surface)] p-5 transition hover:bg-[var(--surface-hover)]"
            >
              <div className="mb-2 flex items-center justify-between">
                <Folder className="h-5 w-5 text-[var(--muted)]" />
                <span className="text-xs text-[var(--muted)]">
                  {t(`visibility.${c.visibility}`)} · {c.videoCount ?? 0}
                </span>
              </div>
              <h2 className="text-base font-medium text-[var(--fg)]">{c.title}</h2>
              {c.description && (
                <p className="mt-1 line-clamp-2 text-xs text-[var(--muted)]">{c.description}</p>
              )}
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
  const [collection, setCollection] = useState<CollectionItem | null>(null);
  const [videos, setVideos] = useState<VideoSummary[]>([]);
  const [loading, setLoading] = useState(true);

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

  if (loading) {
    return (
      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 text-sm text-[var(--muted)]">
        {t('common.loading')}
      </main>
    );
  }

  if (!collection) {
    return (
      <main className="mx-auto max-w-7xl px-4 py-16 text-center text-sm text-[var(--muted)]">
        {t('common.noResults')}
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
      <div className="mb-6">
        <h1 className="text-xl font-semibold">{collection.title}</h1>
        {collection.description && (
          <p className="mt-1 text-sm text-[var(--muted)]">{collection.description}</p>
        )}
      </div>

      {videos.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">{t('common.noResults')}</p>
      ) : (
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {videos.map((v) => (
            <VideoCard key={v.id} video={v} />
          ))}
        </div>
      )}
    </main>
  );
}
