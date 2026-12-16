import type { Metadata } from 'next';
import Link from 'next/link';
import { LogOut } from 'lucide-react';
import { getServerPb, requireUser } from '@/lib/auth.server';
import { canAccessModuleForUser, hasRole } from '@/lib/rbac';
import type { Role } from '@platform/shared';
import { LOGOUT_PATH } from '@/lib/auth-paths';
import { PageShell } from '@/components/PageShell';
import { loadMyCompetenceProfile } from '@/lib/team/my-competence-profile.server';
import { ProfileForm, PasswordForm } from './AccountForms';
import {
  COMPETENCE_LEVEL_LABELS,
  competenceProfileChecklist,
  groupNotificationKindsByCategory,
  notificationKindsForRoles,
  topCompetenceTags
} from '@platform/shared';
import { loadNotificationPreferences } from '@/lib/notifications/preferences.server';
import { NotificationPreferencesForm } from '@/components/notifications/NotificationPreferencesForm';
import { loadMyActivity } from '@/lib/user-activity/data.server';
import { ActivityOverview } from '@/components/user-activity/ActivityOverview';
import { toggleableModulesForRoles } from '@/lib/users/validate';

export const metadata: Metadata = {
  title: 'Mitt konto · Movexum'
};

const roleLabels: Record<string, string> = {
  admin: 'Administratör',
  incubator_lead: 'Inkubatorledning',
  coach: 'Coach',
  mentor: 'Mentor',
  startup_member: 'Founder',
  observer: 'Observatör',
  partner: 'Partner'
};

// Mitt konto — inloggningsuppgifter, lösenord, aktivitet och notiser. Den
// egna kompetensprofilen (§ 29.7) har en egen sida, /mina-kompetenser; här
// visas bara en sammanfattning med länk dit. Movexum-personal ser alltid
// sammanfattningen (de kan föreslås till team), övriga bara med modulen
// `min_profil` aktiverad.
const TEAM_ROLES: Role[] = ['admin', 'incubator_lead', 'coach', 'mentor'];

export default async function KontoPage() {
  const user = await requireUser();
  const showCompetence =
    hasRole(user.roles, TEAM_ROLES) || canAccessModuleForUser(user.roles, 'min_profil', user.enabledModules);
  const pb = await getServerPb();
  const [competence, notificationPrefs, myActivity] = await Promise.all([
    showCompetence ? loadMyCompetenceProfile(pb, user) : Promise.resolve(null),
    loadNotificationPreferences(pb, user.id),
    loadMyActivity(pb, user.id)
  ]);
  // Din aktivitet (§ 57): samma uppgifter som ledningen ser under Inställningar →
  // Användare — transparens (GDPR art. 13/15). `now` som ISO för hydreringen.
  const activityNow = new Date().toISOString();
  const competenceSummary = competence
    ? (() => {
        const label = new Map(competence.vocabulary.map((t) => [t.slug, t.label]));
        const labelOf = (slug: string) => label.get(slug) ?? slug.replace(/-/g, ' ');
        return {
          count: competence.tags.length,
          percent: competenceProfileChecklist({
            title: competence.title,
            bio: competence.bio,
            tags: competence.tags,
            developmentInterests: competence.developmentInterests,
            updatedAt: competence.competenceUpdatedAt
          }).percent,
          active: competence.load.active,
          cap: competence.teamCap,
          top: topCompetenceTags(competence.tags, 6, labelOf).map((t) => ({
            slug: t.tag,
            label: labelOf(t.tag),
            level: COMPETENCE_LEVEL_LABELS[t.level]
          }))
        };
      })()
    : null;
  const myEnabledModuleIds = toggleableModulesForRoles(user.roles)
    .map((m) => m.id)
    .filter((id) => user.enabledModules.includes(id));
  // Notisinställningar (§ 50): typerna byggs ur katalogen, filtrerat på rollerna.
  const notificationGroups = groupNotificationKindsByCategory(notificationKindsForRoles(user.roles));

  // Kopplade bolag med namn (användarens token → RLS § 21; fail-soft).
  let linkedStartups: Array<{ id: string; name: string }> = [];
  const linkedIds = user.linkedStartups.filter((id) => /^[a-zA-Z0-9_-]{1,64}$/.test(id)).slice(0, 6);
  if (linkedIds.length > 0) {
    try {
      const res = await pb.collection('startups').getList<{ id: string; name?: string }>(1, linkedIds.length, {
        filter: linkedIds.map((id) => pb.filter('id = {:id}', { id })).join(' || '),
        fields: 'id,name'
      });
      linkedStartups = res.items.map((r) => ({ id: r.id, name: r.name || 'Bolag' }));
    } catch {
      linkedStartups = linkedIds.map((id) => ({ id, name: 'Bolagskortet' }));
    }
  }

  return (
    <PageShell
      title="Mitt konto"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <a
            href="#notiser"
            className="inline-flex items-center gap-1.5 rounded-lg border border-default bg-surface px-3 py-1.5 text-[12.5px] font-semibold text-foreground transition hover:border-strong"
          >
            Notiser
          </a>
          {showCompetence && (
            <Link
              href="/mina-kompetenser"
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[12.5px] font-semibold text-brand-foreground transition hover:bg-brand-hover"
            >
              Mina kompetenser
            </Link>
          )}
        </div>
      }
    >
      <div className="w-full space-y-8 py-6">
        <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-6">
            <ProfileForm name={user.name} email={user.email} avatarUrl={user.avatarUrl} />
            <section className="rounded-3xl border border-default bg-surface p-6 shadow-sm shadow-movexum-svart/5">
              <h2 className="text-base font-semibold text-foreground">Konto</h2>
              <dl className="mt-3 grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
                <div>
                  <dt className="text-foreground-subtle">Roller</dt>
                  <dd className="mt-1 flex flex-wrap gap-1.5">
                    {user.roles.length === 0 ? (
                      <span className="text-foreground-muted">Inga roller</span>
                    ) : (
                      user.roles.map((r) => (
                        <span
                          key={r}
                          className="rounded-full bg-canvas-muted px-2.5 py-0.5 text-[12px] font-medium text-foreground-muted"
                        >
                          {roleLabels[r] || r}
                        </span>
                      ))
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-foreground-subtle">Organisation</dt>
                  <dd className="mt-1 font-medium text-foreground">{user.tenantName || 'Movexum'}</dd>
                </div>
                {linkedStartups.length > 0 && (
                  <div>
                    <dt className="text-foreground-subtle">Kopplade bolag</dt>
                    <dd className="mt-1 flex flex-col gap-0.5">
                      {linkedStartups.map((s) => (
                        <Link key={s.id} href={`/startups/${s.id}`} className="text-link hover:underline">
                          {s.name}
                        </Link>
                      ))}
                    </dd>
                  </div>
                )}
              </dl>
            </section>
          </div>

          <div className="flex min-w-0 flex-col gap-6">
            <PasswordForm />
            <section className="rounded-3xl border border-default bg-surface p-6 shadow-sm shadow-movexum-svart/5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-base font-semibold text-foreground">Logga ut</h2>
                  <p className="mt-1 text-sm text-foreground-muted">
                    Inloggad som <span className="font-medium text-foreground">{user.email}</span>
                  </p>
                </div>
                <form method="post" action={LOGOUT_PATH}>
                  <button
                    type="submit"
                    className="inline-flex items-center gap-2 rounded-lg border border-default bg-surface px-4 py-2 text-sm font-medium text-foreground-muted transition hover:border-strong hover:bg-canvas-muted hover:text-foreground"
                  >
                    <LogOut className="h-4 w-4" />
                    Logga ut
                  </button>
                </form>
              </div>
            </section>
          </div>
        </div>

        <section id="aktivitet" aria-labelledby="aktivitet-rubrik" className="scroll-mt-6">
          <div className="rounded-3xl border border-default bg-surface p-6 shadow-sm shadow-movexum-svart/5">
            <h2 id="aktivitet-rubrik" className="font-heading text-xl font-semibold text-foreground">
              Din aktivitet
            </h2>
            <p className="mt-1 mb-4 text-[13px] text-foreground-muted">
              När du senast loggade in och vilka sidor du använder. Uppgifterna är per sida i sidmenyn — aldrig per
              bolag eller post — och ses bara av dig och inkubatorledningen, som stöd för att hjälpa nya användare
              igång. De används inte för att följa upp arbetsinsats.
            </p>
            <ActivityOverview stats={myActivity} now={activityNow} enabledModuleIds={myEnabledModuleIds} self />
          </div>
        </section>

        <section id="notiser" aria-labelledby="notiser-rubrik" className="scroll-mt-6">
          <div className="mb-4 border-t border-default pt-6">
            <h2 id="notiser-rubrik" className="font-heading text-xl font-semibold text-foreground">
              Notiser
            </h2>
            <p className="mt-1 max-w-3xl text-sm text-foreground-muted">
              Välj vad du vill få notiser om. Listan visar de notiser som är relevanta för din roll och
              varje val sparas direkt. Du kan också tysta enskilda uppdrag direkt från en notis.
            </p>
          </div>
          <NotificationPreferencesForm
            initial={notificationPrefs.prefs}
            groups={notificationGroups}
            available={notificationPrefs.available}
          />
        </section>

        {competenceSummary && (
          <section id="kompetensprofil" aria-labelledby="kompetensprofil-rubrik" className="scroll-mt-6">
            <div className="flex flex-wrap items-start justify-between gap-4 rounded-3xl border border-default bg-surface p-6 shadow-sm shadow-movexum-svart/5">
              <div className="min-w-0 flex-1">
                <h2 id="kompetensprofil-rubrik" className="font-heading text-xl font-semibold text-foreground">
                  Mina kompetenser
                </h2>
                <p className="mt-1 max-w-3xl text-sm text-foreground-muted">
                  {competenceSummary.count === 0
                    ? 'Du har inga kompetenser ännu — utan dem föreslås du inte till tvärfunktionella team.'
                    : `${competenceSummary.count} kompetenser · profilen är ${competenceSummary.percent} % komplett · ${competenceSummary.active} av ${competenceSummary.cap} pågående team.`}
                </p>
                {competenceSummary.top.length > 0 && (
                  <ul className="mt-3 flex flex-wrap gap-1.5">
                    {competenceSummary.top.map((t) => (
                      <li
                        key={t.slug}
                        className="rounded-full border border-default bg-canvas-subtle px-2.5 py-0.5 text-[12px] text-foreground"
                      >
                        #{t.label} <span className="text-foreground-subtle">· {t.level}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <Link
                href="/mina-kompetenser"
                className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-brand-foreground transition hover:bg-brand-hover"
              >
                {competenceSummary.count === 0 ? 'Lägg till kompetenser' : 'Öppna Mina kompetenser'}
              </Link>
            </div>
          </section>
        )}
      </div>
    </PageShell>
  );
}
