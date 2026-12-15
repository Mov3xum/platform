import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth.server';
import { canAccessModuleForUser } from '@/lib/rbac';
import { MARKETING_TABS } from './_tabs';

export const dynamic = 'force-dynamic';

/**
 * Marknadsverktygets startadress. Verktyget har ingen egen förstasida — den
 * som öppnar `/inflode` skickas till den första fliken hen når (Events,
 * annars Inbjudningar …). Dashboarden som låg här t.o.m. 2026-12 hör till
 * Startupkompassen och finns på `/startupkompassen` (CLAUDE.md § 72).
 */
export default async function MarketingToolsIndex() {
  const user = await requireUser();
  const first = MARKETING_TABS.find((t) => canAccessModuleForUser(user.roles, t.module, user.enabledModules));
  if (first) redirect(first.href);
  if (canAccessModuleForUser(user.roles, 'startupkompassen', user.enabledModules)) redirect('/startupkompassen');
  redirect('/hem');
}
