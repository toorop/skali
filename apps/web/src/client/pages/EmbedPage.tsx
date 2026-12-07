import { Lock } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { HlsPlayer } from '../components/player/HlsPlayer';
import { useI18n } from '../i18n';
import { apiRequest } from '../lib/api';
import type { PlaybackInfo, VideoDetail } from '../lib/types';

function readEmbedUnlock(videoId: string): string | null {
  try {
    return window.sessionStorage.getItem(`skali_unlock_${videoId}`);
  } catch {
    return null;
  }
}

function writeEmbedUnlock(videoId: string, token: string | null): void {
  try {
    if (token) window.sessionStorage.setItem(`skali_unlock_${videoId}`, token);
    else window.sessionStorage.removeItem(`skali_unlock_${videoId}`);
  } catch {
    // Third-party iframe storage may be disabled; in-memory state still works
  }
}

export function EmbedPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useI18n();
  const [searchParams] = useSearchParams();
  const shareToken = searchParams.get('share');
  const startSec = Number.parseFloat(searchParams.get('t') || '0') || 0;
  const autoPlay = searchParams.get('autoplay') === '1';
  const muted = searchParams.get('muted') === '1' || autoPlay;

  const [video, setVideo] = useState<VideoDetail | null>(null);
  const [playback, setPlayback] = useState<PlaybackInfo | null>(null);
  const [unlockToken, setUnlockToken] = useState<string | null>(() =>
    id ? readEmbedUnlock(id) : null,
  );
  const [passwordInput, setPasswordInput] = useState('');
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setUnlockToken(id ? readEmbedUnlock(id) : null);
    setPasswordInput('');
    setUnlockError(null);
  }, [id]);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    setFailed(false);
    const shareSuffix = shareToken ? `?share=${encodeURIComponent(shareToken)}` : '';
    const headers: Record<string, string> = unlockToken ? { 'X-Skali-Unlock': unlockToken } : {};

    apiRequest<{ video: VideoDetail }>(`/api/videos/${id}${shareSuffix}`, { headers })
      .then(async (vData) => {
        if (cancelled) return;
        if (!vData.video.allowEmbed) {
          setFailed(true);
          return;
        }
        if (vData.video.passwordRequired) {
          if (unlockToken) {
            writeEmbedUnlock(id, null);
            setUnlockToken(null);
          }
          setVideo(vData.video);
          setPlayback(null);
          return;
        }
        if (!shareToken && !vData.video.passwordProtected && vData.video.visibility !== 'public') {
          setFailed(true);
          return;
        }
        const pData = await apiRequest<PlaybackInfo>(`/api/videos/${id}/playback${shareSuffix}`, {
          method: 'POST',
          headers,
        });
        if (cancelled) return;
        setVideo(vData.video);
        setPlayback(pData);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });

    return () => {
      cancelled = true;
    };
  }, [id, shareToken, unlockToken]);

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!id || !passwordInput.trim()) return;
    setUnlocking(true);
    setUnlockError(null);
    try {
      const res = await apiRequest<{ unlockToken: string }>(`/api/videos/${id}/unlock`, {
        method: 'POST',
        body: JSON.stringify({ password: passwordInput.trim() }),
      });
      writeEmbedUnlock(id, res.unlockToken);
      setUnlockToken(res.unlockToken);
      setPasswordInput('');
    } catch {
      setUnlockError(t('video.passwordInvalid'));
    } finally {
      setUnlocking(false);
    }
  };

  const handleViewThresholdReached = useCallback(() => {
    if (!id) return;
    const shareSuffix = shareToken ? `?share=${encodeURIComponent(shareToken)}` : '';
    const headers: Record<string, string> = unlockToken ? { 'X-Skali-Unlock': unlockToken } : {};
    void apiRequest(`/api/videos/${id}/view${shareSuffix}`, { method: 'POST', headers }).catch(
      () => {},
    );
  }, [id, shareToken, unlockToken]);

  if (failed) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-black text-xs text-white/60">
        Video unavailable for embedding.
      </div>
    );
  }

  if (video?.passwordRequired) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[#0b0d12] p-4 text-white">
        <div className="w-full max-w-xs rounded-xl border border-white/10 bg-[#14171f] p-5 text-center">
          <div className="mx-auto mb-2.5 flex h-9 w-9 items-center justify-center rounded-full border border-amber-500/40 bg-amber-500/10 text-amber-400">
            <Lock className="h-4 w-4" />
          </div>
          <p className="truncate text-sm font-semibold">{video.title}</p>
          <p className="mt-1 text-[11px] text-white/60">{t('video.passwordGateHint')}</p>
          <form onSubmit={handleUnlockSubmit} className="mt-4 space-y-2.5 text-left">
            <input
              type="password"
              required
              value={passwordInput}
              onChange={(e) => setPasswordInput(e.target.value)}
              placeholder={t('video.passwordPlaceholder')}
              className="w-full rounded-md border border-white/15 bg-black/50 px-3 py-1.5 text-xs text-white placeholder:text-white/40 focus:border-amber-400 focus:outline-none"
            />
            {unlockError && <p className="text-[11px] text-red-400">{unlockError}</p>}
            <button
              type="submit"
              disabled={unlocking || !passwordInput.trim()}
              className="w-full rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-black transition hover:bg-amber-400 disabled:opacity-50"
            >
              {unlocking ? t('common.loading') : t('video.passwordUnlock')}
            </button>
          </form>
        </div>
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
