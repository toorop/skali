import Hls from 'hls.js';
import {
  Maximize,
  Minimize,
  Pause,
  Play,
  Settings2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import { formatDuration, parseSpriteVtt, type SpriteCue } from '../../lib/format';
import type { VideoChapter } from '../../lib/types';

interface HlsPlayerProps {
  videoId: string;
  masterUrl: string;
  posterUrl?: string | null;
  spriteVttUrl?: string | null;
  chapters?: VideoChapter[];
  initialPositionSec?: number;
  autoPlay?: boolean;
  muted?: boolean;
  embed?: boolean;
  seekRequestSec?: number | null;
  onProgressSave?: (positionSec: number, completed: boolean) => void;
}

interface QualityOption {
  index: number; // -1 = auto
  label: string;
}

export function HlsPlayer({
  videoId,
  masterUrl,
  posterUrl,
  spriteVttUrl,
  chapters = [],
  initialPositionSec = 0,
  autoPlay = false,
  muted: initialMuted = false,
  embed = false,
  seekRequestSec = null,
  onProgressSave,
}: HlsPlayerProps) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const hideControlsTimer = useRef<number | null>(null);

  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(initialMuted);
  const [volume, setVolume] = useState(1);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [qualities, setQualities] = useState<QualityOption[]>([]);
  const [currentQuality, setCurrentQuality] = useState(-1);
  const [activeAutoHeight, setActiveAutoHeight] = useState<number | null>(null);
  const [showSettings, setShowSettings] = useState(false);

  // Timeline hover preview (sprite WebVTT)
  const [spriteCues, setSpriteCues] = useState<SpriteCue[]>([]);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [hoverX, setHoverX] = useState(0);

  // Load sprite WebVTT when available
  useEffect(() => {
    if (!spriteVttUrl) {
      setSpriteCues([]);
      return;
    }
    let cancelled = false;
    fetch(spriteVttUrl)
      .then((r) => (r.ok ? r.text() : ''))
      .then((text) => {
        if (!cancelled && text) {
          setSpriteCues(parseSpriteVtt(text, spriteVttUrl));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [spriteVttUrl]);

  // Attach HLS stream (native Safari/iOS or hls.js)
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !masterUrl) return;

    const applyInitialSeek = () => {
      if (initialPositionSec > 2 && video.duration && initialPositionSec < video.duration - 5) {
        video.currentTime = initialPositionSec;
      }
      if (autoPlay) {
        void video.play().catch(() => {});
      }
    };

    // Prefer hls.js whenever MSE is supported (gives quality picker + capLevelToPlayerSize
    // across Chromium, Firefox, Edge, and desktop Safari). Fall back to native HLS only
    // when MSE is unavailable (e.g. iOS Safari).
    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        backBufferLength: 60,
        capLevelToPlayerSize: true,
      });
      hlsRef.current = hls;

      hls.on(Hls.Events.MANIFEST_PARSED, (_ev, data) => {
        const opts: QualityOption[] = [
          { index: -1, label: 'Auto' },
          ...data.levels
            .map((lvl, idx) => ({
              index: idx,
              label: lvl.height ? `${lvl.height}p` : `${Math.round(lvl.bitrate / 1000)}k`,
              height: lvl.height || 0,
              bitrate: lvl.bitrate || 0,
            }))
            .sort((a, b) => b.height - a.height || b.bitrate - a.bitrate)
            .map(({ index, label }) => ({ index, label })),
        ];
        setQualities(opts);
        setCurrentQuality(-1);
        setActiveAutoHeight(null);
        applyInitialSeek();
      });

      hls.on(Hls.Events.LEVEL_SWITCHED, (_ev, data) => {
        const lvl = hls.levels[data.level];
        setActiveAutoHeight(lvl?.height || null);
      });

      hls.loadSource(masterUrl);
      hls.attachMedia(video);

      return () => {
        hls.destroy();
        hlsRef.current = null;
      };
    }

    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = masterUrl;
      video.addEventListener('loadedmetadata', applyInitialSeek, { once: true });
      setQualities([]);
      setActiveAutoHeight(null);
      return () => {
        video.removeEventListener('loadedmetadata', applyInitialSeek);
        video.removeAttribute('src');
        video.load();
      };
    }
  }, [masterUrl, initialPositionSec, autoPlay]);

  // External seek requests (e.g. clicking a chapter in the list below)
  useEffect(() => {
    if (seekRequestSec !== null && videoRef.current) {
      videoRef.current.currentTime = seekRequestSec;
      void videoRef.current.play().catch(() => {});
    }
  }, [seekRequestSec]);

  // Periodic watch progress persistence
  useEffect(() => {
    if (!onProgressSave) return;
    const saveNow = () => {
      const v = videoRef.current;
      if (!v || !v.duration || v.currentTime < 1) return;
      const completed = v.duration - v.currentTime < 15;
      onProgressSave(v.currentTime, completed);
    };

    const interval = window.setInterval(() => {
      if (videoRef.current && !videoRef.current.paused) {
        saveNow();
      }
    }, 10_000);

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') saveNow();
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
      saveNow();
    };
  }, [onProgressSave, videoId]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play().catch(() => {});
    } else {
      v.pause();
    }
  }, []);

  const toggleMute = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setMuted(v.muted);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    const el = containerRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      await el.requestFullscreen().catch(() => {});
    } else {
      await document.exitFullscreen().catch(() => {});
    }
  }, []);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // Familiar keyboard shortcuts (Space/K, J/L, Left/Right, M, F)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const v = videoRef.current;
      if (!v) return;

      switch (e.key.toLowerCase()) {
        case ' ':
        case 'k':
          e.preventDefault();
          togglePlay();
          break;
        case 'j':
          v.currentTime = Math.max(0, v.currentTime - 10);
          break;
        case 'l':
          v.currentTime = Math.min(v.duration || 0, v.currentTime + 10);
          break;
        case 'arrowleft':
          e.preventDefault();
          v.currentTime = Math.max(0, v.currentTime - 5);
          break;
        case 'arrowright':
          e.preventDefault();
          v.currentTime = Math.min(v.duration || 0, v.currentTime + 5);
          break;
        case 'm':
          toggleMute();
          break;
        case 'f':
          void toggleFullscreen();
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePlay, toggleMute, toggleFullscreen]);

  const revealControls = () => {
    setControlsVisible(true);
    if (hideControlsTimer.current) window.clearTimeout(hideControlsTimer.current);
    if (playing) {
      hideControlsTimer.current = window.setTimeout(() => {
        setControlsVisible(false);
        setShowSettings(false);
      }, 2800);
    }
  };

  const handleBarMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = barRef.current?.getBoundingClientRect();
    if (!rect || !duration) return;
    const ratio = Math.min(Math.max((e.clientX - rect.left) / rect.width, 0), 1);
    setHoverTime(ratio * duration);
    setHoverX(e.clientX - rect.left);
  };

  const handleBarClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = barRef.current?.getBoundingClientRect();
    const v = videoRef.current;
    if (!rect || !v || !duration) return;
    const ratio = Math.min(Math.max((e.clientX - rect.left) / rect.width, 0), 1);
    v.currentTime = ratio * duration;
    setCurrentTime(v.currentTime);
  };

  const activeSpriteCue =
    hoverTime !== null
      ? spriteCues.find((c) => hoverTime >= c.start && hoverTime < c.end) ??
        spriteCues[spriteCues.length - 1]
      : null;

  const hoverChapter =
    hoverTime !== null
      ? [...chapters].reverse().find((ch) => hoverTime >= ch.startSec)
      : null;

  const currentChapter = [...chapters].reverse().find((ch) => currentTime >= ch.startSec);

  const selectQuality = (idx: number) => {
    setCurrentQuality(idx);
    if (hlsRef.current) {
      hlsRef.current.currentLevel = idx;
    }
    setShowSettings(false);
  };

  const selectRate = (rate: number) => {
    setPlaybackRate(rate);
    if (videoRef.current) videoRef.current.playbackRate = rate;
    setShowSettings(false);
  };

  const progressPct = duration > 0 ? (currentTime / duration) * 100 : 0;
  const bufferedPct = duration > 0 ? (bufferedEnd / duration) * 100 : 0;

  return (
    <div
      ref={containerRef}
      onMouseMove={revealControls}
      onMouseLeave={() => playing && setControlsVisible(false)}
      className={`group relative overflow-hidden bg-black select-none ${
        embed ? 'h-full w-full' : 'aspect-video w-full rounded-lg'
      }`}
    >
      <video
        ref={videoRef}
        poster={posterUrl || undefined}
        muted={muted}
        playsInline
        onClick={togglePlay}
        onDoubleClick={() => void toggleFullscreen()}
        onPlay={() => setPlaying(true)}
        onPause={() => {
          setPlaying(false);
          setControlsVisible(true);
        }}
        onTimeUpdate={() => {
          const v = videoRef.current;
          if (!v) return;
          setCurrentTime(v.currentTime);
          if (v.buffered.length > 0) {
            setBufferedEnd(v.buffered.end(v.buffered.length - 1));
          }
        }}
        onLoadedMetadata={() => {
          if (videoRef.current) setDuration(videoRef.current.duration || 0);
        }}
        className="h-full w-full cursor-pointer object-contain"
      />

      {/* Centered Play overlay when paused */}
      {!playing && (
        <button
          type="button"
          onClick={togglePlay}
          aria-label="Play"
          className="absolute top-1/2 left-1/2 flex h-16 w-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/70 text-white transition hover:bg-black/85"
        >
          <Play className="ml-1 h-7 w-7 fill-white" />
        </button>
      )}

      {/* Controls bar */}
      <div
        className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/55 to-transparent px-3 pt-10 pb-3 text-white transition-opacity duration-200 ${
          controlsVisible || !playing ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        {/* Timeline scrubber with sprite hover preview & chapter markers */}
        <div
          ref={barRef}
          onMouseMove={handleBarMove}
          onMouseLeave={() => setHoverTime(null)}
          onClick={handleBarClick}
          className="relative mb-2.5 flex h-4 cursor-pointer items-center"
        >
          {/* Hover preview tooltip */}
          {hoverTime !== null && (
            <div
              style={{
                left: `clamp(84px, ${hoverX}px, calc(100% - 84px))`,
              }}
              className="pointer-events-none absolute bottom-6 z-20 flex -translate-x-1/2 flex-col items-center gap-1"
            >
              {activeSpriteCue && (
                <div
                  style={{
                    width: `${activeSpriteCue.w}px`,
                    height: `${activeSpriteCue.h}px`,
                    backgroundImage: `url(${activeSpriteCue.imageUrl})`,
                    backgroundPosition: `-${activeSpriteCue.x}px -${activeSpriteCue.y}px`,
                    backgroundRepeat: 'no-repeat',
                  }}
                  className="overflow-hidden rounded border border-white/25 bg-black shadow-lg"
                />
              )}
              <div className="rounded bg-black/85 px-2 py-0.5 text-[11px] font-medium whitespace-nowrap text-white">
                {formatDuration(hoverTime)}
                {hoverChapter ? ` · ${hoverChapter.title}` : ''}
              </div>
            </div>
          )}

          {/* Track */}
          <div className="relative h-1 w-full rounded-full bg-white/25 transition-all group-hover:h-1.5">
            <div
              style={{ width: `${bufferedPct}%` }}
              className="absolute inset-y-0 left-0 rounded-full bg-white/35"
            />
            <div
              style={{ width: `${progressPct}%` }}
              className="absolute inset-y-0 left-0 rounded-full bg-white"
            />
            {/* Chapter ticks */}
            {duration > 0 &&
              chapters
                .filter((ch) => ch.startSec > 0 && ch.startSec < duration)
                .map((ch, idx) => (
                  <div
                    key={ch.id ?? idx}
                    style={{ left: `${(ch.startSec / duration) * 100}%` }}
                    className="absolute inset-y-0 w-0.5 bg-black/80"
                  />
                ))}
          </div>
        </div>

        {/* Bottom row */}
        <div className="flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-3">
            <button type="button" onClick={togglePlay} className="p-1 hover:text-white/80">
              {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </button>

            <div className="flex items-center gap-1.5">
              <button type="button" onClick={toggleMute} className="p-1 hover:text-white/80">
                {muted || volume === 0 ? (
                  <VolumeX className="h-4 w-4" />
                ) : (
                  <Volume2 className="h-4 w-4" />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(e) => {
                  const val = Number.parseFloat(e.target.value);
                  setVolume(val);
                  if (videoRef.current) {
                    videoRef.current.volume = val;
                    videoRef.current.muted = val === 0;
                    setMuted(val === 0);
                  }
                }}
                className="hidden h-1 w-16 accent-white sm:block"
              />
            </div>

            <span className="tabular-nums text-white/90">
              {formatDuration(currentTime)} / {formatDuration(duration)}
            </span>

            {currentChapter && (
              <span className="hidden max-w-[200px] truncate text-white/75 md:inline">
                · {currentChapter.title}
              </span>
            )}
          </div>

          <div className="relative flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowSettings((s) => !s)}
              className="rounded p-1 hover:bg-white/10"
              aria-label="Playback settings"
            >
              <Settings2 className="h-4 w-4" />
            </button>

            {showSettings && (
              <div className="absolute right-0 bottom-9 z-30 w-56 rounded-md border border-white/15 bg-[#14161b]/95 p-2.5 text-xs text-white shadow-xl">
                {qualities.length > 1 && (
                  <div className="mb-2 border-b border-white/10 pb-2">
                    <div className="mb-1 px-1.5 text-[10px] uppercase tracking-wider text-white/50">
                      {t('video.quality')}
                    </div>
                    {qualities.map((q) => {
                      const label =
                        q.index === -1
                          ? activeAutoHeight
                            ? `${t('video.qualityAuto')} (${activeAutoHeight}p)`
                            : t('video.qualityAuto')
                          : q.label;
                      return (
                        <button
                          key={q.index}
                          type="button"
                          onClick={() => selectQuality(q.index)}
                          className={`flex w-full items-center justify-between rounded px-2 py-1 text-left hover:bg-white/10 ${
                            currentQuality === q.index ? 'font-semibold text-white' : 'text-white/75'
                          }`}
                        >
                          <span>{label}</span>
                          {currentQuality === q.index && <span>•</span>}
                        </button>
                      );
                    })}
                  </div>
                )}
                <div>
                  <div className="mb-1 px-1.5 text-[10px] uppercase tracking-wider text-white/50">
                    {t('video.speed')}
                  </div>
                  <div className="grid grid-cols-5 gap-1">
                    {[0.75, 1, 1.25, 1.5, 2].map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => selectRate(r)}
                        className={`rounded py-1 text-center hover:bg-white/10 ${
                          playbackRate === r ? 'bg-white/20 font-semibold' : 'text-white/75'
                        }`}
                      >
                        {r}x
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              className="rounded p-1 hover:bg-white/10"
              aria-label="Fullscreen"
            >
              {isFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
