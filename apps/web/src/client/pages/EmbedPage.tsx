import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { HlsPlayer } from '../components/player/HlsPlayer';
import { apiRequest } from '../lib/api';
import type { PlaybackInfo, VideoDetail } from '../lib/types';

export function EmbedPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const startSec = Number.parseFloat(searchParams.get('t') || '0') || 0;
  const autoPlay = searchParams.get('autoplay') === '1';
  const muted = searchParams.get('muted') === '1' || autoPlay;

  const [video, setVideo] = useState<VideoDetail | null>(null);
  const [playback, setPlayback] = useState<PlaybackInfo | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!id) return;
    Promise.all([
      apiRequest<{ video: VideoDetail }>(`/api/videos/${id}`),
      apiRequest<PlaybackInfo>(`/api/videos/${id}/playback`, { method: 'POST' }),
    ])
      .then(([vData, pData]) => {
        if (vData.video.visibility !== 'public' || !vData.video.allowEmbed) {
          setFailed(true);
          return;
        }
        setVideo(vData.video);
        setPlayback(pData);
      })
      .catch(() => setFailed(true));
  }, [id]);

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
        masterUrl={playback.masterUrl}
        posterUrl={video.thumbnailUrl}
        spriteVttUrl={playback.spriteVttUrl}
        chapters={video.chapters}
        initialPositionSec={startSec}
        autoPlay={autoPlay}
        muted={muted}
        embed
      />
    </div>
  );
}
