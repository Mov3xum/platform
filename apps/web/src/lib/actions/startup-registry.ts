'use server';

import { getServerPb, requireUser } from '@/lib/auth.server';
import { hasRole } from '@/lib/rbac';
import { runRegistryLookup } from '@/lib/integrations/company-registry/lookup.server';
import { isValidOrgNr, normalizeOrgNr } from '@/lib/integrations/company-registry/orgnr';
import {
  registryPrefillFromCompany,
  type RegistryPrefill
} from '@/lib/integrations/company-registry/startup-register';
import type { RegistryCostEstimate } from '@/lib/integrations/company-registry/pricing';
import { findStartupByOrgNr } from '@/lib/startups/register.server';

// Grunddata från bolagsregistret till formuläret för ett bolag (nytt eller
// befintligt, CLAUDE.md § 72). Hämtar datadelen Grunddata (ett anrop hos
// leverantören) och svarar med värden att fylla i formuläret med. Ingenting
// sparas här — det görs först när personalen granskat fälten och sparar.

export type StartupRegistryLookupState = {
  error?: string;
  /** Bolaget finns redan i plattformen — inget uppslag gjordes. */
  existing?: { id: string; name: string };
  prefill?: RegistryPrefill;
  /** Uppskattad kostnad för uppslaget (§ 11.8). */
  cost?: RegistryCostEstimate;
};

export async function lookupStartupRegistryAction(formData: FormData): Promise<StartupRegistryLookupState> {
  const user = await requireUser();
  // Samma krets som övriga uppslag mot bolagsregistret (§ 11.8): varje anrop debiteras.
  if (!hasRole(user.roles, ['admin', 'incubator_lead'])) {
    return { error: 'Uppslag i bolagsregistret görs av inkubatorledningen.' };
  }

  const orgNrRaw = String(formData.get('org_nr') || '');
  const orgNr = normalizeOrgNr(orgNrRaw);
  // Satt när ett befintligt bolag redigeras — det bolaget är ingen dubblett.
  const startupId = String(formData.get('startup_id') || '').trim();
  if (startupId && !/^[a-z0-9]{10,20}$/i.test(startupId)) return { error: 'Ogiltigt bolags-id.' };

  // Finns bolaget redan görs inget uppslag (och inget debiteras).
  if (orgNr && isValidOrgNr(orgNr)) {
    try {
      const pb = await getServerPb();
      const existing = await findStartupByOrgNr(pb, user.tenant, orgNr, { excludeId: startupId || undefined });
      if (existing) return { existing };
    } catch {
      // Läsfel: uppslaget görs ändå; dubbletten stoppas när bolaget skapas.
    }
  }

  const result = await runRegistryLookup(user, {
    providerSlug: String(formData.get('provider_slug') || ''),
    orgNrRaw,
    parts: ['basic'],
    auditLabel: startupId ? 'grunddata till bolagsformuläret' : 'grunddata inför nytt bolag'
  });
  if (!result.ok) return { error: result.error };

  return { prefill: registryPrefillFromCompany(result.company), cost: result.cost };
}
