import 'server-only';
import type PocketBase from 'pocketbase';
import { normalizeOrgNr } from '@/lib/integrations/company-registry/orgnr';

/**
 * Bolaget i tenanten som har ett visst organisationsnummer. Numret lagras
 * både med och utan bindestreck (importer, äldre rader) — båda formerna
 * prövas. `null` = inget sådant bolag; kastar vid läsfel så att anroparen
 * inte tolkar ett fel som "finns inte".
 */
export async function findStartupByOrgNr(
  pb: PocketBase,
  tenantId: string,
  orgNrRaw: string,
  options: { excludeId?: string } = {}
): Promise<{ id: string; name: string } | null> {
  const digits = normalizeOrgNr(orgNrRaw);
  if (!digits) return null;
  const res = await pb.collection('startups').getList<{ id: string; name: string }>(1, 2, {
    filter: pb.filter('tenant = {:tenant} && (org_nr = {:a} || org_nr = {:b})', {
      tenant: tenantId,
      a: digits,
      b: `${digits.slice(0, 6)}-${digits.slice(6)}`
    }),
    fields: 'id,name'
  });
  return res.items.find((r) => r.id !== options.excludeId) ?? null;
}
