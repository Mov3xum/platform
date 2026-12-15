import 'server-only';
import type PocketBase from 'pocketbase';
import { listStaffUsers } from '@/lib/contacts/data';
import { notify } from '@/lib/notifications-server';
import { STAFF_SURVEY_RECIPIENT_ROLES } from '@platform/shared';
import type { Survey } from './store';

// Interna enkäter (CLAUDE.md § 72): personalen får en notis i plattformen med
// länk till enkäten. Ingen e-post, inga adresser — mottagarna är användar-id:n
// för Movexums personal i tenanten. Enkäten besvaras på den vanliga anonyma
// adressen /u/<slug>; notisen säger inget om vem som svarat (det vet ingen).

export type StaffDispatchResult = { ok: true; recipients: number } | { ok: false; error: string };

export async function notifyStaffAboutSurvey(
  pb: PocketBase,
  survey: Survey,
  actor: { id: string; tenant: string; reminder?: boolean }
): Promise<StaffDispatchResult> {
  if (survey.tenant !== actor.tenant) return { ok: false, error: 'Enkäten hittades inte.' };
  if (survey.audience !== 'staff' || !survey.public_slug) return { ok: false, error: 'Bara interna enkäter skickas till personalen.' };
  const allowed: readonly string[] = STAFF_SURVEY_RECIPIENT_ROLES;
  let ids: string[];
  try {
    const staff = await listStaffUsers(pb, actor.tenant);
    ids = staff.filter((u) => u.roles.some((r) => allowed.includes(r)) && u.id !== actor.id).map((u) => u.id);
  } catch {
    return { ok: false, error: 'Kunde inte läsa vilka som ingår i personalen.' };
  }
  if (ids.length === 0) return { ok: true, recipients: 0 };
  try {
    await notify(pb, {
      tenant: actor.tenant,
      recipients: ids,
      kind: 'survey_invite',
      actorId: actor.id,
      entity: { type: 'surveys', id: survey.id },
      payload: {
        title: `${actor.reminder ? 'Påminnelse: ' : ''}${survey.welcome_title || survey.name}`,
        snippet: 'Intern enkät. Svaren är anonyma och resultatet visas först när minst fem har svarat.',
        href: `/u/${survey.public_slug}?utm_source=intern`
      }
    });
  } catch (err) {
    console.error('[surveys] staff notify failed', { status: (err as { status?: number })?.status });
    return { ok: false, error: 'Notiserna kunde inte skickas. Försök igen.' };
  }
  return { ok: true, recipients: ids.length };
}
