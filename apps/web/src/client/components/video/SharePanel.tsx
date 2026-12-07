import { Check, ChevronDown, ChevronRight, Code2, Copy, Link2, Lock, Mail, Share2, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import { formatDuration, parseTimecode } from '../../lib/format';
import type { Visibility } from '../../lib/types';
import { SecretShareForm } from './ShareDialog';
import {
  BlueskyIcon,
  FacebookIcon,
  LinkedInIcon,
  RedditIcon,
  TelegramIcon,
  WhatsAppIcon,
  XIcon,
} from './SocialIcons';

export interface SocialLinkItem {
  id: 'email' | 'whatsapp' | 'telegram' | 'x' | 'facebook' | 'linkedin' | 'bluesky' | 'reddit';
  name: string;
  href: string;
  external: boolean;
}

/**
 * Builds the canonical share URL with optional `?t=<seconds>` and zero tracking parameters.
 */
export function buildShareUrl(
  origin: string,
  targetType: 'video' | 'collection',
  idOrSlug: string,
  startSec: number | null,
): string {
  const base = origin.replace(/\/+$/, '');
  const path =
    targetType === 'video'
      ? `/v/${encodeURIComponent(idOrSlug)}`
      : `/c/${encodeURIComponent(idOrSlug)}`;
  const t =
    targetType === 'video' && startSec !== null && Number.isFinite(startSec) && startSec >= 1
      ? `?t=${Math.floor(startSec)}`
      : '';
  return `${base}${path}${t}`;
}

/**
 * Builds privacy-preserving share intent URLs (plain links, zero third-party SDKs or scripts).
 */
export function buildSocialShareLinks(url: string, title: string): SocialLinkItem[] {
  const encUrl = encodeURIComponent(url);
  const encTitle = encodeURIComponent(title);
  const encTitleAndUrl = encodeURIComponent(`${title} ${url}`);

  return [
    {
      id: 'email',
      name: 'E-mail',
      href: `mailto:?subject=${encTitle}&body=${encUrl}`,
      external: false,
    },
    {
      id: 'whatsapp',
      name: 'WhatsApp',
      href: `https://wa.me/?text=${encTitleAndUrl}`,
      external: true,
    },
    {
      id: 'telegram',
      name: 'Telegram',
      href: `https://t.me/share/url?url=${encUrl}&text=${encTitle}`,
      external: true,
    },
    {
      id: 'x',
      name: 'X',
      href: `https://x.com/intent/post?url=${encUrl}&text=${encTitle}`,
      external: true,
    },
    {
      id: 'facebook',
      name: 'Facebook',
      href: `https://www.facebook.com/sharer/sharer.php?u=${encUrl}`,
      external: true,
    },
    {
      id: 'linkedin',
      name: 'LinkedIn',
      href: `https://www.linkedin.com/sharing/share-offsite/?url=${encUrl}`,
      external: true,
    },
    {
      id: 'bluesky',
      name: 'Bluesky',
      href: `https://bsky.app/intent/compose?text=${encTitleAndUrl}`,
      external: true,
    },
    {
      id: 'reddit',
      name: 'Reddit',
      href: `https://www.reddit.com/submit?url=${encUrl}&title=${encTitle}`,
      external: true,
    },
  ];
}

export function buildEmbedIframeCode(
  origin: string,
  videoId: string,
  title: string,
  startSec: number | null,
): string {
  const base = origin.replace(/\/+$/, '');
  const query =
    startSec !== null && Number.isFinite(startSec) && startSec >= 1
      ? `?t=${Math.floor(startSec)}`
      : '';
  const embedSrc = `${base}/embed/${encodeURIComponent(videoId)}${query}`;
  const safeTitle = title.replace(/"/g, '&quot;');
  return `<iframe src="${embedSrc}" title="${safeTitle}" width="100%" style="aspect-ratio:16/9;border:0;" allow="fullscreen; picture-in-picture" allowfullscreen></iframe>`;
}

function renderSocialIcon(id: SocialLinkItem['id']) {
  const cls = 'h-4 w-4 shrink-0';
  switch (id) {
    case 'email':
      return <Mail className={cls} aria-hidden="true" />;
    case 'whatsapp':
      return <WhatsAppIcon className={cls} />;
    case 'telegram':
      return <TelegramIcon className={cls} />;
    case 'x':
      return <XIcon className={cls} />;
    case 'facebook':
      return <FacebookIcon className={cls} />;
    case 'linkedin':
      return <LinkedInIcon className={cls} />;
    case 'bluesky':
      return <BlueskyIcon className={cls} />;
    case 'reddit':
      return <RedditIcon className={cls} />;
  }
}

export interface SharePanelProps {
  targetType: 'video' | 'collection';
  targetId: string;
  /** For collections, the URL slug (`/c/<slug>`). Unused for videos. */
  slug?: string;
  title: string;
  visibility: Visibility;
  passwordProtected?: boolean;
  allowEmbed?: boolean;
  initialTimeSec?: number;
  isAdmin: boolean;
  onClose: () => void;
}

export function SharePanel({
  targetType,
  targetId,
  slug,
  title,
  visibility,
  passwordProtected = false,
  allowEmbed = false,
  initialTimeSec = 0,
  isAdmin,
  onClose,
}: SharePanelProps) {
  const { t } = useI18n();
  const titleId = useId();
  const urlInputRef = useRef<HTMLInputElement>(null);

  const isDraft = visibility === 'draft';
  const isPublic = visibility === 'public';
  const isRestrictedOrPrivate = visibility === 'restricted' || visibility === 'private';
  const showLinkSection = !isDraft;
  const showStartAt = targetType === 'video' && !isDraft;
  const showSocials = isPublic;
  const showEmbedSection = targetType === 'video' && (isPublic || passwordProtected) && allowEmbed;
  const showSecretSection = isAdmin;

  const [useStartAt, setUseStartAt] = useState(false);
  const [startAtText, setStartAtText] = useState(() =>
    formatDuration(Math.max(0, Math.floor(initialTimeSec))),
  );
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [embedOpen, setEmbedOpen] = useState(false);
  const [copiedEmbed, setCopiedEmbed] = useState(false);
  const [secretOpen, setSecretOpen] = useState(isDraft);

  const canNativeShare =
    isPublic && typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  // Close on Escape and focus link field on mount
  useEffect(() => {
    if (showLinkSection && urlInputRef.current) {
      urlInputRef.current.focus();
      urlInputRef.current.select();
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, showLinkSection]);

  const parsedStartSec = useMemo(() => {
    if (!useStartAt || !showStartAt) return null;
    const parsed = parseTimecode(startAtText);
    if (parsed === null || parsed < 1) return null;
    return Math.floor(parsed);
  }, [useStartAt, showStartAt, startAtText]);

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const idOrSlug = targetType === 'collection' ? slug || targetId : targetId;
  const shareUrl = useMemo(
    () => buildShareUrl(origin, targetType, idOrSlug, parsedStartSec),
    [origin, targetType, idOrSlug, parsedStartSec],
  );

  const socialLinks = useMemo(
    () => (showSocials ? buildSocialShareLinks(shareUrl, title) : []),
    [showSocials, shareUrl, title],
  );

  const iframeCode = useMemo(
    () => (showEmbedSection ? buildEmbedIframeCode(origin, targetId, title, parsedStartSec) : ''),
    [showEmbedSection, origin, targetId, title, parsedStartSec],
  );

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      urlInputRef.current?.select();
    }
  };

  const handleCopyEmbed = async () => {
    try {
      await navigator.clipboard.writeText(iframeCode);
      setCopiedEmbed(true);
      setTimeout(() => setCopiedEmbed(false), 2000);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const handleNativeShare = async () => {
    if (!canNativeShare) return;
    try {
      await navigator.share({ title, url: shareUrl });
    } catch {
      // User cancelled native share sheet
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-lg border bg-[var(--surface)] p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h3 id={titleId} className="flex items-center gap-2 text-sm font-semibold text-[var(--fg)]">
            <Share2 className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            <span>{t('video.share')}</span>
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="rounded p-1 text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--fg)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4">
          {/* Native share button (mobile / supporting browsers, public only) */}
          {canNativeShare && (
            <button
              type="button"
              onClick={() => void handleNativeShare()}
              className="flex w-full items-center justify-center gap-2 rounded-md bg-[var(--accent)] px-3.5 py-2 text-xs font-semibold text-[var(--accent-fg)] transition hover:opacity-90"
            >
              <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('share.nativeShare')}</span>
            </button>
          )}

          {/* Read-only link + Copy */}
          {showLinkSection && (
            <div className="space-y-2.5">
              <div className="flex items-center gap-2">
                <input
                  ref={urlInputRef}
                  type="text"
                  readOnly
                  value={shareUrl}
                  aria-label={t('share.linkInputLabel')}
                  onFocus={(e) => e.currentTarget.select()}
                  className="min-w-0 flex-1 rounded-md border bg-[var(--bg)] px-3 py-2 font-mono text-xs text-[var(--fg)] focus:border-[var(--accent)] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void handleCopyUrl()}
                  className="flex shrink-0 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 py-2 text-xs font-medium text-[var(--accent-fg)] transition hover:opacity-90"
                >
                  {copiedUrl ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{copiedUrl ? t('common.copied') : t('common.copy')}</span>
                </button>
              </div>

              {showStartAt && (
                <div className="flex flex-wrap items-center gap-2.5 text-xs">
                  <label className="flex cursor-pointer items-center gap-2 text-[var(--fg)]/90">
                    <input
                      type="checkbox"
                      checked={useStartAt}
                      onChange={(e) => setUseStartAt(e.target.checked)}
                    />
                    <span>{t('share.startAt')}</span>
                  </label>
                  <input
                    type="text"
                    value={startAtText}
                    onChange={(e) => {
                      setStartAtText(e.target.value);
                      if (!useStartAt) setUseStartAt(true);
                    }}
                    placeholder="0:00"
                    aria-label={t('share.startAtInputLabel')}
                    className="w-24 rounded-md border bg-[var(--bg)] px-2.5 py-1 font-mono text-xs text-[var(--fg)] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
              )}

              {isRestrictedOrPrivate && (
                <p className="flex items-start gap-2 rounded-md border bg-[var(--bg)] px-3 py-2 text-xs text-[var(--muted)]">
                  <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--muted)]" aria-hidden="true" />
                  <span>
                    {targetType === 'collection'
                      ? t('share.restrictedCollectionNotice')
                      : t('share.restrictedNotice')}
                  </span>
                </p>
              )}
            </div>
          )}

          {/* Social networks grid (public only, pure links, zero trackers) */}
          {showSocials && (
            <div className="grid grid-cols-4 gap-2 pt-1">
              {socialLinks.map((item) => {
                const displayName = item.id === 'email' ? t('share.email') : item.name;
                return (
                  <a
                    key={item.id}
                    href={item.href}
                    target={item.external ? '_blank' : undefined}
                    rel={item.external ? 'noopener noreferrer' : undefined}
                    aria-label={t('share.shareOn').replace('{network}', displayName)}
                    className="flex flex-col items-center justify-center gap-1.5 rounded-md border bg-[var(--bg)] px-2 py-2.5 text-[11px] text-[var(--fg)]/85 transition hover:border-[var(--accent)]/60 hover:bg-[var(--surface-hover)] hover:text-[var(--fg)]"
                  >
                    <span className="text-[var(--fg)]/90">{renderSocialIcon(item.id)}</span>
                    <span className="truncate">{displayName}</span>
                  </a>
                );
              })}
            </div>
          )}

          {/* Embed section (public video with allowEmbed) */}
          {showEmbedSection && (
            <div className="border-t pt-3">
              <button
                type="button"
                onClick={() => setEmbedOpen((v) => !v)}
                aria-expanded={embedOpen}
                className="flex w-full items-center justify-between rounded-md px-1 py-1 text-xs font-medium text-[var(--fg)]/90 hover:text-[var(--fg)]"
              >
                <span className="flex items-center gap-2">
                  <Code2 className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                  <span>{t('video.embed')}</span>
                </span>
                {embedOpen ? (
                  <ChevronDown className="h-3.5 w-3.5 text-[var(--muted)]" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 text-[var(--muted)]" />
                )}
              </button>

              {embedOpen && (
                <div className="mt-2.5 space-y-2">
                  <textarea
                    readOnly
                    rows={4}
                    value={iframeCode}
                    aria-label={t('video.embedTitle')}
                    onFocus={(e) => e.currentTarget.select()}
                    className="w-full rounded-md border bg-[var(--bg)] p-2.5 font-mono text-xs text-[var(--fg)]"
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => void handleCopyEmbed()}
                      className="flex items-center gap-1.5 rounded-md border bg-[var(--bg)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--surface-hover)]"
                    >
                      {copiedEmbed ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>{copiedEmbed ? t('common.copied') : t('common.copy')}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Admin secret share link section */}
          {showSecretSection && (
            <div className={showLinkSection ? 'border-t pt-3' : ''}>
              {showLinkSection ? (
                <button
                  type="button"
                  onClick={() => setSecretOpen((v) => !v)}
                  aria-expanded={secretOpen}
                  className="flex w-full items-center justify-between rounded-md px-1 py-1 text-xs font-medium text-[var(--fg)]/90 hover:text-[var(--fg)]"
                >
                  <span className="flex items-center gap-2">
                    <Link2 className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                    <span>{t('share.createLink')}</span>
                  </span>
                  {secretOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 text-[var(--muted)]" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-[var(--muted)]" />
                  )}
                </button>
              ) : (
                <p className="mb-3 flex items-center gap-2 text-xs font-medium text-[var(--fg)]/90">
                  <Link2 className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                  <span>{t('share.createLink')}</span>
                </p>
              )}

              {secretOpen && (
                <div className={showLinkSection ? 'mt-3' : ''}>
                  <SecretShareForm targetType={targetType} targetId={targetId} />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
