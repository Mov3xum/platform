import 'server-only';
import {
  cleanHrText,
  formatHrSek,
  hasEmployeeBenefits,
  isHrId,
  normalizeWellnessClaim,
  validateHrUpload,
  validateWellnessInput,
  wellnessDeciders,
  wellnessFits,
  type WellnessClaim
} from '@platform/shared';
import { withDistributedLock } from '@/lib/distributed-lock';
import { getServerPbUrl } from '@/lib/pb-url';
import {
  getTenantRow,
  hrAudit,
  hrDbError,
  hrFail,
  hrNotify,
  hrOk,
  listTenantRows,
  nowIso,
  pbDate,
  personName,
  type HrContext,
  type HrStoreResult
} from './core.server';

/**
 * Personal (CLAUDE.md § 72) — friskvård.
 *
 * Bidraget per år bestäms av arbetsgivaren (Inställningar). Ett kvitto kan
 * aldrig godkännas över årets belopp — kontrollen görs på servern både när
 * kvittot lämnas in och när det godkänns. Kvittot är en skyddad fil som bara
 * personen själv och HR-ansvariga kan öppna.
 */

export async function loadWellnessClaims(ctx: HrContext): Promise<WellnessClaim[]> {
  const year = Number(ctx.today.slice(0, 4));
  const rows = await listTenantRows(ctx, 'wellness_claims', {
    filter: 'year >= {:from}',
    params: { from: year - 2 },
    sort: '-receipt_date'
  });
  return rows.map(normalizeWellnessClaim);
}

export function wellnessDecidersFor(ctx: HrContext, employeeId: string): string[] {
  return wellnessDeciders({ employeeId, hrManagers: ctx.settings.hrManagers, leadIds: ctx.leadIds });
}

export interface UploadedFile {
  name: string;
  type: string;
  size: number;
  blob: Blob;
}

export async function createWellnessClaim(
  ctx: HrContext,
  raw: Record<string, unknown>,
  file: UploadedFile | null
): Promise<HrStoreResult<WellnessClaim>> {
  const record = ctx.me;
  if (!record) return hrFail('Du finns inte i personalregistret ännu. Be HR lägga upp dig.');
  if (!hasEmployeeBenefits(record.employmentType)) return hrFail('Friskvård gäller inte för konsulter.');
  const allowance = ctx.settings.wellnessAmountSek;
  if (allowance <= 0) return hrFail('Friskvårdsbidragets belopp är inte bestämt ännu. HR sätter det under Inställningar.');
  const parsed = validateWellnessInput(raw, { today: ctx.today });
  if (!parsed.ok) return hrFail(parsed.error);
  const input = parsed.value;
  if (!file) return hrFail('Bifoga kvittot.');
  const upload = validateHrUpload(file);
  if (!upload.ok) return hrFail(upload.error);

  try {
    return await withDistributedLock(`hr:wellness:${ctx.viewer.id}`, async () => {
      const own = (await loadWellnessClaims(ctx)).filter((c) => c.user === ctx.viewer.id);
      const fits = wellnessFits(allowance, own, input.year, input.amountSek);
      if (!fits.ok) {
        return hrFail<WellnessClaim>(
          fits.remaining > 0
            ? `Du har ${formatHrSek(fits.remaining)} kvar av bidraget för ${input.year}. Begär högst det beloppet.`
            : `Bidraget för ${input.year} är redan använt.`
        );
      }
      const form = new FormData();
      form.set('tenant', ctx.viewer.tenant);
      form.set('user', ctx.viewer.id);
      form.set('year', String(input.year));
      form.set('amount_sek', String(input.amountSek));
      form.set('receipt_date', pbDate(input.receiptDate));
      form.set('description', input.description);
      form.set('status', 'pending');
      form.set('receipt', new File([file.blob], safeFilename(file.name, upload.value.mime), { type: upload.value.mime }));
      const row = await ctx.pb.collection('wellness_claims').create<Record<string, unknown>>(form);
      const claim = normalizeWellnessClaim(row);
      await hrAudit(ctx, 'create', 'wellness_claims', claim.id, 'status', { status: 'pending' });
      await hrNotify(
        ctx,
        'hr_wellness_claim',
        wellnessDecidersFor(ctx, ctx.viewer.id),
        { title: `${personName(ctx, ctx.viewer.id)} har lämnat in ett friskvårdskvitto`, href: '/personal/godkann' },
        { type: 'wellness_claims', id: claim.id }
      );
      return hrOk(claim);
    });
  } catch (err) {
    return hrDbError('wellness create', err);
  }
}

const EXT: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx'
};

/** Filnamnet som lagras: bara säkra tecken, rätt ändelse för typen. */
export function safeFilename(name: string, mime: string): string {
  const base = (name || 'fil')
    .replace(/\.[^.]*$/, '')
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  return `${base || 'fil'}.${EXT[mime] ?? 'bin'}`;
}

export async function decideWellnessClaim(
  ctx: HrContext,
  raw: { id?: unknown; decision?: unknown; note?: unknown }
): Promise<HrStoreResult<WellnessClaim>> {
  if (raw.decision !== 'approved' && raw.decision !== 'declined') return hrFail('Välj godkänn eller avslå.');
  const decision = raw.decision;
  const note = cleanHrText(raw.note, 500);
  if (decision === 'declined' && note.length < 3) return hrFail('Skriv en kort motivering när du avslår.');
  if (!isHrId(raw.id)) return hrFail('Kvittot finns inte.', 404);
  try {
    const row = await getTenantRow(ctx, 'wellness_claims', raw.id);
    if (!row) return hrFail('Kvittot finns inte.', 404);
    const claim = normalizeWellnessClaim(row);
    if (!wellnessDecidersFor(ctx, claim.user).includes(ctx.viewer.id)) {
      return hrFail('Du får inte besluta om det här kvittot.', 403);
    }
    return await withDistributedLock(`hr:wellness:${claim.user}`, async () => {
      const fresh = await getTenantRow(ctx, 'wellness_claims', claim.id);
      if (!fresh || normalizeWellnessClaim(fresh).status !== 'pending') {
        return hrFail<WellnessClaim>('Kvittot är redan avgjort.', 409);
      }
      if (decision === 'approved') {
        const own = (await loadWellnessClaims(ctx)).filter((c) => c.user === claim.user);
        const fits = wellnessFits(ctx.settings.wellnessAmountSek, own, claim.year, claim.amountSek, claim.id);
        if (!fits.ok) {
          return hrFail<WellnessClaim>(
            `Beloppet ryms inte i årets bidrag (${formatHrSek(fits.remaining)} kvar för ${claim.year}).`
          );
        }
      }
      const updated = await ctx.pb.collection('wellness_claims').update<Record<string, unknown>>(claim.id, {
        status: decision,
        decided_by: ctx.viewer.id,
        decided_at: nowIso(),
        decision_note: note
      });
      await hrAudit(ctx, 'update', 'wellness_claims', claim.id, 'status', { status: decision });
      await hrNotify(
        ctx,
        'hr_wellness_decision',
        [claim.user],
        {
          title: decision === 'approved' ? 'Ditt friskvårdskvitto är godkänt' : 'Ditt friskvårdskvitto avslogs',
          href: '/personal/friskvard'
        },
        { type: 'wellness_claims', id: claim.id }
      );
      return hrOk(normalizeWellnessClaim(updated));
    });
  } catch (err) {
    return hrDbError('wellness decide', err);
  }
}

export async function cancelWellnessClaim(ctx: HrContext, id: unknown): Promise<HrStoreResult<null>> {
  try {
    const row = await getTenantRow(ctx, 'wellness_claims', id);
    if (!row) return hrFail('Kvittot finns inte.', 404);
    const claim = normalizeWellnessClaim(row);
    if (claim.user !== ctx.viewer.id) return hrFail('Du kan bara ta tillbaka dina egna kvitton.', 403);
    if (claim.status !== 'pending') return hrFail('Kvittot är redan avgjort.', 409);
    await ctx.pb.collection('wellness_claims').update(claim.id, { status: 'cancelled' });
    await hrAudit(ctx, 'update', 'wellness_claims', claim.id, 'status', { status: 'cancelled' });
    return hrOk(null);
  } catch (err) {
    return hrDbError('wellness cancel', err);
  }
}

export interface OpenedFile {
  response: Response;
  filename: string;
  mime: string;
}

/** Hämtar en skyddad fil med superuserns fil-token. Anroparen har prövat åtkomsten. */
export async function fetchProtectedHrFile(
  ctx: HrContext,
  collection: string,
  id: string,
  filename: string
): Promise<Response> {
  const token = await ctx.pb.files.getToken();
  const base = getServerPbUrl().replace(/\/$/, '');
  return fetch(
    `${base}/api/files/${collection}/${id}/${encodeURIComponent(filename)}?token=${encodeURIComponent(token)}`,
    { cache: 'no-store' }
  );
}

/** Kvittot: personen själv eller den som får besluta om det. */
export async function openWellnessReceipt(ctx: HrContext, id: unknown): Promise<HrStoreResult<OpenedFile>> {
  try {
    const row = await getTenantRow(ctx, 'wellness_claims', id);
    if (!row) return hrFail('Kvittot finns inte.', 404);
    const claim = normalizeWellnessClaim(row);
    const allowed =
      claim.user === ctx.viewer.id || ctx.isHr || wellnessDecidersFor(ctx, claim.user).includes(ctx.viewer.id);
    if (!allowed) return hrFail('Åtkomst nekad.', 403);
    const filename = typeof row.receipt === 'string' ? row.receipt : '';
    if (!filename) return hrFail('Kvittot saknar fil.', 404);
    const response = await fetchProtectedHrFile(ctx, 'wellness_claims', claim.id, filename);
    if (!response.ok || !response.body) return hrFail('Filen kunde inte hämtas.', 502);
    return hrOk({
      response,
      filename: `friskvard-${claim.receiptDate}.${filename.split('.').pop() ?? 'pdf'}`,
      mime: response.headers.get('content-type') || 'application/octet-stream'
    });
  } catch (err) {
    return hrDbError('wellness receipt', err);
  }
}
