import { Download, Eye, Folder, Lock, Pencil, Share2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { HlsPlayer } from '../components/player/HlsPlayer';
import { CommentSection } from '../components/video/CommentSection';
import { SharePanel } from '../components/video/SharePanel';
import { useI18n } from '../i18n';
import { ApiError, apiRequest } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate, formatDuration, formatFileSize, formatViews } from '../lib/format';
import type { PlaybackInfo, VideoDetail } from '../lib/types';

function readStoredUnlockToken(videoId: string): string | null {
  try {
    return window.sessionStorage.getItem(`skali_unlock_${videoId}`);
  } catch {
    return null;
  }
}

function writeStoredUnlockToken(videoId: string, token: string | null): void {
  try {
    if (token) window.sessionStorage.setItem(`skali_unlock_${videoId}`, token);
    else window.sessionStorage.removeItem(`skali_unlock_${videoId}`);
  } catch {
    // Ignore storage restrictions
  }
}

export function VideoPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const shareToken = searchParams.get('share') || undefined;
  const startParam = Number.parseFloat(searchParams.get('t') || '0') || 0;

  const { t, locale } = useI18n();
  const { user } = useAuth();

  const [video, setVideo] = useState<VideoDetail | null>(null);
  const [playback, setPlayback] = useState<PlaybackInfo | null>(null);
  const [unlockToken, setUnlockToken] = useState<string | null>(() =>
    id ? readStoredUnlockToken(id) : null,
  );
  const [passwordInput, setPasswordInput] = useState('');
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [initialPos, setInitialPos] = useState(0);
  const [errorStatus, setErrorStatus] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [seekReq, setSeekReq] = useState<number | null>(null);
  const [showShare, setShowShare] = useState(false);
  const [shareInitialTime, setShareInitialTime] = useState(0);
  const currentTimeRef = useRef(0);

  useEffect(() => {
    setUnlockToken(id ? readStoredUnlockToken(id) : null);
    setPasswordInput('');
    setUnlockError(null);
  }, [id]);

  const handleTimeChange = useCallback((sec: number) => {
    currentTimeRef.current = sec;
  }, []);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    setLoading(true);
    setErrorStatus(null);

    const qs = shareToken ? `?share=${encodeURIComponent(shareToken)}` : '';
    const headers: Record<string, string> = unlockToken ? { 'X-Skali-Unlock': unlockToken } : {};

    apiRequest<{ video: VideoDetail }>(`/api/videos/${id}${qs}`, { headers })
      .then(async (vData) => {
        if (cancelled) return;
        if (vData.video.passwordRequired) {
          if (unlockToken) {
            // Stored unlock token is expired or revoked
            writeStoredUnlockToken(id, null);
            setUnlockToken(null);
          }
          setVideo(vData.video);
          setPlayback(null);
          return;
        }
        const pData = await apiRequest<PlaybackInfo>(`/api/videos/${id}/playback${qs}`, {
          method: 'POST',
          headers,
        });
        if (cancelled) return;
        let startAt = 0;
        if (startParam > 0) {
          startAt = startParam;
        } else if (
          vData.video.progress &&
          !vData.video.progress.completed &&
          vData.video.progress.positionSec > 2
        ) {
          startAt = vData.video.progress.positionSec;
        } else {
          const saved = Number.parseFloat(localStorage.getItem(`skali_progress_${id}`) || '0');
          if (Number.isFinite(saved) && saved > 2) startAt = saved;
        }
        setInitialPos(startAt);
        setVideo(vData.video);
        setPlayback(pData);
      })
      .catch((err) => {
        if (cancelled) return;
        setErrorStatus(err instanceof ApiError ? err.status : 500);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [id, shareToken, startParam, unlockToken]);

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
      writeStoredUnlockToken(id, res.unlockToken);
      setUnlockToken(res.unlockToken);
      setPasswordInput('');
    } catch {
      setUnlockError(t('video.passwordInvalid'));
    } finally {
      setUnlocking(false);
    }
  };

  const handleProgressSave = useCallback(
    (positionSec: number, completed: boolean) => {
      if (!id) return;
      if (completed) {
        localStorage.removeItem(`skali_progress_${id}`);
      } else {
        localStorage.setItem(`skali_progress_${id}`, String(Math.floor(positionSec)));
      }
      if (user) {
        void apiRequest(`/api/videos/${id}/progress`, {
          method: 'PUT',
          body: JSON.stringify({ positionSec, completed }),
        }).catch(() => {});
      }
    },
    [id, user],
  );

  const handleViewThresholdReached = useCallback(() => {
    if (!id) return;
    const qs = shareToken ? `?share=${encodeURIComponent(shareToken)}` : '';
    const headers: Record<string, string> = unlockToken ? { 'X-Skali-Unlock': unlockToken } : {};
    void apiRequest<{ counted: boolean; viewsCount: number }>(`/api/videos/${id}/view${qs}`, {
      method: 'POST',
      headers,
    })
      .then((res) => {
        if (typeof res.viewsCount === 'number') {
          setVideo((prev) => (prev ? { ...prev, viewsCount: res.viewsCount } : prev));
        }
      })
      .catch(() => {});
  }, [id, shareToken, unlockToken]);

  if (loading) {
    return (
      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
        <div className="aspect-video w-full animate-pulse rounded-lg bg-[var(--surface)]" />
      </main>
    );
  }

  if (errorStatus === 401 || errorStatus === 403) {
    return (
      <main className="mx-auto max-w-lg px-4 py-20 text-center">
        <Lock className="mx-auto mb-3 h-8 w-8 text-[var(--muted)]" />
        <h1 className="text-lg font-semibold">{t('video.accessDeniedTitle')}</h1>
        <p className="mt-1.5 text-sm text-[var(--muted)]">{t('video.accessDeniedHint')}</p>
        {!user && (
          <Link
            to="/login"
            className="mt-5 inline-block rounded-md bg-[var(--accent)] px-4 py-2 text-xs font-medium text-[var(--accent-fg)]"
          >
            {t('video.signInToWatch')}
          </Link>
        )}
      </main>
    );
  }

  if (video?.passwordRequired) {
    return (
      <main className="mx-auto max-w-md px-4 py-16">
        <div className="rounded-xl border bg-[var(--surface)] p-6 text-center shadow-lg">
          <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full border border-[var(--accent)]/40 bg-[var(--accent)]/10 text-[var(--accent)]">
            <Lock className="h-5 w-5" />
          </div>
          <h1 className="text-base font-semibold text-[var(--fg)]">{video.title}</h1>
          <p className="mt-1.5 text-xs text-[var(--muted)]">{t('video.passwordGateHint')}</p>
          <form onSubmit={handleUnlockSubmit} className="mt-5 space-y-3 text-left">
            <input
              type="password"
              required
              autoFocus
              value={passwordInput}
              onChange={(e) => setPasswordInput(e.target.value)}
              placeholder={t('video.passwordPlaceholder')}
              className="w-full rounded-md border bg-[var(--bg)] px-3 py-2 text-sm text-[var(--fg)] focus:border-[var(--accent)] focus:outline-none"
            />
            {unlockError && <p className="text-xs text-red-400">{unlockError}</p>}
            <button
              type="submit"
              disabled={unlocking || !passwordInput.trim()}
              className="w-full rounded-md bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--accent-fg)] transition hover:opacity-90 disabled:opacity-50"
            >
              {unlocking ? t('common.loading') : t('video.passwordUnlock')}
            </button>
          </form>
        </div>
      </main>
    );
  }

  if (!video || !playback) {
    return (
      <main className="mx-auto max-w-lg px-4 py-20 text-center text-sm text-[var(--muted)]">
        {t('common.noResults')}
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
      <HlsPlayer
        videoId={video.id}
        title={video.title}
        masterUrl={playback.masterUrl}
        posterUrl={video.thumbnailUrl}
        spriteVttUrl={playback.spriteVttUrl}
        chapters={video.chapters}
        initialPositionSec={initialPos}
        durationSec={video.durationSec}
        autoPlay
        seekRequestSec={seekReq}
        onTimeChange={handleTimeChange}
        onProgressSave={handleProgressSave}
        onViewThresholdReached={handleViewThresholdReached}
      />

      {/* Title & actions */}
      <div className="mt-5 flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="text-xl font-semibold tracking-tight text-[var(--fg)]">{video.title}</h1>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--muted)]">
            <span className="inline-flex items-center gap-1 tabular-nums text-[var(--fg)]/80">
              <Eye className="h-3.5 w-3.5 text-[var(--muted)]" />
              <span>{formatViews(video.viewsCount, locale)}</span>
            </span>
            {video.recordedAt && (
              <span>
                {t('video.recordedOn')} {formatDate(video.recordedAt, locale)}
              </span>
            )}
            <span>
              {t('video.addedOn')} {formatDate(video.createdAt, locale)}
            </span>
            {video.height > 0 && <span>{video.height}p</span>}
            {video.visibility !== 'public' && (
              <span className="rounded border px-1.5 py-0.5 text-[11px]">
                {t(`visibility.${video.visibility}`)}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {playback.downloadUrl && (
            <a
              href={playback.downloadUrl}
              download
              title={!video.allowDownload ? t('video.downloadAdminOnlyHint') : undefined}
              className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium hover:bg-[var(--surface-hover)] ${
                !video.allowDownload
                  ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                  : 'bg-[var(--surface)]'
              }`}
            >
              {!video.allowDownload ? (
                <Lock className="h-3.5 w-3.5 text-amber-400" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              <span>
                {!video.allowDownload ? t('video.downloadAdminOnly') : t('video.download')}
                {playback.downloadSizeBytes ? (
                  <span className="ml-1 text-[var(--muted)] tabular-nums">
                    ({formatFileSize(playback.downloadSizeBytes, locale)})
                  </span>
                ) : null}
              </span>
            </a>
          )}

          {!shareToken &&
            (video.visibility === 'public' ||
              (video.visibility === 'draft' ? user?.role === 'admin' : Boolean(user))) && (
              <button
                type="button"
                onClick={() => {
                  setShareInitialTime(currentTimeRef.current);
                  setShowShare(true);
                }}
                className="flex items-center gap-1.5 rounded-md border bg-[var(--surface)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--surface-hover)]"
              >
                <Share2 className="h-3.5 w-3.5" />
                <span>{t('video.share')}</span>
              </button>
            )}

          {user?.role === 'admin' && (
            <Link
              to={`/admin?video=${encodeURIComponent(video.id)}`}
              className="flex items-center gap-1.5 rounded-md border bg-[var(--surface)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--surface-hover)]"
            >
              <Pencil className="h-3.5 w-3.5" />
              <span>{t('common.edit')}</span>
            </Link>
          )}
        </div>
      </div>

      {/* Collections & Tags */}
      {(video.collections.length > 0 || video.tagItems.length > 0) && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {video.collections.map((c) => (
            <Link
              key={c.id}
              to={`/c/${c.slug}`}
              className="flex items-center gap-1 rounded-md border bg-[var(--surface)] px-2.5 py-1 text-xs text-[var(--fg)] hover:bg-[var(--surface-hover)]"
            >
              <Folder className="h-3 w-3 text-[var(--muted)]" />
              <span>{c.title}</span>
            </Link>
          ))}
          {video.tagItems.map((tg) => (
            <Link
              key={tg.id}
              to={`/?tag=${encodeURIComponent(tg.slug)}`}
              className="rounded-md bg-[var(--surface)] px-2 py-1 text-xs text-[var(--muted)] hover:text-[var(--fg)]"
            >
              #{tg.name}
            </Link>
          ))}
        </div>
      )}

      {/* Chapters */}
      {video.chapters.length > 0 && (
        <section className="mt-6 rounded-lg border bg-[var(--surface)] p-4">
          <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
            {t('video.chapters')}
          </h2>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {video.chapters.map((ch, idx) => (
              <button
                key={ch.id ?? idx}
                type="button"
                onClick={() => setSeekReq(ch.startSec + 0.0001 * idx)}
                className="flex items-center gap-3 rounded px-2.5 py-1.5 text-left text-xs transition hover:bg-[var(--surface-hover)]"
              >
                <span className="font-mono text-[var(--muted)] tabular-nums">
                  {formatDuration(ch.startSec)}
                </span>
                <span className="truncate text-[var(--fg)]">{ch.title}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Description */}
      {video.description && (
        <section className="mt-6 rounded-lg border bg-[var(--surface)] p-4">
          <p className="whitespace-pre-wrap text-sm leading-relaxed text-[var(--fg)]/90">
            {video.description}
          </p>
        </section>
      )}

      <CommentSection
        videoId={video.id}
        shareToken={shareToken}
        unlockToken={unlockToken ?? undefined}
        allowComments={video.allowComments}
      />

      {showShare && (
        <SharePanel
          targetType="video"
          targetId={video.id}
          title={video.title}
          visibility={video.visibility}
          passwordProtected={Boolean(video.passwordProtected)}
          allowEmbed={video.allowEmbed}
          initialTimeSec={shareInitialTime}
          isAdmin={user?.role === 'admin'}
          onClose={() => setShowShare(false)}
        />
      )}
    </main>
  );
}
