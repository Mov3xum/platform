import Link from 'next/link';
import type { ReactNode } from 'react';
import { Logo } from '@/components/Logo';
import type { PublicTenantBranding } from '@/lib/compass/public';
import type { PublicTalentTenant } from '@/lib/talent/public';

/**
 * Presentationsskal för studentsidan (§ 54) — samma publika språk som
 * Startupkompassen (mx-compass-*). Ingen AppShell, ingen användarsession;
 * navigeringen visar "Min sida" bara när en studentsession finns.
 */
export function TalentPublicShell({
  tenant,
  branding,
  student,
  active,
  eyebrow,
  title,
  body,
  actions,
  aside,
  wide = false,
  children
}: {
  tenant: PublicTalentTenant;
  branding: PublicTenantBranding;
  student: { first_name: string } | null;
  active: 'behov' | 'registrera' | 'logga-in' | 'jag';
  eyebrow?: string;
  title: string;
  body?: ReactNode;
  /** Knappar under ingressen (uppdragstorgets "Skapa profil"). */
  actions?: ReactNode;
  /** Innehåll bredvid rubriken på bred skärm, under den på smal ("Så funkar det"). */
  aside?: ReactNode;
  /** Bred sida (uppdragstorget) — formulär och enskilda annonser behåller den smala kolumnen. */
  wide?: boolean;
  children: ReactNode;
}) {
  const base = `/s/${encodeURIComponent(tenant.slug)}`;
  const hasLogo = Boolean(branding.logoLightUrl || branding.logoDarkUrl);
  const link = (href: string, label: string, id: typeof active) => (
    <Link href={href} className="mx-torg-navlink" aria-current={active === id ? 'page' : undefined}>
      {label}
    </Link>
  );
  return (
    <main
      className="mx-compass-landing mx-torg-page"
      data-layout="classic"
      data-wide={wide ? 'true' : undefined}
      style={{ ['--mx-accent' as string]: 'var(--movexum-morkbla)' }}
    >
      <div className="mx-compass-wrap">
        <header className="mx-compass-topbar">
          <span className="mx-compass-brand">
            <Logo variant="light" href={base} height={hasLogo ? 52 : 40} width={hasLogo ? 260 : 200} logoLightUrl={branding.logoLightUrl} logoDarkUrl={branding.logoDarkUrl} />
          </span>
          <nav aria-label="Studentsidan" className="mx-torg-nav">
            {link(base, 'Uppdragstorget', 'behov')}
            {student ? link(`${base}/jag`, `Min sida · ${student.first_name}`, 'jag') : link(`${base}/registrera`, 'Skapa profil', 'registrera')}
            {!student ? link(`${base}/logga-in`, 'Logga in', 'logga-in') : null}
          </nav>
        </header>
        <div className={aside ? 'mx-torg-hero' : undefined}>
          <div className="mx-compass-head">
            <div className="mx-compass-eyebrow">{eyebrow ?? `STUDENTER & TALANG · ${tenant.name.toUpperCase()}`}</div>
            <h1 className="mx-compass-title">{title}</h1>
            {body ? <p className="mx-compass-body">{body}</p> : null}
            {actions ? <div className="mx-torg-hero-actions">{actions}</div> : null}
          </div>
          {aside}
        </div>
        {children}
        <footer className="mx-compass-foot">
          Uppgifterna hanteras inom EU av {tenant.name}. Bolagen ser din profil anonymt tills du själv väljer att ta kontakt. Ingen AI bedömer eller rangordnar
          studenter — matchningen bygger bara på de hashtags (nyckelord) du själv valt.
        </footer>
      </div>
    </main>
  );
}

export function PublicCard({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <section className="mx-compass-card" style={{ display: 'grid', gap: 14 }}>
      {title ? (
        <h2 className="mx-disp" style={{ fontSize: 20, fontWeight: 700, margin: 0, color: 'var(--mx-ink)' }}>
          {title}
        </h2>
      ) : null}
      {children}
    </section>
  );
}

export function TagRow({ tags, labels, highlight }: { tags: readonly string[]; labels: (slug: string) => string; highlight?: ReadonlySet<string> }) {
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      {tags.map((t) => (
        <span key={t} className={`mx-chip ${highlight?.has(t) ? 'mx-green' : 'mx-draft'}`}>
          #{labels(t)}
        </span>
      ))}
    </div>
  );
}

/**
 * "Så funkar det" på uppdragstorget (§ 54.5): de två vägarna in — titta
 * först eller skapa profil först — och vad som händer sedan. Står bredvid
 * rubriken på bred skärm; på mobil är stegen en rad att svepa i, så att
 * uppdragen börjar högt upp på sidan.
 */
export function HowItWorks() {
  const steps: Array<{ title: string; text: string }> = [
    { title: 'Titta på uppdragen', text: 'Bläddra här nedanför. Du behöver inget konto för att läsa.' },
    { title: 'Skapa en profil', text: 'Två minuter: vad du läser, vad du söker och några nyckelord. Vi mejlar en länk — inget lösenord.' },
    { title: 'Sök, eller bli hittad', text: 'Sök det som passar. Bolagen ser din profil anonymt och kan föreslå ett uppdrag.' },
    { title: 'Bolaget hör av sig', text: 'Först när du söker eller tackar ja ser bolaget ditt namn och din e-post.' }
  ];
  return (
    <section className="mx-torg-how" aria-labelledby="mx-how-title">
      <h2 id="mx-how-title" className="mx-torg-how-title">
        Så funkar det
      </h2>
      <ol className="mx-torg-steps">
        {steps.map((s, i) => (
          <li key={s.title} className="mx-torg-step">
            <span className="mx-torg-step-n" aria-hidden="true">
              {i + 1}
            </span>
            <span className="mx-torg-step-text">
              <strong>{s.title}</strong>
              <span>{s.text}</span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
