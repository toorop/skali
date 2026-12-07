import Hls from 'hls.js';
import {
  Airplay,
  Cast,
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
import { loadCastSdk, loadMediaOnCastSession } from '../../lib/cast';
import { formatDuration, parseSpriteVtt, type SpriteCue } from '../../lib/format';
import type { VideoChapter } from '../../lib/types';

interface WebKitVideoElement extends HTMLVideoElement {
  webkitShowPlaybackTargetPicker?: () => void;
  webkitCurrentPlaybackTargetIsWireless?: boolean;
  webkitEnterFullscreen?: () => void;
  webkitExitFullscreen?: () => void;
  webkitDisplayingFullscreen?: boolean;
}

const BW_STORAGE_KEY = 'skali:hls_bw_bps';
const CONTROLS_HIDE_DELAY_MS = 2800;

interface NetworkInformationLike {
  downlink?: number;
}

function getInitialBandwidthEstimate(): number {
  try {
    const raw = window.sessionStorage.getItem(BW_STORAGE_KEY);
    if (raw) {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isFinite(parsed) && parsed >= 500_000 && parsed <= 150_000_000) {
        return parsed;
      }
    }
  } catch {
    // Ignore storage access restrictions (private mode / sandboxed iframe)
  }

  const nav = navigator as Navigator & { connection?: NetworkInformationLike };
  const downlinkMbps = nav.connection?.downlink;
  if (typeof downlinkMbps === 'number' && Number.isFinite(downlinkMbps) && downlinkMbps > 0) {
    // Chrome caps downlink at 10 Mbps; start safely around the reported link speed so slow
    // connections never stall while broadband/4G/5G starts high and climbs quickly to 4K.
    return Math.round(Math.min(Math.max(downlinkMbps * 1_000_000, 500_000), 12_000_000));
  }

  // Modern default: starts smoothly in 720p/1080p without stalling slow links,
  // then climbs quickly to 1440p/4K after segment 0.
  return 5_000_000;
}

function saveBandwidthEstimate(bps: number): void {
  if (!Number.isFinite(bps) || bps < 500_000) return;
  try {
    const clamped = Math.round(Math.min(bps, 150_000_000));
    window.sessionStorage.setItem(BW_STORAGE_KEY, String(clamped));
  } catch {
    // Ignore storage errors
  }
}

function isIosWebKit(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return (
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

interface HlsPlayerProps {
  videoId: string;
  title?: string;
  masterUrl: string;
  posterUrl?: string | null;
  spriteVttUrl?: string | null;
  chapters?: VideoChapter[];
  initialPositionSec?: number;
  durationSec?: number;
  autoPlay?: boolean;
  muted?: boolean;
  embed?: boolean;
  seekRequestSec?: number | null;
  onTimeChange?: (seconds: number) => void;
  onProgressSave?: (positionSec: number, completed: boolean) => void;
  onViewThresholdReached?: () => void;
}

interface QualityOption {
  index: number; // -1 = auto
  label: string;
}

export function HlsPlayer({
  videoId,
  title,
  masterUrl,
  posterUrl,
  spriteVttUrl,
  chapters = [],
  initialPositionSec = 0,
  durationSec = 0,
  autoPlay = false,
  muted: initialMuted = false,
  embed = false,
  seekRequestSec = null,
  onTimeChange,
  onProgressSave,
  onViewThresholdReached,
}: HlsPlayerProps) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const hlsLoadStartedRef = useRef(false);
  const barRef = useRef<HTMLDivElement>(null);
  const hideControlsTimer = useRef<number | null>(null);
  const lastPointerTypeRef = useRef<string>('mouse');
  const [touchMode, setTouchMode] = useState(false);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const remotePlayerRef = useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const remoteCtrlRef = useRef<any>(null);
  const lastRemoteTimeRef = useRef<number>(0);
  const castPlayingRef = useRef(false);
  const viewReportedRef = useRef(false);
  const watchedSecRef = useRef(0);

  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(initialMuted);
  const [volume, setVolume] = useState(1);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(durationSec > 0 ? durationSec : 0);
  const [bufferedEnd, setBufferedEnd] = useState(0);

  useEffect(() => {
    setDuration(durationSec > 0 ? durationSec : 0);
  }, [durationSec, videoId]);

  useEffect(() => {
    onTimeChange?.(currentTime);
  }, [currentTime, onTimeChange]);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [qualities, setQualities] = useState<QualityOption[]>([]);
  const [currentQuality, setCurrentQuality] = useState(-1);
  const [activeAutoHeight, setActiveAutoHeight] = useState<number | null>(null);
  const [showSettings, setShowSettings] = useState(false);

  // TV Casting state (Google Cast / Android TV + Safari AirPlay)
  const [castAvailable, setCastAvailable] = useState(false);
  const [castConnected, setCastConnected] = useState(false);
  const [castDeviceName, setCastDeviceName] = useState('');
  const [airplayAvailable, setAirplayAvailable] = useState(false);
  const [airplayActive, setAirplayActive] = useState(false);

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
      if (autoPlay && !remotePlayerRef.current?.isConnected) {
        void video.play().catch(() => {});
      }
    };

    // On iOS/iPadOS Safari, prefer native HLS (AVPlayer) so AirPlay to Apple TV,
    // native iOS fullscreen (`webkitEnterFullscreen`), and PiP work seamlessly without
    // ManagedMediaSource `blob:` restrictions. On desktop/Android browsers, prefer hls.js
    // for the manual quality selector and `capLevelToPlayerSize`.
    const preferNativeIosHls =
      isIosWebKit() && Boolean(video.canPlayType('application/vnd.apple.mpegurl'));

    if (!preferNativeIosHls && Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        autoStartLoad: autoPlay,
        backBufferLength: 60,
        maxBufferLength: 15,
        maxMaxBufferLength: 30,
        capLevelToPlayerSize: false,
        abrEwmaDefaultEstimate: getInitialBandwidthEstimate(),
        abrEwmaDefaultEstimateMax: 50_000_000,
        abrEwmaFastVoD: 1.5,
        abrEwmaSlowVoD: 3.0,
        abrBandWidthFactor: 0.9,
        abrBandWidthUpFactor: 0.75,
        startPosition: initialPositionSec > 2 ? initialPositionSec : -1,
      });
      hlsRef.current = hls;
      hlsLoadStartedRef.current = autoPlay;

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

      hls.on(Hls.Events.FRAG_LOADED, () => {
        if (hls.bandwidthEstimate > 0) {
          saveBandwidthEstimate(hls.bandwidthEstimate);
        }
      });

      hls.loadSource(masterUrl);
      hls.attachMedia(video);

      return () => {
        hls.destroy();
        hlsRef.current = null;
        hlsLoadStartedRef.current = false;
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

  // Detect Safari AirPlay support and wireless casting state.
  // Always expose the AirPlay button on Apple Safari (where `webkitShowPlaybackTargetPicker`
  // exists) rather than waiting on `webkitplaybacktargetavailabilitychanged`, which iOS Safari
  // may suppress or delay before playback starts.
  useEffect(() => {
    const video = videoRef.current as WebKitVideoElement | null;
    if (!video || typeof video.webkitShowPlaybackTargetPicker !== 'function') return;

    video.disableRemotePlayback = false;
    setAirplayAvailable(true);

    const onAvailability = (ev: Event) => {
      const avail = (ev as Event & { availability?: string }).availability;
      if (avail === 'available') {
        setAirplayAvailable(true);
      }
    };
    const onWireless = () => {
      setAirplayActive(Boolean(video.webkitCurrentPlaybackTargetIsWireless));
    };

    video.addEventListener('webkitplaybacktargetavailabilitychanged', onAvailability);
    video.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', onWireless);
    return () => {
      video.removeEventListener('webkitplaybacktargetavailabilitychanged', onAvailability);
      video.removeEventListener('webkitcurrentplaybacktargetiswirelesschanged', onWireless);
    };
  }, [masterUrl]);

  // Lazy-initialize Google Cast (Chromecast / Android TV)
  useEffect(() => {
    let cancelled = false;
    let cleanupListeners: (() => void) | null = null;

    void loadCastSdk().then((ok) => {
      if (cancelled || !ok || !window.cast?.framework) return;
      const castFw = window.cast.framework;
      const ctx = castFw.CastContext.getInstance();
      const rp = new castFw.RemotePlayer();
      const ctrl = new castFw.RemotePlayerController(rp);
      remotePlayerRef.current = rp;
      remoteCtrlRef.current = ctrl;

      const syncCastState = () => {
        const state = ctx.getCastState();
        setCastAvailable(state !== castFw.CastState.NO_DEVICES_AVAILABLE);
        const session = ctx.getCurrentSession();
        const connected = state === castFw.CastState.CONNECTED && Boolean(session);
        setCastConnected(connected);
        if (connected && session) {
          const name = session.getCastDevice?.()?.friendlyName || 'TV';
          setCastDeviceName(name);
        } else {
          setCastDeviceName('');
        }
      };

      const onCastStateChanged = () => syncCastState();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const onSessionStateChanged = (ev: any) => {
        const session = ctx.getCurrentSession();
        if (
          (ev.sessionState === castFw.SessionState.SESSION_STARTED ||
            ev.sessionState === castFw.SessionState.SESSION_RESUMED) &&
          session
        ) {
          const localTime = videoRef.current?.currentTime || 0;
          videoRef.current?.pause();
          void loadMediaOnCastSession(session, {
            masterUrl,
            title,
            posterUrl,
            currentTime: localTime,
          }).catch(() => {});
        } else if (ev.sessionState === castFw.SessionState.SESSION_ENDED) {
          if (videoRef.current && lastRemoteTimeRef.current > 0) {
            videoRef.current.currentTime = lastRemoteTimeRef.current;
          }
          setPlaying(false);
        }
        syncCastState();
      };

      const onRemoteTime = () => {
        if (rp.isConnected && Number.isFinite(rp.currentTime)) {
          lastRemoteTimeRef.current = rp.currentTime;
          setCurrentTime(rp.currentTime);
        }
      };
      const onRemoteDuration = () => {
        if (rp.isConnected && Number.isFinite(rp.duration) && rp.duration > 0) {
          setDuration(rp.duration);
        }
      };
      const onRemotePaused = () => {
        if (rp.isConnected) {
          setPlaying(!rp.isPaused);
        }
      };
      const onRemoteMuted = () => {
        if (rp.isConnected) {
          setMuted(Boolean(rp.isMuted));
        }
      };
      const onRemoteVolume = () => {
        if (rp.isConnected && Number.isFinite(rp.volumeLevel)) {
          setVolume(rp.volumeLevel);
        }
      };

      ctx.addEventListener(castFw.CastContextEventType.CAST_STATE_CHANGED, onCastStateChanged);
      ctx.addEventListener(
        castFw.CastContextEventType.SESSION_STATE_CHANGED,
        onSessionStateChanged,
      );
      ctrl.addEventListener(castFw.RemotePlayerEventType.CURRENT_TIME_CHANGED, onRemoteTime);
      ctrl.addEventListener(castFw.RemotePlayerEventType.DURATION_CHANGED, onRemoteDuration);
      ctrl.addEventListener(castFw.RemotePlayerEventType.IS_PAUSED_CHANGED, onRemotePaused);
      ctrl.addEventListener(castFw.RemotePlayerEventType.IS_MUTED_CHANGED, onRemoteMuted);
      ctrl.addEventListener(castFw.RemotePlayerEventType.VOLUME_LEVEL_CHANGED, onRemoteVolume);

      syncCastState();

      // If already casting when navigating to a new video, load it right away on the TV
      const activeSession = ctx.getCurrentSession();
      if (activeSession) {
        videoRef.current?.pause();
        void loadMediaOnCastSession(activeSession, {
          masterUrl,
          title,
          posterUrl,
          currentTime: initialPositionSec,
        }).catch(() => {});
      }

      cleanupListeners = () => {
        ctx.removeEventListener(castFw.CastContextEventType.CAST_STATE_CHANGED, onCastStateChanged);
        ctx.removeEventListener(
          castFw.CastContextEventType.SESSION_STATE_CHANGED,
          onSessionStateChanged,
        );
        ctrl.removeEventListener(castFw.RemotePlayerEventType.CURRENT_TIME_CHANGED, onRemoteTime);
        ctrl.removeEventListener(castFw.RemotePlayerEventType.DURATION_CHANGED, onRemoteDuration);
        ctrl.removeEventListener(castFw.RemotePlayerEventType.IS_PAUSED_CHANGED, onRemotePaused);
        ctrl.removeEventListener(castFw.RemotePlayerEventType.IS_MUTED_CHANGED, onRemoteMuted);
        ctrl.removeEventListener(castFw.RemotePlayerEventType.VOLUME_LEVEL_CHANGED, onRemoteVolume);
      };
    });

    return () => {
      cancelled = true;
      cleanupListeners?.();
    };
  }, [masterUrl, title, posterUrl, initialPositionSec]);

  const handleCastClick = useCallback(async () => {
    const castFw = window.cast?.framework;
    if (!castFw) return;
    const ctx = castFw.CastContext.getInstance();
    try {
      await ctx.requestSession();
      const session = ctx.getCurrentSession();
      if (session) {
        const localTime = videoRef.current?.currentTime || 0;
        videoRef.current?.pause();
        await loadMediaOnCastSession(session, {
          masterUrl,
          title,
          posterUrl,
          currentTime: localTime,
        });
      }
    } catch {
      // User dismissed picker or device unavailable
    }
  }, [masterUrl, title, posterUrl]);

  const handleStopCast = useCallback(() => {
    const castFw = window.cast?.framework;
    const session = castFw?.CastContext?.getInstance()?.getCurrentSession();
    if (session) {
      session.endSession(true);
    }
  }, []);

  const handleAirplayClick = useCallback(() => {
    const video = videoRef.current as WebKitVideoElement | null;
    if (!video || typeof video.webkitShowPlaybackTargetPicker !== 'function') return;

    // Desktop Safari runs hls.js over MSE, which AirPlay cannot cast directly.
    // Switch cleanly to native HLS on Safari before opening the AirPlay picker.
    if (hlsRef.current && video.canPlayType('application/vnd.apple.mpegurl')) {
      const resumeAt = video.currentTime || 0;
      const wasPlaying = !video.paused;
      hlsRef.current.destroy();
      hlsRef.current = null;
      video.src = masterUrl;
      video.addEventListener(
        'loadedmetadata',
        () => {
          if (resumeAt > 0 && video.duration && resumeAt < video.duration) {
            video.currentTime = resumeAt;
          }
          if (wasPlaying) void video.play().catch(() => {});
        },
        { once: true },
      );
      setQualities([]);
      setActiveAutoHeight(null);
    }

    video.webkitShowPlaybackTargetPicker();
  }, [masterUrl]);

  const ensureHlsLoaded = useCallback(
    (startAt?: number) => {
      if (hlsRef.current && !hlsLoadStartedRef.current) {
        hlsLoadStartedRef.current = true;
        const target =
          typeof startAt === 'number'
            ? startAt
            : initialPositionSec > 2
              ? initialPositionSec
              : -1;
        hlsRef.current.startLoad(target);
      }
    },
    [initialPositionSec],
  );

  // External seek requests (e.g. clicking a chapter in the list below)
  useEffect(() => {
    if (seekRequestSec === null) return;
    if (castConnected && remotePlayerRef.current && remoteCtrlRef.current) {
      remotePlayerRef.current.currentTime = seekRequestSec;
      remoteCtrlRef.current.seek();
      setCurrentTime(seekRequestSec);
      return;
    }
    if (videoRef.current) {
      ensureHlsLoaded(seekRequestSec);
      videoRef.current.currentTime = seekRequestSec;
      void videoRef.current.play().catch(() => {});
    }
  }, [seekRequestSec, castConnected, ensureHlsLoaded]);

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

  useEffect(() => {
    castPlayingRef.current = castConnected && playing;
  }, [castConnected, playing]);

  // Cumulative real playback tracker for view counting (10s, or 50% if duration < 20s)
  useEffect(() => {
    viewReportedRef.current = false;
    watchedSecRef.current = 0;
    if (!onViewThresholdReached) return;

    const triggerView = () => {
      if (viewReportedRef.current) return;
      viewReportedRef.current = true;
      onViewThresholdReached();
    };

    const getThresholdSec = () => {
      const dur = videoRef.current?.duration || 0;
      if (Number.isFinite(dur) && dur > 0 && dur < 20) {
        return Math.max(1, dur * 0.5);
      }
      return 10;
    };

    const tick = window.setInterval(() => {
      if (viewReportedRef.current) return;
      const v = videoRef.current;
      const isPlayingLocally = Boolean(v && !v.paused && !v.ended && v.readyState >= 3);
      if (isPlayingLocally || castPlayingRef.current) {
        watchedSecRef.current += 0.5;
        if (watchedSecRef.current >= getThresholdSec()) {
          triggerView();
        }
      }
    }, 500);

    const v = videoRef.current;
    const onEnded = () => {
      if (!viewReportedRef.current && watchedSecRef.current >= 0.5) {
        triggerView();
      }
    };
    v?.addEventListener('ended', onEnded);

    return () => {
      window.clearInterval(tick);
      v?.removeEventListener('ended', onEnded);
    };
  }, [onViewThresholdReached, videoId]);

  const togglePlay = useCallback(() => {
    if (castConnected && remoteCtrlRef.current) {
      remoteCtrlRef.current.playOrPause();
      return;
    }
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      ensureHlsLoaded();
      void v.play().catch(() => {});
    } else {
      v.pause();
    }
  }, [castConnected, ensureHlsLoaded]);

  const toggleMute = useCallback(() => {
    if (castConnected && remoteCtrlRef.current) {
      remoteCtrlRef.current.muteOrUnmute();
      return;
    }
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setMuted(v.muted);
  }, [castConnected]);

  const toggleFullscreen = useCallback(async () => {
    const el = containerRef.current as (HTMLDivElement & {
      webkitRequestFullscreen?: () => Promise<void> | void;
    }) | null;
    const video = videoRef.current as WebKitVideoElement | null;
    if (!el) return;

    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };

    // On iPhone Safari, container fullscreen is unsupported; use native video fullscreen directly
    if (video?.webkitDisplayingFullscreen && typeof video.webkitExitFullscreen === 'function') {
      video.webkitExitFullscreen();
      return;
    }

    if (!document.fullscreenElement && !doc.webkitFullscreenElement) {
      if (typeof el.requestFullscreen === 'function') {
        try {
          await el.requestFullscreen();
          return;
        } catch {
          // Fall through to WebKit / iOS native video fullscreen
        }
      }
      if (typeof el.webkitRequestFullscreen === 'function') {
        try {
          await el.webkitRequestFullscreen();
          return;
        } catch {
          // Fall through to iOS native video fullscreen
        }
      }
      if (video && typeof video.webkitEnterFullscreen === 'function') {
        video.webkitEnterFullscreen();
      }
    } else {
      if (typeof document.exitFullscreen === 'function') {
        await document.exitFullscreen().catch(() => {});
      } else if (typeof doc.webkitExitFullscreen === 'function') {
        await doc.webkitExitFullscreen();
      }
    }
  }, []);

  useEffect(() => {
    const doc = document as Document & { webkitFullscreenElement?: Element | null };
    const video = videoRef.current;
    const onFs = () => {
      const entering = Boolean(document.fullscreenElement || doc.webkitFullscreenElement);
      setIsFullscreen(entering);
      // Re-evaluate ABR immediately when entering fullscreen while staying in Auto mode
      if (entering && hlsRef.current?.autoLevelEnabled) {
        hlsRef.current.nextAutoLevel = -1;
      }
    };
    const onWebkitBegin = () => setIsFullscreen(true);
    const onWebkitEnd = () => setIsFullscreen(false);

    document.addEventListener('fullscreenchange', onFs);
    document.addEventListener('webkitfullscreenchange', onFs);
    video?.addEventListener('webkitbeginfullscreen', onWebkitBegin);
    video?.addEventListener('webkitendfullscreen', onWebkitEnd);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      document.removeEventListener('webkitfullscreenchange', onFs);
      video?.removeEventListener('webkitbeginfullscreen', onWebkitBegin);
      video?.removeEventListener('webkitendfullscreen', onWebkitEnd);
    };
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

  const clearHideControlsTimer = useCallback(() => {
    if (hideControlsTimer.current !== null) {
      window.clearTimeout(hideControlsTimer.current);
      hideControlsTimer.current = null;
    }
  }, []);

  const scheduleControlsHide = useCallback(() => {
    clearHideControlsTimer();
    if (playing && !showSettings) {
      hideControlsTimer.current = window.setTimeout(() => {
        hideControlsTimer.current = null;
        setControlsVisible(false);
        setShowSettings(false);
      }, CONTROLS_HIDE_DELAY_MS);
    }
  }, [clearHideControlsTimer, playing, showSettings]);

  // Reliably auto-hide controls on both touch (mobile/fullscreen) and desktop whenever playing
  useEffect(() => {
    if (!playing) {
      clearHideControlsTimer();
      setControlsVisible(true);
      return;
    }
    if (showSettings) {
      clearHideControlsTimer();
      setControlsVisible(true);
      return;
    }
    if (controlsVisible) {
      scheduleControlsHide();
    }
    return () => {
      clearHideControlsTimer();
    };
  }, [playing, isFullscreen, showSettings, controlsVisible, clearHideControlsTimer, scheduleControlsHide]);

  const revealControls = useCallback(() => {
    setControlsVisible(true);
    scheduleControlsHide();
  }, [scheduleControlsHide]);

  const handleVideoPointerDown = (e: React.PointerEvent<HTMLVideoElement>) => {
    lastPointerTypeRef.current = e.pointerType || 'mouse';
    setTouchMode(e.pointerType === 'touch');
  };

  const handleVideoClick = () => {
    if (lastPointerTypeRef.current === 'touch') {
      if (!playing) {
        togglePlay();
        revealControls();
      } else if (controlsVisible) {
        clearHideControlsTimer();
        setControlsVisible(false);
        setShowSettings(false);
      } else {
        revealControls();
      }
      return;
    }
    togglePlay();
    revealControls();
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
    if (!rect || !duration) return;
    const ratio = Math.min(Math.max((e.clientX - rect.left) / rect.width, 0), 1);
    const targetSec = ratio * duration;
    if (castConnected && remotePlayerRef.current && remoteCtrlRef.current) {
      remotePlayerRef.current.currentTime = targetSec;
      remoteCtrlRef.current.seek();
      setCurrentTime(targetSec);
      return;
    }
    const v = videoRef.current;
    if (!v) return;
    ensureHlsLoaded(targetSec);
    v.currentTime = targetSec;
    setCurrentTime(targetSec);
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
      onPointerMove={(e) => {
        if (e.pointerType === 'mouse') {
          setTouchMode(false);
          revealControls();
        }
      }}
      onMouseLeave={() => {
        if (playing && !showSettings) {
          clearHideControlsTimer();
          setControlsVisible(false);
        }
      }}
      className={`group relative overflow-hidden bg-black select-none ${
        embed ? 'h-full w-full' : 'aspect-video w-full rounded-lg'
      } ${isFullscreen && playing && !controlsVisible ? 'cursor-none' : ''}`}
    >
      <video
        ref={videoRef}
        poster={posterUrl || undefined}
        preload={autoPlay ? 'auto' : 'none'}
        muted={muted}
        playsInline
        disableRemotePlayback={false}
        {...{ 'x-webkit-airplay': 'allow', airplay: 'allow' }}
        onPointerDown={handleVideoPointerDown}
        onClick={handleVideoClick}
        onDoubleClick={() => {
          if (lastPointerTypeRef.current !== 'touch') {
            void toggleFullscreen();
          }
        }}
        onPlay={() => {
          ensureHlsLoaded();
          setPlaying(true);
        }}
        onPause={() => {
          setPlaying(false);
          setControlsVisible(true);
        }}
        onTimeUpdate={() => {
          if (castConnected) return;
          const v = videoRef.current;
          if (!v) return;
          setCurrentTime(v.currentTime);
          if (v.buffered.length > 0) {
            setBufferedEnd(v.buffered.end(v.buffered.length - 1));
          }
        }}
        onLoadedMetadata={() => {
          if (!castConnected && videoRef.current) setDuration(videoRef.current.duration || 0);
        }}
        className={`h-full w-full object-contain ${
          isFullscreen && playing && !controlsVisible ? 'cursor-none' : 'cursor-pointer'
        }`}
      />

      {/* Active TV Cast overlay */}
      {castConnected && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/80 px-6 text-center text-white">
          <Cast className="h-10 w-10 text-amber-400" />
          <div className="text-sm font-medium">
            {t('video.castingTo')} <span className="text-amber-300">{castDeviceName}</span>
          </div>
          <button
            type="button"
            onClick={handleStopCast}
            className="rounded-md border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-white/20"
          >
            {t('video.stopCasting')}
          </button>
        </div>
      )}

      {/* Centered Play / Pause overlay (always when paused; also on touch while controls are visible) */}
      {!castConnected && (!playing || (touchMode && controlsVisible)) && (
        <button
          type="button"
          onClick={() => {
            togglePlay();
            revealControls();
          }}
          aria-label={playing ? 'Pause' : 'Play'}
          className="absolute top-1/2 left-1/2 flex h-16 w-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/70 text-white transition hover:bg-black/85"
        >
          {playing ? (
            <Pause className="h-7 w-7 fill-white" />
          ) : (
            <Play className="ml-1 h-7 w-7 fill-white" />
          )}
        </button>
      )}

      {/* Controls bar */}
      <div
        onPointerDownCapture={() => {
          if (playing) scheduleControlsHide();
        }}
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
                  if (castConnected && remotePlayerRef.current && remoteCtrlRef.current) {
                    remotePlayerRef.current.volumeLevel = val;
                    remoteCtrlRef.current.setVolumeLevel();
                    setMuted(val === 0);
                    return;
                  }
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
            {castAvailable && (
              <button
                type="button"
                onClick={() => void handleCastClick()}
                className={`rounded p-1 hover:bg-white/10 ${
                  castConnected ? 'text-amber-400' : 'text-white'
                }`}
                title={castConnected ? t('video.stopCasting') : t('video.castToTv')}
                aria-label={t('video.castToTv')}
              >
                <Cast className="h-4 w-4" />
              </button>
            )}

            {airplayAvailable && (
              <button
                type="button"
                onClick={handleAirplayClick}
                className={`rounded p-1 hover:bg-white/10 ${
                  airplayActive ? 'text-amber-400' : 'text-white'
                }`}
                title={t('video.airplay')}
                aria-label={t('video.airplay')}
              >
                <Airplay className="h-4 w-4" />
              </button>
            )}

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
