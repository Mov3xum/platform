/**
 * Gemensam, leverantörsoberoende form för bolagsregisterdata — REN modul
 * (bara typer + små rena hjälpare, inget `server-only`) så normaliserarna kan
 * enhetstestas. Varje bolagsregister-provider (Roaring, Bolagsverket,
 * Allabolag-stubben) mappar sitt API-svar hit; `writer.ts` skriver formen
 * till `startups`, `startup_financials` och `startup_ownership`.
 *
 * Dataminimering (CLAUDE.md § 10.2, § 11.4): formen innehåller BARA
 * whitelistade verksamhetsfält. Fysiska personer i ägarbilden bär namnet
 * (`person_name`, § 51.11 — ägarbilden ska gå att läsa i bedömningen) men
 * ALDRIG personnummer, födelsedatum eller adress. Personnumret används bara
 * inne i Roaring-handlern för att söka personens andra bolag och lämnar den
 * aldrig. BOLAGETS registrerade adress (`address`/`visitingAddress`, juridiska
 * personer) följer med för visning i uppslag och bedömning — aldrig en enskild
 * firmas (innehavarens hemadress), och den skrivs inte till bolagskortet.
 */

import type { RegistryAddress } from './address';
import type { RegistryPartId } from './parts';

export type RegistrySource = 'roaring' | 'bolagsverket' | 'allabolag';

/** Bolagsstatus som `startups.bolag_status`-enumet känner (migration 1700000058). */
export type BolagStatus = 'aktiv' | 'vilande' | 'konkurs' | 'likvidering' | 'avregistrerat';

export interface RegistryStartupPatch {
  bolagsform?: string;
  kommun?: string;
  industri?: string;
  sni_code?: string;
  sni_description?: string;
  bolag_status?: BolagStatus;
  /** ISO-datum (YYYY-MM-DD) — bolagets registreringsdatum. */
  company_registered_at?: string;
}

/** En SNI-kod ur bolagsregistret (huvudsaklig + ev. övriga näringsgrenar). */
export interface RegistrySni {
  code: string;
  text?: string;
  primary?: boolean;
}

/** Ett av en ägares andra bolag (ur verklig huvudman per person, § 51.11). */
export interface RegistryEngagementCompany {
  org_nr?: string;
  name?: string;
  capital_pct?: number;
  pct_min?: number;
  pct_max?: number;
  control_basis?: string;
  /** Grunddata för bolaget när den hämtades (SNI, ålder, status, form). */
  basic?: {
    registered_at?: string;
    bolag_status?: BolagStatus;
    bolagsform?: string;
    sni?: RegistrySni[];
  };
  /** Varför grunddata saknas (PII-fri). */
  note?: string;
}

/**
 * En fysisk ägares (verklig huvudmans) övriga bolag. Namnet följer med för
 * visning; personnumret som sökningen gjordes på gör det ALDRIG.
 */
export interface RegistryOwnerEngagement {
  person_name?: string;
  /** Personens andel av det uppslagna bolaget (ur verklig huvudman). */
  subject_capital_pct?: number;
  subject_pct_min?: number;
  subject_pct_max?: number;
  status: 'ok' | 'none' | 'no_id' | 'failed';
  reason?: string;
  companies: RegistryEngagementCompany[];
}

export interface RegistryFinancialsYear {
  year: number;
  employees?: number;
  revenue_sek?: number;
  personnel_cost_sek?: number;
  corporate_tax_sek?: number;
  /** Balansomslutning (tröskelvärde art. 22 GBER / SMF-definitionen). */
  balance_sheet_sek?: number;
  /** Eget kapital ("ej marknadsredo": eget kapital < omkostnader 24 mån). */
  equity_sek?: number;
  /** Årets resultat efter skatt. */
  net_result_sek?: number;
  /**
   * Beslutad vinstutdelning för året enligt årsredovisningen (datadelen
   * `financials`, economy-overview /extended). 0 = bokslutet svarade "ingen utdelning".
   * Art. 22 GBER kräver att bolaget INTE delat ut vinst (§ 51).
   */
  dividend_sek?: number;
  /**
   * Sant när årsredovisningen faktiskt svarade på utdelningsfrågan (även
   * 0 kr). Saknas flaggan är utdelningen OKÄND — PB lagrar 0 för tomt tal,
   * så siffran ensam kan inte skilja "ingen utdelning" från "inte hämtad".
   */
  dividend_reported?: boolean;
}

/** Riktning: `owner` = ägaren äger startup-bolaget; `holding` = startup-bolaget äger. */
export type OwnershipDirection = 'owner' | 'holding';

/**
 * `company`        juridisk person (namn + org-nr lagras)
 * `person`         fysisk person — ALDRIG namn/personnummer, bara andel
 * `public_body`    stat/kommun/universitet (undantagna investerare, art. 3 bilaga I)
 * `investor`       institutionell investerare / VC / affärsängel (undantag)
 * `other`          okänd typ
 */
export type OwnerKind = 'company' | 'person' | 'public_body' | 'investor' | 'other';

export interface RegistryOwnershipEntry {
  direction: OwnershipDirection;
  owner_kind: OwnerKind;
  /** Bolagsnamn. Tomt för fysiska personer (dataminimering). */
  name?: string;
  /**
   * En fysisk persons namn (för- och efternamn) ur verklig huvudman eller
   * koncernlistan — visas i förhandsgranskningen och i Bedömning excellens
   * (skärm, PDF, ärende) så ägarbilden går att läsa (§ 51.11). Skrivs inte
   * till `startup_ownership` (`writer.ts`) och når aldrig AI-kontexten.
   * Personnummer, födelsedatum och adress läses aldrig in i formen.
   */
  person_name?: string;
  /** Org-nr (10 siffror) för juridiska personer. Tomt för fysiska personer. */
  org_nr?: string;
  /** Exakt kapitalandel i procent när källan ger den. */
  capital_pct?: number;
  /** Exakt röstandel i procent när källan ger den. */
  voting_pct?: number;
  /** Intervall (t.ex. verklig huvudman "25–50 %") när källan bara ger spann. */
  pct_min?: number;
  pct_max?: number;
  /** Källans egen beskrivning av kontrollgrund (t.ex. "Äger aktier", "Styrelse"). */
  control_basis?: string;
  /** Indirekt ägande via mellanliggande bolag (koncernträd). */
  indirect?: boolean;
  /**
   * Vilken datadel raden kom från (t.ex. `group_structure`,
   * `beneficial_owners`). Gör att en hämtning av bara en ägardel ersätter
   * enbart den delens rader (§ 11.8, `startup_ownership.source_part`).
   */
  part?: RegistryPartId;
}

/**
 * Ett bolag i koncernregistrets PLATTA lista (Roaring group-structure 1.0:
 * `groupCompanies[]`). Hela koncernen — moderbolag, syskon, dotterbolag —
 * inte bara startup-bolagets egen ägarkedja. Bara juridiska personer; ett id
 * som är ett personnummer-derivat utelämnas. Skrivs inte till databasen
 * (`startup_ownership` bär bara ägare/innehav); används av bedömningen (§ 51)
 * för att pröva grundförutsättningarna för VARJE anknutet bolag.
 */
export interface RegistryGroupMember {
  org_nr?: string;
  name?: string;
  level?: number;
  mother_org_nr?: string;
  mother_name?: string;
  /** Moderns andel av bolaget i procent. */
  owned_pct?: number;
}

export interface RegistryCompany {
  /** Normaliserat org-nr (10 siffror). */
  org_nr: string;
  /** Sant när org-nr är personnummer-derivat (enskild firma). */
  isPersonal: boolean;
  /** Bolagsnamn enligt registret (lagras inte på startups, används i förhandsgranskning). */
  name?: string;
  startup: RegistryStartupPatch;
  financials: RegistryFinancialsYear[];
  ownership: RegistryOwnershipEntry[];
  /** Hela koncernen ur koncernregistret (bara när datadelen `group_structure` hämtades och svaret var en koncernlista). */
  group?: RegistryGroupMember[];
  /** Bolagets SNI-koder (huvudsaklig först) — bara när grunddata hämtades. */
  sni?: RegistrySni[];
  /**
   * Bolagets registrerade postadress — bara när grunddata hämtades och bolaget
   * är en juridisk person. Visas i förhandsgranskningen och i Bedömning
   * excellens; skrivs inte till `startups` (`writer.ts`).
   */
  address?: RegistryAddress;
  /** Besöksadressen när registret bär en egen. Samma regler som `address`. */
  visitingAddress?: RegistryAddress;
  /** Ägarnas andra bolag (bara när datadelen `owner_engagements` hämtades, § 51.11). */
  ownerEngagements?: RegistryOwnerEngagement[];
  /**
   * Faktiska anrop för delar som inte är "ett anrop per bolag" — ägarnas
   * andra bolag: `owner_engagements` = antal huvudmän som söktes, `basic` =
   * grunddata per hittat bolag. Kostnaden för uppslaget räknas som valda
   * delar UTOM `owner_engagements` × 1 + dessa (`addRegistryCalls`).
   */
  extraCalls?: Partial<Record<RegistryPartId, number>>;
  /**
   * Datadelar som hämtades MED LYCKAT RESULTAT. Bara dessa skrivs; en del som
   * inte valdes, eller vars anrop föll, lämnar befintliga värden orörda.
   * Sätts av handler-fabriken.
   */
  fetchedParts?: RegistryPartId[];
  /**
   * Delar som begärdes och där leverantören uttryckligen svarade att det
   * INTE finns några uppgifter (404 / "records not found") — t.ex. ett
   * nystartat bolag utan bokslut eller ett bolag utanför varje koncern.
   * Skrivs aldrig (ingår inte i `fetchedParts`), men bedömningen (§ 51) kan
   * skilja "inget bokslut finns" från "bokslut hämtades inte".
   */
  noRecordParts?: RegistryPartId[];
  /**
   * PII-fria diagnosnoteringar från normaliseraren ("balansomslutning saknas i
   * svaret", "ägarbild stöds inte av källan"). Visas i förhandsgranskningen så
   * att fältmappningen kan verifieras mot en riktig leverantörsrespons.
   */
  notes: string[];
}

/** Hämtar `obj.a.b.c` tolerant; returnerar undefined vid varje avbrott. */
export function pick(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const key of path.split('.')) {
    if (cur === null || cur === undefined) return undefined;
    if (typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

/** Första definierade värdet bland flera kandidatsökvägar (fältnamn skiljer sig mellan API-versioner). */
export function pickFirst(obj: unknown, paths: string[]): unknown {
  for (const p of paths) {
    const v = pick(obj, p);
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

export function asString(v: unknown): string | undefined {
  if (typeof v === 'string') {
    const t = v.trim();
    return t === '' ? undefined : t;
  }
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return undefined;
}

/** Tolkar tal även när API:t skickar dem som strängar ("1 141 000", "12,5"). */
export function asNumber(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string') {
    const cleaned = v.replace(/\s/g, '').replace(/[^0-9,.-]/g, '').replace(',', '.');
    if (cleaned === '' || cleaned === '-') return undefined;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

/** ISO-datum (YYYY-MM-DD) ur ISO-sträng, "2023-07-01T00:00:00" eller "20230701". */
export function asIsoDate(v: unknown): string | undefined {
  const s = asString(v);
  if (!s) return undefined;
  const m = s.match(/^(\d{4})-?(\d{2})-?(\d{2})/);
  if (!m) return undefined;
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return undefined;
  return iso;
}

/** Klampar en procentandel till 0–100 eller ger undefined. */
export function asPct(v: unknown): number | undefined {
  const n = asNumber(v);
  if (n === undefined) return undefined;
  if (n < 0 || n > 100) return undefined;
  return Math.round(n * 100) / 100;
}

/**
 * Tolkar ett intervall som "25-50", "25–50 %", ">75", "<25" till [min, max].
 * Används för verklig huvudman-kontrollintervall.
 */
export function parsePctInterval(v: unknown): { min: number; max: number } | undefined {
  const s = asString(v);
  if (!s) return undefined;
  // Datum/tidsstämplar/id:n bär också siffror ("2024-01-15" ser ut som
  // spannet 1–24) — de är aldrig ett intervall.
  if (/\d{4}-\d{2}-\d{2}|\d{6,}/.test(s)) return undefined;
  const range = s.match(/(\d{1,3})\s*[-–]\s*(\d{1,3})/);
  if (range) {
    const a = Number(range[1]);
    const b = Number(range[2]);
    if (a <= 100 && b <= 100) return { min: Math.min(a, b), max: Math.max(a, b) };
  }
  const gt = s.match(/^[>≥]\s*(\d{1,3})/);
  if (gt) return { min: Number(gt[1]), max: 100 };
  const lt = s.match(/^[<≤]\s*(\d{1,3})/);
  if (lt) return { min: 0, max: Number(lt[1]) };
  // Ett ensamt tal ("100", "45 %") är ett exakt värde — men bara när strängen
  // inte bär ord: "Mer än 75 procent" är ett spann, inte 75 %.
  if (/^\s*\d{1,3}(?:[.,]\d+)?\s*%?\s*$/.test(s)) {
    const single = asPct(s);
    if (single !== undefined) return { min: single, max: single };
  }
  return parseProseInterval(s);
}

/**
 * Bolagsverkets register över verkliga huvudmän uttrycker omfattningen i
 * ord, och leverantörer återger dem som text eller kod: "Mer än 25 men inte
 * mer än 50 procent", "More than 75 %", "MORE_THAN_25_LESS_THAN_50",
 * "över 75 %". Två tal ⇒ spann; ett tal med "mer än/more than/över/minst"
 * ⇒ [tal, 100], med "mindre än/less than/under/högst" ⇒ [0, tal].
 */
function parseProseInterval(raw: string): { min: number; max: number } | undefined {
  const s = raw
    .toLowerCase()
    .replace(/[_\-–]/g, ' ')
    // Koder utan diakriter ("MER_AN_75", "OVER_75") ska läsas som orden.
    .replace(/\bmer an\b/g, 'mer än')
    .replace(/\bover\b/g, 'över')
    .replace(/\bhogst\b/g, 'högst')
    // "GT75"/"LT25"/"GTE_25_LTE_50" (kodade jämförelser).
    .replace(/\bgte?\s*(?=\d)/g, 'mer än ')
    .replace(/\blte?\s*(?=\d)/g, 'mindre än ');
  const nums = (s.match(/\d{1,3}(?:[.,]\d+)?/g) || [])
    .map((n) => Number(n.replace(',', '.')))
    .filter((n) => Number.isFinite(n) && n >= 0 && n <= 100);
  if (nums.length >= 2) return { min: Math.min(nums[0], nums[1]), max: Math.max(nums[0], nums[1]) };
  if (nums.length !== 1) return undefined;
  const n = nums[0];
  if (/mer än|more than|över|minst|at least|greater|exceed|above/.test(s)) return { min: n, max: 100 };
  if (/mindre än|less than|under|högst|at most|below|up to|max/.test(s)) return { min: 0, max: n };
  return undefined;
}

/**
 * Mappar leverantörens statusord till `startups.bolag_status`. Tolerant mot
 * svenska/engelska koder; okänt → undefined (vi skriver hellre inget än fel).
 */
export function mapBolagStatus(v: unknown): BolagStatus | undefined {
  const s = asString(v)?.toLowerCase();
  if (!s) return undefined;
  if (/konkurs|bankrupt/.test(s)) return 'konkurs';
  if (/likvid/.test(s)) return 'likvidering';
  if (/avregist|deregist|upphör|dissolv|avförd/.test(s)) return 'avregistrerat';
  if (/vilande|dormant|inaktiv|inactive/.test(s)) return 'vilande';
  if (/aktiv|active|registrer|bolaget är|verksam/.test(s)) return 'aktiv';
  return undefined;
}

/**
 * Härleder ägartyp ur namn/kod. Universitet, kommuner och statliga organ är
 * undantagna vid partner-beräkningen (bilaga I art. 3.2) — därför egen typ.
 */
export function inferOwnerKindFromName(name: string | undefined, fallback: OwnerKind = 'company'): OwnerKind {
  const s = (name || '').toLowerCase();
  if (!s) return fallback;
  if (/universit|högskol|hogskol|kommun|landsting|region |staten|myndighet|forskningsinstitut|rise ab/.test(s)) {
    return 'public_body';
  }
  if (/venture|capital|invest|fond|fund|holding|ventures|almi/.test(s)) return 'investor';
  return fallback;
}

/**
 * Kontrollgrund som FAST vokabulär — leverantörens fritext ("Äger aktier",
 * "Kontroll via avtal med …") kan bära namn och når därför aldrig databasen
 * eller AI-kontexten oöversatt. Okänt → 'other'.
 */
export type ControlBasis = 'shares' | 'votes' | 'board' | 'agreement' | 'other';

export function controlBasisCategory(raw: unknown): ControlBasis | undefined {
  const s = asString(raw)?.toLowerCase();
  if (!s) return undefined;
  if (/styrelse|board|director|ledning|utse|appoint/.test(s)) return 'board';
  if (/avtal|agreement|contract|stadg|bylaw|articles/.test(s)) return 'agreement';
  if (/röst|rost|vot/.test(s)) return 'votes';
  if (/aktie|share|äg|ag[ae]r|own|kapital|capital|equity/.test(s)) return 'shares';
  return 'other';
}

/**
 * Bas-URL för en bolagsregister-leverantör måste vara https och peka på en
 * känd värd — tenanten anger fältet själv, och client secret skickas dit via
 * Basic-auth (SSRF-/hemlighetsläckage-skydd, CLAUDE.md § 10.3 A.8.9/A.8.24).
 * Returnerar den normaliserade URL:en (utan avslutande snedstreck) eller
 * kastar med ett PII-fritt fel.
 */
export function assertAllowedBaseUrl(raw: string, allowedHostSuffixes: string[]): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error('Bas-URL:en är inte en giltig adress.');
  }
  if (url.protocol !== 'https:') throw new Error('Bas-URL:en måste använda https.');
  if (url.username || url.password) throw new Error('Bas-URL:en får inte innehålla inloggning.');
  const host = url.hostname.toLowerCase();
  const ok = allowedHostSuffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
  if (!ok) throw new Error(`Bas-URL:ens värd tillåts inte (${host}).`);
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/$/, '')}`;
}

/** Tar bort dubbletter (samma riktning + org-nr, eller identisk person-rad). */
export function dedupeOwnership(entries: RegistryOwnershipEntry[]): RegistryOwnershipEntry[] {
  const seen = new Set<string>();
  const out: RegistryOwnershipEntry[] = [];
  for (const e of entries) {
    const key = [
      e.direction,
      e.owner_kind,
      e.org_nr || '',
      e.name || '',
      e.capital_pct ?? '',
      e.voting_pct ?? '',
      e.pct_min ?? '',
      e.pct_max ?? '',
      // Per datadel: en rad från koncernstrukturen slås aldrig ihop med en
      // huvudmansrad (de ersätts var för sig, § 11.8).
      e.part || ''
    ].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out;
}
