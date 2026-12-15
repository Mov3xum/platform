/**
 * Ren, IO-fri PII-/åtkomstpolicy för AI-chattens generiska query-verktyg.
 *
 * Den här modulen är medvetet fri från `server-only`, PocketBase och
 * `@/`-importer så att policyn kan ENHETSTESTAS (CLAUDE.md § 9.3, § 10.2).
 * `lib/ai/schema.ts` återanvänder den — beteendet är oförändrat, men
 * regressioner i denylistan/maskningen fångas nu av `redaction.test.ts`
 * i stället för att upptäckas manuellt.
 *
 * Defense-in-depth: speglar svartlistan i `lib/ai/context.ts` så att
 * `query_collection`/`count_collection` aldrig kan kringgå den.
 */

/**
 * Kollektioner som ALDRIG exponeras för agentens generiska query-verktyg.
 *
 * **Policy (2026-06): "läs allt utom hårda hemligheter och privat innehåll".**
 * Movexum-personalen ska kunna nå all domändata via chatten för bästa möjliga
 * upplevelse. Denylistan är därför minimerad till de två grupper som ALDRIG får
 * nå modellen:
 *
 *   A. **Auth, system & krypterade hemligheter** — lösenord, tokens, AES-256-GCM-
 *      krypterade integrationscredentials. Att läsa dem ger inget värde och är
 *      ren attackyta (ISO 27001 A.8.24).
 *   B. **Strikt privat ägaren-bara-innehåll** — andra användares trådar/filer/
 *      djupjobb + agentens tvärsessions-minne. Att exponera dem skulle bryta
 *      ägar-isoleringen (§ 21) eftersom query-verktyget läser via superuser-
 *      introspektion av schemat.
 *
 * Allt annat (CRM, compass-inflöde, de minimis, avtal/signeringar, onboarding,
 * audit) är nu LÄSBART. Skyddet ligger i tre lager i stället för en grovkornig
 * denylist:
 *   1. **RLS** — dashboardchatten är staff-only och kör mot användarens auth-
 *      token, så PB-reglerna (§ 21) scopar varje läsning till tenant + roll.
 *      Agenten ser bara det inloggad personal redan får se.
 *   2. **Fältmaskning** (`PII_FIELD_PATTERNS` nedan) — direkta identifierare
 *      (e-post, telefon, personnummer, org-nr inkl. utskrivet
 *      `organisationsnummer`, ip-hash, session-token) och GDPR art. 9
 *      (gender/identifies_as) tas bort INNAN posten når modellen.
 *   3. **EU-suveränitet** — Mistral (FR) är personuppgiftsbiträde med DPA;
 *      rättslig grund = berättigat intresse (inkubatordrift). Se § 9.3, § 10.2.
 *
 * OBS: den KURERADE per-bolag-vägen (`buildDeMinimisSupportContext` m.fl. i
 * `context.ts`) finns kvar oförändrad — den matar struktur-kontexten, denna
 * lista styr de GENERISKA query-verktygen.
 */
export const COLLECTION_DENYLIST: ReadonlySet<string> = new Set<string>([
  // A. Auth, system & krypterade hemligheter.
  'users',
  'tenants',
  'verification_tokens',
  'pending_signups',
  'tenant_integrations', // AES-256-GCM-krypterade credentials
  'user_app_integrations',
  'user_mistral_connectors',
  // Delat skalningstillstånd (§ 21.8, migration 1700000184): rate-limiterns
  // räknare (hashade e-post-/IP-nycklar) och distribuerade lås. Superuser-
  // only systemdata utan värde för modellen — får aldrig nå query_collection.
  'rate_limits',
  'app_locks',
  // B. Strikt privat ägaren-bara-innehåll (att exponera bryter § 21-isoleringen).
  'chat_threads', // privat konversationsinnehåll (1700000083)
  'user_files', // personliga filer, strikt ägaren-bara (1700000085)
  'user_file_chunks', // RAG-index för personliga filer (1700000121, § 27) — owner-only, nås bara via search_my_files
  'deep_jobs', // intern orkestrering (1700000084)
  'meeting_transcripts', // råa mötestranskript, strikt ägaren-bara (1700000142, § 34)
  // Feedback i chatten (§ 9.10, migration 1700000234): kommentarer om privata
  // samtal. Autonoma körningar går med superuser och skulle annars kunna läsa
  // alla användares kommentarer i tenanten.
  'chat_feedback',
  // Notiser + notisinställningar (§ 50): strikt ägaren-bara. Autonoma körningar
  // kör superuser och släpper rader på tenant — utan denylistningen kunde en
  // schemalagd agent läsa ALLA användares notiser i tenanten.
  'notifications',
  // Impact Navigator (§ 56, migration 1700000206): text ur uppladdade
  // tredjepartsdokument och rå modellutdata är fritext som kan bära namn på
  // kontaktpersoner — fältmaskning per fältnamn räcker inte (§ 39.3-precedens).
  // Analyserna själva (sustainability_assessments m.fl.) är läsbara via RLS.
  'sustainability_documents',
  'sustainability_ai_jobs',
  // Export Lab (§ 58, migration 1700000210): samma klass — dokumenttext och rå
  // modellutdata. Exportprofiler/planer (export_assessments m.fl.) är läsbara.
  'export_documents',
  'export_ai_jobs',
  'notification_preferences',
  // Användaraktivitet (§ 57, migration 1700000209): när/hur ofta en person
  // använder plattformen är stöd för introduktion — aldrig underlag för en
  // modell och aldrig profilering av medarbetare.
  'user_activity',
  // Tenant-bred kunskapsbas (1700000118–119, § 26). Innehållet (uppladdat
  // verksamhetsmaterial + dess embeddings) når AI ENBART via det kurerade
  // `search_knowledge`-verktyget — aldrig via det generiska query_collection.
  // Embedding-vektorerna är dessutom ointressanta/bullriga för en LLM att läsa rått.
  // Enkätsvar (§ 39): fritextsvar går inte att fältmaska → aldrig via generiska
  // query_collection. Staff når dem i /inflode/utvardering (RLS, aggregerat).
  'survey_responses',
  'org_knowledge',
  'org_knowledge_chunks',
  // Uppladdat upphandlingsunderlag (1700000153, § 39.3): `extracted_text`/
  // `analysis` är fritext ur tredjepartsdokument (kan innehålla kontakt-
  // personer i löptext som fältmaskning per fältNAMN inte fångar). Når AI
  // enbart via den isolerade utläsningen vid uppladdning — aldrig rått.
  'procurement_documents',
  // Maskning av anbud (§ 71, migration 1700000235): originalen är andra
  // bolags anbud under sekretess, och maskningarnas lägen pekar ut var det
  // hemliga står. Ingenting ur kollektionen får nå en modell.
  'procurement_redactions',
  // Personal (§ 72, migration 1700000239): uppgifter om anställda —
  // anställning, frånvaro (sjukfrånvaro är en hälsouppgift, art. 9),
  // friskvårdskvitton, personaldokument, arbetsmiljörapporter och
  // medarbetarsamtal. Ingenting ur kollektionerna får nå en modell, och
  // ingen AI bedömer medarbetare (EU AI Act bilaga III p. 4).
  'hr_settings',
  'employee_records',
  'absence_requests',
  'wellness_claims',
  'hr_policies',
  'hr_policy_acks',
  'hr_checklists',
  'hr_checklist_runs',
  'hr_documents',
  'work_env_reports',
  'hr_reviews',
  // Stödcheckar (§ 46): `activities[].participants` är personnamn (PII) och
  // utlåtanden/beslut är fritext om bolaget — når AI bara via den kurerade
  // sammanfattningen, aldrig rått. Bilagor och revisioner (signeringsbevis) likaså.
  'support_check_applications',
  'support_check_revisions',
  'support_check_comments',
  'support_check_documents',
  // Råa enkätsvar per respondent (§ 43): anonyma personalenkäter får aldrig
  // läsas rad för rad av modellen — målstyrningen får bara det k-anonyma
  // aggregatet via /mal. (Fältet var oanvänt före enkätmotorn.)
  'compass_responses',
  // Bilagor från publika intag-moduler (§ 23.12): pitch deck m.m. från
  // idébärare — tredjepartsmaterial som når AI aldrig rått.
  'compass_lead_attachments',
  // Bedömning excellens (§ 51.6): körningar (sammanfattning kan bära grundar-
  // uppgifter via etiketter) och kompletteringsförfrågningar (svar med
  // grundarnamn/andel/engagemang + fri text) — når AI aldrig rått.
  'startup_screenings',
  'screening_requests',
  // Ärenden i Bedömning excellens (§ 51.10): underlag + manuella svar per bolag.
  'screening_cases',
  // Diariet (§ 60): handlingsposter bär motpart (kan vara en enskild person)
  // och sekretessmarkeringar; utlämnandeloggen bär fri text om begäran.
  // Planen, ärendena och förteckningen är läsbara.
  'register_entries',
  'register_disclosures',
  // Deltagarlistor och e-postkampanjer (§ 53.5, § 55): deltagarrader bär
  // e-post och gästens kost/allergi (kan vara art. 9), mottagarrader bär
  // hashade adresser och leveransstatus, spärrlistan maskade adresser,
  // händelseloggen leverantörsdata — inget av det ska nå modellen rått.
  // Kampanjerna själva (`email_campaigns`: text, ämne, status) är läsbara.
  'event_signups',
  'email_campaign_recipients',
  'email_suppressions',
  'email_events',
  // Studenter & talang (§ 54): studentprofiler (namn, e-post, fritext om en
  // privatperson) och intresseanmälningar (meddelanden). Behoven
  // (`talent_needs`) är bolagens egna annonser och förblir läsbara.
  'student_profiles',
  'talent_interests',
  // SPARK (§ 61): råa intervjusvar — fritext och kontaktuppgifter. Registret
  // (aktörer, behov, lösningar, testmiljöer, matchningar) är läsbart med
  // fältmaskning (e-post, telefon, org-nr).
  'spark_interviews',
  'spark_embeddings', // vektorer för innehållslikhet — inget läsvärde (§ 61.7)
  'agent_memory' // agentens tvärsessions-scratchpad (1700000079)
]);

/**
 * Fältnamn som auto-maskas i ALLA kollektioner (case-insensitiv substring).
 * Direkt-PII (e-post, telefon, personnummer), GDPR art. 9 särskild kategori
 * (gender/identifies_as), adress-PII (enskild firma), org-nr och visitor-
 * ip-hash. Speglar svartlistan i `lib/ai/context.ts` (§ 9.3, § 10.2).
 */
export const PII_FIELD_PATTERNS: readonly string[] = [
  'password',
  'tokenkey',
  'token_key',
  'session_token', // compass-besökarsession (credential, 1700000039)
  'email',
  'person_nr',
  'personnummer',
  'ssn',
  'phone',
  'telefon',
  'mobil',
  'avatar',
  // GDPR art. 9 — särskild kategori
  'gender',
  'identifies_as',
  // PII för enskild firma / pseudonymiserad PII
  'street_address',
  'postal_code',
  'org_nr',
  // Utskrivet org-nr (de_minimis_unit_orgnr.organisationsnummer) — fångas inte
  // av `org_nr`-substringen. För enskild firma motsvarar det personnummer.
  'organisationsnummer',
  'ip_hash',
  // Bedömning excellens (§ 51.4): manuella svar med grundarnas namn/andel/
  // engagemang och fri motiveringstext — når aldrig modellen.
  'screening_facts',
  // Startupkompassen (§ 23.11): övriga teammedlemmars namn + e-post i fritext
  // (compass_leads.team_members) — tredjeparts-PII, fältmaskas som helhet.
  // Kön på grundare (compass_leads.founder_gender) fångas av `gender` ovan.
  'team_members',
  // Mötesläget (§ 34.6): mötestranskript (notes.transcript) — allt som sades
  // i mötet, även om tredje part. Protokollet (`body`) är fortsatt läsbart.
  'transcript'
];

/** Är kollektionen helt utestängd från agentens query-verktyg? */
export function isDeniedCollection(name: string): boolean {
  return COLLECTION_DENYLIST.has(name);
}

/** Returnerar de fältnamn som ska maskas (matchar ett PII-mönster). */
export function autoMaskFields(fields: { name: string }[]): string[] {
  const masked: string[] = [];
  for (const f of fields) {
    const lower = f.name.toLowerCase();
    if (PII_FIELD_PATTERNS.some((p) => lower.includes(p))) {
      masked.push(f.name);
    }
  }
  return masked;
}

/**
 * Tar bort maskade fält ur en post innan den når modellen. Behåller
 * referensidentitet (samma objekt) när inget ska maskas — billigt no-op.
 */
export function maskRecord(
  record: Record<string, unknown>,
  collection: { maskedFields: readonly string[] }
): Record<string, unknown> {
  const hasExpand = record.expand !== undefined && record.expand !== null;
  if (collection.maskedFields.length === 0 && !hasExpand) return record;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (collection.maskedFields.includes(k)) continue;
    // `expand` bär ANDRA kollektioners poster (t.ex. users → e-post). Deras
    // maskning kan inte slås upp här, så PII-fält strippas namnbaserat och
    // rekursivt — annars är expand en bakväg förbi fältmaskningen.
    out[k] = k === 'expand' ? maskExpanded(v) : v;
  }
  return out;
}

function isPiiFieldName(name: string): boolean {
  const lower = name.toLowerCase();
  return PII_FIELD_PATTERNS.some((p) => lower.includes(p));
}

/** Rekursiv, namnbaserad PII-strippning av expanderade relationer. */
export function maskExpanded(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskExpanded);
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (isPiiFieldName(k)) continue;
    out[k] = v && typeof v === 'object' ? maskExpanded(v) : v;
  }
  return out;
}
