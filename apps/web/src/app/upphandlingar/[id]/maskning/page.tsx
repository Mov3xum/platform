import { notFound, redirect } from 'next/navigation';
import { getServerPb, requireUser } from '@/lib/auth.server';
import { canAccessModuleForUser } from '@/lib/rbac';
import { PageShell } from '@/components/PageShell';
import { CrumbLabels } from '@/components/proto/CrumbLabels';
import { getProcurement } from '@/lib/procurements/data';
import { listRedactions, loadRedactionUserNames } from '@/lib/redaction/store.server';
import { RedactionList, type RedactionListItem } from '@/components/redaction/RedactionList';
import { canCreateRedaction, canManageRedaction } from '@platform/shared';
import { BackLink, Notice } from '../../ui';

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
  const items: RedactionListItem[] = rows.map((r) => ({
    id: r.id,
    title: r.title,
    supplier: r.supplier ?? '',
    originalName: r.original_name ?? '',
    originalSize: r.original_size ?? 0,
    pageCount: r.page_count,
    maskCount: r.masks.length,
    status: r.status,
    created: r.created ?? '',
    createdByName: r.created_by ? names.get(r.created_by) ?? null : null,
    canManage: canManageRedaction(viewer, r)
  }));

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
        <details className="rounded-2xl border border-default bg-surface p-4 text-sm text-foreground-muted">
          <summary className="cursor-pointer font-semibold text-foreground">Så blir den maskade filen säker</summary>
          <ul className="mt-3 list-disc space-y-1.5 pl-5">
            <li>Den maskade filen byggs från noll och består bara av bilder av sidorna. Ingen text, inga lager och ingen del av originalfilen följer med.</li>
            <li>Servern målar över de maskerade ytorna i bildens pixlar innan filen skapas. Det som låg under en ruta finns inte i filen.</li>
            <li>Den färdiga filen kontrolleras innan den sparas: ingen läsbar text, inga bilagor eller kommentarer, och varje maskerad yta helsvart. Går kontrollen inte igenom sparas ingen fil.</li>
            <li>Originalen ligger som skyddade filer. De syns bara för ledningen, den som lade upp handlingen och de kollegor som fått åtkomst, och de skickas aldrig till AI.</li>
            <li>Den maskade filen går inte att söka eller markera text i. Word- och Excel-filer sparas som PDF innan de läggs upp.</li>
          </ul>
        </details>
        <RedactionList procurementId={procurement.id} items={items} />
      </div>
    </PageShell>
  );
}
