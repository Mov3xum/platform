import 'server-only';
import type PocketBase from 'pocketbase';
import { chromeLogoUrls } from '@/lib/documents/logos.server';
import { getSuperuserPb } from '@/lib/integrations/credentials';
import { getPublicPbUrl } from '@/lib/pb-url';
import {
  contactSectionForModule,
  normalizeCompassTranslations,
  parseCompassLocale,
  storedEnglishTexts,
  type CompassLocale,
  sortCompassQuestions,
  type ContactSectionConfig
} from '@platform/shared';
import { moduleWantsLead } from './lead-capture';
import type { CompassModule, CompassQuestion, NextModuleLink } from './types';

export type { NextModuleLink };

// Publik (oinloggad) resolvning av Startupkompass-moduler.
//
// Den publika sidan /m/<public_slug> och dess API-routar har ingen
// användarsession → vi läser/skriver via en SUPERUSER-klient (bypassar PB:s
// RLS). DÄRFÖR är tenant-scope kritiskt: vi resolvar EN modul på dess globalt
// unika public_slug, härleder tenant FRÅN modulen, och all efterföljande skrivning
// stämplas med just den tenanten — aldrig en tenant från request-bodyn.
// Filtervärden binds via pb.filter() (ingen rå interpolation).

/**
 * Den delmängd av modulen som får nå en ANONYM besökares webbläsare.
 *
 * `PublicModuleLayout`/`PublicModuleRunner` är (delvis) klientkomponenter —
 * allt som skickas som prop hamnar i RSC-payloaden/HTML:en. Hela
 * `compass_modules`-posten innehåller internt material som aldrig ska lämna
 * servern: `description` (intern beskrivning), `system_prompt`,
 * `notify_emails` (personalens e-post — PII), `model`, `create_lead`,
 * `next_module`/`linked_event`. Vitlistan här är därför säkerhetsgränsen —
 * lägg bara till fält som faktiskt renderas mot kund (GDPR § 5, § 23.7).
 */
export type PublicCompassModule = Pick<
  CompassModule,
  | 'id'
  | 'slug'
  | 'public_slug'
  | 'name'
  | 'flow_type'
  | 'purpose'
  | 'subject_kind'
  | 'anonymous'
  | 'layout'
  | 'theme_color'
  | 'hero_eyebrow'
  | 'welcome_title'
  | 'welcome_body'
  | 'start_page_title'
  | 'start_page_body'
  | 'hero_image'
  | 'hero_video'
  | 'consent_note'
  | 'intro_message'
  | 'chat_persona'
  | 'max_exchanges'
  | 'success_message'
  | 'redirect_url'
  | 'require_email'
  | 'require_phone'
  | 'require_organization'
> & {
  /**
   * Sparar modulen ett lead (steg 4-valet + inte enkät)? Styr om chattens
   * avslutssteg visas (§ 23.10). Bara en boolean — aldrig `create_lead`
   * eller andra interna fält.
   */
  collects_lead: boolean;
  /**
   * Avsnittet "Dina uppgifter" (§ 23.11) — normaliserad konfiguration
   * (lagrad eller legacy). Ren modulkonfiguration, ingen PII.
   */
  contact_section: ContactSectionConfig;
};

export function toPublicModule(m: CompassModule): PublicCompassModule {
  return {
    collects_lead: moduleWantsLead(m),
    contact_section: contactSectionForModule(m),
    id: m.id,
    slug: m.slug,
    public_slug: m.public_slug,
    name: m.name,
    flow_type: m.flow_type,
    purpose: m.purpose,
    subject_kind: m.subject_kind,
    anonymous: m.anonymous,
    layout: m.layout,
    theme_color: m.theme_color,
    hero_eyebrow: m.hero_eyebrow,
    welcome_title: m.welcome_title,
    welcome_body: m.welcome_body,
    start_page_title: m.start_page_title,
    start_page_body: m.start_page_body,
    hero_image: m.hero_image,
    hero_video: m.hero_video,
    consent_note: m.consent_note,
    intro_message: m.intro_message,
    chat_persona: m.chat_persona,
    max_exchanges: m.max_exchanges,
    success_message: m.success_message,
    redirect_url: m.redirect_url,
    require_email: m.require_email,
    require_phone: m.require_phone,
    require_organization: m.require_organization
  };
}

/**
 * Besökarens språk i de publika routarna (§ 23.13): `en` när klienten bett
 * om det — annars svenska. `texts` = modulens sparade engelska texter (null
 * på svenska). Routarna översätter aldrig själva: sidan /m/<slug> har redan
 * gjort det (`ensureEnglishTexts`) innan besökaren kan skicka något.
 */
export function visitorLocale(
  module: Pick<CompassModule, 'translations'>,
  rawLang: unknown
): { locale: CompassLocale; texts: Record<string, string> | null } {
  const locale = parseCompassLocale(rawLang);
  return { locale, texts: storedEnglishTexts(module.translations, locale) };
}

export interface ResolvedPublicModule {
  pb: PocketBase;
  module: CompassModule;
  /** Tenant härledd från modulen — använd för ALLA skrivningar. */
  tenant: string;
}

export async function resolvePublicModule(
  publicSlug: string
): Promise<ResolvedPublicModule | null> {
  const slug = (publicSlug || '').trim();
  if (!slug) return null;

  const su = await getSuperuserPb();
  if (!su.ok) {
    // Saknade superuser-credentials i miljön → degradera snällt (ingen krasch).
    console.error('[compass] public module fetch: superuser unavailable', su.reason);
    return null;
  }

  // Slå upp en AKTIV + PUBLIK modul. Vi matchar i första hand på den globalt
  // unika `public_slug` (CLAUDE.md § 23.2). Som defensiv fallback matchar vi
  // även på den interna `slug` — fortfarande begränsat till is_active +
  // public_url_enabled, och tenant härleds ALLTID FRÅN modulen (aldrig från
  // request-bodyn). Det gör flödet robust mot att en delad länk/klient skickar
  // den interna sluggen i stället för den publika (symptomet "Modul saknas
  // eller är inte publik." på resultatsteget trots att modulen är publicerad).
  const tryFilter = async (expr: string): Promise<CompassModule | null> => {
    try {
      return await su.pb
        .collection('compass_modules')
        .getFirstListItem<CompassModule>(su.pb.filter(expr, { s: slug }));
    } catch {
      return null;
    }
  };

  const mod =
    (await tryFilter('public_slug = {:s} && is_active = true && public_url_enabled = true')) ||
    (await tryFilter('slug = {:s} && is_active = true && public_url_enabled = true'));

  if (!mod) {
    console.error('[compass] public module not found for slug', slug);
    return null;
  }
  if (!mod.tenant) return null;
  return { pb: su.pb, module: mod, tenant: mod.tenant };
}

// Resolvar den kedjade nästa-modulens publika länk (migration 1700000124).
// Returnerar bara en länk om nästa-modulen finns i SAMMA tenant, är aktiv +
// publik och har en public_slug — annars null (ingen "fortsätt"-CTA visas).
// Körs med superuser-klienten (publik sida saknar session); tenant-likhet
// kontrolleras explicit så kedjan aldrig korsar tenant-gränsen.
export async function getNextModuleLink(
  pb: PocketBase,
  module: Pick<CompassModule, 'next_module' | 'tenant'>
): Promise<NextModuleLink | null> {
  const nextId = (module.next_module || '').trim();
  if (!nextId) return null;
  try {
    const next = await pb
      .collection('compass_modules')
      .getOne<CompassModule>(nextId);
    if (next.tenant !== module.tenant || !next.is_active || !next.public_url_enabled) {
      return null;
    }
    // resolvePublicModule matchar i andra hand på den interna sluggen, så en
    // aktiv + publik modul utan egen public_slug är ändå nåbar — kedjan ska
    // inte tyst brytas bara för att public_slug-fältet lämnats tomt.
    const slug = next.public_slug || next.slug;
    if (!slug) return null;
    // Engelsk knapptext när nästa modul redan översatts (§ 23.13) — annars
    // svenskan (översätts när besökaren kommer dit).
    const en = normalizeCompassTranslations(next.translations).en;
    const labelEn = en
      ? (next.welcome_title && en.texts['m.welcome_title']) || en.texts['m.name'] || undefined
      : undefined;
    return { slug, label: next.welcome_title || next.name, labelEn };
  } catch {
    return null;
  }
}

export interface PublicTenantBranding {
  logoLightUrl?: string;
  logoDarkUrl?: string;
  name?: string;
}

// Hämtar tenantens uppladdade logotyp (från /installningar) för den publika
// modulsidan. Logofälten serveras tokenlöst via PocketBase (samma mönster som
// auth.server.ts + compass-hero, CLAUDE.md § 18.2) → fungerar för en anonym
// besökare. Returnerar tomt objekt om tenant/logo saknas (text-wordmark visas).
export async function getPublicTenantBranding(
  pb: PocketBase,
  tenantId: string
): Promise<PublicTenantBranding> {
  if (!tenantId) return {};
  try {
    const tenant = await pb
      .collection('tenants')
      .getOne<{ id: string; name?: string; logo_light?: string; logo_dark?: string }>(tenantId);
    const base = getPublicPbUrl().replace(/\/$/, '');
    const fileUrl = (filename?: string) =>
      filename
        ? `${base}/api/files/tenants/${tenantId}/${encodeURIComponent(filename)}`
        : undefined;
    // Saknas en logotyp under Inställningar → Utseende används den som laddats
    // upp i Kommunikationsportalen (§ 66) — aldrig texten när en bild finns.
    const logos = await chromeLogoUrls(tenantId, { light: fileUrl(tenant.logo_light), dark: fileUrl(tenant.logo_dark) });
    return {
      name: tenant.name,
      logoLightUrl: logos.light,
      logoDarkUrl: logos.dark
    };
  } catch {
    return {};
  }
}

// Whitelist: kända frågenycklar → lead-fält. Inga övriga fält når lead-schemat
// (dataminimering, GDPR § 5). Delas av submit- och quiz-routarna.
const LEAD_FIELD_MAP: Record<
  string,
  'name' | 'email' | 'phone' | 'organization' | 'idea_summary' | 'idea_category'
> = {
  name: 'name',
  namn: 'name',
  email: 'email',
  epost: 'email',
  phone: 'phone',
  telefon: 'phone',
  organization: 'organization',
  bolag: 'organization',
  idea: 'idea_summary',
  idea_summary: 'idea_summary',
  category: 'idea_category',
  kategori: 'idea_category'
};

export function mapAnswersToLead(
  answers: Record<string, string | string[]>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(answers || {})) {
    const field = LEAD_FIELD_MAP[key];
    if (!field) continue;
    const value = Array.isArray(raw) ? raw.join(', ') : raw;
    if (typeof value === 'string' && value.trim().length > 0) {
      out[field] = value.trim().slice(0, field === 'idea_summary' ? 4000 : 200);
    }
  }
  return out;
}

interface AttrLike {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_term?: string;
  utm_content?: string;
  referrer_url?: string;
}

export function pickAttribution(attr: AttrLike | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!attr) return out;
  const take = (v: unknown, max: number): string | undefined => {
    if (typeof v !== 'string') return undefined;
    const t = v.trim();
    return t ? t.slice(0, max) : undefined;
  };
  const map: [keyof AttrLike, number][] = [
    ['utm_source', 100],
    ['utm_medium', 100],
    ['utm_campaign', 100],
    ['utm_term', 100],
    ['utm_content', 200],
    ['referrer_url', 500]
  ];
  for (const [k, max] of map) {
    const v = take(attr[k], max);
    if (v) out[k] = v;
  }
  return out;
}

export async function getPublicModuleQuestions(
  pb: PocketBase,
  moduleId: string
): Promise<CompassQuestion[]> {
  try {
    const res = await pb.collection('compass_questions').getFullList<CompassQuestion>({
      filter: pb.filter('module = {:m}', { m: moduleId }),
      sort: 'sort_order',
      batch: 200
    });
    // Samma deterministiska tiebreak som modul-admin (store.ts) — besökaren
    // och redaktören ska se exakt samma ordning.
    return sortCompassQuestions(res);
  } catch {
    return [];
  }
}

export function buildModuleChatSystemPrompt(
  module: Pick<CompassModule, 'name' | 'chat_persona' | 'system_prompt'>,
  questions: CompassQuestion[]
): string | undefined {
  const segments: string[] = [];

  // Namnet sätts av `intakeReply` (identitetsblocket, först i prompten);
  // här räcker rollen.
  if (module.chat_persona) {
    segments.push(`Du agerar som "${module.chat_persona}".`);
  }

  if (module.system_prompt) {
    segments.push(module.system_prompt);
  }

  if (questions.length > 0) {
    const guide = questions
      .map((question, index) => {
        const lines = [`${index + 1}. ${question.key}: ${question.prompt}`];
        lines.push(`   Typ: ${question.input_type}${question.required ? ' (obligatorisk)' : ''}`);
        if (question.topic) lines.push(`   Tema: ${question.topic}`);
        if (question.help_text) lines.push(`   Hjälp: ${question.help_text}`);
        if (question.choices?.length) {
          lines.push(
            '   Alternativ: ' +
              question.choices
                .map((choice) => {
                  const next = choice.next_key ? ` → ${choice.next_key}` : '';
                  return `${choice.label} [${choice.value}]${next}`;
                })
                .join(' · ')
          );
        }
        return lines.join('\n');
      })
      .join('\n\n');

    segments.push(
      [
        'Frågebank för modulen:',
        'Använd frågorna som en dynamisk intervjuguide.',
        'Ställ en fråga i taget, anpassa ordningen efter användarens svar och hoppa till choice.next_key när det finns ett angivet nästa steg.',
        'När du har tillräckligt underlag, sammanfatta kort och fortsätt till nästa relevanta fråga eller be om kontaktuppgifter om de saknas.',
        guide
      ].join('\n')
    );
  }

  return segments.length > 0 ? segments.join('\n\n') : undefined;
}
