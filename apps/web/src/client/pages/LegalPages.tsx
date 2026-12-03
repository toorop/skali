import { ArrowLeft, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { hasConfiguredLegalNotice } from '../components/layout/Footer';
import { useI18n } from '../i18n';
import { useAuth } from '../lib/auth';

export function LegalPage() {
  const { locale, t } = useI18n();
  const { site, user } = useAuth();
  const legal = site.legal;
  const configured = hasConfiguredLegalNotice(legal);
  const isFr = locale === 'fr';

  return (
    <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
      <Link
        to="/"
        className="mb-6 inline-flex items-center gap-1.5 text-xs text-[var(--muted)] transition hover:text-[var(--fg)]"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        <span>{t('common.back')}</span>
      </Link>

      <h1 className="text-2xl font-semibold tracking-tight text-[var(--fg)]">
        {t('footer.legal')}
      </h1>
      <p className="mt-1.5 text-sm text-[var(--muted)]">{site.name}</p>

      {!configured && user?.role === 'admin' && (
        <div className="mt-6 rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-700 dark:text-amber-200">
          {isFr
            ? 'Aucune mention légale configurée pour le moment. '
            : 'No legal notice configured yet. '}
          <Link to="/admin?tab=settings" className="font-medium underline">
            {isFr ? 'Configurer dans Administration → Paramètres' : 'Configure in Admin → Settings'}
          </Link>
        </div>
      )}

      <div className="mt-8 space-y-6 text-sm leading-relaxed text-[var(--fg)]/90">
        {(legal.publisherName || legal.publisherDetails || legal.contactEmail) && (
          <section className="rounded-lg border bg-[var(--surface)] p-5">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
              {isFr ? 'Éditeur du site' : 'Publisher'}
            </h2>
            <div className="mt-3 space-y-2">
              {legal.publisherName && <p className="font-medium">{legal.publisherName}</p>}
              {legal.publisherDetails && (
                <p className="whitespace-pre-wrap text-[var(--muted)]">{legal.publisherDetails}</p>
              )}
              {legal.contactEmail && (
                <p>
                  {isFr ? 'Contact : ' : 'Contact: '}
                  <a
                    href={`mailto:${legal.contactEmail}`}
                    className="underline decoration-[var(--muted)] underline-offset-2 hover:text-[var(--fg)]"
                  >
                    {legal.contactEmail}
                  </a>
                </p>
              )}
            </div>
          </section>
        )}

        <section className="rounded-lg border bg-[var(--surface)] p-5">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
            {isFr ? 'Hébergement' : 'Hosting'}
          </h2>
          <p className="mt-3 whitespace-pre-wrap text-[var(--muted)]">
            {legal.hostingProvider ||
              (isFr
                ? 'Cloudflare, Inc. — 101 Townsend St, San Francisco, CA 94107, États-Unis (https://www.cloudflare.com).'
                : 'Cloudflare, Inc. — 101 Townsend St, San Francisco, CA 94107, USA (https://www.cloudflare.com).')}
          </p>
        </section>

        <section className="rounded-lg border bg-[var(--surface)] p-5">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
            {isFr ? 'Propriété intellectuelle' : 'Intellectual property'}
          </h2>
          <p className="mt-3 text-[var(--muted)]">
            {isFr
              ? `Sauf mention contraire, les vidéos, textes et médias publiés sur ${site.name} restent la propriété de leurs auteurs respectifs et ne peuvent être reproduits ou redistribués sans autorisation préalable. Cette plateforme fonctionne grâce au logiciel open-source Skali (licence MIT).`
              : `Unless stated otherwise, videos, texts, and media published on ${site.name} remain the property of their respective authors and may not be reproduced or redistributed without prior permission. This platform is powered by the open-source Skali software (MIT license).`}
          </p>
        </section>

        {legal.customNotice && (
          <section className="rounded-lg border bg-[var(--surface)] p-5">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
              {isFr ? 'Informations complémentaires' : 'Additional information'}
            </h2>
            <p className="mt-3 whitespace-pre-wrap text-[var(--muted)]">{legal.customNotice}</p>
          </section>
        )}

        <p className="pt-2 text-xs text-[var(--muted)]">
          {isFr ? 'Pour en savoir plus sur la gestion des données et des cookies : ' : 'Learn more about data and cookies: '}
          <Link to="/privacy" className="text-[var(--fg)] underline underline-offset-2">
            {t('footer.privacy')}
          </Link>
          .
        </p>
      </div>
    </main>
  );
}

export function PrivacyPage() {
  const { locale, t } = useI18n();
  const { site } = useAuth();
  const legal = site.legal;
  const isFr = locale === 'fr';
  const showLegal = hasConfiguredLegalNotice(legal);

  return (
    <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
      <Link
        to="/"
        className="mb-6 inline-flex items-center gap-1.5 text-xs text-[var(--muted)] transition hover:text-[var(--fg)]"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        <span>{t('common.back')}</span>
      </Link>

      <div className="flex items-center gap-2.5">
        <ShieldCheck className="h-6 w-6 text-amber-500" />
        <h1 className="text-2xl font-semibold tracking-tight text-[var(--fg)]">
          {isFr ? 'Confidentialité & Cookies' : 'Privacy & Cookies'}
        </h1>
      </div>
      <p className="mt-2 text-sm text-[var(--muted)]">
        {isFr
          ? `${site.name} est conçu dans le respect de votre vie privée : aucune publicité, aucun traceur marketing et aucune bannière cookies superflue.`
          : `${site.name} is privacy-focused by design: no ads, no marketing trackers, and no intrusive cookie banners.`}
      </p>

      <div className="mt-8 space-y-5 text-sm leading-relaxed text-[var(--fg)]/90">
        <section className="rounded-lg border bg-[var(--surface)] p-5">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
            {isFr ? 'Cookies et stockage local' : 'Cookies and local storage'}
          </h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-[var(--muted)]">
            <li>
              <strong className="text-[var(--fg)]">
                {isFr ? 'Cookie de session (skali_session)' : 'Session cookie (skali_session)'}
              </strong>
              {isFr
                ? ' — déposé uniquement si vous vous connectez à un compte autorisé (administrateur ou invité). Strictement nécessaire à l’authentification (HttpOnly, Secure, SameSite=Lax, durée maximale 30 jours).'
                : ' — set only when you sign in to an invited or administrator account. Strictly necessary for authentication (HttpOnly, Secure, SameSite=Lax, up to 30 days).'}
            </li>
            <li>
              <strong className="text-[var(--fg)]">
                {isFr ? 'Préférences locales du navigateur' : 'Local browser preferences'}
              </strong>
              {isFr
                ? ' — langue d’affichage, thème clair/sombre et position de reprise de lecture. Ces préférences restent exclusivement dans votre navigateur pour les visiteurs anonymes.'
                : ' — interface language, light/dark theme, and local playback resume position. For anonymous visitors, these preferences stay strictly in your browser.'}
            </li>
            <li>
              <strong className="text-[var(--fg)]">
                {isFr ? 'Aucun cookie publicitaire ou de pistage' : 'No advertising or tracking cookies'}
              </strong>
              {isFr
                ? ' — aucun outil tiers d’analyse comportementale ni profilage inter-sites n’est utilisé.'
                : ' — no third-party behavioral analytics or cross-site tracking is used.'}
            </li>
          </ul>
        </section>

        <section className="rounded-lg border bg-[var(--surface)] p-5">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
            {isFr ? 'Mesure d’audience anonyme (compteur de vues)' : 'Anonymous view counter'}
          </h2>
          <p className="mt-3 text-[var(--muted)]">
            {isFr
              ? 'Les vues sont comptabilisées uniquement après une lecture effective (10 secondes, ou 50 % pour les vidéos très courtes) afin d’éviter les doublons quotidiens. La déduplication repose sur une empreinte cryptographique quotidienne non réversible et propre à chaque vidéo : aucun cookie n’est déposé, aucune adresse IP n’est stockée en base, et il est techniquement impossible de suivre un visiteur d’une vidéo à l’autre ou d’un jour à l’autre.'
              : 'Video views are counted only after meaningful playback (10 seconds, or 50% for very short videos) with daily deduplication. Deduplication uses a non-reversible, per-video daily cryptographic hash: no cookies are set, no IP addresses are stored in the database, and visitors cannot be correlated across videos or across days.'}
          </p>
        </section>

        <section className="rounded-lg border bg-[var(--surface)] p-5">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
            {isFr ? 'Diffusion sur téléviseur (Cast & AirPlay)' : 'TV Casting (Cast & AirPlay)'}
          </h2>
          <p className="mt-3 text-[var(--muted)]">
            {isFr
              ? 'Lors de la lecture d’une vidéo, le lecteur charge techniquement le SDK Google Cast (gstatic.com) afin de permettre la diffusion vers un Chromecast ou une Android TV sur votre réseau local, ainsi que la prise en charge native d’Apple AirPlay sur Safari.'
              : 'During video playback, the player technically loads the Google Cast SDK (gstatic.com) to enable casting to Chromecast / Android TV devices on your local network, alongside native Apple AirPlay support on Safari.'}
          </p>
        </section>

        <section className="rounded-lg border bg-[var(--surface)] p-5">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
            {isFr ? 'Comptes invités, commentaires et vos droits' : 'Invited accounts, comments & your rights'}
          </h2>
          <p className="mt-3 text-[var(--muted)]">
            {isFr
              ? 'Si vous disposez d’un compte invité sur cette instance, les données conservées se limitent à votre adresse email, votre nom affiché, vos commentaires publiés et votre progression de lecture synchronisée. Ces données sont utilisées exclusivement pour gérer l’accès aux vidéos privées ou restreintes.'
              : 'If you have an invited account on this instance, stored data is limited to your email address, display name, posted comments, and synced watch progress. This data is used solely to manage access to private or restricted videos.'}
          </p>
          <p className="mt-2.5 text-[var(--muted)]">
            {legal.contactEmail ? (
              <>
                {isFr
                  ? 'Conformément au RGPD et aux réglementations applicables sur la protection des données, vous pouvez demander l’accès, la rectification ou la suppression de vos données à tout moment en écrivant à : '
                  : 'Under GDPR and applicable privacy laws, you may request access, correction, or deletion of your data at any time by contacting: '}
                <a
                  href={`mailto:${legal.contactEmail}`}
                  className="text-[var(--fg)] underline underline-offset-2"
                >
                  {legal.contactEmail}
                </a>
                .
              </>
            ) : isFr ? (
              'Conformément au RGPD et aux réglementations applicables sur la protection des données, vous pouvez demander l’accès, la rectification ou la suppression de vos données à tout moment auprès de l’administrateur de cette instance.'
            ) : (
              'Under GDPR and applicable privacy laws, you may request access, correction, or deletion of your data at any time by contacting the administrator of this instance.'
            )}
          </p>
        </section>

        <section className="rounded-lg border bg-[var(--surface)] p-5">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
            {isFr ? 'Infrastructure & hébergement' : 'Infrastructure & hosting'}
          </h2>
          <p className="mt-3 whitespace-pre-wrap text-[var(--muted)]">
            {legal.hostingProvider ||
              (isFr
                ? 'Cette instance auto-hébergée s’appuie sur une infrastructure Cloudflare (Workers, D1 et stockage objet R2).'
                : 'This self-hosted instance runs on Cloudflare infrastructure (Workers, D1 database, and R2 object storage).')}
          </p>
        </section>

        {showLegal && (
          <p className="pt-2 text-xs text-[var(--muted)]">
            {isFr ? 'Voir également : ' : 'See also: '}
            <Link to="/legal" className="text-[var(--fg)] underline underline-offset-2">
              {t('footer.legal')}
            </Link>
            .
          </p>
        )}
      </div>
    </main>
  );
}
