import 'server-only';
import type PocketBase from 'pocketbase';
import type { GeneratedFileRef, UserFile, UserFileDocKind } from '@platform/shared';
import { writeWithFallback } from '@/lib/core/write/helpers';
import { LockTimeoutError, withDistributedLock } from '@/lib/distributed-lock';
import { pbFieldCodes, pbStatus } from '@/lib/pb-error';
import { extractAndIndexUserFile } from '@/lib/user-files-index.server';
import { renderDocument } from './index';
import { saveGeneratedFile } from './save';
import { loadBildbankPhotos } from './photos.server';
import { renderPreviewSvg } from './preview';
import { MIME, safeFilename } from './brand';
import type { DocumentSpec } from './types';
import {
  isSameEditSession,
  parseDocumentHistory,
  parseStoredDocument,
  pushDocumentHistory,
  toStoredDocument,
  versionInfo,
  type DocumentEditor,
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

/** Omslag, sektioner, citat och avslut i en presentation; omslaget i PDF/Word. */
function photoSlots(spec: DocumentSpec): number {
  if (spec.kind === 'xlsx' || spec.letter) return 0;
  return spec.kind === 'pptx' ? 4 : 1;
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

function refOf(rec: UserFile, doc: StoredDocument | null, rev: number): GeneratedFileRef {
  const preview = doc ? previewOf(doc.spec) : undefined;
  return {
    user_file_id: rec.id,
    filename: rec.filename,
    mime: rec.mime || '',
    doc_kind: (rec.doc_kind || 'other') as UserFileDocKind,
    size_bytes: rec.size_bytes || 0,
    ...(preview ? { preview_svg: preview } : {}),
    ...(doc ? { editable: true, rev, title: doc.spec.title } : {})
  };
}

function stateOf(rec: UserFile): DocumentState {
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
    photos: photoRefs(doc?.photo_ids)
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
  chatThreadId?: string;
}

export interface CreatedDocument {
  ref: GeneratedFileRef;
  photosUsed: number;
  /** Bildbanken saknar foton helt (omslaget blev en svart yta). */
  bankEmpty: boolean;
}

/** Renderar ett nytt dokument, sparar filen i ägarens Filer och strukturen med den. */
export async function createGeneratedDocument(p: CreateDocumentParams): Promise<CreatedDocument> {
  const spec: DocumentSpec = { ...p.spec };
  let photoIds: string[] = [];
  let bankEmpty = false;
  const slots = photoSlots(spec);
  if (slots > 0) {
    const bank = await loadBildbankPhotos(p.pb, p.tenant, { seed: spec.title, max: slots, preferIds: p.preferPhotoIds ?? [] });
    if (bank.photos.length) {
      spec.photos = bank.photos;
      photoIds = bank.ids;
    } else if (bank.available === 0) bankEmpty = true;
  }
  const rendered = await renderDocument(spec);
  const ref = await saveGeneratedFile({
    pb: p.pb,
    tenant: p.tenant,
    ownerUserId: p.ownerUserId,
    rendered,
    docKind: spec.kind,
    chatThreadId: p.chatThreadId
  });

  // Strukturen sparas i ett eget steg (JSON-kropp). Går det inte — t.ex. för
  // att fälten saknas i schemat — finns filen ändå och kan laddas ned; den
  // kan då bara inte öppnas för redigering.
  const stored = toStoredDocument(spec, photoIds, { by: 'agent', at: new Date().toISOString() });
  try {
    const rec = (await writeWithFallback(p.pb, (client) =>
      client.collection('user_files').update(ref.user_file_id, { spec: stored, spec_rev: 1, spec_history: [] })
    )) as unknown as UserFile;
    if (parseStoredDocument(rec.spec)) {
      return {
        ref: { ...ref, editable: true, rev: 1, title: spec.title },
        photosUsed: photoIds.length,
        bankEmpty
      };
    }
    console.warn('[documents] spec not stored — user_files.spec missing (migration 1700000230)');
  } catch (err) {
    console.warn('[documents] could not store spec', { status: pbStatus(err), fields: Object.keys(pbFieldCodes(err)) });
  }
  return { ref, photosUsed: photoIds.length, bankEmpty };
}

// ── Läsa ──────────────────────────────────────────────────────────────────

export async function loadDocumentState(
  pb: PocketBase,
  owner: DocumentOwner,
  fileId: string
): Promise<DocumentState | null> {
  const rec = await loadOwnedFile(pb, owner, fileId);
  return rec ? stateOf(rec) : null;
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
    const res = await pb.collection('user_files').getList(1, ids.length, {
      filter: pb.filter(`owner = {:owner} && tenant = {:tenant} && (${clauses.join(' || ')})`, params),
      fields: 'id,owner,tenant,filename,mime,doc_kind,size_bytes,spec,spec_rev,updated'
    });
    return (res.items as unknown as UserFile[])
      .filter((r) => r.owner === owner.id && r.tenant === owner.tenant)
      .map((r) => {
        const doc = parseStoredDocument(r.spec);
        return refOf(r, doc, doc ? Math.max(1, Number(r.spec_rev) || 1) : 0);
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
  const wanted = opts.photoIds ?? current.photo_ids ?? [];
  // Ett brev har inga foton — men valet av foton behålls, så de kommer
  // tillbaka om brevlayouten tas bort igen.
  let photoIds: string[] = photoSlots(next) > 0 ? [] : wanted;
  if (wanted.length && photoSlots(next) > 0) {
    const bank = await loadBildbankPhotos(pb, owner.tenant, { seed: next.title, max: wanted.length, preferIds: wanted });
    if (bank.photos.length) {
      next.photos = bank.photos;
      photoIds = bank.ids;
    }
  }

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

  // Var filen sökbar i chatten (§ 27) ska den förbli det med det nya innehållet.
  if (rec.indexed) {
    void extractAndIndexUserFile(pb, owner.tenant, owner.id, rec.id).catch(() => 0);
  }
  return { ok: true, ref: refOf(saved, savedDoc, nextRev), state: stateOf(saved) };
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
