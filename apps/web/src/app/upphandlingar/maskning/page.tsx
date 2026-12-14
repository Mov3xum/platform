import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth.server';
import { canAccessModuleForUser } from '@/lib/rbac';
import { PageShell } from '@/components/PageShell';
import { CrumbLabels } from '@/components/proto/CrumbLabels';
import {
  listRedactions,
  loadProcurementTitles,
  loadRedactionUserNames,
  redactionRetentionDays
} from '@/lib/redaction/store.server';
import { RedactionList } from '@/components/redaction/RedactionList';
import { canCreateRedaction } from '@platform/shared';
import { BackLink, Notice } from '../ui';
import { RedactionSafetyFacts, toRedactionListItems } from './shared';

export const dynamic = 'force-dynamic';

/**
 * Maskning av anbud och andra handlingar (CLAUDE.md § 71) — alla ärenden
 * användaren får se, även de som inte hör till en upplagd upphandling.
 * Härifrån läggs fristående handlingar upp, och ett påhittat provanbud kan
 * skapas för att prova flödet.
 */
export default async function MaskningAllaPage() {
  const user = await requireUser();
  if (!canAccessModuleForUser(user.roles, 'upphandlingar', user.enabledModules)) redirect('/hem');
  if (!canCreateRedaction(user.roles)) redirect('/upphandlingar');

  const viewer = { id: user.id, tenant: user.tenant, roles: user.roles };
  const { rows, error } = await listRedactions(viewer, null);
  const [names, titles] = await Promise.all([
    loadRedactionUserNames(viewer, rows.map((r) => r.created_by ?? '')),
    loadProcurementTitles(viewer, rows.map((r) => r.procurement))
  ]);
  const items = toRedactionListItems(viewer, rows, names, titles);
  const days = redactionRetentionDays();

  return (
    <PageShell
      title="Maskning av anbud"
      meta={<span className="text-sm text-foreground-subtle">Maska handlingar inför utlämnande</span>}
      actions={<BackLink href="/upphandlingar" label="Upphandlingar" />}
    >
      <CrumbLabels labels={{ '/upphandlingar/maskning': 'Maskning' }} />
      <div className="space-y-5">
        {error && <Notice kind="error">{error}</Notice>}
        <RedactionSafetyFacts />
        <RedactionList procurementId={null} items={items} showSample />
        <p className="text-xs text-foreground-subtle">
          Handlingar som läggs upp här hör inte till någon upphandling. Öppna en upphandling och välj Maskning av anbud för att samla
          dem där.{' '}
          {days
            ? `Ett ärende tas bort automatiskt ${days} dagar efter senaste ändring om det inte markerats Behåll.`
            : 'Ärenden tas inte bort automatiskt.'}
        </p>
      </div>
    </PageShell>
  );
}
