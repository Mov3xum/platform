import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import type PocketBase from 'pocketbase';
import {
  REDACTION_BASIS_LABELS,
  REDACTION_CLAIM_ASSISTANT_CHARS,
  REDACTION_CLAIM_SUGGEST_CHARS,
  REDACTION_MAX_CLAIMS,
  REDACTION_MAX_ORIGINAL_BYTES,
  REDACTION_MAX_OUTPUT_BYTES,
  REDACTION_MAX_PAGES,
  REDACTION_MAX_PAGE_PNG_BYTES,
  canAccessRedaction,
  canCreateRedaction,
  canManageRedaction,
  cleanAssistantSelection,
  cleanClaimText,
  cleanRedactionInstructions,
  cleanRedactionText,
  isRedactionDpi,
  isRedactionExpired,
  maskedFilename,
  masksForPage,
  normalizeRedactionClaims,
  normalizeRedactionMasks,
  normalizeRedactionReport,
  normalizeRedactionStatus,
  normalizeRedactionSuggestions,
  parseAssistantMessages,
  parseAssistantPages,
  parseRedactionAiLines,
  redactionBasisText,
  redactionClaimView,
  redactionClaimsText,
  summarizeRedactionMasks,
  summarizeRedactionSuggestions,
  resolveRedactionRetentionDays,
  type AssistantAnswer,
  type RedactionAiFinding,
  type RedactionClaim,
  type RedactionClaimView,
  type RedactionMask,
  type RedactionReport,
  type RedactionSuggestion,
  type RedactionStatus,
  type RedactionViewer,
  type Role
} from '@platform/shared';
import { getSuperuserPb } from '@/lib/integrations/credentials';
import { getServerPbUrl } from '@/lib/pb-url';
import { withDistributedLock } from '@/lib/distributed-lock';
import { logAgentAction } from '@/lib/core/write/audit';
import { logDisclosure } from '@/lib/core/write/register';
import type { Actor } from '@/lib/core/write/types';
import { checkRateLimit, recordFailure } from '@/lib/rate-limit';
import { AiBudgetExceededError, assertWithinAiBudget } from '@/lib/ai/budget.server';
import { logAiUsage } from '@/lib/ai/usage';
import { isRedactionAiEnabled, suggestRedactionFindings } from '@/lib/ai/redaction-suggest';
import { askRedactionAssistant } from '@/lib/ai/redaction-assistant';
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
export const REDACTION_AI_MIGRATION_HINT =
  'AI-förslagen kan inte sparas — kör migration 1700000236 (eller workflowen "Sync PocketBase").';
export const REDACTION_ASSISTANT_MIGRATION_HINT =
  'Underlaget kan inte sparas — kör migration 1700000237 (eller workflowen "Sync PocketBase").';
export const REDACTION_INSTRUCTIONS_MIGRATION_HINT =
  'Instruktionerna kan inte sparas — kör migration 1700000238 (eller workflowen "Sync PocketBase").';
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
  /** Undantagen från den automatiska gallringen. */
  keep: boolean;
  /** Senaste utlämnandet som loggats i diariet från ärendet. */
  disclosed_at?: string;
  disclosure_count: number;
  /** AI-förslag som väntar på ställningstagande eller har avvisats (§ 71.7). Maskas aldrig. */
  suggestions: RedactionSuggestion[];
  /** Senaste gången handlingens text skickades till AI-tjänsten för förslag. */
  ai_suggested_at?: string;
  ai_suggested_by?: string;
  /** Anbudsgivarens sekretessbegäran som utläst text (§ 71.9). */
  claims: RedactionClaim[];
  /** Senaste gången handlingens text eller begäran skickades till AI via assistenten. */
  ai_assistant_at?: string;
  /** Handläggarens instruktioner till AI-förslagen och assistenten (§ 71.11). Tvättade. */
  instructions: string;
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
    keep: raw.keep === true,
    disclosed_at: str(raw.disclosed_at),
    disclosure_count: Number(raw.disclosure_count) || 0,
    suggestions: normalizeRedactionSuggestions(raw.suggestions, pageCount).suggestions,
    ai_suggested_at: str(raw.ai_suggested_at),
    ai_suggested_by: str(raw.ai_suggested_by),
    claims: normalizeRedactionClaims(raw.claims),
    ai_assistant_at: str(raw.ai_assistant_at),
    instructions: cleanRedactionInstructions(raw.instructions).text,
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

/** Gallringstiden i dagar (`null` = avstängd). Sätts på web-appen i Coolify. */
export function redactionRetentionDays(): number | null {
  return resolveRedactionRetentionDays(process.env['MOVEXUM_RETENTION_REDACTIONS_DAYS']);
}

/** PB lagrar datum som "YYYY-MM-DD HH:MM:SS.sssZ"; filtret jämför text. */
function pbDate(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ');
}

const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;
const SWEEP_BATCH = 25;
const lastSweep = new Map<string, number>();

/**
 * Gallring (GDPR art. 5.1 e): tar bort ärenden som inte ändrats på
 * gallringstiden och inte markerats "Behåll". Körs när någon öppnar en
 * maskningslista, högst var sjätte timme per tenant och process, och
 * dessutom nattligt av PocketBase-hooken `retention_tick`. Posten och alla
 * dess filer (original, maskad fil) raderas. Loggen bär bara antal.
 */
async function sweepExpiredRedactions(su: PocketBase, tenant: string): Promise<void> {
  const days = redactionRetentionDays();
  if (days === null) return;
  const now = Date.now();
  if (now - (lastSweep.get(tenant) ?? 0) < SWEEP_INTERVAL_MS) return;
  lastSweep.set(tenant, now);
  try {
    const res = await su.collection(REDACTIONS).getList<Record<string, unknown>>(1, SWEEP_BATCH, {
      filter: su.filter('tenant = {:t} && keep != true && updated < {:cut}', { t: tenant, cut: pbDate(now - days * 86_400_000) }),
      fields: 'id,tenant,keep,updated,created',
      sort: 'updated'
    });
    let removed = 0;
    for (const raw of res.items) {
      const row = toRow(raw);
      // Samma regel som visas för användaren — filtret är bara ett urval.
      if (row.tenant !== tenant || !isRedactionExpired(row, days, now)) continue;
      try {
        await su.collection(REDACTIONS).delete(row.id);
        removed++;
      } catch (err) {
        console.error('[redaction] retention delete failed', { status: statusOf(err) });
      }
    }
    if (removed > 0) console.log('[redaction] retention removed', { tenant, removed });
  } catch (err) {
    // Saknat fält (äldre schema) eller läsfel: gallra inget, försök senare.
    console.error('[redaction] retention sweep failed', { tenant, status: statusOf(err) });
  }
}

const LIST_FIELDS =
  'id,tenant,procurement,title,supplier,status,original,original_name,original_size,page_count,masks,output,output_name,output_size,report,finalized_at,created_by,shared_with,keep,disclosed_at,disclosure_count,created,updated';

/**
 * Maskningsärenden som användaren får se, nyast först: en upphandlings
 * ärenden, eller alla i tenanten (`null`) — även de utan upphandling.
 */
export async function listRedactions(user: RedactionUser, procurementId: string | null): Promise<RedactionListing> {
  const su = await superuser();
  if (!su) return { rows: [], error: NO_SUPERUSER };
  await sweepExpiredRedactions(su, user.tenant);
  try {
    const res = await su.collection(REDACTIONS).getList<Record<string, unknown>>(1, 500, {
      filter: procurementId
        ? su.filter('tenant = {:t} && procurement = {:p}', { t: user.tenant, p: procurementId })
        : su.filter('tenant = {:t}', { t: user.tenant }),
      fields: LIST_FIELDS
    });
    const rows = res.items
      .map(toRow)
      .filter((row) => canAccessRedaction(viewerOf(user), row))
      .sort((a, b) => (b.created ?? '').localeCompare(a.created ?? ''));
    return { rows, error: res.totalItems > res.items.length ? 'Listan är kapad: bara de 500 första ärendena visas.' : null };
  } catch (err) {
    console.error('[redaction] list failed', { tenant: user.tenant, status: statusOf(err) });
    return { rows: [], error: describeReadError(err) };
  }
}

/** Upphandlingarnas titlar för listan över alla ärenden. */
export async function loadProcurementTitles(user: RedactionUser, ids: readonly string[]): Promise<Map<string, string>> {
  const titles = new Map<string, string>();
  const wanted = new Set(ids.filter((x) => /^[a-z0-9_]{10,40}$/i.test(x)));
  if (wanted.size === 0) return titles;
  const su = await superuser();
  if (!su) return titles;
  try {
    const res = await su.collection('procurements').getList<{ id: string; title?: string }>(1, 500, {
      filter: su.filter('tenant = {:t}', { t: user.tenant }),
      fields: 'id,title'
    });
    for (const p of res.items) if (wanted.has(p.id)) titles.set(p.id, p.title || 'Upphandling');
  } catch {
    /* titeln är bara visning */
  }
  return titles;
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
  /** `null` = fristående ärende utan upphandling. */
  procurementId: string | null;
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

  // En angiven upphandling måste finnas i användarens tenant.
  if (input.procurementId) {
    try {
      const p = await su.collection('procurements').getOne<{ id: string; tenant: string }>(input.procurementId, { fields: 'id,tenant' });
      if (p.tenant !== user.tenant) return fail(404, 'Upphandlingen hittades inte.');
    } catch {
      return fail(404, 'Upphandlingen hittades inte.');
    }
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
  if (input.procurementId) fd.append('procurement', input.procurementId);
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

/**
 * Sparar maskningarna i ett pågående ärende — och, när de skickas med,
 * AI-förslagen (väntande och avvisade). Att godkänna ett förslag är att spara
 * en maskning och ta bort förslaget i samma skrivning.
 */
export async function saveRedactionMasks(
  user: RedactionUser,
  id: string,
  masksInput: unknown,
  suggestionsInput?: unknown
): Promise<StoreResult<{ masks: RedactionMask[]; dropped: number; suggestions: number | null }>> {
  const su = await superuser();
  if (!su) return fail(503, NO_SUPERUSER);
  const row = await loadForUser(su, user, id);
  if (!row) return fail(404, 'Ärendet hittades inte.');
  if (row.status === 'processing') return fail(409, 'En maskad fil skapas just nu. Vänta tills den är klar eller avbryt.');
  if (row.status !== 'draft') return fail(409, 'Ärendet har redan en maskad fil. Öppna det för ändring först.');
  const { masks, dropped } = normalizeRedactionMasks(masksInput, row.page_count);
  const patch: Record<string, unknown> = { masks };
  let suggestionCount: number | null = null;
  if (suggestionsInput !== undefined) {
    const { suggestions } = normalizeRedactionSuggestions(suggestionsInput, row.page_count);
    patch.suggestions = suggestions;
    suggestionCount = suggestions.length;
  }
  try {
    await su.collection(REDACTIONS).update(id, patch);
    return okResult({ masks, dropped, suggestions: suggestionCount });
  } catch (err) {
    console.error('[redaction] save masks failed', { id, status: statusOf(err) });
    return fail(500, 'Kunde inte spara maskningarna.');
  }
}

// ─── AI-förslag (§ 71.7) ──────────────────────────────────────────────────

const AI_RATE_MAX = 400;
const AI_RATE_WINDOW_MS = 10 * 60 * 1000;
/** En ny körning bokförs (audit + tidsstämpel) när den förra är äldre än så här. */
const AI_RUN_GAP_MS = 10 * 60 * 1000;

export interface RedactionSuggestResult {
  findings: RedactionAiFinding[];
  rejected: number;
  truncated: boolean;
}

/**
 * Ber AI-tjänsten om förslag för en omgång av handlingens text. Texten kommer
 * från webbläsaren (som redan har originalet öppet), skickas vidare med
 * personnummer överskrivna och sparas INTE. Svaret är rad + teckenintervall;
 * webbläsaren räknar om det till rutor och sparar dem som förslag. Ingenting
 * maskas här.
 */
export async function suggestRedactionsForLines(
  userPb: PocketBase,
  user: RedactionUser,
  id: string,
  linesInput: unknown,
  opts: { signal?: AbortSignal } = {}
): Promise<StoreResult<RedactionSuggestResult>> {
  if (!isRedactionAiEnabled()) return fail(503, 'AI-förslag är inte påslagna i den här miljön.');
  const su = await superuser();
  if (!su) return fail(503, NO_SUPERUSER);
  const row = await loadForUser(su, user, id);
  if (!row) return fail(404, 'Ärendet hittades inte.');
  if (row.status !== 'draft') return fail(409, 'Ärendet har redan en maskad fil. Öppna det för ändring först.');
  const lines = parseRedactionAiLines(linesInput, row.page_count);
  if (!lines) return fail(400, 'Texten gick inte att ta emot. Ladda om sidan och försök igen.');
  if (lines.length === 0) return okResult({ findings: [], rejected: 0, truncated: false });

  const rateKey = `redaction-ai:${user.id}`;
  const limited = await checkRateLimit(rateKey, AI_RATE_MAX);
  if (limited.blocked) return fail(429, 'För många AI-anrop just nu. Vänta en stund och fortsätt sedan.');
  await recordFailure(rateKey, AI_RATE_WINDOW_MS);

  try {
    await assertWithinAiBudget(userPb, user.tenant);
  } catch (err) {
    if (err instanceof AiBudgetExceededError) return fail(402, err.message);
    throw err;
  }

  // Bokför körningen innan texten lämnar plattformen. Kan tidsstämpeln inte
  // sparas (migrationen saknas) skickas ingenting.
  const last = row.ai_suggested_at ? Date.parse(row.ai_suggested_at.replace(' ', 'T')) : NaN;
  if (Number.isNaN(last) || Date.now() - last > AI_RUN_GAP_MS) {
    try {
      const saved = await su
        .collection(REDACTIONS)
        .update<Record<string, unknown>>(id, { ai_suggested_at: new Date().toISOString(), ai_suggested_by: user.id });
      if (!saved.ai_suggested_at) return fail(503, REDACTION_AI_MIGRATION_HINT);
    } catch (err) {
      console.error('[redaction] ai stamp failed', { id, status: statusOf(err) });
      return fail(500, 'Kunde inte starta AI-förslagen.');
    }
    await logAgentAction(userPb, {
      actor: actorOf(user),
      action_type: 'update',
      collection: REDACTIONS,
      record_id: id,
      field: 'ai_suggestions',
      after_value: { procurement: row.procurement, provider: 'mistral', pages: row.page_count, instructions: row.instructions.length > 0 }
    });
  }

  const startedAt = Date.now();
  const outcome = await suggestRedactionFindings(lines, {
    claimsText: redactionClaimsText(row.claims, REDACTION_CLAIM_SUGGEST_CHARS),
    instructions: row.instructions,
    signal: opts.signal
  });
  if (outcome.usage.tokensIn > 0 || outcome.usage.tokensOut > 0) {
    await logAiUsage(userPb, {
      tenant: user.tenant,
      userId: user.id,
      surface: 'suggestions',
      model: outcome.model,
      tokensIn: outcome.usage.tokensIn,
      tokensOut: outcome.usage.tokensOut
    });
  }
  console.info('[redaction-ai] chunk', {
    id,
    lines: lines.length,
    findings: outcome.findings.length,
    rejected: outcome.rejected,
    truncated: outcome.truncated,
    // Tid och modell: underlag när förslagen går långsamt (incident 2026-12-14).
    ms: Date.now() - startedAt,
    model: outcome.model,
    status: outcome.error?.status ?? 200,
    instructions: row.instructions.length > 0,
    indirect: outcome.findings.filter((f) => f.indirect).length,
    ok: !outcome.error
  });
  if (outcome.error) return fail(outcome.error.status, outcome.error.message);
  return okResult({ findings: outcome.findings, rejected: outcome.rejected, truncated: outcome.truncated });
}

// ─── Anbudsgivarens sekretessbegäran (§ 71.9) ─────────────────────────────

/**
 * Lägger ett underlag från anbudsgivaren på ärendet. Texten är redan utläst
 * (fil eller inklistrad); här skrivs personnummer över, texten kapas och
 * sparas. Filen själv sparas inte.
 */
export async function addRedactionClaim(
  userPb: PocketBase,
  user: RedactionUser,
  id: string,
  input: { name: string; text: string }
): Promise<StoreResult<{ claims: RedactionClaimView[]; truncated: boolean }>> {
  const su = await superuser();
  if (!su) return fail(503, NO_SUPERUSER);
  const { text, truncated } = cleanClaimText(input.text);
  if (text.length < 10) return fail(400, 'Underlaget innehåller ingen läsbar text.');
  return withDistributedLock(`redaction:${id}`, async () => {
    const row = await loadForUser(su, user, id);
    if (!row) return fail(404, 'Ärendet hittades inte.');
    if (row.claims.length >= REDACTION_MAX_CLAIMS) {
      return fail(400, `Högst ${REDACTION_MAX_CLAIMS} underlag per ärende. Ta bort ett först.`);
    }
    const claim: RedactionClaim = {
      id: randomBytes(8).toString('hex'),
      name: cleanRedactionText(input.name, 160) || 'Underlag',
      chars: text.length,
      truncated,
      text,
      added_at: new Date().toISOString(),
      added_by: user.id
    };
    const next = [...row.claims, claim];
    try {
      const saved = await su.collection(REDACTIONS).update<Record<string, unknown>>(id, { claims: next });
      if (normalizeRedactionClaims(saved.claims).length !== next.length) return fail(503, REDACTION_ASSISTANT_MIGRATION_HINT);
    } catch (err) {
      console.error('[redaction] claim save failed', { id, status: statusOf(err) });
      return fail(500, 'Kunde inte spara underlaget.');
    }
    await logAgentAction(userPb, {
      actor: actorOf(user),
      action_type: 'update',
      collection: REDACTIONS,
      record_id: id,
      field: 'claims',
      after_value: { procurement: row.procurement, count: next.length, chars: claim.chars }
    });
    return okResult({ claims: next.map(redactionClaimView), truncated });
  });
}

export async function removeRedactionClaim(
  userPb: PocketBase,
  user: RedactionUser,
  id: string,
  claimId: string
): Promise<StoreResult<{ claims: RedactionClaimView[] }>> {
  const su = await superuser();
  if (!su) return fail(503, NO_SUPERUSER);
  return withDistributedLock(`redaction:${id}`, async () => {
    const row = await loadForUser(su, user, id);
    if (!row) return fail(404, 'Ärendet hittades inte.');
    const next = row.claims.filter((c) => c.id !== claimId);
    if (next.length === row.claims.length) return okResult({ claims: row.claims.map(redactionClaimView) });
    try {
      await su.collection(REDACTIONS).update(id, { claims: next });
    } catch (err) {
      console.error('[redaction] claim remove failed', { id, status: statusOf(err) });
      return fail(500, 'Kunde inte ta bort underlaget.');
    }
    await logAgentAction(userPb, {
      actor: actorOf(user),
      action_type: 'update',
      collection: REDACTIONS,
      record_id: id,
      field: 'claims',
      after_value: { procurement: row.procurement, count: next.length, removed: true }
    });
    return okResult({ claims: next.map(redactionClaimView) });
  });
}

// ─── Handläggarens instruktioner till AI:n (§ 71.11) ──────────────────────

/**
 * Sparar ärendets instruktioner till AI-förslagen och assistenten. Texten
 * tvättas här (personnummer skrivs över, kapas vid taket) — det klienten
 * skickar litas inte på. Bara utkast kan ändras: en maskad fil ska inte få
 * nya instruktioner i efterhand.
 */
export async function saveRedactionInstructions(
  userPb: PocketBase,
  user: RedactionUser,
  id: string,
  input: unknown
): Promise<StoreResult<{ instructions: string; truncated: boolean }>> {
  if (typeof input !== 'string') return fail(400, 'Instruktionerna gick inte att ta emot.');
  const su = await superuser();
  if (!su) return fail(503, NO_SUPERUSER);
  const { text, truncated } = cleanRedactionInstructions(input);
  return withDistributedLock(`redaction:${id}`, async () => {
    const row = await loadForUser(su, user, id);
    if (!row) return fail(404, 'Ärendet hittades inte.');
    if (row.status !== 'draft') return fail(409, 'Ärendet har redan en maskad fil. Öppna det för ändring först.');
    if (row.instructions === text) return okResult({ instructions: text, truncated });
    try {
      const saved = await su.collection(REDACTIONS).update<Record<string, unknown>>(id, { instructions: text });
      // PocketBase släpper okända fält tyst: läs tillbaka i stället för att tro på svaret.
      if (text && cleanRedactionInstructions(saved.instructions).text !== text) {
        return fail(503, REDACTION_INSTRUCTIONS_MIGRATION_HINT);
      }
    } catch (err) {
      console.error('[redaction] instructions save failed', { id, status: statusOf(err) });
      return fail(500, 'Kunde inte spara instruktionerna.');
    }
    await logAgentAction(userPb, {
      actor: actorOf(user),
      action_type: 'update',
      collection: REDACTIONS,
      record_id: id,
      field: 'instructions',
      // Aldrig texten — bara hur lång den är.
      after_value: { procurement: row.procurement, chars: text.length, cleared: text.length === 0 }
    });
    return okResult({ instructions: text, truncated });
  });
}

// ─── Maskningsassistenten (§ 71.8) ────────────────────────────────────────

const ASSISTANT_RATE_MAX = 60;
const ASSISTANT_RATE_WINDOW_MS = 10 * 60 * 1000;

/** Läget i ärendet som assistenten får veta — antal och lagrum, aldrig innehåll. */
function caseSummaryFor(row: RedactionRow): string {
  const masks = summarizeRedactionMasks(row.masks);
  const sg = summarizeRedactionSuggestions(row.suggestions);
  const parts: string[] = [];
  parts.push(
    masks.total === 0
      ? 'Inga maskningar är gjorda än.'
      : `Maskningar hittills: ${masks.byBasis.map((b) => `${b.count} st med ${REDACTION_BASIS_LABELS[b.basis]}`).join(', ')}.`
  );
  if (sg.pending > 0) parts.push(`${sg.pending} AI-förslag väntar på ställningstagande.`);
  if (row.status === 'done') parts.push('En maskad fil är skapad för ärendet.');
  return parts.join(' ');
}

/**
 * En fråga till maskningsassistenten. Handlingens text följer bara med när
 * klienten skickar den (handläggaren har slagit på läsningen); då, och när
 * ärendet har en sekretessbegäran, bokförs körningen INNAN något skickas.
 * Ingenting av frågan, svaret eller texten sparas.
 */
export async function askRedactionAssistantForCase(
  userPb: PocketBase,
  user: RedactionUser,
  id: string,
  body: { messages?: unknown; pages?: unknown; currentPage?: unknown; selection?: unknown },
  opts: { signal?: AbortSignal; onStep?: (label: string) => void } = {}
): Promise<StoreResult<AssistantAnswer>> {
  if (!isRedactionAiEnabled()) return fail(503, 'Assistenten är inte påslagen i den här miljön.');
  const su = await superuser();
  if (!su) return fail(503, NO_SUPERUSER);
  const row = await loadForUser(su, user, id);
  if (!row) return fail(404, 'Ärendet hittades inte.');
  const messages = parseAssistantMessages(body.messages);
  if (!messages) return fail(400, 'Frågan gick inte att ta emot.');
  const pages = parseAssistantPages(body.pages, row.page_count);
  if (!pages) return fail(400, 'Handlingens text gick inte att ta emot. Ladda om sidan och försök igen.');

  const rateKey = `redaction-assistant:${user.id}`;
  const limited = await checkRateLimit(rateKey, ASSISTANT_RATE_MAX);
  if (limited.blocked) return fail(429, 'För många frågor just nu. Vänta en stund och fortsätt sedan.');
  await recordFailure(rateKey, ASSISTANT_RATE_WINDOW_MS);

  try {
    await assertWithinAiBudget(userPb, user.tenant);
  } catch (err) {
    if (err instanceof AiBudgetExceededError) return fail(402, err.message);
    throw err;
  }

  const claimsText = redactionClaimsText(row.claims, REDACTION_CLAIM_ASSISTANT_CHARS);
  const sendsCaseText = pages.length > 0 || claimsText.length > 0 || cleanAssistantSelection(body.selection).length > 0;
  if (sendsCaseText) {
    const last = row.ai_assistant_at ? Date.parse(row.ai_assistant_at.replace(' ', 'T')) : NaN;
    if (Number.isNaN(last) || Date.now() - last > AI_RUN_GAP_MS) {
      try {
        const saved = await su
          .collection(REDACTIONS)
          .update<Record<string, unknown>>(id, { ai_assistant_at: new Date().toISOString() });
        if (!saved.ai_assistant_at) return fail(503, REDACTION_ASSISTANT_MIGRATION_HINT);
      } catch (err) {
        console.error('[redaction] assistant stamp failed', { id, status: statusOf(err) });
        return fail(500, 'Kunde inte starta assistenten.');
      }
      await logAgentAction(userPb, {
        actor: actorOf(user),
        action_type: 'update',
        collection: REDACTIONS,
        record_id: id,
        field: 'ai_assistant',
        after_value: {
          procurement: row.procurement,
          provider: 'mistral',
          document: pages.length > 0,
          claims: row.claims.length,
          instructions: row.instructions.length > 0
        }
      });
    }
  }

  const currentPage = Math.min(Math.max(1, Math.round(Number(body.currentPage) || 1)), Math.max(1, row.page_count));
  const outcome = await askRedactionAssistant(
    messages,
    {
      pageCount: row.page_count,
      currentPage,
      pages,
      selection: cleanAssistantSelection(body.selection),
      claimsText,
      instructions: row.instructions,
      caseSummary: caseSummaryFor(row)
    },
    opts
  );
  if (outcome.usage.tokensIn > 0 || outcome.usage.tokensOut > 0) {
    await logAiUsage(userPb, {
      tenant: user.tenant,
      userId: user.id,
      surface: 'suggestions',
      model: outcome.model,
      tokensIn: outcome.usage.tokensIn,
      tokensOut: outcome.usage.tokensOut
    });
  }
  console.info('[redaction-assistant] turn', {
    id,
    messages: messages.length,
    pages: pages.length,
    sources: outcome.value?.sources.length ?? 0,
    missing: outcome.value?.missing.length ?? 0,
    ok: outcome.ok
  });
  if (!outcome.ok || !outcome.value) return fail(outcome.error?.status ?? 502, outcome.error?.message ?? 'Assistenten svarade inte.');
  return okResult(outcome.value);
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
        revisions: check.revisions,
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

/** Undantar ärendet från den automatiska gallringen, eller tar bort undantaget. */
export async function setRedactionKeep(
  userPb: PocketBase,
  user: RedactionUser,
  id: string,
  keep: unknown
): Promise<StoreResult<{ keep: boolean }>> {
  if (typeof keep !== 'boolean') return fail(400, 'Ogiltigt värde.');
  const su = await superuser();
  if (!su) return fail(503, NO_SUPERUSER);
  const row = await loadForUser(su, user, id);
  if (!row) return fail(404, 'Ärendet hittades inte.');
  if (!canManageRedaction(viewerOf(user), row)) {
    return fail(403, 'Bara ledningen eller den som lade upp handlingen kan ändra gallringen.');
  }
  try {
    const updated = await su.collection(REDACTIONS).update<Record<string, unknown>>(id, { keep });
    // PocketBase släpper okända fält tyst (§ 24.4): läs tillbaka.
    if (keep && updated.keep !== true) return fail(503, REDACTION_MIGRATION_HINT);
  } catch (err) {
    console.error('[redaction] keep failed', { id, status: statusOf(err) });
    return fail(500, 'Kunde inte spara.');
  }
  await logAgentAction(userPb, {
    actor: actorOf(user),
    action_type: 'update',
    collection: REDACTIONS,
    record_id: id,
    field: 'keep',
    after_value: { procurement: row.procurement, keep }
  });
  return okResult({ keep });
}

/**
 * Kontrollerar den SPARADE maskade filen på nytt: kontrollsumman mot den som
 * räknades när filen skapades, och samma kontroll av filens innehåll som då
 * (bara bilder, ingen text, varje maskerad yta svart, en enda PDF-revision).
 * Ändrar ingenting.
 */
export async function reverifyRedaction(
  user: RedactionUser,
  id: string
): Promise<StoreResult<{ ok: boolean; checkedAt: string; sha256Matches: boolean; revisions: number; problems: string[] }>> {
  const su = await superuser();
  if (!su) return fail(503, NO_SUPERUSER);
  const row = await loadForUser(su, user, id);
  if (!row) return fail(404, 'Ärendet hittades inte.');
  if (row.status !== 'done' || !row.output) return fail(409, 'Ärendet har ingen maskad fil än.');
  let bytes: Uint8Array;
  try {
    const res = await fetchProtectedFile(su, id, row.output);
    if (!res.ok) throw new Error(String(res.status));
    bytes = new Uint8Array(await res.arrayBuffer());
  } catch (err) {
    console.error('[redaction] reverify fetch failed', { id, message: (err as Error)?.message });
    return fail(502, 'Den maskade filen kunde inte hämtas.');
  }
  const sha256Matches = Boolean(row.output_sha256) && sha256(bytes) === row.output_sha256;
  const problems: string[] = [];
  if (!sha256Matches) problems.push('Filens kontrollsumma stämmer inte med den som sparades när filen skapades.');
  let revisions = 0;
  try {
    const check = await verifyMaskedPdf(bytes, { pages: row.page_count, masks: row.output_masks });
    problems.push(...check.problems);
    revisions = check.revisions;
  } catch (err) {
    console.error('[redaction] reverify failed', { id, name: (err as Error)?.name });
    return fail(500, 'Den maskade filen kunde inte kontrolleras.');
  }
  return okResult({ ok: problems.length === 0, checkedAt: new Date().toISOString(), sha256Matches, revisions, problems });
}

export interface RedactionDisclosureInput {
  request_summary?: unknown;
  requested_at?: unknown;
  note?: unknown;
  /** Lagrum — förifylls ur maskningarna men kan ändras av den som loggar. */
  secrecy_basis?: unknown;
}

/**
 * Loggar utlämnandet av den maskade filen i diariets utlämnandelogg (§ 60).
 * Utfallet är "Utlämnad med maskning" när filen har maskningar, annars
 * "Utlämnad". Samma roller som förvaltar diariet (admin/incubator_lead);
 * skrivningen går genom diariets eget skrivlager. Den som begär ut en
 * handling har rätt att vara anonym — loggen frågar aldrig efter vem.
 */
export async function logRedactionDisclosure(
  userPb: PocketBase,
  user: RedactionUser,
  id: string,
  input: RedactionDisclosureInput
): Promise<StoreResult<{ disclosedAt: string; count: number }>> {
  const su = await superuser();
  if (!su) return fail(503, NO_SUPERUSER);
  const row = await loadForUser(su, user, id);
  if (!row) return fail(404, 'Ärendet hittades inte.');
  if (row.status !== 'done' || !row.output) {
    return fail(409, 'Skapa den maskade filen innan utlämnandet loggas.');
  }
  const masked = row.output_masks.length > 0;
  const basis = typeof input.secrecy_basis === 'string' && input.secrecy_basis.trim()
    ? input.secrecy_basis
    : redactionBasisText(row.output_masks);
  const logged = await logDisclosure(actorOf(user), {
    request_summary: input.request_summary,
    requested_at: input.requested_at,
    outcome: masked ? 'partial' : 'released',
    secrecy_basis: masked ? basis : '',
    note: input.note
  });
  if (!logged.ok) {
    return fail(logged.code === 'FORBIDDEN' || logged.code === 'FIELD_NOT_WRITABLE' ? 403 : logged.code === 'INVALID_VALUE' ? 400 : 500, logged.error);
  }
  const disclosedAt = new Date().toISOString();
  const count = row.disclosure_count + 1;
  try {
    await su.collection(REDACTIONS).update(id, { disclosed_at: disclosedAt, disclosure_count: count });
  } catch (err) {
    // Utlämnandet ÄR loggat i diariet; bara markeringen på ärendet saknas.
    console.error('[redaction] disclosure mark failed', { id, status: statusOf(err) });
  }
  await logAgentAction(userPb, {
    actor: actorOf(user),
    action_type: 'update',
    collection: REDACTIONS,
    record_id: id,
    field: 'disclosed_at',
    after_value: { procurement: row.procurement, disclosed: true, masked }
  });
  return okResult({ disclosedAt, count });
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
