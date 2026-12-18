import 'server-only';
import type PocketBase from 'pocketbase';
import { DEFAULT_EVENT_RULES, type EventRule } from '@platform/shared';
import { getSuperuserPb } from '@/lib/integrations/credentials';

/**
 * Eventchecklistans regler (`event_rules`, CLAUDE.md § 73) — läsvägen.
 * Samma mönster som stödcheckarnas (§ 46.6): läs STRIKT där synken behöver
 * veta skillnaden mellan "inga regler" och "kunde inte läsa", och seeda
 * standardrutinen lazy BARA för Movexum-personal efter en lyckad tom läsning.
 */

export const EVENT_RULES = 'event_rules';

export interface EventRuleRow extends EventRule {
  tenant: string;
  created_by?: string;
}

const RULE_SEED_ROLES = ['admin', 'incubator_lead', 'coach', 'mentor'];

function normalize(r: EventRuleRow): EventRuleRow {
  return {
    ...r,
    event_type: r.event_type || null,
    offset_days: Number(r.offset_days ?? 0),
    active: r.active !== false
  };
}

/** Kastar vid läsfel — anroparen avgör om det får tolkas som "inga regler". */
export async function listEventRulesStrict(pb: PocketBase, tenantId: string): Promise<EventRuleRow[]> {
  const rows = await pb.collection(EVENT_RULES).getFullList<EventRuleRow>({
    filter: pb.filter('tenant = {:t}', { t: tenantId }),
    sort: 'anchor,offset_days,name',
    batch: 200
  });
  return rows.map(normalize);
}

export async function listEventRules(pb: PocketBase, tenantId: string): Promise<EventRuleRow[]> {
  try {
    return await listEventRulesStrict(pb, tenantId);
  } catch {
    return [];
  }
}

/**
 * Materialiserar standardrutinen första gången modulen används. Seedar BARA
 * efter en LYCKAD, tom läsning (ett läsfel får aldrig tolkas som "inga
 * regler" — § 39.5-läxan), bara när inga tenant-breda regler finns och bara
 * när anroparen är personal: `event_rules` är staff/observer-only (RLS § 21),
 * så en annan token får alltid en tom lista — den tomheten betyder "får inte
 * läsa", inte "inga regler", och får aldrig utlösa en seed.
 */
export async function ensureEventRules(
  pb: PocketBase,
  tenantId: string,
  actor: { id: string; roles: readonly string[] }
): Promise<EventRuleRow[]> {
  if (!actor.roles.some((r) => RULE_SEED_ROLES.includes(r))) return listEventRulesStrict(pb, tenantId);
  const existing = await listEventRulesStrict(pb, tenantId);
  if (existing.some((r) => !r.event_type)) return existing;
  const create = async (client: PocketBase) => {
    for (const rule of DEFAULT_EVENT_RULES) {
      await client.collection(EVENT_RULES).create({ ...rule, tenant: tenantId, created_by: actor.id });
    }
  };
  try {
    await create(pb);
  } catch {
    try {
      const su = await getSuperuserPb();
      if (su.ok) await create(su.pb);
    } catch (err) {
      console.error('[events] default rules seed failed', { tenant: tenantId, error: err instanceof Error ? err.message : err });
      return existing;
    }
  }
  return listEventRulesStrict(pb, tenantId);
}
