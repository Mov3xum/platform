import { notFound, redirect } from 'next/navigation';
import { getServerPb, requireUser } from '@/lib/auth.server';
import { canAccessModuleForUser } from '@/lib/rbac';
import { PageShell } from '@/components/PageShell';
import { getProcurement } from '@/lib/procurements/data';
import { getRedaction } from '@/lib/redaction/store.server';
import { canCreateRedaction, redactionCaseHref } from '@platform/shared';
import { BackLink, Notice } from '../../../ui';
import { RedactionCaseView } from '../../../maskning/shared';

export const dynamic = 'force-dynamic';

/** Ett maskningsärende under en upphandling (CLAUDE.md § 71). */
export default async function MaskningArendePage({ params }: { params: Promise<{ id: string; rid: string }> }) {
  const { id, rid } = await params;
  const user = await requireUser();
  if (!canAccessModuleForUser(user.roles, 'upphandlingar', user.enabledModules)) redirect('/hem');
  if (!canCreateRedaction(user.roles)) redirect(`/upphandlingar/${id}`);
  const pb = await getServerPb();
  const procurement = await getProcurement(pb, user.tenant, id);
  if (!procurement) notFound();

  const viewer = { id: user.id, tenant: user.tenant, roles: user.roles };
  const loaded = await getRedaction(viewer, rid);
  if (!loaded.ok) {
    if (loaded.status === 404) notFound();
    return (
      <PageShell title="Maskning" actions={<BackLink href={`/upphandlingar/${procurement.id}/maskning`} label="Alla handlingar" />}>
        <Notice kind="error">{loaded.error}</Notice>
      </PageShell>
    );
  }
  const row = loaded.value;
  // Ärendet visas på sin egen adress: under sin upphandling eller fristående.
  if (row.procurement !== procurement.id) redirect(redactionCaseHref(row.procurement, row.id));
  return <RedactionCaseView viewer={viewer} row={row} procurementTitle={procurement.title} />;
}
