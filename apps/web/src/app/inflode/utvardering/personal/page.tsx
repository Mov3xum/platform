import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireUser, getServerPb } from '@/lib/auth.server';
import { hasRole } from '@/lib/rbac';
import { PageShell } from '@/components/PageShell';
import { Card, Chip, Icon } from '@/components/proto';
import { listSurveys } from '@/lib/surveys/store';
import { SurveyList } from '@/components/surveys/SurveyList';
import {
  SURVEY_MANAGE_ROLES,
  SURVEY_MIN_GROUP,
  SURVEY_STAFF_STARTER_TEMPLATES,
  canManageSurveyAudience,
  starterTemplateRef
} from '@platform/shared';
import { buildInflodeTabs } from '../../_tabs';
import { SurveySectionNav } from '../_nav';

export const dynamic = 'force-dynamic';

// Utvärdering → Personal (CLAUDE.md § 72): interna enkäter till Movexums egna
// medarbetare. Ledningen bygger dem och läser resultatet; övriga ser bara vilka
// enkäter som är öppna att besvara.
export default async function StaffSurveysPage() {
  const user = await requireUser();
  if (!hasRole(user.roles, [...SURVEY_MANAGE_ROLES])) redirect('/inflode');
  const pb = await getServerPb();
  const all = await listSurveys(pb, user.tenant);
  const surveys = all.surveys.filter((s) => !s.is_template && s.audience === 'staff');
  const canManage = canManageSurveyAudience(user.roles, 'staff');
  const open = surveys.filter((s) => s.is_active);

  return (
    <PageShell
      title="Marknadsverktyg"
      tabs={buildInflodeTabs()}
      activeTabId="utvardering"
      meta={<span className="text-[12px] text-foreground-subtle">Utvärdering · interna enkäter till personalen</span>}
      actions={
        canManage ? (
          <Link href="/inflode/utvardering/new?malgrupp=personal" className="mx-btn mx-primary">
            <Icon name="plus" size={13} /> Ny intern enkät
          </Link>
        ) : undefined
      }
    >
      <SurveySectionNav active="personal" />
      <Card style={{ padding: 12, marginBottom: 16, background: 'var(--mx-paper-2)' }}>
        <div className="mx-flex mx-items-c mx-gap-2 mx-t-12 mx-muted" style={{ flexWrap: 'wrap' }}>
          <Icon name="shield" size={13} />
          <span>
            Interna enkäter är anonyma: inga namn, e-postadresser eller IP-adresser sparas. Bara
            ledningen ser resultatet, och det visas först när minst {SURVEY_MIN_GROUP} har svarat.
            Ett urval visas bara när både urvalet och resten är minst {SURVEY_MIN_GROUP} svar.
          </span>
        </div>
      </Card>

      {!canManage ? (
        <Card style={{ padding: 20 }}>
          <div className="mx-disp mx-fw-6 mx-t-13" style={{ marginBottom: 6 }}>
            Öppna enkäter att besvara
          </div>
          {open.length === 0 ? (
            <div className="mx-muted mx-t-13">Det finns ingen öppen intern enkät just nu.</div>
          ) : (
            <div style={{ display: 'grid', gap: 8 }}>
              {open.map((s) => (
                <div key={s.id} className="mx-flex mx-items-c mx-gap-2 mx-wrap">
                  <span className="mx-t-13" style={{ flex: 1, minWidth: 0 }}>
                    {s.welcome_title || s.name}
                  </span>
                  <Link href={`/u/${s.public_slug}?utm_source=intern`} className="mx-btn mx-sm mx-primary" target="_blank">
                    Svara
                  </Link>
                </div>
              ))}
            </div>
          )}
          <div className="mx-t-12 mx-muted" style={{ marginTop: 12 }}>
            Interna enkäter byggs av ledningen, som också är de enda som ser resultatet.
          </div>
        </Card>
      ) : surveys.length === 0 ? (
        <Card style={{ padding: 24 }}>
          <div className="mx-disp mx-fw-6" style={{ fontSize: 18, marginBottom: 6 }}>
            Inga interna enkäter ännu
          </div>
          <div className="mx-muted mx-t-13" style={{ marginBottom: 14 }}>
            Börja med en färdig mall. Allt går att ändra innan enkäten öppnas.
          </div>
          <div style={{ display: 'grid', gap: 8 }}>
            {SURVEY_STAFF_STARTER_TEMPLATES.map((t) => (
              <div
                key={t.key}
                className="mx-flex mx-items-c mx-gap-2 mx-wrap"
                style={{ padding: '10px 0', borderTop: '1px solid var(--mx-line)' }}
              >
                <div style={{ flex: '1 1 260px', minWidth: 0 }}>
                  <div className="mx-flex mx-items-c mx-gap-2 mx-wrap">
                    <span className="mx-disp mx-fw-6 mx-t-13">{t.name}</span>
                    <Chip mono>{t.questions.filter((q) => q.type !== 'section').length} FRÅGOR</Chip>
                  </div>
                  <div className="mx-t-12 mx-muted" style={{ marginTop: 2 }}>
                    {t.summary}
                  </div>
                </div>
                <Link
                  href={`/inflode/utvardering/new?${new URLSearchParams({ malgrupp: 'personal', utgang: starterTemplateRef(t.key) })}`}
                  className="mx-btn mx-sm mx-primary"
                >
                  Använd
                </Link>
              </div>
            ))}
          </div>
        </Card>
      ) : (
        <SurveyList surveys={surveys} counts={all.counts} />
      )}
    </PageShell>
  );
}
