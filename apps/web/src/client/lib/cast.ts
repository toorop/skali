/**
 * Lazy loader and thin typed wrapper for the Google Cast Web Sender SDK.
 * Uses Google's Default Media Receiver so Chromecast / Android TV devices can play
 * Skali's stateless HMAC-signed HLS fMP4 streams directly with zero TV app required.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
declare global {
  interface Window {
    __onGCastApiAvailable?: (isAvailable: boolean) => void;
    cast?: any;
    chrome?: any;
  }
}

const CAST_SDK_URL =
  'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1';

let sdkPromise: Promise<boolean> | null = null;
let initialized = false;

export function loadCastSdk(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.cast?.framework && window.chrome?.cast) {
    ensureCastInitialized();
    return Promise.resolve(true);
  }
  if (sdkPromise) return sdkPromise;

  sdkPromise = new Promise<boolean>((resolve) => {
    const prevCallback = window.__onGCastApiAvailable;
    const timeout = window.setTimeout(() => resolve(false), 6000);

    window.__onGCastApiAvailable = (isAvailable: boolean) => {
      window.clearTimeout(timeout);
      if (prevCallback) {
        try {
          prevCallback(isAvailable);
        } catch {
          // ignore
        }
      }
      if (isAvailable) {
        ensureCastInitialized();
      }
      resolve(Boolean(isAvailable));
    };

    const existing = document.querySelector(`script[src="${CAST_SDK_URL}"]`);
    if (!existing) {
      const script = document.createElement('script');
      script.src = CAST_SDK_URL;
      script.async = true;
      script.onerror = () => {
        window.clearTimeout(timeout);
        resolve(false);
      };
      document.head.appendChild(script);
    }
  });

  return sdkPromise;
}

function ensureCastInitialized() {
  if (initialized) return;
  try {
    const ctx = window.cast?.framework?.CastContext?.getInstance();
    const chromeCast = window.chrome?.cast;
    if (!ctx || !chromeCast) return;
    ctx.setOptions({
      receiverApplicationId: chromeCast.media.DEFAULT_MEDIA_RECEIVER_APP_ID,
      autoJoinPolicy: chromeCast.AutoJoinPolicy.ORIGIN_SCOPED,
    });
    initialized = true;
  } catch {
    // ignore
  }
}

export interface CastMediaParams {
  masterUrl: string;
  title?: string;
  posterUrl?: string | null;
  currentTime?: number;
}

export async function loadMediaOnCastSession(
  session: any,
  params: CastMediaParams,
): Promise<void> {
  const chromeCast = window.chrome?.cast;
  if (!session || !chromeCast) return;

  const absMaster = new URL(params.masterUrl, window.location.origin).toString();
  const mediaInfo = new chromeCast.media.MediaInfo(absMaster, 'application/x-mpegURL');
  mediaInfo.streamType = chromeCast.media.StreamType.BUFFERED;

  // Tell Cast's receiver (Android TV / Chromecast) that our HLS playlists use fMP4 (.m4s) segments
  if (chromeCast.media.HlsSegmentFormat?.FMP4) {
    mediaInfo.hlsSegmentFormat = chromeCast.media.HlsSegmentFormat.FMP4;
  }
  if (chromeCast.media.HlsVideoSegmentFormat?.FMP4) {
    mediaInfo.hlsVideoSegmentFormat = chromeCast.media.HlsVideoSegmentFormat.FMP4;
  }

  const metadata = new chromeCast.media.GenericMediaMetadata();
  metadata.title = params.title || 'Skali';
  if (params.posterUrl) {
    const absPoster = new URL(params.posterUrl, window.location.origin).toString();
    metadata.images = [new chromeCast.Image(absPoster)];
  }
  mediaInfo.metadata = metadata;

  const request = new chromeCast.media.LoadRequest(mediaInfo);
  request.autoplay = true;
  if (params.currentTime && params.currentTime > 1) {
    request.currentTime = params.currentTime;
  }

  await session.loadMedia(request);
}
