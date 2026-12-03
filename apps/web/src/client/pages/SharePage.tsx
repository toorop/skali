import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { VideoCard } from '../components/video/VideoCard';
import { useI18n } from '../i18n';
import { apiRequest } from '../lib/api';
import type { VideoSummary } from '../lib/types';

interface ShareCollectionResult {
  targetType: 'collection';
  collection: { id: string; slug: string; title: string; description: string };
  videos: VideoSummary[];
}

interface ShareVideoResult {
  targetType: 'video';
  videoId: string;
  title: string;
}

export function SharePage() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const { t } = useI18n();
  const [colData, setColData] = useState<ShareCollectionResult | null>(null);
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    if (!token) return;
    apiRequest<ShareVideoResult | ShareCollectionResult>(`/api/s/${encodeURIComponent(token)}`)
      .then((res) => {
        if (res.targetType === 'video') {
          navigate(`/v/${res.videoId}?share=${encodeURIComponent(token)}`, { replace: true });
        } else {
          setColData(res);
        }
      })
      .catch(() => setInvalid(true));
  }, [token, navigate]);

  if (invalid) {
    return (
      <main className="mx-auto max-w-md px-4 py-20 text-center">
        <h1 className="text-lg font-semibold">{t('share.invalidTitle')}</h1>
        <p className="mt-2 text-sm text-[var(--muted)]">{t('share.invalidHint')}</p>
      </main>
    );
  }

  if (!colData) {
    return (
      <main className="mx-auto max-w-[1680px] px-4 py-12 text-sm text-[var(--muted)]">
        {t('common.loading')}
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-[1680px] px-4 py-6 sm:px-6">
      <div className="mb-6">
        <p className="text-xs uppercase tracking-wider text-[var(--muted)]">
          {t('share.collectionTitle')}
        </p>
        <h1 className="mt-1 text-xl font-semibold">{colData.collection.title}</h1>
        {colData.collection.description && (
          <p className="mt-1 text-sm text-[var(--muted)]">{colData.collection.description}</p>
        )}
      </div>

      <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
        {colData.videos.map((v) => (
          <VideoCard key={v.id} video={v} shareToken={token} />
        ))}
      </div>
    </main>
  );
}
