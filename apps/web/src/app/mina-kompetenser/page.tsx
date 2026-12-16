// Movexum OS — Mina kompetenser (CLAUDE.md § 29.7)
// Egen sida i sidmenyn (modul `min_profil`, aktiveras per person under
// Inställningar → Användare). Självservice: kompetenser som hashtags med nivå,
// utvecklingsintressen, titel, kort om mig, belastningen och de pågående team
// man ingår i. Driver teammatchningen.
//
// Åtkomst: den som har modulen, och alltid Movexum-personal
// (admin/incubator_lead/coach/mentor) — de kan föreslås till team och ska
// kunna hålla sin profil aktuell även när modulen inte är ibockad i deras
// sparade sidmeny (sparade listor uppdateras inte av migrationer i drift,
// § 63). Sidmenyn visar posten bara när modulen är aktiverad.

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireUser, getServerPb } from '@/lib/auth.server';
import { canAccessModuleForUser, hasRole } from '@/lib/rbac';
import type { Role } from '@platform/shared';
import { PageShell } from '@/components/PageShell';
import { loadMyActiveTeams, loadMyCompetenceProfile } from '@/lib/team/my-competence-profile.server';
import { CompetenceWorkspace } from './CompetenceWorkspace';

export const metadata: Metadata = {
  title: 'Mina kompetenser · Movexum'
};

const TEAM_ROLES: Role[] = ['admin', 'incubator_lead', 'coach', 'mentor'];

export default async function MinaKompetenserPage() {
  const user = await requireUser();
  if (
    !hasRole(user.roles, TEAM_ROLES) &&
    !canAccessModuleForUser(user.roles, 'min_profil', user.enabledModules)
  ) {
    redirect('/konto');
  }
  const pb = await getServerPb();
  const [p, teams] = await Promise.all([loadMyCompetenceProfile(pb, user), loadMyActiveTeams(pb, user)]);

  return (
    <PageShell
      title="Mina kompetenser"
      meta={
        <span className="text-[13px] text-foreground-muted">
          Underlaget när tvärfunktionella team sätts ihop
        </span>
      }
      actions={
        canAccessModuleForUser(user.roles, 'uppdrag', user.enabledModules) ? (
        <Link
          href="/uppdrag"
          className="inline-flex items-center gap-1.5 rounded-lg border border-default bg-surface px-3 py-1.5 text-[12.5px] font-semibold text-foreground transition hover:border-strong"
        >
          Tvärfunktionella team
        </Link>
        ) : undefined
      }
    >
      <div className="w-full py-6">
        <CompetenceWorkspace
          name={user.name}
          initialTitle={p.title}
          initialBio={p.bio}
          initialTags={p.tags}
          initialDevelopmentInterests={p.developmentInterests}
          vocabulary={p.vocabulary}
          load={p.load}
          teamCap={p.teamCap}
          teams={teams.teams}
          teamsComplete={teams.complete}
          competenceUpdatedAt={p.competenceUpdatedAt}
        />
      </div>
    </PageShell>
  );
}
