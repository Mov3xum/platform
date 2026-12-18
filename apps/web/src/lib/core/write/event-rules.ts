import 'server-only';
import type PocketBase from 'pocketbase';
import { validateEventRuleInput, type EventRuleInput } from '@platform/shared';
import { sanitizePersonnummer } from '@/lib/import/crm-excel';
import { describePbError } from '@/lib/pb-error';
import { canCreateRecord, canWriteField } from './writable-fields';
import { logAgentAction } from './audit';
import { getRecordInTenant, writeWithFallback } from './helpers';
import type { Actor, WriteResult } from './types';
import { fail, ok } from './types';

/**
 * Eventchecklistans regler (CLAUDE.md § 73) — skrivlagret. Ledningen
 * (SCHEDULE_MANAGE i `writable-fields.ts`) skapar, ändrar och tar bort;
 * agenten är nekad (rutinen är styrning, inte en skrivning å någons vägnar).
 * Samma mönster som `upsertSupportCheckRule` (§ 46.6).
 */

const RULES = 'event_rules';

function policyFail<T>(actor: Actor, reason?: string): WriteResult<T> {
  return fail(actor.kind === 'agent' ? 'FIELD_NOT_WRITABLE' : 'FORBIDDEN', reason ?? 'Skrivning nekad.');
}

export async function upsertEventRule(
  pb: PocketBase,
  actor: Actor,
  ruleId: string | null,
  input: Partial<Record<keyof EventRuleInput, unknown>>
): Promise<WriteResult<{ ruleId: string; name: string }>> {
  const policy = ruleId ? canWriteField(actor, RULES, 'name') : canCreateRecord(actor, RULES);
  if (!policy.ok) return policyFail(actor, policy.reason);
  const v = validateEventRuleInput(input);
  if (!v.ok) return fail('INVALID_VALUE', v.error);
  const payload: Record<string, unknown> = {
    ...v.value,
    task_title: sanitizePersonnummer(v.value.task_title),
    event_type: v.value.event_type ?? null
  };
  const audit = { name: payload.name, anchor: payload.anchor, offset_days: payload.offset_days, action: payload.action, active: payload.active };
  if (ruleId) {
    const row = await getRecordInTenant<{ id: string; tenant?: string; name?: string }>(pb, actor, RULES, ruleId.trim(), 'id,tenant,name');
    if (!row) return fail('NOT_FOUND', 'Regeln hittades inte i din organisation.');
    try {
      await writeWithFallback(pb, (c) => c.collection(RULES).update(row.id, payload));
    } catch (err) {
      return fail('DB_ERROR', describePbError(err, 'Kunde inte spara regeln.'));
    }
    await logAgentAction(pb, { actor, action_type: 'update', collection: RULES, record_id: row.id, before_value: { name: row.name }, after_value: audit });
    return ok({ ruleId: row.id, name: v.value.name });
  }
  let created: { id: string };
  try {
    created = await writeWithFallback(pb, (c) =>
      c.collection(RULES).create<{ id: string }>({ ...payload, tenant: actor.tenant, created_by: actor.id })
    );
  } catch (err) {
    return fail('DB_ERROR', describePbError(err, 'Kunde inte skapa regeln.'));
  }
  await logAgentAction(pb, { actor, action_type: 'create', collection: RULES, record_id: created.id, after_value: audit });
  return ok({ ruleId: created.id, name: v.value.name });
}

export async function deleteEventRule(pb: PocketBase, actor: Actor, ruleId: string): Promise<WriteResult<{ ruleId: string }>> {
  const p = canWriteField(actor, RULES, 'active');
  if (!p.ok) return policyFail(actor, p.reason);
  const row = await getRecordInTenant<{ id: string; tenant?: string; name?: string }>(pb, actor, RULES, ruleId.trim(), 'id,tenant,name');
  if (!row) return fail('NOT_FOUND', 'Regeln hittades inte i din organisation.');
  try {
    await writeWithFallback(pb, (c) => c.collection(RULES).delete(row.id));
  } catch (err) {
    return fail('DB_ERROR', describePbError(err, 'Kunde inte ta bort regeln.'));
  }
  await logAgentAction(pb, { actor, action_type: 'update', collection: RULES, record_id: row.id, before_value: { name: row.name }, after_value: { deleted: true, name: row.name } });
  return ok({ ruleId: row.id });
}
