'use server';

import { revalidatePath } from 'next/cache';
import { getServerPb, requireUser } from '@/lib/auth.server';
import { hasRole } from '@/lib/rbac';
import { deleteEventRule, upsertEventRule, type Actor } from '@/lib/core/write';
import { syncEventChecklistById } from '@/lib/events/checklist.server';
import type { EventRuleInput, Role } from '@platform/shared';

/**
 * Eventchecklistan (CLAUDE.md § 73): rutinerna (regler) och synk på begäran.
 * Att markera ett steg klart går via `updateTaskStatusAction` (kortet är en
 * vanlig uppgift i Mina uppgifter).
 */

const LEAD_ROLES: Role[] = ['admin', 'incubator_lead'];
const STAFF_ROLES: Role[] = ['admin', 'incubator_lead', 'coach', 'mentor'];

export interface EventRuleActionState {
  ok?: boolean;
  error?: string;
  notice?: string;
  id?: string;
}

export type EventRuleFormInput = Partial<Record<keyof EventRuleInput, unknown>>;

function actorOf(user: { id: string; tenant: string; roles: Role[] }): Actor {
  return { kind: 'user', id: user.id, tenant: user.tenant, roles: user.roles };
}

function revalidate(eventId?: string) {
  revalidatePath('/inflode/events');
  revalidatePath('/inflode/events/rutiner');
  if (eventId) revalidatePath(`/inflode/events/${eventId}`);
  revalidatePath('/inkorg');
}

export async function saveEventRuleAction(ruleId: string | null, input: EventRuleFormInput): Promise<EventRuleActionState> {
  const user = await requireUser();
  if (!hasRole(user.roles, LEAD_ROLES)) return { error: 'Bara admin/incubator_lead kan ändra eventrutinerna.' };
  const pb = await getServerPb();
  const res = await upsertEventRule(pb, actorOf(user), ruleId, input);
  if (!res.ok) return { error: res.error };
  revalidate();
  return { ok: true, id: res.value.ruleId, notice: `Rutinen "${res.value.name}" sparad. Checklistorna uppdateras när ett event öppnas.` };
}

export async function deleteEventRuleAction(ruleId: string): Promise<EventRuleActionState> {
  const user = await requireUser();
  if (!hasRole(user.roles, LEAD_ROLES)) return { error: 'Bara admin/incubator_lead kan ta bort eventrutiner.' };
  const pb = await getServerPb();
  const res = await deleteEventRule(pb, actorOf(user), ruleId);
  if (!res.ok) return { error: res.error };
  revalidate();
  return { ok: true };
}

/** "Uppdatera checklistan" på eventsidan — samma synk som körs när sidan öppnas. */
export async function syncEventChecklistAction(eventId: string): Promise<EventRuleActionState> {
  const user = await requireUser();
  if (!hasRole(user.roles, STAFF_ROLES)) return { error: 'Åtkomst nekad.' };
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(eventId)) return { error: 'Eventet hittades inte.' };
  const pb = await getServerPb();
  const res = await syncEventChecklistById(pb, actorOf(user), eventId);
  revalidate(eventId);
  if (res.error) return { error: res.error };
  const parts: string[] = [];
  if (res.created) parts.push(`${res.created} ny${res.created === 1 ? 't' : 'a'} steg`);
  if (res.updated) parts.push(`${res.updated} flyttad${res.updated === 1 ? 't' : 'e'}`);
  if (res.resolved) parts.push(`${res.resolved} auto-stängd${res.resolved === 1 ? 't' : 'a'}`);
  return { ok: true, notice: parts.length ? `Checklistan uppdaterad: ${parts.join(', ')}.` : 'Checklistan är redan aktuell.' };
}
