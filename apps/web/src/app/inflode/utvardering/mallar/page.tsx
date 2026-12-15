import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireUser, getServerPb } from '@/lib/auth.server';
import { hasRole } from '@/lib/rbac';
import { PageShell } from '@/components/PageShell';
import { Card, Chip, Icon } from '@/components/proto';
import { listSurveyTemplates } from '@/lib/surveys/store';
import { StarterTemplateGallery } from '@/components/surveys/StarterTemplateGallery';
import { EVENT_TYPE_LABEL, SURVEY_MANAGE_ROLES, canManageSurveyAudience } from '@platform/shared';
import { buildInflodeTabs } from '../../_tabs';
import { SurveySectionNav } from '../_nav';

export const dynamic = 'force-dynamic';

const TEMPLATE_ERROR: Record<string, string> = {
  las: 'Kunde inte läsa era mallar — inga mallar lades till. Försök igen.',
  schema:
    'PocketBase saknar fälten för mallar eller målgrupp — kör migration 1700000195 och 1700000239 (eller "Sync PocketBase").'
};

// Utvärdering → Mallar (CLAUDE.md § 53.3, § 72): Movexums standardmallar till
// deltagare och till personalen, och organisationens egna mallar.
export default async function SurveyTemplatesPage({
  searchParams
}: {
  searchParams: Promise<{ mallar?: string; mallfel?: string }>;
}) {
  const { mallar, mallfel } = await searchParams;
  const user = await requireUser();
  if (!hasRole(user.roles, [...SURVEY_MANAGE_ROLES])) redirect('/inflode');
  const pb = await getServerPb();
  const templates = await listSurveyTemplates(pb, user.tenant);
  const canStaff = canManageSurveyAudience(user.roles, 'staff');
  const names = templates.map((t) => t.name);

  return (
    <PageShell
      title="Marknadsverktyg"
      tabs={buildInflodeTabs()}
      activeTabId="utvardering"
      meta={<span className="text-[12px] text-foreground-subtle">Utvärdering · mallar</span>}
      actions={
        <Link href="/inflode/utvardering/new?mall=1" className="mx-btn mx-primary">
          <Icon name="plus" size={13} /> Ny mall
        </Link>
      }
    >
      <SurveySectionNav active="mallar" />

      {(mallar !== undefined || mallfel) && (
        <div
          role="status"
          className="mx-t-13"
          style={{
            marginBottom: 16,
            padding: '8px 12px',
            borderRadius: 10,
            background: mallfel ? 'var(--movexum-pastell-orange)' : 'var(--movexum-pastell-gron)',
            color: mallfel ? 'var(--movexum-morkorange)' : 'var(--movexum-morkgron)'
          }}
        >
          {mallfel
            ? (TEMPLATE_ERROR[mallfel] ?? `${Number(mallfel) || 1} mallar kunde inte läggas till. Försök igen.`)
            : Number(mallar) > 0
              ? `${Number(mallar)} standardmallar lades till som egna mallar — anpassa dem fritt.`
              : 'Mallarna fanns redan.'}
        </div>
      )}

      {templates.length > 0 && (
        <section style={{ marginBottom: 24 }}>
          <div className="mx-disp mx-fw-6" style={{ fontSize: 15, marginBottom: 4 }}>
            Era mallar
          </div>
          <div className="mx-t-12 mx-muted" style={{ marginBottom: 10 }}>
            En egen mall för en eventtyp går före standardmallen när ett event av den typen skapas.
          </div>
          <div style={{ display: 'grid', gap: 8 }}>
            {templates.map((t) => {
              const internal = t.audience === 'staff';
              const editable = canManageSurveyAudience(user.roles, t.audience);
              return (
                <Card key={t.id} style={{ padding: 12 }}>
                  <div className="mx-flex mx-items-c mx-gap-2 mx-wrap">
                    <div style={{ flex: '1 1 260px', minWidth: 0 }}>
                      <div className="mx-flex mx-items-c mx-gap-2 mx-wrap">
                        <span className="mx-disp mx-fw-6 mx-t-13 mx-truncate">{t.name}</span>
                        <Chip mono>MALL</Chip>
                        {internal && <Chip mono>PERSONAL</Chip>}
                      </div>
                      <div className="mx-t-12 mx-muted mx-truncate" style={{ marginTop: 4 }}>
                        {internal
                          ? 'Intern enkät till personalen'
                          : t.template_for.length > 0
                            ? `Standard för ${t.template_for.map((x) => EVENT_TYPE_LABEL[x].toLowerCase()).join(', ')}`
                            : 'Ingen eventtyp vald — används bara när den väljs uttryckligen'}{' '}
                        · {t.questions.filter((q) => q.type !== 'section').length} frågor
                      </div>
                    </div>
                    {editable && (
                      <>
                        <Link
                          href={`/inflode/utvardering/new?${new URLSearchParams({
                            ...(internal ? { malgrupp: 'personal' } : {}),
                            utgang: `template:${t.id}`
                          })}`}
                          className="mx-btn mx-sm"
                        >
                          Använd
                        </Link>
                        <Link href={`/inflode/utvardering/${t.id}`} className="mx-btn mx-sm mx-primary">
                          <Icon name="gear" size={12} /> Redigera
                        </Link>
                      </>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
        </section>
      )}

      <div className="mx-disp mx-fw-6" style={{ fontSize: 17, marginBottom: 12 }}>
        Movexums standardmallar
      </div>
      <StarterTemplateGallery ownTemplateNames={names} audience="external" />
      <StarterTemplateGallery ownTemplateNames={names} audience="staff" canUse={canStaff} />
    </PageShell>
  );
}
