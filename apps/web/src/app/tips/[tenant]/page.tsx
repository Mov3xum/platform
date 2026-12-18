import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Logo } from '@/components/Logo';
import { getPublicTenantBranding } from '@/lib/compass/public';
import { getSuperuserPb } from '@/lib/integrations/credentials';
import { resolveTipsTenant } from '@/lib/content-items/public.server';
import { PublicTipForm } from './PublicTipForm';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Tipsa nyhetsbrevet',
  description: 'Tipsa om något som borde med i nästa nyhetsbrev.',
  robots: { index: false }
};

/**
 * Den publika tipssidan (CLAUDE.md § 74) — partners, alumner och andra utan
 * konto tipsar nyhetsbrevet. Ingen session, ingen AppShell; tenant ur slug.
 */
export default async function PublicTipsPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const tenant = await resolveTipsTenant(slug);
  if (!tenant) notFound();
  const su = await getSuperuserPb();
  const branding = su.ok ? await getPublicTenantBranding(su.pb, tenant.id) : {};
  return (
    <main className="min-h-dvh bg-canvas text-foreground">
      <header className="mx-auto flex max-w-3xl items-center justify-between px-5 py-5">
        <Logo width={116} logoLightUrl={branding.logoLightUrl} logoDarkUrl={branding.logoDarkUrl} />
        <span className="font-heading text-xs font-semibold uppercase tracking-[0.28em] text-foreground-subtle">Nyhetsbrevet</span>
      </header>
      <section className="mx-auto max-w-3xl px-5 pb-16">
        <div className="space-y-3">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-foreground-subtle">Tipsa {tenant.name}</p>
          <h1 className="font-heading text-3xl font-bold leading-[1.1] sm:text-4xl">Något som borde med i nästa nyhetsbrev?</h1>
          <p className="max-w-xl text-[15px] leading-relaxed text-foreground-muted">
            En nyhet från ert bolag, ett event, en artikel eller något som hänt i regionen. Skriv några rader — vi läser
            allt och väljer vad som går ut. Namn och e-post är frivilliga, men gör att vi kan höra av oss om vi vill
            veta mer.
          </p>
        </div>
        <div className="mt-8">
          <PublicTipForm endpoint={`/api/public/tips/${encodeURIComponent(tenant.slug)}`} tenantName={tenant.name} />
        </div>
      </section>
    </main>
  );
}
