import Hls from 'hls.js';
import { Film, Globe, Lock, Users, VolumeX } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useI18n } from '../../i18n';
import { apiRequest } from '../../lib/api';
import { formatDate, formatDuration, formatViews } from '../../lib/format';
import type { PlaybackInfo, VideoSummary } from '../../lib/types';

interface VideoCardProps {
  video: VideoSummary;
  shareToken?: string;
}

const HOVER_DELAY_MS = 450;

// In-memory cache of playback URLs for hover previews (avoids repeated API calls on re-hover)
const previewPlaybackCache = new Map<string, { masterUrl: string; expiresAt: number }>();

function canUseHoverPreview(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
}

export function VideoCard({ video, shareToken }: VideoCardProps) {
  const { locale, t } = useI18n();
  const href = shareToken
    ? `/v/${video.id}?share=${encodeURIComponent(shareToken)}`
    : `/v/${video.id}`;

  const dateLabel = formatDate(video.recordedAt || video.createdAt, locale);
  const viewsLabel = formatViews(video.viewsCount, locale);

  const [previewActive, setPreviewActive] = useState(false);
  const [previewReady, setPreviewReady] = useState(false);
  const [previewProgress, setPreviewProgress] = useState(0);

  const hoverTimerRef = useRef<number | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);

  const clearHoverTimer = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  };

  const handleMouseEnter = () => {
    if (video.uploadStatus !== 'ready' || !canUseHoverPreview()) return;
    clearHoverTimer();
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      setPreviewActive(true);
    }, HOVER_DELAY_MS);
  };

  const handleMouseLeave = () => {
    clearHoverTimer();
    setPreviewActive(false);
    setPreviewReady(false);
    setPreviewProgress(0);
  };

  useEffect(() => {
    return () => {
      clearHoverTimer();
    };
  }, []);

  useEffect(() => {
    if (!previewActive) return;

    let cancelled = false;
    const controller = new AbortController();

    const cleanupPlayer = () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      const el = videoRef.current;
      if (el) {
        el.pause();
        el.removeAttribute('src');
        el.load();
      }
    };

    const startPreview = async () => {
      try {
        const cacheKey = `${video.id}|${shareToken || ''}`;
        const nowSec = Date.now() / 1000;
        let cached = previewPlaybackCache.get(cacheKey);
        if (!cached || cached.expiresAt <= nowSec + 60) {
          const qs = shareToken ? `?share=${encodeURIComponent(shareToken)}` : '';
          const info = await apiRequest<PlaybackInfo>(`/api/videos/${video.id}/playback${qs}`, {
            method: 'POST',
            signal: controller.signal,
          });
          cached = { masterUrl: info.masterUrl, expiresAt: info.expiresAt };
          previewPlaybackCache.set(cacheKey, cached);
        }

        if (cancelled) return;
        const el = videoRef.current;
        if (!el) return;

        el.muted = true;
        el.playsInline = true;
        el.loop = true;

        if (Hls.isSupported()) {
          const hls = new Hls({
            enableWorker: true,
            capLevelToPlayerSize: true,
            startLevel: -1,
            maxBufferLength: 6,
            maxMaxBufferLength: 10,
            maxBufferSize: 8 * 1000 * 1000,
          });
          hlsRef.current = hls;

          hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
            if (cancelled) return;
            // Pick a quality that stays crisp on HiDPI/4K cards (up to 720p) while remaining light on 1080p (480p)
            const levels = data.levels;
            if (levels.length > 0) {
              const dpr = Math.min(window.devicePixelRatio || 1, 2);
              const renderedHeight = (el.clientHeight || 220) * dpr;
              const maxTargetHeight = renderedHeight >= 360 ? 720 : 480;

              let chosen = 0;
              for (let i = 0; i < levels.length; i++) {
                const h = levels[i]?.height || 0;
                if (h > 0 && h <= maxTargetHeight) {
                  chosen = i;
                }
              }
              hls.autoLevelCapping = chosen;
              hls.currentLevel = chosen;
              hls.nextLevel = chosen;
            }
            void el.play().catch(() => {});
          });

          hls.on(Hls.Events.ERROR, (_event, data) => {
            if (data.fatal) {
              cleanupPlayer();
              if (!cancelled) setPreviewReady(false);
            }
          });

          hls.loadSource(cached.masterUrl);
          hls.attachMedia(el);
        } else if (el.canPlayType('application/vnd.apple.mpegurl')) {
          el.src = cached.masterUrl;
          void el.play().catch(() => {});
        }
      } catch {
        // Ignore aborted or failed hover preview fetches silently
      }
    };

    void startPreview();

    return () => {
      cancelled = true;
      controller.abort();
      cleanupPlayer();
    };
  }, [previewActive, video.id, shareToken]);

  return (
    <Link
      to={href}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      className="skali-card-cv group block"
    >
      <div className="relative aspect-video w-full overflow-hidden rounded-lg border bg-[var(--surface)]">
        {video.thumbnailUrl ? (
          <img
            src={video.thumbnailUrl}
            alt={video.title}
            loading="lazy"
            decoding="async"
            className={`h-full w-full object-cover transition duration-300 ${
              previewReady ? 'scale-100' : 'group-hover:scale-[1.02]'
            }`}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-[var(--muted)]">
            <Film className="h-8 w-8 opacity-40" />
          </div>
        )}

        {previewActive && (
          <video
            ref={videoRef}
            muted
            playsInline
            loop
            disablePictureInPicture
            disableRemotePlayback
            onPlaying={() => setPreviewReady(true)}
            onTimeUpdate={(e) => {
              const el = e.currentTarget;
              const dur = el.duration || video.durationSec || 0;
              if (dur > 0) {
                setPreviewProgress(Math.min(100, (el.currentTime / dur) * 100));
              }
            }}
            className={`pointer-events-none absolute inset-0 h-full w-full object-cover transition-opacity duration-200 ${
              previewReady ? 'opacity-100' : 'opacity-0'
            }`}
          />
        )}

        {previewReady && (
          <>
            <span
              className="pointer-events-none absolute top-2 right-2 flex items-center rounded bg-black/75 p-1 text-white/90"
              aria-hidden="true"
            >
              <VolumeX className="h-3.5 w-3.5" />
            </span>
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-white/20">
              <div
                className="h-full bg-amber-400 transition-[width] duration-150"
                style={{ width: `${previewProgress}%` }}
              />
            </div>
          </>
        )}

        {video.durationSec > 0 && (
          <span className="absolute right-2 bottom-2 rounded bg-black/80 px-1.5 py-0.5 text-[0.6875rem] font-medium tabular-nums text-white">
            {formatDuration(video.durationSec)}
          </span>
        )}

        {video.visibility !== 'public' && (
          <span
            className="absolute top-2 left-2 flex items-center gap-1 rounded bg-black/75 px-1.5 py-0.5 text-[0.625rem] font-medium text-white/90"
            title={t(`visibility.${video.visibility}`)}
          >
            {video.visibility === 'restricted' ? (
              <Users className="h-3 w-3" />
            ) : (
              <Lock className="h-3 w-3" />
            )}
            <span>{t(`visibility.${video.visibility}`)}</span>
          </span>
        )}
        {video.visibility === 'public' && video.height >= 2160 && (
          <span className="absolute top-2 left-2 rounded bg-black/75 px-1.5 py-0.5 text-[0.625rem] font-medium text-white/90">
            4K
          </span>
        )}
      </div>

      <div className="mt-2.5 space-y-1">
        <h3 className="line-clamp-2 text-sm font-medium leading-snug text-[var(--fg)] group-hover:opacity-85">
          {video.title}
        </h3>
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-[var(--muted)]">
          <span className="tabular-nums">{viewsLabel}</span>
          {dateLabel && (
            <>
              <span aria-hidden="true">·</span>
              <span>{dateLabel}</span>
            </>
          )}
          {video.visibility === 'public' && <Globe className="ml-0.5 h-3 w-3 opacity-60" />}
        </div>
      </div>
    </Link>
  );
}
