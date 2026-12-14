import { notFound, redirect } from 'next/navigation';
import { getServerPb, requireUser } from '@/lib/auth.server';
import { canAccessModuleForUser } from '@/lib/rbac';
import { PageShell } from '@/components/PageShell';
import { CrumbLabels } from '@/components/proto/CrumbLabels';
import { getProcurement } from '@/lib/procurements/data';
import { getRedaction, listShareCandidates, loadRedactionUserNames } from '@/lib/redaction/store.server';
import { RedactionEditor } from '@/components/redaction/RedactionEditor';
import { RedactionResult } from '@/components/redaction/RedactionResult';
import { ProcessingNotice } from '@/components/redaction/ProcessingNotice';
import { REDACTION_STATUS_LABELS, canCreateRedaction, canManageRedaction } from '@platform/shared';
import { BackLink, Notice } from '../../../ui';

export const dynamic = 'force-dynamic';

/** Ett maskningsärende: editorn medan arbetet pågår, den färdiga filen när den är skapad. */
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
  if (row.procurement !== procurement.id) notFound();
  const canManage = canManageRedaction(viewer, row);
  const listHref = `/upphandlingar/${procurement.id}/maskning`;

  const [colleagues, names] = await Promise.all([
    row.status !== 'done' && canManage ? listShareCandidates(viewer) : Promise.resolve([]),
    row.finalized_by ? loadRedactionUserNames(viewer, [row.finalized_by]) : Promise.resolve(new Map<string, string>())
  ]);

  return (
    <PageShell
      title={row.title}
      meta={
        <span className="text-sm text-foreground-subtle">
          {[row.supplier || null, `${row.page_count} sidor`, REDACTION_STATUS_LABELS[row.status]].filter(Boolean).join(' · ')}
        </span>
      }
      actions={<BackLink href={listHref} label="Alla handlingar" />}
    >
      <CrumbLabels
        labels={{
          [`/upphandlingar/${procurement.id}`]: procurement.title,
          [listHref]: 'Maskning',
          [`${listHref}/${row.id}`]: row.title
        }}
      />
      {row.status === 'done' ? (
        <RedactionResult
          redaction={{
            id: row.id,
            procurementId: procurement.id,
            outputName: row.output_name || 'maskad.pdf',
            outputSize: row.output_size ?? 0,
            masks: row.output_masks,
            report: row.report,
            finalizedAt: row.finalized_at ?? '',
            finalizedByName: row.finalized_by ? names.get(row.finalized_by) ?? null : null,
            canManage
          }}
        />
      ) : row.status === 'processing' ? (
        <ProcessingNotice redactionId={row.id} />
      ) : (
        <RedactionEditor
          redaction={{
            id: row.id,
            procurementId: procurement.id,
            title: row.title,
            pageCount: row.page_count,
            masks: row.masks,
            canManage,
            sharedWith: row.shared_with
          }}
          colleagues={colleagues}
        />
      )}
    </PageShell>
  );
}
