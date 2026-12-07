import { Trash2 } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useI18n } from '../../i18n';
import { apiRequest } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { formatDate } from '../../lib/format';
import type { CommentItem } from '../../lib/types';

interface CommentSectionProps {
  videoId: string;
  shareToken?: string;
  unlockToken?: string;
  allowComments: boolean;
}

export function CommentSection({
  videoId,
  shareToken,
  unlockToken,
  allowComments,
}: CommentSectionProps) {
  const { t, locale } = useI18n();
  const { user } = useAuth();
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [body, setBody] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadComments = useCallback(async () => {
    try {
      const qs = shareToken ? `?share=${encodeURIComponent(shareToken)}` : '';
      const headers: Record<string, string> = unlockToken ? { 'X-Skali-Unlock': unlockToken } : {};
      const data = await apiRequest<{ comments: CommentItem[] }>(
        `/api/videos/${videoId}/comments${qs}`,
        { headers },
      );
      setComments(data.comments);
    } catch {
      setComments([]);
    }
  }, [videoId, shareToken, unlockToken]);

  useEffect(() => {
    void loadComments();
  }, [loadComments]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!body.trim()) return;
    setSubmitting(true);
    try {
      const data = await apiRequest<{ comment: CommentItem }>(`/api/videos/${videoId}/comments`, {
        method: 'POST',
        body: JSON.stringify({ body: body.trim() }),
      });
      setComments((prev) => [data.comment, ...prev]);
      setBody('');
    } finally {
      setSubmitting(false);
    }
  };

  const onDelete = async (commentId: string) => {
    await apiRequest(`/api/videos/${videoId}/comments/${commentId}`, { method: 'DELETE' });
    setComments((prev) => prev.filter((c) => c.id !== commentId));
  };

  if (!allowComments && comments.length === 0) return null;

  return (
    <section className="mt-8 border-t pt-6">
      <h2 className="mb-4 text-sm font-semibold text-[var(--fg)]">
        {t('video.comments')} ({comments.length})
      </h2>

      {allowComments &&
        (user ? (
          <form onSubmit={onSubmit} className="mb-6 space-y-2">
            <textarea
              rows={2}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={t('video.addComment')}
              className="w-full rounded-md border bg-[var(--surface)] px-3 py-2 text-sm text-[var(--fg)] placeholder:text-[var(--muted)] focus:outline-none focus:ring-1 focus:ring-[var(--muted)]"
            />
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={submitting || !body.trim()}
                className="rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-fg)] transition hover:opacity-90 disabled:opacity-40"
              >
                {t('video.postComment')}
              </button>
            </div>
          </form>
        ) : (
          <p className="mb-6 text-xs text-[var(--muted)]">
            <Link to="/login" className="underline hover:text-[var(--fg)]">
              {t('video.loginToComment')}
            </Link>
          </p>
        ))}

      {comments.length === 0 ? (
        <p className="text-xs text-[var(--muted)]">{t('video.noComments')}</p>
      ) : (
        <div className="space-y-4">
          {comments.map((c) => (
            <div key={c.id} className="rounded-md border bg-[var(--surface)] p-3.5">
              <div className="mb-1.5 flex items-center justify-between text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-[var(--fg)]">{c.authorName}</span>
                  <span className="text-[var(--muted)]">{formatDate(c.createdAt, locale)}</span>
                </div>
                {user && (user.role === 'admin' || user.id === c.userId) && (
                  <button
                    type="button"
                    onClick={() => void onDelete(c.id)}
                    className="text-[var(--muted)] transition hover:text-red-400"
                    title={t('common.delete')}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-[var(--fg)]/90">
                {c.body}
              </p>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
