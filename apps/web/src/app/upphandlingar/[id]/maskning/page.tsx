import { notFound, redirect } from 'next/navigation';
import { getServerPb, requireUser } from '@/lib/auth.server';
import { canAccessModuleForUser } from '@/lib/rbac';
import { PageShell } from '@/components/PageShell';
import { CrumbLabels } from '@/components/proto/CrumbLabels';
import { getProcurement } from '@/lib/procurements/data';
import { listRedactions, loadRedactionUserNames } from '@/lib/redaction/store.server';
import { RedactionList } from '@/components/redaction/RedactionList';
import { canCreateRedaction } from '@platform/shared';
import { BackLink, Notice } from '../../ui';
import { RedactionSafetyFacts, toRedactionListItems } from '../../maskning/shared';

export const dynamic = 'force-dynamic';

/**
 * Maskning av anbud och andra handlingar i en upphandling (CLAUDE.md § 71).
 * Ärendena syns bara för ledningen, den som lade upp handlingen och de
 * kollegor som fått åtkomst.
 */
export default async function MaskningPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser();
  if (!canAccessModuleForUser(user.roles, 'upphandlingar', user.enabledModules)) redirect('/hem');
  if (!canCreateRedaction(user.roles)) redirect(`/upphandlingar/${id}`);
  const pb = await getServerPb();
  const procurement = await getProcurement(pb, user.tenant, id);
  if (!procurement) notFound();

  const viewer = { id: user.id, tenant: user.tenant, roles: user.roles };
  const { rows, error } = await listRedactions(viewer, procurement.id);
  const names = await loadRedactionUserNames(viewer, rows.map((r) => r.created_by ?? ''));
  const items = toRedactionListItems(viewer, rows, names, new Map());

  return (
    <PageShell
      title="Maskning"
      meta={<span className="text-sm text-foreground-subtle">{procurement.title}</span>}
      actions={<BackLink href={`/upphandlingar/${procurement.id}`} label="Upphandlingen" />}
    >
      <CrumbLabels
        labels={{
          [`/upphandlingar/${procurement.id}`]: procurement.title,
          [`/upphandlingar/${procurement.id}/maskning`]: 'Maskning'
        }}
      />
      <div className="space-y-5">
        {error && <Notice kind="error">{error}</Notice>}
        <RedactionSafetyFacts />
        <RedactionList procurementId={procurement.id} items={items} />
      </div>
    </PageShell>
  );
}
