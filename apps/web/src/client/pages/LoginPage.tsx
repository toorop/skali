import { Mail } from 'lucide-react';
import React, { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useI18n } from '../i18n';
import { apiRequest } from '../lib/api';

export function LoginPage() {
  const { t } = useI18n();
  const [searchParams] = useSearchParams();
  const errParam = searchParams.get('error');

  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    setSubmitting(true);
    try {
      await apiRequest('/api/auth/magic-link', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim() }),
      });
      setSent(true);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="mx-auto max-w-md px-4 py-16">
      <div className="rounded-lg border bg-[var(--surface)] p-6">
        <div className="mb-4 flex items-center gap-2.5">
          <Mail className="h-5 w-5 text-[var(--muted)]" />
          <h1 className="text-base font-semibold">{t('login.title')}</h1>
        </div>

        {errParam && (
          <div className="mb-4 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {t('login.expiredError')}
          </div>
        )}

        {sent ? (
          <div className="space-y-2 py-2">
            <h2 className="text-sm font-medium">{t('login.sentTitle')}</h2>
            <p className="text-xs leading-relaxed text-[var(--muted)]">{t('login.sentBody')}</p>
          </div>
        ) : (
          <form onSubmit={onSubmit} className="space-y-4">
            <p className="text-xs leading-relaxed text-[var(--muted)]">{t('login.subtitle')}</p>
            <div>
              <label className="mb-1 block text-xs text-[var(--muted)]">
                {t('login.emailLabel')}
              </label>
              <input
                type="email"
                required
                autoFocus
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="vous@domaine.fr"
                className="w-full rounded-md border bg-[var(--bg)] px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-[var(--muted)]"
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-md bg-[var(--accent)] py-2 text-xs font-semibold text-[var(--accent-fg)] transition hover:opacity-90 disabled:opacity-50"
            >
              {t('login.submit')}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}
