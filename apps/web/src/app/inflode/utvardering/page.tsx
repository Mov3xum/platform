import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireUser, getServerPb } from '@/lib/auth.server';
import { hasRole } from '@/lib/rbac';
import { PageShell } from '@/components/PageShell';
import { Card, Icon } from '@/components/proto';
import { listSurveys } from '@/lib/surveys/store';
import { SurveyList } from '@/components/surveys/SurveyList';
import { SURVEY_MANAGE_ROLES } from '@platform/shared';
import { buildInflodeTabs } from '../_tabs';
import { SurveySectionNav } from './_nav';

export const dynamic = 'force-dynamic';

// Utvärdering → Deltagare och bolag (CLAUDE.md § 47, § 72): enkäter som går
// utanför organisationen. Interna enkäter och mallar har egna sidor.
export default async function SurveysPage() {
  const user = await requireUser();
  if (!hasRole(user.roles, [...SURVEY_MANAGE_ROLES])) redirect('/inflode');
  const pb = await getServerPb();
  const all = await listSurveys(pb, user.tenant);
  const surveys = all.surveys.filter((s) => !s.is_template && s.audience === 'external');

  return (
    <PageShell
      title="Marknadsverktyg"
      tabs={buildInflodeTabs()}
      activeTabId="utvardering"
      meta={<span className="text-[12px] text-foreground-subtle">Utvärdering · enkäter till deltagare och bolag</span>}
      actions={
        <Link href="/inflode/utvardering/new" className="mx-btn mx-primary">
          <Icon name="plus" size={13} /> Ny enkät
        </Link>
      }
    >
      <SurveySectionNav active="externa" />
      <Card style={{ padding: 12, marginBottom: 16, background: 'var(--mx-paper-2)' }}>
        <div className="mx-flex mx-items-c mx-gap-2 mx-t-12 mx-muted" style={{ flexWrap: 'wrap' }}>
          <Icon name="shield" size={13} />
          <span>
            Enkäter besvaras anonymt på <code className="mx-mono">/u/[länk]</code> med egen QR-kod.
            Inga namn, e-postadresser eller IP-adresser sparas — bara svaren. En uppföljning kan
            också skapas direkt från en aktivitet i årshjulet, ett event, en workshop, ett uppdrag
            eller ett bolagskort.
          </span>
        </div>
      </Card>

      {surveys.length === 0 ? (
        <Card style={{ padding: 32, textAlign: 'center' }}>
          <div className="mx-disp mx-fw-6" style={{ fontSize: 18, marginBottom: 8 }}>
            Inga enkäter ännu
          </div>
          <div className="mx-muted mx-t-13" style={{ marginBottom: 16 }}>
            Starta från en mall — workshop, event, inkubatorprogram eller alumniuppföljning.
          </div>
          <div className="mx-flex mx-gap-2 mx-wrap" style={{ justifyContent: 'center' }}>
            <Link href="/inflode/utvardering/new" className="mx-btn mx-primary">
              <Icon name="plus" size={13} /> Skapa en enkät
            </Link>
            <Link href="/inflode/utvardering/mallar" className="mx-btn">
              Se mallarna
            </Link>
          </div>
        </Card>
      ) : (
        <SurveyList surveys={surveys} counts={all.counts} />
      )}
    </PageShell>
  );
}
