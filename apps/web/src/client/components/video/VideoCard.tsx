import { Film, Globe, Lock, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useI18n } from '../../i18n';
import { formatDate, formatDuration } from '../../lib/format';
import type { VideoSummary } from '../../lib/types';

interface VideoCardProps {
  video: VideoSummary;
  shareToken?: string;
}

export function VideoCard({ video, shareToken }: VideoCardProps) {
  const { locale, t } = useI18n();
  const href = shareToken
    ? `/v/${video.id}?share=${encodeURIComponent(shareToken)}`
    : `/v/${video.id}`;

  const dateLabel = formatDate(video.recordedAt || video.createdAt, locale);

  return (
    <Link to={href} className="group block">
      <div className="relative aspect-video w-full overflow-hidden rounded-lg border bg-[var(--surface)]">
        {video.thumbnailUrl ? (
          <img
            src={video.thumbnailUrl}
            alt={video.title}
            loading="lazy"
            className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.02]"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-[var(--muted)]">
            <Film className="h-8 w-8 opacity-40" />
          </div>
        )}

        {video.durationSec > 0 && (
          <span className="absolute right-2 bottom-2 rounded bg-black/80 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-white">
            {formatDuration(video.durationSec)}
          </span>
        )}

        {video.visibility !== 'public' && (
          <span
            className="absolute top-2 left-2 flex items-center gap-1 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-white/90"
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
          <span className="absolute top-2 left-2 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-white/90">
            4K
          </span>
        )}
      </div>

      <div className="mt-2.5 space-y-1">
        <h3 className="line-clamp-2 text-sm font-medium leading-snug text-[var(--fg)] group-hover:opacity-85">
          {video.title}
        </h3>
        <div className="flex items-center gap-2 text-xs text-[var(--muted)]">
          {dateLabel && <span>{dateLabel}</span>}
          {video.visibility === 'public' && <Globe className="h-3 w-3 opacity-60" />}
        </div>
      </div>
    </Link>
  );
}
