import 'server-only';
import type PocketBase from 'pocketbase';
import type { SessionUser } from '@/lib/auth.server';
import { logAgentAction, type Actor } from '@/lib/core/write';
import { getSuperuserPb } from '@/lib/integrations/credentials';
import { describePbError, pbFieldCodes, pbStatus } from '@/lib/pb-error';
import { sanitizePersonnummer } from '@/lib/import/crm-excel';
import { FEEDBACK_ITEMS, getFeedbackItem, rowToFeedbackItem, type FeedbackItem, type FeedbackRow } from '@/lib/feedback/data';
import { feedbackAreasForUser } from '@/lib/feedback/areas';
import { notifyNewFeedbackCard } from '@/lib/feedback/notify.server';
import {
  FEEDBACK_ATTACHMENT_HINT,
  FEEDBACK_ATTACHMENT_MAX_FILES,
  canCreateFeedback,
  canEditFeedback,
  feedbackAreaLabel,
  feedbackAttachmentUploadName,
  isFeedbackAttachmentName,
  validateFeedbackAttachments,
  validateFeedbackInput
} from '@platform/shared';

/**
 * Önskemål & buggar (CLAUDE.md § 49) — delad skrivväg för server actions och
 * route-handlers: hjälparna (användartoken först, superuser bara vid tyst
 * regel-nekande efter att rollen prövats), att skapa ett kort och att lägga
 * till och ta bort bilagor.
 *
 * Rollen prövas här; tenant och författare sätts alltid från den inloggade.
 * Audit (`agent_actions`) bär rubrik, typ, sida, status och ANTAL bilagor —
 * aldrig beskrivning eller filnamn.
 */

export type WriteResult<T> = ({ ok: true } & T) | { ok: false; error: string; status: number };

export function feedbackActor(user: SessionUser): Actor {
  return { kind: 'user', id: user.id, tenant: user.tenant, roles: user.roles };
}

export async function feedbackSuperuser(): Promise<PocketBase | null> {
  const su = await getSuperuserPb();
  if (!su.ok) {
    console.error('[feedback] superuser unavailable — ingen fallback', { reason: su.reason });
    return null;
  }
  return su.pb;
}

function isRuleDenial(err: unknown): boolean {
  const status = pbStatus(err);
  return status === 400 || status === 403 || status === 404;
}

function fileRejectionCode(err: unknown): string | null {
  const hit = Object.entries(pbFieldCodes(err)).find(([field]) => field.startsWith('attachments'));
  return hit ? hit[1] : null;
}

/** En avvisad fil (fel typ, för stor) är aldrig ett regel-nekande — ladda inte upp den en gång till. */
function isFileRejection(err: unknown): boolean {
  return fileRejectionCode(err) !== null;
}

/**
 * PocketBase läser filens innehåll och svarar på engelska med hela listan
 * över tillåtna typer. Säg i stället vad som är fel.
 */
function describeWriteError(err: unknown, fallback: string): string {
  const code = fileRejectionCode(err);
  if (!code) return describePbError(err, fallback);
  if (code === 'validation_invalid_mime_type') {
    return `En av filerna har ett innehåll som inte stämmer med filtypen och togs inte emot. ${FEEDBACK_ATTACHMENT_HINT}`;
  }
  if (code === 'validation_file_size_limit') return 'En av filerna är för stor. Högst 25 MB per fil.';
  if (code === 'validation_too_many_files' || code === 'validation_length_too_long') {
    return `Ett kort kan ha högst ${FEEDBACK_ATTACHMENT_MAX_FILES} bilagor.`;
  }
  return `${fallback} Filen togs inte emot.`;
}

/** Skriv via användartoken; superuser bara vid tyst regel-nekande (roll redan verifierad). */
export async function feedbackWrite<T>(
  pb: PocketBase,
  run: (client: PocketBase) => Promise<T>,
  fallback: string
): Promise<T | { error: string }> {
  try {
    return await run(pb);
  } catch (err) {
    if (!isRuleDenial(err) || isFileRejection(err)) return { error: describeWriteError(err, fallback) };
    const su = await feedbackSuperuser();
    if (!su) return { error: describeWriteError(err, fallback) };
    try {
      return await run(su);
    } catch (err2) {
      return { error: describeWriteError(err2, fallback) };
    }
  }
}

export function isFeedbackWriteError(v: unknown): v is { error: string } {
  return typeof v === 'object' && v !== null && 'error' in v && typeof (v as { error: unknown }).error === 'string';
}

/** Läser kortet med användarens token, superuser-fallback vid RLS-miss; tenant verifieras i koden. */
export async function loadFeedbackItem(pb: PocketBase, user: SessionUser, id: string): Promise<FeedbackItem | null> {
  if (!/^[a-zA-Z0-9_-]{6,64}$/.test(id)) return null;
  const own = await getFeedbackItem(pb, user.tenant, id);
  if (own) return own;
  const su = await feedbackSuperuser();
  if (!su) return null;
  return getFeedbackItem(su, user.tenant, id);
}

/**
 * Området måste vara en sida som är aktiverad på den inloggades profil
 * (§ 36.3) — samma lista som dropdownen visar. Vid redigering får kortets
 * befintliga område alltid stå kvar (ledningen kan redigera kort som rör
 * sidor hen själv inte har i sidmenyn).
 */
export function assertFeedbackAreaAllowed(user: SessionUser, area: string, existingArea?: string): string | null {
  if (existingArea && area === existingArea) return null;
  const allowed = feedbackAreasForUser(user).some((a) => a.id === area);
  return allowed ? null : 'Du kan bara lägga kort på sidor som är aktiverade i din egen sidmeny.';
}

export function feedbackAuditSummary(item: Pick<FeedbackItem, 'title' | 'kind' | 'area' | 'status'>): Record<string, unknown> {
  return {
    title: item.title,
    kind: item.kind,
    area: item.area,
    area_label: feedbackAreaLabel(item.area),
    status: item.status
  };
}

const SCHEMA_HINT =
  'Bilagorna kunde inte sparas: fältet saknas i databasen. Kör "Sync PocketBase" (migration 1700000239).';

/** File → Blob med ett ASCII-namn (PocketBase gör om namnet och tappar annars åäö). */
async function toUpload(file: File): Promise<{ blob: Blob; name: string }> {
  // Materialisera filen innan den skickas vidare (Node/undici tappar annars kroppen).
  const buffer = Buffer.from(await file.arrayBuffer());
  return { blob: new Blob([buffer], { type: file.type || 'application/octet-stream' }), name: feedbackAttachmentUploadName(file.name) };
}

// ─── Skapa kort ─────────────────────────────────────────────────────────────

export async function createFeedbackCard(
  pb: PocketBase,
  user: SessionUser,
  input: Record<string, unknown>,
  files: File[]
): Promise<WriteResult<{ id: string; warning?: string }>> {
  if (!canCreateFeedback(user.roles)) {
    return { ok: false, status: 403, error: 'Bara Movexum-personal kan lägga upp kort.' };
  }
  const v = validateFeedbackInput(input);
  if (!v.ok) return { ok: false, status: 400, error: v.error };
  const areaError = assertFeedbackAreaAllowed(user, v.value.area);
  if (areaError) return { ok: false, status: 400, error: areaError };
  const filesOk = validateFeedbackAttachments(files);
  if (!filesOk.ok) return { ok: false, status: 400, error: filesOk.error };

  const title = sanitizePersonnummer(v.value.title);
  const description = sanitizePersonnummer(v.value.description);
  const uploads = await Promise.all(files.map(toUpload));
  const build = () => {
    const fd = new FormData();
    fd.append('tenant', user.tenant);
    fd.append('author', user.id);
    fd.append('title', title);
    fd.append('description', description);
    fd.append('kind', v.value.kind);
    fd.append('area', v.value.area);
    fd.append('status', 'open');
    for (const u of uploads) fd.append('attachments', u.blob, u.name);
    return fd;
  };
  const created = await feedbackWrite(
    pb,
    (c) => c.collection(FEEDBACK_ITEMS).create<FeedbackRow>(build()),
    'Kunde inte spara kortet.'
  );
  if (isFeedbackWriteError(created)) return { ok: false, status: 400, error: created.error };

  // PocketBase släpper okända fält tyst (§ 24.4): räkna vad som faktiskt sparades.
  const stored = rowToFeedbackItem(created).attachments.length;
  const warning = stored < files.length ? `Kortet är upplagt, men ${SCHEMA_HINT.charAt(0).toLowerCase()}${SCHEMA_HINT.slice(1)}` : undefined;

  await logAgentAction(pb, {
    actor: feedbackActor(user),
    action_type: 'create',
    collection: FEEDBACK_ITEMS,
    record_id: created.id,
    after_value: {
      ...feedbackAuditSummary({ title, kind: v.value.kind, area: v.value.area, status: 'open' }),
      description_length: description.length,
      attachment_count: stored
    }
  });
  await notifyNewFeedbackCard({
    id: created.id,
    title,
    description,
    kind: v.value.kind,
    area: v.value.area,
    attachmentCount: stored,
    author: { name: user.name, email: user.email }
  });
  return { ok: true, id: created.id, warning };
}

// ─── Bilagor på ett befintligt kort ─────────────────────────────────────────

/**
 * Lägga till och ta bort bilagor kräver samma rätt som att ändra kortet:
 * den som skrev det (tills det är klart) eller ledningen.
 */
async function loadEditable(pb: PocketBase, user: SessionUser, id: string): Promise<WriteResult<{ item: FeedbackItem }>> {
  const item = await loadFeedbackItem(pb, user, id);
  if (!item) return { ok: false, status: 404, error: 'Kortet hittades inte.' };
  if (!canEditFeedback({ id: user.id, roles: user.roles }, item)) {
    return {
      ok: false,
      status: 403,
      error: 'Bara den som skrev kortet (tills det är klart) eller ledningen kan ändra bilagorna.'
    };
  }
  return { ok: true, item };
}

export async function addFeedbackAttachments(
  pb: PocketBase,
  user: SessionUser,
  id: string,
  files: File[]
): Promise<WriteResult<{ attachments: string[] }>> {
  const loaded = await loadEditable(pb, user, id);
  if (!loaded.ok) return loaded;
  const { item } = loaded;
  if (files.length === 0) return { ok: false, status: 400, error: 'Ingen fil vald.' };
  const filesOk = validateFeedbackAttachments(files, item.attachments.length);
  if (!filesOk.ok) return { ok: false, status: 400, error: filesOk.error };

  const uploads = await Promise.all(files.map(toUpload));
  const build = () => {
    const fd = new FormData();
    for (const u of uploads) fd.append('attachments+', u.blob, u.name);
    return fd;
  };
  const updated = await feedbackWrite(
    pb,
    (c) => c.collection(FEEDBACK_ITEMS).update<FeedbackRow>(id, build()),
    'Kunde inte ladda upp filen.'
  );
  if (isFeedbackWriteError(updated)) return { ok: false, status: 400, error: updated.error };

  const attachments = rowToFeedbackItem(updated).attachments;
  if (attachments.length < item.attachments.length + files.length) {
    return { ok: false, status: 503, error: SCHEMA_HINT };
  }
  await logAgentAction(pb, {
    actor: feedbackActor(user),
    action_type: 'update',
    collection: FEEDBACK_ITEMS,
    record_id: id,
    field: 'attachments',
    before_value: { attachment_count: item.attachments.length },
    after_value: { ...feedbackAuditSummary(item), attachment_count: attachments.length, added: files.length }
  });
  return { ok: true, attachments };
}

export async function removeFeedbackAttachment(
  pb: PocketBase,
  user: SessionUser,
  id: string,
  name: string
): Promise<WriteResult<{ attachments: string[] }>> {
  const loaded = await loadEditable(pb, user, id);
  if (!loaded.ok) return loaded;
  const { item } = loaded;
  if (!isFeedbackAttachmentName(name) || !item.attachments.includes(name)) {
    return { ok: false, status: 404, error: 'Bilagan hittades inte.' };
  }
  const updated = await feedbackWrite(
    pb,
    (c) => c.collection(FEEDBACK_ITEMS).update<FeedbackRow>(id, { 'attachments-': [name] }),
    'Kunde inte ta bort bilagan.'
  );
  if (isFeedbackWriteError(updated)) return { ok: false, status: 400, error: updated.error };

  const attachments = rowToFeedbackItem(updated).attachments;
  await logAgentAction(pb, {
    actor: feedbackActor(user),
    action_type: 'update',
    collection: FEEDBACK_ITEMS,
    record_id: id,
    field: 'attachments',
    before_value: { attachment_count: item.attachments.length },
    after_value: { ...feedbackAuditSummary(item), attachment_count: attachments.length, removed: 1 }
  });
  return { ok: true, attachments };
}
