import { Check, Copy, Link2, X } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { useI18n } from '../../i18n';
import { apiRequest } from '../../lib/api';
import type { ShareLinkItem } from '../../lib/types';

interface SecretShareFormProps {
  targetType: 'video' | 'collection';
  targetId: string;
  onCancel?: () => void;
}

export function SecretShareForm({ targetType, targetId, onCancel }: SecretShareFormProps) {
  const { t } = useI18n();
  const [label, setLabel] = useState('');
  const [expiresDays, setExpiresDays] = useState('');
  const [createdLink, setCreatedLink] = useState<ShareLinkItem | null>(null);
  const [copied, setCopied] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const onCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const days = expiresDays.trim() ? Number.parseInt(expiresDays, 10) : null;
      const data = await apiRequest<{ shareLink: ShareLinkItem }>('/api/admin/share-links', {
        method: 'POST',
        body: JSON.stringify({
          targetType,
          targetId,
          label: label.trim(),
          expiresInDays: days && days > 0 ? days : null,
        }),
      });
      setCreatedLink(data.shareLink);
    } finally {
      setSubmitting(false);
    }
  };

  const onCopy = async () => {
    if (!createdLink) return;
    await navigator.clipboard.writeText(createdLink.url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  if (createdLink) {
    return (
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <input
            readOnly
            value={createdLink.url}
            onFocus={(e) => e.currentTarget.select()}
            className="min-w-0 flex-1 rounded-md border bg-[var(--bg)] px-3 py-2 font-mono text-xs"
          />
          <button
            type="button"
            onClick={() => void onCopy()}
            className="flex shrink-0 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 py-2 text-xs font-medium text-[var(--accent-fg)]"
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copied ? t('common.copied') : t('common.copy')}</span>
          </button>
        </div>
        {onCancel && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-md border px-3 py-1.5 text-xs hover:bg-[var(--surface-hover)]"
            >
              {t('common.close')}
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <form onSubmit={onCreate} className="space-y-3">
      <div>
        <label className="mb-1 block text-xs text-[var(--muted)]">{t('share.linkLabel')}</label>
        <input
          type="text"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          className="w-full rounded-md border bg-[var(--bg)] px-3 py-1.5 text-sm"
        />
      </div>
      <div>
        <label className="mb-1 block text-xs text-[var(--muted)]">{t('share.expiresDays')}</label>
        <input
          type="number"
          min={1}
          value={expiresDays}
          onChange={(e) => setExpiresDays(e.target.value)}
          className="w-32 rounded-md border bg-[var(--bg)] px-3 py-1.5 text-sm"
        />
      </div>
      <div className="flex justify-end gap-2 pt-1">
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="rounded-md border px-3 py-1.5 text-xs hover:bg-[var(--surface-hover)]"
          >
            {t('common.cancel')}
          </button>
        )}
        <button
          type="submit"
          disabled={submitting}
          className="rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-fg)] disabled:opacity-50"
        >
          {t('common.create')}
        </button>
      </div>
    </form>
  );
}

interface ShareDialogProps {
  targetType: 'video' | 'collection';
  targetId: string;
  onClose: () => void;
}

export function ShareDialog({ targetType, targetId, onClose }: ShareDialogProps) {
  const { t } = useI18n();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-lg border bg-[var(--surface)] p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Link2 className="h-4 w-4" />
            <span>{t('share.createLink')}</span>
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="text-[var(--muted)] hover:text-[var(--fg)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <SecretShareForm targetType={targetType} targetId={targetId} onCancel={onClose} />
      </div>
    </div>
  );
}
