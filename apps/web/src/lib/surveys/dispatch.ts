import 'server-only';
import { getSuperuserPb } from '@/lib/integrations/credentials';
import { EMAIL_NOT_CONFIGURED_MESSAGE, isEmailConfigured } from '@/lib/email';
import { createSystemCampaign } from '@/lib/core/write/email-campaigns';
import { dispatchCampaign } from '@/lib/email/campaign-dispatch';
import { isAttendedStage, isInviteStage } from '@platform/shared';
import { toSurvey, type Survey } from './store';

// Utskick av utvärderingen till eventets deltagare (CLAUDE.md § 47.5 / § 55).
// Delad kärna för BÅDE staffs "Skicka nu" och cron-vägen
// (/api/internal/send-survey). Sedan konsolideringen 2026-10 är utskicket en
// KAMPANJ från mallen "Tack och utvärdering" med mottagargruppen "närvarande"
// — samma renderare, spärrlista, leveranskontroll och statistik som alla
// andra utskick; kampanjen syns under Marknadsverktyg → Kampanjer. Körs med
// superuser eftersom cron saknar session; därför verifieras tenant-likhet
// mellan enkät och event uttryckligen. Mottagare är de som DELTOG
// (närvarande eller längre i tratten, § 53.1) — aldrig anmälda som inte kom.

export type DispatchResult =
  | { ok: true; sent: number; failed: number; recipients: number; failReason?: string; campaignPath?: string }
  | { ok: false; error: string };

export async function dispatchSurveyInvites(
  surveyId: string,
  opts: { baseUrl?: string; force?: boolean } = {}
): Promise<DispatchResult> {
  const su = await getSuperuserPb();
  if (!su.ok) return { ok: false, error: 'Superuser-credentials saknas — kan inte skicka.' };
  const pb = su.pb;

  let survey: Survey;
  try {
    survey = toSurvey(await pb.collection('surveys').getOne(surveyId));
  } catch {
    return { ok: false, error: 'Enkäten hittades inte.' };
  }
  if (survey.link_kind !== 'event' || !survey.link_id) {
    return { ok: false, error: 'Bara enkäter kopplade till ett event kan skickas till deltagare.' };
  }
  if (!survey.is_active) {
    return { ok: false, error: 'Enkäten är inte publicerad — publicera den innan utskick.' };
  }
  if (survey.sent_at && !opts.force) {
    return { ok: false, error: 'Enkäten är redan utskickad.' };
  }
  // Länkens origin i mejlet: en konfigurerad app-URL vinner alltid — då kan
  // ett manipulerat `send_base_url` aldrig skicka mottagarna till en annan
  // domän (phishing via plattformens avsändare). Utan env används staffs egen
  // request-origin, sparad när utskicket schemalades.
  const configured = (process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || '').trim();
  const baseUrl = (configured || opts.baseUrl || survey.send_base_url || '').replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+$/.test(baseUrl)) {
    return { ok: false, error: 'Ingen giltig adress för enkätlänken (send_base_url saknas).' };
  }

  // Eventet — tenant-likhet är den hårda gränsen (superuser bypassar RLS).
  let eventName = '';
  try {
    const ev = await pb
      .collection('incubator_events')
      .getOne<{ tenant?: string; name?: string }>(survey.link_id, { fields: 'id,tenant,name' });
    if (String(ev.tenant ?? '') !== survey.tenant) {
      return { ok: false, error: 'Eventet tillhör en annan organisation.' };
    }
    eventName = ev.name || '';
  } catch {
    return { ok: false, error: 'Eventet som enkäten följer upp finns inte längre.' };
  }

  let signups: { email?: string; stage?: string }[] = [];
  try {
    signups = await pb.collection('event_signups').getFullList<{ email?: string; stage?: string }>({
      filter: pb.filter('event = {:e} && tenant = {:t}', { e: survey.link_id, t: survey.tenant }),
      fields: 'id,email,stage'
    });
  } catch {
    return { ok: false, error: 'Kunde inte läsa deltagarlistan.' };
  }
  const attended = signups.filter((s) => isAttendedStage(s.stage));
  const registered = signups.filter((s) => !isInviteStage(s.stage));
  if (registered.length > 0 && attended.length === 0) {
    // Närvaron är inte markerad än. Felet (i stället för ett tomt utskick)
    // gör att cron-vägen försöker igen nästa timme (provisoriskt lås) och
    // att staff ser orsaken — utvärderingen går aldrig tyst förlorad.
    return { ok: false, error: 'Ingen närvaro är markerad på eventet — markera vilka som deltog först.' };
  }
  if (attended.filter((s) => s.email && s.email.includes('@')).length === 0) {
    // Inget att skicka — men markera så cron inte försöker varje timme.
    await pb.collection('surveys').update(survey.id, { send_at: '', sent_at: new Date().toISOString(), sent_count: 0 }).catch(() => undefined);
    return { ok: true, sent: 0, failed: 0, recipients: 0 };
  }

  // Utan e-posttjänst: fel (cron försöker igen nästa timme), aldrig ett kast.
  if (!isEmailConfigured()) return { ok: false, error: EMAIL_NOT_CONFIGURED_MESSAGE };

  const created = await createSystemCampaign(pb, {
    tenant: survey.tenant,
    templateKey: 'thank_you',
    eventId: survey.link_id,
    eventGroup: 'attended',
    surveyId: survey.id,
    title: `Tack och utvärdering: ${eventName || survey.name}`.slice(0, 120)
  });
  if (!created.ok) return { ok: false, error: created.error };
  const res = await dispatchCampaign(created.value.id, { baseUrl });
  // Inget mejl gick fram: markera INTE som skickad (cron/knappen kan försöka
  // igen) och säg varför Resend avvisade dem.
  if (!res.ok) return { ok: false, error: res.error };

  try {
    await pb.collection('surveys').update(survey.id, {
      send_at: '',
      sent_at: new Date().toISOString(),
      sent_count: (survey.sent_count || 0) + res.sent
    });
  } catch (err) {
    console.error('[surveys] could not record dispatch', (err as { status?: number })?.status);
  }
  return {
    ok: true,
    sent: res.sent,
    failed: res.failed,
    recipients: res.recipients,
    campaignPath: created.value.path,
    ...(res.failed > 0 && res.failReason ? { failReason: res.failReason } : {})
  };
}
