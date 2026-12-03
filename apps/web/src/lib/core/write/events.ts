import 'server-only';
import type PocketBase from 'pocketbase';
import { PB_COLLECTIONS } from '@/lib/pocketbase-collections';
import { sanitizePersonnummer } from '@/lib/import/crm-excel';
import { canCreateRecord } from './writable-fields';
import { logAgentAction } from './audit';
import {
  validateIsoDateTime,
  validateNonEmptyText,
  validateOptionalText
} from './validators';
import { getRecordInTenant, writeWithFallback } from './helpers';
import type { Actor, WriteResult } from './types';
import { fail, ok } from './types';
import { EVENT_TYPES, isEventType, normalizeEventRsvpSettings, type EventRsvpSettings, type EventType } from '@platform/shared';

/**
 * Möten/events (`incubator_events`, § 18.4) via chatten. Eventet skapas med
 * status 'planned' och actorn som ägare. Inbjudningar (`event_signups`) görs
 * MEDVETET inte härifrån — agenten kan inte slå upp användar-id:n (`users`
 * är denylistad, § 9.3) och deltagarlistor är ett mänskligt beslut i UI:t.
 * Ingen PII skrivs (namn/plats/beskrivning är verksamhetsdata).
 */

export interface CreateEventParams {
  name: string;
  type?: string | null;
  startsAt: string;
  endsAt?: string | null;
  location?: string | null;
  description?: string | null;
}

export interface CreatedEventResult {
  eventId: string;
  name: string;
  startsAt: string;
  eventPath: string;
}

export async function createEvent(
  pb: PocketBase,
  actor: Actor,
  params: CreateEventParams
): Promise<WriteResult<CreatedEventResult>> {
  const policy = canCreateRecord(actor, 'incubator_events');
  if (!policy.ok) {
    return fail(
      actor.kind === 'agent' ? 'FIELD_NOT_WRITABLE' : 'FORBIDDEN',
      policy.reason ?? 'Skapande nekat.'
    );
  }

  const name = validateNonEmptyText(params.name, 'name', 200);
  if (!name.ok) return fail('INVALID_VALUE', name.error);

  const type: EventType = isEventType(params.type) ? params.type : 'other';

  const startsAt = validateIsoDateTime(params.startsAt, 'starts_at');
  if (!startsAt.ok) return fail('INVALID_VALUE', startsAt.error);

  let endsAtIso: string | null = null;
  if (params.endsAt) {
    const endsAt = validateIsoDateTime(params.endsAt, 'ends_at');
    if (!endsAt.ok) return fail('INVALID_VALUE', endsAt.error);
    if (Date.parse(endsAt.value) < Date.parse(startsAt.value)) {
      return fail('INVALID_VALUE', 'ends_at kan inte vara före starts_at.');
    }
    endsAtIso = endsAt.value;
  }

  const location = validateOptionalText(params.location, 'location', 200);
  if (!location.ok) return fail('INVALID_VALUE', location.error);
  const description = validateOptionalText(params.description, 'description', 4000);
  if (!description.ok) return fail('INVALID_VALUE', description.error);

  // Person nr lagras aldrig (§ 9.4) — sanera fritextfälten på skrivvägen.
  const cleanName = sanitizePersonnummer(name.value);
  const cleanLocation = location.value ? sanitizePersonnummer(location.value) : '';
  const cleanDescription = description.value ? sanitizePersonnummer(description.value) : '';

  let created: { id: string };
  try {
    created = await writeWithFallback(pb, (client) =>
      client.collection(PB_COLLECTIONS.events).create<{ id: string }>({
        tenant: actor.tenant,
        name: cleanName,
        type,
        status: 'planned',
        starts_at: startsAt.value,
        ends_at: endsAtIso,
        location: cleanLocation,
        description: cleanDescription,
        owner: actor.id
      })
    );
  } catch (err) {
    return fail('DB_ERROR', err instanceof Error ? err.message : 'Kunde inte skapa eventet.');
  }

  await logAgentAction(pb, {
    actor,
    action_type: 'create',
    collection: 'incubator_events',
    record_id: created.id,
    after_value: {
      name: cleanName,
      type,
      starts_at: startsAt.value,
      ends_at: endsAtIso ?? undefined,
      location: cleanLocation || undefined
    }
  });

  return ok({
    eventId: created.id,
    name: cleanName,
    startsAt: startsAt.value,
    eventPath: `/inflode/events/${created.id}`
  });
}

// ── Ändra ett event från chatten (§ 65) ─────────────────────────────────────

export interface UpdateEventParams {
  name?: string;
  type?: string;
  startsAt?: string;
  /** Tom sträng tar bort sluttiden. */
  endsAt?: string;
  location?: string;
  description?: string;
  /** Svarssidans inställningar (§ 55.11) — bara de som inte utlöser utskick. */
  rsvp?: Partial<Pick<EventRsvpSettings, 'capacity' | 'waitlist' | 'plus_ones_max' | 'ask_diet' | 'custom_question'>>;
}

export interface UpdatedEventResult {
  eventId: string;
  name: string;
  startsAt: string;
  eventPath: string;
  changed: string[];
}

interface EventRow {
  id: string;
  tenant?: string;
  name?: string;
  type?: string;
  status?: string;
  starts_at?: string;
  ends_at?: string;
  location?: string;
  description?: string;
  rsvp_settings?: unknown;
  reminder_unanswered_sent_at?: string;
  reminder_confirmed_sent_at?: string;
}

/**
 * Ändrar namn, tid, plats, beskrivning, typ och svarssidans inställningar.
 * Status (inställt/genomfört), mål och automatiska påminnelser rör agenten
 * aldrig: att ställa in ett event eller slå på utskick är mänskliga beslut.
 */
export async function updateEvent(
  pb: PocketBase,
  actor: Actor,
  id: string,
  params: UpdateEventParams
): Promise<WriteResult<UpdatedEventResult>> {
  const policy = canCreateRecord(actor, 'incubator_events');
  if (!policy.ok) return fail(actor.kind === 'agent' ? 'FIELD_NOT_WRITABLE' : 'FORBIDDEN', policy.reason ?? 'Ändring nekad.');
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) return fail('INVALID_VALUE', 'Ogiltigt event-id.');
  const current = await getRecordInTenant<EventRow>(
    pb,
    actor,
    PB_COLLECTIONS.events,
    id,
    'id,tenant,name,type,status,starts_at,ends_at,location,description,rsvp_settings,reminder_unanswered_sent_at,reminder_confirmed_sent_at'
  );
  if (!current) return fail('NOT_FOUND', 'Eventet hittades inte i din organisation.');
  if (actor.kind === 'agent') {
    if (current.status === 'cancelled' || current.status === 'completed') {
      return fail('STATE_TRANSITION', 'Eventet är inställt eller genomfört — det ändras av en människa på eventsidan.');
    }
    // En ändrad starttid kan öppna påminnelsefönstret, och då går ett
    // automatiskt utskick iväg inom en timme (§ 55.4). Det är ett mejl till
    // externa personer som ingen människa klickat på — agenten flyttar därför
    // inte ett event som har en påminnelse som ännu inte gått.
    if (params.startsAt !== undefined) {
      const rsvp = normalizeEventRsvpSettings(current.rsvp_settings);
      const pending =
        (rsvp.remind_unanswered_days > 0 && !current.reminder_unanswered_sent_at) ||
        (rsvp.remind_confirmed_days > 0 && !current.reminder_confirmed_sent_at);
      if (pending) {
        return fail(
          'STATE_TRANSITION',
          'Eventet har en automatisk påminnelse som inte gått ut än — en ny starttid kan få den att skickas direkt. Tiden ändras av en människa på eventsidan.'
        );
      }
    }
  }

  const patch: Record<string, unknown> = {};
  const changed: string[] = [];

  if (params.name !== undefined) {
    const name = validateNonEmptyText(params.name, 'name', 200);
    if (!name.ok) return fail('INVALID_VALUE', name.error);
    patch.name = sanitizePersonnummer(name.value);
    changed.push('namn');
  }
  if (params.type !== undefined) {
    if (!isEventType(params.type)) return fail('INVALID_VALUE', `Okänd eventtyp. Giltiga: ${EVENT_TYPES.join(', ')}.`);
    patch.type = params.type;
    changed.push('typ');
  }
  let startsAt = current.starts_at ? Date.parse(current.starts_at.replace(' ', 'T')) : NaN;
  if (params.startsAt !== undefined) {
    const v = validateIsoDateTime(params.startsAt, 'starts_at');
    if (!v.ok) return fail('INVALID_VALUE', v.error);
    patch.starts_at = v.value;
    startsAt = Date.parse(v.value);
    changed.push('starttid');
  }
  let endsAt = current.ends_at ? Date.parse(current.ends_at.replace(' ', 'T')) : NaN;
  if (params.endsAt !== undefined) {
    if (!params.endsAt.trim()) {
      patch.ends_at = null;
      endsAt = NaN;
    } else {
      const v = validateIsoDateTime(params.endsAt, 'ends_at');
      if (!v.ok) return fail('INVALID_VALUE', v.error);
      patch.ends_at = v.value;
      endsAt = Date.parse(v.value);
    }
    changed.push('sluttid');
  }
  if (Number.isFinite(startsAt) && Number.isFinite(endsAt) && endsAt < startsAt) {
    return fail('INVALID_VALUE', 'Sluttiden kan inte vara före starttiden — ange båda.');
  }
  if (params.location !== undefined) {
    const v = validateOptionalText(params.location, 'location', 200);
    if (!v.ok) return fail('INVALID_VALUE', v.error);
    patch.location = v.value ? sanitizePersonnummer(v.value) : '';
    changed.push('plats');
  }
  if (params.description !== undefined) {
    const v = validateOptionalText(params.description, 'description', 4000);
    if (!v.ok) return fail('INVALID_VALUE', v.error);
    patch.description = v.value ? sanitizePersonnummer(v.value) : '';
    changed.push('beskrivning');
  }
  if (params.rsvp && Object.keys(params.rsvp).length > 0) {
    const before = normalizeEventRsvpSettings(current.rsvp_settings);
    const next = normalizeEventRsvpSettings({
      ...before,
      ...params.rsvp,
      ...(typeof params.rsvp.custom_question === 'string' ? { custom_question: sanitizePersonnummer(params.rsvp.custom_question) } : {}),
      // Påminnelserna utlöser utskick — de ändras aldrig härifrån.
      remind_unanswered_days: before.remind_unanswered_days,
      remind_confirmed_days: before.remind_confirmed_days
    });
    patch.rsvp_settings = next;
    changed.push('svarssidans inställningar');
  }
  if (changed.length === 0) return fail('INVALID_VALUE', 'Inget att ändra angavs.');

  let updated: EventRow;
  try {
    updated = await writeWithFallback(pb, (client) => client.collection(PB_COLLECTIONS.events).update<EventRow>(current.id, patch), {
      fallbackOn404: true
    });
  } catch {
    return fail('DB_ERROR', 'Kunde inte spara eventet.');
  }
  if (patch.rsvp_settings && !('rsvp_settings' in updated)) {
    return fail('DB_ERROR', 'Svarssidans inställningar kunde inte sparas — PocketBase saknar fältet rsvp_settings (migration 1700000203).');
  }

  await logAgentAction(pb, {
    actor,
    action_type: 'update',
    collection: 'incubator_events',
    record_id: current.id,
    field: 'details',
    after_value: { name: String(updated.name ?? current.name ?? ''), changed }
  });

  return ok({
    eventId: current.id,
    name: String(updated.name ?? current.name ?? ''),
    startsAt: String(updated.starts_at ?? current.starts_at ?? ''),
    eventPath: `/inflode/events/${current.id}`,
    changed
  });
}

export { EVENT_TYPES };
