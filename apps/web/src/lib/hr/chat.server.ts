import 'server-only';
import type { Role } from '@platform/shared';
import { loadHrContext } from './core.server';
import { loadOverview } from './views.server';

/**
 * Personal (CLAUDE.md § 72) — det chatten får veta om den inloggades EGEN
 * anställning: semestersaldo, friskvårdssaldo och inlagd semester.
 *
 * Kurerad väg: personalkollektionerna är denylistade för chattens generiska
 * läsverktyg. Här lämnas bara den inloggades egna tal — aldrig andras
 * uppgifter, aldrig sjukfrånvaro, VAB eller annan frånvaro än semester, och
 * aldrig fritext.
 */
export interface MyHrSummary {
  in_register: boolean;
  today: string;
  vacation: null | {
    year: string;
    total_days: number;
    saved_days: number;
    taken_days: number;
    booked_days: number;
    pending_days: number;
    remaining_days: number;
  };
  wellness: null | {
    year: number;
    allowance_sek: number;
    approved_sek: number;
    pending_sek: number;
    remaining_sek: number;
  };
  planned_vacation: Array<{ from: string; to: string; days: number; status: string }>;
  page: string;
}

export async function loadMyHrSummary(viewer: {
  id: string;
  tenant: string;
  roles: Role[];
}): Promise<{ ok: true; value: MyHrSummary } | { ok: false; error: string }> {
  const loaded = await loadHrContext(viewer);
  if (!loaded.ok) return { ok: false, error: loaded.error };
  const view = await loadOverview(loaded.value);
  return {
    ok: true,
    value: {
      in_register: view.me.inRegister,
      today: view.today,
      vacation: view.vacation
        ? {
            year: view.vacationYearLabel,
            total_days: view.vacation.total,
            saved_days: view.vacation.saved,
            taken_days: view.vacation.taken,
            booked_days: view.vacation.booked,
            pending_days: view.vacation.pending,
            remaining_days: view.vacation.remaining
          }
        : null,
      wellness:
        view.wellness && view.wellness.allowance > 0
          ? {
              year: view.wellness.year,
              allowance_sek: view.wellness.allowance,
              approved_sek: view.wellness.approved,
              pending_sek: view.wellness.pending,
              remaining_sek: view.wellness.remaining
            }
          : null,
      planned_vacation: view.upcoming
        .filter((a) => a.kind === 'semester')
        .map((a) => ({ from: a.start, to: a.end, days: a.days, status: a.statusLabel })),
      page: '/personal'
    }
  };
}
