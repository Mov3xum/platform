import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getServerPb, requireUser } from '@/lib/auth.server';
import { canAccessModuleForUser, hasRole } from '@/lib/rbac';
import { requestOrigin } from '@/lib/request-origin';
import { PageShell } from '@/components/PageShell';
import { chatAgentHref, groupContentInbox, newsletterChatPrompt, type Role } from '@platform/shared';
import { loadCommAgents } from '@/lib/communication/data';
import { listContentItems, loadContentSuggestions } from '@/lib/content-items/data';
import { QUIET } from '../ui';
import { InboxView } from './InboxView';

export const dynamic = 'force-dynamic';

const EDITOR_ROLES: Role[] = ['admin', 'incubator_lead', 'coach', 'mentor'];

/**
 * Kommunikation → Nyhetsbrev (CLAUDE.md § 74): inkorgen med nya tips,
 * förslag ur plattformen (kommande event, bolagsnytt) och det som valts till
 * nästa nummer. "Skapa nästa nummer" öppnar chatten med agenten för
 * nyhetsbrevsunderlag och de valda posterna som underlag; chatten skriver
 * utkastet och skapar utskicket, människan väljer mottagare och skickar.
 */
export default async function NyhetsbrevPage() {
  const user = await requireUser();
  if (!canAccessModuleForUser(user.roles, 'kommunikation', user.enabledModules)) redirect('/hem');
  const pb = await getServerPb();
  const canManage = hasRole(user.roles, EDITOR_ROLES);

  const [list, agents, origin] = await Promise.all([listContentItems(pb, user.tenant), canManage ? loadCommAgents(pb, user.tenant) : null, requestOrigin()]);
  const now = new Date();
  const groups = groupContentInbox(list.items, now);
  const { suggestions, notices } = list.missing ? { suggestions: [], notices: [] } : await loadContentSuggestions(pb, user.tenant, list.items, now);

  const agent = agents?.get('comm_nyhetsbrev');
  const chatHref = canManage && agent?.active && groups.picked.length > 0 ? chatAgentHref(agent.id, newsletterChatPrompt(groups.picked.length)) : null;
  const publicUrl = user.tenantSlug && origin ? `${origin}/tips/${encodeURIComponent(user.tenantSlug)}` : null;

  return (
    <PageShell title="Nyhetsbrev">
      <div className="w-full max-w-[1280px] space-y-8 py-6">
        <header className="space-y-3">
          <Link href="/kommunikation#nyhetsbrev" className={`text-[13px] ${QUIET}`}>
            ← Kommunikation
          </Link>
          <h2 className="max-w-2xl font-heading text-[28px] font-semibold leading-tight text-foreground">Underlag till nästa nyhetsbrev</h2>
          <p className="max-w-2xl text-[14px] leading-relaxed text-foreground-muted">
            Tips från kollegor, bolag och tipssidan hamnar här, tillsammans med förslag ur plattformen. Välj det som ska
            med, så skriver chatten utkastet och lägger det i Kampanjer — du väljer mottagare och skickar.
          </p>
        </header>
        <InboxView
          groups={groups}
          suggestions={suggestions}
          canManage={canManage}
          agentMissing={canManage && !agent?.active}
          chatHref={chatHref}
          publicUrl={publicUrl}
          notices={[...(list.error ? [list.error] : []), ...notices]}
        />
      </div>
    </PageShell>
  );
}
