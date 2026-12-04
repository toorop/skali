import { useCallback, useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { HlsPlayer } from '../components/player/HlsPlayer';
import { apiRequest } from '../lib/api';
import type { PlaybackInfo, VideoDetail } from '../lib/types';

export function EmbedPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const shareToken = searchParams.get('share');
  const startSec = Number.parseFloat(searchParams.get('t') || '0') || 0;
  const autoPlay = searchParams.get('autoplay') === '1';
  const muted = searchParams.get('muted') === '1' || autoPlay;

  const [video, setVideo] = useState<VideoDetail | null>(null);
  const [playback, setPlayback] = useState<PlaybackInfo | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!id) return;
    const shareSuffix = shareToken ? `?share=${encodeURIComponent(shareToken)}` : '';
    Promise.all([
      apiRequest<{ video: VideoDetail }>(`/api/videos/${id}${shareSuffix}`),
      apiRequest<PlaybackInfo>(`/api/videos/${id}/playback${shareSuffix}`, { method: 'POST' }),
    ])
      .then(([vData, pData]) => {
        if ((!shareToken && vData.video.visibility !== 'public') || !vData.video.allowEmbed) {
          setFailed(true);
          return;
        }
        setVideo(vData.video);
        setPlayback(pData);
      })
      .catch(() => setFailed(true));
  }, [id, shareToken]);

  const handleViewThresholdReached = useCallback(() => {
    if (!id) return;
    const shareSuffix = shareToken ? `?share=${encodeURIComponent(shareToken)}` : '';
    void apiRequest(`/api/videos/${id}/view${shareSuffix}`, { method: 'POST' }).catch(() => {});
  }, [id, shareToken]);

  if (failed) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-black text-xs text-white/60">
        Video unavailable for embedding.
      </div>
    );
  }

  if (!video || !playback) {
    return <div className="h-screen w-screen bg-black" />;
  }

  return (
    <div className="h-screen w-screen overflow-hidden bg-black">
      <HlsPlayer
        videoId={video.id}
        title={video.title}
        masterUrl={playback.masterUrl}
        posterUrl={video.thumbnailUrl}
        spriteVttUrl={playback.spriteVttUrl}
        chapters={video.chapters}
        initialPositionSec={startSec}
        durationSec={video.durationSec}
        autoPlay={autoPlay}
        muted={muted}
        embed
        onViewThresholdReached={handleViewThresholdReached}
      />
    </div>
  );
}
