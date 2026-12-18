import 'server-only';
import type PocketBase from 'pocketbase';
import { chatAgentHref, formatStockholmDateTime, type EventRuleAction } from '@platform/shared';
import { loadCommAgents } from '@/lib/communication/data';

/**
 * Var knappen på ett checklistesteg leder (CLAUDE.md § 73). Utskicken
 * startas i klienten via kampanjmotorn (`useCampaignLauncher`); övriga
 * åtgärder är länkar som räknas fram här — chatten med rätt agent ur
 * Kommunikationsportalen (§ 62.2) förifylld med eventet, enkätbyggaren,
 * incheckningen och målpanelen. Ingen knapp utför något: den öppnar rätt yta.
 */
export type EventStepHrefs = Partial<Record<EventRuleAction, string>>;

export async function buildEventStepHrefs(
  pb: PocketBase,
  tenantId: string,
  event: { id: string; name: string; starts_at: string; location?: string | null },
  opts: { canChat: boolean }
): Promise<EventStepHrefs> {
  const when = formatStockholmDateTime(event.starts_at.replace(' ', 'T')) || '';
  const where = (event.location ?? '').trim();
  const about = `eventet "${event.name}"${when ? ` den ${when}` : ''}${where ? ` på ${where}` : ''}`;
  const hrefs: EventStepHrefs = {
    evaluation: `/inflode/utvardering/new?for=event:${encodeURIComponent(event.id)}`,
    checkin: `/inflode/events/${encodeURIComponent(event.id)}/incheckning`,
    outcome: `/inflode/events/${encodeURIComponent(event.id)}#mal`
  };
  if (!opts.canChat) return hrefs;
  const agents = await loadCommAgents(pb, tenantId);
  const program = agents.get('comm_program');
  const post = agents.get('comm_sociala_medier');
  hrefs.program = chatAgentHref(
    program?.id ?? '',
    `Skriv körschema och praktisk information för ${about}. Programpunkter, tider och ansvariga: `
  );
  hrefs.post = chatAgentHref(post?.id ?? '', `Skriv ett LinkedIn-inlägg och en kort nyhet om ${about}. Det här hände: `);
  return hrefs;
}
