import { AlertTriangle, Check, ExternalLink, Share2, Trash2, Upload, X } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useI18n } from '../../i18n';
import { apiRequest } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { formatDuration, formatStorageSize, parseTimecode } from '../../lib/format';
import { generateCollectionOgCardBlob, generateOgCardBlob } from '../../lib/ogCanvas';
import type {
  AdminUserItem,
  CollectionItem,
  GroupItem,
  VideoDetail,
  Visibility,
} from '../../lib/types';
import { ShareDialog } from '../video/ShareDialog';
import { TagInput } from './TagInput';

interface VideoEditorPanelProps {
  videoId: string;
  collections: CollectionItem[];
  groups: GroupItem[];
  users: AdminUserItem[];
  onClose: () => void;
  onSaved: () => void;
  onDeleted: () => void;
}

export function VideoEditorPanel({
  videoId,
  collections,
  groups,
  users,
  onClose,
  onSaved,
  onDeleted,
}: VideoEditorPanelProps) {
  const { t, locale } = useI18n();
  const { site } = useAuth();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [showShare, setShowShare] = useState(false);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<Visibility>('draft');
  const [recordedAt, setRecordedAt] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [availableTags, setAvailableTags] = useState<string[]>([]);
  const [chaptersText, setChaptersText] = useState('');
  const [allowComments, setAllowComments] = useState(true);
  const [allowEmbed, setAllowEmbed] = useState(true);
  const [allowDownload, setAllowDownload] = useState(false);
  const [hasStandardDownload, setHasStandardDownload] = useState<boolean | undefined>(undefined);
  const [downloadSizeBytes, setDownloadSizeBytes] = useState<number | null>(null);
  const [deletingMp4, setDeletingMp4] = useState(false);
  const [mp4DeletedBytes, setMp4DeletedBytes] = useState<number | null>(null);
  const [selectedThumbnailKey, setSelectedThumbnailKey] = useState<string | null>(null);
  const [currentThumbUrl, setCurrentThumbUrl] = useState<string | null>(null);
  const [autoThumbnails, setAutoThumbnails] = useState<Array<{ key: string; url: string }>>([]);
  const [selectedCollections, setSelectedCollections] = useState<string[]>([]);
  const [allowedGroups, setAllowedGroups] = useState<string[]>([]);
  const [allowedUsers, setAllowedUsers] = useState<string[]>([]);
  const [uploadingThumb, setUploadingThumb] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all([
      apiRequest<{ video: VideoDetail }>(`/api/videos/${videoId}`),
      apiRequest<{
        userIds: string[];
        groupIds: string[];
        collectionIds: string[];
        tags: string[];
        chapters: Array<{ startSec: number; title: string }>;
      }>(`/api/admin/videos/${videoId}/access`),
      apiRequest<{ tags: Array<{ id: string; name: string; slug: string }> }>('/api/videos/tags').catch(
        () => ({ tags: [] }),
      ),
    ])
      .then(([vData, aData, allTagsData]) => {
        if (cancelled) return;
        const v = vData.video;
        setTitle(v.title);
        setDescription(v.description);
        setVisibility(v.visibility);
        setRecordedAt(v.recordedAt ? v.recordedAt.slice(0, 10) : '');
        setAllowComments(v.allowComments);
        setAllowEmbed(v.allowEmbed);
        setAllowDownload(Boolean(v.allowDownload));
        setHasStandardDownload(v.hasStandardDownload);
        setDownloadSizeBytes(
          typeof v.downloadSizeBytes === 'number' && v.downloadSizeBytes > 0
            ? v.downloadSizeBytes
            : null,
        );
        setMp4DeletedBytes(null);
        setSelectedThumbnailKey(v.selectedThumbnailKey ?? null);
        setCurrentThumbUrl(v.thumbnailUrl);
        setAutoThumbnails(v.autoThumbnails ?? []);
        setSelectedCollections(aData.collectionIds);
        setAllowedGroups(aData.groupIds);
        setAllowedUsers(aData.userIds);
        setTags(aData.tags);
        setAvailableTags(allTagsData.tags.map((tag) => tag.name));
        setChaptersText(
          aData.chapters.map((ch) => `${formatDuration(ch.startSec)} ${ch.title}`).join('\n'),
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [videoId]);

  const toggleId = (list: string[], id: string, setter: (v: string[]) => void) => {
    setter(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  };

  const refreshOgCard = async (thumbUrl: string | null, nextTitle: string) => {
    if (!thumbUrl) return;
    try {
      const blob = await generateOgCardBlob(thumbUrl, nextTitle, site.name);
      if (!blob) return;
      const form = new FormData();
      form.append('file', blob, 'og.jpg');
      await apiRequest(`/api/admin/videos/${videoId}/og-card`, {
        method: 'POST',
        body: form,
      });
    } catch {
      // Best-effort OG card update
    }
  };

  const handleDeleteMp4 = async () => {
    const sizeLabel = downloadSizeBytes ? formatStorageSize(downloadSizeBytes, locale) : '';
    const confirmMsg = sizeLabel
      ? t('admin.deleteMp4ConfirmWithSize').replace('{size}', sizeLabel)
      : t('admin.deleteMp4Confirm');
    if (!window.confirm(confirmMsg)) return;
    setDeletingMp4(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        freedBytes: number;
        sizeBytes: number;
        allowDownload: boolean;
      }>(`/api/admin/videos/${videoId}/download`, { method: 'DELETE' });
      setHasStandardDownload(false);
      setDownloadSizeBytes(null);
      setAllowDownload(false);
      setMp4DeletedBytes(res.freedBytes);
      onSaved();
    } finally {
      setDeletingMp4(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedNotice(false);
    try {
      const cleanedTags = tags.map((s) => s.trim()).filter(Boolean);

      const chapters = chaptersText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const match = line.match(/^(\d+(?::\d{1,2}){0,2})\s+(.+)$/);
          if (!match) return null;
          const startSec = parseTimecode(match[1]!);
          if (startSec === null) return null;
          return { startSec, title: match[2]!.trim() };
        })
        .filter((x): x is { startSec: number; title: string } => x !== null);

      await apiRequest(`/api/admin/videos/${videoId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: title.trim(),
          description,
          visibility,
          recordedAt: recordedAt.trim() ? recordedAt.trim() : null,
          selectedThumbnailKey,
          allowComments,
          allowEmbed,
          allowDownload,
          tags: cleanedTags,
          chapters,
          collectionIds: selectedCollections,
          access: {
            groupIds: allowedGroups,
            userIds: allowedUsers,
          },
        }),
      });
      await refreshOgCard(currentThumbUrl, title.trim());
      // Best-effort refresh of dedicated OG cards for collections this video belongs to
      if (selectedCollections.length > 0) {
        await Promise.all(
          selectedCollections.map(async (colId) => {
            const col = collections.find((c) => c.id === colId);
            if (!col) return;
            const prevIds = col.videoIds ?? [];
            const nextCount = prevIds.includes(videoId) ? prevIds.length : prevIds.length + 1;
            const badgeLabel =
              nextCount > 1
                ? `Collection · ${nextCount} vidéos`
                : nextCount === 1
                  ? 'Collection · 1 vidéo'
                  : 'Collection';
            try {
              const blob = await generateCollectionOgCardBlob(
                col.title,
                badgeLabel,
                currentThumbUrl,
                site.name,
              );
              if (!blob) return;
              const form = new FormData();
              form.append('file', blob, 'og.jpg');
              await apiRequest(`/api/admin/collections/${col.id}/og-card`, {
                method: 'POST',
                body: form,
              });
            } catch {
              // Ignore best-effort errors
            }
          }),
        );
      }
      setAvailableTags((prev) => {
        const merged = new Set([...prev, ...cleanedTags]);
        return [...merged].sort((a, b) => a.localeCompare(b));
      });
      setSavedNotice(true);
      onSaved();
      setTimeout(() => setSavedNotice(false), 2500);
    } finally {
      setSaving(false);
    }
  };

  const handleCustomThumb = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingThumb(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const data = await apiRequest<{ selectedThumbnailKey: string; thumbnailUrl: string }>(
        `/api/admin/videos/${videoId}/thumbnail`,
        { method: 'POST', body: form },
      );
      setSelectedThumbnailKey(data.selectedThumbnailKey);
      setCurrentThumbUrl(data.thumbnailUrl);
      await refreshOgCard(data.thumbnailUrl, title.trim());
      onSaved();
    } finally {
      setUploadingThumb(false);
    }
  };

  const handleDelete = async () => {
    if (!window.confirm(t('common.confirmDelete'))) return;
    await apiRequest(`/api/admin/videos/${videoId}`, { method: 'DELETE' });
    onDeleted();
  };

  if (loading) {
    return (
      <div className="rounded-lg border bg-[var(--surface)] p-6 text-sm text-[var(--muted)]">
        {t('common.loading')}
      </div>
    );
  }

  return (
    <div className="rounded-lg border bg-[var(--surface)] p-5">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b pb-4">
        <div className="flex items-center gap-3">
          <h2 className="text-base font-semibold">{t('admin.editVideo')}</h2>
          <Link
            to={`/v/${videoId}`}
            className="flex items-center gap-1 rounded border px-2 py-1 text-xs text-[var(--muted)] hover:text-[var(--fg)]"
          >
            <ExternalLink className="h-3 w-3" />
            <span>/v/{videoId}</span>
          </Link>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowShare(true)}
            className="flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs hover:bg-[var(--surface-hover)]"
          >
            <Share2 className="h-3.5 w-3.5" />
            <span>{t('video.share')}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleDelete()}
            className="flex items-center gap-1.5 rounded-md border border-red-500/30 px-2.5 py-1 text-xs text-red-400 hover:bg-red-500/10"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>{t('common.delete')}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[var(--muted)] hover:text-[var(--fg)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <form onSubmit={handleSave} className="space-y-5">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs text-[var(--muted)]">
              {t('admin.titleField')}
            </label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full rounded-md border bg-[var(--bg)] px-3 py-2 text-sm"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs text-[var(--muted)]">
                {t('admin.visibilityField')}
              </label>
              <select
                value={visibility}
                onChange={(e) => setVisibility(e.target.value as Visibility)}
                className="w-full rounded-md border bg-[var(--bg)] px-3 py-2 text-sm"
              >
                <option value="draft">{t('visibility.draft')}</option>
                <option value="private">{t('visibility.private')}</option>
                <option value="restricted">{t('visibility.restricted')}</option>
                <option value="public">{t('visibility.public')}</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs text-[var(--muted)]">
                {t('admin.recordedAtField')}
              </label>
              <input
                type="date"
                value={recordedAt}
                onChange={(e) => setRecordedAt(e.target.value)}
                className="w-full rounded-md border bg-[var(--bg)] px-3 py-2 text-sm"
              />
            </div>
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs text-[var(--muted)]">
            {t('admin.descriptionField')}
          </label>
          <textarea
            rows={4}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full rounded-md border bg-[var(--bg)] px-3 py-2 text-sm"
          />
        </div>

        {/* Cover thumbnail selector (~5 auto thumbnails + custom upload) */}
        <div>
          <div className="mb-2 flex items-center justify-between">
            <label className="text-xs text-[var(--muted)]">{t('admin.thumbnailsField')}</label>
            <label className="flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs hover:bg-[var(--surface-hover)]">
              <Upload className="h-3.5 w-3.5" />
              <span>{uploadingThumb ? t('common.loading') : t('admin.uploadCustomThumb')}</span>
              <input
                type="file"
                accept="image/webp,image/jpeg,image/png"
                onChange={(e) => void handleCustomThumb(e)}
                className="hidden"
              />
            </label>
          </div>
          <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-6">
            {autoThumbnails.map((th) => {
              const selected = selectedThumbnailKey === th.key;
              return (
                <button
                  key={th.key}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    setSelectedThumbnailKey(th.key);
                    setCurrentThumbUrl(th.url);
                  }}
                  className={`relative aspect-video overflow-hidden rounded-md border-2 transition ${
                    selected
                      ? 'border-[var(--accent)] ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-[var(--surface)] opacity-100'
                      : 'border-transparent opacity-55 hover:opacity-95'
                  }`}
                >
                  <img src={th.url} alt="" className="h-full w-full object-cover" />
                  {selected && (
                    <span className="absolute top-1.5 right-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-fg)] shadow-md">
                      <Check className="h-3 w-3 stroke-[3]" />
                    </span>
                  )}
                </button>
              );
            })}
            {currentThumbUrl &&
              !autoThumbnails.some((a) => a.key === selectedThumbnailKey) && (
                <div className="relative aspect-video overflow-hidden rounded-md border-2 border-[var(--accent)] ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-[var(--surface)]">
                  <img src={currentThumbUrl} alt="Custom" className="h-full w-full object-cover" />
                  <span className="absolute top-1.5 right-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-fg)] shadow-md">
                    <Check className="h-3 w-3 stroke-[3]" />
                  </span>
                </div>
              )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs text-[var(--muted)]">{t('admin.tagsField')}</label>
            <TagInput
              value={tags}
              suggestions={availableTags}
              onChange={setTags}
              placeholder={t('admin.tagsPlaceholder')}
              createLabel={(tag) => t('admin.tagsCreate').replace('{tag}', tag)}
              removeAriaLabel={(tag) => t('admin.tagsRemove').replace('{tag}', tag)}
            />
          </div>

          <div>
            <label className="mb-1 block text-xs text-[var(--muted)]">
              {t('admin.chaptersField')}
            </label>
            <textarea
              rows={3}
              value={chaptersText}
              onChange={(e) => setChaptersText(e.target.value)}
              placeholder={'0:00 Introduction\n2:15 Plage'}
              className="w-full rounded-md border bg-[var(--bg)] px-3 py-2 font-mono text-xs"
            />
          </div>
        </div>

        {/* Collections */}
        {collections.length > 0 && (
          <div>
            <label className="mb-1.5 block text-xs text-[var(--muted)]">
              {t('nav.collections')}
            </label>
            <div className="flex flex-wrap gap-2">
              {collections.map((c) => {
                const active = selectedCollections.includes(c.id);
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => toggleId(selectedCollections, c.id, setSelectedCollections)}
                    className={`rounded-md border px-2.5 py-1 text-xs transition ${
                      active
                        ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                        : 'bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--fg)]'
                    }`}
                  >
                    {c.title}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Restricted ACL */}
        {visibility === 'restricted' && (
          <div className="space-y-3 rounded-md border bg-[var(--bg)] p-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
              {t('admin.restrictedAccess')}
            </h3>
            {groups.length > 0 && (
              <div>
                <p className="mb-1.5 text-xs text-[var(--muted)]">{t('admin.groups')}</p>
                <div className="flex flex-wrap gap-2">
                  {groups.map((g) => {
                    const active = allowedGroups.includes(g.id);
                    return (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => toggleId(allowedGroups, g.id, setAllowedGroups)}
                        className={`rounded-md border px-2.5 py-1 text-xs ${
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
              </div>
            )}
            {users.filter((u) => u.role !== 'admin').length > 0 && (
              <div>
                <p className="mb-1.5 text-xs text-[var(--muted)]">{t('admin.users')}</p>
                <div className="flex flex-wrap gap-2">
                  {users
                    .filter((u) => u.role !== 'admin')
                    .map((u) => {
                      const active = allowedUsers.includes(u.id);
                      return (
                        <button
                          key={u.id}
                          type="button"
                          onClick={() => toggleId(allowedUsers, u.id, setAllowedUsers)}
                          className={`rounded-md border px-2.5 py-1 text-xs ${
                            active
                              ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                              : 'bg-[var(--surface)] text-[var(--muted)]'
                          }`}
                        >
                          {u.displayName} ({u.email})
                        </button>
                      );
                    })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Options */}
        <div className="flex flex-wrap items-center gap-6 text-xs">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={allowComments}
              onChange={(e) => setAllowComments(e.target.checked)}
            />
            <span>{t('admin.allowComments')}</span>
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={allowEmbed}
              onChange={(e) => setAllowEmbed(e.target.checked)}
            />
            <span>{t('admin.allowEmbed')}</span>
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={allowDownload}
              onChange={(e) => setAllowDownload(e.target.checked)}
            />
            <span>{t('admin.allowDownload')}</span>
          </label>
        </div>

        {hasStandardDownload === true && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-[var(--bg)] px-3 py-2 text-xs">
            <span className="text-[var(--muted)]">
              {downloadSizeBytes
                ? t('admin.mp4FilePresentWithSize').replace(
                    '{size}',
                    formatStorageSize(downloadSizeBytes, locale),
                  )
                : t('admin.mp4FilePresent')}
            </span>
            <button
              type="button"
              onClick={() => void handleDeleteMp4()}
              disabled={deletingMp4}
              className="inline-flex items-center gap-1.5 rounded border border-red-500/35 px-2.5 py-1 text-[11px] font-medium text-red-400 transition hover:bg-red-500/10 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {deletingMp4 ? t('common.loading') : t('admin.deleteMp4')}
            </button>
          </div>
        )}

        {mp4DeletedBytes !== null && (
          <div className="flex items-center gap-1.5 text-xs text-emerald-400">
            <Check className="h-3.5 w-3.5 shrink-0" />
            <span>
              {mp4DeletedBytes > 0
                ? t('admin.mp4DeletedWithSize').replace(
                    '{size}',
                    formatStorageSize(mp4DeletedBytes, locale),
                  )
                : t('admin.mp4Deleted')}
            </span>
          </div>
        )}

        {allowDownload && hasStandardDownload === false && (
          <div className="flex items-start gap-2.5 rounded-md border border-amber-500/35 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <p>{t('admin.allowDownloadNoMp4Warning')}</p>
          </div>
        )}

        <div className="flex items-center justify-end gap-3 border-t pt-4">
          {savedNotice && (
            <span className="flex items-center gap-1 text-xs text-emerald-400">
              <Check className="h-3.5 w-3.5" />
              {t('common.saved')}
            </span>
          )}
          <button
            type="submit"
            disabled={saving}
            className="rounded-md bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--accent-fg)] transition hover:opacity-90 disabled:opacity-50"
          >
            {t('common.save')}
          </button>
        </div>
      </form>

      {showShare && (
        <ShareDialog targetType="video" targetId={videoId} onClose={() => setShowShare(false)} />
      )}
    </div>
  );
}
