import 'server-only';
import type PocketBase from 'pocketbase';
import {
  CONTENT_ITEMS_PER_ISSUE_MAX,
  canTransitionContentItem,
  contentItemFromSuggestion,
  isContentItemStatus,
  validateContentTipInput,
  type ContentItemKind,
  type ContentItemStatus
} from '@platform/shared';
import { describePbError } from '@/lib/pb-error';
import { notify } from '@/lib/notifications-server';
import { CONTENT_ITEMS, CONTENT_MIGRATION_HINT, getContentItem, listContentItems, listNewsletterEditors, loadContentSuggestions } from '@/lib/content-items/data';
import { canCreateRecord, canWriteField } from './writable-fields';
import { logAgentAction } from './audit';
import { getRecordInTenant, writeWithFallback } from './helpers';
import type { Actor, WriteResult } from './types';
import { fail, ok } from './types';

/**
 * Nyhetsbrevsinkorgen (CLAUDE.md § 74) — skrivlagret. Tips lämnas av
 * människor (personal, bolagsmedlem, publik sida via servern); kommunikatören
 * väljer/avfärdar; agenten kopplar bara valda poster till numret
 * (`attachContentItemsToCampaign`) och `used` sätts av kampanjmotorn när
 * numret skickats. Audit är PII-fri (rubrik, slag, status — aldrig e-post).
 */

export const INBOX_PATH = '/kommunikation/nyhetsbrev';

function policyFail<T>(actor: Actor, reason?: string): WriteResult<T> {
  return fail(actor.kind === 'agent' ? 'FIELD_NOT_WRITABLE' : 'FORBIDDEN', reason ?? 'Skrivning nekad.');
}

function statusOf(err: unknown): number | undefined {
  return (err as { status?: number } | null)?.status;
}

export interface SubmitTipParams {
  input: Record<string, unknown>;
  /** `tips` (standard) eller `manual` (kommunikatörens egen notis, direkt vald). */
  kind?: ContentItemKind;
  /** Bolaget tipset gäller — för en bolagsmedlem det egna (verifierat av anroparen mot `linkedStartups`). */
  startupId?: string | null;
  /** En bolagsmedlem tipsar "från bolaget"; personalen "som kollega". */
  source?: 'staff' | 'startup';
  status?: Extract<ContentItemStatus, 'new' | 'picked'>;
}

/** Ett tips från en inloggad (personal eller bolagsmedlem). Notifierar dem som har inkorgen. */
export async function submitContentTip(pb: PocketBase, actor: Actor, params: SubmitTipParams): Promise<WriteResult<{ id: string; title: string }>> {
  const policy = canCreateRecord(actor, CONTENT_ITEMS);
  if (!policy.ok) return policyFail(actor, policy.reason);
  const v = validateContentTipInput(params.input);
  if (!v.ok) return fail('INVALID_VALUE', v.error);
  let startup: string | null = null;
  if (params.startupId) {
    const s = await getRecordInTenant<{ id: string; tenant?: string }>(pb, actor, 'startups', params.startupId, 'id,tenant');
    if (!s) return fail('NOT_FOUND', 'Bolaget hittades inte i din organisation.');
    startup = s.id;
  }
  const kind: ContentItemKind = params.kind === 'manual' ? 'manual' : 'tips';
  const status = params.status === 'picked' ? 'picked' : 'new';
  const now = new Date().toISOString();
  let created: { id: string };
  try {
    created = await writeWithFallback(pb, (c) =>
      c.collection(CONTENT_ITEMS).create<{ id: string }>({
        tenant: actor.tenant,
        kind,
        source: params.source === 'startup' ? 'startup' : 'staff',
        status,
        title: v.value.title,
        text: v.value.text,
        url: v.value.url,
        source_ref: '',
        ...(startup ? { startup } : {}),
        submitted_by: actor.id,
        created_by: actor.id,
        ...(status === 'picked' ? { picked_at: now } : {})
      })
    );
  } catch (err) {
    if (statusOf(err) === 404) return fail('DB_ERROR', CONTENT_MIGRATION_HINT);
    return fail('DB_ERROR', describePbError(err, 'Kunde inte spara tipset.'));
  }
  await logAgentAction(pb, {
    actor,
    action_type: 'create',
    collection: CONTENT_ITEMS,
    record_id: created.id,
    after_value: { title: v.value.title, kind, status, source: params.source === 'startup' ? 'startup' : 'staff' }
  });
  if (status === 'new') {
    await notifyEditors(pb, actor.tenant, created.id, v.value.title, actor.id, params.source === 'startup' ? 'Från ett bolag' : 'Från en kollega');
  }
  return ok({ id: created.id, title: v.value.title });
}

/** Notisen `content_tip` till dem som har inkorgen — slås ihop per inkorg så en tipsvåg blir EN notis. */
export async function notifyEditors(pb: PocketBase, tenant: string, itemId: string, title: string, actorId: string | undefined, who: string): Promise<void> {
  const editors = (await listNewsletterEditors(pb, tenant)).filter((id) => id !== actorId);
  if (editors.length === 0) return;
  await notify(pb, {
    tenant,
    recipients: editors,
    kind: 'content_tip',
    actorId,
    entity: { type: 'content_inbox', id: tenant },
    payload: { title: 'Nytt tips till nyhetsbrevet', snippet: `${who}: ${title}`.slice(0, 200), href: `${INBOX_PATH}#tips-${itemId}` }
  }).catch(() => undefined);
}

/** Kommunikatören flyttar en post: välj, ta tillbaka, avfärda. Aldrig till eller från `used`. */
export async function setContentItemStatus(pb: PocketBase, actor: Actor, id: string, status: unknown): Promise<WriteResult<{ id: string; status: ContentItemStatus }>> {
  const policy = canWriteField(actor, CONTENT_ITEMS, 'status');
  if (!policy.ok) return policyFail(actor, policy.reason);
  if (!isContentItemStatus(status)) return fail('INVALID_VALUE', 'Okänd status.');
  const item = await getContentItem(pb, actor.tenant, id.trim());
  if (!item) return fail('NOT_FOUND', 'Posten hittades inte i din organisation.');
  if (!canTransitionContentItem(item.status, status)) {
    return fail('STATE_TRANSITION', item.status === 'used' ? 'Posten hör till ett skickat nummer och kan inte ändras.' : 'Den ändringen går inte att göra.');
  }
  const payload: Record<string, unknown> = { status };
  if (status === 'picked') payload.picked_at = new Date().toISOString();
  else {
    payload.picked_at = '';
    payload.campaign = '';
  }
  try {
    await writeWithFallback(pb, (c) => c.collection(CONTENT_ITEMS).update(item.id, payload));
  } catch (err) {
    return fail('DB_ERROR', describePbError(err, 'Kunde inte uppdatera posten.'));
  }
  await logAgentAction(pb, {
    actor,
    action_type: 'update',
    collection: CONTENT_ITEMS,
    record_id: item.id,
    field: 'status',
    before_value: { status: item.status },
    after_value: { title: item.title, status }
  });
  return ok({ id: item.id, status });
}

/** Plockar ett förslag ur plattformen (event/bolagsnytt) till nästa nummer — raden skapas först nu. */
export async function pickContentSuggestion(pb: PocketBase, actor: Actor, key: unknown): Promise<WriteResult<{ id: string; title: string }>> {
  const policy = canCreateRecord(actor, CONTENT_ITEMS);
  if (!policy.ok) return policyFail(actor, policy.reason);
  if (typeof key !== 'string' || !key.trim()) return fail('INVALID_VALUE', 'Ogiltigt förslag.');
  const existing = await listContentItems(pb, actor.tenant);
  if (existing.error) return fail('DB_ERROR', existing.error);
  if (existing.items.some((i) => i.source_ref === key)) return fail('STATE_TRANSITION', 'Förslaget är redan tillagt.');
  const { suggestions } = await loadContentSuggestions(pb, actor.tenant, existing.items);
  const s = suggestions.find((x) => x.key === key);
  if (!s) return fail('NOT_FOUND', 'Förslaget finns inte längre.');
  const row = contentItemFromSuggestion(s);
  const now = new Date().toISOString();
  let created: { id: string };
  try {
    created = await writeWithFallback(pb, (c) =>
      c.collection(CONTENT_ITEMS).create<{ id: string }>({
        tenant: actor.tenant,
        kind: row.kind,
        source: 'platform',
        status: 'picked',
        title: row.title,
        text: row.text,
        url: '',
        source_ref: row.source_ref,
        ...(row.startup ? { startup: row.startup } : {}),
        created_by: actor.id,
        picked_at: now
      })
    );
  } catch (err) {
    if (statusOf(err) === 404) return fail('DB_ERROR', CONTENT_MIGRATION_HINT);
    return fail('DB_ERROR', describePbError(err, 'Kunde inte lägga till förslaget.'));
  }
  await logAgentAction(pb, { actor, action_type: 'create', collection: CONTENT_ITEMS, record_id: created.id, after_value: { title: row.title, kind: row.kind, status: 'picked', source: 'platform' } });
  return ok({ id: created.id, title: row.title });
}

/**
 * Kopplar valda poster till ett nummer (utkast i `email_campaigns`). Chatten
 * anropar detta via `create_campaign content_item_ids` (§ 65); posterna blir
 * `picked` med kampanjen satt och märks `used` när numret skickats.
 */
export async function attachContentItemsToCampaign(
  pb: PocketBase,
  actor: Actor,
  campaignId: string,
  ids: readonly string[]
): Promise<WriteResult<{ attached: number; skipped: string[] }>> {
  const policy = canWriteField(actor, CONTENT_ITEMS, 'campaign');
  if (!policy.ok) return policyFail(actor, policy.reason);
  const unique = [...new Set(ids.map((s) => String(s).trim()).filter(Boolean))];
  if (unique.length === 0) return ok({ attached: 0, skipped: [] });
  if (unique.length > CONTENT_ITEMS_PER_ISSUE_MAX) return fail('INVALID_VALUE', `Ett nummer kan bära högst ${CONTENT_ITEMS_PER_ISSUE_MAX} poster.`);
  const campaign = await getRecordInTenant<{ id: string; tenant?: string; status?: string; is_template?: boolean }>(pb, actor, 'email_campaigns', campaignId, 'id,tenant,status,is_template');
  if (!campaign) return fail('NOT_FOUND', 'Utskicket hittades inte i din organisation.');
  if (campaign.is_template) return fail('INVALID_VALUE', 'En mall kan inte bära poster — koppla dem till ett utskick.');
  const now = new Date().toISOString();
  const skipped: string[] = [];
  let attached = 0;
  for (const id of unique) {
    const item = await getContentItem(pb, actor.tenant, id);
    if (!item || item.status === 'used') {
      skipped.push(id);
      continue;
    }
    try {
      await writeWithFallback(pb, (c) =>
        c.collection(CONTENT_ITEMS).update(item.id, { status: 'picked', campaign: campaign.id, ...(item.picked_at ? {} : { picked_at: now }) })
      );
      attached += 1;
    } catch {
      skipped.push(id);
    }
  }
  if (attached > 0) {
    await logAgentAction(pb, {
      actor,
      action_type: 'update',
      collection: CONTENT_ITEMS,
      record_id: campaign.id,
      field: 'campaign',
      after_value: { attached, campaign_id: campaign.id }
    });
  }
  return ok({ attached, skipped });
}

/**
 * Numret är skickat: posterna blir `used`. Anropas av kampanjmotorn med
 * superusern (ingen session) — tenant tas ur kampanjen, aldrig ur anropet.
 */
export async function markContentItemsUsed(su: PocketBase, tenant: string, campaignId: string, actorId?: string | null): Promise<number> {
  let rows: Array<{ id: string; tenant?: string; status?: string }> = [];
  try {
    rows = await su.collection(CONTENT_ITEMS).getFullList<{ id: string; tenant?: string; status?: string }>({
      filter: su.filter('tenant = {:t} && campaign = {:c} && status != "used"', { t: tenant, c: campaignId }),
      fields: 'id,tenant,status',
      batch: 200
    });
  } catch (err) {
    if (statusOf(err) !== 404) console.error('[content-items] could not read campaign items', { status: statusOf(err) });
    return 0;
  }
  const now = new Date().toISOString();
  let n = 0;
  for (const r of rows) {
    if (String(r.tenant) !== tenant) continue;
    try {
      await su.collection(CONTENT_ITEMS).update(r.id, { status: 'used', used_at: now });
      n += 1;
    } catch (err) {
      console.error('[content-items] could not mark used', { status: statusOf(err) });
    }
  }
  if (n > 0 && actorId) {
    await logAgentAction(su, {
      actor: { kind: 'user', id: actorId, tenant, roles: [] },
      action_type: 'update',
      collection: CONTENT_ITEMS,
      record_id: campaignId,
      field: 'used',
      after_value: { used: n, campaign_id: campaignId }
    });
  }
  return n;
}

export async function deleteContentItem(pb: PocketBase, actor: Actor, id: string): Promise<WriteResult<{ id: string }>> {
  const policy = canWriteField(actor, CONTENT_ITEMS, 'status');
  if (!policy.ok) return policyFail(actor, policy.reason);
  const item = await getContentItem(pb, actor.tenant, id.trim());
  if (!item) return fail('NOT_FOUND', 'Posten hittades inte i din organisation.');
  if (item.status === 'used') return fail('STATE_TRANSITION', 'Posten hör till ett skickat nummer och tas inte bort.');
  try {
    await writeWithFallback(pb, (c) => c.collection(CONTENT_ITEMS).delete(item.id));
  } catch (err) {
    return fail('DB_ERROR', describePbError(err, 'Kunde inte ta bort posten.'));
  }
  await logAgentAction(pb, { actor, action_type: 'update', collection: CONTENT_ITEMS, record_id: item.id, before_value: { title: item.title }, after_value: { deleted: true, title: item.title } });
  return ok({ id: item.id });
}
