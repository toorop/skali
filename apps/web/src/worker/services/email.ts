import type { Env } from '../env';

export interface MagicLinkEmailParams {
  to: string;
  displayName: string;
  verifyUrl: string;
  purpose: 'login' | 'invite';
  locale: 'fr' | 'en';
  siteName: string;
}

export interface EmailSendResult {
  sent: boolean;
  error?: string;
}

export async function sendMagicLinkEmail(
  env: Env,
  params: MagicLinkEmailParams,
): Promise<EmailSendResult> {
  const { to, displayName, verifyUrl, purpose, locale, siteName } = params;
  const isFr = locale === 'fr';

  const subject =
    purpose === 'invite'
      ? isFr
        ? `Invitation à rejoindre ${siteName}`
        : `You are invited to ${siteName}`
      : isFr
        ? `Votre lien de connexion — ${siteName}`
        : `Your sign-in link — ${siteName}`;

  const greeting = isFr ? `Bonjour ${displayName},` : `Hello ${displayName},`;
  const intro =
    purpose === 'invite'
      ? isFr
        ? `Vous avez été invité à accéder aux vidéos privées sur ${siteName}.`
        : `You have been invited to access private videos on ${siteName}.`
      : isFr
        ? `Voici votre lien de connexion unique pour accéder à ${siteName}.`
        : `Here is your one-time sign-in link for ${siteName}.`;
  const cta = isFr ? 'Se connecter' : 'Sign in';
  const expiryNote =
    purpose === 'invite'
      ? isFr
        ? 'Ce lien est valable pendant 7 jours et utilisable une seule fois.'
        : 'This link is valid for 7 days and can only be used once.'
      : isFr
        ? 'Ce lien est valable pendant 15 minutes et utilisable une seule fois.'
        : 'This link is valid for 15 minutes and can only be used once.';

  const text = `${greeting}\n\n${intro}\n\n${verifyUrl}\n\n${expiryNote}\n`;

  const html = `<!doctype html>
<html lang="${locale}">
  <body style="margin:0;padding:32px;background:#0b0c0f;color:#e8eaed;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
    <div style="max-width:520px;margin:0 auto;background:#14161b;border:1px solid #252833;border-radius:10px;padding:32px;">
      <p style="margin:0 0 8px;font-size:13px;letter-spacing:0.08em;text-transform:uppercase;color:#9aa0ad;">${escapeHtml(siteName)}</p>
      <h1 style="margin:0 0 16px;font-size:20px;font-weight:600;color:#ffffff;">${escapeHtml(subject)}</h1>
      <p style="margin:0 0 12px;font-size:15px;line-height:1.55;color:#cfd4dc;">${escapeHtml(greeting)}</p>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.55;color:#cfd4dc;">${escapeHtml(intro)}</p>
      <p style="margin:0 0 24px;">
        <a href="${escapeHtml(verifyUrl)}" style="display:inline-block;padding:12px 22px;background:#ffffff;color:#0b0c0f;text-decoration:none;border-radius:6px;font-weight:600;font-size:14px;">${escapeHtml(cta)}</a>
      </p>
      <p style="margin:0 0 12px;font-size:13px;color:#8c93a3;">${escapeHtml(expiryNote)}</p>
      <p style="margin:0;font-size:12px;color:#6c7382;word-break:break-all;">${escapeHtml(verifyUrl)}</p>
    </div>
  </body>
</html>`;

  const isLocalDev =
    (env.APP_URL || '').includes('localhost') || (env.APP_URL || '').includes('127.0.0.1');
  if (isLocalDev) {
    console.log(`\n[Skali Local Magic Link] To: ${to}\n  -> ${verifyUrl}\n`);
  }

  if (!env.EMAIL) {
    if (!isLocalDev) {
      console.info(`[Skali Email Fallback] To: ${to} | Subject: ${subject} | URL: ${verifyUrl}`);
    }
    return { sent: false, error: 'EMAIL binding is not configured' };
  }

  try {
    await env.EMAIL.send({
      to,
      from: {
        email: env.EMAIL_FROM || 'noreply@example.com',
        name: siteName,
      },
      subject,
      text,
      html,
    });
    return { sent: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[Skali Email Error] Failed sending to ${to}: ${message}`);
    console.info(`[Skali Email Fallback] URL: ${verifyUrl}`);
    return { sent: false, error: message };
  }
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
