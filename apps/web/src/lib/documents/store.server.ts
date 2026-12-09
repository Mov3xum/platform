import 'server-only';
import type PocketBase from 'pocketbase';
import type { DocumentCoverRef, GeneratedFileRef, UserFile, UserFileDocKind } from '@platform/shared';
import { writeWithFallback } from '@/lib/core/write/helpers';
import { LockTimeoutError, withDistributedLock } from '@/lib/distributed-lock';
import { pbFieldCodes, pbStatus } from '@/lib/pb-error';
import { extractAndIndexUserFile } from '@/lib/user-files-index.server';
import { renderDocument } from './index';
import { saveGeneratedFile } from './save';
import { loadBildbankPhotos } from './photos.server';
import { documentPhotoCapacity, documentPhotoSlots, type DocumentPhotoContext } from './photo-policy';
import { loadDocumentLogos, type LoadedDocumentLogos } from './logos.server';
import { renderPreviewSvg } from './preview';
import { MIME, safeFilename } from './brand';
import { PHOTO_NONE, explicitPhotoIds, paperCoverSlot } from './doc-layout';
import { EXPORT_FORMAT_NAME, planExport, type ExportFormat } from './export';
import { renderDeckPdf } from './render-deck-pdf';
import type { DocumentSpec } from './types';
import {
  isSameEditSession,
  parseDocumentHistory,
  parseStoredDocument,
  pushDocumentHistory,
  toStoredDocument,
  versionInfo,
  type DocumentEditor,
  type DocumentLogoRefs,
  type DocumentPhotoRef,
  type DocumentState,
  type DocumentVersionInfo,
  type StoredDocument
} from './doc-edit';

export type { DocumentPhotoRef, DocumentState } from './doc-edit';

// Dokument i chatten (§ 64) — lagring. ENDA vägen som skriver ett dokuments
// struktur: varje version valideras (av anroparen, via validateDocumentSpec),
// filen byggs om ur strukturen och post + fil skrivs i samma anrop. Används av
// chattens verktyg (generate_document / edit_document) och av dokumentpanelen
// (/api/files/[id]/document).
//
// `user_files` är STRIKT ägaren-bara (§ 17.2): ägare och tenant verifieras i
// koden före varje läsning och skrivning — superuser-reserven i skrivvägen är
// robusthet (PB:s tysta regel-nekande, § 21.3), aldrig behörighet.

const MAX_PREVIEW = 24_000;
const SCHEMA_HINT =
  'Dokumentets struktur kunde inte sparas — fälten saknas på servern (migration 1700000230). Be en administratör köra "Sync PocketBase".';

export interface DocumentOwner {
  id: string;
  tenant: string;
}

export type DocumentSaveResult =
  | { ok: true; ref: GeneratedFileRef; state: DocumentState }
  | { ok: false; status: number; error: string };

/**
 * Platser för foton i dokumentets FORMAT: omslag, sektioner, citat och avslut
 * i en presentation; omslaget i PDF/Word. Om ett NYTT dokument får foton
 * avgörs av `documentPhotoSlots` (photo-policy.ts) — inte varje dokument.
 */
const photoSlots = documentPhotoCapacity;

/**
 * Så många av plattformens egna foton dokumentet behöver. En rapport vars
 * omslag är utan bild, eller har ett uttryckligt valt foto, behöver inget.
 */
function autoPhotoSlots(spec: DocumentSpec): number {
  const slots = photoSlots(spec);
  if (slots === 0 || spec.kind === 'pptx') return slots;
  return paperCoverSlot(spec) === 0 ? slots : 0;
}

/** Uttryckligt valda foton (bildbankens id:n) som filen ska bära. */
function chosenPhotoIds(spec: DocumentSpec): string[] {
  if (photoSlots(spec) === 0) return [];
  if (spec.kind === 'pptx') return explicitPhotoIds(spec);
  const slot = paperCoverSlot(spec);
  return typeof slot === 'string' ? [slot] : [];
}

function previewOf(spec: DocumentSpec): string | undefined {
  try {
    const svg = renderPreviewSvg(spec);
    return svg.length <= MAX_PREVIEW ? svg : undefined;
  } catch {
    return undefined;
  }
}

function photoRefs(ids: string[] | undefined): DocumentPhotoRef[] {
  return (ids ?? []).map((id) => ({ id, url: `/api/kommunikation/resources/${id}/file?thumb=1` }));
}

function logoRef(brand: LoadedDocumentLogos, surface: 'light' | 'dark') {
  const logo = brand.logos[surface];
  return logo
    ? { url: `/api/documents/logo?yta=${surface}&v=${encodeURIComponent(brand.version)}`, width: logo.width, height: logo.height }
    : null;
}

/**
 * Omslaget som kortet i chatten ritar (samma uppställning som filens första
 * bild). Bara presentationer — övriga dokument visar förhandsbilden.
 */
function coverOf(doc: StoredDocument, brand?: LoadedDocumentLogos): DocumentCoverRef | undefined {
  if (doc.spec.kind !== 'pptx') return undefined;
  // Samma regel som renderaren: bortvalt foto ⇒ inget, valt foto ⇒ det,
  // annars plattformens första.
  const chosen = doc.spec.cover_photo;
  const photoId = chosen === PHOTO_NONE ? undefined : chosen || doc.photo_ids?.[0];
  const logo = brand ? logoRef(brand, 'dark') : null;
  return {
    ...(doc.spec.subtitle ? { subtitle: doc.spec.subtitle } : {}),
    ...(doc.spec.eyebrow?.trim() ? { eyebrow: doc.spec.eyebrow.trim() } : {}),
    ...(photoId ? { photo_id: photoId } : {}),
    ...(logo ? { logo } : {})
  };
}

function refOf(rec: UserFile, doc: StoredDocument | null, rev: number, brand?: LoadedDocumentLogos): GeneratedFileRef {
  const preview = doc ? previewOf(doc.spec) : undefined;
  const cover = doc ? coverOf(doc, brand) : undefined;
  return {
    user_file_id: rec.id,
    filename: rec.filename,
    mime: rec.mime || '',
    doc_kind: (rec.doc_kind || 'other') as UserFileDocKind,
    size_bytes: rec.size_bytes || 0,
    ...(preview ? { preview_svg: preview } : {}),
    ...(doc ? { editable: true, rev, title: doc.spec.title } : {}),
    ...(cover ? { cover } : {})
  };
}

/** Logotyperna som panelen visar — serveras av /api/documents/logo (samma bild som i filen). */
function logoRefs(brand: LoadedDocumentLogos): DocumentLogoRefs {
  return { light: logoRef(brand, 'light'), dark: logoRef(brand, 'dark') };
}

function stateOf(rec: UserFile, brand: LoadedDocumentLogos): DocumentState {
  const doc = parseStoredDocument(rec.spec);
  const rev = doc ? Math.max(1, Number(rec.spec_rev) || 1) : 0;
  const history = doc ? parseDocumentHistory(rec.spec_history) : [];
  const versions = history.map(versionInfo);
  if (doc) {
    versions.push({ rev, at: doc.at || rec.updated, by: doc.by || 'agent', title: doc.spec.title });
  }
  return {
    file: {
      id: rec.id,
      filename: rec.filename,
      doc_kind: (rec.doc_kind || 'other') as UserFileDocKind,
      mime: rec.mime || '',
      size_bytes: rec.size_bytes || 0,
      updated: rec.updated,
      chat_thread: rec.chat_thread || ''
    },
    editable: !!doc,
    doc,
    rev,
    versions: versions.sort((a, b) => b.rev - a.rev),
    photos: photoRefs(doc?.photo_ids),
    logos: logoRefs(brand)
  };
}

async function loadOwnedFile(pb: PocketBase, owner: DocumentOwner, fileId: string): Promise<UserFile | null> {
  if (!/^[a-z0-9]{15}$/.test(fileId)) return null;
  try {
    const rec = (await pb.collection('user_files').getOne(fileId)) as unknown as UserFile;
    if (rec.owner !== owner.id || rec.tenant !== owner.tenant) return null;
    return rec;
  } catch {
    return null;
  }
}

// ── Skapa ─────────────────────────────────────────────────────────────────

export interface CreateDocumentParams {
  pb: PocketBase;
  tenant: string;
  ownerUserId: string;
  /** Validerad spec (validateDocumentSpec). */
  spec: DocumentSpec;
  /** Foton användaren valt uttryckligen (bildbankens id:n). */
  preferPhotoIds?: string[];
  /**
   * Avgör om ett Word-/PDF-dokument får omslagsfoto (mall, portalens agent).
   * Utelämnad = bara presentationer och uttryckligt valda foton.
   */
  photoContext?: Omit<DocumentPhotoContext, 'explicit'>;
  chatThreadId?: string;
}

export interface CreatedDocument {
  ref: GeneratedFileRef;
  photosUsed: number;
  /** Dokumentet skulle ha foton men bildbanken saknar foton helt (omslaget blev en svart yta). */
  bankEmpty: boolean;
}

/** Renderar ett nytt dokument, sparar filen i ägarens Filer och strukturen med den. */
export async function createGeneratedDocument(p: CreateDocumentParams): Promise<CreatedDocument> {
  const spec: DocumentSpec = { ...p.spec };
  let photoIds: string[] = [];
  let bankEmpty = false;
  const preferIds = p.preferPhotoIds ?? [];
  // Foton ur bildbanken: presentationer och det som hör till Kommunikation —
  // inte varje dokument (photo-policy.ts).
  const slots = documentPhotoSlots(spec, { ...p.photoContext, explicit: preferIds.length > 0 });
  if (slots > 0) {
    const bank = await loadBildbankPhotos(p.pb, p.tenant, {
      seed: spec.title,
      max: slots,
      preferIds,
      explicitIds: explicitPhotoIds(spec)
    });
    if (bank.photos.length) {
      spec.photos = bank.photos;
      photoIds = bank.ids;
    } else if (slots > 0 && bank.available === 0) bankEmpty = true;
    if (Object.keys(bank.byId).length) spec.photoBank = bank.byId;
  }
  const brand = await loadDocumentLogos(p.pb, p.tenant);
  spec.logos = brand.logos;
  const rendered = await renderDocument(spec);
  const ref = await saveGeneratedFile({
    pb: p.pb,
    tenant: p.tenant,
    ownerUserId: p.ownerUserId,
    rendered,
    docKind: spec.kind,
    chatThreadId: p.chatThreadId,
    deferIndex: true
  });
  // Sökbar i chatten (§ 27) först när strukturen nedan är skriven — annars
  // tävlar indexeringens skrivningar med den om samma post.
  const indexInBackground = () => {
    void extractAndIndexUserFile(p.pb, p.tenant, p.ownerUserId, ref.user_file_id).catch(() => 0);
  };

  // Strukturen sparas i ett eget steg (JSON-kropp). Går det inte — t.ex. för
  // att fälten saknas i schemat — finns filen ändå och kan laddas ned; den
  // kan då bara inte öppnas för redigering.
  const stored = toStoredDocument(spec, photoIds, { by: 'agent', at: new Date().toISOString() });
  try {
    const rec = (await writeWithFallback(p.pb, (client) =>
      client.collection('user_files').update(ref.user_file_id, { spec: stored, spec_rev: 1, spec_history: [] })
    )) as unknown as UserFile;
    if (parseStoredDocument(rec.spec)) {
      const cover = coverOf(stored, brand);
      indexInBackground();
      return {
        ref: { ...ref, editable: true, rev: 1, title: spec.title, ...(cover ? { cover } : {}) },
        photosUsed: photoIds.length,
        bankEmpty
      };
    }
    console.warn('[documents] spec not stored — user_files.spec missing (migration 1700000230)');
  } catch (err) {
    console.warn('[documents] could not store spec', { status: pbStatus(err), fields: Object.keys(pbFieldCodes(err)) });
  }
  indexInBackground();
  return { ref, photosUsed: photoIds.length, bankEmpty };
}

// ── Läsa ──────────────────────────────────────────────────────────────────

export async function loadDocumentState(
  pb: PocketBase,
  owner: DocumentOwner,
  fileId: string
): Promise<DocumentState | null> {
  const rec = await loadOwnedFile(pb, owner, fileId);
  return rec ? stateOf(rec, await loadDocumentLogos(pb, owner.tenant)) : null;
}

/**
 * Färska referenser för dokument som visas i en tråd: filnamn, storlek och
 * förhandsbild följer senaste versionen även om kortet i tråden är äldre.
 * Bara ägarens egna filer returneras; okända id:n hoppas över.
 */
export async function loadDocumentRefs(
  pb: PocketBase,
  owner: DocumentOwner,
  fileIds: string[]
): Promise<GeneratedFileRef[]> {
  const ids = Array.from(new Set(fileIds.filter((id) => /^[a-z0-9]{15}$/.test(id)))).slice(0, 20);
  if (!ids.length) return [];
  const params: Record<string, string> = { owner: owner.id, tenant: owner.tenant };
  const clauses = ids.map((id, i) => {
    params[`id${i}`] = id;
    return `id = {:id${i}}`;
  });
  try {
    const brand = await loadDocumentLogos(pb, owner.tenant);
    const res = await pb.collection('user_files').getList(1, ids.length, {
      filter: pb.filter(`owner = {:owner} && tenant = {:tenant} && (${clauses.join(' || ')})`, params),
      fields: 'id,owner,tenant,filename,mime,doc_kind,size_bytes,spec,spec_rev,updated'
    });
    return (res.items as unknown as UserFile[])
      .filter((r) => r.owner === owner.id && r.tenant === owner.tenant)
      .map((r) => {
        const doc = parseStoredDocument(r.spec);
        return refOf(r, doc, doc ? Math.max(1, Number(r.spec_rev) || 1) : 0, brand);
      });
  } catch {
    return [];
  }
}

// ── Ändra ─────────────────────────────────────────────────────────────────

/**
 * Sparar en ny version: bygger om filen ur `spec` och skriver fil, struktur
 * och historik i ETT anrop. `baseRev` (panelens version) skyddar mot att en
 * ändring från chatten skrivs över av en äldre flik — då svaras 409.
 */
export async function saveDocumentRevision(
  pb: PocketBase,
  owner: DocumentOwner,
  fileId: string,
  spec: DocumentSpec,
  by: DocumentEditor,
  opts: { baseRev?: number; photoIds?: string[] } = {}
): Promise<DocumentSaveResult> {
  if (!/^[a-z0-9]{15}$/.test(fileId)) return { ok: false, status: 404, error: 'Dokumentet hittades inte.' };
  // Läsning, versionskontroll och skrivning sker under ETT lås per dokument —
  // annars kan två sparningar (två ändringar från chatten i samma tur, eller
  // panelen och chatten samtidigt) båda utgå från version N och den ena tyst
  // skriva över den andra.
  try {
    return await withDistributedLock(`doc:${fileId}`, () => saveRevisionLocked(pb, owner, fileId, spec, by, opts), {
      ttlMs: 45_000,
      waitMs: 25_000
    });
  } catch (err) {
    if (err instanceof LockTimeoutError) {
      return { ok: false, status: 409, error: 'Dokumentet sparas redan av en annan ändring. Försök igen om en stund.' };
    }
    throw err;
  }
}

async function saveRevisionLocked(
  pb: PocketBase,
  owner: DocumentOwner,
  fileId: string,
  spec: DocumentSpec,
  by: DocumentEditor,
  opts: { baseRev?: number; photoIds?: string[] }
): Promise<DocumentSaveResult> {
  const rec = await loadOwnedFile(pb, owner, fileId);
  if (!rec) return { ok: false, status: 404, error: 'Dokumentet hittades inte.' };
  const current = parseStoredDocument(rec.spec);
  if (!current) {
    return {
      ok: false,
      status: 409,
      error: 'Det här dokumentet skapades innan visning i chatten fanns och kan inte redigeras — be chatten skapa det på nytt.'
    };
  }
  if (spec.kind !== current.spec.kind) {
    return { ok: false, status: 400, error: 'Dokumentets format kan inte bytas.' };
  }
  const curRev = Math.max(1, Number(rec.spec_rev) || 1);
  if (opts.baseRev !== undefined && opts.baseRev !== curRev) {
    return {
      ok: false,
      status: 409,
      error: 'Dokumentet har ändrats sedan du öppnade det (till exempel av chatten). Läs in den senaste versionen och gör ändringen igen.'
    };
  }

  // Samma foton som förut, så en textändring aldrig byter bild på omslaget.
  const next: DocumentSpec = { ...spec };
  delete next.photos;
  delete next.photoBank;
  const wanted = opts.photoIds ?? current.photo_ids ?? [];
  // Foton användaren valt för enskilda bilder (§ 68) — läses ur tenantens bildbank.
  const explicit = chosenPhotoIds(next);
  const autoSlots = autoPhotoSlots(next);
  // En rapport som får tillbaka "plattformen väljer" efter att omslaget varit
  // utan eget foto har inget sparat val att återanvända — då väljs ett nytt.
  const fresh =
    !wanted.length && autoSlots > 0 && next.kind !== 'pptx' && paperCoverSlot(current.spec) !== 0 ? autoSlots : 0;
  // Ett brev har inga foton, och en rapport kan ha omslaget utan bild — men
  // plattformens val behålls, så samma foto kommer tillbaka om brevlayouten
  // tas bort eller bilden läggs tillbaka.
  let photoIds: string[] = autoSlots > 0 ? [] : wanted;
  if ((autoSlots > 0 && (wanted.length || fresh)) || explicit.length) {
    const bank = await loadBildbankPhotos(pb, owner.tenant, {
      seed: next.title,
      max: autoSlots > 0 ? wanted.length || fresh : 0,
      preferIds: wanted,
      explicitIds: explicit
    });
    if (autoSlots > 0 && bank.photos.length) {
      next.photos = bank.photos;
      photoIds = bank.ids;
    }
    if (Object.keys(bank.byId).length) next.photoBank = bank.byId;
  }

  // Logotyperna hämtas på nytt vid varje ombyggnad, så ett byte i
  // Kommunikationsportalen slår igenom nästa gång dokumentet sparas.
  const brand = await loadDocumentLogos(pb, owner.tenant);
  next.logos = brand.logos;

  let rendered: Awaited<ReturnType<typeof renderDocument>>;
  try {
    rendered = await renderDocument(next);
  } catch (err) {
    console.error('[documents] render failed', { message: err instanceof Error ? err.message : String(err) });
    return { ok: false, status: 500, error: 'Dokumentet kunde inte byggas om. Ändringen sparades inte.' };
  }

  const nowIso = new Date().toISOString();
  // Användarens egna sparningar i ett och samma arbetspass blir EN post i
  // historiken — annars tränger tio snabba sparningar ut den version chatten
  // skapade, och "Återställ" tappar sitt värde.
  const prior = parseDocumentHistory(rec.spec_history);
  const sameSession =
    by === 'user' && current.by === 'user' && isSameEditSession(current.at, nowIso) && prior.length > 0;
  const history = sameSession
    ? prior
    : pushDocumentHistory(prior, {
        rev: curRev,
        at: current.at || rec.updated,
        by: current.by || 'agent',
        doc: current
      });
  const stored = toStoredDocument(next, photoIds, { by, at: nowIso });
  const filename =
    next.title === current.spec.title ? rec.filename : safeFilename(next.title, next.kind);
  const nextRev = curRev + 1;

  let saved: UserFile;
  try {
    saved = (await writeWithFallback(pb, (client) =>
      client.collection('user_files').update(rec.id, {
        // Ny File per försök — ett FormData-objekt återanvänds inte mellan klienter.
        file: new File([new Uint8Array(rendered.buffer)], filename, { type: MIME[next.kind] }),
        filename,
        mime: MIME[next.kind],
        size_bytes: rendered.buffer.length,
        spec: stored,
        spec_rev: nextRev,
        spec_history: history
      })
    )) as unknown as UserFile;
  } catch (err) {
    console.error('[documents] save failed', { status: pbStatus(err), fields: Object.keys(pbFieldCodes(err)) });
    return { ok: false, status: 502, error: 'Kunde inte spara dokumentet. Försök igen.' };
  }
  if (saved.owner !== owner.id || saved.tenant !== owner.tenant) {
    return { ok: false, status: 500, error: 'Dokumentet fick fel ägare.' };
  }
  const savedDoc = parseStoredDocument(saved.spec);
  if (!savedDoc) return { ok: false, status: 503, error: SCHEMA_HINT };

  // Sökbar i chatten (§ 27) med det nya innehållet.
  void extractAndIndexUserFile(pb, owner.tenant, owner.id, rec.id).catch(() => 0);
  return { ok: true, ref: refOf(saved, savedDoc, nextRev, brand), state: stateOf(saved, brand) };
}

/** Återställer en tidigare version — som en NY version, så inget skrivs över. */
export async function restoreDocumentVersion(
  pb: PocketBase,
  owner: DocumentOwner,
  fileId: string,
  rev: number,
  by: DocumentEditor = 'user'
): Promise<DocumentSaveResult> {
  const rec = await loadOwnedFile(pb, owner, fileId);
  if (!rec) return { ok: false, status: 404, error: 'Dokumentet hittades inte.' };
  const version = parseDocumentHistory(rec.spec_history).find((v) => v.rev === rev);
  if (!version) return { ok: false, status: 404, error: 'Versionen finns inte kvar.' };
  return saveDocumentRevision(pb, owner, fileId, version.doc.spec, by, { photoIds: version.doc.photo_ids ?? [] });
}

// ── Exportera ─────────────────────────────────────────────────────────────

export type DocumentExportResult =
  /** Formatet dokumentet redan är sparat i — den lagrade filen lämnas ut. */
  | { ok: true; stored: true; ref: GeneratedFileRef }
  | { ok: true; stored: false; buffer: Buffer; filename: string; mime: string; format: ExportFormat }
  | { ok: false; status: number; error: string };

const KIND_NOUN: Record<string, string> = {
  pptx: 'En presentation',
  docx: 'Ett dokument',
  pdf: 'Ett dokument',
  xlsx: 'Ett kalkylblad'
};

/**
 * Bygger dokumentet i ett annat format (§ 66): en presentation som PDF (bild
 * för bild) eller Word, en rapport eller ett brev som PDF eller Word. Filen
 * byggs ur den SPARADE strukturen varje gång — med samma foton och aktuella
 * logotyper — och lagras inte: exporten är en kopia, dokumentet ändras aldrig.
 * Ägare och tenant verifieras som vid all annan läsning.
 */
export async function exportDocument(
  pb: PocketBase,
  owner: DocumentOwner,
  fileId: string,
  format: ExportFormat
): Promise<DocumentExportResult> {
  const rec = await loadOwnedFile(pb, owner, fileId);
  if (!rec) return { ok: false, status: 404, error: 'Dokumentet hittades inte.' };
  const doc = parseStoredDocument(rec.spec);
  if (!doc) {
    if (format === rec.doc_kind) return { ok: true, stored: true, ref: refOf(rec, null, 0) };
    return {
      ok: false,
      status: 409,
      error: 'Det här dokumentet skapades innan export fanns och kan bara laddas ned som det är — be chatten skapa det på nytt.'
    };
  }
  const plan = planExport(doc.spec, format);
  if (!plan) {
    return {
      ok: false,
      status: 400,
      error: `${KIND_NOUN[doc.spec.kind] ?? 'Dokumentet'} kan inte laddas ned som ${EXPORT_FORMAT_NAME[format]}.`
    };
  }
  if (plan.mode === 'stored') {
    return { ok: true, stored: true, ref: refOf(rec, doc, Math.max(1, Number(rec.spec_rev) || 1)) };
  }

  const spec: DocumentSpec = { ...plan.spec };
  delete spec.photos;
  delete spec.photoBank;
  // Samma foton som i dokumentet: alla i en presentation, omslagets i ett dokument.
  // En rapport följer omslagets val: bortvalt foto ⇒ inget, valt foto ⇒ det.
  const ids = doc.photo_ids ?? [];
  const cover = paperCoverSlot(spec);
  const wanted = plan.mode === 'deck-pdf' ? ids : cover === 0 ? ids.slice(0, 1) : [];
  const explicit = plan.mode === 'deck-pdf' ? explicitPhotoIds(spec) : typeof cover === 'string' ? [cover] : [];
  if ((wanted.length || explicit.length) && !spec.letter) {
    const bank = await loadBildbankPhotos(pb, owner.tenant, {
      seed: spec.title,
      max: wanted.length,
      preferIds: wanted,
      explicitIds: explicit
    });
    if (wanted.length && bank.photos.length) spec.photos = bank.photos;
    if (Object.keys(bank.byId).length) spec.photoBank = bank.byId;
  }
  spec.logos = (await loadDocumentLogos(pb, owner.tenant)).logos;

  try {
    const buffer = plan.mode === 'deck-pdf' ? await renderDeckPdf(spec) : (await renderDocument(spec)).buffer;
    return { ok: true, stored: false, buffer, filename: safeFilename(spec.title, format), mime: MIME[format], format };
  } catch (err) {
    // Bara feltypen — ett renderingsfel kan citera text ur dokumentet.
    console.error('[documents] export failed', { format, kind: err instanceof Error ? err.name : 'unknown' });
    return { ok: false, status: 500, error: 'Dokumentet kunde inte byggas i det formatet. Försök igen.' };
  }
}

export type DocumentExportFileResult =
  | { ok: true; ref: GeneratedFileRef; created: boolean; format: ExportFormat }
  | { ok: false; status: number; error: string };

/**
 * Exporten som en egen fil i ägarens Filer — för chatten, som lämnar filen
 * som ett kort i tråden. Filen är en kopia utan struktur: den kan laddas ned
 * men inte redigeras (originalet är fortfarande dokumentet man ändrar i).
 */
export async function exportDocumentToFile(
  pb: PocketBase,
  owner: DocumentOwner,
  fileId: string,
  format: ExportFormat,
  chatThreadId?: string
): Promise<DocumentExportFileResult> {
  const out = await exportDocument(pb, owner, fileId, format);
  if (!out.ok) return out;
  if (out.stored) return { ok: true, ref: out.ref, created: false, format };
  try {
    const ref = await saveGeneratedFile({
      pb,
      tenant: owner.tenant,
      ownerUserId: owner.id,
      rendered: { buffer: out.buffer, filename: out.filename, mime: out.mime },
      docKind: format,
      chatThreadId
    });
    return { ok: true, ref, created: true, format };
  } catch (err) {
    console.error('[documents] export save failed', { status: pbStatus(err), fields: Object.keys(pbFieldCodes(err)) });
    return { ok: false, status: 502, error: 'Exporten kunde inte sparas i Filer. Försök igen.' };
  }
}
