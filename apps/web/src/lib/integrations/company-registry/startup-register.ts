/**
 * Registerfälten på bolagskortet (`startups`) — REN modul (ingen IO, inget
 * `server-only`): värdelistor som speglar PocketBase-valfälten, mappning av
 * leverantörens bolagsform till valfältet och förifyllnaden av formuläret
 * "Nytt bolag" ur ett bolagsregisteruppslag (CLAUDE.md § 72).
 *
 * Delas av `writer.ts` (synken), `lib/actions/startups.ts` (validering av
 * formuläret) och klientpanelen som fyller i formuläret.
 */

import { formatRegistryAddress, tidyCity, type RegistryAddress } from './address';
import { formatOrgNr, isValidOrgNr, normalizeOrgNr } from './orgnr';
import type { BolagStatus, RegistryCompany } from './types';

/** MÅSTE spegla `startups.bolagsform` (migration 1700000058). */
export const STARTUP_BOLAGSFORM_VALUES = [
  'aktiebolag',
  'handelsbolag',
  'kommanditbolag',
  'enskild_firma',
  'ekonomisk_forening',
  'ideell_forening',
  'annat'
] as const;
export type StartupBolagsform = (typeof STARTUP_BOLAGSFORM_VALUES)[number];

/** MÅSTE spegla `startups.bolag_status` (migration 1700000058). */
export const STARTUP_BOLAG_STATUS_VALUES: readonly BolagStatus[] = [
  'aktiv',
  'vilande',
  'konkurs',
  'likvidering',
  'avregistrerat'
];

export function isStartupBolagsform(v: unknown): v is StartupBolagsform {
  return typeof v === 'string' && (STARTUP_BOLAGSFORM_VALUES as readonly string[]).includes(v);
}

export function isStartupBolagStatus(v: unknown): v is BolagStatus {
  return typeof v === 'string' && (STARTUP_BOLAG_STATUS_VALUES as readonly string[]).includes(v);
}

/**
 * Leverantörens bolagsform ("Aktiebolag", "Privat aktiebolag", "AB",
 * "Kommanditbolag" …) → värdet i valfältet `startups.bolagsform`. Fältet är
 * ett PocketBase-select: ett värde utanför listan avvisas med 400 och tar
 * hela uppdateringen av bolagskortet med sig. Okänd form ⇒ `annat`; tomt ⇒
 * `undefined` (inget skrivs).
 */
export function mapBolagsform(raw: unknown): StartupBolagsform | undefined {
  if (typeof raw !== 'string') return undefined;
  const text = raw.trim();
  if (!text) return undefined;
  if (isStartupBolagsform(text)) return text;
  const t = text.toLocaleLowerCase('sv-SE');
  if (/kommanditbolag/.test(t) || t === 'kb') return 'kommanditbolag';
  if (/handelsbolag/.test(t) || t === 'hb') return 'handelsbolag';
  if (/aktiebolag/.test(t) || t === 'ab' || /\blimited\b/.test(t)) return 'aktiebolag';
  if (/enskild\s+(firma|n[äa]ringsidkare|n[äa]ringsverksamhet)/.test(t) || /fysisk\s+person/.test(t) || t === 'ef') {
    return 'enskild_firma';
  }
  if (/ekonomisk\s+f[öo]rening|bostadsr[äa]ttsf[öo]rening|kooperativ/.test(t)) return 'ekonomisk_forening';
  if (/ideell\s+f[öo]rening/.test(t)) return 'ideell_forening';
  return 'annat';
}

/**
 * Fälten som förifylls i formuläret "Nytt bolag". Nycklarna är formulärets
 * fältnamn (= kolumnerna i `startups`); alla värden är strängar.
 */
export const REGISTRY_PREFILL_FIELDS = [
  'name',
  'org_nr',
  'bolagsform',
  'kommun',
  'industri',
  'sni_code',
  'sni_description',
  'bolag_status',
  'company_registered_at',
  'street_address',
  'postal_code',
  'city'
] as const;
export type RegistryPrefillField = (typeof REGISTRY_PREFILL_FIELDS)[number];
export type RegistryPrefillValues = Partial<Record<RegistryPrefillField, string>>;

export interface RegistryPrefill {
  values: RegistryPrefillValues;
  /** Det registret inte gav — skrivs ut så att personalen vet vad som fylls i för hand. */
  missing: string[];
}

/** Gatuadressen som den sparas på bolagskortet: c/o-raden först när registret har en. */
function streetLine(a: RegistryAddress | undefined): string | undefined {
  if (!a) return undefined;
  const line = formatRegistryAddress({ co: a.co, street: a.street });
  return line ? line.slice(0, 200) : undefined;
}

/**
 * Bygger förifyllnaden ur ett uppslag. Bara det registret faktiskt svarade
 * med tas med — ett saknat värde gissas aldrig. En enskild firma (org-nr =
 * personnummer) får ingen adress: den är innehavarens hemadress.
 */
export function registryPrefillFromCompany(company: RegistryCompany): RegistryPrefill {
  const values: RegistryPrefillValues = {};
  const missing: string[] = [];
  const set = (field: RegistryPrefillField, value: string | undefined, label?: string) => {
    const v = value?.trim();
    if (v) values[field] = v;
    else if (label) missing.push(label);
  };

  set('name', company.name?.slice(0, 200), 'Bolagsnamn');
  set('org_nr', formatOrgNr(company.org_nr) ?? undefined);

  const p = company.startup;
  set('bolagsform', mapBolagsform(p.bolagsform), 'Bolagsform');
  set('company_registered_at', p.company_registered_at, 'Registreringsdatum');
  set('bolag_status', isStartupBolagStatus(p.bolag_status) ? p.bolag_status : undefined, 'Bolagets status');

  const primary = company.sni?.find((s) => s.primary) ?? company.sni?.[0];
  const sniCode = (primary?.code ?? p.sni_code)?.slice(0, 20);
  const sniText = (primary?.text ?? p.sni_description)?.slice(0, 300);
  set('sni_code', sniCode, 'SNI-kod');
  set('sni_description', sniText);
  set('industri', (p.industri ?? sniText)?.slice(0, 200), 'Bransch');

  const address = company.isPersonal ? undefined : (company.address ?? company.visitingAddress);
  set('street_address', streetLine(address));
  set('postal_code', address?.postalCode?.slice(0, 20));
  set('city', address?.city?.slice(0, 100));
  if (!address && !company.isPersonal) missing.push('Adress');

  set('kommun', (tidyCity(p.kommun) ?? address?.city)?.slice(0, 100), 'Kommun');

  return { values, missing };
}

// ─── Registerfälten i formuläret (skapa/redigera bolag) ──────────────────────

/** Textfälten i avsnittet Bolagsregister och deras tak (= fältens `max` i PocketBase). */
const REGISTER_TEXT_MAX = {
  kommun: 100,
  industri: 200,
  sni_code: 20,
  sni_description: 300,
  street_address: 200,
  postal_code: 20,
  city: 100
} as const;

const REGISTER_DATE_FIELDS = ['company_registered_at', 'intagsdatum', 'avslutsdatum'] as const;

export interface StartupRegisterValues {
  /** Tomt eller `XXXXXX-XXXX`. */
  org_nr: string;
  bolagsform: StartupBolagsform | '';
  bolag_status: BolagStatus | '';
  kommun: string;
  industri: string;
  sni_code: string;
  sni_description: string;
  street_address: string;
  postal_code: string;
  city: string;
  /** Tomt eller `YYYY-MM-DD`. */
  company_registered_at: string;
  intagsdatum: string;
  avslutsdatum: string;
  is_regional: boolean;
}

export type StartupRegisterField = keyof StartupRegisterValues;

export const STARTUP_REGISTER_FIELDS: readonly StartupRegisterField[] = [
  'org_nr',
  'bolagsform',
  'bolag_status',
  'kommun',
  'industri',
  'sni_code',
  'sni_description',
  'street_address',
  'postal_code',
  'city',
  'company_registered_at',
  'intagsdatum',
  'avslutsdatum',
  'is_regional'
];

export type StartupRegisterParse =
  | { ok: true; values: StartupRegisterValues }
  | { ok: false; fieldErrors: Partial<Record<StartupRegisterField, string>> };

function isIsoDay(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function plainLine(v: string, max: number): string {
  return v
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/**
 * Validerar avsnittet Bolagsregister ur formuläret. `read` ger fältets råa
 * värde (tom sträng när det saknas). `keepOrgNr` är numret som redan står på
 * bolagskortet: lämnas det orört godtas det som det är — äldre rader kan ha
 * ett nummer som inte klarar kontrollsiffran, och de ska gå att spara ändå.
 */
export function parseStartupRegisterInput(
  read: (field: StartupRegisterField) => string,
  options: { keepOrgNr?: string } = {}
): StartupRegisterParse {
  const fieldErrors: Partial<Record<StartupRegisterField, string>> = {};
  const raw = (f: StartupRegisterField) => String(read(f) ?? '').trim();

  let org_nr = '';
  const orgRaw = raw('org_nr');
  if (orgRaw) {
    if (options.keepOrgNr !== undefined && orgRaw === options.keepOrgNr.trim()) {
      org_nr = orgRaw;
    } else if (!normalizeOrgNr(orgRaw)) {
      fieldErrors.org_nr = 'Ange organisationsnumret med 10 siffror, t.ex. 559572-8790.';
    } else if (!isValidOrgNr(orgRaw)) {
      fieldErrors.org_nr = 'Organisationsnumret har fel kontrollsiffra — kontrollera numret.';
    } else {
      org_nr = formatOrgNr(orgRaw) ?? '';
    }
  }

  const formRaw = raw('bolagsform');
  let bolagsform: StartupBolagsform | '' = '';
  if (formRaw) {
    if (isStartupBolagsform(formRaw)) bolagsform = formRaw;
    else fieldErrors.bolagsform = 'Välj en bolagsform i listan.';
  }

  const statusRaw = raw('bolag_status');
  let bolag_status: BolagStatus | '' = '';
  if (statusRaw) {
    if (isStartupBolagStatus(statusRaw)) bolag_status = statusRaw;
    else fieldErrors.bolag_status = 'Välj en status i listan.';
  }

  const dates = {} as Record<(typeof REGISTER_DATE_FIELDS)[number], string>;
  for (const f of REGISTER_DATE_FIELDS) {
    // PocketBase lämnar datum som "2024-01-15 00:00:00.000Z" — dagen räcker.
    const v = raw(f).slice(0, 10);
    if (v && !isIsoDay(v)) fieldErrors[f] = 'Ogiltigt datum (ÅÅÅÅ-MM-DD).';
    dates[f] = v;
  }

  if (Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors };

  const truthy = raw('is_regional').toLowerCase();
  return {
    ok: true,
    values: {
      org_nr,
      bolagsform,
      bolag_status,
      kommun: plainLine(raw('kommun'), REGISTER_TEXT_MAX.kommun),
      industri: plainLine(raw('industri'), REGISTER_TEXT_MAX.industri),
      sni_code: plainLine(raw('sni_code'), REGISTER_TEXT_MAX.sni_code),
      sni_description: plainLine(raw('sni_description'), REGISTER_TEXT_MAX.sni_description),
      street_address: plainLine(raw('street_address'), REGISTER_TEXT_MAX.street_address),
      postal_code: plainLine(raw('postal_code'), REGISTER_TEXT_MAX.postal_code),
      city: plainLine(raw('city'), REGISTER_TEXT_MAX.city),
      ...dates,
      is_regional: truthy === '1' || truthy === 'true' || truthy === 'on' || truthy === 'yes'
    }
  };
}

/** Värdet som det står på posten, i samma form som `StartupRegisterValues` — för jämförelse. */
export function currentRegisterValue(field: StartupRegisterField, stored: unknown): string | boolean {
  if (field === 'is_regional') return stored === true;
  const s = typeof stored === 'string' ? stored.trim() : '';
  return (REGISTER_DATE_FIELDS as readonly string[]).includes(field) ? s.slice(0, 10) : s;
}

/** Fälten vars värde skiljer sig från det som står på posten. */
export function changedRegisterFields(
  stored: Record<string, unknown>,
  values: StartupRegisterValues
): StartupRegisterField[] {
  return STARTUP_REGISTER_FIELDS.filter((f) => currentRegisterValue(f, stored[f]) !== values[f]);
}
