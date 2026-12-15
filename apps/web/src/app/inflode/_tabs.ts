import type { PageTab } from '@/components/PageShell';

/**
 * Horisontell sektionsmeny för Marknadsverktyg (`/inflode`): **Events**
 * (eventflöde, deltagare och tratt, § 53), **Inbjudningar** (inbjudningar till
 * event med svar, § 53.5), **Kampanjer** (e-postutskick med mallar, spärrlista
 * och statistik, § 55), **Utvärdering** (enkäter till deltagare, bolag och
 * personal, § 47/§ 72) och **Community** (alumni och nätverk).
 *
 * Startupkompassen (dashboard, analys, leads och intag-moduler) är sedan
 * 2026-12 en egen post i sidmenyn (`/startupkompassen`, § 72).
 *
 * Varje flik hör till en modul (`inflode`, `events`, `community`) som har egen
 * behörighet. Skicka `canAccess` från sidor som fler roller än marknadsverktyget
 * når (Events/Community — t.ex. observer), så visas bara flikar användaren
 * faktiskt får öppna. Flikarna är UI-kurering; varje sida gatar själv.
 */
export const MARKETING_TABS: readonly { id: string; label: string; href: string; module: string }[] = [
  { id: 'events', label: 'Events', href: '/inflode/events', module: 'events' },
  { id: 'inbjudningar', label: 'Inbjudningar', href: '/inflode/inbjudningar', module: 'inflode' },
  { id: 'kampanjer', label: 'Kampanjer', href: '/inflode/kampanjer', module: 'inflode' },
  { id: 'utvardering', label: 'Utvärdering', href: '/inflode/utvardering', module: 'inflode' },
  { id: 'community', label: 'Community', href: '/inflode/community', module: 'community' }
];

export function buildInflodeTabs(
  opts: { canAccess?: (moduleId: string) => boolean } = {}
): PageTab[] {
  const canAccess = opts.canAccess ?? (() => true);
  return MARKETING_TABS.filter((t) => canAccess(t.module)).map((t) => ({ id: t.id, label: t.label, href: t.href }));
}
