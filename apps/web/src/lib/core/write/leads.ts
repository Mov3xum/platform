import 'server-only';
import type PocketBase from 'pocketbase';
import { sanitizePersonnummer } from '@/lib/import/crm-excel';
import { getLead, updateLead } from '@/lib/compass/store';
import { LEAD_STATUS_LABEL, type LeadStatus } from '@/lib/compass/types';
import { canWriteField } from './writable-fields';
import { logAgentAction } from './audit';
import type { Actor, WriteResult } from './types';
import { fail, ok } from './types';

/**
 * Leads i Marknadsverktyget (`compass_leads`, § 23) från chatten (§ 65):
 * flytta ett lead i uppföljningen och lägga till en anteckning.
 *
 * - Statusarna "Antagen" och "Avböjd" är BESLUT om en person/idé och sätts av
 *   en människa på leadets sida (där ligger även konvertering till bolag och
 *   avböj-flödet). Agenten flyttar bara mellan arbetsstegen.
 * - En anteckning LÄGGS TILL med datum — befintliga anteckningar skrivs aldrig
 *   över. Texten personnummer-saneras; audit bär status och längd, aldrig text.
 */

export const AGENT_LEAD_STATUSES: readonly LeadStatus[] = ['new', 'contacted', 'meeting-booked', 'evaluating'];

const NOTES_MAX = 8000;
const NOTE_MAX = 1500;

export interface UpdateLeadParams {
  status?: string;
  note?: string;
}

export interface UpdatedLeadResult {
  leadId: string;
  status: LeadStatus;
  statusLabel: string;
  noteAdded: boolean;
  path: string;
}

export async function updateLeadFollowUp(
  pb: PocketBase,
  actor: Actor,
  id: string,
  params: UpdateLeadParams
): Promise<WriteResult<UpdatedLeadResult>> {
  for (const field of ['status', 'notes']) {
    const policy = canWriteField(actor, 'compass_leads', field);
    if (!policy.ok) return fail(actor.kind === 'agent' ? 'FIELD_NOT_WRITABLE' : 'FORBIDDEN', policy.reason ?? 'Ändring nekad.');
  }
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) return fail('INVALID_VALUE', 'Ogiltigt lead-id.');
  const lead = await getLead(pb, actor.tenant, id);
  if (!lead) return fail('NOT_FOUND', 'Leadet hittades inte i din organisation.');

  const patch: { status?: LeadStatus; notes?: string } = {};
  if (params.status !== undefined) {
    const allowed = actor.kind === 'agent' ? AGENT_LEAD_STATUSES : (Object.keys(LEAD_STATUS_LABEL) as LeadStatus[]);
    if (!(allowed as readonly string[]).includes(params.status)) {
      return fail(
        actor.kind === 'agent' ? 'FIELD_NOT_WRITABLE' : 'INVALID_VALUE',
        `Statusen kan sättas till ${allowed.join(', ')}. Antagen och avböjd är beslut som en människa tar på leadets sida.`
      );
    }
    // Ett lead som redan antagits eller avböjts bär en människas beslut —
    // agenten backar det aldrig (en anteckning går fortfarande att lägga till).
    if (actor.kind === 'agent' && !(AGENT_LEAD_STATUSES as readonly string[]).includes(lead.status)) {
      return fail(
        'FIELD_NOT_WRITABLE',
        `Leadet är redan ${LEAD_STATUS_LABEL[lead.status as LeadStatus]?.toLowerCase() ?? lead.status} — det beslutet ändras av en människa på leadets sida.`
      );
    }
    patch.status = params.status as LeadStatus;
  }
  if (params.note !== undefined) {
    const note = sanitizePersonnummer(String(params.note)).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, NOTE_MAX);
    if (!note) return fail('INVALID_VALUE', 'Anteckningen är tom.');
    const stamp = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', dateStyle: 'short' }).format(new Date());
    const next = `${lead.notes ? `${lead.notes.trimEnd()}\n\n` : ''}${stamp}: ${note}`;
    if (next.length > NOTES_MAX) return fail('INVALID_VALUE', 'Anteckningsfältet är fullt — rensa i det på leadets sida först.');
    patch.notes = next;
  }
  if (patch.status === undefined && patch.notes === undefined) return fail('INVALID_VALUE', 'Ange status och/eller en anteckning.');

  const updated = await updateLead(pb, actor.tenant, lead.id, patch);
  if (!updated) return fail('DB_ERROR', 'Kunde inte spara leadet.');

  const status = (patch.status ?? lead.status) as LeadStatus;
  await logAgentAction(pb, {
    actor,
    action_type: 'update',
    collection: 'compass_leads',
    record_id: lead.id,
    field: patch.status ? 'status' : 'notes',
    before_value: patch.status ? { status: lead.status } : undefined,
    after_value: { ...(patch.status ? { status } : {}), ...(patch.notes ? { note_length: patch.notes.length - (lead.notes?.length ?? 0) } : {}) }
  });
  return ok({
    leadId: lead.id,
    status,
    statusLabel: LEAD_STATUS_LABEL[status] ?? status,
    noteAdded: patch.notes !== undefined,
    path: `/startupkompassen/leads/${lead.id}`
  });
}
