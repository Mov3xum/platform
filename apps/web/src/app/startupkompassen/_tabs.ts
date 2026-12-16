import type { PageTab } from '@/components/PageShell';

/**
 * Sektionsmeny för **Startupkompassen** (`/startupkompassen`, CLAUDE.md § 72):
 * inflödet till inkubatorn. **Dashboard** och **Analys** (tratt, källor,
 * quiz-resultat), **Leads** och **Moduler** (intag-moduler: formulär, quiz och
 * AI-chattar på publika adresser). Leads-fliken kan visa en badge med antal
 * leads kvar i tratten.
 *
 * Startupkompassen låg t.o.m. 2026-12 som flikar under Marknadsverktyg.
 * Enkäter byggs under Marknadsverktyg → Utvärdering — inte här.
 */
export function buildKompassTabs(opts: { leadsBadge?: number } = {}): PageTab[] {
  return [
    { id: 'dashboard', label: 'Dashboard', href: '/startupkompassen' },
    { id: 'analys', label: 'Analys', href: '/startupkompassen/analysis' },
    { id: 'leads', label: 'Leads', href: '/startupkompassen/leads', badge: opts.leadsBadge },
    { id: 'moduler', label: 'Moduler', href: '/startupkompassen/admin/modules' }
  ];
}
