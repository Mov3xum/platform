import 'server-only';
import {
  EMAIL_ACCENTS,
  EMAIL_BLOCK_TYPES,
  EMAIL_CAMPAIGN_STATUS_LABELS,
  EMAIL_EVENT_GROUPS,
  EMAIL_EVENT_GROUP_LABELS,
  EMAIL_LAYOUTS,
  EMAIL_MERGE_FIELDS,
  EMAIL_TEMPLATES,
  EVENT_TYPES,
  applyEmailBlockOps,
  blocksNeedEvent,
  cleanRecordIds,
  emailBlocksForModel,
  emailCampaignRates,
  emailTemplateByKey,
  eventPhase,
  eventSeatsLeft,
  eventSeatsTaken,
  formatRate,
  formatStockholmDateTime,
  instantiateEmailTemplate,
  normalizeEventRsvpSettings,
  summarizeEmailAudience,
  canManageSurveyAudience,
  surveyQuestionsForModel,
  tallyInvites,
  CONTENT_ITEM_KINDS,
  CONTENT_ITEM_STATUSES,
  contentItemForModel,
  isContentItemKind,
  isContentItemStatus,
  type EmailBlock
} from '@platform/shared';
import { getCampaign, listCampaigns, type CampaignRow } from '@/lib/email/campaign-data';
import {
  createEmailCampaign,
  patchEmailCampaignDraft,
  resolveCampaignRecipientKeys,
  type CampaignDraftPatch
} from '@/lib/core/write/email-campaigns';
import { attachContentItemsToCampaign } from '@/lib/core/write/content-items';
import { listContentItems } from '@/lib/content-items/data';
import { updateEvent } from '@/lib/core/write/events';
import { updateSurveyContent } from '@/lib/core/write/surveys';
import { AGENT_LEAD_STATUSES, updateLeadFollowUp } from '@/lib/core/write/leads';
import { getRecordInTenant } from '@/lib/core/write/helpers';
import { loadEventChecklist, type EventChecklistEventRow } from '@/lib/events/checklist.server';
import { getSurvey } from '@/lib/surveys/store';
import type { Actor } from '@/lib/core/write/types';
import type { MistralToolDefinition } from './mistral';
import type { ToolDispatchContext, ToolResult } from './tools';

/**
 * Marknadsverktyget i chatten (CLAUDE.md § 65): utskick och inbjudningar som
 * UTKAST, event, enkäter och leads.
 *
 * Människa-i-loopen (art. 14): inget verktyg här skickar, schemalägger eller
 * publicerar. Ett utskick blir ett utkast som öppnas bredvid chatten — där
 * granskar en människa mottagarna och klickar Skicka. Spärren ligger i
 * skrivlagret (`humanOnly` i email-campaigns.ts), inte i den här filen.
 *
 * Tunna omslag: rollpolicy, tenant-verifiering, validering och audit bor i
 * `lib/core/write/*`. Läsverktygen går med användarens token (RLS § 21) och
 * lämnar aldrig namn eller adresser på mottagare och deltagare — bara antal.
 */

const ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

export const MARKETING_WRITE_TOOLS = ['create_campaign', 'edit_campaign', 'update_event', 'update_survey', 'update_lead'] as const;
export const MARKETING_READ_TOOLS = ['read_campaign', 'read_event', 'read_survey', 'read_content_items'] as const;
export const MARKETING_TOOL_NAMES: readonly string[] = [...MARKETING_WRITE_TOOLS, ...MARKETING_READ_TOOLS];

const TEMPLATE_KEYS = EMAIL_TEMPLATES.map((t) => t.key);

const BLOCK_SCHEMA = {
  type: 'object',
  description:
    'Ett innehållsblock. heading/paragraph: text. button: label + url (https eller platshållare som ' +
    '{{utvärdering.länk}}) + style primary|secondary. image: alt (bilden laddas upp av en människa — utelämna url). ' +
    'spacer: size s|m|l. signature: name + title. divider, event_details (tid och plats ur eventet), rsvp ' +
    '(svarsknappar) och ticket (biljett) har inga fält.',
  properties: {
    type: { type: 'string', enum: [...EMAIL_BLOCK_TYPES] },
    text: { type: 'string', description: 'heading (max 200 tecken) / paragraph (max 4000; **fet**, *kursiv* och [länk](https://…) fungerar).' },
    label: { type: 'string' },
    url: { type: 'string' },
    style: { type: 'string', enum: ['primary', 'secondary'] },
    alt: { type: 'string' },
    size: { type: 'string', enum: ['s', 'm', 'l'] },
    name: { type: 'string' },
    title: { type: 'string' }
  },
  required: ['type']
} as const;

const RECIPIENT_PROPS = {
  contact_ids: {
    type: 'array',
    items: { type: 'string' },
    description: 'Kontakter ur kontaktboken som mottagare (id från search_records på contacts).'
  },
  startup_ids: {
    type: 'array',
    items: { type: 'string' },
    description: 'Bolag som mottagare — når bolagets medlemmar (id från search_records på startups).'
  },
  contact_group_ids: {
    type: 'array',
    items: { type: 'string' },
    description: 'Egna grupper i kontaktboken (id från query_collection på contact_groups) — alla kontakter i gruppen läggs till.'
  },
  include_staff: {
    type: 'boolean',
    description:
      'true = hela Movexums personal (admin, ledning, coacher, mentorer) i organisationen som mottagare — t.ex. en medarbetarenkät. Du ser bara antalet.'
  }
} as const;

const CONTENT_ITEM_IDS_PROP = {
  type: 'array',
  items: { type: 'string' },
  description:
    'Poster ur nyhetsbrevsinkorgen (content_item_id från read_content_items) som utskicket bygger på. De kopplas till ' +
    'utskicket, blir valda och märks använda när numret skickats, så nästa nummer börjar tomt.'
} as const;

const MERGE_HINT = `Platshållare som fylls i per mottagare: ${EMAIL_MERGE_FIELDS.map((f) => f.token).join(', ')}.`;

export function marketingToolDefinitions(): MistralToolDefinition[] {
  return [
    {
      type: 'function',
      function: {
        name: 'create_campaign',
        description:
          'Skapar ett E-POSTUTSKICK som UTKAST under Marknadsverktyget → Kampanjer: en inbjudan till ett event, en ' +
          'påminnelse, ett save the date, ett tack med utvärdering, ett nyhetsbrev eller ett personligt mejl. Detta är ' +
          'RÄTT verktyg för "bjud in …", "skapa en inbjudan", "gör ett utskick", "skriv ett nyhetsbrev", "påminn dem ' +
          'som inte svarat". Utkastet öppnas bredvid chatten där användaren ser mejlet, justerar, kontrollerar ' +
          'mottagarna och SKICKAR SJÄLV — du kan aldrig skicka. Välj mall (`template`); en inbjudan/påminnelse kräver ' +
          '`event_id` (slå upp eventet med search_records på incubator_events). Skriv gärna om texterna med `blocks` ' +
          '(annars används mallens). ' +
          MERGE_HINT +
          ' Hitta aldrig på fakta om eventet — tid och plats kommer ur eventet via blocket event_details.',
        parameters: {
          type: 'object',
          properties: {
            template: {
              type: 'string',
              enum: TEMPLATE_KEYS,
              description: EMAIL_TEMPLATES.map((t) => `${t.key} = ${t.name}${t.needsEvent ? ' (kräver event)' : ''}`).join('; ')
            },
            title: { type: 'string', description: 'Internt namn (max 120 tecken), t.ex. "Inbjudan: Frukostmöte 12 dec".' },
            subject: { type: 'string', description: 'Ämnesrad (helst under 70 tecken). Utelämna för mallens.' },
            preheader: { type: 'string', description: 'Förhandsrad som visas efter ämnesraden i inkorgen.' },
            blocks: { type: 'array', items: BLOCK_SCHEMA, description: 'Hela innehållet i ordning (max 40 block). Utelämna för mallens innehåll.' },
            event_id: { type: 'string', description: 'Eventet utskicket gäller.' },
            event_group: {
              type: 'string',
              enum: [...EMAIL_EVENT_GROUPS],
              description:
                'Eventets deltagarlista som mottagare: ' +
                EMAIL_EVENT_GROUPS.map((g) => `${g} = ${EMAIL_EVENT_GROUP_LABELS[g]}`).join('; ') +
                '. Kräver event_id. Påminnelse ⇒ unanswered, "vi ses snart" ⇒ confirmed, tack ⇒ attended.'
            },
            survey_id: { type: 'string', description: 'Enkät under Utvärdering som {{utvärdering.länk}} ska peka på (mallarna thank_you och survey_invite). Enkäten måste vara publicerad innan utskicket kan skickas — det gör användaren med knappen Publicera.' },
            content_item_ids: CONTENT_ITEM_IDS_PROP,
            ...RECIPIENT_PROPS
          },
          required: ['template', 'title']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'read_campaign',
        description:
          'Läser utskick under Marknadsverktyget → Kampanjer. Utan `campaign_id`: de senaste utskicken (utkast, ' +
          'schemalagda, skickade) med id, status och resultat. Med `campaign_id`: ämnesrad, innehållet block för block ' +
          '(numrerat med position), kopplat event, mottagarurvalet som ANTAL och — för skickade — leverans och klick. ' +
          'Anropa alltid detta före edit_campaign.',
        parameters: {
          type: 'object',
          properties: { campaign_id: { type: 'string' } }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'edit_campaign',
        description:
          'Ändrar ett UTKAST till utskick: ämnesrad, förhandsrad, enskilda block (`operations`), utseende, kopplat ' +
          'event och mottagare (avsändare, kategori och rättslig grund ändrar användaren själv). Läs utskicket med read_campaign först — `position` i operationerna är blockets nummer ' +
          'där. Ändra bara det användaren bett om; övriga block lämnas orörda. Du kan lägga till mottagare men aldrig ' +
          'ta bort dem eller skicka — det gör användaren i panelen. Ett schemalagt eller skickat utskick kan inte ändras.',
        parameters: {
          type: 'object',
          properties: {
            campaign_id: { type: 'string' },
            title: { type: 'string' },
            subject: { type: 'string' },
            preheader: { type: 'string' },
            accent: { type: 'string', enum: [...EMAIL_ACCENTS], description: 'Accentfärg.' },
            layout: { type: 'string', enum: [...EMAIL_LAYOUTS], description: 'card = kort med logotyp, plain = personligt mejl.' },
            operations: {
              type: 'array',
              description:
                'Ändringar av innehållet, i ordning. replace = byt blocket på `position`; insert = nytt block på ' +
                '`position`; append = nytt block sist; remove = ta bort blocket på `position`; move = flytta från ' +
                '`position` till `to`; replace_all = byt hela innehållet mot `blocks`.',
              items: {
                type: 'object',
                properties: {
                  op: { type: 'string', enum: ['replace', 'insert', 'append', 'remove', 'move', 'replace_all'] },
                  position: { type: 'integer' },
                  to: { type: 'integer' },
                  block: BLOCK_SCHEMA,
                  blocks: { type: 'array', items: BLOCK_SCHEMA }
                },
                required: ['op']
              }
            },
            event_id: { type: 'string', description: 'Koppla utskicket till ett event.' },
            event_group: { type: 'string', enum: [...EMAIL_EVENT_GROUPS, 'none'], description: 'Eventets deltagarlista som mottagargrupp ("none" tar bort gruppen).' },
            survey_id: { type: 'string' },
            content_item_ids: CONTENT_ITEM_IDS_PROP,
            ...RECIPIENT_PROPS
          },
          required: ['campaign_id']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'read_content_items',
        description:
          'Läser NYHETSBREVSINKORGEN (Kommunikation → Nyhetsbrev): tips från kollegor, bolag och den publika tipssidan ' +
          'samt poster kommunikatören plockat ur plattformen (event, bolagsnytt). Varje post har content_item_id, ' +
          'rubrik, text, länk och status: new = i inkorgen, picked = VALD till nästa nummer, used = redan använd, ' +
          'dismissed = avfärdad. "Skriv nästa nyhetsbrev" / "de valda posterna" ⇒ läs status=picked, skriv en notis per ' +
          'post och skapa utkastet med create_campaign (template=newsletter) med content_item_ids. Vem som tipsat visas ' +
          'med namn, aldrig e-post. Du kan inte välja eller avfärda poster — det gör människan i inkorgen.',
        parameters: {
          type: 'object',
          properties: {
            status: { type: 'string', enum: [...CONTENT_ITEM_STATUSES], description: 'Utelämnad = new och picked.' },
            kind: { type: 'string', enum: [...CONTENT_ITEM_KINDS] }
          }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'read_event',
        description:
          'Läser ett event under Marknadsverktyget → Events med läget för inbjudningar och anmälningar: hur många som ' +
          'är inbjudna, har öppnat, tackat ja, tackat nej, inte svarat, står på väntelista och närvarat, samt platser ' +
          'kvar. Bara ANTAL — aldrig vilka personerna är. Slå upp eventets id med search_records på incubator_events.',
        parameters: {
          type: 'object',
          properties: { event_id: { type: 'string' } },
          required: ['event_id']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'update_event',
        description:
          'Ändrar ett befintligt event: namn, typ, start- och sluttid, plats, beskrivning och svarssidans ' +
          'inställningar (maxantal, väntelista, medföljande, kost, egen fråga). Du kan INTE ställa in eller avsluta ' +
          'ett event, slå på automatiska påminnelser eller ändra deltagarlistan — det gör en människa på eventsidan. ' +
          'Ett inställt eller genomfört event, och tiden på ett event med en väntande automatisk påminnelse, ändras ' +
          'också av en människa. Redan inbjudna får inget automatiskt besked om en ändrad tid — säg det.',
        parameters: {
          type: 'object',
          properties: {
            event_id: { type: 'string' },
            name: { type: 'string' },
            type: { type: 'string', enum: [...EVENT_TYPES] },
            starts_at: { type: 'string', description: 'Svensk tid, t.ex. "2026-12-12 08:00".' },
            ends_at: { type: 'string', description: 'Svensk tid. Tom sträng tar bort sluttiden.' },
            location: { type: 'string' },
            description: { type: 'string' },
            capacity: { type: 'integer', description: 'Maxantal platser inkl. medföljande (0 = obegränsat).' },
            waitlist: { type: 'boolean', description: 'Erbjud väntelista när det är fullt.' },
            plus_ones_max: { type: 'integer', description: 'Max antal medföljande per svar (0 = frågan ställs inte).' },
            ask_diet: { type: 'boolean', description: 'Fråga om kost/allergi.' },
            custom_question: { type: 'string', description: 'Egen fråga till gästen (tom = ingen).' }
          },
          required: ['event_id']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'read_survey',
        description:
          'Läser en enkät under Marknadsverktyget → Utvärdering: texter, frågorna (numrerade, med id), om den är ' +
          'publicerad och hur många svar den fått. Anropa alltid detta före update_survey. Svaren själva läser du inte.',
        parameters: {
          type: 'object',
          properties: { survey_id: { type: 'string' } },
          required: ['survey_id']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'update_survey',
        description:
          'Ändrar en OPUBLICERAD enkät (en publicerad eller schemalagd ändras av en människa i byggaren): namn, rubrik, ingress, tacktext och frågorna. `questions` är HELA den nya ' +
          'frågelistan i ordning — ta med frågornas `id` från read_survey för de frågor som ska vara kvar (svaren ' +
          'lagras under id:t), och utelämna id för nya frågor. Du kan inte publicera, avpublicera eller skicka ut ' +
          'enkäten — det gör en människa i byggaren.',
        parameters: {
          type: 'object',
          properties: {
            survey_id: { type: 'string' },
            name: { type: 'string' },
            description: { type: 'string' },
            welcome_title: { type: 'string' },
            welcome_body: { type: 'string' },
            thank_you_message: { type: 'string' },
            questions: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string', description: 'Frågans id från read_survey (utelämna för en ny fråga).' },
                  type: { type: 'string', enum: ['rating', 'nps', 'scale', 'matrix', 'yes_no', 'choice', 'multi_choice', 'short_text', 'long_text', 'section'] },
                  prompt: { type: 'string' },
                  help: { type: 'string' },
                  required: { type: 'boolean' },
                  choices: { type: 'array', items: { type: 'string' } },
                  rows: { type: 'array', description: 'matrix: påståendena. Behåll radernas id från read_survey ({ id, label }) så att inkomna svar följer med.', items: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' } }, required: ['label'] } },
                  scale_max: { type: 'number', description: 'scale/matrix: 4, 5, 6, 7 eller 10.' },
                  low_label: { type: 'string' },
                  high_label: { type: 'string' },
                  show_if: { type: 'object', description: 'Visa bara när en tidigare yes_no/choice/multi_choice-fråga har något av svaren.', properties: { question: { type: 'string' }, values: { type: 'array', items: { type: 'string' } } }, required: ['question', 'values'] }
                },
                required: ['type', 'prompt']
              }
            }
          },
          required: ['survey_id']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'update_lead',
        description:
          'Uppdaterar uppföljningen av ett lead under Marknadsverktyget → Leads: flyttar det mellan arbetsstegen ' +
          `(${AGENT_LEAD_STATUSES.join(', ')}) och/eller lägger till en daterad anteckning. Att anta eller avböja ett ` +
          'lead — och att ändra status på ett som redan är antaget eller avböjt — är beslut som en människa tar på leadets sida. Slå upp leadet med search_records på compass_leads. ' +
          'Skriv aldrig personnummer eller känsliga uppgifter i anteckningen.',
        parameters: {
          type: 'object',
          properties: {
            lead_id: { type: 'string' },
            status: { type: 'string', enum: [...AGENT_LEAD_STATUSES] },
            note: { type: 'string', description: 'Anteckning som läggs till (max 1500 tecken).' }
          },
          required: ['lead_id']
        }
      }
    }
  ];
}

/** PII-fri stegetikett (§ 17.8) — null för verktyg som inte hör hit. */
export function marketingToolLabel(name: string, args: Record<string, unknown>): string | null {
  switch (name) {
    case 'create_campaign':
      return 'Skapar utkast till utskick';
    case 'read_campaign':
      return args.campaign_id ? 'Läser utskicket' : 'Listar utskicken';
    case 'edit_campaign':
      return 'Ändrar utskicket';
    case 'read_event':
      return 'Läser eventets läge';
    case 'read_content_items':
      return 'Läser nyhetsbrevsinkorgen';
    case 'update_event':
      return 'Uppdaterar eventet';
    case 'read_survey':
      return 'Läser enkäten';
    case 'update_survey':
      return 'Ändrar enkäten';
    case 'update_lead':
      return 'Uppdaterar leadet';
    default:
      return null;
  }
}

function str(args: Record<string, unknown>, key: string): string | undefined {
  return typeof args[key] === 'string' ? (args[key] as string) : undefined;
}

function agent(ctx: ToolDispatchContext): Actor | null {
  return ctx.actor && ctx.actor.kind === 'agent' ? ctx.actor : null;
}

const NOT_AGENT: ToolResult = { ok: false, error: 'Skrivverktyg får bara köras från en agent-kontext.' };
// Läsverktygen hör till den interaktiva chatten (inloggad personal, RLS) —
// aldrig autonoma körningar, som går med superuser.
const NOT_INTERACTIVE: ToolResult = { ok: false, error: 'Verktyget finns bara i den interaktiva chatten.' };

function campaignForModel(c: CampaignRow, eventName: string | null): Record<string, unknown> {
  const audience = summarizeEmailAudience(c.audience);
  const sent = c.status === 'sent' || c.status === 'sending';
  const rates = sent
    ? emailCampaignRates(c)
    : null;
  return {
    campaign_id: c.id,
    title: c.title,
    status: c.status,
    status_label: EMAIL_CAMPAIGN_STATUS_LABELS[c.status],
    is_template: c.is_template,
    editable_by_you: c.status === 'draft',
    subject: c.subject,
    preheader: c.preheader,
    category: c.category,
    consent_mode: c.consent_mode,
    sender_name: c.sender_name,
    design: { accent: c.design.accent, layout: c.design.layout },
    event: c.event ? { event_id: c.event, name: eventName ?? undefined } : null,
    survey_id: c.survey ?? null,
    needs_event: blocksNeedEvent(c.blocks),
    blocks: emailBlocksForModel(c.blocks),
    recipients: {
      ...audience,
      event_group_label: audience.event_group ? EMAIL_EVENT_GROUP_LABELS[audience.event_group] : undefined,
      note: 'Bara antal — vilka mottagarna är och vilka som går att nå ser användaren under "Kontrollera mottagarna" i panelen.'
    },
    ...(c.send_at ? { scheduled_for: formatStockholmDateTime(c.send_at) } : {}),
    ...(c.sent_at ? { sent_at: formatStockholmDateTime(c.sent_at) } : {}),
    ...(rates
      ? {
          result: {
            recipients: c.recipients_count,
            sent: c.sent_count,
            failed: c.failed_count,
            skipped: c.suppressed_count,
            bounced: c.bounced_count,
            complained: c.complained_count,
            unsubscribed: c.unsubscribed_count,
            clicked: c.clicked_count,
            click_rate: formatRate(rates.clickRate),
            bounce_rate: formatRate(rates.bounceRate),
            note: 'Öppningar mäts inte (ingen spårningspixel).'
          }
        }
      : {}),
    ...(c.last_error ? { last_error: c.last_error } : {}),
    path: `/inflode/kampanjer/${c.id}`
  };
}

async function eventName(ctx: ToolDispatchContext, actor: Actor, eventId: string | null): Promise<string | null> {
  if (!eventId) return null;
  try {
    const ev = await getRecordInTenant<{ id: string; tenant?: string; name?: string }>(ctx.pb, actor, 'incubator_events', eventId, 'id,tenant,name');
    return ev?.name ?? null;
  } catch {
    return null;
  }
}

async function recipientKeys(
  ctx: ToolDispatchContext,
  actor: Actor,
  args: Record<string, unknown>
): Promise<{ ok: true; keys: string[]; summary?: Record<string, unknown> } | { ok: false; error: string }> {
  const contactIds = cleanRecordIds(args.contact_ids);
  const startupIds = cleanRecordIds(args.startup_ids);
  const groupIds = cleanRecordIds(args.contact_group_ids, 20);
  const includeStaff = args.include_staff === true;
  if (!contactIds.length && !startupIds.length && !groupIds.length && !includeStaff) return { ok: true, keys: [] };
  const res = await resolveCampaignRecipientKeys(ctx.pb, actor, { contactIds, startupIds, groupIds, includeStaff });
  if (!res.ok) return { ok: false, error: res.error };
  if (res.value.keys.length === 0) {
    return { ok: false, error: 'Ingen av de angivna mottagarna finns i organisationen. Slå upp id:n med search_records och försök igen.' };
  }
  return {
    ok: true,
    keys: res.value.keys,
    summary: {
      contacts_added: res.value.contacts,
      startups_added: res.value.startups,
      ...(res.value.staff ? { staff_added: res.value.staff } : {}),
      ...(res.value.groups.length ? { groups_added: res.value.groups } : {}),
      ...(res.value.notFound ? { not_found: res.value.notFound, not_found_note: 'Dessa id:n fanns inte i organisationen och lades inte till.' } : {})
    }
  };
}

/** Kopplar valda poster ur nyhetsbrevsinkorgen (§ 74) till utskicket — tom karta när inga angetts. */
async function attachContentItems(ctx: ToolDispatchContext, actor: Actor, campaignId: string, raw: unknown): Promise<Record<string, unknown>> {
  const ids = cleanRecordIds(raw, 40);
  if (ids.length === 0) return {};
  const res = await attachContentItemsToCampaign(ctx.pb, actor, campaignId, ids);
  if (!res.ok) return { content_items_error: res.error };
  return {
    content_items_attached: res.value.attached,
    ...(res.value.skipped.length ? { content_items_skipped: res.value.skipped, content_items_note: 'Dessa poster finns inte, hör till en annan organisation eller är redan använda.' } : {})
  };
}

async function runReadContentItems(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<ToolResult> {
  const actor = agent(ctx);
  if (!actor) return NOT_INTERACTIVE;
  const status = isContentItemStatus(args.status) ? [args.status] : (['new', 'picked'] as const);
  const kind = isContentItemKind(args.kind) ? args.kind : null;
  const list = await listContentItems(ctx.pb, actor.tenant, { statuses: status, limit: 200 });
  if (list.error) return { ok: false, error: list.error };
  const items = list.items.filter((it) => !kind || it.kind === kind);
  return {
    ok: true,
    data: {
      count: items.length,
      status_filter: status,
      items: items.map(contentItemForModel),
      inbox_path: '/kommunikation/nyhetsbrev',
      note:
        items.length === 0
          ? 'Inga poster med den statusen. Människan väljer poster i inkorgen (Kommunikation → Nyhetsbrev); du kan inte välja åt henne.'
          : 'Skriv en notis per post. Koppla posterna till utskicket med content_item_ids i create_campaign så att de märks använda när numret skickats.'
    }
  };
}

const HUMAN_SENDS =
  'Utkastet är öppet bredvid chatten. Användaren granskar mejlet, kontrollerar mottagarna och klickar själv på Skicka ' +
  'eller Schemalägg — du kan inte skicka. Säg det, och påstå aldrig att något är skickat.';

async function runCreateCampaign(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<ToolResult> {
  const actor = agent(ctx);
  if (!actor) return NOT_AGENT;
  const template = emailTemplateByKey(args.template);
  if (!template) return { ok: false, error: `Okänd mall. Giltiga: ${TEMPLATE_KEYS.join(', ')}.` };
  const eventId = str(args, 'event_id')?.trim() || '';
  if (template.needsEvent && !eventId) {
    return {
      ok: false,
      error: `Mallen "${template.name}" kräver ett event. Slå upp eventet med search_records på incubator_events (eller skapa det med create_event) och ange event_id.`
    };
  }

  let blocks: EmailBlock[] | undefined;
  if (args.blocks !== undefined) {
    const built = applyEmailBlockOps(instantiateEmailTemplate(template), [{ op: 'replace_all', blocks: args.blocks }]);
    if (!built.ok) return { ok: false, error: built.error };
    blocks = built.blocks;
    // Mallens bärande block (tid/plats ur eventet, svarsknappar, biljett) får
    // inte försvinna när texterna skrivs om — då vore inbjudan obesvarbar.
    const have = new Set(blocks.map((b) => b.type));
    const missing = (['event_details', 'rsvp', 'ticket'] as const).filter((t) => template.blocks.some((b) => b.type === t) && !have.has(t));
    if (missing.length) {
      return {
        ok: false,
        error: `Mallen "${template.name}" bygger på ${missing.map((m) => `{ "type": "${m}" }`).join(' och ')} — ta med ${missing.length === 1 ? 'det blocket' : 'de blocken'} i blocks (utan fält), eller utelämna blocks och ändra texterna med edit_campaign.`
      };
    }
  }
  const recipients = await recipientKeys(ctx, actor, args);
  if (!recipients.ok) return { ok: false, error: recipients.error };

  const res = await createEmailCampaign(ctx.pb, actor, {
    templateKey: template.key,
    title: str(args, 'title'),
    eventId: eventId || undefined,
    surveyId: str(args, 'survey_id')?.trim() || undefined,
    eventGroup: str(args, 'event_group') || undefined,
    content: {
      ...(str(args, 'subject')?.trim() ? { subject: str(args, 'subject') } : {}),
      ...(str(args, 'preheader')?.trim() ? { preheader: str(args, 'preheader') } : {}),
      ...(blocks ? { blocks } : {})
    },
    audienceKeys: recipients.keys
  });
  if (!res.ok) return { ok: false, error: res.error };
  const attached = await attachContentItems(ctx, actor, res.value.id, args.content_item_ids);
  const campaign = await getCampaign(ctx.pb, actor.tenant, res.value.id);
  return {
    ok: true,
    data: {
      campaign_id: res.value.id,
      title: res.value.title,
      template: template.key,
      status: 'draft',
      sent: false,
      path: res.value.path,
      ...(campaign ? { subject: campaign.subject, block_count: campaign.blocks.length, recipients: summarizeEmailAudience(campaign.audience) } : {}),
      ...(recipients.summary ?? {}),
      ...attached,
      ...(res.value.warning ? { warning: res.value.warning } : {}),
      next_step: HUMAN_SENDS,
      logged_in: 'agent_actions'
    }
  };
}

async function runReadCampaign(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<ToolResult> {
  const actor = agent(ctx);
  if (!actor) return NOT_INTERACTIVE;
  const id = str(args, 'campaign_id')?.trim() || '';
  if (!id) {
    const list = await listCampaigns(ctx.pb, ctx.tenantId);
    if (list.error) return { ok: false, error: list.error };
    if (list.missing) return { ok: false, error: 'Kampanjer är inte tillgängliga i den här miljön (kollektionen saknas).' };
    const rows = list.campaigns.slice(0, 20).map((c) => ({
      campaign_id: c.id,
      title: c.title,
      subject: c.subject,
      status: c.status,
      status_label: EMAIL_CAMPAIGN_STATUS_LABELS[c.status],
      category: c.category,
      event_id: c.event ?? undefined,
      ...(c.sent_at ? { sent_at: formatStockholmDateTime(c.sent_at), recipients: c.recipients_count, sent: c.sent_count, clicked: c.clicked_count } : {}),
      ...(c.send_at && c.status === 'scheduled' ? { scheduled_for: formatStockholmDateTime(c.send_at) } : {}),
      updated: c.updated
    }));
    return {
      ok: true,
      data: {
        campaigns: rows,
        total: list.campaigns.length,
        ...(list.campaigns.length > rows.length ? { note: `Visar de ${rows.length} senast ändrade av ${list.campaigns.length}.` } : {}),
        own_templates: list.templates.slice(0, 10).map((t) => ({ campaign_id: t.id, title: t.title }))
      }
    };
  }
  if (!ID_RE.test(id)) return { ok: false, error: 'Ogiltigt campaign_id.' };
  const campaign = await getCampaign(ctx.pb, ctx.tenantId, id);
  if (!campaign) return { ok: false, error: 'Utskicket hittades inte. Lista utskicken med read_campaign utan id.' };
  return { ok: true, data: campaignForModel(campaign, await eventName(ctx, actor, campaign.event)) };
}

async function runEditCampaign(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<ToolResult> {
  const actor = agent(ctx);
  if (!actor) return NOT_AGENT;
  const id = str(args, 'campaign_id')?.trim() || '';
  if (!ID_RE.test(id)) return { ok: false, error: 'Ogiltigt campaign_id.' };
  const current = await getCampaign(ctx.pb, actor.tenant, id);
  if (!current) return { ok: false, error: 'Utskicket hittades inte. Lista utskicken med read_campaign utan id.' };

  const patch: CampaignDraftPatch = {};
  const changes: string[] = [];
  for (const [arg, field, label] of [
    ['title', 'title', 'namnet'],
    ['subject', 'subject', 'ämnesraden'],
    ['preheader', 'preheader', 'förhandsraden']
  ] as const) {
    const v = str(args, arg);
    if (v !== undefined) {
      (patch as Record<string, unknown>)[field] = v;
      changes.push(`${label} ändrades`);
    }
  }
  // Kategori och rättslig grund styr VEM som får mejlet (avregistreringar per
  // kategori, samtyckeskravet) — de ändras bara av en människa i panelen.
  if (args.category !== undefined || args.consent_mode !== undefined) {
    return { ok: false, error: 'Kategori och rättslig grund ändras av användaren i panelen (de styr vilka som får mejlet) — inte från chatten.' };
  }
  // Avsändaren är en person — vem mejlet kommer från väljer användaren själv.
  if (args.sender_name !== undefined) {
    return { ok: false, error: 'Avsändaren väljer användaren själv i panelen.' };
  }
  const design: Record<string, unknown> = {};
  const accent = str(args, 'accent');
  if (accent !== undefined) {
    if (!(EMAIL_ACCENTS as readonly string[]).includes(accent)) return { ok: false, error: `Okänd accentfärg. Giltiga: ${EMAIL_ACCENTS.join(', ')}.` };
    design.accent = accent;
    changes.push('accentfärgen ändrades');
  }
  const layout = str(args, 'layout');
  if (layout !== undefined) {
    if (!(EMAIL_LAYOUTS as readonly string[]).includes(layout)) return { ok: false, error: `Okänd layout. Giltiga: ${EMAIL_LAYOUTS.join(', ')}.` };
    design.layout = layout;
    changes.push('layouten ändrades');
  }
  if (Object.keys(design).length) patch.design = design;

  if (args.operations !== undefined) {
    const next = applyEmailBlockOps(current.blocks, args.operations);
    if (!next.ok) return { ok: false, error: next.error };
    patch.blocks = next.blocks;
    changes.push(...next.changes);
  }
  const eventId = str(args, 'event_id');
  if (eventId !== undefined) {
    patch.eventId = eventId.trim() || null;
    changes.push(patch.eventId ? 'eventet kopplades' : 'eventet kopplades bort');
  }
  const surveyId = str(args, 'survey_id');
  if (surveyId !== undefined) {
    patch.surveyId = surveyId.trim() || null;
    changes.push(patch.surveyId ? 'utvärderingen kopplades' : 'utvärderingen kopplades bort');
  }
  const group = str(args, 'event_group');
  if (group !== undefined) {
    patch.eventGroup = group === 'none' || !group ? null : group;
    changes.push(patch.eventGroup ? 'mottagargruppen sattes' : 'mottagargruppen togs bort');
  }
  const recipients = await recipientKeys(ctx, actor, args);
  if (!recipients.ok) return { ok: false, error: recipients.error };
  if (recipients.keys.length) {
    patch.addAudienceKeys = recipients.keys;
    changes.push('mottagare lades till');
  }
  const wantsItems = cleanRecordIds(args.content_item_ids, 40).length > 0;
  if (changes.length === 0 && !wantsItems) return { ok: false, error: 'Inget att ändra angavs.' };

  const res = await patchEmailCampaignDraft(ctx.pb, actor, id, patch);
  if (!res.ok) return { ok: false, error: res.error };
  const attached = wantsItems ? await attachContentItems(ctx, actor, id, args.content_item_ids) : {};
  if (attached.content_items_attached) changes.push(`kopplade ${attached.content_items_attached} poster ur nyhetsbrevsinkorgen`);
  const c = res.value.campaign;
  return {
    ok: true,
    data: {
      campaign_id: c.id,
      title: c.title,
      status: c.status,
      sent: false,
      changes,
      subject: c.subject,
      block_count: c.blocks.length,
      recipients: summarizeEmailAudience(c.audience),
      ...(recipients.summary ?? {}),
      ...attached,
      path: res.value.path,
      ...(res.value.warning ? { warning: res.value.warning } : {}),
      next_step: HUMAN_SENDS,
      logged_in: 'agent_actions'
    }
  };
}

interface EventRow {
  id: string;
  tenant?: string;
  name?: string;
  type?: string;
  status?: string;
  starts_at?: string;
  ends_at?: string;
  location?: string;
  description?: string;
  rsvp_settings?: unknown;
}

async function runReadEvent(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<ToolResult> {
  const actor = agent(ctx);
  if (!actor) return NOT_INTERACTIVE;
  const id = str(args, 'event_id')?.trim() || '';
  if (!ID_RE.test(id)) return { ok: false, error: 'Ogiltigt event_id. Slå upp eventet med search_records på incubator_events.' };
  // Tenant-verifierad läsning (reserv vid PB:s tysta regel-nekande, § 21.3).
  const ev = await getRecordInTenant<EventRow>(
    ctx.pb,
    actor,
    'incubator_events',
    id,
    'id,tenant,name,type,status,starts_at,ends_at,location,description,rsvp_settings,completed_at,reminder_unanswered_sent_at,reminder_confirmed_sent_at,owner'
  );
  if (!ev) return { ok: false, error: 'Eventet hittades inte.' };

  // Eventchecklistan (§ 73): kommunikationsstegen med läge — läses bara
  // (ingen synk från chatten; stegen skapas när eventsidan öppnas).
  let checklist: Array<{ step: string; state: string; due: string; action: string; auto?: string }> = [];
  let checklistNote: string | undefined;
  try {
    const view = await loadEventChecklist(ctx.pb, actor, ev as unknown as EventChecklistEventRow, { sync: false });
    checklist = view.steps.map((st) => ({ step: st.ruleName, state: st.state, due: st.dueDate, action: st.action, ...(st.autoNote ? { auto: st.autoNote } : {}) }));
    checklistNote = view.error ?? (view.rulesMissing ? 'Organisationen har inga eventrutiner — stegen sätts under Events → Rutiner.' : undefined);
  } catch {
    checklistNote = 'Checklistan kunde inte läsas.';
  }

  // Bara steg och tidsstämplar läses ur deltagarlistan — aldrig namn/e-post.
  let rows: Array<{ stage?: string; invite_sent_at?: string; invite_opened_at?: string; responded_at?: string; plus_ones?: number }> = [];
  let listError: string | undefined;
  try {
    rows = await ctx.pb.collection('event_signups').getFullList({
      filter: ctx.pb.filter('tenant = {:t} && event = {:e}', { t: ctx.tenantId, e: ev.id }),
      fields: 'id,stage,invite_sent_at,invite_opened_at,responded_at,plus_ones',
      batch: 500
    });
  } catch {
    listError = 'Deltagarlistan kunde inte läsas — antalen nedan saknas.';
  }
  const invited = rows.filter((r) => r.invite_sent_at || r.stage === 'invited' || r.stage === 'declined');
  const tally = tallyInvites(invited);
  const rsvp = normalizeEventRsvpSettings(ev.rsvp_settings);
  const taken = eventSeatsTaken(rows);
  const startsIso = ev.starts_at ? ev.starts_at.replace(' ', 'T') : '';
  return {
    ok: true,
    data: {
      event_id: ev.id,
      name: ev.name ?? '',
      type: ev.type ?? 'other',
      status: ev.status ?? 'planned',
      phase: startsIso ? eventPhase({ status: ev.status ?? 'planned', starts_at: startsIso, ends_at: ev.ends_at ? ev.ends_at.replace(' ', 'T') : null }, new Date()) : undefined,
      starts_at: ev.starts_at ? formatStockholmDateTime(ev.starts_at) : '',
      ends_at: ev.ends_at ? formatStockholmDateTime(ev.ends_at) : '',
      location: ev.location ?? '',
      description: (ev.description ?? '').slice(0, 1500),
      response_settings: {
        capacity: rsvp.capacity,
        waitlist: rsvp.waitlist,
        plus_ones_max: rsvp.plus_ones_max,
        ask_diet: rsvp.ask_diet,
        custom_question: rsvp.custom_question,
        reminder_unanswered_days_before: rsvp.remind_unanswered_days,
        reminder_confirmed_days_before: rsvp.remind_confirmed_days
      },
      ...(listError
        ? { warning: listError }
        : {
            invitations: {
              invited: tally.invited,
              mail_sent: tally.sent,
              opened: tally.opened,
              coming: tally.coming,
              declined: tally.declined,
              not_answered: tally.unanswered,
              not_yet_sent: tally.unsent
            },
            participants: {
              seats_taken: taken,
              seats_left: eventSeatsLeft(rsvp, taken),
              waitlist: rows.filter((r) => r.stage === 'waitlist').length,
              attended: rows.filter((r) => ['attended', 'meeting', 'application', 'admitted'].includes(String(r.stage))).length
            },
            note: 'Bara antal. Vilka som svarat ser användaren på eventsidan.'
          }),
      checklist,
      ...(checklistNote ? { checklist_note: checklistNote } : {}),
      path: `/inflode/events/${ev.id}`
    }
  };
}

async function runUpdateEvent(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<ToolResult> {
  const actor = agent(ctx);
  if (!actor) return NOT_AGENT;
  const rsvp: Record<string, unknown> = {};
  for (const key of ['capacity', 'plus_ones_max'] as const) {
    if (args[key] !== undefined && args[key] !== null && args[key] !== '') {
      const n = Number(args[key]);
      if (!Number.isInteger(n) || n < 0) return { ok: false, error: `${key} måste vara ett heltal ≥ 0.` };
      rsvp[key] = n;
    }
  }
  for (const key of ['waitlist', 'ask_diet'] as const) {
    if (typeof args[key] === 'boolean') rsvp[key] = args[key];
  }
  if (typeof args.custom_question === 'string') rsvp.custom_question = args.custom_question;

  const res = await updateEvent(ctx.pb, actor, str(args, 'event_id')?.trim() || '', {
    name: str(args, 'name'),
    type: str(args, 'type'),
    startsAt: str(args, 'starts_at'),
    endsAt: str(args, 'ends_at'),
    location: str(args, 'location'),
    description: str(args, 'description'),
    rsvp: Object.keys(rsvp).length ? rsvp : undefined
  });
  if (!res.ok) return { ok: false, error: res.error };
  return {
    ok: true,
    data: {
      event_id: res.value.eventId,
      name: res.value.name,
      starts_at: res.value.startsAt ? formatStockholmDateTime(res.value.startsAt) : '',
      changed: res.value.changed,
      path: res.value.eventPath,
      note: 'Redan inbjudna får inget automatiskt besked om ändringen — föreslå ett utskick om tid eller plats ändrats.',
      logged_in: 'agent_actions'
    }
  };
}

async function runReadSurvey(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<ToolResult> {
  const actor = agent(ctx);
  if (!actor) return NOT_INTERACTIVE;
  const id = str(args, 'survey_id')?.trim() || '';
  if (!ID_RE.test(id)) return { ok: false, error: 'Ogiltigt survey_id. Slå upp enkäten med query_collection på surveys.' };
  const survey = await getSurvey(ctx.pb, ctx.tenantId, id);
  if (!survey) return { ok: false, error: 'Enkäten hittades inte.' };
  // En intern enkät till personalen (§ 72) läses bara av ledningen.
  if (!canManageSurveyAudience(actor.roles, survey.audience)) {
    return { ok: false, error: 'Det här är en intern enkät till personalen — den läses och ändras bara av ledningen.' };
  }
  let responses: number | null = null;
  try {
    const page = await ctx.pb
      .collection('survey_responses')
      .getList(1, 1, { filter: ctx.pb.filter('tenant = {:t} && survey = {:s}', { t: ctx.tenantId, s: survey.id }), fields: 'id' });
    responses = page.totalItems;
  } catch {
    responses = null;
  }
  return {
    ok: true,
    data: {
      survey_id: survey.id,
      name: survey.name,
      kind: survey.kind,
      audience: survey.audience,
      is_template: survey.is_template,
      published: survey.is_active,
      description: survey.description,
      welcome_title: survey.welcome_title,
      welcome_body: survey.welcome_body,
      thank_you_message: survey.thank_you_message,
      questions: surveyQuestionsForModel(survey.questions),
      response_count: responses ?? undefined,
      ...(responses === null ? { response_count_note: 'Antalet svar kunde inte läsas.' } : {}),
      follows_up: survey.link_kind ? { kind: survey.link_kind, label: survey.link_label } : null,
      ...(survey.sent_at ? { sent_to_participants_at: formatStockholmDateTime(survey.sent_at), sent_count: survey.sent_count } : {}),
      path: `/inflode/utvardering/${survey.id}`
    }
  };
}

async function runUpdateSurvey(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<ToolResult> {
  const actor = agent(ctx);
  if (!actor) return NOT_AGENT;
  const res = await updateSurveyContent(ctx.pb, actor, str(args, 'survey_id')?.trim() || '', {
    name: str(args, 'name'),
    description: str(args, 'description'),
    welcomeTitle: str(args, 'welcome_title'),
    welcomeBody: str(args, 'welcome_body'),
    thankYouMessage: str(args, 'thank_you_message'),
    questions: args.questions
  });
  if (!res.ok) return { ok: false, error: res.error };
  return {
    ok: true,
    data: {
      survey_id: res.value.surveyId,
      name: res.value.name,
      changed: res.value.changed,
      question_count: res.value.questionCount,
      published: res.value.published,
      admin_path: res.value.adminPath,
      ...(res.value.removedQuestions
        ? {
            warning: `${res.value.removedQuestions} ${res.value.removedQuestions === 1 ? 'fråga' : 'frågor'} togs bort — svar som redan kommit in på dem visas inte längre i resultatet. Säg det till användaren.`
          }
        : {}),
      next_step: 'Enkäten är opublicerad. Användaren publicerar och skickar ut den själv i byggaren.',
      logged_in: 'agent_actions'
    }
  };
}

async function runUpdateLead(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<ToolResult> {
  const actor = agent(ctx);
  if (!actor) return NOT_AGENT;
  const res = await updateLeadFollowUp(ctx.pb, actor, str(args, 'lead_id')?.trim() || '', {
    status: str(args, 'status'),
    note: str(args, 'note')
  });
  if (!res.ok) return { ok: false, error: res.error };
  return {
    ok: true,
    data: {
      lead_id: res.value.leadId,
      status: res.value.status,
      status_label: res.value.statusLabel,
      note_added: res.value.noteAdded,
      path: res.value.path,
      logged_in: 'agent_actions'
    }
  };
}

/** Kör ett av marknadsverktygen — null när namnet inte hör hit. */
export function dispatchMarketingTool(name: string, args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<ToolResult> | null {
  switch (name) {
    case 'create_campaign':
      return runCreateCampaign(args, ctx);
    case 'read_campaign':
      return runReadCampaign(args, ctx);
    case 'edit_campaign':
      return runEditCampaign(args, ctx);
    case 'read_event':
      return runReadEvent(args, ctx);
    case 'read_content_items':
      return runReadContentItems(args, ctx);
    case 'update_event':
      return runUpdateEvent(args, ctx);
    case 'read_survey':
      return runReadSurvey(args, ctx);
    case 'update_survey':
      return runUpdateSurvey(args, ctx);
    case 'update_lead':
      return runUpdateLead(args, ctx);
    default:
      return null;
  }
}
