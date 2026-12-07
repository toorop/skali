import {
  AlertTriangle,
  ArrowUpCircle,
  Bug,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Copy,
  Eye,
  EyeOff,
  Film,
  Folder,
  HardDrive,
  KeyRound,
  Link2,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { VideoEditorPanel } from '../components/admin/VideoEditorPanel';
import { ShareDialog } from '../components/video/ShareDialog';
import { useI18n } from '../i18n';
import { apiRequest } from '../lib/api';
import { useAuth } from '../lib/auth';
import {
  estimateR2StorageCost,
  formatDate,
  formatDuration,
  formatStorageSize,
  formatUsdMonthly,
  formatViews,
} from '../lib/format';
import { generateCollectionOgCardBlob, generateSiteOgCardBlob } from '../lib/ogCanvas';
import type {
  AdminUserItem,
  ApiKeyItem,
  CollectionItem,
  GroupItem,
  ShareLinkItem,
  VideoPasswordItem,
  VideoSummary,
} from '../lib/types';

type AdminTab = 'videos' | 'collections' | 'users' | 'shares' | 'keys' | 'settings';
type VisibilityFilter = 'all' | 'draft' | 'public' | 'restricted' | 'password' | 'private';

type StreamHealthState =
  | { status: 'idle' | 'checking' | 'no_videos' }
  | { status: 'healthy'; videoTitle: string | null }
  | { status: 'restricted'; httpStatus: number; contentType: string; detail: string }
  | { status: 'error'; detail: string };

function isBinaryVideoProbeSample(bytes: Uint8Array, contentType: string): boolean {
  const ct = contentType.toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml')) return false;
  if (bytes.length === 0) return false;
  // Reject HTML markup disguised under another Content-Type
  let firstNonWs = 0;
  while (
    firstNonWs < bytes.length &&
    (bytes[firstNonWs] === 0x20 ||
      bytes[firstNonWs] === 0x09 ||
      bytes[firstNonWs] === 0x0a ||
      bytes[firstNonWs] === 0x0d)
  ) {
    firstNonWs++;
  }
  if (firstNonWs < bytes.length && bytes[firstNonWs] === 0x3c) {
    // Starts with '<' (e.g. <!DOCTYPE html> or <html>)
    return false;
  }
  // MPEG-TS sync byte 0x47
  if (bytes[0] === 0x47) return true;
  // ISO BMFF / fMP4 box type at bytes 4..8 (`ftyp`, `styp`, `moof`, `sidx`, `mdat`, `free`)
  if (bytes.length >= 8) {
    const boxType = String.fromCharCode(bytes[4]!, bytes[5]!, bytes[6]!, bytes[7]!);
    if (['ftyp', 'styp', 'moof', 'sidx', 'mdat', 'free', 'moov'].includes(boxType)) {
      return true;
    }
  }
  return ct.startsWith('video/') || ct.includes('octet-stream') || ct.includes('mp4');
}

const ADMIN_PAGE_SIZE_OPTIONS = [15, 30, 50, 100] as const;
const ADMIN_PAGE_SIZE_STORAGE_KEY = 'skali:admin_videos_page_size';

function readStoredAdminPageSize(): number {
  try {
    const raw = window.localStorage.getItem(ADMIN_PAGE_SIZE_STORAGE_KEY);
    const parsed = raw ? Number.parseInt(raw, 10) : NaN;
    if ((ADMIN_PAGE_SIZE_OPTIONS as readonly number[]).includes(parsed)) {
      return parsed;
    }
  } catch {
    // Ignore localStorage restrictions
  }
  return 30;
}

function normalizeForFilter(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function isVersionNewer(latestRaw: string, currentRaw: string): boolean {
  const parse = (v: string) =>
    v
      .replace(/^v/i, '')
      .split('-')[0]!
      .split('.')
      .map((n) => Number.parseInt(n, 10) || 0);
  const a = parse(latestRaw);
  const b = parse(currentRaw);
  for (let i = 0; i < 3; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

function buildWebBugReportUrl(webVersion: string, lastDesktopVersion: string | null): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown';
  const body = [
    '### Description',
    '<!-- Describe what happened and how to reproduce it -->',
    '',
    '### Diagnostics (auto-filled, no private data)',
    `- **Skali Web version**: \`${webVersion}\``,
    `- **Last Skali App version**: \`${lastDesktopVersion || 'n/a'}\``,
    `- **Browser**: \`${ua}\``,
  ].join('\n');
  const params = new URLSearchParams({
    labels: 'bug',
    title: '[Web] ',
    body,
  });
  return `https://github.com/toorop/skali/issues/new?${params.toString()}`;
}

export function AdminPage() {
  const { t, locale } = useI18n();
  const { user, site, system, refresh: refreshAuth } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const [tab, setTab] = useState<AdminTab>('videos');
  const [visibilityFilter, setVisibilityFilter] = useState<VisibilityFilter>('all');
  const [videoPage, setVideoPage] = useState(1);
  const [videoPageSize, setVideoPageSize] = useState<number>(() => readStoredAdminPageSize());
  const [editingVideoId, setEditingVideoId] = useState<string | null>(
    searchParams.get('video'),
  );
  const adminQuery = (searchParams.get('q') || '').trim();

  const [videos, setVideos] = useState<VideoSummary[]>([]);
  const [collections, setCollections] = useState<CollectionItem[]>([]);
  const [groups, setGroups] = useState<GroupItem[]>([]);
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [shareLinks, setShareLinks] = useState<ShareLinkItem[]>([]);
  const [videoPasswords, setVideoPasswords] = useState<VideoPasswordItem[]>([]);
  const [revealedPwIds, setRevealedPwIds] = useState<Record<string, boolean>>({});
  const [apiKeys, setApiKeys] = useState<ApiKeyItem[]>([]);
  const [streamHealth, setStreamHealth] = useState<StreamHealthState>({ status: 'idle' });

  // Forms state
  const [newColTitle, setNewColTitle] = useState('');
  const [newColVisibility, setNewColVisibility] = useState<'private' | 'restricted' | 'public'>(
    'restricted',
  );
  const [editingColId, setEditingColId] = useState<string | null>(null);
  const [editColTitle, setEditColTitle] = useState('');
  const [editColDescription, setEditColDescription] = useState('');
  const [editColVisibility, setEditColVisibility] = useState<'private' | 'restricted' | 'public'>(
    'restricted',
  );
  const [editColGroupIds, setEditColGroupIds] = useState<string[]>([]);
  const [editColUserIds, setEditColUserIds] = useState<string[]>([]);
  const [savingCol, setSavingCol] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteGroupIds, setInviteGroupIds] = useState<string[]>([]);
  const [inviteSendEmail, setInviteSendEmail] = useState(true);
  const [lastInviteUrl, setLastInviteUrl] = useState<string | null>(null);
  const [newKeyName, setNewKeyName] = useState('');
  const [createdRawKey, setCreatedRawKey] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [shareColId, setShareColId] = useState<string | null>(null);
  const [latestRelease, setLatestRelease] = useState<{ version: string; url: string } | null>(null);
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false);

  // Settings form
  const [siteName, setSiteName] = useState(site.name);
  const [tagline, setTagline] = useState(site.tagline);
  const [defaultLocale, setDefaultLocale] = useState<'fr' | 'en'>(site.defaultLocale);
  const [legalPublisherName, setLegalPublisherName] = useState(site.legal.publisherName);
  const [legalContactEmail, setLegalContactEmail] = useState(site.legal.contactEmail);
  const [legalPublisherDetails, setLegalPublisherDetails] = useState(site.legal.publisherDetails);
  const [legalHostingProvider, setLegalHostingProvider] = useState(site.legal.hostingProvider);
  const [legalCustomNotice, setLegalCustomNotice] = useState(site.legal.customNotice);
  const [settingsSaved, setSettingsSaved] = useState(false);

  useEffect(() => {
    setSiteName(site.name);
    setTagline(site.tagline);
    setDefaultLocale(site.defaultLocale);
    setLegalPublisherName(site.legal.publisherName);
    setLegalContactEmail(site.legal.contactEmail);
    setLegalPublisherDetails(site.legal.publisherDetails);
    setLegalHostingProvider(site.legal.hostingProvider);
    setLegalCustomNotice(site.legal.customNotice);
  }, [site]);

  useEffect(() => {
    const vid = searchParams.get('video');
    if (vid) {
      setTab('videos');
      setEditingVideoId(vid);
    }
    if ((searchParams.get('q') || '').trim()) {
      setTab('videos');
    }
    const requestedTab = searchParams.get('tab');
    if (
      requestedTab === 'videos' ||
      requestedTab === 'collections' ||
      requestedTab === 'users' ||
      requestedTab === 'shares' ||
      requestedTab === 'keys' ||
      requestedTab === 'settings'
    ) {
      setTab(requestedTab);
    }
  }, [searchParams]);

  useEffect(() => {
    if (user?.role !== 'admin') return;
    let cancelled = false;
    type ReleasePayload = { version?: string; tag_name?: string; html_url?: string } | null;

    const parseRelease = (data: ReleasePayload) => {
      const raw = data?.version || data?.tag_name;
      if (!raw) return null;
      return {
        version: raw.replace(/^v/i, ''),
        url: data?.html_url || 'https://github.com/toorop/skali/releases/latest',
      };
    };

    const run = async () => {
      // Primary: static CORS JSON on skali.dppst.com (zero GitHub API rate limit behind VPN/NAT)
      try {
        const res = await fetch('https://skali.dppst.com/latest.json', {
          headers: { Accept: 'application/json' },
        });
        if (res.ok) {
          const parsed = parseRelease((await res.json()) as ReleasePayload);
          if (!cancelled && parsed) {
            setLatestRelease(parsed);
            return;
          }
        }
      } catch {
        // Fall through to GitHub REST API fallback
      }

      try {
        const res = await fetch('https://api.github.com/repos/toorop/skali/releases/latest', {
          headers: { Accept: 'application/vnd.github+json' },
        });
        if (res.ok) {
          const parsed = parseRelease((await res.json()) as ReleasePayload);
          if (!cancelled && parsed) {
            setLatestRelease(parsed);
          }
        }
      } catch {
        // Non-critical update check
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [user?.role]);

  const filteredVideos = useMemo(() => {
    const tokens = normalizeForFilter(adminQuery).split(/\s+/).filter(Boolean);
    return videos.filter((v) => {
      if (visibilityFilter === 'password') {
        if (!(v.visibility === 'private' && v.passwordProtected)) return false;
      } else if (visibilityFilter === 'private') {
        if (!(v.visibility === 'private' && !v.passwordProtected)) return false;
      } else if (visibilityFilter !== 'all' && v.visibility !== visibilityFilter) {
        return false;
      }
      if (tokens.length === 0) return true;
      const haystack = normalizeForFilter(
        `${v.title} ${v.description || ''} ${(v.tags ?? []).join(' ')} ${v.recordedAt || ''}`,
      );
      return tokens.every((tok) => haystack.includes(tok));
    });
  }, [videos, adminQuery, visibilityFilter]);

  const storageSummary = useMemo(() => {
    const totalBytes = videos.reduce((acc, v) => acc + (v.sizeBytes && v.sizeBytes > 0 ? v.sizeBytes : 0), 0);
    return estimateR2StorageCost(totalBytes);
  }, [videos]);

  const totalVideoPages = Math.max(1, Math.ceil(filteredVideos.length / videoPageSize));
  const clampedVideoPage = Math.min(videoPage, totalVideoPages);
  const paginatedVideos = useMemo(() => {
    const start = (clampedVideoPage - 1) * videoPageSize;
    return filteredVideos.slice(start, start + videoPageSize);
  }, [filteredVideos, clampedVideoPage, videoPageSize]);

  useEffect(() => {
    setVideoPage(1);
  }, [adminQuery, visibilityFilter, videoPageSize]);

  useEffect(() => {
    if (videoPage > totalVideoPages) {
      setVideoPage(totalVideoPages);
    }
  }, [videoPage, totalVideoPages]);

  const handleVideoPageSizeChange = (nextSize: number) => {
    setVideoPageSize(nextSize);
    try {
      window.localStorage.setItem(ADMIN_PAGE_SIZE_STORAGE_KEY, String(nextSize));
    } catch {
      // Ignore storage errors
    }
  };

  const setAdminParam = (key: 'video' | 'q', value: string | null) => {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    setSearchParams(next, { replace: key === 'q' });
  };

  const loadAll = useCallback(async () => {
    if (user?.role !== 'admin') return;
    const [vRes, cRes, gRes, uRes, sRes, pwRes, kRes] = await Promise.all([
      apiRequest<{ videos: VideoSummary[] }>('/api/admin/videos'),
      apiRequest<{ collections: CollectionItem[] }>('/api/admin/collections'),
      apiRequest<{ groups: GroupItem[] }>('/api/admin/groups'),
      apiRequest<{ users: AdminUserItem[] }>('/api/admin/users'),
      apiRequest<{ shareLinks: ShareLinkItem[] }>('/api/admin/share-links'),
      apiRequest<{ passwords: VideoPasswordItem[] }>('/api/admin/video-passwords').catch(() => ({
        passwords: [],
      })),
      apiRequest<{ apiKeys: ApiKeyItem[] }>('/api/admin/api-keys'),
    ]);
    setVideos(vRes.videos);
    setCollections(cRes.collections);
    setGroups(gRes.groups);
    setUsers(uRes.users);
    setShareLinks(sRes.shareLinks);
    setVideoPasswords(pwRes.passwords);
    setApiKeys(kRes.apiKeys);
  }, [user]);

  const checkStreamHealth = useCallback(async () => {
    if (user?.role !== 'admin') return;
    setStreamHealth({ status: 'checking' });
    try {
      const target = await apiRequest<{
        status: 'ready' | 'no_videos';
        videoTitle: string | null;
        probeUrl: string | null;
      }>('/api/admin/stream-health');
      if (target.status !== 'ready' || !target.probeUrl) {
        setStreamHealth({ status: 'no_videos' });
        return;
      }
      const res = await fetch(target.probeUrl, {
        headers: { Range: 'bytes=0-63' },
        cache: 'no-store',
      });
      const ct = res.headers.get('content-type') || '';
      const buf = new Uint8Array(await res.arrayBuffer());
      if (res.status !== 200 && res.status !== 206) {
        setStreamHealth({
          status: 'restricted',
          httpStatus: res.status,
          contentType: ct || 'unknown',
          detail: `HTTP ${res.status}`,
        });
        return;
      }
      if (!isBinaryVideoProbeSample(buf, ct)) {
        const snippet = new TextDecoder().decode(buf.slice(0, 64)).replace(/\s+/g, ' ').trim();
        setStreamHealth({
          status: 'restricted',
          httpStatus: res.status,
          contentType: ct || 'unknown',
          detail: snippet || ct || 'non-binary response',
        });
        return;
      }
      setStreamHealth({ status: 'healthy', videoTitle: target.videoTitle });
    } catch (err) {
      setStreamHealth({
        status: 'error',
        detail: err instanceof Error ? err.message : 'Network error',
      });
    }
  }, [user?.role]);

  useEffect(() => {
    void loadAll();
    void checkStreamHealth();
  }, [loadAll, checkStreamHealth]);

  const copyText = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  if (user?.role !== 'admin') {
    return (
      <main className="mx-auto max-w-md px-4 py-20 text-center">
        <p className="text-sm text-[var(--muted)]">{t('video.accessDeniedHint')}</p>
        <Link
          to="/login"
          className="mt-4 inline-block rounded-md bg-[var(--accent)] px-4 py-2 text-xs font-medium text-[var(--accent-fg)]"
        >
          {t('nav.login')}
        </Link>
      </main>
    );
  }

  const draftsCount = videos.filter((v) => v.visibility === 'draft').length;

  const createCollection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newColTitle.trim()) return;
    const titleTrimmed = newColTitle.trim();
    const res = await apiRequest<{ collection?: { id: string } }>('/api/admin/collections', {
      method: 'POST',
      body: JSON.stringify({ title: titleTrimmed, visibility: newColVisibility }),
    });
    if (res.collection?.id) {
      try {
        const blob = await generateCollectionOgCardBlob(titleTrimmed, 'Collection', null, site.name);
        if (blob) {
          const form = new FormData();
          form.append('file', blob, 'og.jpg');
          await apiRequest(`/api/admin/collections/${res.collection.id}/og-card`, {
            method: 'POST',
            body: form,
          });
        }
      } catch {
        // Best-effort collection OG generation
      }
    }
    setNewColTitle('');
    await loadAll();
  };

  const startEditCollection = (c: CollectionItem) => {
    setEditingColId(c.id);
    setEditColTitle(c.title);
    setEditColDescription(c.description || '');
    setEditColVisibility(c.visibility);
    setEditColGroupIds(c.groupIds ?? []);
    setEditColUserIds(c.userIds ?? []);
  };

  const saveEditCollection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingColId || !editColTitle.trim()) return;
    setSavingCol(true);
    try {
      const trimmedTitle = editColTitle.trim();
      await apiRequest(`/api/admin/collections/${editingColId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: trimmedTitle,
          description: editColDescription.trim(),
          visibility: editColVisibility,
          groupIds: editColVisibility === 'restricted' ? editColGroupIds : [],
          userIds: editColVisibility === 'restricted' ? editColUserIds : [],
        }),
      });

      // Regenerate dedicated Collection OG card using its first video thumbnail if available
      const colObj = collections.find((c) => c.id === editingColId);
      const colVideoIds = colObj?.videoIds ?? [];
      const coverVideo = colVideoIds
        .map((vid) => videos.find((v) => v.id === vid))
        .find((v) => Boolean(v?.thumbnailUrl));
      const count = colVideoIds.length;
      const badgeLabel =
        count > 1 ? `Collection · ${count} vidéos` : count === 1 ? 'Collection · 1 vidéo' : 'Collection';
      try {
        const blob = await generateCollectionOgCardBlob(
          trimmedTitle,
          badgeLabel,
          coverVideo?.thumbnailUrl ?? null,
          site.name,
        );
        if (blob) {
          const form = new FormData();
          form.append('file', blob, 'og.jpg');
          await apiRequest(`/api/admin/collections/${editingColId}/og-card`, {
            method: 'POST',
            body: form,
          });
        }
      } catch {
        // Best-effort collection OG refresh
      }

      setEditingColId(null);
      await loadAll();
    } finally {
      setSavingCol(false);
    }
  };

  const createGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGroupName.trim()) return;
    await apiRequest('/api/admin/groups', {
      method: 'POST',
      body: JSON.stringify({ name: newGroupName.trim() }),
    });
    setNewGroupName('');
    await loadAll();
  };

  const inviteUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail.trim() || !inviteName.trim()) return;
    const res = await apiRequest<{ inviteUrl: string }>('/api/admin/users', {
      method: 'POST',
      body: JSON.stringify({
        email: inviteEmail.trim(),
        displayName: inviteName.trim(),
        groupIds: inviteGroupIds,
        sendEmail: inviteSendEmail,
        locale,
      }),
    });
    setLastInviteUrl(res.inviteUrl);
    setInviteEmail('');
    setInviteName('');
    setInviteGroupIds([]);
    await loadAll();
  };

  const copyFreshInvite = async (userId: string) => {
    const res = await apiRequest<{ inviteUrl: string }>(`/api/admin/users/${userId}/invite-link`, {
      method: 'POST',
    });
    await copyText(`inv-${userId}`, res.inviteUrl);
  };

  const createKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKeyName.trim()) return;
    const res = await apiRequest<{ apiKey: { rawKey: string } }>('/api/admin/api-keys', {
      method: 'POST',
      body: JSON.stringify({ name: newKeyName.trim() }),
    });
    setCreatedRawKey(res.apiKey.rawKey);
    setNewKeyName('');
    await loadAll();
  };

  const saveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = siteName.trim();
    const trimmedTagline = tagline.trim().slice(0, 80);
    await apiRequest('/api/admin/settings', {
      method: 'PUT',
      body: JSON.stringify({
        siteName: trimmedName,
        tagline: trimmedTagline,
        defaultLocale,
        legal: {
          publisherName: legalPublisherName.trim(),
          contactEmail: legalContactEmail.trim(),
          publisherDetails: legalPublisherDetails.trim(),
          hostingProvider: legalHostingProvider.trim(),
          customNotice: legalCustomNotice.trim(),
        },
      }),
    });
    try {
      const blob = await generateSiteOgCardBlob(trimmedName, trimmedTagline);
      if (blob) {
        const form = new FormData();
        form.append('file', blob, 'og-default.jpg');
        await apiRequest('/api/admin/site-og-card', {
          method: 'POST',
          body: form,
        });
      }
    } catch {
      // Best-effort site OG card update
    }
    await refreshAuth();
    setSettingsSaved(true);
    setTimeout(() => setSettingsSaved(false), 2000);
  };

  const tabs: Array<{ id: AdminTab; label: string; icon: React.ReactNode; badge?: number }> = [
    {
      id: 'videos',
      label: t('admin.tabVideos'),
      icon: <Film className="h-3.5 w-3.5" />,
      badge: draftsCount > 0 ? draftsCount : undefined,
    },
    { id: 'collections', label: t('admin.tabCollections'), icon: <Folder className="h-3.5 w-3.5" /> },
    { id: 'users', label: t('admin.tabUsers'), icon: <Users className="h-3.5 w-3.5" /> },
    { id: 'shares', label: t('admin.tabShares'), icon: <Link2 className="h-3.5 w-3.5" /> },
    { id: 'keys', label: t('admin.tabKeys'), icon: <KeyRound className="h-3.5 w-3.5" /> },
    { id: 'settings', label: t('admin.tabSettings'), icon: <Settings className="h-3.5 w-3.5" /> },
  ];

  const hasWebUpdate = Boolean(
    latestRelease && system?.webVersion && isVersionNewer(latestRelease.version, system.webVersion),
  );
  const hasDesktopUpdate = Boolean(
    latestRelease &&
      system?.lastDesktopVersion &&
      isVersionNewer(latestRelease.version, system.lastDesktopVersion),
  );

  return (
    <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-baseline gap-2.5">
          <h1 className="text-xl font-semibold">{t('admin.title')}</h1>
          {system?.webVersion && (
            <span className="font-mono text-[11px] text-[var(--muted)]">v{system.webVersion}</span>
          )}
        </div>
        <a
          href={buildWebBugReportUrl(
            system?.webVersion || 'unknown',
            system?.lastDesktopVersion || null,
          )}
          target="_blank"
          rel="noopener"
          className="inline-flex items-center gap-1.5 rounded-md border bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--fg)]"
        >
          <Bug className="h-3.5 w-3.5" />
          <span>{t('admin.reportBug')}</span>
        </a>
      </div>

      {!updateBannerDismissed && latestRelease && (hasWebUpdate || hasDesktopUpdate) && (
        <div className="mb-5 flex flex-wrap items-start justify-between gap-3 rounded-lg border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-200">
          <div className="flex items-start gap-2.5">
            <ArrowUpCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
            <div className="space-y-1">
              {hasWebUpdate && system?.webVersion && (
                <p>
                  {t('admin.updateWebBanner')
                    .replace('{latest}', latestRelease.version)
                    .replace('{current}', system.webVersion)}
                </p>
              )}
              {hasDesktopUpdate && system?.lastDesktopVersion && (
                <p>
                  {t('admin.updateDesktopBanner')
                    .replace('{latest}', latestRelease.version)
                    .replace('{current}', system.lastDesktopVersion)}
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <a
              href={latestRelease.url}
              target="_blank"
              rel="noopener"
              className="rounded-md border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 font-medium transition hover:bg-amber-500/25"
            >
              {t('admin.updateDownload')}
            </a>
            <button
              type="button"
              onClick={() => setUpdateBannerDismissed(true)}
              aria-label={t('common.close')}
              className="rounded p-1 opacity-70 transition hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="mb-6 flex flex-wrap gap-1.5 border-b pb-3">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
              tab === item.id
                ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                : 'text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--fg)]'
            }`}
          >
            {item.icon}
            <span>{item.label}</span>
            {item.badge !== undefined && (
              <span
                className={`ml-1 rounded-full px-1.5 text-[10px] font-semibold ${
                  tab === item.id
                    ? 'bg-amber-500/25 text-amber-800 dark:text-amber-700'
                    : 'bg-amber-500/20 text-amber-600 dark:text-amber-300'
                }`}
              >
                {item.badge}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Stream restriction alert (Cloudflare CDN HTML interception) */}
      {streamHealth.status === 'restricted' && (
        <div className="mb-5 flex flex-wrap items-start justify-between gap-3 rounded-lg border border-red-500/45 bg-red-500/10 px-4 py-3 text-xs">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
            <div className="space-y-1">
              <p className="font-semibold text-red-300">{t('admin.streamRestrictedTitle')}</p>
              <p className="text-[var(--muted)]">
                {t('admin.streamRestrictedBody')
                  .replace('{status}', String(streamHealth.httpStatus))
                  .replace('{contentType}', streamHealth.contentType)}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <a
              href="https://skali.dppst.com/docs/cloudflare-terms/"
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-md bg-red-500/20 px-3 py-1.5 font-medium text-red-200 transition hover:bg-red-500/30"
            >
              {t('admin.streamRestrictedGuide')}
            </a>
            <button
              type="button"
              onClick={() => void checkStreamHealth()}
              className="rounded-md border px-2.5 py-1.5 text-[var(--fg)] transition hover:bg-[var(--surface-hover)]"
            >
              {t('admin.streamRetest')}
            </button>
          </div>
        </div>
      )}

      {/* TAB: VIDEOS */}
      {tab === 'videos' && (
        <div className="space-y-5">
          {editingVideoId && (
            <VideoEditorPanel
              videoId={editingVideoId}
              collections={collections}
              groups={groups}
              users={users}
              onClose={() => {
                setEditingVideoId(null);
                setAdminParam('video', null);
              }}
              onSaved={() => {
                void loadAll();
                void refreshAuth();
              }}
              onDeleted={() => {
                setEditingVideoId(null);
                setAdminParam('video', null);
                void loadAll();
                void refreshAuth();
              }}
            />
          )}

          {/* Cloudflare R2 storage & estimated monthly cost (D1 sum) */}
          <div className="rounded-lg border bg-[var(--surface)] px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border bg-[var(--bg)] text-[var(--muted)]">
                  <HardDrive className="h-4 w-4" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-[var(--fg)]">
                      {t('admin.storageTitle')}
                    </span>
                    <span className="text-xs font-semibold tabular-nums text-[var(--fg)]">
                      {formatStorageSize(storageSummary.totalBytes, locale)}
                    </span>
                    <span className="text-[11px] text-[var(--muted)]">
                      ·{' '}
                      {videos.length === 1
                        ? t('admin.storageVideoCountOne')
                        : t('admin.storageVideoCountMany').replace('{count}', String(videos.length))}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-[var(--muted)]">
                    {t('admin.storageDisclaimer')}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2.5">
                {streamHealth.status === 'healthy' && (
                  <button
                    type="button"
                    onClick={() => void checkStreamHealth()}
                    title={t('admin.streamHealthyTip')}
                    className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 transition hover:bg-emerald-500/20 dark:text-emerald-300"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>{t('admin.streamHealthyBadge')}</span>
                  </button>
                )}
                {streamHealth.status === 'checking' && (
                  <span className="inline-flex items-center gap-1 rounded-full border bg-[var(--bg)] px-2.5 py-0.5 text-[11px] text-[var(--muted)]">
                    <RefreshCw className="h-3 w-3 animate-spin" />
                    <span>{t('admin.streamChecking')}</span>
                  </span>
                )}
                {streamHealth.status === 'error' && (
                  <button
                    type="button"
                    onClick={() => void checkStreamHealth()}
                    className="inline-flex items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/10 px-2.5 py-0.5 text-[11px] text-amber-400 hover:bg-amber-500/20"
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>{t('admin.streamRetest')}</span>
                  </button>
                )}
                {storageSummary.monthlyUsd === 0 ? (
                  <span className="rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                    {t('admin.storageFreeTierBadge')}
                  </span>
                ) : (
                  <div className="text-right">
                    <div className="text-[10px] uppercase tracking-wider text-[var(--muted)]">
                      {t('admin.storageEstimatedCost')}
                    </div>
                    <div className="text-sm font-semibold tabular-nums text-[var(--fg)]">
                      ~{formatUsdMonthly(storageSummary.monthlyUsd, locale)}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg)]">
              <div
                style={{ width: `${Math.max(storageSummary.totalBytes > 0 ? 1 : 0, storageSummary.freeTierUsedPct)}%` }}
                className={`h-full rounded-full transition-all ${
                  storageSummary.billableGb > 0
                    ? 'bg-amber-500'
                    : storageSummary.freeTierUsedPct >= 80
                      ? 'bg-amber-400'
                      : 'bg-emerald-500'
                }`}
              />
            </div>
          </div>

          {/* Quick visibility filters + mobile search + active search count */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'all', label: t('admin.filterAll'), count: videos.length },
                  {
                    id: 'draft',
                    label: t('visibility.draft'),
                    count: videos.filter((v) => v.visibility === 'draft').length,
                  },
                  {
                    id: 'public',
                    label: t('visibility.public'),
                    count: videos.filter((v) => v.visibility === 'public').length,
                  },
                  {
                    id: 'restricted',
                    label: t('visibility.restricted'),
                    count: videos.filter((v) => v.visibility === 'restricted').length,
                  },
                  {
                    id: 'password',
                    label: t('visibility.password'),
                    count: videos.filter((v) => v.visibility === 'private' && v.passwordProtected)
                      .length,
                  },
                  {
                    id: 'private',
                    label: t('visibility.private'),
                    count: videos.filter((v) => v.visibility === 'private' && !v.passwordProtected)
                      .length,
                  },
                ] as Array<{ id: VisibilityFilter; label: string; count: number }>
              ).map((pill) => {
                const active = visibilityFilter === pill.id;
                return (
                  <button
                    key={pill.id}
                    type="button"
                    onClick={() => setVisibilityFilter(pill.id)}
                    className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent)] font-medium text-[var(--accent-fg)]'
                        : 'bg-[var(--surface)] text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--fg)]'
                    }`}
                  >
                    <span>{pill.label}</span>
                    <span className="tabular-nums opacity-75">{pill.count}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2">
              <div className="relative md:hidden">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
                <input
                  type="text"
                  value={searchParams.get('q') || ''}
                  onChange={(e) => setAdminParam('q', e.target.value || null)}
                  placeholder={t('admin.searchPlaceholder')}
                  className="w-52 rounded-md border bg-[var(--surface)] py-1 pr-7 pl-8 text-xs text-[var(--fg)] placeholder:text-[var(--muted)]"
                />
                {adminQuery && (
                  <button
                    type="button"
                    onClick={() => setAdminParam('q', null)}
                    aria-label={t('common.close')}
                    className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-[var(--muted)] hover:text-[var(--fg)]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>

              {(adminQuery || visibilityFilter !== 'all') && (
                <div className="flex items-center gap-2 text-xs text-[var(--muted)]">
                  <span className="tabular-nums">
                    {filteredVideos.length} / {videos.length}
                  </span>
                  {adminQuery && (
                    <button
                      type="button"
                      onClick={() => setAdminParam('q', null)}
                      className="flex items-center gap-1 rounded border bg-[var(--surface)] px-2 py-0.5 text-[11px] hover:bg-[var(--surface-hover)] hover:text-[var(--fg)]"
                    >
                      <span>« {adminQuery} »</span>
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="overflow-x-auto rounded-lg border bg-[var(--surface)]">
            <table className="w-full text-left text-xs">
              <thead className="border-b text-[var(--muted)]">
                <tr>
                  <th className="px-4 py-3 font-medium">{t('admin.titleField')}</th>
                  <th className="px-4 py-3 font-medium">{t('admin.visibilityField')}</th>
                  <th className="px-4 py-3 font-medium">{t('admin.viewsCol')}</th>
                  <th className="px-4 py-3 font-medium">{t('admin.durationCol')}</th>
                  <th className="px-4 py-3 font-medium">{t('admin.sizeCol')}</th>
                  <th className="px-4 py-3 font-medium">{t('admin.dateCol')}</th>
                  <th className="px-4 py-3 text-right font-medium" />
                </tr>
              </thead>
              <tbody className="divide-y">
                {paginatedVideos.map((v) => {
                  const isEditing = editingVideoId === v.id;
                  const statusLabel = t(`admin.uploadStatus.${v.uploadStatus}`);
                  return (
                    <tr
                      key={v.id}
                      className={
                        isEditing
                          ? 'bg-[var(--surface-hover)]/70'
                          : 'hover:bg-[var(--surface-hover)]/50'
                      }
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <div className="h-10 w-16 shrink-0 overflow-hidden rounded bg-[var(--bg)]">
                            {v.thumbnailUrl && (
                              <img
                                src={v.thumbnailUrl}
                                alt=""
                                loading="lazy"
                                decoding="async"
                                className="h-full w-full object-cover"
                              />
                            )}
                          </div>
                          <div>
                            <div className="font-medium text-[var(--fg)]">{v.title}</div>
                            <div className="text-[11px] text-[var(--muted)]">
                              {statusLabel} · {v.height}p
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] ${
                            v.visibility === 'draft'
                              ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                              : v.visibility === 'private' && v.passwordProtected
                                ? 'border-indigo-500/40 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300'
                                : ''
                          }`}
                        >
                          {v.visibility === 'private' && v.passwordProtected && (
                            <Lock className="h-3 w-3" />
                          )}
                          <span>
                            {v.visibility === 'private' && v.passwordProtected
                              ? t('visibility.password')
                              : t(`visibility.${v.visibility}`)}
                          </span>
                        </span>
                      </td>
                      <td className="px-4 py-3 tabular-nums text-[var(--muted)]">
                        {new Intl.NumberFormat(locale === 'fr' ? 'fr-FR' : 'en-US').format(
                          v.viewsCount ?? 0,
                        )}
                      </td>
                      <td className="px-4 py-3 tabular-nums text-[var(--muted)]">
                        {formatDuration(v.durationSec)}
                      </td>
                      <td className="px-4 py-3 tabular-nums text-[var(--muted)]">
                        {v.sizeBytes && v.sizeBytes > 0 ? formatStorageSize(v.sizeBytes, locale) : '—'}
                      </td>
                      <td className="px-4 py-3 text-[var(--muted)]">
                        {formatDate(v.recordedAt || v.createdAt, locale)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {isEditing ? (
                          <span className="inline-block rounded-md border bg-[var(--bg)] px-2.5 py-1 text-xs font-medium text-[var(--muted)]">
                            {t('admin.editing')}
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingVideoId(v.id);
                              setAdminParam('video', v.id);
                            }}
                            className="rounded-md border px-2.5 py-1 text-xs hover:bg-[var(--surface-hover)]"
                          >
                            {t('common.edit')}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {filteredVideos.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-[var(--muted)]">
                      {t('common.noResults')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>

            {filteredVideos.length > 0 && (
              <div className="flex flex-wrap items-center justify-end gap-4 border-t px-4 py-2.5 text-xs text-[var(--muted)]">
                <label className="flex items-center gap-2">
                  <span>{t('admin.rowsPerPage')}</span>
                  <select
                    value={videoPageSize}
                    onChange={(e) => handleVideoPageSizeChange(Number.parseInt(e.target.value, 10))}
                    className="rounded border bg-[var(--bg)] px-2 py-1 text-xs text-[var(--fg)]"
                  >
                    {ADMIN_PAGE_SIZE_OPTIONS.map((size) => (
                      <option key={size} value={size}>
                        {size}
                      </option>
                    ))}
                  </select>
                </label>

                <span className="tabular-nums">
                  {t('admin.paginationRange')
                    .replace('{start}', String((clampedVideoPage - 1) * videoPageSize + 1))
                    .replace(
                      '{end}',
                      String(Math.min(clampedVideoPage * videoPageSize, filteredVideos.length)),
                    )
                    .replace('{total}', String(filteredVideos.length))}
                </span>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setVideoPage(1)}
                    disabled={clampedVideoPage <= 1}
                    title={t('admin.pageFirst')}
                    aria-label={t('admin.pageFirst')}
                    className="rounded p-1.5 transition hover:bg-[var(--surface-hover)] hover:text-[var(--fg)] disabled:pointer-events-none disabled:opacity-35"
                  >
                    <ChevronsLeft className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setVideoPage((p) => Math.max(1, p - 1))}
                    disabled={clampedVideoPage <= 1}
                    title={t('admin.pagePrev')}
                    aria-label={t('admin.pagePrev')}
                    className="rounded p-1.5 transition hover:bg-[var(--surface-hover)] hover:text-[var(--fg)] disabled:pointer-events-none disabled:opacity-35"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setVideoPage((p) => Math.min(totalVideoPages, p + 1))}
                    disabled={clampedVideoPage >= totalVideoPages}
                    title={t('admin.pageNext')}
                    aria-label={t('admin.pageNext')}
                    className="rounded p-1.5 transition hover:bg-[var(--surface-hover)] hover:text-[var(--fg)] disabled:pointer-events-none disabled:opacity-35"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setVideoPage(totalVideoPages)}
                    disabled={clampedVideoPage >= totalVideoPages}
                    title={t('admin.pageLast')}
                    aria-label={t('admin.pageLast')}
                    className="rounded p-1.5 transition hover:bg-[var(--surface-hover)] hover:text-[var(--fg)] disabled:pointer-events-none disabled:opacity-35"
                  >
                    <ChevronsRight className="h-4 w-4" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB: COLLECTIONS */}
      {tab === 'collections' && (
        <div className="space-y-6">
          <form
            onSubmit={createCollection}
            className="flex flex-wrap items-end gap-3 rounded-lg border bg-[var(--surface)] p-4"
          >
            <div className="flex-1 min-w-[200px]">
              <label className="mb-1 block text-xs text-[var(--muted)]">
                {t('admin.newCollection')}
              </label>
              <input
                type="text"
                required
                value={newColTitle}
                onChange={(e) => setNewColTitle(e.target.value)}
                placeholder="Vacances 2025"
                className="w-full rounded-md border bg-[var(--bg)] px-3 py-1.5 text-sm"
              />
            </div>
            <select
              value={newColVisibility}
              onChange={(e) =>
                setNewColVisibility(e.target.value as 'private' | 'restricted' | 'public')
              }
              className="rounded-md border bg-[var(--bg)] px-3 py-1.5 text-sm"
            >
              <option value="private">{t('visibility.private')}</option>
              <option value="restricted">{t('visibility.restricted')}</option>
              <option value="public">{t('visibility.public')}</option>
            </select>
            <button
              type="submit"
              className="flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-fg)]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t('common.create')}</span>
            </button>
          </form>

          {editingColId && (
            <form
              onSubmit={saveEditCollection}
              className="space-y-4 rounded-lg border bg-[var(--surface)] p-5"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">{t('admin.editCollection')}</h2>
                <button
                  type="button"
                  onClick={() => setEditingColId(null)}
                  className="rounded p-1 text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--fg)]"
                  aria-label={t('common.close')}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs text-[var(--muted)]">
                    {t('admin.titleField')}
                  </label>
                  <input
                    type="text"
                    required
                    value={editColTitle}
                    onChange={(e) => setEditColTitle(e.target.value)}
                    className="w-full rounded-md border bg-[var(--bg)] px-3 py-1.5 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[var(--muted)]">
                    {t('admin.visibilityField')}
                  </label>
                  <select
                    value={editColVisibility}
                    onChange={(e) =>
                      setEditColVisibility(e.target.value as 'private' | 'restricted' | 'public')
                    }
                    className="w-full rounded-md border bg-[var(--bg)] px-3 py-1.5 text-sm"
                  >
                    <option value="private">{t('visibility.private')}</option>
                    <option value="restricted">{t('visibility.restricted')}</option>
                    <option value="public">{t('visibility.public')}</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs text-[var(--muted)]">
                  {t('admin.descriptionField')}
                </label>
                <textarea
                  rows={2}
                  value={editColDescription}
                  onChange={(e) => setEditColDescription(e.target.value)}
                  className="w-full rounded-md border bg-[var(--bg)] px-3 py-1.5 text-sm"
                />
              </div>

              {editColVisibility === 'restricted' && (groups.length > 0 || users.length > 0) && (
                <div className="space-y-2.5 rounded-md border bg-[var(--bg)] p-3">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                    {t('admin.restrictedAccess')}
                  </p>
                  {groups.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {groups.map((g) => {
                        const active = editColGroupIds.includes(g.id);
                        return (
                          <button
                            key={g.id}
                            type="button"
                            onClick={() =>
                              setEditColGroupIds((prev) =>
                                prev.includes(g.id)
                                  ? prev.filter((x) => x !== g.id)
                                  : [...prev, g.id],
                              )
                            }
                            className={`rounded border px-2 py-0.5 text-xs ${
                              active
                                ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                                : 'bg-[var(--surface)] text-[var(--muted)]'
                            }`}
                          >
                            {g.name}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {users.filter((u) => u.role !== 'admin').length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {users
                        .filter((u) => u.role !== 'admin')
                        .map((u) => {
                          const active = editColUserIds.includes(u.id);
                          return (
                            <button
                              key={u.id}
                              type="button"
                              onClick={() =>
                                setEditColUserIds((prev) =>
                                  prev.includes(u.id)
                                    ? prev.filter((x) => x !== u.id)
                                    : [...prev, u.id],
                                )
                              }
                              className={`rounded border px-2 py-0.5 text-xs ${
                                active
                                  ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                                  : 'bg-[var(--surface)] text-[var(--muted)]'
                              }`}
                            >
                              {u.displayName}
                            </button>
                          );
                        })}
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingColId(null)}
                  className="rounded-md border px-3 py-1.5 text-xs hover:bg-[var(--surface-hover)]"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={savingCol}
                  className="rounded-md bg-[var(--accent)] px-4 py-1.5 text-xs font-semibold text-[var(--accent-fg)] disabled:opacity-50"
                >
                  {savingCol ? t('common.loading') : t('common.save')}
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {collections.map((c) => {
              const isEditing = editingColId === c.id;
              return (
                <div
                  key={c.id}
                  className={`flex items-center justify-between gap-3 rounded-lg border p-4 ${
                    isEditing ? 'bg-[var(--surface-hover)]/70' : 'bg-[var(--surface)]'
                  }`}
                >
                  <div className="min-w-0">
                    <Link to={`/c/${c.slug}`} className="text-sm font-medium hover:underline">
                      {c.title}
                    </Link>
                    <p className="text-xs text-[var(--muted)]">
                      {t(`visibility.${c.visibility}`)} · {c.videoIds?.length ?? 0} vidéos
                    </p>
                    {c.description && (
                      <p className="mt-0.5 truncate text-[11px] text-[var(--muted)]">
                        {c.description}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {isEditing ? (
                      <span className="rounded-md border bg-[var(--bg)] px-2.5 py-1 text-xs font-medium text-[var(--muted)]">
                        {t('admin.editing')}
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => startEditCollection(c)}
                        className="rounded-md border px-2.5 py-1 text-xs hover:bg-[var(--surface-hover)]"
                      >
                        {t('common.edit')}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShareColId(c.id)}
                      className="rounded-md border px-2.5 py-1 text-xs hover:bg-[var(--surface-hover)]"
                    >
                      {t('video.share')}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        if (editingColId === c.id) setEditingColId(null);
                        await apiRequest(`/api/admin/collections/${c.id}`, { method: 'DELETE' });
                        await loadAll();
                      }}
                      className="rounded p-1.5 text-[var(--muted)] hover:text-red-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {shareColId && (
            <ShareDialog
              targetType="collection"
              targetId={shareColId}
              onClose={() => {
                setShareColId(null);
                void loadAll();
              }}
            />
          )}
        </div>
      )}

      {/* TAB: USERS & GROUPS */}
      {tab === 'users' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          {/* Groups */}
          <div className="space-y-4 rounded-lg border bg-[var(--surface)] p-4">
            <h2 className="text-sm font-semibold">{t('admin.groups')}</h2>
            <form onSubmit={createGroup} className="flex gap-2">
              <input
                type="text"
                required
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                placeholder={t('admin.newGroup')}
                className="flex-1 rounded-md border bg-[var(--bg)] px-2.5 py-1.5 text-xs"
              />
              <button
                type="submit"
                className="rounded-md bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-[var(--accent-fg)]"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </form>
            <div className="space-y-2">
              {groups.map((g) => (
                <div
                  key={g.id}
                  className="flex items-center justify-between rounded-md border bg-[var(--bg)] px-3 py-2 text-xs"
                >
                  <div>
                    <div className="font-medium">{g.name}</div>
                    <div className="text-[11px] text-[var(--muted)]">
                      {g.memberUserIds.length} membre(s)
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      await apiRequest(`/api/admin/groups/${g.id}`, { method: 'DELETE' });
                      await loadAll();
                    }}
                    className="text-[var(--muted)] hover:text-red-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Users & Invitations */}
          <div className="space-y-4 lg:col-span-2">
            <form
              onSubmit={inviteUser}
              className="space-y-3 rounded-lg border bg-[var(--surface)] p-4"
            >
              <h2 className="text-sm font-semibold">{t('admin.inviteUser')}</h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <input
                  type="email"
                  required
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="proche@exemple.fr"
                  className="rounded-md border bg-[var(--bg)] px-3 py-1.5 text-sm"
                />
                <input
                  type="text"
                  required
                  value={inviteName}
                  onChange={(e) => setInviteName(e.target.value)}
                  placeholder={t('admin.displayName')}
                  className="rounded-md border bg-[var(--bg)] px-3 py-1.5 text-sm"
                />
              </div>

              {groups.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {groups.map((g) => {
                    const active = inviteGroupIds.includes(g.id);
                    return (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() =>
                          setInviteGroupIds((prev) =>
                            prev.includes(g.id) ? prev.filter((x) => x !== g.id) : [...prev, g.id],
                          )
                        }
                        className={`rounded border px-2 py-0.5 text-xs ${
                          active
                            ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                            : 'bg-[var(--bg)] text-[var(--muted)]'
                        }`}
                      >
                        {g.name}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-xs text-[var(--muted)]">
                  <input
                    type="checkbox"
                    checked={inviteSendEmail}
                    onChange={(e) => setInviteSendEmail(e.target.checked)}
                  />
                  <span>{t('admin.sendInviteEmail')}</span>
                </label>
                <button
                  type="submit"
                  className="rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-fg)]"
                >
                  {t('common.create')}
                </button>
              </div>

              {lastInviteUrl && (
                <div className="flex items-center gap-2 rounded-md border bg-[var(--bg)] p-2 text-xs">
                  <input readOnly value={lastInviteUrl} className="flex-1 bg-transparent font-mono" />
                  <button
                    type="button"
                    onClick={() => void copyText('last-inv', lastInviteUrl)}
                    className="flex items-center gap-1 rounded border px-2 py-1"
                  >
                    {copiedId === 'last-inv' ? (
                      <Check className="h-3 w-3" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    <span>{copiedId === 'last-inv' ? t('common.copied') : t('common.copy')}</span>
                  </button>
                </div>
              )}
            </form>

            <div className="space-y-2">
              {users.map((u) => (
                <div
                  key={u.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-[var(--surface)] px-4 py-3 text-xs"
                >
                  <div>
                    <div className="font-medium text-[var(--fg)]">
                      {u.displayName}{' '}
                      <span className="text-[var(--muted)]">({u.email})</span>
                      {u.role === 'admin' && (
                        <span className="ml-2 rounded border px-1.5 py-0.5 text-[10px]">Admin</span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void copyFreshInvite(u.id)}
                      className="flex items-center gap-1 rounded border px-2 py-1 hover:bg-[var(--surface-hover)]"
                    >
                      {copiedId === `inv-${u.id}` ? (
                        <Check className="h-3 w-3" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      <span>
                        {copiedId === `inv-${u.id}`
                          ? t('common.copied')
                          : t('admin.copyInviteLink')}
                      </span>
                    </button>
                    {u.role !== 'admin' && (
                      <button
                        type="button"
                        onClick={async () => {
                          await apiRequest(`/api/admin/users/${u.id}`, { method: 'DELETE' });
                          await loadAll();
                        }}
                        className="rounded p-1 text-[var(--muted)] hover:text-red-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB: SHARE LINKS & VIDEO PASSWORDS */}
      {tab === 'shares' && (() => {
        const now = Math.floor(Date.now() / 1000);
        const inactiveLinksCount = shareLinks.filter(
          (l) => l.revokedAt !== null || (l.expiresAt !== null && l.expiresAt <= now),
        ).length;
        const inactivePasswordsCount = videoPasswords.filter(
          (p) => p.revokedAt !== null || (p.expiresAt !== null && p.expiresAt <= now),
        ).length;

        return (
          <div className="space-y-8">
            {/* Section 1: Secret share links */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Link2 className="h-4 w-4 text-[var(--accent)]" />
                  <h2 className="text-sm font-semibold">
                    {t('admin.secretLinksHeading')} ({shareLinks.length})
                  </h2>
                </div>
                {inactiveLinksCount > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      if (!window.confirm(t('admin.purgeInactiveLinksConfirm'))) return;
                      await apiRequest('/api/admin/share-links/inactive', { method: 'DELETE' });
                      await loadAll();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md border border-red-500/35 px-2.5 py-1 text-xs text-red-400 transition hover:bg-red-500/10"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>
                      {t('admin.purgeInactive')} ({inactiveLinksCount})
                    </span>
                  </button>
                )}
              </div>

              <div className="space-y-2">
                {shareLinks.map((l) => {
                  const isRevoked = l.revokedAt !== null;
                  const isExpired = !isRevoked && l.expiresAt !== null && l.expiresAt <= now;
                  const isActive = !isRevoked && !isExpired;
                  return (
                    <div
                      key={l.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-[var(--surface)] px-4 py-3 text-xs"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          {l.targetPath ? (
                            <Link
                              to={l.targetPath}
                              className="font-medium text-[var(--fg)] hover:underline"
                            >
                              {l.targetTitle || `${l.targetType} / ${l.targetId}`}
                            </Link>
                          ) : (
                            <span className="font-medium">
                              {l.targetTitle || `${l.targetType} / ${l.targetId}`}
                            </span>
                          )}
                          {l.label && (
                            <span className="rounded bg-[var(--bg)] px-1.5 py-0.5 text-[11px] text-[var(--muted)]">
                              {l.label}
                            </span>
                          )}
                          {isRevoked ? (
                            <span className="rounded border border-red-500/35 bg-red-500/10 px-1.5 py-0.5 text-[10px] text-red-400">
                              {t('admin.revoked')}
                            </span>
                          ) : isExpired ? (
                            <span className="rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-400">
                              {t('admin.expired')}
                            </span>
                          ) : (
                            <span className="rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-400">
                              {t('admin.active')}
                            </span>
                          )}
                        </div>
                        <div className="truncate font-mono text-[11px] text-[var(--muted)]">
                          {l.url}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[var(--muted)]">
                          <span className="tabular-nums">{formatViews(l.viewsCount, locale)}</span>
                          <span>
                            {t('admin.createdOn')} {formatDate(l.createdAt, locale)}
                          </span>
                          {l.expiresAt && (
                            <span>
                              {t('admin.expiresOn')} {formatDate(l.expiresAt, locale)}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {isActive && (
                          <>
                            <button
                              type="button"
                              onClick={() => void copyText(`sh-${l.id}`, l.url)}
                              className="rounded border px-2 py-1 hover:bg-[var(--surface-hover)]"
                            >
                              {copiedId === `sh-${l.id}` ? t('common.copied') : t('common.copy')}
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await apiRequest(`/api/admin/share-links/${l.id}`, {
                                  method: 'DELETE',
                                });
                                await loadAll();
                              }}
                              className="rounded border border-amber-500/35 px-2 py-1 text-amber-400 hover:bg-amber-500/10"
                            >
                              {t('admin.revoke')}
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={async () => {
                            if (!window.confirm(t('common.confirmDelete'))) return;
                            await apiRequest(`/api/admin/share-links/${l.id}?permanent=1`, {
                              method: 'DELETE',
                            });
                            await loadAll();
                          }}
                          title={t('common.delete')}
                          className="rounded border border-red-500/30 p-1 text-red-400 hover:bg-red-500/10"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
                {shareLinks.length === 0 && (
                  <p className="text-xs text-[var(--muted)]">{t('common.noResults')}</p>
                )}
              </div>
            </section>

            {/* Section 2: Video passwords (festivals / screeners / clients) */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Lock className="h-4 w-4 text-indigo-400" />
                  <h2 className="text-sm font-semibold">
                    {t('admin.videoPasswordsHeading')} ({videoPasswords.length})
                  </h2>
                </div>
                {inactivePasswordsCount > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      if (!window.confirm(t('admin.purgeInactivePasswordsConfirm'))) return;
                      await apiRequest('/api/admin/video-passwords/inactive', { method: 'DELETE' });
                      await loadAll();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md border border-red-500/35 px-2.5 py-1 text-xs text-red-400 transition hover:bg-red-500/10"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>
                      {t('admin.purgeInactive')} ({inactivePasswordsCount})
                    </span>
                  </button>
                )}
              </div>

              <div className="space-y-2">
                {videoPasswords.map((pw) => {
                  const isRevoked = pw.revokedAt !== null;
                  const isExpired = !isRevoked && pw.expiresAt !== null && pw.expiresAt <= now;
                  const isActive = !isRevoked && !isExpired;
                  const revealed = Boolean(revealedPwIds[pw.id]);
                  return (
                    <div
                      key={pw.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-[var(--surface)] px-4 py-3 text-xs"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            to={`/v/${pw.videoId}`}
                            className="font-medium text-[var(--fg)] hover:underline"
                          >
                            {pw.videoTitle || pw.videoId}
                          </Link>
                          <span className="rounded bg-[var(--bg)] px-1.5 py-0.5 text-[11px] text-[var(--muted)]">
                            {pw.label || t('admin.passwordNoLabel')}
                          </span>
                          {isRevoked ? (
                            <span className="rounded border border-red-500/35 bg-red-500/10 px-1.5 py-0.5 text-[10px] text-red-400">
                              {t('admin.revoked')}
                            </span>
                          ) : isExpired ? (
                            <span className="rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-400">
                              {t('admin.expired')}
                            </span>
                          ) : (
                            <span className="rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-400">
                              {t('admin.active')}
                            </span>
                          )}
                          {!pw.passwordProtected && (
                            <span className="text-[10px] text-amber-400">
                              ({t('admin.passwordsInactiveShort')})
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[var(--muted)]">
                          {pw.password && (
                            <span className="inline-flex items-center gap-1 font-mono text-[var(--fg)]/90">
                              <span>{revealed ? pw.password : '••••••••'}</span>
                              <button
                                type="button"
                                onClick={() =>
                                  setRevealedPwIds((prev) => ({
                                    ...prev,
                                    [pw.id]: !prev[pw.id],
                                  }))
                                }
                                title={
                                  revealed ? t('admin.hidePassword') : t('admin.showPassword')
                                }
                                className="rounded p-0.5 text-[var(--muted)] hover:text-[var(--fg)]"
                              >
                                {revealed ? (
                                  <EyeOff className="h-3 w-3" />
                                ) : (
                                  <Eye className="h-3 w-3" />
                                )}
                              </button>
                            </span>
                          )}
                          <span className="tabular-nums">{formatViews(pw.viewsCount, locale)}</span>
                          {pw.lastUsedAt && (
                            <span>
                              {t('admin.lastUsedAt')} {formatDate(pw.lastUsedAt, locale)}
                            </span>
                          )}
                          {pw.expiresAt && (
                            <span>
                              {t('admin.expiresOn')} {formatDate(pw.expiresAt, locale)}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {isActive && pw.password && (
                          <button
                            type="button"
                            onClick={() => void copyText(`pw-${pw.id}`, pw.password!)}
                            className="rounded border px-2 py-1 hover:bg-[var(--surface-hover)]"
                          >
                            {copiedId === `pw-${pw.id}`
                              ? t('common.copied')
                              : t('admin.copyPassword')}
                          </button>
                        )}
                        {isActive && (
                          <button
                            type="button"
                            onClick={() => void copyText(`pwurl-${pw.id}`, pw.videoUrl)}
                            className="rounded border px-2 py-1 hover:bg-[var(--surface-hover)]"
                          >
                            {copiedId === `pwurl-${pw.id}`
                              ? t('common.copied')
                              : t('admin.copyLink')}
                          </button>
                        )}
                        {isActive && (
                          <button
                            type="button"
                            onClick={async () => {
                              await apiRequest(`/api/admin/video-passwords/${pw.id}`, {
                                method: 'DELETE',
                              });
                              await loadAll();
                            }}
                            className="rounded border border-amber-500/35 px-2 py-1 text-amber-400 hover:bg-amber-500/10"
                          >
                            {t('admin.revoke')}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={async () => {
                            if (!window.confirm(t('common.confirmDelete'))) return;
                            await apiRequest(`/api/admin/video-passwords/${pw.id}?permanent=1`, {
                              method: 'DELETE',
                            });
                            await loadAll();
                          }}
                          title={t('common.delete')}
                          className="rounded border border-red-500/30 p-1 text-red-400 hover:bg-red-500/10"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
                {videoPasswords.length === 0 && (
                  <p className="text-xs text-[var(--muted)]">{t('admin.passwordsEmptyList')}</p>
                )}
              </div>
            </section>
          </div>
        );
      })()}

      {/* TAB: API KEYS */}
      {tab === 'keys' && (
        <div className="space-y-4">
          <form
            onSubmit={createKey}
            className="flex flex-wrap items-end gap-3 rounded-lg border bg-[var(--surface)] p-4"
          >
            <div className="flex-1 min-w-[200px]">
              <label className="mb-1 block text-xs text-[var(--muted)]">
                {t('admin.newApiKey')}
              </label>
              <input
                type="text"
                required
                value={newKeyName}
                onChange={(e) => setNewKeyName(e.target.value)}
                placeholder="Desktop Linux"
                className="w-full rounded-md border bg-[var(--bg)] px-3 py-1.5 text-sm"
              />
            </div>
            <button
              type="submit"
              className="rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-fg)]"
            >
              {t('common.create')}
            </button>
          </form>

          {createdRawKey && (
            <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-xs">
              <p className="font-medium text-amber-200">{t('admin.apiKeyOnceNotice')}</p>
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={createdRawKey}
                  className="flex-1 rounded border bg-[var(--bg)] px-2.5 py-1.5 font-mono"
                />
                <button
                  type="button"
                  onClick={() => void copyText('new-key', createdRawKey)}
                  className="rounded border px-3 py-1.5"
                >
                  {copiedId === 'new-key' ? t('common.copied') : t('common.copy')}
                </button>
              </div>
            </div>
          )}

          <div className="space-y-2">
            {apiKeys.map((k) => (
              <div
                key={k.id}
                className="flex items-center justify-between rounded-lg border bg-[var(--surface)] px-4 py-3 text-xs"
              >
                <div>
                  <div className="font-medium">
                    {k.name}{' '}
                    <span className="font-mono text-[var(--muted)]">{k.keyPrefix}…</span>
                  </div>
                  <div className="text-[11px] text-[var(--muted)]">
                    {k.revokedAt ? t('admin.revoked') : formatDate(k.createdAt, locale)}
                  </div>
                </div>
                {!k.revokedAt && (
                  <button
                    type="button"
                    onClick={async () => {
                      await apiRequest(`/api/admin/api-keys/${k.id}`, { method: 'DELETE' });
                      await loadAll();
                    }}
                    className="rounded border border-red-500/30 px-2.5 py-1 text-red-400 hover:bg-red-500/10"
                  >
                    {t('admin.revoke')}
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB: SETTINGS */}
      {tab === 'settings' && (
        <form
          onSubmit={saveSettings}
          className="max-w-2xl space-y-6 rounded-lg border bg-[var(--surface)] p-5"
        >
          <div className="space-y-4">
            <div>
              <label className="mb-1 block text-xs text-[var(--muted)]">{t('admin.siteName')}</label>
              <input
                type="text"
                required
                value={siteName}
                onChange={(e) => setSiteName(e.target.value)}
                className="w-full rounded-md border bg-[var(--bg)] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between text-xs text-[var(--muted)]">
                <label>{t('admin.tagline')}</label>
                <span className="tabular-nums">{tagline.length}/80</span>
              </div>
              <input
                type="text"
                maxLength={80}
                value={tagline}
                onChange={(e) => setTagline(e.target.value)}
                placeholder={t('admin.taglinePlaceholder')}
                className="w-full rounded-md border bg-[var(--bg)] px-3 py-2 text-sm"
              />
              <p className="mt-1 text-[11px] text-[var(--muted)]">{t('admin.taglineHint')}</p>
            </div>
            <div>
              <label className="mb-1 block text-xs text-[var(--muted)]">
                {t('admin.defaultLocale')}
              </label>
              <select
                value={defaultLocale}
                onChange={(e) => setDefaultLocale(e.target.value as 'fr' | 'en')}
                className="rounded-md border bg-[var(--bg)] px-3 py-2 text-sm"
              >
                <option value="fr">Français</option>
                <option value="en">English</option>
              </select>
            </div>
          </div>

          <div className="space-y-4 border-t pt-5">
            <div>
              <h2 className="text-sm font-medium text-[var(--fg)]">
                {t('admin.legalSectionTitle')}
              </h2>
              <p className="mt-1 text-xs text-[var(--muted)]">{t('admin.legalSectionHint')}</p>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-[var(--muted)]">
                  {t('admin.legalPublisherName')}
                </label>
                <input
                  type="text"
                  maxLength={160}
                  value={legalPublisherName}
                  onChange={(e) => setLegalPublisherName(e.target.value)}
                  placeholder={t('admin.legalPublisherPlaceholder')}
                  className="w-full rounded-md border bg-[var(--bg)] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-[var(--muted)]">
                  {t('admin.legalContactEmail')}
                </label>
                <input
                  type="email"
                  maxLength={200}
                  value={legalContactEmail}
                  onChange={(e) => setLegalContactEmail(e.target.value)}
                  placeholder={t('admin.legalContactPlaceholder')}
                  className="w-full rounded-md border bg-[var(--bg)] px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs text-[var(--muted)]">
                {t('admin.legalPublisherDetails')}
              </label>
              <textarea
                rows={2}
                maxLength={1000}
                value={legalPublisherDetails}
                onChange={(e) => setLegalPublisherDetails(e.target.value)}
                placeholder={t('admin.legalPublisherDetailsPlaceholder')}
                className="w-full rounded-md border bg-[var(--bg)] px-3 py-2 text-sm"
              />
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between text-xs text-[var(--muted)]">
                <label>{t('admin.legalHostingProvider')}</label>
                <button
                  type="button"
                  onClick={() =>
                    setLegalHostingProvider(
                      'Cloudflare, Inc. — 101 Townsend St, San Francisco, CA 94107, USA (https://www.cloudflare.com)',
                    )
                  }
                  className="text-[11px] text-[var(--fg)]/80 underline underline-offset-2 hover:text-[var(--fg)]"
                >
                  {t('admin.legalFillCloudflare')}
                </button>
              </div>
              <textarea
                rows={2}
                maxLength={400}
                value={legalHostingProvider}
                onChange={(e) => setLegalHostingProvider(e.target.value)}
                placeholder={t('admin.legalHostingPlaceholder')}
                className="w-full rounded-md border bg-[var(--bg)] px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs text-[var(--muted)]">
                {t('admin.legalCustomNotice')}
              </label>
              <textarea
                rows={3}
                maxLength={2000}
                value={legalCustomNotice}
                onChange={(e) => setLegalCustomNotice(e.target.value)}
                placeholder={t('admin.legalCustomNoticePlaceholder')}
                className="w-full rounded-md border bg-[var(--bg)] px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="submit"
              className="rounded-md bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--accent-fg)]"
            >
              {t('common.save')}
            </button>
            {settingsSaved && (
              <span className="text-xs text-emerald-400">{t('common.saved')}</span>
            )}
          </div>
        </form>
      )}
    </main>
  );
}
