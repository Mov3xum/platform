import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { requireUser, getServerPb } from '@/lib/auth.server';
import { hasRole } from '@/lib/rbac';
import { PageShell } from '@/components/PageShell';
import { SurveyBuilder } from '@/components/surveys/SurveyBuilder';
import { ConfirmDeleteButton } from '@/components/surveys/ConfirmDeleteButton';
import { SurveyResults } from '@/components/surveys/SurveyResults';
import { deleteSurveyAction } from '@/lib/actions/surveys';
import { getSurvey, getSurveyResults } from '@/lib/surveys/store';
import { SurveyLinkChip } from '@/components/surveys/SurveyLinkChip';
import { SurveySendPanel } from '@/components/surveys/SurveySendPanel';
import { countSurveyRecipients, type SurveyRecipientCounts } from '@/lib/surveys/recipients';
import { getRecordInTenant } from '@/lib/core/write/helpers';
import { StaffSendPanel } from '@/components/surveys/StaffSendPanel';
import {
  SURVEY_MANAGE_ROLES,
  canManageSurveyAudience,
  defaultSurveySendAt,
  parseSurveyResultFilter,
  type Role
} from '@platform/shared';
import { buildInflodeTabs } from '../../_tabs';
import { SurveySectionNav } from '../_nav';

export const dynamic = 'force-dynamic';

export default async function SurveyDetailPage({
  params,
  searchParams
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ vy?: string; varning?: string; fran?: string; till?: string; kanal?: string; urval?: string }>;
}) {
  const { id } = await params;
  const { vy, varning, fran, till, kanal, urval } = await searchParams;
  const user = await requireUser();
  if (!hasRole(user.roles, [...SURVEY_MANAGE_ROLES])) redirect('/inflode');
  const pb = await getServerPb();
  const survey = await getSurvey(pb, user.tenant, id);
  if (!survey) notFound();
  // En intern enkät (§ 72) byggs och läses bara av ledningen.
  if (!canManageSurveyAudience(user.roles, survey.audience)) redirect('/inflode/utvardering/personal');
  const staff = survey.audience === 'staff';

  // En mall (§ 53.3) har inga svar och inget utskick — bara byggaren.
  const showResults = vy === 'resultat' && !survey.is_template;
  // Urvalet: `urval` = "<fråge-id>|<värde>" (värdet kan innehålla "|").
  const cut = typeof urval === 'string' ? urval.indexOf('|') : -1;
  const filter = parseSurveyResultFilter(survey.questions, {
    fran,
    till,
    kanal,
    fraga: cut > 0 ? urval!.slice(0, cut) : undefined,
    svar: cut > 0 ? urval!.slice(cut + 1) : undefined
  });
  const results = showResults ? await getSurveyResults(pb, survey, { filter, viewerRoles: user.roles }) : null;
  // Antal svar till utskickspanelen för interna enkäter (bara ett tal).
  let responseCount = 0;
  if (staff && !showResults && !survey.is_template) {
    responseCount = await pb
      .collection('survey_responses')
      .getList(1, 1, { filter: pb.filter('survey = {:s} && tenant = {:t}', { s: survey.id, t: user.tenant }), fields: 'id' })
      .then((r) => r.totalItems)
      .catch(() => 0);
  }

  // Utskick (§ 47.5) — bara för event-kopplade enkäter. Antalet räknas
  // server-side; adresserna når aldrig klienten.
  let send: { recipients: SurveyRecipientCounts; eventId: string; defaultSendAt: string } | null = null;
  if (!showResults && survey.link_kind === 'event' && survey.link_id) {
    const ev = await getRecordInTenant<{ id: string; tenant?: string; starts_at?: string; ends_at?: string }>(
      pb,
      { kind: 'user', id: user.id, tenant: user.tenant, roles: user.roles as Role[] },
      'incubator_events',
      survey.link_id,
      'id,tenant,starts_at,ends_at'
    );
    if (ev) {
      send = {
        recipients: await countSurveyRecipients(pb, user.tenant, survey.link_id),
        eventId: ev.id,
        defaultSendAt: defaultSurveySendAt(ev)?.toISOString() ?? ''
      };
    }
  }

  return (
    <PageShell
      title="Marknadsverktyg"
      tabs={buildInflodeTabs()}
      activeTabId="utvardering"
      meta={
        <span className="mx-flex mx-items-c mx-gap-2 text-[12px] text-foreground-subtle">
          Utvärdering / {staff ? 'Personal / ' : ''}
          {survey.is_template ? 'Mall / ' : ''}
          {survey.name}
          <SurveyLinkChip kind={survey.link_kind} id={survey.link_id} label={survey.link_label} />
        </span>
      }
      actions={
        survey.is_template ? undefined : (
        <>
          <Link
            href={`/inflode/utvardering/${survey.id}`}
            className={`mx-btn${showResults ? '' : ' mx-primary'}`}
          >
            Bygg
          </Link>
          <Link
            href={`/inflode/utvardering/${survey.id}?vy=resultat`}
            className={`mx-btn${showResults ? ' mx-primary' : ''}`}
          >
            Resultat
          </Link>
        </>
        )
      }
    >
      <SurveySectionNav active={survey.is_template ? 'mallar' : staff ? 'personal' : 'externa'} />
      {varning === 'koppling' && (
        <div
          role="alert"
          className="mx-t-13"
          style={{
            padding: '10px 12px',
            borderRadius: 10,
            marginBottom: 12,
            maxWidth: 820,
            background: 'var(--movexum-pastell-orange)',
            color: 'var(--movexum-morkorange)'
          }}
        >
          Enkäten skapades, men kopplingen till källan kunde inte sparas — PocketBase saknar
          fälten från migration 1700000150. Kör migrationen och skapa uppföljningen igen.
        </div>
      )}
      {varning === 'mall' && (
        <div
          role="alert"
          className="mx-t-13"
          style={{
            padding: '10px 12px',
            borderRadius: 10,
            marginBottom: 12,
            maxWidth: 820,
            background: 'var(--movexum-pastell-orange)',
            color: 'var(--movexum-morkorange)'
          }}
        >
          Enkäten skapades, men kunde inte sparas som mall — PocketBase saknar fälten från
          migration 1700000195. Kör migrationen och skapa mallen igen.
        </div>
      )}
      {results ? (
        <SurveyResults
          surveyId={survey.id}
          audience={survey.audience}
          questions={survey.questions}
          summary={results.summary}
          total={results.total}
          selected={results.selected}
          incomplete={results.incomplete}
          gate={results.gate}
          filter={filter}
          channels={results.channels}
        />
      ) : (
        <>
          <SurveyBuilder survey={survey} forEvent={survey.link_kind === 'event' && Boolean(survey.link_id)} />
          {staff && !survey.is_template && (
            <div style={{ marginTop: 16, maxWidth: 820 }}>
              <StaffSendPanel
                surveyId={survey.id}
                isActive={survey.is_active}
                sentAt={survey.sent_at}
                sentCount={survey.sent_count}
                responses={responseCount}
              />
            </div>
          )}
          {send && !staff && (
            <div style={{ marginTop: 16, maxWidth: 820 }}>
              <SurveySendPanel
                surveyId={survey.id}
                isActive={survey.is_active}
                registeredCount={send.recipients.registered}
                attendedCount={send.recipients.attended}
                eventId={send.eventId}
                sendAt={survey.send_at}
                sentAt={survey.sent_at}
                sentCount={survey.sent_count}
                defaultSendAt={send.defaultSendAt}
              />
            </div>
          )}
          <form action={deleteSurveyAction} style={{ marginTop: 24, maxWidth: 820 }}>
            <input type="hidden" name="id" value={survey.id} />
            <ConfirmDeleteButton
              label="Radera enkät och alla svar"
              message="Radera enkäten och alla dess svar? Det går inte att ångra."
            />
          </form>
        </>
      )}
    </PageShell>
  );
}
