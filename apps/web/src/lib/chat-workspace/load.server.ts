import 'server-only';
import type { EmailLogo } from '@platform/shared';
import { brandLogoRef, EMAIL_LOGO_SLOT_PX } from '@/lib/documents/logos.server';
import type PocketBase from 'pocketbase';
import {
  canManageSurveyAudience,
  startOfStockholmDay,
  toPocketBaseDateTime,
  type EventType,
  type SurveyAudience,
  type SurveyQuestion
} from '@platform/shared';
import { listStaffUsers } from '@/lib/contacts/data';
import { getCampaign, listCampaignRecipients, type CampaignRow, type RecipientRow } from '@/lib/email/campaign-data';
import { resolveReplyTo } from '@/lib/mail-sender';
import { PB_COLLECTIONS } from '@/lib/pocketbase-collections';
import { getSurvey } from '@/lib/surveys/store';

/**
 * Underlaget till en post som visas och redigeras — på sin egen sida under
 * Marknadsverktyget ELLER i panelen bredvid chatten (CLAUDE.md § 65). EN
 * läsväg för båda, så panelen aldrig visar något annat än sidan.
 *
 * Läser med användarens token (RLS § 21); tenant kontrolleras i
 * `getCampaign`/`getSurvey`. Rollen prövas av anroparen (sidan/routen).
 */

export interface WorkspaceViewer {
  tenant: string;
  tenantName?: string | null;
  email: string;
  /** Rollerna avgör om en intern enkät (§ 72) får öppnas. */
  roles?: readonly string[];
}

export interface CampaignEditorData {
  campaign: CampaignRow;
  staff: Array<{ id: string; name: string; hasEmail: boolean }>;
  events: Array<{ id: string; name: string; starts_at?: string; location?: string }>;
  surveys: Array<{ id: string; name: string; event: string }>;
  orgName: string;
  replyToConfigured: boolean;
  meEmail: string;
  /** Logotypen överst i mejlet (§ 66) — samma bild som det skickade mejlet bär. */
  logo: EmailLogo | null;
}

export type CampaignWorkspace =
  | ({ mode: 'editor' } & CampaignEditorData)
  | { mode: 'stats'; campaign: CampaignRow; recipients: RecipientRow[] };

export async function loadCampaignWorkspace(pb: PocketBase, viewer: WorkspaceViewer, id: string): Promise<CampaignWorkspace | null> {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) return null;
  const campaign = await getCampaign(pb, viewer.tenant, id);
  if (!campaign) return null;

  const editable = campaign.status === 'draft' || campaign.status === 'scheduled';
  if (!editable) {
    // Bara det statistikvyn visar lämnar servern (panelen får underlaget som
    // JSON): adresshash, leverantörens meddelande-id och relationerna till
    // kontakt/användare/bolag/deltagarrad stannar här.
    const recipients = (await listCampaignRecipients(pb, viewer.tenant, campaign.id)).map((r) => ({
      ...r,
      contact: null,
      user: null,
      startup: null,
      signup: null,
      email_hash: '',
      provider_message_id: ''
    }));
    return { mode: 'stats', campaign, recipients };
  }

  type EventOption = { id: string; name: string; starts_at?: string; location?: string };
  const [staff, events] = await Promise.all([
    listStaffUsers(pb, viewer.tenant),
    pb
      .collection(PB_COLLECTIONS.events)
      .getFullList<EventOption>({
        filter: pb.filter('tenant = {:t} && starts_at >= {:from} && status != "cancelled"', {
          t: viewer.tenant,
          from: toPocketBaseDateTime(new Date(startOfStockholmDay(new Date()).getTime() - 30 * 24 * 3600 * 1000))
        }),
        fields: 'id,name,starts_at,location',
        sort: 'starts_at',
        batch: 200
      })
      .catch(() => [] as EventOption[])
  ]);
  // Ett redan kopplat event som ligger längre bak i tiden ska ändå gå att se.
  if (campaign.event && !events.some((e) => e.id === campaign.event)) {
    try {
      const ev = await pb
        .collection(PB_COLLECTIONS.events)
        .getOne<EventOption & { tenant: string }>(campaign.event, { fields: 'id,tenant,name,starts_at,location' });
      if (ev.tenant === viewer.tenant) events.unshift({ id: ev.id, name: ev.name, starts_at: ev.starts_at, location: ev.location });
    } catch {
      /* visas som "Inget event" */
    }
  }

  // Utvärderingar att koppla (§ 47): bara riktiga enkäter, inte mallar.
  const surveys = await pb
    .collection('surveys')
    .getFullList<{ id: string; name: string; link_kind?: string; link_id?: string; audience?: string }>({
      filter: pb.filter('tenant = {:t} && is_template != true', { t: viewer.tenant }),
      fields: 'id,name,link_kind,link_id,audience',
      sort: '-created',
      batch: 200
    })
    // Interna enkäter (§ 72) kopplas aldrig till ett utskick.
    .then((rows) =>
      rows
        .filter((sv) => sv.audience !== 'staff')
        .map((sv) => ({ id: sv.id, name: sv.name, event: sv.link_kind === 'event' ? sv.link_id ?? '' : '' }))
    )
    .catch(() => [] as Array<{ id: string; name: string; event: string }>);

  return {
    mode: 'editor',
    campaign,
    staff: staff.map((s) => ({ id: s.id, name: s.name, hasEmail: Boolean(s.email) })),
    events,
    surveys,
    orgName: viewer.tenantName || 'Movexum',
    replyToConfigured: Boolean(resolveReplyTo(process.env)),
    meEmail: viewer.email,
    logo: await brandLogoRef(viewer.tenant, EMAIL_LOGO_SLOT_PX)
  };
}

export interface SurveyWorkspace {
  survey: {
    id: string;
    name: string;
    description: string;
    welcome_title: string;
    welcome_body: string;
    thank_you_message: string;
    questions: SurveyQuestion[];
    is_active: boolean;
    public_slug: string;
    is_template: boolean;
    template_for: EventType[];
    audience: SurveyAudience;
  };
  linkLabel: string;
  /** Enkäten följer upp ett event — utskicket förväljer eventets närvarande (§ 47.7). */
  forEvent: boolean;
  updated: string;
}

export async function loadSurveyWorkspace(pb: PocketBase, viewer: WorkspaceViewer, id: string): Promise<SurveyWorkspace | null> {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) return null;
  const s = await getSurvey(pb, viewer.tenant, id);
  if (!s) return null;
  // En intern enkät öppnas bara av ledningen — som på enkätens sida.
  if (!canManageSurveyAudience(viewer.roles, s.audience)) return null;
  return {
    survey: {
      id: s.id,
      name: s.name,
      description: s.description,
      welcome_title: s.welcome_title,
      welcome_body: s.welcome_body,
      thank_you_message: s.thank_you_message,
      questions: s.questions,
      is_active: s.is_active,
      public_slug: s.public_slug,
      is_template: s.is_template,
      template_for: s.template_for,
      audience: s.audience
    },
    linkLabel: s.link_label,
    forEvent: s.link_kind === 'event' && Boolean(s.link_id),
    updated: s.updated
  };
}
