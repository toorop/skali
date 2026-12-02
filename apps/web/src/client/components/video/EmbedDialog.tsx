import { Check, Copy, X } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../../i18n';

interface EmbedDialogProps {
  videoId: string;
  title: string;
  onClose: () => void;
}

export function EmbedDialog({ videoId, title, onClose }: EmbedDialogProps) {
  const { t } = useI18n();
  const [startSec, setStartSec] = useState('');
  const [copied, setCopied] = useState(false);

  const origin = window.location.origin;
  const query = startSec && Number(startSec) > 0 ? `?t=${Math.floor(Number(startSec))}` : '';
  const embedSrc = `${origin}/embed/${videoId}${query}`;
  const iframeCode = `<iframe src="${embedSrc}" title="${title.replace(/"/g, '&quot;')}" width="100%" style="aspect-ratio:16/9;border:0;" allow="fullscreen; picture-in-picture" allowfullscreen></iframe>`;

  const onCopy = async () => {
    await navigator.clipboard.writeText(iframeCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="w-full max-w-lg rounded-lg border bg-[var(--surface)] p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-sm font-semibold">{t('video.embedTitle')}</h3>
          <button type="button" onClick={onClose} className="text-[var(--muted)] hover:text-[var(--fg)]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mb-3">
          <label className="mb-1 block text-xs text-[var(--muted)]">{t('video.embedStartAt')}</label>
          <input
            type="number"
            min={0}
            value={startSec}
            onChange={(e) => setStartSec(e.target.value)}
            placeholder="0"
            className="w-32 rounded-md border bg-[var(--bg)] px-2.5 py-1.5 text-sm"
          />
        </div>

        <textarea
          readOnly
          rows={4}
          value={iframeCode}
          className="mb-4 w-full rounded-md border bg-[var(--bg)] p-2.5 font-mono text-xs text-[var(--fg)]"
        />

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border px-3 py-1.5 text-xs hover:bg-[var(--surface-hover)]"
          >
            {t('common.close')}
          </button>
          <button
            type="button"
            onClick={() => void onCopy()}
            className="flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-[var(--accent-fg)]"
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copied ? t('common.copied') : t('common.copy')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
