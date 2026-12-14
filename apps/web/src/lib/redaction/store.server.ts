import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import type PocketBase from 'pocketbase';
import {
  REDACTION_MAX_ORIGINAL_BYTES,
  REDACTION_MAX_OUTPUT_BYTES,
  REDACTION_MAX_PAGES,
  REDACTION_MAX_PAGE_PNG_BYTES,
  canAccessRedaction,
  canCreateRedaction,
  canManageRedaction,
  cleanRedactionText,
  isRedactionDpi,
  maskedFilename,
  masksForPage,
  normalizeRedactionMasks,
  normalizeRedactionReport,
  normalizeRedactionStatus,
  type RedactionMask,
  type RedactionReport,
  type RedactionStatus,
  type RedactionViewer,
  type Role
} from '@platform/shared';
import { getSuperuserPb } from '@/lib/integrations/credentials';
import { getServerPbUrl } from '@/lib/pb-url';
import { withDistributedLock } from '@/lib/distributed-lock';
import { logAgentAction } from '@/lib/core/write/audit';
import type { Actor } from '@/lib/core/write/types';
import {
  RasterError,
  burnRects,
  countUnmaskedPixels,
  decodePagePart,
  decodePngToRgb,
  encodePagePart,
  inflatePagePart,
  pixelRectsFor,
  validPageSize,
  type PagePart
} from './raster';
import { buildMaskedPdf } from './pdf-build';
import { countPdfPages, verifyMaskedPdf } from './pdf-verify';

/**
 * Maskning av anbud (CLAUDE.md § 71) — ENDA läs- och skrivvägen.
 *
 * Kollektionens skrivregler är null: allt skrivs med den cachade superusern
 * EFTER att åtkomsten prövats här (`canAccessRedaction` — samma villkor som
 * list/view-regeln). Kedjan original → mellanlagrade sidor → maskad fil kan
 * därför inte påverkas via PocketBases API.
 *
 * Den maskade filen:
 *  1. webbläsaren renderar varje sida till en bild och skickar den hit,
 *  2. servern avkodar bilden till råa pixlar och målar SJÄLV över de
 *     maskerade ytorna (maskningarna läses ur ärendet, inte ur anropet),
 *  3. sidorna mellanlagras som skyddade filer som bara servern kan skriva,
 *  4. filen byggs från noll av enbart dessa pixlar,
 *  5. den färdiga filen läses in med ett annat bibliotek och kontrolleras:
 *     en bild per sida, ingen text, inga bilagor, varje maskerad yta svart.
 * Går kontrollen inte igenom sparas ingen fil.
 *
 * Loggar och audit-rader bär id, status och antal — aldrig filnamn, titel,
 * anbudsgivare eller innehåll. Före tilldelningsbeslutet är även VILKA som
 * lämnat anbud en skyddad uppgift, och audit-loggen kan läsas av chatten.
 */

export const REDACTIONS = 'procurement_redactions';

export const REDACTION_MIGRATION_HINT =
  'Maskningen saknas i databasen — kör migration 1700000235 (eller workflowen "Sync PocketBase").';
const NO_SUPERUSER =
  'Servern kan inte hantera maskningen: POCKETBASE_SUPERUSER_EMAIL/PASSWORD saknas på web-appen.';

export interface RedactionRow {
  id: string;
  tenant: string;
  procurement: string;
  title: string;
  supplier?: string;
  status: RedactionStatus;
  original: string;
  original_name?: string;
  original_size?: number;
  original_sha256?: string;
  page_count: number;
  masks: RedactionMask[];
  export_rev?: string;
  export_dpi?: number;
  parts: string[];
  output?: string;
  output_name?: string;
  output_size?: number;
  output_sha256?: string;
  output_masks: RedactionMask[];
  report: RedactionReport | null;
  finalized_at?: string;
  finalized_by?: string;
  created_by?: string;
  shared_with: string[];
  created?: string;
  updated?: string;
}

export interface RedactionUser {
  id: string;
  tenant: string;
  roles: Role[];
}

export type StoreResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

function fail<T>(status: number, error: string): StoreResult<T> {
  return { ok: false, status, error };
}

function okResult<T>(value: T): StoreResult<T> {
  return { ok: true, value };
}

function statusOf(err: unknown): number | undefined {
  return (err as { status?: number } | null)?.status;
}

function viewerOf(user: RedactionUser): RedactionViewer {
  return { id: user.id, tenant: user.tenant, roles: user.roles };
}

function actorOf(user: RedactionUser): Actor {
  return { kind: 'user', id: user.id, tenant: user.tenant, roles: user.roles };
}

function toRow(raw: Record<string, unknown>): RedactionRow {
  const pageCount = Number(raw.page_count) || 0;
  const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x)).filter(Boolean) : []);
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  return {
    id: str(raw.id),
    tenant: str(raw.tenant),
    procurement: str(raw.procurement),
    title: str(raw.title),
    supplier: str(raw.supplier),
    status: normalizeRedactionStatus(raw.status),
    original: str(raw.original),
    original_name: str(raw.original_name),
    original_size: Number(raw.original_size) || 0,
    original_sha256: str(raw.original_sha256),
    page_count: pageCount,
    masks: normalizeRedactionMasks(raw.masks, pageCount).masks,
    export_rev: str(raw.export_rev),
    export_dpi: Number(raw.export_dpi) || 0,
    parts: list(raw.parts),
    output: str(raw.output),
    output_name: str(raw.output_name),
    output_size: Number(raw.output_size) || 0,
    output_sha256: str(raw.output_sha256),
    output_masks: normalizeRedactionMasks(raw.output_masks, pageCount).masks,
    report: normalizeRedactionReport(raw.report),
    finalized_at: str(raw.finalized_at),
    finalized_by: str(raw.finalized_by),
    created_by: str(raw.created_by),
    shared_with: list(raw.shared_with),
    created: str(raw.created),
    updated: str(raw.updated)
  };
}

async function superuser(): Promise<PocketBase | null> {
  const su = await getSuperuserPb();
  return su.ok ? su.pb : null;
}

function describeReadError(err: unknown): string {
  return statusOf(err) === 404 ? REDACTION_MIGRATION_HINT : 'Kunde inte läsa maskningen.';
}

/** Läser ett ärende och prövar åtkomsten. `null` = finns inte eller får inte ses. */
async function loadForUser(
  su: PocketBase,
  user: RedactionUser,
  id: string
): Promise<RedactionRow | null> {
  if (!/^[a-z0-9]{10,20}$/i.test(id)) return null;
  let raw: Record<string, unknown>;
  try {
    raw = await su.collection(REDACTIONS).getOne<Record<string, unknown>>(id);
  } catch {
    return null;
  }
  const row = toRow(raw);
  return canAccessRedaction(viewerOf(user), row) ? row : null;
}

export async function getRedaction(user: RedactionUser, id: string): Promise<StoreResult<RedactionRow>> {
  const su = await superuser();
  if (!su) return fail(503, NO_SUPERUSER);
  const row = await loadForUser(su, user, id);
  return row ? okResult(row) : fail(404, 'Ärendet hittades inte.');
}

export interface RedactionListing {
  rows: RedactionRow[];
  error: string | null;
}

/** Upphandlingens maskningsärenden som användaren får se, nyast först. */
export async function listRedactions(user: RedactionUser, procurementId: string): Promise<RedactionListing> {
  const su = await superuser();
  if (!su) return { rows: [], error: NO_SUPERUSER };
  try {
    const res = await su.collection(REDACTIONS).getList<Record<string, unknown>>(1, 200, {
      filter: su.filter('tenant = {:t} && procurement = {:p}', { t: user.tenant, p: procurementId }),
      fields:
        'id,tenant,procurement,title,supplier,status,original,original_name,original_size,page_count,masks,output,output_name,output_size,report,finalized_at,created_by,shared_with,created,updated'
    });
    const rows = res.items
      .map(toRow)
      .filter((row) => canAccessRedaction(viewerOf(user), row))
      .sort((a, b) => (b.created ?? '').localeCompare(a.created ?? ''));
    return { rows, error: null };
  } catch (err) {
    console.error('[redaction] list failed', { tenant: user.tenant, status: statusOf(err) });
    return { rows: [], error: describeReadError(err) };
  }
}

/** Typbrygga: en Uint8Array duger som fildel utan att kopieras. */
function asBlobPart(bytes: Uint8Array): BlobPart {
  return bytes as unknown as BlobPart;
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function isPdf(bytes: Uint8Array): boolean {
  // "%PDF-" inom de första 1024 byten (vissa filer har skräp före huvudet).
  const head = Buffer.from(bytes.subarray(0, 1024)).toString('latin1');
  return head.includes('%PDF-');
}

export interface CreateRedactionInput {
  procurementId: string;
  title: string;
  supplier: string;
  filename: string;
  bytes: Uint8Array;
}

export async function createRedaction(
  userPb: PocketBase,
  user: RedactionUser,
  input: CreateRedactionInput
): Promise<StoreResult<RedactionRow>> {
  if (!canCreateRedaction(user.roles)) return fail(403, 'Du har inte behörighet att maska handlingar.');
  const su = await superuser();
  if (!su) return fail(503, NO_SUPERUSER);

  if (input.bytes.length === 0) return fail(400, 'Filen är tom.');
  if (input.bytes.length > REDACTION_MAX_ORIGINAL_BYTES) return fail(413, 'Filen är för stor (max 30 MB).');
  if (!isPdf(input.bytes)) return fail(400, 'Bara PDF-filer kan maskas. Spara Word- och Excel-filer som PDF först.');

  // Upphandlingen måste finnas i användarens tenant.
  try {
    const p = await su.collection('procurements').getOne<{ id: string; tenant: string }>(input.procurementId, { fields: 'id,tenant' });
    if (p.tenant !== user.tenant) return fail(404, 'Upphandlingen hittades inte.');
  } catch {
    return fail(404, 'Upphandlingen hittades inte.');
  }

  let pageCount: number;
  try {
    pageCount = await countPdfPages(input.bytes);
  } catch (err) {
    const name = (err as { name?: string } | null)?.name ?? '';
    return fail(
      400,
      name === 'PasswordException'
        ? 'PDF-filen är lösenordsskyddad. Ta bort lösenordet och ladda upp den igen.'
        : 'PDF-filen kunde inte läsas. Kontrollera att den går att öppna och försök igen.'
    );
  }
  if (pageCount < 1) return fail(400, 'PDF-filen har inga sidor.');
  if (pageCount > REDACTION_MAX_PAGES) {
    return fail(400, `PDF-filen har ${pageCount} sidor (max ${REDACTION_MAX_PAGES}). Dela upp den i flera filer.`);
  }

  const filename = cleanRedactionText(input.filename, 200) || 'handling.pdf';
  const title = cleanRedactionText(input.title, 200) || filename.replace(/\.pdf$/i, '');
  const fd = new FormData();
  fd.append('tenant', user.tenant);
  fd.append('procurement', input.procurementId);
  fd.append('title', title);
  fd.append('supplier', cleanRedactionText(input.supplier, 200));
  fd.append('status', 'draft');
  fd.append('original', new File([asBlobPart(input.bytes)], 'original.pdf', { type: 'application/pdf' }));
  fd.append('original_name', filename);
  fd.append('original_size', String(input.bytes.length));
  fd.append('original_sha256', sha256(input.bytes));
  fd.append('page_count', String(pageCount));
  fd.append('masks', '[]');
  fd.append('created_by', user.id);

  try {
    const created = await su.collection(REDACTIONS).create<Record<string, unknown>>(fd);
    const row = toRow(created);
    await logAgentAction(userPb, {
      actor: actorOf(user),
      action_type: 'create',
      collection: REDACTIONS,
      record_id: row.id,
      after_value: { procurement: row.procurement, pages: row.page_count }
    });
    return okResult(row);
  } catch (err) {
    const data = (err as { response?: { data?: Record<string, unknown> } }).response?.data ?? {};
    console.error('[redaction] create failed', { tenant: user.tenant, status: statusOf(err), fields: Object.keys(data) });
    return fail(statusOf(err) === 404 ? 503 : 500, statusOf(err) === 404 ? REDACTION_MIGRATION_HINT : 'Kunde inte spara filen.');
  }
}

/** Sparar maskningarna i ett pågående ärende. */
export async function saveRedactionMasks(
  user: RedactionUser,
  id: string,
  masksInput: unknown
): Promise<StoreResult<{ masks: RedactionMask[]; dropped: number }>> {
  const su = await superuser();
  if (!su) return fail(503, NO_SUPERUSER);
  const row = await loadForUser(su, user, id);
  if (!row) return fail(404, 'Ärendet hittades inte.');
  if (row.status === 'processing') return fail(409, 'En maskad fil skapas just nu. Vänta tills den är klar eller avbryt.');
  if (row.status !== 'draft') return fail(409, 'Ärendet har redan en maskad fil. Öppna det för ändring först.');
  const { masks, dropped } = normalizeRedactionMasks(masksInput, row.page_count);
  try {
    await su.collection(REDACTIONS).update(id, { masks });
    return okResult({ masks, dropped });
  } catch (err) {
    console.error('[redaction] save masks failed', { id, status: statusOf(err) });
    return fail(500, 'Kunde inte spara maskningarna.');
  }
}

/** Startar skapandet av den maskade filen: låser maskningarna och ger exportens nyckel. */
export async function startRedactionExport(
  user: RedactionUser,
  id: string,
  masksInput: unknown,
  dpi: unknown
): Promise<StoreResult<{ rev: string; pageCount: number; masks: RedactionMask[] }>> {
  if (!isRedactionDpi(dpi)) return fail(400, 'Ogiltig upplösning.');
  const su = await superuser();
  if (!su) return fail(503, NO_SUPERUSER);
  return withDistributedLock(`redaction:${id}`, async () => {
    const row = await loadForUser(su, user, id);
    if (!row) return fail(404, 'Ärendet hittades inte.');
    if (row.status === 'done') return fail(409, 'Ärendet har redan en maskad fil. Öppna det för ändring först.');
    const { masks, dropped } = normalizeRedactionMasks(masksInput, row.page_count);
    if (dropped > 0) return fail(400, `${dropped} maskningar gick inte att tolka. Ladda om sidan och försök igen.`);
    const rev = randomBytes(12).toString('hex');
    try {
      await su.collection(REDACTIONS).update(id, {
        masks,
        status: 'processing',
        export_rev: rev,
        export_dpi: dpi,
        parts: []
      });
    } catch (err) {
      console.error('[redaction] start export failed', { id, status: statusOf(err) });
      return fail(500, 'Kunde inte starta.');
    }
    return okResult({ rev, pageCount: row.page_count, masks });
  });
}

function partPrefix(page: number): string {
  return `p${String(page).padStart(4, '0')}`;
}

function partPage(filename: string): number | null {
  const m = /^p(\d{4})[_.]/.exec(filename);
  return m ? Number(m[1]) : null;
}

export interface ExportPageInput {
  rev: string;
  page: number;
  widthPt: number;
  heightPt: number;
  png: Uint8Array;
}

/**
 * Tar emot en renderad sida. Servern avkodar bilden, målar över ärendets
 * maskningar för sidan, kontrollerar resultatet och mellanlagrar pixlarna.
 */
export async function addRedactionExportPage(
  user: RedactionUser,
  id: string,
  input: ExportPageInput
): Promise<StoreResult<{ page: number; masks: number }>> {
  const su = await superuser();
  if (!su) return fail(503, NO_SUPERUSER);
  const row = await loadForUser(su, user, id);
  if (!row) return fail(404, 'Ärendet hittades inte.');
  if (row.status !== 'processing' || !row.export_rev || row.export_rev !== input.rev) {
    return fail(409, 'Skapandet av den maskade filen har avbrutits eller startats om. Börja om.');
  }
  if (!Number.isInteger(input.page) || input.page < 1 || input.page > row.page_count) {
    return fail(400, 'Ogiltigt sidnummer.');
  }
  if (input.png.length === 0 || input.png.length > REDACTION_MAX_PAGE_PNG_BYTES) {
    return fail(413, 'Sidbilden är för stor.');
  }

  let part: Uint8Array;
  const pageMasks = masksForPage(row.masks, input.page);
  try {
    const image = decodePngToRgb(input.png);
    if (!validPageSize(input.widthPt, input.heightPt, image.width, image.height)) {
      return fail(400, 'Sidans mått stämmer inte med bilden.');
    }
    const rects = pixelRectsFor(pageMasks, image.width, image.height);
    burnRects(image, rects);
    if (countUnmaskedPixels(image.rgb, image.width, 3, rects) !== 0) {
      return fail(500, 'Maskningen kunde inte verifieras.');
    }
    part = encodePagePart(image, input.widthPt, input.heightPt);
  } catch (err) {
    if (err instanceof RasterError) return fail(400, err.message);
    console.error('[redaction] page processing failed', { id, page: input.page, name: (err as Error)?.name });
    return fail(500, 'Sidan kunde inte bearbetas.');
  }

  const fd = new FormData();
  const prefix = partPrefix(input.page);
  // Ett omförsök ersätter sidans tidigare del.
  for (const old of row.parts) {
    if (partPage(old) === input.page) fd.append('parts-', old);
  }
  fd.append('parts+', new File([asBlobPart(part)], `${prefix}.bin`, { type: 'application/octet-stream' }));
  try {
    await su.collection(REDACTIONS).update(id, fd);
  } catch (err) {
    console.error('[redaction] store page failed', { id, page: input.page, status: statusOf(err) });
    return fail(500, 'Sidan kunde inte sparas.');
  }
  return okResult({ page: input.page, masks: pageMasks.length });
}

async function fetchProtectedFile(su: PocketBase, id: string, filename: string): Promise<Response> {
  const token = await su.files.getToken();
  const base = getServerPbUrl().replace(/\/$/, '');
  return fetch(`${base}/api/files/${REDACTIONS}/${id}/${encodeURIComponent(filename)}?token=${encodeURIComponent(token)}`, {
    cache: 'no-store'
  });
}

async function resetToDraft(su: PocketBase, id: string): Promise<void> {
  try {
    await su.collection(REDACTIONS).update(id, { status: 'draft', export_rev: '', parts: [] });
  } catch (err) {
    console.error('[redaction] reset failed', { id, status: statusOf(err) });
  }
}

export interface CompleteResult {
  report: RedactionReport;
}

/** Bygger, kontrollerar och sparar den maskade filen. */
export async function completeRedactionExport(
  userPb: PocketBase,
  user: RedactionUser,
  id: string,
  rev: string
): Promise<StoreResult<CompleteResult> & { problems?: string[] }> {
  const su = await superuser();
  if (!su) return fail(503, NO_SUPERUSER);
  return withDistributedLock(
    `redaction:${id}`,
    async (): Promise<StoreResult<CompleteResult> & { problems?: string[] }> => {
      const row = await loadForUser(su, user, id);
      if (!row) return fail(404, 'Ärendet hittades inte.');
      if (row.status !== 'processing' || !row.export_rev || row.export_rev !== rev) {
        return fail(409, 'Skapandet av den maskade filen har avbrutits eller startats om. Börja om.');
      }

      // Senaste delen per sida; alla sidor måste finnas.
      const byPage = new Map<number, string>();
      for (const name of row.parts) {
        const page = partPage(name);
        if (page !== null) byPage.set(page, name);
      }
      const missing: number[] = [];
      for (let n = 1; n <= row.page_count; n++) if (!byPage.has(n)) missing.push(n);
      if (missing.length > 0) {
        return fail(409, `${missing.length} sidor saknas (första: sidan ${missing[0]}). Börja om.`);
      }

      const parts: PagePart[] = [];
      let totalBytes = 0;
      try {
        for (let n = 1; n <= row.page_count; n++) {
          const res = await fetchProtectedFile(su, id, byPage.get(n)!);
          if (!res.ok) throw new Error(`part ${n}: ${res.status}`);
          const part = decodePagePart(new Uint8Array(await res.arrayBuffer()));
          // Oberoende kontroll av de LAGRADE pixlarna mot ärendets maskningar.
          const pageMasks = masksForPage(row.masks, n);
          if (pageMasks.length > 0) {
            const rgb = inflatePagePart(part);
            const rects = pixelRectsFor(pageMasks, part.width, part.height);
            if (countUnmaskedPixels(rgb, part.width, 3, rects) !== 0) {
              await resetToDraft(su, id);
              return { ...fail<CompleteResult>(500, 'En mellanlagrad sida var inte maskad. Ingen fil skapades.'), problems: [`Sidan ${n}`] };
            }
          }
          totalBytes += part.deflated.length;
          if (totalBytes > REDACTION_MAX_OUTPUT_BYTES) {
            await resetToDraft(su, id);
            return fail(413, 'Den maskade filen blir för stor. Välj en lägre upplösning och försök igen.');
          }
          parts.push(part);
        }
      } catch (err) {
        console.error('[redaction] read parts failed', { id, name: (err as Error)?.name, message: (err as Error)?.message });
        return fail(500, 'De mellanlagrade sidorna kunde inte läsas. Försök igen.');
      }

      let pdf: Uint8Array;
      try {
        pdf = await buildMaskedPdf(parts);
      } catch (err) {
        console.error('[redaction] build failed', { id, name: (err as Error)?.name });
        await resetToDraft(su, id);
        return fail(500, 'Den maskade filen kunde inte byggas.');
      }
      if (pdf.length > REDACTION_MAX_OUTPUT_BYTES) {
        await resetToDraft(su, id);
        return fail(413, 'Den maskade filen blir för stor. Välj en lägre upplösning och försök igen.');
      }

      // Kontroll av den FÄRDIGA filens byte, med ett annat bibliotek än bygget.
      let check;
      try {
        check = await verifyMaskedPdf(pdf, { pages: row.page_count, masks: row.masks });
      } catch (err) {
        console.error('[redaction] verify failed', { id, name: (err as Error)?.name });
        await resetToDraft(su, id);
        return fail(500, 'Den maskade filen kunde inte kontrolleras. Ingen fil sparades.');
      }
      if (!check.ok) {
        console.error('[redaction] verification rejected output', { id, problems: check.problems.length });
        await resetToDraft(su, id);
        return {
          ...fail<CompleteResult>(500, 'Kontrollen av den maskade filen gick inte igenom. Ingen fil sparades.'),
          problems: check.problems
        };
      }

      const now = new Date().toISOString();
      const report: RedactionReport = {
        pages: check.pages,
        masks: row.masks.length,
        maskedPages: new Set(row.masks.map((m) => m.page)).size,
        pixelCheckedMasks: check.pixelCheckedMasks,
        textChars: check.textChars,
        annotations: check.annotations,
        attachments: check.attachments,
        hasJavascript: check.hasJavascript,
        hasOutline: check.hasOutline,
        hasForms: check.hasForms,
        hasXmpMetadata: check.hasXmpMetadata,
        imagesOnly: check.imagesOnly,
        dpi: row.export_dpi ?? 0,
        outputBytes: pdf.length,
        originalSha256: row.original_sha256 ?? '',
        outputSha256: sha256(pdf),
        checkedAt: now,
        ok: true
      };

      const fd = new FormData();
      fd.append('output', new File([asBlobPart(pdf)], 'maskad.pdf', { type: 'application/pdf' }));
      fd.append('output_name', maskedFilename(row.original_name || row.title));
      fd.append('output_size', String(pdf.length));
      fd.append('output_sha256', report.outputSha256);
      fd.append('output_masks', JSON.stringify(row.masks));
      fd.append('report', JSON.stringify(report));
      fd.append('status', 'done');
      fd.append('export_rev', '');
      fd.append('finalized_at', now);
      fd.append('finalized_by', user.id);
      try {
        await su.collection(REDACTIONS).update(id, fd);
        // De mellanlagrade sidorna behövs inte längre.
        await su.collection(REDACTIONS).update(id, { parts: [] });
      } catch (err) {
        console.error('[redaction] save output failed', { id, status: statusOf(err) });
        return fail(500, 'Den maskade filen kunde inte sparas.');
      }

      await logAgentAction(userPb, {
        actor: actorOf(user),
        action_type: 'update',
        collection: REDACTIONS,
        record_id: id,
        field: 'output',
        after_value: {
          procurement: row.procurement,
          pages: report.pages,
          masks: report.masks,
          verified: true
        }
      });
      return okResult({ report });
    },
    { ttlMs: 280_000, waitMs: 5_000 }
  );
}

/** Avbryter ett pågående skapande och går tillbaka till redigering. */
export async function cancelRedactionExport(user: RedactionUser, id: string): Promise<StoreResult<null>> {
  const su = await superuser();
  if (!su) return fail(503, NO_SUPERUSER);
  const row = await loadForUser(su, user, id);
  if (!row) return fail(404, 'Ärendet hittades inte.');
  if (row.status !== 'processing') return okResult(null);
  await resetToDraft(su, id);
  return okResult(null);
}

/** Öppnar ett klart ärende för ändring. Den maskade filen tas bort. */
export async function reopenRedaction(userPb: PocketBase, user: RedactionUser, id: string): Promise<StoreResult<null>> {
  const su = await superuser();
  if (!su) return fail(503, NO_SUPERUSER);
  const row = await loadForUser(su, user, id);
  if (!row) return fail(404, 'Ärendet hittades inte.');
  if (row.status === 'draft') return okResult(null);
  try {
    await su.collection(REDACTIONS).update(id, {
      status: 'draft',
      export_rev: '',
      parts: [],
      output: null,
      output_name: '',
      output_size: 0,
      output_sha256: '',
      output_masks: null,
      report: null,
      finalized_at: '',
      finalized_by: ''
    });
  } catch (err) {
    console.error('[redaction] reopen failed', { id, status: statusOf(err) });
    return fail(500, 'Kunde inte öppna ärendet för ändring.');
  }
  await logAgentAction(userPb, {
    actor: actorOf(user),
    action_type: 'update',
    collection: REDACTIONS,
    record_id: id,
    field: 'status',
    after_value: { procurement: row.procurement, reopened: true }
  });
  return okResult(null);
}

export async function deleteRedaction(userPb: PocketBase, user: RedactionUser, id: string): Promise<StoreResult<{ procurement: string }>> {
  const su = await superuser();
  if (!su) return fail(503, NO_SUPERUSER);
  const row = await loadForUser(su, user, id);
  if (!row) return fail(404, 'Ärendet hittades inte.');
  if (!canManageRedaction(viewerOf(user), row)) {
    return fail(403, 'Bara ledningen eller den som lade upp handlingen kan ta bort ärendet.');
  }
  try {
    await su.collection(REDACTIONS).delete(id);
  } catch (err) {
    console.error('[redaction] delete failed', { id, status: statusOf(err) });
    return fail(500, 'Kunde inte ta bort ärendet.');
  }
  await logAgentAction(userPb, {
    actor: actorOf(user),
    action_type: 'update',
    collection: REDACTIONS,
    record_id: id,
    after_value: { procurement: row.procurement, deleted: true }
  });
  return okResult({ procurement: row.procurement });
}

/** Visningsnamn för användare i samma tenant (aldrig e-postadresser). */
export async function loadRedactionUserNames(user: RedactionUser, ids: readonly string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const wanted = [...new Set(ids.filter((x) => /^[a-z0-9]{10,20}$/i.test(x)))].slice(0, 60);
  if (wanted.length === 0) return names;
  const su = await superuser();
  if (!su) return names;
  try {
    const res = await su.collection('users').getList<{ id: string; display_name?: string; email?: string }>(1, 200, {
      filter: su.filter('tenant = {:t}', { t: user.tenant }),
      fields: 'id,display_name,email'
    });
    for (const u of res.items) {
      if (wanted.includes(u.id)) names.set(u.id, u.display_name || (u.email ? u.email.split('@')[0] : 'Kollega'));
    }
  } catch {
    /* namn är bara visning */
  }
  return names;
}

/** Kollegor som kan ges åtkomst: de roller som får maska, i samma tenant. */
export async function listShareCandidates(user: RedactionUser): Promise<{ id: string; name: string }[]> {
  const su = await superuser();
  if (!su) return [];
  try {
    const res = await su.collection('users').getList<{ id: string; display_name?: string; email?: string; roles?: unknown }>(1, 200, {
      filter: su.filter('tenant = {:t}', { t: user.tenant }),
      fields: 'id,display_name,email,roles',
      sort: 'display_name'
    });
    return res.items
      .filter((u) => u.id !== user.id && Array.isArray(u.roles) && canCreateRedaction(u.roles as Role[]))
      .map((u) => ({ id: u.id, name: u.display_name || (u.email ? u.email.split('@')[0] : 'Kollega') }));
  } catch {
    return [];
  }
}

export async function shareRedaction(
  userPb: PocketBase,
  user: RedactionUser,
  id: string,
  userIds: unknown
): Promise<StoreResult<{ shared: string[] }>> {
  const su = await superuser();
  if (!su) return fail(503, NO_SUPERUSER);
  const row = await loadForUser(su, user, id);
  if (!row) return fail(404, 'Ärendet hittades inte.');
  if (!canManageRedaction(viewerOf(user), row)) {
    return fail(403, 'Bara ledningen eller den som lade upp handlingen kan ge andra åtkomst.');
  }
  const wanted = Array.isArray(userIds)
    ? [...new Set(userIds.map((x) => String(x)).filter((x) => /^[a-z0-9]{10,20}$/i.test(x)))].slice(0, 20)
    : [];
  const allowed = new Set((await listShareCandidates(user)).map((c) => c.id));
  // Den som lade upp ärendet kan också stå med (om ledningen delar).
  const shared = wanted.filter((x) => allowed.has(x) || x === row.created_by);
  try {
    await su.collection(REDACTIONS).update(id, { shared_with: shared });
  } catch (err) {
    console.error('[redaction] share failed', { id, status: statusOf(err) });
    return fail(500, 'Kunde inte spara vilka som har åtkomst.');
  }
  await logAgentAction(userPb, {
    actor: actorOf(user),
    action_type: 'update',
    collection: REDACTIONS,
    record_id: id,
    field: 'shared_with',
    after_value: { procurement: row.procurement, shared_count: shared.length }
  });
  return okResult({ shared });
}

export type RedactionFileKind = 'original' | 'masked';

/** Strömmar originalet eller den maskade filen till en behörig användare. */
export async function openRedactionFile(
  user: RedactionUser,
  id: string,
  kind: RedactionFileKind
): Promise<StoreResult<{ response: Response; filename: string; size: number }>> {
  const su = await superuser();
  if (!su) return fail(503, NO_SUPERUSER);
  const row = await loadForUser(su, user, id);
  if (!row) return fail(404, 'Ärendet hittades inte.');
  const stored = kind === 'original' ? row.original : row.output;
  if (!stored) return fail(404, kind === 'masked' ? 'Ärendet har ingen maskad fil än.' : 'Originalet saknas.');
  try {
    const response = await fetchProtectedFile(su, id, stored);
    if (!response.ok || !response.body) return fail(502, 'Kunde inte hämta filen.');
    return okResult({
      response,
      filename: kind === 'original' ? row.original_name || 'original.pdf' : row.output_name || maskedFilename(row.title),
      size: (kind === 'original' ? row.original_size : row.output_size) ?? 0
    });
  } catch (err) {
    console.error('[redaction] file fetch failed', { id, kind, name: (err as Error)?.name });
    return fail(502, 'Kunde inte hämta filen.');
  }
}
