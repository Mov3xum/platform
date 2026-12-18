import { redirect } from 'next/navigation';
import { getServerPb, requireUser } from '@/lib/auth.server';
import { canAccessModuleForUser, hasRole } from '@/lib/rbac';
import { PageShell } from '@/components/PageShell';
import { buildInflodeTabs } from '../../_tabs';
import { ensureEventRules, listEventRules } from '@/lib/events/rules';
import { BackLink } from '@/app/upphandlingar/ui';
import type { Role } from '@platform/shared';
import { RulesManager } from './RulesManager';

export const dynamic = 'force-dynamic';

const LEAD_ROLES: Role[] = ['admin', 'incubator_lead'];
const STAFF_ROLES: Role[] = ['admin', 'incubator_lead', 'coach', 'mentor'];

/**
 * Events → Rutiner (CLAUDE.md § 73): stegen varje event får i sin checklista
 * — när (dagar före/efter), villkoret som stänger steget av sig självt och
 * knappen steget får. Ledningen ändrar; övrig personal och observer läser.
 */
export default async function EventRutinerPage() {
  const user = await requireUser();
  if (!canAccessModuleForUser(user.roles, 'events', user.enabledModules)) redirect('/hem');
  if (!hasRole(user.roles, ['admin', 'incubator_lead', 'coach', 'mentor', 'observer'])) redirect('/chatt');
  const pb = await getServerPb();
  const canManage = hasRole(user.roles, LEAD_ROLES);
  const rules = hasRole(user.roles, STAFF_ROLES)
    ? await ensureEventRules(pb, user.tenant, user).catch(() => listEventRules(pb, user.tenant))
    : await listEventRules(pb, user.tenant);
  return (
    <PageShell
      title="Marknadsverktyg"
      tabs={buildInflodeTabs({ canAccess: (id) => canAccessModuleForUser(user.roles, id, user.enabledModules) })}
      meta={<BackLink href="/inflode/events" label="Events" />}
    >
      <div className="mx-auto w-full max-w-4xl space-y-4 py-6">
        <div>
          <h1 className="text-xl font-semibold text-foreground">Eventrutiner</h1>
          <p className="mt-1 text-sm text-foreground-muted">
            Stegen varje event får i sin checklista: save the date, inbjudan, påminnelse, utvärdering, körschema, incheckning, tack, inlägg och utfall. Varje steg blir ett kort i Mina uppgifter på rätt dag och stängs av sig självt när plattformen ser att det är gjort — ett utskick som gått, en påminnelse som skickats, ett utfall som markerats. Steg plattformen inte kan se markerar ni klara själva.
            {!canManage && ' Bara admin/incubator_lead kan ändra rutinerna.'}
          </p>
        </div>
        <RulesManager rules={rules} canManage={canManage} />
      </div>
    </PageShell>
  );
}
