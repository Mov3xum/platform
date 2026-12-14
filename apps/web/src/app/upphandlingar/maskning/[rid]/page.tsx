import { notFound, redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth.server';
import { canAccessModuleForUser } from '@/lib/rbac';
import { PageShell } from '@/components/PageShell';
import { getRedaction } from '@/lib/redaction/store.server';
import { canCreateRedaction, redactionCaseHref } from '@platform/shared';
import { BackLink, Notice } from '../../ui';
import { RedactionCaseView } from '../shared';

export const dynamic = 'force-dynamic';

/** Ett fristående maskningsärende — utan upphandling (CLAUDE.md § 71). */
export default async function FristaendeMaskningArendePage({ params }: { params: Promise<{ rid: string }> }) {
  const { rid } = await params;
  const user = await requireUser();
  if (!canAccessModuleForUser(user.roles, 'upphandlingar', user.enabledModules)) redirect('/hem');
  if (!canCreateRedaction(user.roles)) redirect('/upphandlingar');

  const viewer = { id: user.id, tenant: user.tenant, roles: user.roles };
  const loaded = await getRedaction(viewer, rid);
  if (!loaded.ok) {
    if (loaded.status === 404) notFound();
    return (
      <PageShell title="Maskning" actions={<BackLink href="/upphandlingar/maskning" label="Alla handlingar" />}>
        <Notice kind="error">{loaded.error}</Notice>
      </PageShell>
    );
  }
  const row = loaded.value;
  // Ett ärende som hör till en upphandling visas under den.
  if (row.procurement) redirect(redactionCaseHref(row.procurement, row.id));
  return <RedactionCaseView viewer={viewer} row={row} procurementTitle={null} />;
}
