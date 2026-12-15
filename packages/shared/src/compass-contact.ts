/**
 * Startupkompassen — avsnittet "Dina uppgifter" sist i ett intag-flöde
 * (CLAUDE.md § 23.11).
 *
 * Besökaren fyller i kontaktuppgifter och bakgrund EFTER frågorna (chattens
 * avslutssteg, formulärets och quizets sista steg). Vilka fält som visas och
 * vilka som är obligatoriska styrs per modul i steg 4 av modul-admin och
 * lagras som `compass_modules.contact_fields` (json, migration 1700000208).
 *
 * Ren modul (ingen IO, ingen React) — delas av klienten (formuläret), server-
 * routarna (validering: klienten är aldrig säkerhetsgränsen) och modul-admin.
 * Enhetstestad i `compass-contact.test.ts`.
 *
 * GDPR § 5: alla värden trimmas, cappas och personnummer-saneras här;
 * fasta val (kön, kommun, kontaktväg) släpper bara kända nycklar igenom.
 * Kön på grundare behandlas som GDPR art. 9-klass (samma som
 * `startups.founder_gender`, § 10.2): fältet kan ALDRIG göras obligatoriskt
 * och fältmaskas för AI via `gender`-mönstret i `lib/ai/redaction.ts`.
 */

export const CONTACT_FIELD_KEYS = [
  'name',
  'email',
  'phone',
  'organization',
  'website',
  'founder_gender',
  'team_members',
  'kommun',
  'referral_channel',
  'other_info',
  'attachments'
] as const;

export type ContactFieldKey = (typeof CONTACT_FIELD_KEYS)[number];

export type ContactFieldMode = 'hidden' | 'optional' | 'required';

export const CONTACT_FIELD_MODES: readonly ContactFieldMode[] = ['hidden', 'optional', 'required'];

export const CONTACT_FIELD_MODE_LABEL: Record<ContactFieldMode, string> = {
  hidden: 'Visas inte',
  optional: 'Frivillig',
  required: 'Obligatorisk'
};

/** Konfiguration per modul: ett läge per fält. */
export type ContactSectionConfig = Record<ContactFieldKey, ContactFieldMode>;

export interface ContactFieldMeta {
  label: string;
  /** Kort hjälptext under fältet (visas för besökaren). */
  hint?: string;
  /**
   * Fält som aldrig får vara obligatoriska. Gäller organisation (2026-12):
   * de flesta som beskriver en idé har inget företag, så fältet kan visas
   * som frivilligt eller döljas, men aldrig krävas. Ett sparat "obligatorisk"
   * läses som frivilligt. (Kön på grundare får krävas — alternativet "Vill
   * inte ange" finns, § 23.11.)
   */
  neverRequired?: boolean;
  /** Lead-fältets max-längd (speglar schemat i migration 1700000208). */
  max: number;
}

export const CONTACT_FIELD_META: Record<ContactFieldKey, ContactFieldMeta> = {
  name: { label: 'Namn på idéägaren', max: 200 },
  email: { label: 'E-post', max: 254 },
  phone: { label: 'Telefonnummer', max: 50 },
  organization: {
    label: 'Företag eller organisation',
    hint: 'Om du har ett — lämna annars tomt.',
    neverRequired: true,
    max: 200
  },
  website: {
    label: 'Hemsida',
    hint: 'Om ni har en — t.ex. bolagets eller projektets webbplats.',
    max: 300
  },
  founder_gender: {
    label: 'Kön på grundare',
    hint: 'Används bara för Vinnovas statistik över könsfördelning i stödprogrammen — aldrig i bedömningen av idén. Du kan välja att inte ange.',
    max: 20
  },
  team_members: {
    label: 'Övriga teammedlemmar',
    hint: 'Namn och e-post till eventuella övriga i teamet, en per rad.',
    max: 2000
  },
  kommun: { label: 'Kommuntillhörighet', max: 80 },
  referral_channel: { label: 'Hur kom du i kontakt med Movexum?', max: 60 },
  other_info: {
    label: 'Övrig information',
    hint: 'Något mer du vill att vi ska veta om idén, teamet eller var ni står just nu.',
    max: 3000
  },
  attachments: {
    label: 'Bilagor',
    hint: 'Pitch deck, affärsplan eller annat underlag (PDF, PowerPoint, Word, Excel eller bild, högst 25 MB per fil).',
    max: 2
  }
};

/**
 * Engelska etiketter/hjälptexter för avsnittet "Dina uppgifter" — den
 * publika modulsidans engelska version (§ 23.13). Samma nycklar som
 * CONTACT_FIELD_META; lagrade värden är oförändrade (bara visningen byts).
 */
export const CONTACT_FIELD_META_EN: Record<ContactFieldKey, { label: string; hint?: string }> = {
  name: { label: 'Name of the idea owner' },
  email: { label: 'Email' },
  phone: { label: 'Phone number' },
  organization: { label: 'Company or organisation', hint: 'If you have one — otherwise leave blank.' },
  website: { label: 'Website', hint: "If you have one — e.g. the company's or project's website." },
  founder_gender: {
    label: 'Gender of founder(s)',
    hint: "Only used for Vinnova's statistics on gender distribution in support programmes — never when assessing the idea. You can choose not to say."
  },
  team_members: {
    label: 'Other team members',
    hint: 'Name and email of any other team members, one per line.'
  },
  kommun: { label: 'Municipality' },
  referral_channel: { label: 'How did you hear about Movexum?' },
  other_info: {
    label: 'Other information',
    hint: 'Anything else you want us to know about the idea, the team or where you are right now.'
  },
  attachments: {
    label: 'Attachments',
    hint: 'Pitch deck, business plan or other material (PDF, PowerPoint, Word, Excel or image, max 25 MB per file).'
  }
};

/** Engelska etiketter för de fasta valen (nyckel → etikett). Ortnamn behålls. */
export const CONTACT_OPTION_LABEL_EN: Record<string, string> = {
  kvinna: 'Woman',
  man: 'Man',
  mixat_team: 'Mixed team',
  vill_inte_ange: 'Prefer not to say',
  annan_sverige: 'Other municipality in Sweden',
  utanfor_sverige: 'Outside Sweden',
  sociala_medier: 'Social media (LinkedIn, Instagram, Facebook …)',
  event: 'Event, lecture or fair',
  rekommendation: 'Recommendation from a friend, colleague or another founder',
  partner: 'Via Almi, Region Gävleborg, the municipality or another partner',
  hogskola: 'University or college',
  sokmotor: 'Searched online',
  press: 'Press, news or newsletter',
  movexum: 'Someone from Movexum contacted me',
  annat: 'Other'
};

/** Besökarens språk på den publika modulsidan (§ 23.13). */
export type ContactLocale = 'sv' | 'en';

/** Etikett + hjälptext för ett kontaktfält på besökarens språk. */
export function contactFieldText(key: ContactFieldKey, locale: ContactLocale = 'sv'): { label: string; hint?: string } {
  if (locale === 'en') return CONTACT_FIELD_META_EN[key];
  return { label: CONTACT_FIELD_META[key].label, hint: CONTACT_FIELD_META[key].hint };
}

/** Etikett för ett fast val på besökarens språk (okänd nyckel ⇒ svensk etikett). */
export function contactOptionText(option: { value: string; label: string }, locale: ContactLocale = 'sv'): string {
  if (locale === 'en') return CONTACT_OPTION_LABEL_EN[option.value] ?? option.label;
  return option.label;
}

/** Bilagor (§ 23.12): tak per inskick och per fil, och tillåtna typer. */
export const CONTACT_ATTACHMENT_MAX_FILES = 5;
export const CONTACT_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;
/** Speglar `compass_lead_attachments.file.mimeTypes` i migration 1700000215. */
export const CONTACT_ATTACHMENT_MIME_TYPES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'image/png',
  'image/jpeg',
  'image/webp'
] as const;

const ATTACHMENT_MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ppt: 'application/vnd.ms-powerpoint',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  doc: 'application/msword',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp'
};

/** `accept`-attributet för filväljaren. */
export const CONTACT_ATTACHMENT_ACCEPT = Object.keys(ATTACHMENT_MIME_BY_EXT)
  .map((e) => `.${e}`)
  .join(',');

/**
 * Validerar en bilaga (klient + upload-route). Mime härleds ur filändelsen
 * när webbläsaren inte rapporterar någon (eller rapporterar en generisk
 * typ). Returnerar den mime som ska användas, eller ett svenskt fel.
 */
/** Orsak när en bilaga avvisas — låter UI:t visa felet på besökarens språk. */
export type ContactAttachmentErrorCode = 'empty' | 'too_large' | 'type';

export function validateContactAttachment(file: {
  name: string;
  type?: string;
  size: number;
}):
  | { ok: true; mime: string }
  | { ok: false; error: string; code: ContactAttachmentErrorCode } {
  if (!file.size) return { ok: false, error: 'Filen är tom.', code: 'empty' };
  if (file.size > CONTACT_ATTACHMENT_MAX_BYTES) {
    return { ok: false, error: 'Filen är för stor (högst 25 MB).', code: 'too_large' };
  }
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const byExt = ATTACHMENT_MIME_BY_EXT[ext];
  const reported = (file.type || '').toLowerCase();
  const allowed = (CONTACT_ATTACHMENT_MIME_TYPES as readonly string[]).includes(reported);
  const mime = allowed ? reported : byExt;
  if (!mime) {
    return {
      ok: false,
      error: 'Filtypen stöds inte. Använd PDF, PowerPoint, Word, Excel eller en bild.',
      code: 'type'
    };
  }
  return { ok: true, mime };
}

/** Tvättar ett filnamn för visning (inga sökvägar/styrtecken, max 200). */
export function cleanAttachmentFilename(name: unknown): string {
  const base = String(name ?? '')
    .split(/[\\/]/)
    .pop()!
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  return (base || 'bilaga').slice(0, 200);
}

/**
 * Normaliserar en hemsideadress: lägger till https:// när protokoll saknas,
 * kräver http(s) och en värd med punkt. Ogiltigt ⇒ undefined (aldrig fel).
 */
export function normalizeWebsite(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  let t = v.trim();
  if (!t) return undefined;
  if (!/^https?:\/\//i.test(t)) t = `https://${t}`;
  try {
    const u = new URL(t);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    if (!u.hostname.includes('.') || u.username || u.password) return undefined;
    const out = u.toString();
    return out.length > 300 ? undefined : out;
  } catch {
    return undefined;
  }
}

/**
 * Kön på grundare — fasta val (kvinna / man / mixat team) plus "Vill inte
 * ange" (migration 1700000209), så att fältet kan vara obligatoriskt och
 * ändå ge besökaren en utväg: ett svar utan att tvinga fram en uppgift.
 */
export const FOUNDER_GENDER_OPTIONS = [
  { value: 'kvinna', label: 'Kvinna' },
  { value: 'man', label: 'Man' },
  { value: 'mixat_team', label: 'Mixat team' },
  { value: 'vill_inte_ange', label: 'Vill inte ange' }
] as const;

/** Besökaren svarade men valde att inte ange kön. */
export const FOUNDER_GENDER_DECLINED: FounderGender = 'vill_inte_ange';

export type FounderGender = (typeof FOUNDER_GENDER_OPTIONS)[number]['value'];

/**
 * Kommuntillhörighet — fasta val. Gävleborgs tio kommuner (Movexums
 * upptagningsområde) + "annan"/"utanför Sverige". Lagras som nyckel (text)
 * på leadet så listan kan utökas utan migration; okända nycklar avvisas här.
 */
export const KOMMUN_OPTIONS = [
  { value: 'bollnas', label: 'Bollnäs' },
  { value: 'gavle', label: 'Gävle' },
  { value: 'hofors', label: 'Hofors' },
  { value: 'hudiksvall', label: 'Hudiksvall' },
  { value: 'ljusdal', label: 'Ljusdal' },
  { value: 'nordanstig', label: 'Nordanstig' },
  { value: 'ockelbo', label: 'Ockelbo' },
  { value: 'ovanaker', label: 'Ovanåker' },
  { value: 'sandviken', label: 'Sandviken' },
  { value: 'soderhamn', label: 'Söderhamn' },
  { value: 'annan_sverige', label: 'Annan kommun i Sverige' },
  { value: 'utanfor_sverige', label: 'Utanför Sverige' }
] as const;

export type KommunKey = (typeof KOMMUN_OPTIONS)[number]['value'];

/** Hur besökaren kom i kontakt med Movexum — fasta val. */
export const REFERRAL_CHANNEL_OPTIONS = [
  { value: 'sociala_medier', label: 'Sociala medier (LinkedIn, Instagram, Facebook …)' },
  { value: 'event', label: 'Event, föreläsning eller mässa' },
  { value: 'rekommendation', label: 'Rekommendation från vän, kollega eller annan grundare' },
  { value: 'partner', label: 'Via Almi, Region Gävleborg, kommunen eller annan partner' },
  { value: 'hogskola', label: 'Högskola eller universitet' },
  { value: 'sokmotor', label: 'Sökte på nätet' },
  { value: 'press', label: 'Press, nyheter eller nyhetsbrev' },
  { value: 'movexum', label: 'Någon från Movexum kontaktade mig' },
  { value: 'annat', label: 'Annat' }
] as const;

export type ReferralChannelKey = (typeof REFERRAL_CHANNEL_OPTIONS)[number]['value'];

type Option = { readonly value: string; readonly label: string };

function labelOf(options: readonly Option[], value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  return options.find((o) => o.value === value)?.label;
}

export const founderGenderLabel = (v: unknown): string | undefined => labelOf(FOUNDER_GENDER_OPTIONS, v);
export const kommunLabel = (v: unknown): string | undefined => labelOf(KOMMUN_OPTIONS, v);
export const referralChannelLabel = (v: unknown): string | undefined =>
  labelOf(REFERRAL_CHANNEL_OPTIONS, v);

/** Alla fält dolda — ett formulär UTAN avslutssteg (dagens beteende för wizard). */
export const CONTACT_SECTION_NONE: ContactSectionConfig = {
  name: 'hidden',
  email: 'hidden',
  phone: 'hidden',
  organization: 'hidden',
  website: 'hidden',
  founder_gender: 'hidden',
  team_members: 'hidden',
  kommun: 'hidden',
  referral_channel: 'hidden',
  other_info: 'hidden',
  attachments: 'hidden'
};

/**
 * Standard för NYA intag-moduler: hela avsnittet som inflödesansvarig bad om
 * (2026-11) — kontaktuppgifter obligatoriska, bakgrundsfälten frivilliga.
 */
export const CONTACT_SECTION_DEFAULT: ContactSectionConfig = {
  name: 'required',
  email: 'required',
  phone: 'optional',
  organization: 'hidden',
  website: 'optional',
  founder_gender: 'optional',
  team_members: 'optional',
  kommun: 'optional',
  referral_channel: 'optional',
  other_info: 'optional',
  attachments: 'optional'
};

export interface LegacyContactRequirements {
  require_email?: boolean | null;
  require_phone?: boolean | null;
  require_organization?: boolean | null;
}

/**
 * Konfiguration för en modul som saknar `contact_fields` (skapad före
 * migration 1700000208, eller en instans där den inte applicerats): exakt
 * det avslutssteget visade förut, så ingen befintlig modul ändrar utseende.
 *   - chat/quiz: namn + e-post alltid, telefon bara när krävd. Organisation
 *     visas när den äldre flaggan är satt, men som frivillig (aldrig krav).
 *   - wizard: inget avslutssteg alls (kontakt kom via frågorna).
 */
export function legacyContactSection(
  flowType: string | undefined,
  legacy: LegacyContactRequirements
): ContactSectionConfig {
  if (flowType === 'wizard') return { ...CONTACT_SECTION_NONE };
  return {
    ...CONTACT_SECTION_NONE,
    name: 'optional',
    email: legacy.require_email ? 'required' : 'optional',
    phone: legacy.require_phone ? 'required' : 'hidden',
    organization: legacy.require_organization ? 'optional' : 'hidden'
  };
}

function isMode(v: unknown): v is ContactFieldMode {
  return v === 'hidden' || v === 'optional' || v === 'required';
}

/**
 * Normaliserar `contact_fields` ur databasen (json, sträng eller null).
 * Okända nycklar släpps, okända lägen blir `hidden`, och fält märkta
 * `neverRequired` sänks till `optional`. Saknat/ogiltigt värde ⇒
 * legacy-konfigurationen (aldrig ett undantag).
 */
export function normalizeContactSection(
  raw: unknown,
  fallback: ContactSectionConfig
): ContactSectionConfig {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      obj = null;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ...fallback };
  const out: ContactSectionConfig = { ...CONTACT_SECTION_NONE };
  const rec = obj as Record<string, unknown>;
  for (const key of CONTACT_FIELD_KEYS) {
    const mode = rec[key];
    let m: ContactFieldMode = isMode(mode) ? mode : 'hidden';
    if (m === 'required' && CONTACT_FIELD_META[key].neverRequired) m = 'optional';
    out[key] = m;
  }
  return out;
}

/** Konfigurationen för en modul — lagrad eller legacy. */
export function contactSectionForModule(module: {
  flow_type?: string;
  contact_fields?: unknown;
  require_email?: boolean | null;
  require_phone?: boolean | null;
  require_organization?: boolean | null;
}): ContactSectionConfig {
  return normalizeContactSection(module.contact_fields, legacyContactSection(module.flow_type, module));
}

/** Visas avsnittet alls? (minst ett fält som inte är dolt) */
export function hasContactSection(config: ContactSectionConfig): boolean {
  return CONTACT_FIELD_KEYS.some((k) => config[k] !== 'hidden');
}

/** De fält som ska renderas, i fast ordning. */
export function visibleContactFields(config: ContactSectionConfig): ContactFieldKey[] {
  return CONTACT_FIELD_KEYS.filter((k) => config[k] !== 'hidden');
}

/**
 * Lägen ur ett formulär (modul-admin): `contact_<fält>` = hidden|optional|
 * required. Saknade fält ⇒ hidden. Samma normalisering som för databasen.
 */
export function contactSectionFromForm(get: (name: string) => unknown): ContactSectionConfig {
  const rec: Record<string, unknown> = {};
  for (const key of CONTACT_FIELD_KEYS) rec[key] = get(`contact_${key}`);
  return normalizeContactSection(rec, CONTACT_SECTION_NONE);
}

/**
 * De tre äldre booleanerna härleds ur konfigurationen så att ytor som läser
 * dem (och äldre instanser) ser samma krav som avsnittet ställer.
 */
export function legacyRequirementsFromSection(config: ContactSectionConfig): {
  require_email: boolean;
  require_phone: boolean;
  require_organization: boolean;
} {
  return {
    require_email: config.email === 'required',
    require_phone: config.phone === 'required',
    require_organization: config.organization === 'required'
  };
}

/** Validerade besökarvärden — bara fält som faktiskt angavs. */
export type ContactValues = Partial<Record<ContactFieldKey, string>>;

// Personnummer-sanering (samma regex som CRM-importen, § 15.6) — folk
// skriver ibland personnummer i fritext.
const PERSONNUMMER_RE = /\b\d{6,8}[-+]?\d{4}\b/g;

function cleanText(v: unknown, max: number, multiline = false): string | undefined {
  if (typeof v !== 'string') return undefined;
  let t = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  t = multiline ? t.replace(/\r\n?/g, '\n').trim() : t.replace(/\s+/g, ' ').trim();
  if (!t) return undefined;
  return t.replace(PERSONNUMMER_RE, '[REDACTED]').slice(0, max);
}

/**
 * Tvättar besökarens kontaktvärden mot konfigurationen: dolda fält släpps,
 * fritext trimmas/cappas/saneras, fasta val måste vara kända nycklar (okänt
 * ⇒ som om inget angetts). Returnerar aldrig ett undantag.
 */
export function cleanContactValues(raw: unknown, config: ContactSectionConfig): ContactValues {
  const out: ContactValues = {};
  if (!raw || typeof raw !== 'object') return out;
  const rec = raw as Record<string, unknown>;
  for (const key of visibleContactFields(config)) {
    const max = CONTACT_FIELD_META[key].max;
    let value: string | undefined;
    switch (key) {
      case 'founder_gender':
        value = founderGenderLabel(rec[key]) ? (rec[key] as string) : undefined;
        break;
      case 'kommun':
        value = kommunLabel(rec[key]) ? (rec[key] as string) : undefined;
        break;
      case 'referral_channel':
        value = referralChannelLabel(rec[key]) ? (rec[key] as string) : undefined;
        break;
      case 'team_members':
      case 'other_info':
        value = cleanText(rec[key], max, true);
        break;
      case 'website':
        value = normalizeWebsite(rec[key]);
        break;
      case 'attachments': {
        // Antal uppladdade bilagor. Server-side sätts värdet ur databasen
        // (klientens siffra litas aldrig på) — se parseContactSubmission.
        const n = Number(rec[key]);
        value = Number.isInteger(n) && n > 0 ? String(Math.min(n, CONTACT_ATTACHMENT_MAX_FILES)) : undefined;
        break;
      }
      case 'email':
        value = cleanText(rec[key], max);
        if (value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) value = undefined;
        break;
      default:
        value = cleanText(rec[key], max);
    }
    if (value) out[key] = value;
  }
  return out;
}

/**
 * Första saknade obligatoriska fältet som ett felmeddelande på besökarens
 * språk (svenska som default) — eller null. Körs i klienten (snabb feedback) OCH server-side.
 */
export function missingContactField(
  values: ContactValues,
  config: ContactSectionConfig,
  locale: ContactLocale = 'sv'
): string | null {
  for (const key of CONTACT_FIELD_KEYS) {
    if (config[key] !== 'required') continue;
    if (!values[key]) {
      if (locale === 'en') {
        if (key === 'attachments') return 'Attach at least one file.';
        return `${CONTACT_FIELD_META_EN[key].label} is required.`;
      }
      if (key === 'attachments') return 'Bifoga minst en fil.';
      return `${CONTACT_FIELD_META[key].label} krävs.`;
    }
  }
  return null;
}

/** Läsbar etikett för ett lagrat värde (fasta val ⇒ etikett, annars texten). */
export function contactValueLabel(key: ContactFieldKey, value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  switch (key) {
    case 'founder_gender':
      return founderGenderLabel(value) ?? value;
    case 'kommun':
      return kommunLabel(value) ?? value;
    case 'referral_channel':
      return referralChannelLabel(value) ?? value;
    default:
      return value;
  }
}
