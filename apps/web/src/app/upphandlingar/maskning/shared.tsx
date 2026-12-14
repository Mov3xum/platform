import type { ReactNode } from 'react';
import {
  REDACTION_STATUS_LABELS,
  canManageRedaction,
  canManageRegister,
  redactionCaseHref,
  redactionExpiryDate,
  redactionClaimView,
  redactionListHref,
  type Role
} from '@platform/shared';
import { PageShell } from '@/components/PageShell';
import { CrumbLabels } from '@/components/proto/CrumbLabels';
import {
  listShareCandidates,
  loadRedactionUserNames,
  redactionRetentionDays,
  type RedactionRow
} from '@/lib/redaction/store.server';
import { RedactionEditor } from '@/components/redaction/RedactionEditor';
import { isRedactionAiEnabled } from '@/lib/ai/redaction-suggest';
import { lawVersionLine } from '@/lib/redaction/law/corpus';
import { RedactionResult } from '@/components/redaction/RedactionResult';
import { ProcessingNotice } from '@/components/redaction/ProcessingNotice';
import type { RedactionListItem } from '@/components/redaction/RedactionList';
import { BackLink } from '../ui';

/**
 * Delat mellan upphandlingens maskningssidor och de fristående
 * (CLAUDE.md § 71) — en vy, två sökvägar.
 */
export interface RedactionPageViewer {
  id: string;
  tenant: string;
  roles: Role[];
}

/** Förklaringen som visas hopfälld ovanför listan. */
export function RedactionSafetyFacts(): ReactNode {
  return (
    <details className="rounded-2xl border border-default bg-surface p-4 text-sm text-foreground-muted">
      <summary className="cursor-pointer font-semibold text-foreground">Så blir den maskade filen säker</summary>
      <ul className="mt-3 list-disc space-y-1.5 pl-5">
        <li>Den maskade filen byggs från noll och består bara av bilder av sidorna. Ingen text, inga lager och ingen del av originalfilen följer med.</li>
        <li>Servern målar över de maskerade ytorna i bildens pixlar innan filen skapas. Det som låg under en ruta finns inte i filen.</li>
        <li>Den färdiga filen kontrolleras innan den sparas: ingen läsbar text, inga bilagor eller kommentarer, och varje maskerad yta helsvart. Går kontrollen inte igenom sparas ingen fil.</li>
        <li>Originalen ligger som skyddade filer. De syns bara för ledningen, den som lade upp handlingen och de kollegor som fått åtkomst.</li>
        <li>AI används bara om du själv trycker på Hämta förslag i ett ärende. Då skickas sidornas text till Mistral (EU), med personnummer överskrivna. Förslagen maskas inte förrän du godkänner dem, och den maskade filen skapas och kontrolleras på samma sätt med eller utan AI.</li>
        <li>Den maskade filen går inte att söka eller markera text i. Word- och Excel-filer sparas som PDF innan de läggs upp.</li>
      </ul>
    </details>
  );
}

export function toRedactionListItems(
  viewer: RedactionPageViewer,
  rows: readonly RedactionRow[],
  names: Map<string, string>,
  procurementTitles: Map<string, string>
): RedactionListItem[] {
  const days = redactionRetentionDays();
  return rows.map((r) => ({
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
    canManage: canManageRedaction(viewer, r),
    procurementId: r.procurement,
    procurementTitle: r.procurement ? procurementTitles.get(r.procurement) ?? null : null,
    expiresOn: redactionExpiryDate(r, days)
  }));
}

/** Ett ärende: editorn medan arbetet pågår, den färdiga filen när den är skapad. */
export async function RedactionCaseView({
  viewer,
  row,
  procurementTitle
}: {
  viewer: RedactionPageViewer;
  row: RedactionRow;
  /** Upphandlingens titel när ärendet hör till en upphandling. */
  procurementTitle: string | null;
}) {
  const canManage = canManageRedaction(viewer, row);
  const listHref = redactionListHref(row.procurement);
  const days = redactionRetentionDays();
  const [colleagues, names] = await Promise.all([
    row.status !== 'done' && canManage ? listShareCandidates(viewer) : Promise.resolve([]),
    row.finalized_by ? loadRedactionUserNames(viewer, [row.finalized_by]) : Promise.resolve(new Map<string, string>())
  ]);

  const labels: Record<string, string> = {
    [listHref]: 'Maskning',
    [redactionCaseHref(row.procurement, row.id)]: row.title
  };
  if (row.procurement && procurementTitle) labels[`/upphandlingar/${row.procurement}`] = procurementTitle;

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
      <CrumbLabels labels={labels} />
      {row.status === 'done' ? (
        <RedactionResult
          redaction={{
            id: row.id,
            listHref,
            outputName: row.output_name || 'maskad.pdf',
            outputSize: row.output_size ?? 0,
            masks: row.output_masks,
            report: row.report,
            finalizedAt: row.finalized_at ?? '',
            finalizedByName: row.finalized_by ? names.get(row.finalized_by) ?? null : null,
            canManage,
            canLogDisclosure: canManageRegister(viewer.roles),
            disclosedAt: row.disclosed_at ?? '',
            disclosureCount: row.disclosure_count,
            keep: row.keep,
            expiresOn: redactionExpiryDate(row, days),
            retentionDays: days
          }}
        />
      ) : row.status === 'processing' ? (
        <ProcessingNotice redactionId={row.id} />
      ) : (
        <RedactionEditor
          redaction={{
            id: row.id,
            title: row.title,
            pageCount: row.page_count,
            masks: row.masks,
            suggestions: row.suggestions,
            aiEnabled: isRedactionAiEnabled(),
            aiSuggestedAt: row.ai_suggested_at ?? '',
            claims: row.claims.map(redactionClaimView),
            instructions: row.instructions,
            lawVersion: lawVersionLine(),
            canManage,
            sharedWith: row.shared_with
          }}
          colleagues={colleagues}
        />
      )}
    </PageShell>
  );
}
