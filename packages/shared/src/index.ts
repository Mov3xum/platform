import type { EducationDocumentKind } from './education-documents';
import type { FileTopic, FileTopicStatus } from './file-topics';
import type { MeetingRequestRef } from './meeting';
import type { ChatMessageAttachment } from './chat-attachments';
import type { WebSearchSourceRef } from './chat-sources';

export type Role =
  | 'admin'
  | 'incubator_lead'
  | 'coach'
  | 'mentor'
  | 'partner'
  | 'startup_member'
  | 'observer';

export const ALL_ROLES: Role[] = [
  'admin',
  'incubator_lead',
  'coach',
  'mentor',
  'partner',
  'startup_member',
  'observer'
];

export type StartupPhase =
  | 'paus'
  | 'inflode'
  | 'lead'
  | 'boost_chamber'
  | 'incubation'
  | 'prescale'
  | 'acceleration'
  | 'alumni';

export const ALL_PHASES: StartupPhase[] = [
  'paus',
  'inflode',
  'lead',
  'boost_chamber',
  'incubation',
  'prescale',
  'acceleration',
  'alumni'
];

export type TenantType = 'incubator' | 'partner_org';

export interface Tenant {
  id: string;
  name: string;
  slug: string;
  type: TenantType;
  /** Fallback-timpris för Vinnova-rapportering (CLAUDE.md §0 reporting). */
  default_hourly_rate_sek?: number;
}

export interface UserProfile {
  id: string;
  tenant: string;
  name: string;
  email: string;
  roles: Role[];
  linked_startups: string[];
}

export type FounderGender = 'kvinna' | 'man' | 'icke_binar' | 'uppger_ej';

export interface Startup {
  id: string;
  tenant: string;
  name: string;
  description: string;
  phase: StartupPhase;
  irl_level: number;
  next_step?: string;
  owner?: string;
  coaches: string[];
  status: 'active' | 'alumni' | 'paused' | 'rejected';
  // Befintliga PB-fält (saknades tidigare i TS-typen)
  tags?: string;
  sprint_x_json?: SprintXScore;
  sector?: string;
  pitch?: string;
  team_size?: number;
  next_milestone?: string;
  accent?: string;
  org_nr?: string;
  kommun?: string;
  bolagsform?: string;
  industri?: string;
  intagsdatum?: string;
  avslutsdatum?: string;
  bolag_status?: string;
  // Movexum Bolagslista-fält (migration 1700000061)
  idea_name?: string;
  case_type?: string;
  status_completion_pct?: number;
  company_registered_at?: string;
  contacted_at?: string;
  /** PII — får aldrig finnas med i AI-prompts (CLAUDE.md § 9.3). */
  phone?: string;
  signed_incubator_agreement?: boolean;
  signed_incubator_agreement_at?: string;
  signed_nda?: boolean;
  signed_nda_at?: string;
  /** GDPR art. 9 särskild kategori — ej i AI-prompts. */
  founder_gender?: FounderGender;
  potential_bc_case?: boolean;
  /** GDPR art. 9 särskild kategori — ej i AI-prompts. */
  founder_identifies_as?: string;
  signed_bc_agreement?: boolean;
  signed_bc_agreement_at?: string;
  preliminary_exit?: string;
  is_deeptech?: boolean;
  meets_excellence_criteria?: boolean;
  inflow_source?: string;
  approved_state_aid_art22?: boolean;
  area?: string;
  signed_vinnova_incubation_approval?: boolean;
  signed_vinnova_incubation_approval_at?: string;
  approved_de_minimis?: boolean;
  sent_to?: string;
  register_notes?: string;
  is_regional?: boolean;
  signed_partner_agreement?: boolean;
  signed_partner_agreement_at?: string;
  // Vinnova lägesredovisning (migration 1700000101)
  sni_code?: string;
  sni_description?: string;
  vinnova_focus?: VinnovaFocus;
  state_aid_start_at?: string;
  vinnova_funding_end_at?: string;
}

// ─── Vinnova/Tillväxtverket-rapportering ─────────────────────────────────────
// Datamodell för lägesredovisning (excellent inkubator). Se
// docs/reporting/vinnova-tillvaxtverket-djupanalys.md.

/** Vinnovas sju affärsinriktningar (lägesredovisningens rullgardin). */
export type VinnovaFocus =
  | 'agro'
  | 'industriell_teknik'
  | 'life_science'
  | 'miljo_energi'
  | 'mjukvara_ict'
  | 'upplevelseindustri'
  | 'ovrigt';

/** Statsstödsgrund per period (Art. 22 GBER eller de minimis). */
export type StateAidBasis = 'art22' | 'de_minimis';

/** Tidpostens insatstyp — styr om värdet räknas som inkubator- eller verifieringstjänst. */
export type ServiceActivityKind = 'incubation' | 'verification' | 'admin';

export type ServiceCostType = 'verification' | 'external_service' | 'other';

/** Vinnovas fyra readiness-axlar (IRL 1–9). KTH:s sex axlar: se kth-irl.ts. */
export type ReadinessAxis = 'crl' | 'tmrl' | 'brl' | 'srl';

export interface ServiceTimeEntry {
  id: string;
  tenant: string;
  startup: string;
  user?: string;
  activity_kind: ServiceActivityKind;
  hours: number;
  /** Timpris för denna post; saknas → tenant-default. */
  hourly_rate_sek?: number;
  occurred_on: string;
  note?: string;
  source: 'manual' | 'import_excel' | 'task_rollup' | 'other';
  created: string;
  updated: string;
  expand?: {
    startup?: { id: string; name: string };
    user?: { id: string; display_name?: string };
  };
}

export interface StartupServiceCost {
  id: string;
  tenant: string;
  startup: string;
  cost_type: ServiceCostType;
  supplier?: string;
  invoice_ref?: string;
  amount_sek: number;
  incurred_on: string;
  allocation_note?: string;
  /** Strategiskt — exkluderas från AI-kontext (jfr capital_rounds.notes). */
  notes?: string;
  source: 'manual' | 'import_excel' | 'accounting' | 'other';
  created: string;
  updated: string;
  expand?: { startup?: { id: string; name: string } };
}

export interface StartupReadinessAssessment {
  id: string;
  tenant: string;
  startup: string;
  assessed_at: string;
  crl?: number;
  tmrl?: number;
  brl?: number;
  srl?: number;
  /** KTH IRL — teknik, IPR, finansiering (migration 1700000193). */
  trl?: number;
  iprl?: number;
  frl?: number;
  /** Motivering per KTH-axel (`IrlAxisNotes`, personnummer-sanerad). */
  axis_notes?: Record<string, string> | null;
  /** Datum då målgruppskriterier senast kontrollerades. */
  criteria_checked_at?: string;
  assessed_by?: string;
  note?: string;
  created: string;
  updated: string;
  expand?: { startup?: { id: string; name: string } };
}

export interface StartupStateAidPeriod {
  id: string;
  tenant: string;
  startup: string;
  basis: StateAidBasis;
  sni_code?: string;
  valid_from: string;
  valid_to?: string;
  note?: string;
  created: string;
  updated: string;
  expand?: { startup?: { id: string; name: string } };
}

export interface StartupPhaseHistory {
  id: string;
  tenant: string;
  startup: string;
  phase: StartupPhase;
  entered_at: string;
  exited_at?: string;
  note?: string;
  created_by?: string;
  created: string;
  updated: string;
  expand?: {
    startup?: { id: string; name: string };
    created_by?: { id: string; display_name?: string; email: string };
  };
}

export interface Partner {
  id: string;
  tenant: string;
  name: string;
  type: 'investor' | 'corporate' | 'public' | 'academic' | 'other';
  contact_user?: string;
  notes?: string;
}

export interface ModuleDefinition {
  id: string;
  title: string;
  description: string;
  rolesAllowed: Role[];
  route: string;
}

export type ToolCategory =
  | 'ai_per_startup'
  | 'ai_system_wide'
  | 'education'
  | 'template'
  | 'checklist';

/**
 * Ett modell-id hos Mistral, t.ex. `mistral-large-latest`. Vilka id:n som är
 * giltiga avgörs av modellkatalogen (apps/web/src/lib/ai/models.ts), som
 * följer Mistrals egen modellista — därför en sträng och ingen fast lista.
 */
export type ToolModel = string;

export type ToolOutputFormat = 'markdown' | 'json' | 'text';

// EU-baserade källor som AI-agenter kan hämta live-data från.
// Whitelisten upprätthålls i `apps/web/src/lib/ai/web.ts`.
export type WebSourceKey =
  | 'breakit'
  | 'sifted'
  | 'di_digital'
  | 'vinnova'
  | 'eic'
  | 'almi';

export type ToolRunStatus =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'assigned'
  | 'in_progress'
  | 'ready_for_review'
  | 'approved'
  | 'rejected';

export interface ToolRunThreadEntry {
  user: string;
  role: 'coach' | 'founder' | 'system';
  at: string;
  text: string;
}

// Chat-mode (1700000057): en tool_run = en chatt-session.
// `messages` lagrar hela samtalet; `output_md` behålls bakåtkompatibelt
// och speglar senaste assistant-content.
export interface ToolRunAttachmentRef {
  pb_file: string; // PocketBase-filnamn (för signerad URL)
  mime: string;
  filename: string; // originalnamn för visning
  size_bytes: number;
  extracted_text_bytes?: number; // PDF/text — hur mycket text vi matade in i prompten
}

// Referens till en agent-genererad fil (PPTX/XLSX/DOCX/PDF) som sparats i
// ägarens privata `user_files` och bifogats ett assistant-svar. UI:t renderar
// en nedladdnings-chip; nedladdning sker via en kortlivad fil-token.
export interface GeneratedFileRef {
  user_file_id: string;
  filename: string;
  mime: string;
  doc_kind: UserFileDocKind;
  size_bytes: number;
  // Kompakt, deterministiskt genererad SVG-förhandsgranskning av dokumentets
  // första sida (brandat omslag + glimt av innehållet). Låter chatten visa en
  // inline-preview utan att rastrera Office-filer. Sanerad/escapad vid
  // generering; cappad i storlek. Valfri (bakåtkompatibelt).
  preview_svg?: string;
  // Dokumentets struktur är sparad med filen, så det kan öppnas, läsas och
  // redigeras direkt i chatten utan nedladdning (§ 64). Saknas på dokument
  // skapade innan det fanns — de kan bara laddas ned.
  editable?: boolean;
  // Dokumentets version när referensen skapades (ökar vid varje ändring).
  rev?: number;
  // Dokumentets titel (kortets rubrik).
  title?: string;
  // Presentationens omslag (§ 17.3): det kortet i chatten behöver för att rita
  // framsidan som den ser ut i filen — foto, logotyp, etikett och undertitel.
  // Bara verksamhetstext och id:n; bilderna hämtas av den inloggade via de
  // tenant-scopade proxyerna.
  cover?: DocumentCoverRef;
}

export interface DocumentCoverRef {
  subtitle?: string;
  eyebrow?: string;
  // Omslagsfotot ur bildbanken (comm_resources-id), om presentationen har ett.
  photo_id?: string;
  // Logotypen för mörk yta — samma bild som filen bär (§ 66).
  logo?: { url: string; width: number; height: number };
}

// Inline-visualisering (diagram och/eller nyckeltalskort) renderad
// deterministiskt server-side som brandad SVG och bifogad ett assistant-svar.
// Visas i full bredd i chatten och kan laddas ned som PNG/JPEG (rastreras
// klient-side). Ingen ny dataväg — innehållet kommer från verktygssvar
// agenten redan sett i samma konversation. Escapad vid rendering; cappad
// i storlek.
export interface InlineVisualRef {
  id: string;
  kind: 'chart' | 'stats';
  title?: string;
  svg: string;
  width: number;
  height: number;
}

// Ett verktygssteg agenten utförde under en turn. Live-streamas till UI:t
// medan turen körs och persisteras på assistant-meddelandet så återöppnade
// trådar visar vad agenten gjorde. Allt är PII-fritt (kollektion, fältnamn,
// resultatstorlek) — aldrig användarvärden, filtervärden eller fältdata.
export interface AgentActivityStep {
  tool: string; // funktionsnamn, t.ex. 'query_collection'
  label: string; // svensk etikett, t.ex. 'Läser bolagsdata'
  detail?: string; // hur steget körs, t.ex. 'summa av amount_sek per startup · filter på date'
  ok?: boolean; // utfall (sätts när steget är klart)
  result?: string; // vad steget gav, t.ex. '14 grupper · 37 rader'
  ms?: number; // körtid i ms
}

// Kvitto på en SKRIVNING agenten utförde (eller försökte utföra) under en
// turn. Byggs DETERMINISTISKT server-side av verktygsresultatet — aldrig av
// modellens text — och persisteras på assistant-meddelandet. UI:t renderar
// "Utfört i systemet" så att användaren ser det faktiska utfallet även om
// modellen formulerar sig fel (§ 33.4). PII-fritt: verktygsetikett, utfall,
// skrivlagrets felmeddelande, post-id:n och en intern länk.
export interface AgentActionReceipt {
  tool: string;
  label: string;
  /** true = skrivlagret bekräftade skrivningen. false = INGET sparades. */
  ok: boolean;
  /** Skrivlagrets fel när ok=false (cappat). */
  error?: string;
  /** Kort beskrivning av vad som skrevs, t.ex. "Bokslut · 1 post · april 2026". */
  summary?: string;
  /** Varning vid delvis lyckat (t.ex. schema-drift eller misslyckad återläsning). */
  warning?: string;
  /** Intern länk för att kontrollera resultatet (t.ex. /arshjul?item=<id>). */
  href?: string;
  /** Skapade/ändrade post-id:n. */
  record_ids?: string[];
}

// Godkännandefråga från agenten (verktyget `request_approval`): agenten vill
// utföra en KRITISK åtgärd och väntar på användarens beslut. UI:t renderar en
// Godkänn/Avbryt-knapp på assistant-meddelandet; beslutet skickas som nästa
// user-tur ("Godkänn"/"Avbryt"). Bara en per assistant-tur.
export interface ApprovalRequestRef {
  /** Kort beskrivning av exakt vad som utförs vid godkännande. */
  summary: string;
}

export interface ToolRunMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  attachments?: ToolRunAttachmentRef[];
  // Bilagor som användaren laddade upp direkt i chatten (/chatt, user-turn).
  // Extraherad text sparas (sanerad, inom tråd-budget) så senare turer kan
  // läsa filen igen — se `chat-attachments.ts`.
  chat_attachments?: ChatMessageAttachment[];
  // Webbkällor för detta (assistant-)turn: de som söktes fram i turen och de
  // äldre som svaret hänvisar till. Numrerade per tråd (chat-sources.ts).
  sources?: WebSearchSourceRef[];
  // Agent-genererade dokument knutna till detta (assistant-)turn.
  generated_files?: GeneratedFileRef[];
  // Inline-visualiseringar (diagram/nyckeltal) knutna till detta (assistant-)turn.
  visuals?: InlineVisualRef[];
  // Verktygssteg agenten utförde för detta (assistant-)turn.
  steps?: AgentActivityStep[];
  // Kort underlag ur turens verktygsresultat (assistant) — matas in igen i
  // senare turer så följdfrågor inte börjar om (chat-memory.ts). Skickas
  // aldrig till webbläsaren.
  tool_context?: string;
  // Turen avbröts av användaren (stoppknappen) — texten är det som hann skrivas.
  stopped?: boolean;
  // Deterministiska kvitton på SKRIVNINGAR i detta (assistant-)turn — sanningen
  // om vad som faktiskt sparades, oberoende av modellens text (§ 33.4).
  actions?: AgentActionReceipt[];
  // Godkännandefråga (assistant): agenten väntar på Godkänn/Avbryt innan en
  // kritisk åtgärd utförs. Renderas som knappar när meddelandet är senast.
  approval_request?: ApprovalRequestRef;
  // Möteskort (assistant, § 34): agenten har förberett mötesläget (verktyget
  // `start_meeting`). UI:t renderar en "Starta mötet"-knapp — inspelningen
  // startas ALLTID av ett mänskligt klick, aldrig av agenten själv.
  meeting_request?: MeetingRequestRef;
  model?: string; // modell som producerade detta turn (assistant)
  tokens_in?: number;
  tokens_out?: number;
  // Antal modellanrop i turen (1 + ett per verktygssteg). Förklarar varför
  // tokens_in är mångfalt större än svaret (§ 9.6/§ 28). Saknas på äldre turer.
  api_calls?: number;
  cost_usd?: number;
  at: string; // ISO
  error?: string;
}

export type KnowledgeSourceKind = 'note' | 'file' | 'compass' | 'irl' | 'milestone';

export interface KnowledgeSourceRef {
  kind: KnowledgeSourceKind;
  id: string;
}

// Per-agent kunskapsbas (referensmaterial). En rad = en uppladdad fil knuten
// till en `tools`-agent. Texten extraheras/sanering/cachas vid uppladdning
// (`extracted_text`) och injiceras i prompten vid varje körning. Migration
// 1700000080.
export interface ToolKnowledge {
  id: string;
  tenant: string;
  tool: string;
  title?: string;
  filename: string;
  mime?: string;
  size_bytes?: number;
  file?: string; // PB-filnamn
  extracted_text?: string;
  char_count?: number;
  redacted?: boolean;
  sort_order?: number;
  created_by?: string;
  created: string;
  updated: string;
}

// Loggas i tool_runs.input.knowledge_used per körning (EU AI Act art. 13 —
// transparens om vilket referensmaterial som matade svaret).
export interface KnowledgeSourceUsed {
  id: string;
  title: string;
  char_count: number;
}

export interface Tool {
  id: string;
  tenant: string;
  key: string;
  name: string;
  description?: string;
  category: ToolCategory;
  icon?: string;
  // Agentens roll/scope — går i Mistral SYSTEM-rollen, alltid bakom den
  // immutabla säkerhetspreamblen. Skilt från prompt_template (datamall i
  // USER-meddelandet). Bara admin/incubator_lead får sätta det.
  system_prompt?: string;
  prompt_template?: string;
  model?: ToolModel;
  // Valfri kvalitetsrubrik (Fas 3). När satt grader-poängsätts svaret mot
  // rubriken och agenten reviderar vid underkänt (människa-i-loopen kvar).
  verify_rubric?: string;
  requires_startup: boolean;
  roles_allowed: Role[];
  output_format?: ToolOutputFormat;
  active: boolean;
  // Live-källor som hämtas in i prompten via {{web.<key>}}-tokens.
  // Tom array eller saknas = ingen web-fetch (default).
  web_sources?: WebSourceKey[];
  created_by?: string;
  created: string;
  updated: string;
}

export interface ToolRun {
  id: string;
  tenant: string;
  tool: string;
  startup?: string;
  activity?: string;
  triggered_by: string;
  status: ToolRunStatus;
  input?: Record<string, unknown>;
  output_md?: string;
  output_json?: Record<string, unknown>;
  model?: string;
  tokens_in?: number;
  tokens_out?: number;
  cost_estimate_usd?: number;
  error?: string;
  started_at?: string;
  completed_at?: string;
  // Assignment-fält (1700000049)
  assigned_to?: string;
  assigned_by?: string;
  deadline?: string;
  instruction?: string;
  knowledge_sources?: KnowledgeSourceRef[];
  thread?: ToolRunThreadEntry[];
  // Versionering
  parent_run?: string;
  version?: number;
  // Chat-mode (1700000057)
  messages?: ToolRunMessage[];
  attachments?: string[]; // PB-filnamn
  created: string;
  updated: string;
  expand?: {
    tool?: Tool;
    startup?: { id: string; name: string };
    triggered_by?: { id: string; display_name?: string; email: string };
    assigned_to?: { id: string; display_name?: string; email: string };
    assigned_by?: { id: string; display_name?: string; email: string };
    parent_run?: ToolRun;
  };
}

// ── Persistenta dashboard-chatt-trådar (migration 1700000083) ─────────
// Strikt ägaren-bara konversationer på /chatt med CRUD (fäst/arkivera/
// radera). `messages` återanvänder ToolRunMessage[]. `summary` är ett
// trådscopat minne som injiceras vid återöppning.
export type ChatThreadStatus = 'active' | 'archived';

export interface ChatThread {
  id: string;
  tenant: string;
  owner: string;
  title?: string;
  status?: ChatThreadStatus;
  pinned?: boolean;
  agent?: string;
  messages?: ToolRunMessage[];
  summary?: string;
  last_message_at?: string;
  model?: string;
  tokens_in?: number;
  tokens_out?: number;
  cost_estimate_usd?: number;
  deleted_at?: string;
  created: string;
  updated: string;
}

// ── Personliga filer (migration 1700000085) ──────────────────────────
// Strikt ägaren-bara filarkiv (/filer). Genererade dokument
// (agent_generated) och egna uppladdningar. Bara ägaren ser raderna.
export type UserFileSource = 'agent_generated' | 'upload';
export type UserFileDocKind = 'pptx' | 'xlsx' | 'docx' | 'pdf' | 'other';

export interface UserFile {
  id: string;
  tenant: string;
  owner: string;
  file?: string; // PB-filnamn
  filename: string;
  mime?: string;
  size_bytes?: number;
  source: UserFileSource;
  doc_kind?: UserFileDocKind;
  chat_thread?: string;
  tool_run?: string;
  // AI-kategorisering (migration 1700000110, CLAUDE.md § 24).
  topic?: FileTopic;
  topic_status?: FileTopicStatus;
  topic_confidence?: number; // 0..1, AI:ns självskattade säkerhet (transparens)
  startup?: string; // valfri bolagskoppling (relation) för "Bolag"-vyn
  categorized_at?: string;
  // RAG: sökbar i ägarens egen chatt via search_my_files (migration 1700000120–121, § 27).
  extracted_text?: string;
  indexed?: boolean;
  chunk_count?: number;
  // Dokumentets struktur + versioner (migration 1700000230, § 64). `spec` är
  // det renderaren byggde filen av; skrivs bara av servern efter validering.
  spec?: unknown;
  spec_rev?: number;
  spec_history?: unknown;
  created: string;
  updated: string;
}

// ── Djupa jobb / subagent-orkestrering (migration 1700000084) ─────────
// Bakgrundskörningar som planerar och fan-out:ar read-only sub-körningar
// (mirror av §16.7) och syntetiserar ett UTKAST i en chatt-tråd. Aldrig
// auto-publicering — människa-i-loopen (EU AI Act art. 14).
export type DeepJobStatus =
  | 'queued'
  | 'planning'
  | 'running'
  | 'aggregating'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export interface DeepJobSubtask {
  id: string;
  goal: string;
  kind: 'research' | 'compile' | 'document';
}

export interface DeepJob {
  id: string;
  tenant: string;
  owner: string;
  thread: string;
  instruction: string;
  status: DeepJobStatus;
  plan?: DeepJobSubtask[];
  progress?: number;
  subtask_runs?: string[];
  tokens_in?: number;
  tokens_out?: number;
  cost_estimate_usd?: number;
  error?: string;
  started_at?: string;
  completed_at?: string;
  created: string;
  updated: string;
}

// ── AI usage telemetry (migration 1700000058) ────────────────────────
// Logg-rad per Mistral-anrop. Aggregeras på /insights för totalt
// kostnads-/tokenutfall över alla ytor (toolbox, dashboard-chatt,
// startup-chatt, i18n-pipeline, workshops).
export type AiUsageSurface =
  | 'toolbox'
  | 'tool_chat'
  | 'dashboard_chat'
  | 'startup_chat'
  | 'intl'
  | 'suggestions'
  | 'workshop_run'
  | 'connector_chat'
  | 'deep_chat';

export interface AiUsageEvent {
  id: string;
  tenant: string;
  user: string;
  surface: AiUsageSurface;
  model: string;
  tokens_in: number;
  tokens_out: number;
  cost_estimate_usd: number;
  tool_run?: string;
  error?: string;
  created: string;
  updated: string;
  expand?: {
    user?: { id: string; display_name?: string; email?: string; roles?: string[] };
    tool_run?: ToolRun;
  };
}

// ── Explicit kvalitetsfeedback (migration 1700000070) ────────────────
// 👍/👎 + valfri orsak per assistant-turn i en tool_run. Driver
// förbättrings-loopen (CLAUDE.md §9.10): /insights aggregerar 👎-rate
// per verktyg och listar senaste 👎 med orsak som review-kö.
export type ToolRunFeedbackRating = 'up' | 'down';

export interface ToolRunFeedback {
  id: string;
  tenant: string;
  tool_run: string;
  tool?: string;
  user: string;
  message_index: number;
  rating: ToolRunFeedbackRating;
  reason?: string;
  created: string;
  updated: string;
  expand?: {
    tool?: Tool;
    user?: { id: string; display_name?: string; email?: string };
    tool_run?: ToolRun;
  };
}

export type WorkshopStatus = 'draft' | 'active' | 'archived';

export type WorkshopAudience =
  | 'admin'
  | 'incubator_lead'
  | 'coach'
  | 'mentor'
  | 'startup_member'
  | 'observer';

export type WorkshopBlockType =
  | 'exercise'
  | 'video'
  | 'question'
  | 'ai_chat'
  | 'ai_pipeline'
  | 'coach_review'
  | 'commit_document'
  | 'summary'
  | 'image'
  | 'test'
  | 'instruction';

export interface WorkshopBlockOption {
  id: string;
  text: string;
  isCorrect?: boolean;
}

export interface WorkshopBlock {
  id: string;
  type: WorkshopBlockType;
  title: string;
  instructions?: string;
  video_url?: string;
  image_url?: string;
  desired_result?: string;
  question_type?: 'single' | 'multiple';
  options?: WorkshopBlockOption[];
  required?: boolean;
  // ai_pipeline-specific fields — set by coach in WorkshopBlockBuilder
  pipeline_system_prompt?: string;
  pipeline_model?: string;
  pipeline_output_key?: string;
  pipeline_requires_key?: string;
}

export interface WorkshopModule {
  id: string;
  title: string;
  description?: string;
  blocks: WorkshopBlock[];
}

export interface WorkshopArea {
  id: string;
  tenant: string;
  name: string;
  image?: string;
  created: string;
  updated: string;
}

export interface Workshop {
  id: string;
  tenant: string;
  area?: string;
  image?: string;
  key: string;
  title: string;
  goal?: string;
  instructions?: string;
  status: WorkshopStatus;
  version: string;
  audience_roles: WorkshopAudience[];
  ai_system_prompt?: string;
  output_requirements?: string;
  modules?: WorkshopModule[];
  content_blocks: WorkshopBlock[];
  source_tool?: string;
  created_by?: string;
  active: boolean;
  created: string;
  updated: string;
  expand?: {
    area?: WorkshopArea;
  };
}

export type WorkshopAssignmentStatus = 'planned' | 'in_progress' | 'done';

export interface WorkshopAssignment {
  id: string;
  tenant: string;
  workshop: string;
  startup: string;
  assigned_by: string;
  owner?: string;
  status: WorkshopAssignmentStatus;
  due_date?: string;
  activity?: string;
  /** Fritext-instruktion till bolaget (CLAUDE.md § 18.4). */
  instructions?: string;
  /** Inbjudna Movexum-resurser (user-id:n) som medarbetar på tilldelningen. */
  collaborators?: string[];
  /** Kopplat möte (incubator_events-id). */
  meeting?: string;
  progress_json?: Record<string, unknown>;
  answers_json?: Record<string, unknown>;
  takeaway_json?: Record<string, unknown>;
  artifacts_json?: Record<string, unknown>;
  ai_thread_json?: Array<Record<string, unknown>>;
  started_at?: string;
  completed_at?: string;
  last_saved_at?: string;
  created: string;
  updated: string;
  expand?: {
    workshop?: Workshop;
    startup?: { id: string; name: string };
    assigned_by?: { id: string; display_name?: string; email: string };
    owner?: { id: string; display_name?: string; email: string };
    collaborators?: Array<{ id: string; display_name?: string; email: string }>;
    meeting?: IncubatorEvent;
  };
}

// ── Onboarding (digital introduktion för nya bolag) ──────────────────────────
// Byggs av staff under /education/onboarding (samma byggar-mönster som
// workshops) och kan sättas som DEFAULT per tenant → visas då för varje aktivt
// bolag som inte slutfört den. Informativa moduler om Movexum + inkubatortiden.
// Ingen AI-inferens → riskklass minimal (CLAUDE.md § 10.1). Se § 25.

export type OnboardingStatus = 'draft' | 'active' | 'archived';

export type OnboardingBlockType =
  | 'text'
  | 'video'
  | 'image'
  | 'acknowledge'
  | 'question'
  | 'quiz';

export interface OnboardingBlockOption {
  id: string;
  text: string;
  isCorrect?: boolean;
}

export interface OnboardingBlock {
  id: string;
  type: OnboardingBlockType;
  title: string;
  /** Brödtext/innehåll som visas för bolaget (text/acknowledge m.fl.). */
  body?: string;
  video_url?: string;
  image_url?: string;
  question_type?: 'single' | 'multiple';
  options?: OnboardingBlockOption[];
  /** Måste slutföras innan bolaget kan markera onboardingen som klar. */
  required?: boolean;
}

export interface OnboardingModule {
  id: string;
  title: string;
  description?: string;
  blocks: OnboardingBlock[];
}

export interface OnboardingFlow {
  id: string;
  tenant: string;
  title: string;
  /** Inledande text på onboardingens startvy. */
  intro?: string;
  status: OnboardingStatus;
  /** Endast ett flöde per tenant kan vara default (enforce:as i server-action). */
  is_default: boolean;
  active: boolean;
  modules?: OnboardingModule[];
  created_by?: string;
  created: string;
  updated: string;
}

export type OnboardingProgressStatus = 'in_progress' | 'completed';

export interface OnboardingProgress {
  id: string;
  tenant: string;
  flow: string;
  startup: string;
  status: OnboardingProgressStatus;
  answers_json?: Record<string, unknown>;
  progress_json?: Record<string, unknown>;
  activity?: string;
  started_at?: string;
  completed_at?: string;
  completed_by?: string;
  created: string;
  updated: string;
  expand?: {
    flow?: OnboardingFlow;
    startup?: { id: string; name: string };
  };
}

// ── Utbildningsdokument (PDF/Excel/PowerPoint/Word) tilldelade bolag ──────────
// Staff laddar upp referensdokument under /education/documents och tilldelar dem
// bolag med valfria instruktioner + deadline. Bolaget markerar "slutförd".

export interface EducationDocument {
  id: string;
  tenant: string;
  title: string;
  description?: string;
  file: string;
  doc_kind: EducationDocumentKind;
  mime?: string;
  size_bytes?: number;
  /** Valfri koppling till ett område (workshop_areas), precis som workshops. */
  area?: string;
  uploaded_by?: string;
  created_by?: string;
  created: string;
  updated: string;
  expand?: {
    area?: WorkshopArea;
  };
}

export type EducationDocumentAssignmentStatus = 'assigned' | 'completed';

export interface EducationDocumentAssignment {
  id: string;
  tenant: string;
  document: string;
  startup: string;
  instructions?: string;
  due_date?: string;
  status: EducationDocumentAssignmentStatus;
  assigned_by?: string;
  completed_by?: string;
  completed_at?: string;
  activity?: string;
  /** Inbjudna Movexum-resurser (user-id:n) som medarbetar på tilldelningen. */
  collaborators?: string[];
  /** Kopplat möte (incubator_events-id). */
  meeting?: string;
  created: string;
  updated: string;
  expand?: {
    document?: EducationDocument;
    startup?: { id: string; name: string };
    assigned_by?: { id: string; display_name?: string; email: string };
    completed_by?: { id: string; display_name?: string; email: string };
    collaborators?: Array<{ id: string; display_name?: string; email: string }>;
    meeting?: IncubatorEvent;
  };
}

export type WorkshopRunStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface WorkshopRun {
  id: string;
  tenant: string;
  assignment: string;
  workshop: string;
  startup: string;
  triggered_by: string;
  status: WorkshopRunStatus;
  input?: Record<string, unknown>;
  output_md?: string;
  model?: string;
  tokens_in?: number;
  tokens_out?: number;
  cost_estimate_usd?: number;
  error?: string;
  started_at?: string;
  completed_at?: string;
  created: string;
  updated: string;
  expand?: {
    assignment?: WorkshopAssignment;
    workshop?: Workshop;
    startup?: { id: string; name: string };
    triggered_by?: { id: string; display_name?: string; email: string };
  };
}

export type StrategyBand = 'wait' | 'discovery' | 'execution';

export type StrategyStatus = 'draft' | 'coach_review' | 'committed' | 'archived';

export interface Strategy {
  id: string;
  tenant: string;
  startup: string;
  workshop_assignment: string;
  status: StrategyStatus;
  recommended_band: StrategyBand;
  position_assessment: string;
  recommendation: string;
  reasoning: string;
  quarterly_milestones: string;
  kill_criteria: string;
  scenarios_json: Record<string, unknown>;
  coach_notes?: string;
  coach_approved_by?: string;
  coach_approved_at?: string;
  committed_at?: string;
  next_recalibration_at?: string;
  gdpr_legal_basis: string;
  deleted_at?: string;
  created: string;
  updated: string;
  expand?: {
    startup?: { id: string; name: string };
    workshop_assignment?: WorkshopAssignment;
    coach_approved_by?: { id: string; display_name?: string; email: string };
  };
}

export type StrategyRevisionType = 'initial' | 'quarterly' | 'coach_override' | 'manual';

export interface StrategyRevision {
  id: string;
  tenant: string;
  strategy: string;
  startup: string;
  revision_type: StrategyRevisionType;
  snapshot_json: Record<string, unknown>;
  change_summary: string;
  ai_output?: string;
  triggered_by: string;
  quarter_number?: number;
  created: string;
  updated: string;
  expand?: {
    strategy?: Strategy;
    startup?: { id: string; name: string };
    triggered_by?: { id: string; display_name?: string; email: string };
  };
}

// ─── Sprint X — bolagsmätning på 4 axlar ─────────────────────────────────────

export type SprintXAxis = 'funding' | 'intl' | 'sustain' | 'team';

export const SPRINT_X_AXES: { id: SprintXAxis; label: string; short: string; accent: string }[] = [
  { id: 'funding', label: 'Finansiering', short: 'Fin', accent: 'yellow' },
  { id: 'intl', label: 'Internationalisering', short: 'Intl', accent: 'cyan' },
  { id: 'sustain', label: 'Hållbarhet', short: 'Håll', accent: 'green' },
  { id: 'team', label: 'Team', short: 'Team', accent: 'purple' }
];

export interface SprintXScore {
  funding: number; // 0-100
  intl: number;
  sustain: number;
  team: number;
}

export interface SprintXCheckin {
  id: string;
  tenant: string;
  startup: string;
  axis: SprintXAxis;
  value_from: number;
  value_to: number;
  note?: string;
  logged_by: string;
  created: string;
  updated: string;
  expand?: {
    startup?: { id: string; name: string };
    logged_by?: { id: string; display_name?: string; email: string };
  };
}

// ─── Missions — uppdrag och flöden ───────────────────────────────────────────

export type MissionStatus =
  | 'draft'
  | 'preparation'
  | 'in_progress'
  | 'review'
  | 'done'
  | 'archived';

export type MissionType =
  | 'workshop'
  | 'sprint_x'
  | 'community'
  | 'report'
  | 'onboarding'
  | 'custom'
  | 'project';

export type MissionParticipantRole = 'lead' | 'contributor' | 'observer';

export interface MissionParticipant {
  user_id: string;
  role: MissionParticipantRole;
  added_at: string;
  added_by: string;
}

export type MissionVisibility = 'tenant' | 'participants';

export interface MissionStage {
  id: string;
  label: string;
  actor?: string; // user id
  time?: string;
  note?: string;
  done: boolean;
}

export interface MissionArtifact {
  id: string;
  name: string;
  size?: string;
  url?: string;
  uploaded_by?: string;
  created?: string;
}

export interface Mission {
  id: string;
  tenant: string;
  title: string;
  type: MissionType;
  status: MissionStatus;
  issuer: string; // user id
  recipients: string[]; // user ids
  mentor?: string;
  startup?: string;
  startups?: string[];
  participants_json?: MissionParticipant[];
  visibility?: MissionVisibility;
  due_date?: string;
  description?: string;
  stages_json: MissionStage[];
  artifacts_json: MissionArtifact[];
  /** Hashtags teamet sattes ihop för (§ 29.7, migration 1700000179) — meriter ur avslutade team. */
  needed_tags?: string[];
  /** Årshjulsposter teamet arbetar med (§ 29.8, migration 1700000212) — målen härleds ur dem. */
  wheel_items?: string[];
  /** Event teamet arbetar med (§ 29.8, migration 1700000212). */
  events?: string[];
  accent?: string;
  created: string;
  updated: string;
  expand?: {
    issuer?: { id: string; display_name?: string; email: string };
    recipients?: Array<{ id: string; display_name?: string; email: string }>;
    mentor?: { id: string; display_name?: string; email: string };
    startup?: { id: string; name: string };
    startups?: Array<{ id: string; name: string }>;
  };
}

// Uppladdad dokumentation kopplad till ett uppdrag (CLAUDE.md § 29,
// migration 1700000133). Ersätter den tidigare artefakt-/länklistan.
export interface MissionDocument {
  id: string;
  tenant: string;
  mission: string;
  title?: string;
  file: string;
  filename?: string;
  mime?: string;
  size_bytes?: number;
  uploaded_by?: string;
  created: string;
  updated: string;
}

// ─── Kommentarer & notiser för samarbete ─────────────────────────────────────

export interface MissionComment {
  id: string;
  tenant: string;
  mission: string;
  author: string;
  body: string;
  mentions: string[];
  parent?: string;
  edited_at?: string;
  deleted?: boolean;
  created: string;
  updated: string;
  expand?: {
    author?: { id: string; display_name?: string; email: string };
    mentions?: Array<{ id: string; display_name?: string; email: string }>;
  };
}

// NotificationKind, LEGACY_NOTIFICATION_KINDS och katalogen bor i
// ./notifications (CLAUDE.md § 50).

export interface NotificationPayload {
  title: string;
  snippet?: string;
  href: string;
}

export interface Notification {
  id: string;
  tenant: string;
  user: string;
  /** En `NotificationKind` — text sedan migration 1700000186 (äldre data kan
   *  bära okända värden; använd `notificationMeta`). */
  kind: NotificationKind | string;
  mission?: string;
  actor?: string;
  comment?: string;
  payload_json: NotificationPayload;
  read_at?: string;
  // Migration 1700000186 (§ 50) — saknas på en instans utan migrationen.
  category?: string;
  priority?: string;
  entity_type?: string;
  entity_id?: string;
  group_key?: string;
  count?: number;
  seen_at?: string;
  latest_at?: string;
  dedupe_key?: string;
  created: string;
  updated: string;
  expand?: {
    actor?: { id: string; display_name?: string; email: string };
    mission?: { id: string; title: string; type: MissionType };
  };
}

// ─── Investerarrelationer ────────────────────────────────────────────────────

export type InvestorWarmth = 'hot' | 'active' | 'tracking' | 'later';

export type InvestorStage = 'pre_seed' | 'seed' | 'series_a' | 'series_b' | 'growth';

export interface Investor {
  id: string;
  tenant: string;
  name: string;
  focus: string[]; // tags: cleantech, impact etc
  ticket_min?: number; // i kr
  ticket_max?: number;
  warmth: InvestorWarmth;
  stage_focus: InvestorStage[];
  contact_user?: string;
  website?: string;
  notes?: string;
  created: string;
  updated: string;
}

export type DealStage = 'intro' | 'meeting' | 'dd' | 'term_sheet' | 'close';

export const DEAL_STAGES: { id: DealStage; label: string }[] = [
  { id: 'intro', label: 'Intro' },
  { id: 'meeting', label: 'Möte' },
  { id: 'dd', label: 'DD' },
  { id: 'term_sheet', label: 'Term sheet' },
  { id: 'close', label: 'Close' }
];

export interface Deal {
  id: string;
  tenant: string;
  startup: string;
  investor: string;
  stage: DealStage;
  amount?: number; // kr
  notes?: string;
  last_activity?: string;
  created: string;
  updated: string;
  expand?: {
    startup?: { id: string; name: string };
    investor?: { id: string; name: string; warmth?: InvestorWarmth };
  };
}

// ─── Events ──────────────────────────────────────────────────────────────────

export type EventType = 'pitch' | 'conference' | 'matching' | 'hack' | 'mingle' | 'workshop' | 'other';

export type EventStatus = 'planned' | 'live' | 'completed' | 'cancelled';

export interface IncubatorEvent {
  id: string;
  tenant: string;
  name: string;
  type: EventType;
  status: EventStatus;
  starts_at: string;
  ends_at?: string;
  location?: string;
  description?: string;
  accent?: string;
  signups_count?: number;
  attended_count?: number;
  leads_count?: number;
  admitted_count?: number;
  /** Årshjulsaktiviteten eventet genomför (migration 1700000194, § 53). */
  wheel_item?: string;
  /** Mål som drivs av aktiviteter (migration 1700000196, § 53.4). */
  goal_indicators?: string[];
  planned_participants?: number;
  completed_at?: string;
  outcome_verdict?: string;
  /** Svarssidans inställningar (migration 1700000203, § 55.11): gästfrågor, maxantal, påminnelser. */
  rsvp_settings?: unknown;
  reminder_unanswered_sent_at?: string;
  reminder_confirmed_sent_at?: string;
  created: string;
  updated: string;
}

export type EventSignupStage =
  | 'invited'
  | 'declined'
  | 'waitlist'
  | 'signup'
  | 'attended'
  | 'meeting'
  | 'application'
  | 'admitted';

export interface EventSignup {
  id: string;
  tenant: string;
  event: string;
  name: string;
  email?: string;
  organization?: string;
  stage: EventSignupStage;
  startup?: string;
  notes?: string;
  /** Kontakt i kontaktboken (§ 15.2) — mottagare av en inbjudan (§ 53.5). */
  contact?: string;
  invited_at?: string;
  invite_sent_at?: string;
  invite_opened_at?: string;
  responded_at?: string;
  /** Gästens svar på svarssidan (migration 1700000203, § 55.11). */
  plus_ones?: number;
  diet?: string;
  custom_answer?: string;
  checked_in_at?: string;
  /** Kampanjen inbjudan skickades från (§ 55). */
  campaign?: string;
  created: string;
  updated: string;
  expand?: {
    event?: IncubatorEvent;
    startup?: { id: string; name: string };
  };
}

// ─── Rapportering ────────────────────────────────────────────────────────────

export type ReportStatus = 'draft_ai' | 'review' | 'sent' | 'archived';

export type ReportRecipient = 'vinnova' | 'tillvaxtverket' | 'region' | 'kommun' | 'other';

export interface ReportSection {
  id: string;
  name: string;
  state: 'pending' | 'auto' | 'review' | 'done';
  auto: boolean;
  content_md?: string;
}

export interface IncubatorReport {
  id: string;
  tenant: string;
  title: string;
  recipient: ReportRecipient;
  recipient_label: string;
  status: ReportStatus;
  period_label: string;
  period_start: string;
  period_end: string;
  due_date?: string;
  completion: number; // 0-100
  sections_json: ReportSection[];
  preview_md?: string;
  accent?: string;
  created_by?: string;
  created: string;
  updated: string;
}

// ─── Community & alumni ──────────────────────────────────────────────────────

export type AlumniTag = 'exit' | 'scale' | 'active' | 'mentor' | 'paused';

export interface Alumni {
  id: string;
  tenant: string;
  name: string;
  company?: string;
  exit_year?: number;
  tag: AlumniTag;
  bio?: string;
  contact_email?: string;
  contact_user?: string;
  active_mentor: boolean;
  accent?: string;
  created: string;
  updated: string;
}

// ─── Module groups for rail ──────────────────────────────────────────────────

export interface ModuleGroup {
  label: string;
  modules: string[];
}

export const RAIL_GROUPS: ModuleGroup[] = [
  { label: 'Översikt', modules: ['hem', 'idag', 'mina_moten', 'min_oversikt', 'inkorg', 'min_profil', 'mal', 'arshjul', 'personal', 'filer', 'inflode', 'startupkompassen', 'uppdrag'] },
  { label: 'Portfölj', modules: ['startups', 'kontakter', 'spark', 'talang', 'de_minimis', 'bedomning_excellens', 'impactnavigator', 'exportlab', 'checkar', 'projekt', 'upphandlingar', 'investerare'] },
  { label: 'Innehåll', modules: ['education', 'kommunikation', 'howspace', 'rapporter'] },
  { label: 'System', modules: ['agenter', 'kunskapsbas', 'diarium', 'onskemal', 'installningar'] }
];

/**
 * Moduler som bor som flikar under **Marknadsverktyg** (`/inflode`) i stället
 * för som egna poster i sidmenyn: själva marknadsverktyget (Inbjudningar,
 * Kampanjer, Utvärdering) samt Events och Community. Varje modul behåller sin
 * egen behörighet — railens post "Marknadsverktyg" visas för den som når NÅGON
 * av dem och leder till den första den når (`marketingToolsEntry`). En ren
 * bolagsmedlem når fortfarande Community via sin egen rail (`MEMBER_RAIL`).
 * Startupkompassen är sedan 2026-12 en egen post (`startupkompassen`, § 72).
 */
export const MARKETING_TOOL_MODULES = ['inflode', 'events', 'community'] as const;

/** Prefixet som alla Marknadsverktygets sidor ligger under. */
export const MARKETING_TOOLS_PATH = '/inflode';

/**
 * Railens post för Marknadsverktyg: vart den leder (första modulen användaren
 * når) eller `null` när ingen av modulerna är tillgänglig.
 */
export function marketingToolsEntry(
  canAccess: (moduleId: string) => boolean
): { moduleId: string; href: string } | null {
  for (const id of MARKETING_TOOL_MODULES) {
    if (!canAccess(id)) continue;
    const mod = coreModules.find((m) => m.id === id);
    if (mod) return { moduleId: id, href: mod.route };
  }
  return null;
}

/**
 * Dedikerad navigation för en *ren* `startup_member` (CLAUDE.md § 21bis/§ 22).
 * Bolagsmedlemmar ska INTE se samma vyer som Movexum-personal — de får en egen,
 * kortare rail med bara det som rör det egna bolaget under inkubatorprogrammet.
 * Etiketterna är explicita (oberoende av `ModuleDefinition.title`) så att t.ex.
 * `min_oversikt` heter "Min översikt" för medlemmen men "Mitt bolag" för staff.
 */
export const MEMBER_RAIL: { id: string; label: string }[] = [
  { id: 'min_oversikt', label: 'Min översikt' },
  { id: 'mina_aktiviteter', label: 'Aktiviteter' },
  { id: 'filer', label: 'Filer' },
  { id: 'de_minimis', label: 'De minimis' },
  { id: 'impactnavigator', label: 'Impact Navigator' },
  { id: 'exportlab', label: 'Export Lab' },
  { id: 'community', label: 'Community' }
];

/**
 * Sann när användaren är en *ren* bolagsmedlem — har `startup_member` men ingen
 * staff-/observer-roll. Används för att rendera den dedikerade medlems-railen och
 * för medlems-specifika vy-grenar.
 */
export function isPureStartupMember(roles: Role[] | undefined): boolean {
  if (!roles || roles.length === 0) return false;
  if (!roles.includes('startup_member')) return false;
  const staffOrObserver: Role[] = ['admin', 'incubator_lead', 'coach', 'mentor', 'observer'];
  return !roles.some((r) => staffOrObserver.includes(r));
}

export const coreModules: ModuleDefinition[] = [
  {
    id: 'hem',
    title: 'Översikt',
    description:
      'Organisationens startsida — nyckeltal och diagram över inflöde, portfölj, mål och aktivitet, kommande dagar, anslagstavla, bolagsnytt och omvärldsbevakning.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'observer'],
    route: '/hem'
  },
  {
    id: 'idag',
    title: 'Chatt',
    description: 'AI-dashboardchatt — fråga, sammanställ och delegera till agenter och connectors.',
    rolesAllowed: ALL_ROLES,
    route: '/chatt'
  },
  {
    id: 'mina_moten',
    title: 'Mina möten',
    description:
      'Möten du spelat in i chatten — sammanfattning, beslut och åtgärder som små kort, med protokoll och transkript ett klick bort.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor'],
    route: '/mina-moten'
  },
  {
    id: 'min_oversikt',
    title: 'Mitt bolag',
    description:
      'Bolagsmedlemmens samlade vy — bolagsstatus, de minimis-liggare, tilldelade verktyg och utbildningsdokument samt egna uppgifter.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'observer', 'startup_member'],
    route: '/min-oversikt'
  },
  {
    id: 'mina_aktiviteter',
    title: 'Aktiviteter',
    description:
      'Bolagsmedlemmens aktivitetsvy — tilldelade workshops, dokument och verktyg att öppna och genomföra direkt, med progress som coachen också ser.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'observer', 'startup_member'],
    route: '/mina-aktiviteter'
  },
  {
    id: 'inkorg',
    title: 'Mina uppgifter',
    description: 'Allt som är ditt på ett ställe — uppgifter, aktiviteter, möten, events och notiser att planera och följa upp.',
    rolesAllowed: ALL_ROLES,
    route: '/inkorg'
  },
  {
    id: 'mal',
    title: 'Måluppföljning',
    description:
      'Verksamhetsplanens mål per fokusområde med indikatorer, måltal och kvartalsstatus — beräknade ur data eller manuellt bedömda. Ersätter måluppföljningen i slides.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'observer'],
    route: '/mal'
  },
  {
    id: 'arshjul',
    title: 'Årshjul',
    description:
      'Movexums verksamhetsårshjul — alla återkommande aktiviteter (styrelse/ledning) över året som hjul och tabell. Bygg och styr manuellt eller via chatten; filtrera per kategori, spår och år.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'observer'],
    route: '/arshjul'
  },
  {
    id: 'filer',
    title: 'Filer',
    description: 'Dina genererade och uppladdade filer — bara du ser dem.',
    rolesAllowed: ALL_ROLES,
    route: '/filer'
  },
  {
    id: 'uppdrag',
    title: 'Tvärfunktionella team',
    description:
      'Sätt upp tvärfunktionella team runt ett uppdrag eller projekt. AI:n föreslår Movexum-kollegor utifrån de kompetenser de angett under Mina kompetenser; bjud in roller, kommentera och följ flöden.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'partner', 'startup_member', 'observer'],
    route: '/uppdrag'
  },
  {
    // Id:t är kvar sedan modulen hette "Min profil" — sparade sidmenyer
    // (users.enabled_modules) bär det, och datamigrationer körs inte i drift
    // (§ 63). Byt aldrig id:t; byt titel och sökväg.
    id: 'min_profil',
    title: 'Mina kompetenser',
    description:
      'Dina kompetenser som hashtags med nivå, vad du vill utvecklas inom och hur många team du redan ingår i — underlaget när tvärfunktionella team sätts ihop.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'partner'],
    route: '/mina-kompetenser'
  },
  {
    id: 'inflode',
    title: 'Marknadsverktyg',
    description: 'Inkubatorns marknads- och uppföljningsverktyg — planera Events och bjud in under Inbjudningar, gör utskick under Kampanjer, följ upp med enkäter i Utvärdering (till deltagare, bolag och personal) och vårda nätverket i Community. Hanteras av admin, coach och incubator_lead.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach'],
    route: '/inflode'
  },
  {
    id: 'startupkompassen',
    title: 'Startupkompassen',
    description: 'Inflödet till inkubatorn — fånga, kvalificera och konvertera leads med intag-moduler (quiz, formulär och AI-chattar på publika adresser med QR-kod), följ leads, dashboard och analys. Följer Marknadsverktygets aktivering (§ 72). Hanteras av admin, coach och incubator_lead.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach'],
    route: '/startupkompassen'
  },
  {
    id: 'startups',
    title: 'Startups',
    description: 'Bolagöversikt: profil, fas, team, milstolpar, avtal.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'observer', 'startup_member'],
    route: '/startups'
  },
  {
    id: 'de_minimis',
    title: 'De minimis',
    description:
      'Stöd av mindre betydelse per bolag — rullande treårssummor mot takbeloppen, varningar och försäkran inför ny stödansökan.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'observer', 'startup_member'],
    route: '/de-minimis'
  },
  {
    id: 'upphandlingar',
    title: 'Upphandlingar',
    description:
      'Upphandlingar och excellens-insatser för bolagen — ladda upp underlaget, följ avrop, milstolpar och slutrapporter enligt uppföljningsregler, och utvärdera leverantören.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'observer'],
    route: '/upphandlingar'
  },
  {
    id: 'bedomning_excellens',
    title: 'Bedömning excellens',
    description:
      'Förscreening av ett bolag mot art. 22 GBER / de minimis och Vinnovas målgrupp — hämtar grunddata, bokslut och ägarbild från Roaring (valfritt org-nr eller portföljbolag) och visar JA/NEJ/OKÄNT per kriterium med vad som saknas. Underlag för controllern, inget beslut.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach'],
    route: '/bedomning-excellens'
  },
  {
    id: 'checkar',
    title: 'Stödcheckar',
    description:
      'Digitala stödcheckar (excellens, resa, AI-verktyg …) som bolagen ansöker om: digital ansökningsmall med signering, bedömning med kompletteringar, finansiering per projekt/arbetspaket och automatisk de minimis-/kapitalbokföring vid beslut.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'observer', 'startup_member'],
    route: '/checkar'
  },
  {
    id: 'projekt',
    title: 'Projekt',
    description:
      'Projekt och arbetspaket som stöd tas ur (Vinnova Excellens, TVV, EoI …) med budget, upparbetning och kassabok över beviljade checkar.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'observer'],
    route: '/projekt'
  },
  {
    id: 'spark',
    title: 'SPARK – energimatchning',
    description:
      'Regional behovs- och innovationsdatabas inom energi: intervjuer och anmälningar via ett adaptivt formulär, register över behov, lösningar och testmiljöer, förklarbar matchning och TRL-bedömning inför acceleratorprogrammet. Partner (högskola, kommuner) registrerar och sprider — allt går via Movexum.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'observer', 'partner'],
    route: '/spark'
  },
  {
    id: 'talang',
    title: 'Studenter & talang',
    description:
      'Matchning mellan studenter och bolag: bolagen publicerar behov (exjobb, praktik, deltid, anställning, projekt), studenter registrerar profil på en publik sida, Movexum granskar och mäklar. Deterministisk matchning på hashtags — ingen AI bedömer studenter.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'observer'],
    route: '/talang'
  },
  {
    id: 'kontakter',
    title: 'Kontaktbok',
    description:
      'Movexums gemensamma kontaktbok — externa kontakter med interna ägare. Be ägaren om bekräftelse att använda en kontakt för ett syfte och dela den med ett bolag via systemet. Lägg in manuellt, importera eller via chatten.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'observer'],
    route: '/kontakter'
  },
  {
    id: 'investerare',
    title: 'Investerarrelationer',
    description: 'Deal flow + investerarkort med fokus, ticket size och historik.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'partner'],
    route: '/investerare'
  },
  {
    id: 'events',
    title: 'Events',
    description: 'Eventflöde, trattanalys och ROI per event.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'observer'],
    route: '/inflode/events'
  },
  {
    id: 'community',
    title: 'Community',
    description: 'Alumni, mentorer och nätverk runt portföljen.',
    rolesAllowed: ALL_ROLES,
    route: '/inflode/community'
  },
  {
    id: 'impactnavigator',
    title: 'Impact Navigator',
    description:
      'AI-stödd hållbarhetsanalys per bolag (CLAUDE.md § 56): väsentliga ESG-aspekter, kompletteringsfrågor, slutanalys med risker, möjligheter och greenwashing-risker, samt versionerade uppdateringar. Beslutsstöd för coachen — människan granskar väsentligheten och slutanalysen.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'observer', 'startup_member'],
    route: '/impactnavigator'
  },
  {
    id: 'exportlab',
    title: 'Export Lab',
    description:
      'AI-stödd internationaliseringsanalys per bolag (CLAUDE.md § 58): exportprofil och marknadsurval (Uppsala, Born Global, CAGE), informationsgap, en första exportplan med inträdesform, regelverk, kulturell spelbok och affärsförutsättningar per marknad — kopplad till bolagets KTH IRL. Beslutsstöd för coachen — människan granskar marknaderna och planen.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'observer', 'startup_member'],
    route: '/exportlab'
  },
  {
    id: 'diarium',
    title: 'Diarium & arkiv',
    description:
      'Diarium, informationshanteringsplan och arkivförteckning (CLAUDE.md § 60): handlingar registreras automatiskt när de blir allmänna, med diarienummer, kontrollsumma, sekretessmarkering och gallringsfrist. Granskningsvyn visar vad som saknas inför en arkivtillsyn.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'observer'],
    route: '/diarium'
  },
  {
    // Personal (CLAUDE.md § 72) — personalregister, ledighet, friskvård,
    // introduktion, policyer, dokument, arbetsmiljö och medarbetarsamtal.
    // Rollen ger bara tillgång till modulen; vad var och en ser avgörs i
    // lagret (personen själv, närmaste chef, utpekad HR-ansvarig).
    id: 'personal',
    title: 'Personal',
    description:
      'Din anställning på ett ställe: semester och frånvaro, friskvård, policyer, introduktion, dokument, arbetsmiljö och medarbetarsamtal. HR-ansvariga har personalregistret och godkännanden.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor'],
    route: '/personal'
  },
  {
    id: 'onskemal',
    title: 'Önskemål & buggar',
    description:
      'Intern backlog: lägg upp kort med buggar, önskemål om nya funktioner, ändringar och frågor per del av plattformen. Ledningen svarar och klarmarkerar.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'observer'],
    route: '/onskemal'
  },
  {
    id: 'education',
    title: 'Utbildning',
    description: 'Spår per Sprint X-axel: finansiering, hållbarhet, internationalisering, team.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'startup_member'],
    route: '/education'
  },
  {
    // Kommunikationsportalen (CLAUDE.md § 62) — varumärke, mallar som öppnar
    // chatten med rätt agent, kanaler, AI-märkning av bild/PDF och
    // uppladdat material (comm_resources, staff/observer-RLS).
    id: 'kommunikation',
    title: 'Kommunikation',
    description:
      'Kommunikationsportalen: grafisk profil, mallar och AI-agenter som skapar presentationer, rapporter, brev och texter i Movexums profil, kanaler och AI-märkning.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'observer'],
    route: '/kommunikation'
  },
  {
    // Howspace (CLAUDE.md § 59) — Movexums workspaces i Howspace samlade på
    // en sida med ett klick in i rätt workspace (SSO mot Howspace). Läser
    // det integrationen synkat (integration_records, staff/observer-RLS).
    id: 'howspace',
    title: 'Howspace',
    description:
      'Era workspaces i Howspace (program, workshops, kohort-lärande) med deltagarstatistik och direktlänkar. Inloggningen sker med SSO direkt mot Howspace.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'observer'],
    route: '/howspace'
  },
  {
    id: 'rapporter',
    title: 'Rapportering',
    description: 'Auto-rapporter till Vinnova, Tillväxtverket och region — granska och skicka.',
    rolesAllowed: ['admin', 'incubator_lead'],
    route: '/rapporter'
  },
  {
    id: 'agenter',
    title: 'AI-agenter',
    description: 'AI-agenter, mallar och checklistor för startupstöd. Tilldela bolag för att synliggöra rätt agent i rätt kontext.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'startup_member'],
    route: '/toolbox'
  },
  {
    id: 'kunskapsbas',
    title: 'Kunskapsbas',
    description:
      'Organisationens AI-kunskapsbas — ladda upp Movexum-material (processer, mallar, policys, rapporter, presentationer) så chatten kan svara på frågor om verksamheten och koppla det mot databasen.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor'],
    route: '/kunskapsbas'
  },
  {
    id: 'insights',
    // Bor sedan 2026-09 under Inställningar → AI-analys (ingen egen rail-post;
    // id:t finns kvar för sparade enabled_modules-listor).
    title: 'AI-analys',
    description:
      'Hur AI:n används i din organisation — körningar, tokens, kostnad, kvalitetsfeedback och miljöpåverkan.',
    rolesAllowed: ['admin', 'incubator_lead'],
    route: '/installningar/ai-analys'
  },
  {
    // Bor sedan 2026-09 under Inställningar → Integrationer (ingen egen
    // rail-post; id:t finns kvar för sparade enabled_modules-listor och
    // för coach/medlem, som når sina personliga integrationer på
    // /integrationer — sidan redirectar admin/incubator_lead till fliken).
    id: 'integrationer',
    title: 'Integrationer',
    description: 'Anslut externa tjänster och bygg din organisations unika digitala miljö.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'startup_member'],
    route: '/installningar/integrationer'
  },
  {
    // Användaradministrationen bor under Inställningar (sektion "Användare");
    // modulen finns kvar för `canAccessModule`-kompatibilitet men visas inte
    // som egen rail-post (Inställningar-hubben länkar dit).
    id: 'anvandare',
    title: 'Användare',
    description: 'Hantera plattformsanvändare — roller, bolagskoppling, åtkomst och lösenord.',
    rolesAllowed: ['admin', 'incubator_lead'],
    route: '/installningar/anvandare'
  },
  {
    id: 'installningar',
    title: 'Inställningar',
    description: 'Användare, moduler, AI-inställningar, varumärke och drift.',
    rolesAllowed: ['admin', 'incubator_lead'],
    route: '/installningar'
  },
  // ── Legacy-alias för bakåtkompatibilitet — visas EJ i rail. ──────────────
  // Existerande sidor använder dessa IDs i `canAccessModule(roles, 'toolbox')`,
  // så vi behåller dem som dolda entries.
  {
    id: 'dashboard',
    title: 'Dashboard',
    description: 'Legacy redirect till /chatt.',
    rolesAllowed: ALL_ROLES,
    route: '/chatt'
  },
  {
    id: 'toolbox',
    title: 'AI-agenter',
    description: 'Legacy alias för AI-agenter.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'mentor', 'startup_member'],
    route: '/toolbox'
  },
  {
    id: 'onboarding',
    title: 'Onboarding',
    description: 'Digital onboarding för nya bolag i inkubatorn.',
    rolesAllowed: ['admin', 'incubator_lead', 'startup_member'],
    route: '/onboarding'
  },
  {
    id: 'activity_feed',
    title: 'Aktivitetsfeed',
    description: 'Global feed med alla aktiviteter och agentkörningar.',
    rolesAllowed: ALL_ROLES,
    route: '/aktivitet'
  },
  {
    id: 'partners',
    title: 'Partners',
    description: 'Partner-organisationer och deras engagemang.',
    rolesAllowed: ['admin', 'incubator_lead', 'coach', 'partner'],
    route: '/partners'
  }
];

// ─── Re-export av brand-tokens (TS-spegel av tokens.css) ─────────────────────
// Låter server-side dokumentgenerering (lib/documents/brand.ts) hämta
// brand-färgerna från källan-av-sanning istället för att hårdkoda hex.
export { movexumPalette, typography as brandTypography } from './design/tokens';

// ─── Workshop/utbildning-hjälpare (ren logik, enhetstestad) ──────────────────
export * from './chat-memory';
export * from './chat-sources';
export * from './workshop';
export * from './onboarding';
export * from './education-documents';
// ─── De minimis-modul (ren beräkningslogik, enhetstestad) ────────────────────
export * from './de-minimis';
export * from './excellence-screening';
export * from './excellence-facts';
export * from './excellence-requests';
export * from './excellence-history';
// ─── Årshjul (ren domän-/geometrilogik, enhetstestad) ────────────────────────
export * from './annual-wheel';
export * from './agreements';
export * from './reporting';
// ─── Startupkompassen — quiz-poängsättning (ren logik, enhetstestad) ─────────
export * from './compass-quiz';
export * from './compass-quiz-ai';
export * from './file-topics';
// ─── Kompetenstaxonomi (tvärfunktionella team, ren logik, enhetstestad) ──────
export * from './competences';
export * from './competence-tags';
export * from './competence-profile';
export * from './survey';
export * from './survey-starters';
// ─── AI-miljöpåverkan (tokens → CO₂e/vatten, ren logik, enhetstestad) ────────
export * from './ai-impact';
export * from './voice';
export * from './chat-attachments';
export * from './compass-authoring';
export * from './compass-layout';
export * from './compass-contact';
export * from './compass-help-text';
export * from './compass-i18n';
export * from './login-branding';
// ─── Mötesläge i chatten (ren möteslogik, enhetstestad, § 34) ────────────────
export * from './meeting';
export * from './meeting-segmenter';
export * from './audio-level';
export * from './audio-pcm';
export * from './greeting';
// ─── Modulåtkomst per användare (allow-lista + rollstandard, enhetstestad) ───
export * from './module-access';
import { isToggleableModule, resolveEnabledModules } from './module-access';

/** Togglebara modul-id:n som minst en av rollerna tillåter (rail-ordning). */
export function allowedModuleIdsForRoles(roles: readonly Role[] | undefined): string[] {
  const set = new Set(roles ?? []);
  return coreModules
    .filter((m) => isToggleableModule(m.id) && m.rolesAllowed.some((r) => set.has(r)))
    .map((m) => m.id);
}

/**
 * Användarens effektiva allow-lista (§ 36.3) — `resolveEnabledModules` med
 * rollens tillåtna moduler ur `coreModules` som fallback när ingen lista är
 * lagrad. Används av sessionen och användaradministrationen (samma regel).
 */
export function resolveUserModules(input: {
  roles: readonly Role[] | undefined;
  stored?: unknown;
  legacyDisabled?: unknown;
}): string[] {
  return resolveEnabledModules({ ...input, allowedForRoles: allowedModuleIdsForRoles(input.roles) });
}
export * from './event-time';
export * from './event-participants';
export * from './event-checklist';
export * from './content-items';
export * from './event-invitations';
export * from './event-rsvp';
export * from './email-campaigns';
export * from './email-render';
export * from './email-media';
export * from './email-suppression-import';
export * from './marketing-chat';
export * from './org-posts';
export * from './home';
export * from './home-insights';
export * from './followup-rules';
export * from './metrics';
export * from './goals';
export * from './goal-activities';
export * from './mission-activities';
export * from './goals-import';
export {
  SURVEY_TEMPLATES as COMPASS_SURVEY_TEMPLATES,
  aggregateSurvey as aggregateCompassSurvey
} from './compass-survey';
export type { SurveyTemplate as CompassSurveyTemplate } from './compass-survey';
export {
  COMPASS_PURPOSES,
  COMPASS_PURPOSE_LABELS,
  normalizeCompassPurpose,
  isSurveyModule,
  SURVEY_SUBJECT_KINDS,
  SURVEY_SUBJECT_KIND_LABELS,
  normalizeSurveySubjectKind,
  isValidSurveySubjectId,
  SURVEY_SUBJECT_PARAM,
  SURVEY_SCALE_MIN,
  SURVEY_SCALE_MAX,
  SURVEY_TEXT_MAX,
  validateSurveyAnswer,
  findSurveyTemplate,
  satisfiedShare
} from './compass-survey';
export type {
  CompassPurpose,
  SurveySubjectKind,
  SurveyTemplateQuestion,
  SurveyAnswerRow,
  SurveyQuestionLike,
  SurveyQuestionAggregate,
  SurveyAggregate
} from './compass-survey';
export * from './procurement';
export * from './contacts';
export * from './contact-groups';
export * from './feedback';
export * from './chat-feedback';
export * from './impact-navigator';
export * from './impact-prompts';
export * from './impact-inputs';
export * from './impact-mock';
export * from './impact-lease';
export * from './analysis-lease';
export * from './model-json';
export * from './export-lab';
export * from './export-lab-prompts';
export * from './export-lab-inputs';
export * from './export-lab-mock';
export * from './compass-start-page';
export * from './talent';
export * from './kth-trl';
export * from './spark';
export * from './spark-matching';
export * from './spark-import';
export * from './spark-ai';
export * from './agent-memory';
export * from './funding';
export * from './support-checks';
export * from './hr-calendar';
export * from './hr';
export * from './hr-import';
export * from './hr-flows';
export * from './hr-reviews';
export * from './hr-payroll';
export * from './notifications';
import type { NotificationKind } from './notifications';

// ─── Tenant-bred kunskapsbas (migrationer 1700000118–119, § 26) ──────────────
/** En uppladdad kunskapsbas-fil (tenant-bred, EJ per-agent som tool_knowledge). */
export interface OrgKnowledge {
  id: string;
  tenant: string;
  title?: string;
  filename: string;
  mime?: string;
  size_bytes?: number;
  file?: string;
  extracted_text?: string;
  char_count?: number;
  redacted?: boolean;
  /** Ämnesetikett (samma taxonomi som FileTopic i file-topics.ts). */
  topic?: string;
  /** True när chunkning + embeddings (RAG-index) byggts. */
  indexed?: boolean;
  chunk_count?: number;
  /** Reserverat för framtida SharePoint-sync (extern fil-id/eTag). */
  source_ref?: string;
  created_by?: string;
  created: string;
  updated: string;
}

/** Ett embeddat textstycke ur en OrgKnowledge-källa (RAG-index). */
export interface OrgKnowledgeChunk {
  id: string;
  tenant: string;
  source: string;
  chunk_index?: number;
  text?: string;
  embedding?: number[];
  token_count?: number;
  created: string;
  updated: string;
}
export * from './kth-irl';
export * from './excellence-irl';
export * from './program-stages';

export * from './user-activity';
export * from './howspace';
export * from './records-register';
export * from './comm-portal';
export * from './tender-redaction';
export * from './redaction-suggestions';
export * from './redaction-assistant';
export * from './sfs-law';
