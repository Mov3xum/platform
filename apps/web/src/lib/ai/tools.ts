import 'server-only';
import { DOMAIN_WRITE_TOOLS } from './write-receipt';
import type PocketBase from 'pocketbase';
import {
  composeFilter,
  getExposedCollection,
  maskRecord,
  searchableTextFields,
  type ExposedCollection
} from './schema';
import { rankCandidates, significantTokens } from './fuzzy';
import { AGG_OPS, computeAggregate, type AggOp } from './aggregate';
import type { MistralToolCall, MistralToolDefinition } from './mistral';
import { dispatchMarketingTool, marketingToolDefinitions, marketingToolLabel } from './marketing-tools';
import { searchOrgKnowledge, searchUserFiles, renderKnowledgeHits } from './rag';
import { logAiUsage } from './usage';
import { runWebSearch } from './web-search';
import { formatWebSearchForModel, MAX_WEB_SEARCHES_PER_TURN } from './web-search-parse';
import { escFilter } from '@/lib/pb-filter';
import { sanitizePersonnummer } from '@/lib/import/crm-excel';
import {
  type ApprovalRequestRef,
  type GeneratedFileRef,
  type InlineVisualRef,
  type MeetingRequestRef,
  type WebSearchSourceRef,
  registerSources,
  MAX_MEETING_TITLE,
  MEETING_KIND_LABELS,
  normalizeMeetingCounterpart,
  normalizeMeetingKind,
  FILE_TOPIC_IDS,
  isFileTopic,
  ANNUAL_WHEEL_TAG_IDS,
  COMPASS_FLOW_TYPES,
  COMPASS_INPUT_TYPES,
  MAX_COMPASS_CHOICES,
  GOAL_FOCUS_AREAS,
  GOAL_KINDS,
  GOAL_LEVELS,
  GOAL_OWNER_TEAMS,
  GOAL_STATUSES,
  GOAL_INDICATOR_UNITS,
  METRIC_KEYS,
  METRIC_DEFINITIONS,
  COMPASS_SURVEY_TEMPLATES,
  AGENT_MEMORY_CATEGORIES,
  AGENT_MEMORY_CATEGORY_IDS,
  agentMemoryCategoryLabel,
  inferAgentMemoryCategory,
  normalizeAgentMemoryCategory,
  resolveAgentMemoryCategory,
  type AgentMemoryCategory,
  ORG_POST_AUDIENCE_LABELS,
  ALL_SURVEY_STARTER_TEMPLATES,
  starterTemplateRef,
  type OrgPostAudience,
  type OrgPostKind
} from '@platform/shared';

/** Standardmallarna för enkäter som chatten kan utgå från (§ 53.3, § 72). */
const SURVEY_STARTER_REFS = ALL_SURVEY_STARTER_TEMPLATES.map((t) => starterTemplateRef(t.key));
import { validateDocumentSpec } from '@/lib/documents';
import { validateChart, validateKpis } from '@/lib/documents/validate';
import { renderInlineVisual } from './visuals';
import { describeStepArgs } from './step-detail';
import { getTemplate, listTemplateSummaries, TEMPLATE_IDS } from '@/lib/documents/templates';
import { createGeneratedDocument, exportDocumentToFile, loadDocumentState, saveDocumentRevision } from '@/lib/documents/store.server';
import { extractAndIndexUserFile } from '@/lib/user-files-index.server';
import { isCommAgentKey } from '@/lib/documents/photo-policy';
import { EXPORT_FORMAT_NAME, exportFormatsFor, isExportFormat } from '@/lib/documents/export';
import { applyDocumentOps, documentForModel, sheetTooLargeForAgent } from '@/lib/documents/doc-edit';
import { sheetFormulaErrors } from '@/lib/documents/sheet-edit';
import type { DocumentSpec } from '@/lib/documents/types';
import {
  agentWritableFields,
  agentCreatableCollections,
  createActivity,
  updateActivityField,
  updateStartupField,
  createAnnualWheelSeries,
  updateAnnualWheelItemField,
  schemaDriftMessage,
  createCompassModule,
  addCompassQuestion,
  updateCompassModuleField,
  createWorkshop,
  createSurvey,
  assignWorkshop,
  assignEducationDocument,
  createTask,
  moveTask,
  TASK_KINDS,
  createEvent,
  EVENT_TYPES,
  createMissionDraft,
  MISSION_TYPES,
  addStartupKpi,
  addCapitalRound,
  createStartupNote,
  createOrgPost,
  updateOrgPostFields,
  createContact,
  updateContactFields,
  requestContactUse,
  decideContactRequest,
  type ContactChanges,
  createProcurement,
  createProcurementCalloff,
  updateProcurementCalloffFields,
  createFundingProject,
  createSupportCheckType,
  createSupportCheckApplication,
  CAPITAL_TYPES,
  registerDeMinimisSupport,
  FORORDNINGAR,
  scheduleAgent,
  createGoal,
  createGoalIndicator,
  recordGoalStatus,
  currentQuarter,
  goalsPath,
  type AnnualWheelWritableField,
  type CompassModuleWritableField,
  type Actor,
  type StartupWritableField
} from '@/lib/core/write';

const AGENT_MEMORY_COLLECTION = 'agent_memory';
const MAX_MEMORY_KEY = 200;
const MAX_MEMORY_CONTENT = 8000;
const MAX_MEMORY_ROWS = 50;

const MAX_RESULT_ROWS = 50;
const MAX_FIELD_LENGTH = 400;
const MAX_FILTER_LENGTH = 500;
const MAX_SORT_LENGTH = 200;
const MAX_EXPAND_LENGTH = 200;

// read_knowledge_document — listar/läser HELA kunskapsbas-dokument (§ 26).
const ORG_KNOWLEDGE_COLLECTION = 'org_knowledge';
const MAX_DOC_LIST = 50; // dokument som listas i katalog-läget
const MAX_DOC_CHARS = 60_000; // returnerad textbudget per anrop (~15k tokens, prompt-budget)

// search_records / aggregate_collection / describe_collection
const MAX_SEARCH_LIMIT = 20;
const SEARCH_CANDIDATE_FETCH = 100; // kandidater per hämtning innan JS-ranking
const SEARCH_THRESHOLD = 0.4;
const MAX_AGG_SCAN = 500; // rader describe_collection får skanna för distinkta värden
const AGG_PAGE = 500; // PB:s max perPage — sidstorlek vid aggregerings-paginering
const MAX_AGG_ROWS = 5000; // hård tak-radmängd för aggregering (10 sidor, robusthet § 10)
const MAX_DISTINCT_VALUES = 40;

// render_visual — inline-visualiseringar i chatten (robusthet § 10:
// visuals persisteras i chat_threads.messages som har 2 MB-tak).
const MAX_VISUALS_PER_TURN = 4;
const MAX_VISUAL_SVG_BYTES = 150_000;

// request_approval — godkännandefråga före KRITISK åtgärd (Godkänn-knapp i
// chatten). Sammanfattningen persisteras på meddelandet → cappad.
const MAX_APPROVAL_SUMMARY = 500;

// Verktyg som muterar domändata (eller minnet). När en godkännandefråga redan
// är ställd i turen spärras dessa tills användaren svarat — modellen ska
// avsluta svaret och vänta på Godkänn/Avbryt. Läsverktyg och artefakter
// (generate_document/render_visual) spärras inte. Listan bor i den rena
// `write-receipt.ts` (delas med kvittobyggaren, § 33.4). OBS: detta är
// UX-flödets spärr, inte säkerhetsgränsen — den är och förblir RBAC +
// skrivlagrets whitelist (lib/core/write).

// Display-fält vi försöker läsa ur en expanderad relation när group_by är en
// relation, i prioordning. Bara icke-PII-etiketter (namn/titel) — aldrig
// e-post/telefon/personnr (de maskas ändå uppströms). Faller tillbaka på id.
const GROUP_LABEL_FIELDS = ['name', 'title', 'label'] as const;

/** Etikett för en skalär (icke-relation) grupp-nyckel. */
function scalarGroupLabel(v: unknown): string {
  return v === null || v === undefined || v === '' ? '(tomt)' : String(v);
}

/**
 * Etikett för en relations-grupp: läser name/title/label ur den expanderade
 * posten så att grupperna blir läsbara namn i stället för id:n. Faller tillbaka
 * på det råa id:t om expansionen saknas (t.ex. trasig relation).
 */
function relationGroupLabel(row: Record<string, unknown>, groupBy: string): string {
  const expand = row.expand as Record<string, unknown> | undefined;
  const related = expand?.[groupBy] as Record<string, unknown> | undefined;
  if (related) {
    for (const disp of GROUP_LABEL_FIELDS) {
      const v = related[disp];
      if (typeof v === 'string' && v.trim()) return v;
    }
  }
  const raw = row[groupBy];
  return raw === null || raw === undefined || raw === '' ? '(tomt)' : String(raw);
}

// Systemfält som aldrig är meningsfulla att fuzzy-matcha mot.
const SYSTEM_RECORD_KEYS: ReadonlySet<string> = new Set([
  'id',
  'created',
  'updated',
  'collectionId',
  'collectionName',
  'expand'
]);

// Återanvändbara dokument-sub-scheman (inlineas i generate_document — undviker
// $ref/$defs som Mistral inte alltid resolvar).
const KPIS_SCHEMA = {
  type: 'array',
  description: 'Nyckeltal som stat-kort (max 4 i rad).',
  items: {
    type: 'object',
    properties: {
      label: { type: 'string' },
      value: { type: 'string', description: 'Det stora värdet, t.ex. "2,4 Mkr" eller "37 %".' },
      delta: { type: 'string', description: 'Förändring, t.ex. "+12 %".' },
      trend: { type: 'string', enum: ['up', 'down', 'flat'] },
      caption: { type: 'string' }
    },
    required: ['label', 'value']
  }
} as const;
const CALLOUT_SCHEMA = {
  type: 'object',
  description: 'Färgkodad insikts-/varningsruta.',
  properties: {
    variant: { type: 'string', enum: ['info', 'success', 'warning', 'accent'] },
    title: { type: 'string' },
    body: { type: 'string' }
  },
  required: ['body']
} as const;
const QUOTE_SCHEMA = {
  type: 'object',
  properties: { text: { type: 'string' }, attribution: { type: 'string' } },
  required: ['text']
} as const;
const TABLE_SCHEMA = {
  type: 'object',
  properties: {
    columns: { type: 'array', items: { type: 'string' } },
    rows: { type: 'array', items: { type: 'array', items: {} } },
    emphasizeLastColumn: { type: 'boolean', description: 'Visa proportionella data-barer i sista numeriska kolumnen.' }
  }
} as const;
const CHART_SCHEMA = {
  type: 'object',
  description: 'Diagram — föredra framför långa siffertabeller för trender.',
  properties: {
    type: { type: 'string', enum: ['bar', 'hbar', 'line', 'area', 'pie', 'donut'] },
    title: { type: 'string' },
    unit: { type: 'string', description: 'Enhet på värdeaxeln, t.ex. "kr", "%".' },
    stacked: { type: 'boolean' },
    categories: { type: 'array', items: { type: 'string' } },
    series: {
      type: 'array',
      items: {
        type: 'object',
        properties: { name: { type: 'string' }, values: { type: 'array', items: { type: 'number' } } }
      }
    }
  }
} as const;

// En post i ett dokument: bild (pptx), blad (xlsx) eller avsnitt (docx/pdf).
// Delas av generate_document och edit_document så formen aldrig divergerar.
const SLIDE_ITEM_SCHEMA = {
  type: 'object',
  properties: {
    layout: {
      type: 'string',
      enum: ['title', 'content', 'section', 'table', 'chart', 'kpi', 'quote', 'company', 'photo', 'statement', 'timeline'],
      description:
        '"section" = sektionsdelare, "kpi" = nyckeltalsslide. Mallar med fast uppställning: ' +
        '"company" = presentera ETT bolag (heading = bolagets namn, subheading = en mening om vad bolaget gör, ' +
        'kpis = högst 6 fakta som {label:"Grundat", value:"2023"}, bullets = högst 4 korta punkter; bolagets bild visas till höger) — ' +
        'använd en "company"-bild per bolag när flera bolag presenteras. ' +
        '"photo" = foto bredvid heading + bullets (högst 6) + callout. ' +
        '"statement" = ETT budskap i heading (en mening) på färgad yta, subheading = avsändare/förklaring. ' +
        '"timeline" = steg eller milstolpar: bullets (högst 6) skrivna "Rubrik: beskrivning". ' +
        'Mallarna visar bara de fält som nämns här — tabell och diagram hör hemma på en vanlig bild.'
    },
    heading: { type: 'string' },
    subheading: { type: 'string' },
    bullets: { type: 'array', items: { type: 'string' } },
    kpis: KPIS_SCHEMA,
    callout: CALLOUT_SCHEMA,
    quote: QUOTE_SCHEMA,
    table: TABLE_SCHEMA,
    chart: CHART_SCHEMA,
    notes: { type: 'string' },
    photo: {
      type: 'string',
      description:
        'Bildens foto: id för ett foto i bildbanken (som i `photo_ids`) eller "none" för ingen bild. Utelämna för att låta ' +
        'plattformen välja. Användaren kan ha valt foto i dokumentpanelen — BEHÅLL fältet oförändrat när du ersätter en bild.'
    },
    order: {
      type: 'array',
      items: { type: 'string', enum: ['kpis', 'bullets', 'callout', 'quote', 'chart', 'table'] },
      description:
        'Blockens ordning på bilden när den avviker från standard (kpis, bullets, callout, quote, chart, table). ' +
        'Användaren kan ha dragit blocken till en annan plats — BEHÅLL fältet oförändrat när du ersätter en bild, ' +
        'och ändra det bara när användaren ber om en annan ordning. På en bild med diagram och punkter betyder ' +
        '"chart" före "bullets" att diagrammet står till vänster.'
    }
  },
  required: ['layout']
} as const;
// Stilen på celler i ett kalkylblad (§ 70). Färger: bara hex ur Movexums palett.
const CELL_STYLE_SCHEMA = {
  type: 'object',
  properties: {
    bold: { type: 'boolean' },
    italic: { type: 'boolean' },
    underline: { type: 'boolean' },
    color: { type: 'string', description: 'Textfärg, hex ur Movexums palett (t.ex. "#121212", "#4a7d4a", "#d67e47").' },
    fill: { type: 'string', description: 'Fyllning, hex ur paletten (t.ex. "#f4f4f5", "#d9eddd", "#f8f1da", "#f2f2f2").' },
    align: { type: 'string', enum: ['left', 'center', 'right'] },
    wrap: { type: 'boolean' },
    format: { type: 'string', enum: ['general', 'number', 'currency', 'percent', 'date', 'text'] },
    decimals: { type: 'integer', description: 'Antal decimaler 0–6.' },
    border: { type: 'string', description: 'Kantlinjer: bokstäver ur "tblr" (top, bottom, left, right).' }
  }
} as const;
const SHEET_ITEM_SCHEMA = {
  type: 'object',
  description:
    'Ett blad är ett rutnät som i Excel. RAD 1 är rubrikraden (kolumnernas `label`); `rows[0]` är RAD 2, `rows[1]` rad 3 osv. ' +
    'Kolumnerna heter A, B, C … i ordning. En cell är ett tal, en text eller en FORMEL: en sträng som börjar med "=" med engelska ' +
    'funktionsnamn och komma mellan argument, t.ex. "=SUM(B2:B10)", "=B2/C2", "=IF(C2>0,B2/C2,0)", "=VLOOKUP(A2,Priser!A:C,3,FALSE)". ' +
    'RÄKNA ALDRIG SJÄLV summor, andelar, medelvärden eller skillnader — skriv en formel, så stämmer bladet även när användaren ändrar ett tal. ' +
    'Procent lagras som andel (0.25 = 25 %) i en kolumn med type "percent". Datum skrivs "ÅÅÅÅ-MM-DD". ' +
    'En summarad läggs som en vanlig sista rad med formler (formatera den med `formats`).',
  properties: {
    name: { type: 'string', description: 'Bladets namn (högst 31 tecken). Andra blad pekar på det i formler: Budget!B2.' },
    kpis: KPIS_SCHEMA,
    columns: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string', description: 'Rubriken i rad 1.' },
          type: {
            type: 'string',
            enum: ['text', 'number', 'currency', 'percent', 'date'],
            description: 'Kolumnens talformat: number = tusentalsavgränsat, currency = kr, percent = andel som procent.'
          },
          width: { type: 'integer', description: 'Bredd i bildpunkter (valfritt, 40–600).' }
        },
        required: ['label']
      }
    },
    rows: { type: 'array', items: { type: 'array', items: {} }, description: 'Rader med värden i kolumnordning (tal som tal, inte som text).' },
    formats: {
      type: 'array',
      description: 'Cellformat per område, t.ex. [{"range":"A6:D6","bold":true,"border":"t"},{"range":"D2:D5","format":"percent","decimals":1}].',
      items: {
        type: 'object',
        properties: { range: { type: 'string', description: 'T.ex. "A1:D1", "B2" eller "C:C".' }, ...CELL_STYLE_SCHEMA.properties },
        required: ['range']
      }
    },
    header: { type: 'boolean', description: 'false = rad 1 är en vanlig rad (fri uppställning utan rubrikrad). Default true.' },
    freeze_columns: { type: 'integer', description: 'Antal låsta kolumner från vänster (0–3).' }
  },
  required: ['name', 'columns', 'rows']
} as const;
const SECTION_ITEM_SCHEMA = {
  type: 'object',
  properties: {
    heading: { type: 'string' },
    level: { type: 'integer', enum: [1, 2, 3] },
    paragraphs: { type: 'array', items: { type: 'string' } },
    bullets: { type: 'array', items: { type: 'string' } },
    kpis: KPIS_SCHEMA,
    callout: CALLOUT_SCHEMA,
    quote: QUOTE_SCHEMA,
    table: TABLE_SCHEMA,
    chart: CHART_SCHEMA
  }
} as const;

/**
 * Bygger Mistral-tool-definitionerna för en chatt-session. Tar emot
 * vilken actor som ska köra dem så att skrivverktyg bara exponeras
 * när actor är en agent — och då filtrerade till agentens whitelist
 * (`lib/core/write/writable-fields.ts`). UI-vägen använder formulär
 * för skrivning, så `user`-actorn får bara read-only här.
 *
 * Det delade skrivlagret är källan av sanning: även om en LLM skulle
 * gissa fram ett extra fält i `update_startup_field` blockerar kärnan
 * det innan något skrivs. Tool-schemat är hint för modellen, inte
 * säkerhetsgränsen.
 */
export interface BuildToolsOptions {
  actor?: Actor;
  /**
   * Exponera agentens tvärsessions-minne. `memory_read` läggs till när
   * detta är true; `memory_write` bara när actor dessutom är en agent
   * (interaktiv staff-chatt). Sätt bara true för staff-drivna körningar —
   * collectionens API-regler är staff-only (migration 1700000079).
   */
  includeMemory?: boolean;
  /**
   * Exponera `generate_document` (PPTX/XLSX/DOCX/PDF). Bara för agent-actor
   * i en interaktiv yta där en människa laddar ned/granskar utkastet. Filen
   * sparas i ägarens `user_files` (strikt ägaren-bara) och bifogas svaret.
   */
  includeDocuments?: boolean;
  /**
   * Exponera domänskriv-verktyg (update_startup_field, create_startup_activity,
   * update_activity_field). Default: true när actor är en agent (interaktiv
   * staff-chatt med människa-i-loopen). Sätt false för autonoma körningar
   * (djupa jobb) som får läsa + generera dokument men ALDRIG mutera domändata
   * (§ 16.3 människa-i-loopen).
   */
  includeWrites?: boolean;
  /**
   * Exponera `web_search` (Mistral Web Search, FR/EU): riktig internetsökning
   * som ett function-verktyg i agent-loopen. Alltid på i den interaktiva
   * chatten (§ 9.8) — modellen söker när frågan kräver det. Autonoma
   * körningar sätter den inte. Sökfrågan är det enda som lämnar plattformen
   * (saneras i web-search.ts).
   */
  includeWebSearch?: boolean;
}

export function buildChatTools(
  collections: ExposedCollection[],
  options: BuildToolsOptions = {}
): MistralToolDefinition[] {
  // OBS: kollektionsnamnen dupliceras MEDVETET inte som enum i varje
  // verktygsschema (~55 namn × 5 verktyg ≈ tusentals prompt-tokens per
  // anrop). Namnen finns i schema-indexet i systemprompten, och dispatchen
  // svarar med hela listan vid okänt namn → självläkande utan kostnaden.
  void collections;
  const tools: MistralToolDefinition[] = [
    {
      type: 'function',
      function: {
        name: 'query_collection',
        description:
          'Frågar en PocketBase-kollektion. Tenant-scope läggs till automatiskt server-side. ' +
          'Filter använder PocketBase-syntax: `field = "x"`, `field > 5`, `field ~ "sök"` (innehåller), ' +
          '`field ?= "x"` (matchar något i multi-relation), `relation.field = "x"`, kombinera med && och ||.',
        parameters: {
          type: 'object',
          properties: {
            collection: {
              type: 'string',
              description:
                'Exakt kollektionsnamn (se kollektionsindexet i din kontext)'
            },
            filter: {
              type: 'string',
              description:
                'PocketBase-filteruttryck (utan tenant — det läggs till automatiskt). ' +
                'Exempel: `name ~ "Enava"`, `phase = "incubation" && irl_level >= 5`. ' +
                'Lämna tomt för alla rader (max 50).'
            },
            sort: {
              type: 'string',
              description:
                'Sortering, t.ex. `-created` eller `name,phase`. Prefix `-` = fallande.'
            },
            limit: {
              type: 'integer',
              description: `Max antal rader (1-${MAX_RESULT_ROWS}, default 20)`,
              minimum: 1,
              maximum: MAX_RESULT_ROWS
            },
            fields: {
              type: 'string',
              description:
                'Komma-separerad lista av fält att hämta. Lämna tomt för alla. ' +
                'Använd `expand.relation.field` för utökade relationer.'
            },
            expand: {
              type: 'string',
              description:
                'Komma-separerade relationer att expandera, t.ex. `startup,investor`.'
            }
          },
          required: ['collection']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'count_collection',
        description:
          'Räknar antalet rader i en kollektion som matchar ett filter. Tenant-scope läggs till automatiskt.',
        parameters: {
          type: 'object',
          properties: {
            collection: {
              type: 'string',
              description:
                'Exakt kollektionsnamn (se kollektionsindexet i din kontext)'
            },
            filter: {
              type: 'string',
              description: 'PocketBase-filteruttryck (tenant läggs till automatiskt)'
            }
          },
          required: ['collection']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'search_records',
        description:
          'Hittar poster via FRITEXT — tolerant mot felstavning, ordföljd och ' +
          'extra ord. Använd detta FÖRST när användaren nämner en sak vid namn ' +
          '(bolag, workshop, person, dokument) i stället för att gissa ett exakt ' +
          'query_collection-filter. Returnerar de mest sannolika träffarna med en ' +
          'score (1.0 = exakt). Tenant-scope och PII-maskning läggs på automatiskt.',
        parameters: {
          type: 'object',
          properties: {
            collection: {
              type: 'string',
              description:
                'Exakt kollektionsnamn att söka i (se kollektionsindexet i din kontext)'
            },
            query: {
              type: 'string',
              description:
                'Användarens egna ord, t.ex. "workshop 1 internationalisering" eller ' +
                '"enava". Behöver inte vara exakt stavat.'
            },
            limit: {
              type: 'integer',
              description: `Max antal träffar (1-${MAX_SEARCH_LIMIT}, default 8)`,
              minimum: 1,
              maximum: MAX_SEARCH_LIMIT
            }
          },
          required: ['collection', 'query']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'describe_collection',
        description:
          'Beskriver en kollektions fält och giltiga enum-värden. Använd INNAN du ' +
          'filtrerar på status, fas e.d. så du filtrerar på rätt värde (t.ex. ' +
          '"active", inte "aktiv"). Ange `field` för att även få de distinkta ' +
          'värden som faktiskt förekommer i ett fält.',
        parameters: {
          type: 'object',
          properties: {
            collection: {
              type: 'string',
              description:
                'Exakt kollektionsnamn att beskriva (se kollektionsindexet i din kontext)'
            },
            field: {
              type: 'string',
              description:
                'Valfritt enkelt fältnamn (inga punkter). Returnerar distinkta ' +
                `värden som förekommer (max ${MAX_DISTINCT_VALUES}).`
            }
          },
          required: ['collection']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'aggregate_collection',
        description:
          'Beräknar summa/snitt/min/max/antal över en kollektion, valfritt ' +
          'grupperat. Använd för totaler och fördelningar i stället för att hämta ' +
          'rader och räkna själv. När `group_by` är ett relationsfält (t.ex. ' +
          '`startup`) returneras gruppen som läsbart NAMN, inte id. Tenant-scope ' +
          'läggs på automatiskt. Om svaret har `incomplete: true` (eller en ' +
          '`warning`) är värdet PARTIELLT — presentera det aldrig som exakt, utan ' +
          'tala om för användaren att det finns fler rader än vad som kunde summeras.',
        parameters: {
          type: 'object',
          properties: {
            collection: {
              type: 'string',
              description:
                'Exakt kollektionsnamn att aggregera (se kollektionsindexet i din kontext)'
            },
            op: {
              type: 'string',
              enum: [...AGG_OPS],
              description: 'Aggregat: count, sum, avg, min eller max'
            },
            field: {
              type: 'string',
              description:
                'Numeriskt fält att aggregera (krävs för sum/avg/min/max; ' +
                'enkelt fältnamn utan punkter). Ignoreras för count.'
            },
            group_by: {
              type: 'string',
              description: 'Valfritt enkelt fält att gruppera per (t.ex. `phase`).'
            },
            filter: {
              type: 'string',
              description: 'Valfritt PocketBase-filter (tenant läggs till automatiskt).'
            }
          },
          required: ['collection', 'op']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'search_knowledge',
        description:
          'Söker i organisationens KUNSKAPSBAS — uppladdat Movexum-material som ' +
          'processbeskrivningar, mallar, policys, rapporter och presentationer ' +
          '(dokument, inte databasrader). Använd detta när användaren frågar om ' +
          'HUR Movexum arbetar, om interna rutiner/processer, om vad som står i ' +
          'ett uppladdat dokument, eller för bakgrund som inte finns i ' +
          'databastabellerna. Kombinera gärna med query_collection: kunskapsbasen ' +
          'ger kontext/process, databasen ger aktuella siffror. Returnerar de mest ' +
          'relevanta textstyckena med källa. Tenant-scope läggs på automatiskt.',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description:
                'Det du vill veta, med användarens egna ord. T.ex. "vår ' +
                'antagningsprocess för boost chamber" eller "mall för kvartalsrapport".'
            },
            topic: {
              type: 'string',
              enum: [...FILE_TOPIC_IDS],
              description:
                'Valfritt ämnesfilter — begränsar sökningen till EN ämnesmapp. ' +
                'Använd när frågan tydligt hör till ett ämne (t.ex. finansiering, ' +
                'juridik) för snabbare och mer precisa träffar.'
            },
            limit: {
              type: 'integer',
              description: 'Max antal textstycken att hämta (1-12, default 6).',
              minimum: 1,
              maximum: 12
            }
          },
          required: ['query']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'read_knowledge_document',
        description:
          'LISTAR dokumenten i organisationens kunskapsbas, ELLER läser HELA ' +
          'innehållet i ETT namngivet dokument — till skillnad från ' +
          'search_knowledge som bara returnerar de mest relevanta textstyckena. ' +
          'Använd detta när användaren refererar till ett SPECIFIKT dokument vid ' +
          'namn ("IRL-matrisen", "vår processbeskrivning") eller ber dig ' +
          'ANALYSERA/SAMMANFATTA ett helt dokument — då räcker inte fragment. ' +
          'Lämna `query` och `document_id` tomma för att se vilka dokument som ' +
          'finns; matcha sedan på namn (`query`) eller läs ett exakt dokument ' +
          '(`document_id`). Långa dokument läses sidvis med `offset`. ' +
          'Tenant-scope läggs på automatiskt.',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description:
                'Dokumentets namn/titel (tolerant mot felstavning). Lämna tomt ' +
                'för att lista alla dokument i kunskapsbasen.'
            },
            document_id: {
              type: 'string',
              description:
                'Exakt dokument-id (från en tidigare listning) — läser hela det ' +
                'dokumentet. Vinner över `query` om båda anges.'
            },
            offset: {
              type: 'integer',
              description:
                'Teckenoffset för långa dokument — fortsätt läsa från denna ' +
                'position (default 0). Använd `next_offset` från föregående svar.',
              minimum: 0
            }
          }
        }
      }
    }
  ];

  // Personliga filer (§ 27) — söker i ÄGARENS egna /filer-uppladdningar. Bara i
  // den interaktiva chatten (agent-actor = den inloggade användaren); read-only.
  // Scope:as till actor.id i dispatchern så ingen kan läsa andras filer.
  // Exponeras alltså aldrig i icke-staff-körningar utan inloggad ägare.
  if (options.actor?.kind === 'agent') {
    // Personal (§ 72) — den inloggades EGNA saldon. Personalkollektionerna är
    // denylistade för de generiska läsverktygen; det här är den kurerade vägen.
    tools.push({
      type: 'function',
      function: {
        name: 'my_hr_balance',
        description:
          'Hämtar den inloggade användarens EGNA saldon under Personal: ' +
          'semesterdagar (totalt, uttagna, bokade, väntar, kvar), friskvårdsbidrag ' +
          '(belopp, godkänt, väntar, kvar) och inlagd semester framåt. Använd när ' +
          'användaren frågar om sin egen semester eller friskvård ("hur många ' +
          'semesterdagar har jag kvar?"). Ger ALDRIG andra personers uppgifter och ' +
          'aldrig sjukfrånvaro. Ansökan, sjukanmälan och kvitton görs av användaren ' +
          'själv under Personal (/personal) — hänvisa dit.',
        parameters: { type: 'object', properties: {} }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'search_my_files',
        description:
          'Söker i ANVÄNDARENS EGNA uppladdade filer i den personliga Filer-ytan ' +
          '(PDF, Excel, text, CSV m.m. som användaren själv laddat upp). Använd när ' +
          'användaren refererar till "mina filer", "i Filer", en sparad ' +
          'rapport/fil de äger, eller vill att du kör mot eget material. INTE för ' +
          'filer som bifogats i chatten — deras text står redan i samtalet ' +
          '("BIFOGADE FILER …"). Bara den ' +
          'inloggade användarens egna filer nås — aldrig andras. Returnerar de mest ' +
          'relevanta textstyckena med filnamn; etiketten visar även filens ' +
          'ämnesmapp och kopplade bolag (t.ex. "[Acme AB · Finansiering] …") när ' +
          'användaren sorterat filen, så du vet vilket bolag/ämne stycket rör.',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'Det du vill veta, med användarens egna ord.'
            },
            topic: {
              type: 'string',
              enum: [...FILE_TOPIC_IDS],
              description:
                'Valfritt ämnesfilter — begränsar sökningen till EN ämnesmapp ' +
                '(samma taxonomi som /filer).'
            },
            limit: {
              type: 'integer',
              description: 'Max antal textstycken att hämta (1-12, default 6).',
              minimum: 1,
              maximum: 12
            }
          },
          required: ['query']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'read_my_file',
        description:
          'LISTAR filerna i ANVÄNDARENS EGNA Filer-yta, ELLER läser HELA innehållet ' +
          'i EN namngiven fil — till skillnad från search_my_files som bara ' +
          'returnerar de mest relevanta textstyckena och som ALDRIG matchar på ' +
          'filnamn. Använd detta så fort användaren nämner en fil vid namn ' +
          '("Idebeskrivning.pptx", "min rapport") ' +
          'eller säger att en fil "ligger i Filer", och när du ska ANALYSERA/' +
          'SAMMANFATTA/BYGGA något utifrån hela filen. Är filen bifogad i chatten ' +
          '("BIFOGADE FILER …" i samtalet) — läs den där i stället, den finns inte i ' +
          'Filer. Lämna `query` och `file_id` ' +
          'tomma för att se vilka filer som finns; matcha sedan på namn (`query`, ' +
          'tolerant mot felstavning) eller läs en exakt fil (`file_id`). Säg ALDRIG ' +
          'att en fil saknas innan du listat filerna med detta verktyg. Svaret ' +
          'anger om filen har text eller inte (PowerPoint/Word/PDF/Excel/text ' +
          'extraheras; bilder saknar text). Bara den inloggade användarens egna ' +
          'filer nås — aldrig andras.',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description:
                'Filens namn (tolerant mot felstavning, understreck och ' +
                'filändelse). Lämna tomt för att lista alla filer.'
            },
            file_id: {
              type: 'string',
              description:
                'Exakt fil-id (från en tidigare listning) — läser hela den ' +
                'filen. Vinner över `query` om båda anges.'
            },
            offset: {
              type: 'integer',
              description:
                'Teckenoffset för långa filer — fortsätt läsa från denna ' +
                'position (default 0). Använd `next_offset` från föregående svar.',
              minimum: 0
            }
          }
        }
      }
    });
  }

  // Webbsökning (alltid på i den interaktiva chatten, § 9.8). Read-only mot
  // externa, publika källor; ingen intern data får läggas i frågan (guidance
  // + sanering). Källorna numreras i ctx.webSources och visas i svaret.
  if (options.includeWebSearch) {
    tools.push({
      type: 'function',
      function: {
        name: 'web_search',
        description:
          'SÖKER PÅ INTERNET (Mistral Web Search, EU) och returnerar ett ' +
          'faktaunderlag med numrerade källor (titel + URL). Använd för ' +
          'det som INTE finns i plattformens databas eller kunskapsbas: ' +
          'nationell/branschstatistik, aktuella nyheter, utlysningar och ' +
          'deadlines, regler och lagar, omvärldsbevakning, publik information om ' +
          'bolag/investerare/konkurrenter, definitioner. Ställ EN tydlig, ' +
          'självständig fråga per anrop (som en sökning), på svenska eller ' +
          'engelska. Kör flera anrop parallellt om frågan har flera delar. ' +
          'VIKTIGT: lägg ALDRIG intern data, anteckningar, siffror ur databasen ' +
          'eller personuppgifter i `query` — bara publika namn/ämnen. Sätt ' +
          'källans nummer i hakparentes efter varje uppgift du använder ("[3]").',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description:
                'Sökfrågan, formulerad som en självständig fråga eller sökning ' +
                '(t.ex. "antal startups i Sverige 2025 statistik").'
            },
            focus: {
              type: 'string',
              description:
                'Valfritt: vad du framför allt vill ha ut (t.ex. "en aktuell ' +
                'siffra med källa och år", "sista ansökningsdag").'
            }
          },
          required: ['query']
        }
      }
    });
  }

  // Skrivverktyg — bara för agenter, och bara när includeWrites inte är
  // explicit false (autonoma djupa jobb stänger av domänskrivning men
  // behåller läsning/dokument). Det delade lagret enforcer:ar whitelist +
  // validering oavsett vad modellen försöker.
  if (options.actor?.kind === 'agent' && options.includeWrites !== false) {
    const startupFields = agentWritableFields('startups');
    if (startupFields.length > 0) {
      tools.push({
        type: 'function',
        function: {
          name: 'update_startup_field',
          description:
            'Uppdaterar ETT fält på en startup. Använd när coachen ber dig ' +
            'notera nästa steg, justera IRL-nivå eller liknande. Varje skrivning ' +
            'loggas i agent_actions och kan rullas tillbaka av staff.',
          parameters: {
            type: 'object',
            properties: {
              startupId: {
                type: 'string',
                description: 'PocketBase-id för bolaget (samma som visas i query_collection-svar)'
              },
              field: {
                type: 'string',
                enum: startupFields,
                description: 'Vilket fält som ska uppdateras'
              },
              value: {
                description:
                  'Nytt värde. För `next_step`: kort fritext (max 500 tecken). ' +
                  'För `irl_level`: heltal 1–9 eller null för att rensa.'
              }
            },
            required: ['startupId', 'field', 'value']
          }
        }
      });
    }

    const activityFields = agentWritableFields('activities');
    if (activityFields.length > 0) {
      tools.push({
        type: 'function',
        function: {
          name: 'update_activity_field',
          description:
            'Uppdaterar ETT fält på en befintlig aktivitet (title, description ' +
            'eller status). Använd för att t.ex. markera en uppgift som klar ' +
            '(status="done") eller justera en notering. Varje skrivning loggas ' +
            'i agent_actions och kan rullas tillbaka av staff.',
          parameters: {
            type: 'object',
            properties: {
              activityId: {
                type: 'string',
                description: 'PocketBase-id för aktiviteten (slå upp via query_collection)'
              },
              field: {
                type: 'string',
                enum: activityFields,
                description: 'Vilket fält som ska uppdateras'
              },
              value: {
                description:
                  'Nytt värde. För `status`: en av planned, in_progress, done, cancelled. ' +
                  'För `title`: kort text (max 200 tecken). För `description`: text (max 2000 tecken).'
              }
            },
            required: ['activityId', 'field', 'value']
          }
        }
      });
    }

    if (agentCreatableCollections().includes('activities')) {
      tools.push({
        type: 'function',
        function: {
          name: 'create_startup_activity',
          description:
            'Skapar en aktivitet (anteckning, möte eller manuellt event) kopplat ' +
            'till en startup. Använd för att logga en sammanfattning av samtalet, ' +
            'en planerad åtgärd eller en mötesnotering. Skapas alltid med staff/agent ' +
            'som ägare och dagens datum.',
          parameters: {
            type: 'object',
            properties: {
              startupId: {
                type: 'string',
                description: 'PocketBase-id för bolaget'
              },
              kind: {
                type: 'string',
                enum: ['manual', 'note', 'meeting'],
                description: 'Typ av aktivitet'
              },
              title: {
                type: 'string',
                description: 'Kort titel (max 200 tecken)'
              },
              description: {
                type: 'string',
                description: 'Längre brödtext (valfritt, max 2000 tecken)'
              }
            },
            required: ['startupId', 'kind', 'title']
          }
        }
      });
    }

    // Årshjul (§ 30) — skapa/uppdatera Movexums verksamhetskalender direkt
    // från chatten. Allt går via det delade skrivlagret (whitelist + tenant +
    // validering + agent_actions-logg). Ingen PII (intern planering).
    tools.push({
      type: 'function',
      function: {
        name: 'create_annual_wheel_item',
        description:
          'Lägger till en aktivitet i Movexums årshjul (verksamhetskalendern). ' +
          'Använd när personalen ber dig planera in aktiviteter (t.ex. "lägg ' +
          'bokslut i april", "LinkedIn-kampanj mars–maj" eller "nyhetsbrev den ' +
          '15:e varje månad"). Perioder anges med end_month/end_day och ' +
          'återkommande aktiviteter med repeat — ett anrop räcker. Hitta ALDRIG ' +
          'på månad/dag/år som användaren inte angett: saknas datum → fråga, ' +
          'eller utelämna month (helårsaktivitet) och säg det. Svaret bär ' +
          '`verified` (posten lästes tillbaka med användarens behörighet) och ' +
          '`href` — länka dit i ditt svar. Vid `ok:false` sparades inget: ' +
          'rätta (t.ex. giltig kategori ur felmeddelandet) och anropa igen.',
        parameters: {
          type: 'object',
          properties: {
            year: { type: 'integer', description: 'Verksamhetsår, t.ex. 2026.' },
            title: { type: 'string', description: 'Aktivitetens namn (max 200 tecken).' },
            month: {
              type: 'integer',
              minimum: 1,
              maximum: 12,
              description: 'Månad 1–12. Utelämna för en helårs-/kvartalsövergripande aktivitet.'
            },
            day: {
              type: 'integer',
              minimum: 1,
              maximum: 31,
              description:
                'Valfri specifik dag 1–31 inom månaden (kräver month). Utelämna för hela månaden.'
            },
            end_month: {
              type: 'integer',
              minimum: 1,
              maximum: 12,
              description:
                'Slutmånad om aktiviteten är en PERIOD/kampanj som löper över tid ' +
                '(t.ex. "kampanj mars–maj"). Utelämna för en punktaktivitet.'
            },
            end_day: {
              type: 'integer',
              minimum: 1,
              maximum: 31,
              description: 'Slutdag inom slutmånaden (kräver end_month). Utelämna = månadens sista dag.'
            },
            repeat: {
              type: 'string',
              enum: ['none', 'monthly', 'bimonthly', 'quarterly', 'yearly'],
              description:
                'Skapar en HEL SERIE i ett anrop när aktiviteten återkommer ' +
                '("nyhetsbrev varje månad", "avstämning varje kvartal", "bokslut ' +
                'varje år"). Anropa INTE verktyget en gång per månad/år — använd ' +
                'det här i stället. `yearly` fungerar även utan month (helårsaktivitet).'
            },
            repeat_until_month: {
              type: 'integer',
              minimum: 1,
              maximum: 12,
              description: 'Sista månad serien sträcker sig till (default december). Gäller inte yearly.'
            },
            repeat_until_year: {
              type: 'integer',
              description:
                'Bara repeat=yearly: sista år serien sträcker sig till (default basåret + 2, max 10 år).'
            },
            tags: {
              type: 'array',
              items: { type: 'string', enum: [...ANNUAL_WHEEL_TAG_IDS] },
              description:
                'Valfria taggar för uppföljning (kampanjer, projekt, team, ' +
                'ledningsgrupp …). Utelämna om personalen inte anger någon — ' +
                'gissa aldrig en tagg.'
            },
            category: {
              type: 'string',
              description:
                'Kategorinyckel för färg/legend. Kategorierna är dynamiska per ' +
                'tenant — slå upp giltiga nycklar via query_collection mot ' +
                'annual_wheel_categories (fältet `key`) om du är osäker. ' +
                'Standard i en ny tenant: styrelse, ledning, gemensamt.'
            },
            notes: { type: 'string', description: 'Valfri notering (max 2000 tecken).' }
          },
          required: ['year', 'title', 'category']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'update_annual_wheel_item',
        description:
          'Uppdaterar ETT fält på en befintlig årshjuls-aktivitet (slå upp id via ' +
          'query_collection mot annual_wheel_items). Använd för att flytta en ' +
          'aktivitet till en annan månad, byta kategori/taggar eller ändra titel.',
        parameters: {
          type: 'object',
          properties: {
            itemId: { type: 'string', description: 'PocketBase-id för årshjuls-posten.' },
            field: {
              type: 'string',
              enum: ['title', 'month', 'day', 'end_month', 'end_day', 'tags', 'category', 'notes', 'year'],
              description: 'Vilket fält som ska uppdateras.'
            },
            value: {
              description:
                'Nytt värde. month: 1–12 eller null. day: 1–31 eller null. ' +
                'tags: lista med giltiga taggar (tom lista rensar). category: ' +
                'en giltig kategorinyckel ur annual_wheel_categories. ' +
                'title/notes: text. year: heltal.'
            }
          },
          required: ['itemId', 'field', 'value']
        }
      }
    });

    // Startupkompassen (§ 23) + workshops (§ 18) — bygg intag-moduler och
    // utbildningsutkast direkt från chatten (även röststyrt, § 31). Allt går
    // via det delade skrivlagret: rollpolicy, validering, tenant-stämpel och
    // agent_actions-logg. Publicering är MEDVETET inte exponerat — en
    // AI-skapad modul/workshop granskas och publiceras av en människa.
    tools.push({
      type: 'function',
      function: {
        name: 'create_compass_module',
        description:
          'Skapar en ny intag-modul i Startupkompassen (/startupkompassen). Använd när ' +
          'personalen beskriver en modul de vill ha — t.ex. "gör ett quiz som ' +
          'heter Är du redo för inkubator" eller "ett formulär där folk får ' +
          'berätta om sin idé". Modulen skapas som OPUBLICERAT utkast; lägg ' +
          'sedan till frågorna med add_compass_question. Berätta för ' +
          'användaren att den publiceras i modul-admin när den är klar.',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Modulens namn, som besökaren ser det (max 200 tecken).' },
            flow_type: {
              type: 'string',
              enum: [...COMPASS_FLOW_TYPES],
              description:
                'Flödestyp: "quiz" (frågor med poäng → resultatprofil), ' +
                '"wizard" (formulär/steg-för-steg-frågor utan poäng) eller ' +
                '"chat" (AI-samtal med besökaren). Fråga användaren om det ' +
                'inte framgår — gissa inte.'
            },
            description: { type: 'string', description: 'Kort intern beskrivning av modulens syfte.' },
            intro_message: { type: 'string', description: 'Välkomsttext besökaren möter först.' },
            success_message: { type: 'string', description: 'Tacktext när besökaren är klar.' },
            target_audience: { type: 'string', description: 'Vilken målgrupp modulen riktar sig till.' },
            purpose: {
              type: 'string',
              enum: ['intake', 'survey'],
              description: 'intake (default) = intag som skapar lead; survey = ENKÄT som samlar svar utan lead (§ 43) — kundnöjdhet, NPS, partnerenkät, medarbetarindex.'
            },
            subject_kind: {
              type: 'string',
              enum: ['none', 'startup', 'event', 'partner', 'staff'],
              description: 'Bara för survey: vad enkäten handlar om.'
            },
            anonymous: { type: 'boolean', description: 'Bara för survey: anonym (inga identifierare; aggregat vid ≥ 5 svar). Använd för medarbetarindex.' },
            survey_template: {
              type: 'string',
              enum: COMPASS_SURVEY_TEMPLATES.map((t) => t.key),
              description: 'Färdig enkätmall som skapar frågorna direkt: ' + COMPASS_SURVEY_TEMPLATES.map((t) => `${t.key} = ${t.name}`).join('; ') + '. Mallen sätter syfte, subjekt, anonymitet och samtyckestext.'
            }
          },
          required: ['name', 'flow_type']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'add_compass_question',
        description:
          'Lägger till EN fråga i en intag-modul i Startupkompassen. Anropa en ' +
          'gång per fråga, i den ordning frågorna ska ställas, och ange ALLTID ' +
          '`position` (1 för första frågan, 2 för andra …) när du lägger in ' +
          'flera frågor — det är det som styr ordningen besökaren ser. ' +
          'Modul-id får du från create_compass_module eller via ' +
          'query_collection mot compass_modules.',
        parameters: {
          type: 'object',
          properties: {
            module_id: { type: 'string', description: 'PocketBase-id för modulen.' },
            prompt: { type: 'string', description: 'Själva frågan, som besökaren läser den.' },
            position: {
              type: 'integer',
              minimum: 1,
              description:
                'Frågans ABSOLUTA plats i modulen: 1 = första frågan besökaren ' +
                'möter, 2 = andra osv. Numrera frågorna i samma ordning som de ' +
                'ska ställas när du bygger en modul. Utelämnas position läggs ' +
                'frågan sist — gör så när du lägger till EN fråga i slutet av ' +
                'en modul som redan har frågor.'
            },
            input_type: {
              type: 'string',
              enum: [...COMPASS_INPUT_TYPES],
              description:
                'short_text (kort svar), long_text (fritext), choice (ett ' +
                'alternativ), multi_choice (flera alternativ), scale (skala), ' +
                'email, phone. Default short_text.'
            },
            help_text: { type: 'string', description: 'Valfri hjälptext under frågan.' },
            topic: {
              type: 'string',
              description:
                'Valfri liten temarubrik ovanför frågan (högst 80 tecken), t.ex. "Marknadspotential".'
            },
            required: { type: 'boolean', description: 'Måste besökaren svara? Default nej.' },
            choices: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  label: { type: 'string', description: 'Alternativets text.' },
                  score: {
                    type: 'number',
                    description:
                      'Valfri poäng i quiz-läge. Summan av poängen avgör ' +
                      'vilken resultatprofil besökaren hamnar i.'
                  }
                },
                required: ['label']
              },
              description:
                'Svarsalternativ — KRÄVS för choice/multi_choice (minst två, ' +
                `max ${MAX_COMPASS_CHOICES}). Utelämna för övriga frågetyper.`
            }
          },
          required: ['module_id', 'prompt']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'update_compass_module_field',
        description:
          'Uppdaterar ETT fält på en befintlig intag-modul (namn, beskrivning, ' +
          'välkomst-/tacktext, målgrupp, samtyckesnot, startsida, flödestyp eller mall). ' +
          'Fälten `start_page_title`/`start_page_body` är STARTSIDAN inne i ' +
          'flödet: en beskrivning av vad modulen är till för och vad Movexum ' +
          'vill ha ut av svaren, som besökaren läser innan första frågan ' +
          '(stycken skiljs av tomrad, rader med "- " blir punkter). ' +
          'Fältet `layout` väljer mall för hela den publika sidan: classic ' +
          '(bild överst), split_left (bild till vänster), split_right (bild till ' +
          'höger), cover (heltäckande bakgrund), panel (färgpanel) eller minimal ' +
          '(bara typografi). ' +
          'Publicering (is_active) och publik URL kan du INTE sätta — det gör ' +
          'personalen själv i modul-admin.',
        parameters: {
          type: 'object',
          properties: {
            module_id: { type: 'string', description: 'PocketBase-id för modulen.' },
            field: {
              type: 'string',
              enum: [
                'name',
                'description',
                'intro_message',
                'success_message',
                'target_audience',
                'consent_note',
                'start_page_title',
                'start_page_body',
                'flow_type',
                'layout'
              ],
              description: 'Vilket fält som ska uppdateras.'
            },
            value: { type: 'string', description: 'Nytt värde.' }
          },
          required: ['module_id', 'field', 'value']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'create_workshop',
        description:
          'Skapar ett UTKAST till en workshop i utbildningsmodulen ' +
          '(/education). Använd när personalen ber dig lägga upp en workshop ' +
          'och beskriver dess innehåll. Fyll i mål och instruktioner, och lägg ' +
          'gärna upp innehållet som moduler med textblock. Bilder/film och ' +
          'publicering läggs till av en människa i byggaren efteråt.',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Workshopens titel (max 200 tecken).' },
            goal: { type: 'string', description: 'Vad deltagaren ska uppnå.' },
            instructions: { type: 'string', description: 'Övergripande instruktioner till deltagaren.' },
            audience_roles: {
              type: 'array',
              items: {
                type: 'string',
                enum: ['startup_member', 'coach', 'mentor', 'incubator_lead', 'admin', 'partner', 'observer']
              },
              description: 'Vilka roller workshopen riktar sig till. Default startup_member.'
            },
            modules: {
              type: 'array',
              description:
                'Valfri innehållsstruktur: en lista moduler, var och en med ' +
                'titel och textblock. Max 20 moduler.',
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string', description: 'Modulens rubrik.' },
                  description: { type: 'string', description: 'Kort beskrivning av modulen.' },
                  blocks: {
                    type: 'array',
                    description: 'Momenten i modulen (max 20).',
                    items: {
                      type: 'object',
                      properties: {
                        type: {
                          type: 'string',
                          enum: ['instruction', 'exercise', 'question', 'summary'],
                          description:
                            'instruction (läsa/lyssna), exercise (göra), ' +
                            'question (svara), summary (sammanfatta).'
                        },
                        title: { type: 'string', description: 'Momentets rubrik.' },
                        instructions: { type: 'string', description: 'Momentets text/uppgift.' },
                        desired_result: { type: 'string', description: 'Vad momentet ska resultera i.' }
                      },
                      required: ['title']
                    }
                  }
                },
                required: ['title']
              }
            }
          },
          required: ['title']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'create_survey',
        description:
          'Skapar en digital ENKÄT under Marknadsverktyget → fliken ' +
          'Utvärdering (/inflode/utvardering): utvärdering efter ett event/en ' +
          'communityfrukost/en workshop, program- eller alumniuppföljning, ' +
          'kundnöjdhet. Detta är RÄTT verktyg när personalen säger "enkät", ' +
          '"utvärdering", "uppföljningsenkät" eller "feedback från ' +
          'deltagarna" — INTE ett utbildningsdokument, INTE en workshop och ' +
          'INTE en Startupkompass-modul. Svaren är anonyma och samlas på en ' +
          'publik länk (/u/<slug>). Utan `questions` används mallens frågor ' +
          'för vald `kind`. Enkäten skapas OPUBLICERAD — personalen granskar ' +
          'frågorna och publicerar i byggaren (admin_path i svaret). Följer ' +
          'enkäten upp något konkret (event, workshop, bolag, uppdrag, ' +
          'årshjulspost, kompassmodul): slå upp posten med search_records och ' +
          'ange link_kind + link_id, så syns enkäten på den sidan.',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Enkätens namn (max 160 tecken), t.ex. "Utvärdering: Communityfrukost september".' },
            kind: {
              type: 'string',
              enum: ['course', 'event', 'program', 'followup', 'staff', 'custom'],
              description:
                'Mall: course = utbildning/workshop, event = event/träff, ' +
                'program = inkubatorprogram, followup = uppföljning (bolag/uppdrag), ' +
                'staff = kort intern enkät till personalen, custom = egen enkät. Default custom.'
            },
            audience: {
              type: 'string',
              enum: ['external', 'staff'],
              description:
                'Målgrupp. external (default) = deltagare och bolag. staff = INTERN ' +
                'enkät till Movexums personal (medarbetarenkät, pulsmätning, ' +
                'utvärdering av personaldag/internutbildning): byggs och läses bara ' +
                'av ledningen, och resultatet visas först när minst fem har svarat.'
            },
            template: {
              type: 'string',
              enum: SURVEY_STARTER_REFS,
              description:
                'Färdig standardmall att utgå från i stället för `kind` (frågorna kan ' +
                'ändå ersättas med `questions`). Till personalen: starter:medarbetarenkat, ' +
                'starter:puls, starter:arbetsmiljo, starter:personaldag, ' +
                'starter:internutbildning, starter:introduktion. Till deltagare: ' +
                'starter:frukost, starter:workshop, starter:pitch, starter:konferens, ' +
                'starter:hackathon, starter:kort.'
            },
            description: { type: 'string', description: 'Intern beskrivning (max 500 tecken).' },
            welcome_title: { type: 'string', description: 'Rubrik besökaren ser (max 160).' },
            welcome_body: { type: 'string', description: 'Ingress besökaren ser (max 2000).' },
            thank_you_message: { type: 'string', description: 'Tacktext efter inskick (max 500).' },
            questions: {
              type: 'array',
              description:
                'Egna frågor i ordning (max 60). Utelämna för mallens frågor.',
              items: {
                type: 'object',
                properties: {
                  type: {
                    type: 'string',
                    enum: ['rating', 'nps', 'scale', 'matrix', 'yes_no', 'choice', 'multi_choice', 'short_text', 'long_text', 'section'],
                    description:
                      'rating = betyg 1–5, nps = 0–10, scale = skala 1–scale_max med ' +
                      'egna ändpunkter, matrix = flera påståenden (rows) på samma skala, ' +
                      'yes_no = ja/nej, choice = enval, multi_choice = flerval, ' +
                      'short_text/long_text = fritext, section = avsnittsrubrik som ' +
                      'börjar en ny sida (prompt = rubrik, inget svar).'
                  },
                  id: { type: 'string', description: 'Valfri kort nyckel (a–z, 0–9, bindestreck). Behövs när en senare fråga har show_if mot den här.' },
                  prompt: { type: 'string', description: 'Frågetexten (max 300 tecken).' },
                  help: { type: 'string', description: 'Valfri hjälptext under frågan (max 400).' },
                  required: { type: 'boolean', description: 'Obligatorisk? Default false.' },
                  choices: {
                    type: 'array',
                    items: { type: 'string' },
                    description: 'Bara choice/multi_choice: minst två alternativ (max 12).'
                  },
                  rows: {
                    type: 'array',
                    items: { type: 'string' },
                    description: 'Bara matrix: påståendena som bedöms (1–15).'
                  },
                  scale_max: { type: 'number', description: 'Bara scale/matrix: skalans högsta värde — 4, 5, 6, 7 eller 10. Default 5.' },
                  low_label: { type: 'string', description: 'Bara scale/matrix: text vid lägsta värdet, t.ex. "Instämmer inte alls".' },
                  high_label: { type: 'string', description: 'Bara scale/matrix: text vid högsta värdet, t.ex. "Instämmer helt".' },
                  show_if: {
                    type: 'object',
                    description:
                      'Villkor: frågan visas bara när en TIDIGARE yes_no/choice/multi_choice-fråga ' +
                      'har något av svaren. question = den frågans id, values = svaren ' +
                      '(för yes_no: "yes" eller "no"; annars alternativens text).',
                    properties: {
                      question: { type: 'string' },
                      values: { type: 'array', items: { type: 'string' } }
                    },
                    required: ['question', 'values']
                  }
                },
                required: ['type', 'prompt']
              }
            },
            link_kind: {
              type: 'string',
              enum: ['event', 'workshop', 'startup', 'mission', 'annual_wheel', 'compass_module'],
              description: 'Vad enkäten följer upp (valfritt). Kräver link_id.'
            },
            link_id: { type: 'string', description: 'Post-id för källan (från search_records/query_collection).' }
          },
          required: ['name']
        }
      }
    });

    // ── Marknadsverktyget i chatten (§ 65) ────────────────────────────────
    // Utskick/inbjudningar som utkast, event, enkäter och leads. Definitioner
    // och dispatch bor i marketing-tools.ts; inget av dem skickar eller
    // publicerar (spärren ligger i skrivlagret).
    tools.push(...marketingToolDefinitions());

    // ── Utökad chatt-skrivyta (§ 33) ─────────────────────────────────────
    // Tilldelningar, kanban, möten, uppdrag, CRM-registreringar, de minimis
    // och schemaläggning. Allt går via det delade skrivlagret (rollpolicy +
    // validering + tenant + agent_actions-logg) och syns i aktivitetsloggen.
    tools.push({
      type: 'function',
      function: {
        name: 'assign_workshop',
        description:
          'Tilldelar en befintlig workshop till ett bolag. Slå upp workshop-id ' +
          'via query_collection mot workshops och bolags-id mot startups. ' +
          'Bolaget ser tilldelningen under sina aktiviteter. Medarbetare och ' +
          'möte kopplas på av en människa i /education.',
        parameters: {
          type: 'object',
          properties: {
            workshop_id: { type: 'string', description: 'PocketBase-id för workshopen.' },
            startup_id: { type: 'string', description: 'PocketBase-id för bolaget.' },
            due_date: { type: 'string', description: 'Valfri deadline (ÅÅÅÅ-MM-DD).' },
            instructions: {
              type: 'string',
              description: 'Valfria instruktioner till bolaget (max 2000 tecken).'
            }
          },
          required: ['workshop_id', 'startup_id']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'assign_education_document',
        description:
          'Tilldelar ett uppladdat utbildningsdokument till ett bolag ' +
          '(idempotent — en befintlig tilldelning uppdateras). Slå upp ' +
          'dokument-id via query_collection mot education_documents.',
        parameters: {
          type: 'object',
          properties: {
            document_id: { type: 'string', description: 'PocketBase-id för dokumentet.' },
            startup_id: { type: 'string', description: 'PocketBase-id för bolaget.' },
            instructions: {
              type: 'string',
              description: 'Valfria instruktioner till bolaget (max 2000 tecken).'
            },
            due_date: { type: 'string', description: 'Valfri deadline (ÅÅÅÅ-MM-DD).' }
          },
          required: ['document_id', 'startup_id']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'create_task',
        description:
          'Skapar ett kanban-kort (uppgift). Koppla det till ett bolags tavla ' +
          '(startup_id), ett uppdrags tavla (mission_id) eller lämna fristående — ' +
          'ange EXAKT EN av startup_id/mission_id, aldrig båda. "Projektet"/' +
          '"uppdraget"/"tvärfunktionella team" = ett uppdrag (missions): slå upp ' +
          'det med search_records på missions och använd id:t från träffen, gissa ' +
          'aldrig. Kollegor tilldelas av en människa på tavlan — gissa aldrig vem ' +
          'som ska göra uppgiften.',
        parameters: {
          type: 'object',
          properties: {
            description: { type: 'string', description: 'Kortets text (max 500 tecken).' },
            startup_id: { type: 'string', description: 'Bolagets id (valfritt).' },
            mission_id: {
              type: 'string',
              description:
                'Uppdragets id (valfritt, ej ihop med startup_id). Hämta det via search_records på missions.'
            },
            status: {
              type: 'string',
              enum: ['backlog', 'open', 'in_progress', 'review', 'blocked', 'done'],
              description: 'Kolumn på tavlan. Default open (Att göra).'
            },
            kind: {
              type: 'string',
              enum: [...TASK_KINDS],
              description: 'Typ av uppgift (call/meeting/email/prep/followup/admin/other). Default other.'
            },
            due_at: { type: 'string', description: 'Valfri deadline (ÅÅÅÅ-MM-DD).' }
          },
          required: ['description']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'move_task',
        description:
          'Flyttar ett kanban-kort till en annan kolumn — t.ex. markera en ' +
          'uppgift som klar (done). Slå upp kortets id via query_collection ' +
          'mot tasks.',
        parameters: {
          type: 'object',
          properties: {
            task_id: { type: 'string', description: 'PocketBase-id för uppgiften.' },
            status: {
              type: 'string',
              enum: ['backlog', 'open', 'in_progress', 'review', 'blocked', 'done'],
              description: 'Kolumnen kortet ska flyttas till.'
            }
          },
          required: ['task_id', 'status']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'create_event',
        description:
          'Skapar ett event/möte i kalendern (incubator_events) med status ' +
          '"planned". Deltagare bjuds in av en människa under Marknadsverktyg → Events/Inbjudningar efteråt. ' +
          'Ange tider i ISO-format; fråga om datum/tid är otydligt.',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Eventets namn (max 200 tecken).' },
            type: {
              type: 'string',
              enum: [...EVENT_TYPES],
              description: 'Typ av event. Default other.'
            },
            starts_at: {
              type: 'string',
              description:
                'Starttid i ISO-format, t.ex. 2026-09-10T14:00:00+02:00. Utan tidszon tolkas klockslaget som svensk tid.'
            },
            ends_at: { type: 'string', description: 'Valfri sluttid (ISO).' },
            location: { type: 'string', description: 'Valfri plats (max 200 tecken).' },
            description: { type: 'string', description: 'Valfri beskrivning.' }
          },
          required: ['name', 'starts_at']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'create_mission',
        description:
          'Skapar ett UTKAST till ett uppdrag (/uppdrag) — t.ex. en ' +
          'bolagsutmaning som ett tvärfunktionellt team ska formas runt. ' +
          'Teamet kopplas på (gärna med AI-teamförslaget) och uppdraget ' +
          'startas av en människa i /uppdrag.',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Uppdragets titel (2–200 tecken).' },
            type: {
              type: 'string',
              enum: [...MISSION_TYPES],
              description: 'Typ av uppdrag. Default custom.'
            },
            description: { type: 'string', description: 'Vad uppdraget går ut på.' },
            startup_id: { type: 'string', description: 'Valfritt bolag uppdraget gäller.' },
            due_date: { type: 'string', description: 'Valfri deadline (ÅÅÅÅ-MM-DD).' }
          },
          required: ['title']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'register_de_minimis_support',
        description:
          'Registrerar ett mottaget de minimis-stöd för ett bolag (§ 20). ' +
          'Posten prövas automatiskt mot förordningens tak och det samlade ' +
          'taket (300 000 EUR) och BLOCKERAS om taket skulle överskridas. ' +
          'EUR är sanning — ange belopp_eur, eller belopp_sek + valutakurs så ' +
          'härleds EUR. Beslutsdatum = datumet för stödbeslutet, inte utbetalningen.',
        parameters: {
          type: 'object',
          properties: {
            startup_id: { type: 'string', description: 'PocketBase-id för bolaget.' },
            forordning: {
              type: 'string',
              enum: [...FORORDNINGAR],
              description: 'ALLMAN (300k), SGEI (750k), JORDBRUK (50k) eller FISKE (30k EUR).'
            },
            stodgivare: { type: 'string', description: 'Vem som gav stödet (t.ex. Vinnova, Almi).' },
            beslutsdatum: { type: 'string', description: 'Beslutsdatum (ÅÅÅÅ-MM-DD).' },
            belopp_eur: { type: 'number', description: 'Belopp i EUR (bruttobidragsekvivalent).' },
            belopp_sek: { type: 'number', description: 'Belopp i SEK (om EUR saknas).' },
            valutakurs: { type: 'number', description: 'SEK per EUR (krävs ihop med belopp_sek).' },
            syfte: { type: 'string', description: 'Vad stödet gavs för (max 500 tecken).' },
            beslut_referens: { type: 'string', description: 'Valfri beslutsreferens/diarienummer.' }
          },
          required: ['startup_id', 'forordning', 'stodgivare', 'beslutsdatum']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'add_startup_kpi',
        description:
          'Registrerar ett KPI-värde för ett bolag (startup_kpis). Sätts som ' +
          'aktuellt värde (is_current) om inget annat anges — äldre värden med ' +
          'samma KPI-namn avmarkeras automatiskt.',
        parameters: {
          type: 'object',
          properties: {
            startup_id: { type: 'string', description: 'PocketBase-id för bolaget.' },
            kpi_name: { type: 'string', description: 'KPI-namn, t.ex. "MRR" eller "Antal kunder".' },
            value_text: { type: 'string', description: 'Värdet som text, t.ex. "120 000 kr".' },
            value_numeric: { type: 'number', description: 'Valfritt numeriskt värde för grafer.' },
            unit: { type: 'string', description: 'Valfri enhet, t.ex. "kr", "st", "%".' },
            measured_at: { type: 'string', description: 'Mätdatum (ÅÅÅÅ-MM-DD). Default idag.' },
            is_current: { type: 'boolean', description: 'Är detta det aktuella värdet? Default ja.' }
          },
          required: ['startup_id', 'kpi_name', 'value_text']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'add_capital_round',
        description:
          'Registrerar mottaget kapital/stöd för ett bolag (capital_rounds) — ' +
          't.ex. "Fixkod tog in 2 MSEK från Almi i augusti". Ange beloppet i ' +
          'kronor.',
        parameters: {
          type: 'object',
          properties: {
            startup_id: { type: 'string', description: 'PocketBase-id för bolaget.' },
            type: {
              type: 'string',
              enum: [...CAPITAL_TYPES],
              description: 'grant (bidrag), equity (ägarkapital), loan (lån), soft_funding, convertible, other.'
            },
            source: { type: 'string', description: 'Finansiär, t.ex. "Almi" eller "Vinnova".' },
            amount_sek: { type: 'number', description: 'Belopp i SEK.' },
            received_at: { type: 'string', description: 'Datum (ÅÅÅÅ-MM-DD).' },
            purpose: { type: 'string', description: 'Valfritt: vad kapitalet/stödet gavs för.' }
          },
          required: ['startup_id', 'type', 'source', 'amount_sek', 'received_at']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'schedule_agent',
        description:
          'Schemalägger en AI-agent att köras automatiskt (t.ex. "kör ' +
          'portföljöversikten varje måndag 07:00"). Ett schema per agent — ' +
          'ett befintligt uppdateras. Cron är 5-fält (minut timme dag månad ' +
          'veckodag) i angiven tidszon, default Europe/Stockholm. ' +
          'Kräver admin/incubator_lead.',
        parameters: {
          type: 'object',
          properties: {
            tool_id: { type: 'string', description: 'PocketBase-id för agenten (tools-raden).' },
            cron_expression: { type: 'string', description: 'T.ex. "0 7 * * 1" = måndagar 07:00.' },
            timezone: { type: 'string', description: 'IANA-tidszon. Default Europe/Stockholm.' },
            enabled: { type: 'boolean', description: 'false pausar schemat. Default true.' }
          },
          required: ['tool_id', 'cron_expression']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'create_startup_note',
        description:
          'Skriver en ICKE-konfidentiell anteckning på ett bolagskort (notes). ' +
          'Konfidentiella anteckningar kan du inte skriva — de görs i UI:t. ' +
          'Skriv aldrig personuppgifter i anteckningen.',
        parameters: {
          type: 'object',
          properties: {
            startup_id: { type: 'string', description: 'PocketBase-id för bolaget.' },
            body: { type: 'string', description: 'Anteckningens text (max 8000 tecken).' }
          },
          required: ['startup_id', 'body']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'create_org_post',
        description:
          'Skapar ett inlägg på dashboarden (startsidan, org_posts). kind styr ' +
          'vilken flik det hamnar under: news/notice/celebration = Anslagstavlan, ' +
          'instruction = "Så gör vi", training = INTERNUTBILDNINGAR (pass, guider ' +
          'och material kollegorna ska gå igenom — "lägg upp en internutbildning ' +
          'om GDPR", "planera ett pass om pitchcoaching nästa torsdag"). Brödtexten ' +
          'är markdown (## rubriker, - punkter, **fet**, *kursiv*, [länk](url), > citat, - [ ] checkrutor). ' +
          'Bilder/film/dokument laddas upp av en människa i UI:t. Inlägget publiceras direkt ' +
          'om published_at utelämnas. Skriv aldrig personuppgifter.',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Rubrik (max 160 tecken).' },
            body: { type: 'string', description: 'Brödtext i markdown (max 20 000 tecken).' },
            kind: {
              type: 'string',
              enum: ['news', 'notice', 'instruction', 'celebration', 'training'],
              description: 'Inläggstyp — avgör fliken. Default news.'
            },
            audience: {
              type: 'string',
              enum: ['staff', 'all', 'startups'],
              description:
                'staff = bara Movexum-teamet (default); all = teamet OCH bolagen; ' +
                'startups = BARA bolagen (visas för bolagsmedlemmar på Mitt bolag, inte som ' +
                'teaminfo). Säger användaren "till bolagen"/"enbart bolagen" → startups; ' +
                '"till alla"/"hela organisationen" → all.'
            },
            pinned: { type: 'boolean', description: 'Fäst överst i sin flik.' },
            published_at: {
              type: 'string',
              description: 'ISO-datum för schemalagd publicering (framtid). Utelämna = direkt.'
            },
            expires_at: { type: 'string', description: 'ISO-datum då inlägget döljs. Utelämna = utgår aldrig.' },
            link_url: {
              type: 'string',
              description: 'Valfri länk: intern sökväg (/education/…) eller https-URL.'
            }
          },
          required: ['title']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'update_org_post',
        description:
          'Uppdaterar ett befintligt inlägg på dashboarden (org_posts): rubrik, text, ' +
          'typ/flik, målgrupp, fäst, publicerings-/utgångsdatum eller länk. Slå upp ' +
          'post_id via query_collection på org_posts först. Bara författaren ' +
          'eller admin/incubator lead får ändra andras inlägg. För att "ta bort" ' +
          'sätter du expires_at till nu (inlägget döljs; radering görs i UI:t).',
        parameters: {
          type: 'object',
          properties: {
            post_id: { type: 'string', description: 'PocketBase-id för inlägget.' },
            title: { type: 'string' },
            body: { type: 'string', description: 'Ny brödtext i markdown (ersätter hela texten).' },
            kind: { type: 'string', enum: ['news', 'notice', 'instruction', 'celebration', 'training'] },
            audience: {
              type: 'string',
              enum: ['staff', 'all', 'startups'],
              description: 'staff = bara teamet; all = teamet och bolagen; startups = bara bolagen.'
            },
            pinned: { type: 'boolean' },
            published_at: { type: 'string', description: 'ISO-datum, eller tom sträng för att publicera direkt.' },
            expires_at: { type: 'string', description: 'ISO-datum, eller tom sträng för att aldrig utgå.' },
            link_url: { type: 'string', description: 'Intern sökväg eller https-URL, eller tom sträng.' }
          },
          required: ['post_id']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'create_contact',
        description:
          'Lägger till en extern kontakt i Movexums gemensamma KONTAKTBOK (contacts, § 45) — ' +
          'investerare, rådgivare, handläggare på myndigheter, partners, akademi, media. Den ' +
          'inloggade blir kontaktägare (ägare/kön sätts av en människa i UI:t). Kontaktuppgifter ' +
          '(e-post/telefon) anges bara om användaren själv gett dem i klartext. INNAN du skapar: ' +
          'kontrollera med `search_records` på `contacts` att personen inte redan finns, och ' +
          'sätt `gdpr_confirmed` till true bara när användaren bekräftat att personen informerats ' +
          'om att uppgifterna lagras (fråga annars först — GDPR § 15.4). Skriv aldrig personnummer.',
        parameters: {
          type: 'object',
          properties: {
            first_name: { type: 'string', description: 'Förnamn (max 100).' },
            last_name: { type: 'string', description: 'Efternamn (valfritt).' },
            organization: { type: 'string', description: 'Organisation/företag (max 200).' },
            primary_role: { type: 'string', description: 'Titel/roll, t.ex. "Handläggare", "Investment manager".' },
            category: {
              type: 'string',
              enum: ['investerare', 'radgivare', 'myndighet', 'partner', 'akademi', 'media', 'leverantor', 'alumn', 'annan'],
              description: 'Kategori. Fritext som "VC" eller "Region" normaliseras.'
            },
            email: { type: 'string', description: 'E-post — bara om användaren angett den.' },
            phone: { type: 'string', description: 'Telefon — bara om användaren angett den.' },
            kommun: { type: 'string', description: 'Kommun/ort.' },
            skills: { type: 'string', description: 'Kompetenser/områden, kommaseparerat.' },
            info: { type: 'string', description: 'Kort info: hur vi känner personen, vad hen kan hjälpa med (max 4000). Inga personnummer.' },
            gdpr_confirmed: {
              type: 'boolean',
              description: 'true = användaren har bekräftat att personen informerats om lagringen (krävs).'
            }
          },
          required: ['first_name', 'gdpr_confirmed']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'update_contact_field',
        description:
          'Uppdaterar verksamhetsfält på en kontakt i kontaktboken: first_name, last_name, ' +
          'organization, primary_role, category, kommun, skills, info. Kontaktuppgifter ' +
          '(e-post/telefon), ägare och kön ändras av en människa i UI:t. Slå upp contact_id ' +
          'via `search_records` på `contacts` först — gissa aldrig.',
        parameters: {
          type: 'object',
          properties: {
            contact_id: { type: 'string', description: 'PocketBase-id för kontakten.' },
            field: {
              type: 'string',
              enum: ['first_name', 'last_name', 'organization', 'primary_role', 'category', 'kommun', 'skills', 'info'],
              description: 'Fält att ändra.'
            },
            value: { type: 'string', description: 'Nytt värde (tom sträng rensar valfria fält).' }
          },
          required: ['contact_id', 'field', 'value']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'request_contact_use',
        description:
          'Ber kontaktens ÄGARE om bekräftelse att använda en kontakt i kontaktboken för ett ' +
          'SPECIFIKT syfte — t.ex. koppla ihop den med ett bolag ("dela kontakten med bolaget X"). ' +
          'Skapar en förfrågan (contact_requests) som ägaren godkänner/avböjer i UI:t eller ' +
          'chatten; vid godkännande med startup_id kopplas kontakten till bolagskortet och bolaget ' +
          'ser den under Delade kontakter. Är användaren själv ägare godkänns förfrågan direkt. ' +
          'Slå upp contact_id (`search_records` på `contacts`) och startup_id (`search_records` ' +
          'på `startups`) först. Syftet ska vara konkret (vad, för vem).',
        parameters: {
          type: 'object',
          properties: {
            contact_id: { type: 'string', description: 'PocketBase-id för kontakten.' },
            purpose: { type: 'string', description: 'Vad kontakten ska användas till (max 2000). Inga personnummer.' },
            startup_id: { type: 'string', description: 'Valfritt: bolag kontakten ska delas med vid godkännande.' },
            startup_role: { type: 'string', description: 'Valfritt: kontaktens roll gentemot bolaget (t.ex. Mentor, Investerare).' }
          },
          required: ['contact_id', 'purpose']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'decide_contact_request',
        description:
          'Godkänner eller avböjer en väntande förfrågan om att använda en kontakt som ' +
          'användaren ÄGER (eller är admin/incubator lead för). Bara på användarens uttryckliga ' +
          'begäran ("godkänn Annas förfrågan om Vinnova-kontakten"). Slå upp request_id via ' +
          '`query_collection` på `contact_requests` (status = "pending") först. Vid godkännande med ' +
          'bolag kopplas kontakten till bolaget automatiskt.',
        parameters: {
          type: 'object',
          properties: {
            request_id: { type: 'string', description: 'PocketBase-id för förfrågan.' },
            decision: { type: 'string', enum: ['approved', 'declined'], description: 'Beslut.' },
            note: { type: 'string', description: 'Valfri kommentar till den som frågade (max 2000).' }
          },
          required: ['request_id', 'decision']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'create_procurement',
        description:
          'Registrerar en upphandling (procurements, § 39) — t.ex. ett ramavtal ' +
          'Movexum tecknar med en leverantör och avropar för bolagen. Har ' +
          'användaren bifogat underlaget (förfrågningsunderlag/avtal) läser du ut ' +
          'titel, leverantör, förfarande, diarienummer, datum och uppskattat värde ' +
          'ur det. Uppföljningsreglerna (milstolpar, slutrapport, kvartals-' +
          'avstämning, förlängningsbeslut) sätts upp automatiskt och uppgifter ' +
          'genereras. Regler per upphandling och utvärderingskriterier ändras av ' +
          'en människa i /upphandlingar. Skriv aldrig personnamn eller kontaktuppgifter.',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Upphandlingens titel (max 200 tecken).' },
            supplier: { type: 'string', description: 'Leverantörens FÖRETAGSNAMN (tomt tills tilldelning).' },
            procedure: {
              type: 'string',
              enum: ['ramavtal', 'direktupphandling', 'forenklat_forfarande', 'oppet_forfarande', 'annat'],
              description: 'Upphandlingsförfarande.'
            },
            diarienummer: { type: 'string', description: 'Diarienummer/referens.' },
            description: { type: 'string', description: 'Kort beskrivning: vad, för vem, avrop/betalning (max 5000).' },
            status: {
              type: 'string',
              enum: ['planning', 'tender_open', 'evaluation', 'awarded', 'active', 'ended', 'cancelled'],
              description: 'Default planning.'
            },
            tender_deadline: { type: 'string', description: 'Sista anbudsdag (ÅÅÅÅ-MM-DD).' },
            contract_start: { type: 'string', description: 'Avtalsstart (ÅÅÅÅ-MM-DD).' },
            contract_end: { type: 'string', description: 'Avtalsslut utan förlängning (ÅÅÅÅ-MM-DD).' },
            extension_option_months: { type: 'integer', description: 'Förlängningsoption i månader.' },
            estimated_value_sek: { type: 'number', description: 'Uppskattat totalt värde i SEK.' },
            estimated_calloffs: { type: 'integer', description: 'Uppskattat antal avrop/bolag.' },
            is_excellence_activity: { type: 'boolean', description: 'true = följs upp som excellens-insats.' },
            notes: { type: 'string', description: 'Interna anteckningar (inga personuppgifter).' }
          },
          required: ['title']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'create_procurement_calloff',
        description:
          'Registrerar ett avrop under en upphandling för ett bolag ("Fixkod ' +
          'avropar grundpaketet från 1 oktober"). Milstolpe 1, avropets slut och ' +
          'milstolpe 2 förifylls från upphandlingens avropsmall när de utelämnas. ' +
          'Uppföljningsuppgifter (avstämning inför milstolpar, slutrapport, ' +
          'utvärdering) skapas automatiskt på bolagets tavla. Slå upp procurement_id ' +
          'via query_collection på procurements och startup_id via search_records.',
        parameters: {
          type: 'object',
          properties: {
            procurement_id: { type: 'string', description: 'PocketBase-id för upphandlingen.' },
            startup_id: { type: 'string', description: 'Bolagets id (valfritt men normalt).' },
            title: { type: 'string', description: 'Rubrik, t.ex. "Grundpaket" (valfritt).' },
            status: { type: 'string', enum: ['planned', 'active', 'completed', 'cancelled'], description: 'Default planned.' },
            started_at: { type: 'string', description: 'Avropsstart (ÅÅÅÅ-MM-DD).' },
            ends_at: { type: 'string', description: 'Avropets slut (ÅÅÅÅ-MM-DD), annars från mallen.' },
            milestone_1_due: { type: 'string', description: 'Deadline milstolpe 1, annars från mallen.' },
            milestone_2_due: { type: 'string', description: 'Deadline milstolpe 2, annars från mallen.' },
            amount_sek: { type: 'number', description: 'Belopp i SEK.' },
            movexum_share_pct: { type: 'number', description: 'Movexums betalningsandel i procent (0–100).' },
            state_aid_relevant: { type: 'boolean', description: 'true om Movexums finansiering kan utgöra statsstöd (de minimis).' },
            is_excellence_activity: { type: 'boolean', description: 'Överstyr upphandlingens excellens-flagga.' },
            notes: { type: 'string', description: 'Anteckningar (inga personuppgifter).' }
          },
          required: ['procurement_id']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'update_procurement_calloff',
        description:
          'Uppdaterar ett avrop: godkänn milstolpe 1/2 (milestone_1_approved_at / ' +
          'milestone_2_approved_at = dagens datum om användaren säger "godkänn"), ' +
          'bocka av slutrapport (final_report_received_at), ändra status/datum/belopp. ' +
          'Uppföljningar vars villkor upphör auto-stängs. Själva UTVÄRDERINGEN ' +
          '(poäng + omdöme om leverantören) gör en människa i UI:t. Slå upp ' +
          'calloff_id via query_collection på procurement_calloffs.',
        parameters: {
          type: 'object',
          properties: {
            calloff_id: { type: 'string', description: 'PocketBase-id för avropet.' },
            status: { type: 'string', enum: ['planned', 'active', 'completed', 'cancelled'] },
            title: { type: 'string' },
            started_at: { type: 'string', description: 'ÅÅÅÅ-MM-DD' },
            ends_at: { type: 'string', description: 'ÅÅÅÅ-MM-DD' },
            milestone_1_due: { type: 'string', description: 'ÅÅÅÅ-MM-DD' },
            milestone_1_approved_at: { type: 'string', description: 'ÅÅÅÅ-MM-DD — godkänner milstolpe 1.' },
            milestone_2_due: { type: 'string', description: 'ÅÅÅÅ-MM-DD' },
            milestone_2_approved_at: { type: 'string', description: 'ÅÅÅÅ-MM-DD — godkänner milstolpe 2 (kräver godkänd M1).' },
            final_report_received_at: { type: 'string', description: 'ÅÅÅÅ-MM-DD — slutrapporten är mottagen.' },
            amount_sek: { type: 'number' },
            movexum_share_pct: { type: 'number' },
            state_aid_relevant: { type: 'boolean' },
            is_excellence_activity: { type: 'boolean' },
            notes: { type: 'string' }
          },
          required: ['calloff_id']
        }
      }
    });
    // Stödcheckar & finansieringsprojekt (§ 46). Inskick/signering, utlåtanden,
    // finansiering, beslut och utbetalning är MÄNSKLIGA handlingar i /checkar —
    // agenten registrerar konfiguration och utkast.
    tools.push({
      type: 'function',
      function: {
        name: 'create_funding_project',
        description:
          'Skapar ett finansieringsprojekt (funding_projects, § 46.3) — kassan ' +
          'stödcheckar tas ur, t.ex. "Vinnova Excellens 2026–2027" eller ett ' +
          'TVV-projekt. Arbetspaket (AP) läggs till av en människa på /projekt. ' +
          'Kräver admin/incubator_lead.',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Projektets titel (max 200).' },
            kind: { type: 'string', enum: ['vinnova', 'tillvaxtverket', 'region', 'eu', 'own', 'other'], description: 'Finansiärstyp.' },
            status: { type: 'string', enum: ['planned', 'active', 'ended', 'cancelled'], description: 'Default active.' },
            funder: { type: 'string', description: 'Finansiärens namn (fritext).' },
            diarienummer: { type: 'string' },
            description: { type: 'string' },
            budget_sek: { type: 'number', description: 'Budget för stöd till bolag i SEK.' },
            starts_at: { type: 'string', description: 'ÅÅÅÅ-MM-DD' },
            ends_at: { type: 'string', description: 'ÅÅÅÅ-MM-DD' },
            default_state_aid_basis: { type: 'string', enum: ['de_minimis', 'art22', 'none'], description: 'Default statsstödsgrund för checkar ur projektet.' },
            default_stodgivare: { type: 'string', description: 'Stödgivare på de minimis-posterna, t.ex. "Movexum (Vinnova Excellens)".' }
          },
          required: ['title']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'create_support_check_type',
        description:
          'Skapar en checktyp (support_check_types, § 46) som bolagen kan ansöka ' +
          'om: excellenscheck, resecheck, AI-verktygscheck … med tak per check, ' +
          'behörighetskrav (minsta IRL-nivå), krav på slutrapport och default-' +
          'finansiering (projekt + statsstödsgrund). Typen skapas som INAKTIVT ' +
          'utkast — en människa öppnar den för ansökningar, sätter bedömnings-' +
          'kriterier och obligatorisk workshop på /checkar/typer. ' +
          'Slå upp funding_project via query_collection på funding_projects. ' +
          'Kräver admin/incubator_lead.',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'T.ex. "Resecheck internationalisering".' },
            kind: { type: 'string', enum: ['excellence', 'travel', 'internationalization', 'ai_tools', 'other'] },
            description: { type: 'string', description: 'Text till bolagen: vad checken är och vad som krävs.' },
            max_amount_sek: { type: 'number' },
            min_irl_level: { type: 'integer', description: '1–9, tomt = inget krav.' },
            requires_final_report: { type: 'boolean', description: 'Default true.' },
            report_due_days: { type: 'integer', description: 'Slutrapport senast N dagar efter insatsens slut (default 30).' },
            changes_due_days: { type: 'integer', description: 'Kompletteringsfrist i dagar (default 14).' },
            is_excellence_activity: { type: 'boolean' },
            funding_project: { type: 'string', description: 'Id för default-projektet (valfritt).' },
            default_state_aid_basis: { type: 'string', enum: ['de_minimis', 'art22', 'none'] },
            opens_at: { type: 'string', description: 'ÅÅÅÅ-MM-DD' },
            closes_at: { type: 'string', description: 'ÅÅÅÅ-MM-DD' }
          },
          required: ['title']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'create_support_check_application',
        description:
          'Skapar ett UTKAST till ansökan om stödcheck för ett bolag ' +
          '(support_check_applications, § 46) med insatserna ur användarens ' +
          'beskrivning: rubrik, vad/mål/tidplan, kostnad, spetskompetens. ' +
          'Utkastet skickas in och SIGNERAS av firmatecknaren i /checkar — ' +
          'agenten kan aldrig skicka in, bedöma, sätta finansiering eller ' +
          'besluta. Slå upp check_type_id via query_collection på ' +
          'support_check_types och startup_id via search_records. Skriv inga ' +
          'personnummer; deltagare anges som roller.',
        parameters: {
          type: 'object',
          properties: {
            check_type_id: { type: 'string', description: 'Id för checktypen.' },
            startup_id: { type: 'string', description: 'Bolagets id.' },
            title: { type: 'string', description: 'Rubrik på ansökan.' },
            activities: {
              type: 'array',
              description: 'Insatser i prioriteringsordning (max 6).',
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  description: { type: 'string', description: 'Vad, mål, omfattning, varför prioriterat, grov tidplan.' },
                  participants: { type: 'string', description: 'Vem från bolaget medverkar (roller).' },
                  cost_sek: { type: 'number', description: 'Grov uppskattad kostnad i SEK.' },
                  expert_need: { type: 'string', description: 'Behov av spetskompetens.' },
                  ends_at: { type: 'string', description: 'Planerat slutdatum ÅÅÅÅ-MM-DD.' }
                },
                required: ['title', 'description']
              }
            },
            requested_amount_sek: { type: 'number', description: 'Sökt belopp; tomt = summan av insatserna.' },
            activity_end_date: { type: 'string', description: 'ÅÅÅÅ-MM-DD' },
            applicant_note: { type: 'string', description: 'Följebrev / hur resurser avsätts.' }
          },
          required: ['check_type_id', 'startup_id', 'activities']
        }
      }
    });
    // Målstyrning & verksamhetsplan (§ 42). Måltal, årsstatus och manuella
    // värden sätts av en människa i /mal — agenten föreslår i text.
    tools.push({
      type: 'function',
      function: {
        name: 'create_goal',
        description:
          'Lägger till ett mål i årets verksamhetsplan (/mal, § 42) under ett av ' +
          'Movexums fokusområden (eller projekt = Projektmål), med ägande team. kind=overall = ÖVERGRIPANDE ' +
          'mål (organisation/team, kräver admin/incubator_lead); kind=personal = ' +
          'användarens EGET personliga mål (målet blir alltid den inloggades — du ' +
          'kan inte sätta personliga mål åt andra). Indikatorer med måltal läggs ' +
          'till med add_goal_indicator (måltalet sätter en människa). ' +
          'Verksamhetsåret måste finnas (skapas av ledningen i /mal). Skriv aldrig ' +
          'personnamn i mål eller beskrivning.',
        parameters: {
          type: 'object',
          properties: {
            year: { type: 'integer', description: 'Verksamhetsår (default: aktivt år).' },
            focus_area: { type: 'string', enum: [...GOAL_FOCUS_AREAS], description: 'Fokusområde.' },
            title: { type: 'string', description: 'Målet (max 200 tecken), t.ex. "Konvertering 50 % från ink till acc inom 8 månader".' },
            description: { type: 'string', description: 'Valfri beskrivning (max 2000, inga personuppgifter).' },
            owner_team: { type: 'string', enum: [...GOAL_OWNER_TEAMS], description: 'Ägande team (default gemensamt).' },
            kind: { type: 'string', enum: [...GOAL_KINDS], description: 'overall = övergripande (default), personal = mitt personliga mål.' },
            level: {
              type: 'string',
              enum: [...GOAL_LEVELS],
              description: 'Key result-nivå: organisation, team, project, project_indicator eller personal (= personligt mål).'
            },
            subteam: { type: 'string', description: 'Delteam/projekt under teamet, t.ex. "Sprint-X 2 – Kapital" eller "EOI" (max 80).' },
            parent_goal_id: { type: 'string', description: 'Id för det överliggande målet målet bidrar till (samma år; slå upp via query_collection på goals).' }
          },
          required: ['focus_area', 'title']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'add_goal_indicator',
        description:
          'Lägger till en indikator på ett mål. source=computed kopplar den till ' +
          'ett nyckeltal i metrikregistret (värdet räknas ur data automatiskt), ' +
          'source=manual = kvartalsvis mänsklig bedömning. Måltalet (target) kan du ' +
          'INTE sätta — föreslå det i text så ledningen sätter det i /mal. Slå upp ' +
          'goal_id via query_collection på goals.',
        parameters: {
          type: 'object',
          properties: {
            goal_id: { type: 'string', description: 'Målets id.' },
            label: { type: 'string', description: 'Indikatorns etikett (max 200).' },
            source: { type: 'string', enum: ['computed', 'manual'] },
            metric_key: {
              type: 'string',
              // Bara tenant-mått utan känslighet: art. 9-aggregat (§ 41.2) väljs av en människa i /mal.
              enum: AGENT_METRIC_KEYS,
              description: 'Bara för computed: ' + AGENT_METRIC_KEYS.map((k) => `${k} = ${METRIC_DEFINITIONS[k].label}`).join('; ')
            },
            unit: { type: 'string', enum: [...GOAL_INDICATOR_UNITS], description: 'Bara för manual (default bool).' }
          },
          required: ['goal_id', 'label', 'source']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'set_goal_status',
        description:
          'Rapporterar kvartalsstatus på en indikator ("markera medarbetarindex som ' +
          'försenad i Q3, kommentar: väntar på enkätmotor"). För beräknade ' +
          'indikatorer hämtas värdet ur data automatiskt; ett manuellt värde anges ' +
          'av en människa i /mal. Slå upp indicator_id via query_collection på ' +
          'goal_indicators. Kommentaren får inte innehålla personuppgifter.',
        parameters: {
          type: 'object',
          properties: {
            indicator_id: { type: 'string' },
            quarter: { type: 'integer', minimum: 1, maximum: 4, description: 'Default: innevarande kvartal.' },
            status: {
              type: 'string',
              enum: [...GOAL_STATUSES],
              description: 'on_track = I fas, risk = Risk (riskerar att inte nås), delayed = Försenad, not_started = Ej startad, done = Klar.'
            },
            comment: { type: 'string', description: 'Kort motivering (max 2000).' }
          },
          required: ['indicator_id', 'status']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'request_approval',
        description:
          'Visar en Godkänn/Avbryt-knapp för användaren i chatten. Använd ' +
          'ENBART före en KRITISK åtgärd: juridiskt/ekonomiskt bindande eller ' +
          'svår att ångra (t.ex. registrera de minimis-stöd), återkommande ' +
          'kostnad (schemalägga en agent), något som berör MÅNGA poster på en ' +
          'gång, eller något som går utöver vad användaren uttryckligen bad om. ' +
          'ALDRIG för rutinåtgärder (utkast, anteckningar, kort, KPI:er, ' +
          'tilldelningar) — de utför du direkt utan att fråga. Anropa det EN ' +
          'gång, avsluta sedan svaret KORT utan att utföra åtgärden; ' +
          'användarens beslut kommer som nästa meddelande ("Godkänn" eller ' +
          '"Avbryt").',
        parameters: {
          type: 'object',
          properties: {
            summary: {
              type: 'string',
              description:
                'Kort (1–2 meningar) beskrivning av exakt vad som utförs vid ' +
                'godkännande, t.ex. "Registrerar de minimis-stöd på 200 000 kr ' +
                'från Vinnova för Acme AB." Inga personuppgifter.'
            }
          },
          required: ['summary']
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'start_meeting',
        description:
          'Förbereder MÖTESLÄGET i chatten (§ 34): visar ett möteskort med en ' +
          '"Starta mötet"-knapp för användaren. Använd när användaren vill ' +
          'starta/spela in/transkribera ett möte (t.ex. "starta ett möte med ' +
          'Fixkod", "spela in ledningsgruppsmötet", "möte med Region Gävleborg"). ' +
          'Mötestyp: `startup` (bolag i portföljen — ange bolagsnamnet, det ' +
          'fuzzy-matchas och förifylls), `internal` (Movexum-internt: ' +
          'ledningsgrupp, styrelse, team) eller `external` (partner, kommun, ' +
          'investerare, annan part som INTE är ett portföljbolag). För ' +
          'internal/external anger du motparten/forumet i `counterpart` (en ' +
          'organisation eller ett forum — aldrig personnamn). Du kan ALDRIG ' +
          'starta själva inspelningen — det, och samtyckesbekräftelsen, är ' +
          'alltid ett mänskligt klick. Anropa EN gång och avsluta sedan svaret ' +
          'KORT (t.ex. "Klart — tryck på Starta mötet när ni är redo").',
        parameters: {
          type: 'object',
          properties: {
            kind: {
              type: 'string',
              enum: ['startup', 'internal', 'external'],
              description:
                'Mötestyp. Default `startup`. `internal` = Movexum-internt, `external` = extern part som inte är ett portföljbolag.'
            },
            startup_name: {
              type: 'string',
              description:
                'Bolaget mötet gäller (bara kind=startup), som användaren uttryckte det (fuzzy-matchas). Valfritt.'
            },
            counterpart: {
              type: 'string',
              description:
                'Vem/vad mötet gäller för internal/external, t.ex. "Ledningsgruppen", "Region Gävleborg", "Almi". Organisation/forum — inga personnamn. Valfritt.'
            },
            title: {
              type: 'string',
              description: 'Kort mötestitel, t.ex. "Coachmöte" eller "Uppföljning Q3". Valfritt.'
            }
          }
        }
      }
    });
  }

  // Tvärsessions-minne (Fas 2). memory_read är read-only och kan ges till
  // autonoma staff-körningar; memory_write kräver agent-actor (interaktiv
  // staff-chatt med människa-i-loopen).
  if (options.includeMemory) {
    tools.push({
      type: 'function',
      function: {
        name: 'memory_read',
        description:
          'Läser agentens tvärsessions-minne för denna tenant. Utan `key` ' +
          'listas alla minnesnycklar med innehåll; med `key` returneras just ' +
          'den noteringen. Varje notering har en `category` (' +
          AGENT_MEMORY_CATEGORY_IDS.join(', ') +
          '); filtrera med `category` för att bara läsa en sorts noteringar. ' +
          'Använd för att minnas tidigare slutsatser eller pågående trådar ' +
          'mellan körningar.',
        parameters: {
          type: 'object',
          properties: {
            key: {
              type: 'string',
              description: 'Valfri nyckel att läsa. Lämna tomt för att lista allt.'
            },
            category: {
              type: 'string',
              enum: [...AGENT_MEMORY_CATEGORY_IDS],
              description: 'Valfritt kategorifilter.'
            }
          }
        }
      }
    });
    if (options.actor?.kind === 'agent' && options.includeWrites !== false) {
      tools.push({
        type: 'function',
        function: {
          name: 'memory_write',
          description:
            'Sparar/uppdaterar en notering i agentens tvärsessions-minne (per ' +
            'tenant). Använd för slutsatser värda att minnas till nästa körning. ' +
            'Lagra ALDRIG personuppgifter — bara aggregerade observationer. ' +
            'Skriver över en befintlig nyckel. Ange ALLTID `category` så att ' +
            'personalen får överblick över minnet: ' +
            AGENT_MEMORY_CATEGORIES.map((c) => `${c.id} = ${c.description}`).join(' | ') +
            '.',
          parameters: {
            type: 'object',
            properties: {
              key: {
                type: 'string',
                description: 'Kort nyckel/rubrik (max 200 tecken), t.ex. "portfölj/risker".'
              },
              content: {
                type: 'string',
                description: 'Innehåll att spara (max 8000 tecken).'
              },
              category: {
                type: 'string',
                enum: [...AGENT_MEMORY_CATEGORY_IDS],
                description:
                  'Vilken sorts notering det är (en av kategorierna). Utelämnas den ' +
                  'härleds en kategori ur nyckel + innehåll.'
              }
            },
            required: ['key', 'content', 'category']
          }
        }
      });
    }
  }

  // Dokumentgenerering (PPTX/XLSX/DOCX/PDF). Bara agent-actor i en
  // interaktiv yta där en människa laddar ned/granskar (människa-i-loopen,
  // § 10). Modellen levererar ett TYPAT spec; servern renderar
  // deterministiskt → inga hallucinerade siffror.
  if (options.includeDocuments && options.actor?.kind === 'agent') {
    tools.push({
      type: 'function',
      function: {
        name: 'generate_document',
        description:
          'Skapar ett snyggt, brandat dokument (PowerPoint/Excel/Word/PDF) av sammanställd ' +
          'data. Dokumentet öppnas direkt i chatten där användaren kan läsa och redigera det ' +
          '— och ladda ned filen. Ska ett dokument som redan finns i chatten ÄNDRAS: använd ' +
          '`edit_document`, inte detta verktyg. VIKTIGT: alla siffror ' +
          'och fakta MÅSTE komma från tidigare query_collection-svar i denna ' +
          'konversation — hitta ALDRIG på data. Systemet renderar filen ' +
          'deterministiskt i Movexums formspråk (samma som Movexums sociala kanaler: ' +
          'foton ur bildbanken med vit text på omslag/sektioner/citat, svart/vitt och EN ' +
          'accentfärg, Sora-rubriker, versala etiketter, tunna linjer, rundade staplar) ' +
          'och sparar den i användarens privata Filer. Foton ur Kommunikationsportalens ' +
          'bildbank läggs automatiskt i PRESENTATIONER och i Kommunikationens mallar ' +
          '(onepager, pressmeddelande, inbjudan, program, kommunikationsplan) — övriga ' +
          'Word-/PDF-dokument (rapporter, PM, underlag) får INGET foto. Skicka `photo_ids` ' +
          'bara om användaren uttryckligen bett om bilder eller valt specifika foton ' +
          '(id:n ur comm_resources med section = bildbank).\n' +
          'BÖRJA med att välja en `template` som matchar uppgiften och följ dess ' +
          'struktur — det ger ett professionellt resultat. Tillgängliga mallar:\n' +
          listTemplateSummaries() +
          '\nAnvänd `slides` för pptx, `sheets` för xlsx, `sections` för docx/pdf. ' +
          'KALKYLBLAD (xlsx) är riktiga Excel-blad: skriv FORMLER för allt som räknas fram ' +
          '("=SUM(B2:B10)", "=B2/C2") i stället för färdiga tal — användaren kan ändra cellerna ' +
          'i chatten och i Excel, och svaret talar om ifall någon formel ger fel. ' +
          'Använd RIKA element där det passar: `kpis` (nyckeltal som stat-kort), ' +
          '`callout` (färgkodad insikt), `quote`, och `chart` (för att visualisera ' +
          'trender — föredra diagram framför långa siffertabeller).',
        parameters: {
          type: 'object',
          properties: {
            template: {
              type: 'string',
              enum: TEMPLATE_IDS,
              description: 'Mall/blueprint att följa (rekommenderas). Sätter format + accent och styr strukturen.'
            },
            kind: { type: 'string', enum: ['pptx', 'xlsx', 'docx', 'pdf'], description: 'Filformat' },
            accent: {
              type: 'string',
              enum: ['blue', 'purple', 'teal', 'green'],
              description: 'Accenttema (signaturfärg). Default blue (Movexum mörkblå).'
            },
            theme: {
              type: 'string',
              enum: ['light', 'dark'],
              description: 'PowerPoint: ljus (default) eller mörk variant (svart bakgrund — för scen/storskärm).'
            },
            title: { type: 'string', description: 'Dokumentets titel (visas på försättssidan; i ett brev = ämnesraden)' },
            eyebrow: {
              type: 'string',
              description: 'Kort etikett i versaler på omslag och sidor, t.ex. "Frukostmöte", "Styrelsemöte", "Kvartalsrapport" (max 3 ord).'
            },
            photo_ids: {
              type: 'array',
              items: { type: 'string' },
              description:
                'Valfritt: id:n på foton i bildbanken (comm_resources, section = bildbank) som ska användas, i ordning. ' +
                'Bara när användaren bett om bilder — ett Word-/PDF-dokument utanför Kommunikation får annars inget foto. ' +
                'Utelämna för automatiskt val i presentationer.'
            },
            cover_photo: {
              type: 'string',
              description:
                'Omslagets foto (presentation, Word, PDF): "none" = inget foto på omslaget (svart yta), eller id för ett foto i bildbanken. ' +
                'Utelämna för att låta plattformen välja.'
            },
            subtitle: { type: 'string', description: 'Valfri undertitel' },
            letter: {
              type: 'object',
              description:
                'Word/PDF: rendera som brev i Movexums brevmall (inget omslag). Brödtexten läggs i `sections`. ' +
                'Hitta aldrig på mottagare eller signatur — fråga användaren om de saknas.',
              properties: {
                recipient: { type: 'array', items: { type: 'string' }, description: 'Mottagarens rader (namn, organisation, adress).' },
                sender: { type: 'array', items: { type: 'string' }, description: 'Avsändarrader i brevhuvudet. Default "Movexum".' },
                place: { type: 'string', description: 'Ort, t.ex. "Gävle".' },
                date: { type: 'string', description: 'Datum som text. Default dagens datum.' },
                reference: { type: 'string', description: 'Vår referens / diarienummer.' },
                greeting: { type: 'string', description: 'Inledande hälsning, t.ex. "Hej Anna,".' },
                closing: { type: 'string', description: 'Avslutning. Default "Med vänliga hälsningar".' },
                signature: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    title: { type: 'string' },
                    organization: { type: 'string' },
                    email: { type: 'string' },
                    phone: { type: 'string' }
                  },
                  required: ['name']
                }
              }
            },
            slides: { type: 'array', description: 'PPTX: en post per slide.', items: SLIDE_ITEM_SCHEMA },
            sheets: {
              type: 'array',
              description: 'XLSX: ett blad per post — rad 1 = rubriker, rows[0] = rad 2. Formler som "=SUM(B2:B10)".',
              items: SHEET_ITEM_SCHEMA
            },
            sections: { type: 'array', description: 'DOCX/PDF: en post per sektion.', items: SECTION_ITEM_SCHEMA }
          },
          required: ['kind', 'title']
        }
      }
    });

    // Dokument i chatten (§ 64): läsa och ändra ett dokument som redan finns i
    // samtalet. Ändringen bygger om SAMMA fil (ny version) — användaren ser
    // den direkt i dokumentpanelen och kan återställa föregående version.
    tools.push({
      type: 'function',
      function: {
        name: 'read_document',
        description:
          'Läser ett dokument som skapats i chatten (presentation, rapport, brev, kalkylblad) så att du kan ' +
          'ändra det. Utan `user_file_id`: listar dokumenten i den här chatten. Med `user_file_id`: ' +
          'returnerar dokumentets innehåll, där varje bild/avsnitt/blad har en `position` som ' +
          '`edit_document` pekar på. Anropa ALLTID detta före `edit_document` — användaren kan ha ' +
          'redigerat dokumentet själv sedan du skapade det.',
        parameters: {
          type: 'object',
          properties: {
            user_file_id: { type: 'string', description: 'Dokumentets id (ur listan över dokument i chatten).' },
            positions: {
              type: 'array',
              items: { type: 'integer' },
              description: 'Valfritt: bara dessa positioner (för stora dokument).'
            },
            row_start: {
              type: 'integer',
              description: 'Kalkylblad: första raden (Excel-radnummer, minst 2) i fönstret om 40 rader som visas. Default 2.'
            }
          }
        }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'edit_document',
        description:
          'Ändrar ett BEFINTLIGT dokument i chatten i stället för att skapa ett nytt. Använd det när ' +
          'användaren vill justera något i ett dokument som redan finns ("korta ned bild 3", "lägg till ' +
          'ett avsnitt om risker", "byt titel", "gör den mörk"). Skicka bara de ändringar som behövs — ' +
          'allt annat lämnas orört. Filen byggs om och den nya versionen visas direkt för användaren, ' +
          'som kan återställa den föregående. `position` är postens plats enligt `read_document` ' +
          '(1 = första posten). I en presentation är omslaget bild 1 och styrs av title/subtitle/eyebrow ' +
          '(set_meta); position 1 visas alltså som bild 2. BILDER: omslagets foto tas bort med ' +
          'set_meta + cover_photo:"none" (presentation, Word och PDF — i Word/PDF är det dokumentets ' +
          'enda foto), byts med ett id ur bildbanken och återställs med "auto". En presentation har ' +
          'dessutom closing_photo (avslutningsbilden) och `photo` per bild. Ett diagram tas bort genom ' +
          'att ersätta posten utan `chart`. I ett KALKYLBLAD ändras celler med ' +
          'set_cells (värden och formler), fill (dra en formel nedåt), format_cells, insert_rows/append_rows, ' +
          'delete_rows, insert_columns, delete_columns, sort_rows och rename_sheet — `position` är då bladets plats ' +
          '(kan utelämnas när dokumentet har ett blad). Ersätt aldrig ett helt blad för att ändra några celler. ' +
          'Samma regler som för generate_document: ' +
          'hitta aldrig på siffror. Skapa ett NYTT dokument med generate_document bara när användaren ' +
          'ber om ett annat dokument eller ett annat format.',
        parameters: {
          type: 'object',
          properties: {
            user_file_id: { type: 'string', description: 'Dokumentet som ska ändras.' },
            operations: {
              type: 'array',
              description: 'Ändringarna, i ordning. Positioner räknas mot läget EFTER föregående ändring.',
              items: {
                type: 'object',
                properties: {
                  op: {
                    type: 'string',
                    enum: [
                      'set_meta',
                      'replace',
                      'insert',
                      'append',
                      'remove',
                      'move',
                      'replace_all',
                      'set_cells',
                      'fill',
                      'format_cells',
                      'insert_rows',
                      'append_rows',
                      'delete_rows',
                      'insert_columns',
                      'delete_columns',
                      'sort_rows',
                      'rename_sheet'
                    ],
                    description:
                      'set_meta = titel/undertitel/etikett/accent/tema/brevuppgifter/omslagets foto. replace = ersätt posten på `position`. ' +
                      'insert = ny post på `position`. append = ny post sist. remove = ta bort posten på `position`. ' +
                      'move = flytta `from` till `to`. replace_all = ersätt hela listan med `items`. ' +
                      'KALKYLBLAD: set_cells = skriv celler med `cells` ({"D1":"Marginal","D2":"=C2/B2"}) eller `range` (övre vänstra cellen) + `values` (rader). ' +
                      'fill = fyll `target` ("D2:D40") utifrån `source` ("D2") — formler får relativa referenser flyttade, talserier fortsätter. ' +
                      'format_cells = `range` + `style` och/eller `borders`. insert_rows = `count` tomma rader före rad `at` (ev. med `values`). ' +
                      'append_rows = `values` efter sista dataraden (före en summarad, som då räknar med de nya). delete_rows = `count` rader från rad `at`. ' +
                      'insert_columns = före kolumn `at` ("C"), ev. med `labels`. delete_columns = från kolumn `at`. ' +
                      'sort_rows = sortera dataraderna på `column` ("B"), `descending` för fallande. rename_sheet = `name` (formler som pekar på bladet följer med).'
                  },
                  position: { type: 'integer', description: '1-baserad plats (replace, insert, remove). Kalkylblad: bladets plats för celländringar.' },
                  from: { type: 'integer' },
                  to: { type: 'integer' },
                  slide: SLIDE_ITEM_SCHEMA,
                  section: SECTION_ITEM_SCHEMA,
                  sheet: SHEET_ITEM_SCHEMA,
                  items: { type: 'array', items: {}, description: 'replace_all: alla poster (slides, sections eller sheets).' },
                  sheet_name: { type: 'string', description: 'Kalkylblad: bladets namn i stället för `position`.' },
                  cells: { type: 'object', description: 'set_cells: cell → värde, t.ex. {"B2": 1200, "C2": "=B2*0.25", "A7": "Summa"}. null tömmer cellen.' },
                  range: { type: 'string', description: 'set_cells med values: övre vänstra cellen ("A2"). format_cells: området ("A1:D1", "C:C").' },
                  values: { type: 'array', items: { type: 'array', items: {} }, description: 'Rader med cellvärden (set_cells, insert_rows, append_rows).' },
                  source: { type: 'string', description: 'fill: cellen eller området som mönstret tas från ("D2").' },
                  target: { type: 'string', description: 'fill: området som fylls, inklusive källan ("D2:D40").' },
                  style: CELL_STYLE_SCHEMA,
                  borders: { type: 'string', enum: ['all', 'outer', 'top', 'bottom', 'none'], description: 'format_cells: kantlinjer på området.' },
                  at: { type: 'string', description: 'Radnummer som text ("7": insert_rows, delete_rows) eller kolumnbokstav ("C": insert_columns, delete_columns).' },
                  count: { type: 'integer' },
                  labels: { type: 'array', items: { type: 'string' }, description: 'insert_columns: rubriker för de nya kolumnerna.' },
                  column: { type: 'string', description: 'sort_rows: kolumnbokstav.' },
                  descending: { type: 'boolean' },
                  name: { type: 'string', description: 'rename_sheet: nytt bladnamn.' },
                  title: { type: 'string' },
                  subtitle: { type: 'string' },
                  eyebrow: { type: 'string' },
                  accent: { type: 'string', enum: ['blue', 'purple', 'teal', 'green'] },
                  theme: { type: 'string', enum: ['light', 'dark'] },
                  letter: { type: 'object', description: 'Brevuppgifter (samma fält som i generate_document).' },
                  cover_photo: {
                    type: 'string',
                    description:
                      'set_meta: fotot på omslaget (presentation, Word, PDF). "none" = ta bort bilden, "auto" = plattformen väljer, ' +
                      'eller id för ett foto i bildbanken (comm_resources med section = bildbank). Nuvarande värde står i read_document.'
                  },
                  closing_photo: {
                    type: 'string',
                    description: 'set_meta, bara presentation: fotot på avslutningsbilden. Samma värden som cover_photo.'
                  }
                },
                required: ['op']
              }
            }
          },
          required: ['user_file_id', 'operations']
        }
      }
    });

    // Export (§ 66): samma dokument i ett annat format, som en nedladdningsbar
    // kopia. Originalet ändras inte — det är fortfarande det man redigerar.
    tools.push({
      type: 'function',
      function: {
        name: 'export_document',
        description:
          'Exporterar ett dokument i chatten till ett annat filformat och lämnar filen som ett kort att ladda ned. ' +
          'En presentation kan bli PDF (bild för bild, samma utseende) eller Word (samma innehåll som löpande ' +
          'dokument); en rapport eller ett brev kan bli PDF eller Word. Använd det när användaren ber om ' +
          '"som pdf", "exportera till word", "en pdf av presentationen" och liknande — skapa INTE ett nytt ' +
          'dokument med generate_document för det. Exporten bygger på dokumentets senaste version; originalet ' +
          'ändras inte och är fortfarande det som redigeras. Användaren kan också själv välja format under ' +
          '"Ladda ned" i dokumentet.',
        parameters: {
          type: 'object',
          properties: {
            user_file_id: { type: 'string', description: 'Dokumentet som ska exporteras (ur listan över dokument i chatten).' },
            format: { type: 'string', enum: ['pdf', 'docx', 'pptx'], description: 'pdf, docx (Word) eller pptx (PowerPoint).' }
          },
          required: ['user_file_id', 'format']
        }
      }
    });

    // Inline-visualisering: stort, brandat diagram och/eller KPI-kort som visas
    // direkt i chatten (full bredd) och kan laddas ned som PNG/JPEG. Samma
    // determinism-princip som generate_document — modellen levererar ett typat
    // spec, servern renderar; siffrorna måste komma från verktygssvar.
    tools.push({
      type: 'function',
      function: {
        name: 'render_visual',
        description:
          'Visar ett STORT, brandat diagram och/eller nyckeltalskort (statistik) ' +
          'direkt INLINE i chatten — användaren ser det i full bredd och kan ladda ' +
          'ned det som PNG/JPEG-bild. Använd detta PROAKTIVT när användaren vill SE ' +
          'data: trender (line/area), jämförelser och topp-listor (bar/hbar), ' +
          'fördelningar (pie/donut) eller nyckeltal (`kpis` som stat-kort). ' +
          'VIKTIGT: alla siffror MÅSTE komma från tidigare verktygssvar i denna ' +
          'konversation — hitta ALDRIG på data. Ange minst ett av `chart` och ' +
          `\`kpis\`. Max ${MAX_VISUALS_PER_TURN} per svar.`,
        parameters: {
          type: 'object',
          properties: {
            title: {
              type: 'string',
              description: 'Rubrik som visas ovanför visualiseringen.'
            },
            subtitle: {
              type: 'string',
              description: 'Valfri kort underrubrik/förklaring (t.ex. period, urval).'
            },
            chart: CHART_SCHEMA,
            kpis: KPIS_SCHEMA
          }
        }
      }
    });
  }

  return tools;
}

// Människovänliga (svenska) etiketter för live-aktivitetsspåret. Skrivna som
// naturliga substantiv i bestämd form så de läser som en kollega som berättar
// ("Läser bolagen", inte "Läser bolagsdata"). Håller sig på kollektions-/
// dokumenttyp-nivå — aldrig användarvärden eller filter (de kan innehålla namn
// användaren skrev) → PII-fritt och säkert att persistera.
const COLLECTION_LABELS: Record<string, string> = {
  startups: 'bolagen',
  activities: 'aktiviteterna',
  tool_runs: 'AI-körningarna',
  startup_financials: 'bolagens ekonomi',
  startup_kpis: 'nyckeltalen',
  capital_rounds: 'kapitalrundorna',
  intellectual_property: 'immateriella rättigheter',
  agreements: 'avtalen',
  incubator_events: 'evenemangen',
  event_signups: 'anmälningarna',
  startup_phase_history: 'fashistoriken',
  ai_usage_events: 'AI-statistiken',
  contacts: 'kontakterna',
  de_minimis_stod: 'de minimis-stöden',
  compass_leads: 'inflödet',
  onboarding_progress: 'onboardingen',
  annual_wheel_items: 'årshjulet',
  compass_modules: 'intag-modulerna',
  compass_questions: 'modulfrågorna',
  workshops: 'workshopparna'
};

const DOC_LABELS: Record<string, string> = {
  pptx: 'PowerPoint',
  xlsx: 'Excel-fil',
  docx: 'Word-dokument',
  pdf: 'PDF'
};

// Okänd kollektion → visa kollektionsnamnet (schema, inte data) i stället för
// ett generiskt "uppgifterna", så användaren ser vad agenten faktiskt läser.
function collectionLabel(name: string): string {
  if (COLLECTION_LABELS[name]) return COLLECTION_LABELS[name];
  return /^[a-z_][a-z0-9_]{0,63}$/.test(name) ? name : 'uppgifterna';
}

/**
 * Översätter ett tool-call till en kort svensk etikett för aktivitetsspåret
 * ("Läser bolagen", "Skapar PowerPoint") plus en detaljrad om HUR steget körs
 * ("summa av amount_sek per startup · filter på date", se `step-detail.ts`).
 * PII-fri per design: bara verktygsnamn, kollektion/dokumenttyp och fältnamn
 * läses — aldrig filtervärden, sökfrågor eller fältdata.
 */
export function describeToolCall(call: MistralToolCall): { tool: string; label: string; detail?: string } {
  let args: Record<string, unknown> = {};
  try {
    args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
  } catch {
    /* etikett faller tillbaka på verktygsnamnet */
  }
  const name = call.function.name;
  return { tool: name, label: toolCallLabel(name, args), detail: describeStepArgs(name, args) };
}

function toolCallLabel(name: string, args: Record<string, unknown>): string {
  const coll = typeof args.collection === 'string' ? args.collection : '';
  const marketing = marketingToolLabel(name, args);
  if (marketing) return marketing;
  switch (name) {
    case 'query_collection':
      return `Läser ${collectionLabel(coll)}`;
    case 'count_collection':
      return `Räknar ${collectionLabel(coll)}`;
    case 'search_records':
      return `Letar i ${collectionLabel(coll)}`;
    case 'describe_collection':
      return `Tittar närmare på ${collectionLabel(coll)}`;
    case 'aggregate_collection':
      return `Sammanställer ${collectionLabel(coll)}`;
    case 'search_knowledge':
      return 'Söker i kunskapsbasen';
    case 'read_knowledge_document':
      return args.query || args.document_id ? 'Läser kunskapsdokument' : 'Bläddrar i kunskapsbasen';
    case 'my_hr_balance':
      return 'Hämtar dina saldon under Personal';
    case 'search_my_files':
      return 'Söker i dina filer';
    case 'read_my_file':
      return args.query || args.file_id ? 'Läser en av dina filer' : 'Bläddrar i dina filer';
    case 'web_search':
      // Etiketten är medvetet utan sökfrågan (steg-etiketter är PII-fria, § 17.8).
      return 'Söker på internet';
    case 'update_startup_field':
      return 'Uppdaterar bolagsuppgift';
    case 'create_startup_activity':
      return 'Loggar aktivitet';
    case 'update_activity_field':
      return 'Uppdaterar aktivitet';
    case 'create_annual_wheel_item':
      return 'Lägger till i årshjulet';
    case 'update_annual_wheel_item':
      return 'Uppdaterar årshjulet';
    case 'create_compass_module':
      return 'Skapar modul i Startupkompassen';
    case 'add_compass_question':
      return 'Lägger till en fråga i modulen';
    case 'update_compass_module_field':
      return 'Uppdaterar modulen';
    case 'create_workshop':
      return 'Skapar workshop-utkast';
    case 'create_survey':
      return 'Skapar enkät under Utvärdering';
    case 'assign_workshop':
      return 'Tilldelar workshop';
    case 'assign_education_document':
      return 'Tilldelar utbildningsdokument';
    case 'create_task':
      return 'Skapar kanban-kort';
    case 'move_task':
      return 'Flyttar kanban-kort';
    case 'create_event':
      return 'Bokar event';
    case 'create_mission':
      return 'Skapar uppdrags-utkast';
    case 'register_de_minimis_support':
      return 'Registrerar de minimis-stöd';
    case 'add_startup_kpi':
      return 'Registrerar KPI';
    case 'add_capital_round':
      return 'Registrerar kapital';
    case 'schedule_agent':
      return 'Schemalägger agent';
    case 'create_startup_note':
      return 'Skriver anteckning';
    case 'create_org_post': {
      const kind = typeof args.kind === 'string' ? args.kind : '';
      return kind === 'training'
        ? 'Lägger upp internutbildning'
        : kind === 'instruction'
          ? 'Skriver instruktion'
          : 'Skriver på anslagstavlan';
    }
    case 'update_org_post':
      return 'Uppdaterar inlägg på dashboarden';
    case 'create_contact':
      return 'Lägger till kontakt i kontaktboken';
    case 'update_contact_field':
      return 'Uppdaterar kontakt';
    case 'request_contact_use':
      return 'Skickar förfrågan till kontaktägaren';
    case 'decide_contact_request':
      return 'Avgör förfrågan om kontakt';
    case 'create_procurement':
      return 'Registrerar upphandling';
    case 'create_procurement_calloff':
      return 'Registrerar avrop';
    case 'update_procurement_calloff':
      return 'Uppdaterar avrop';
    case 'create_funding_project':
      return 'Skapar finansieringsprojekt';
    case 'create_support_check_type':
      return 'Skapar checktyp';
    case 'create_support_check_application':
      return 'Skapar ansökningsutkast';
    case 'create_goal':
      return 'Lägger till verksamhetsmål';
    case 'add_goal_indicator':
      return 'Lägger till indikator';
    case 'set_goal_status':
      return 'Rapporterar målstatus';
    case 'request_approval':
      return 'Ber om ditt godkännande';
    case 'start_meeting':
      return 'Förbereder mötesläget';
    case 'memory_read':
      return 'Läser minnet';
    case 'memory_write':
      return 'Sparar i minnet';
    case 'generate_document': {
      const kind = typeof args.kind === 'string' ? args.kind : '';
      return `Skapar ${DOC_LABELS[kind] || 'dokument'}`;
    }
    case 'read_document':
      return typeof args.user_file_id === 'string' && args.user_file_id ? 'Läser dokumentet' : 'Listar dokumenten i chatten';
    case 'edit_document':
      return 'Ändrar dokumentet';
    case 'export_document':
      return isExportFormat(args.format) ? `Exporterar som ${EXPORT_FORMAT_NAME[args.format]}` : 'Exporterar dokumentet';
    case 'render_visual':
      return args.chart ? 'Ritar diagram' : 'Tar fram nyckeltalskort';
    default:
      return 'Arbetar';
  }
}

export interface ToolDispatchContext {
  pb: PocketBase;
  tenantId: string;
  collections: ExposedCollection[];
  /**
   * Actor som verktyget körs som. Required när skrivverktyg används —
   * kärnlagret läser actor.kind för att applicera rätt whitelist. För
   * read-only-verktyg ignoreras fältet (tenant räcker).
   */
  actor?: Actor;
  /**
   * Ägare för genererade filer (`generate_document` → `user_files`). Sätts
   * av den interaktiva staff-chatten/tråden. Krävs för dokumentverktyget.
   */
  ownerUserId?: string;
  /** Tråd som ett genererat dokument knyts till (för spårbarhet). */
  chatThreadId?: string;
  /**
   * Mutabel sink: `generate_document` pushar genererade fil-referenser hit
   * så chatt-lagret kan bifoga dem på assistant-svaret (nedladdnings-chip).
   */
  generatedFiles?: GeneratedFileRef[];
  /**
   * Mutabel sink: `render_visual` pushar inline-visualiseringar (diagram/
   * KPI-kort som SVG) hit så chatt-lagret kan bifoga dem på assistant-svaret.
   */
  inlineVisuals?: InlineVisualRef[];
  /**
   * Mutabel sink: `request_approval` pushar en godkännandefråga hit så
   * chatt-lagret kan bifoga den på assistant-svaret (Godkänn/Avbryt-knapp).
   * Sätts bara av interaktiva ytor; max en per tur, och när den är satt
   * spärras ytterligare domänskrivningar i samma tur (DOMAIN_WRITE_TOOLS).
   */
  approvalRequests?: ApprovalRequestRef[];
  /**
   * Mutabel sink: `start_meeting` pushar en mötesförberedelse hit så
   * chatt-lagret kan bifoga ett möteskort ("Starta mötet"-knapp) på
   * assistant-svaret (§ 34). Bara UX — inspelning + samtycke är alltid ett
   * mänskligt klick i mötespanelen. Max en per tur.
   */
  meetingRequests?: MeetingRequestRef[];
  /**
   * Trådens källregister (chat-sources.ts): `web_search` lägger hämtade
   * webbkällor (titel + URL) här och ger dem ett nummer som gäller i hela
   * tråden. Chatt-lagret fyller det med tidigare turers källor, visar
   * källorna i och under svaret och sparar dem på meddelandet (transparens
   * om underlag, EU AI Act art. 13).
   */
  webSources?: WebSearchSourceRef[];
  /** Numren på källorna som söktes fram i den här turen (sätts av `web_search`). */
  webSourcesFetched?: Set<number>;
  /** Räknare för turens webbsökningar (tak: MAX_WEB_SEARCHES_PER_TURN). */
  webSearchCalls?: { count: number };
}

export interface ToolResult {
  ok: boolean;
  data?: unknown;
  error?: string;
  /** Sätts av dubblett-vakten i runAgentLoop när exakt samma anrop upprepas. */
  repeated?: boolean;
  /** Instruktion till modellen (t.ex. "upprepa inte detta anrop"). */
  warning?: string;
}

/**
 * Modellskrivna filter komponeras som `(tenant) && (modelFilter)`. Autonoma
 * körningar (schema/trigger) kör med SUPERUSER-klient utan PB-regler bakom, så
 * ett filter som stänger parentesen i förtid (`) || 1=1 || (`), eller gömmer
 * resten bakom en kommentar, kunde vidga frågan utanför tenanten. Krav:
 * balanserade parenteser UTANFÖR strängliteraler, inga kommentarer, ingen
 * radbrytning. `runQueryCollection` verifierar dessutom tenantfältet på varje
 * returnerad rad (defense-in-depth).
 */
function validateFilter(filter: string): string | null {
  if (filter.length > MAX_FILTER_LENGTH) return 'Filter för långt.';
  if (/@request\b/i.test(filter)) return 'Filter får inte innehålla @request.';
  if (/@collection\b/i.test(filter)) return 'Filter får inte innehålla @collection.';
  if (/[\r\n]/.test(filter)) return 'Filter får inte innehålla radbrytningar.';
  if (filter.includes('//') || filter.includes('/*')) return 'Filter får inte innehålla kommentarer.';
  if (filter.includes('\\')) return 'Filter får inte innehålla bakstreck.';
  let depth = 0;
  let quote: string | null = null;
  for (const ch of filter) {
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth < 0) return 'Filter har obalanserade parenteser.';
    }
  }
  if (quote) return 'Filter har en oavslutad sträng.';
  if (depth !== 0) return 'Filter har obalanserade parenteser.';
  return null;
}

/**
 * Tenant-verifiering av returnerade rader när tenantfältet ligger direkt på
 * posten (`tenant`); relationsvägar (`startup.tenant`) kan inte verifieras
 * utan expand och täcks av filtervalideringen ovan. Fail-closed per rad.
 */
function dropForeignTenantRows<T extends Record<string, unknown>>(
  items: T[],
  collection: { tenantField: string | null },
  tenantId: string
): T[] {
  const field = collection.tenantField;
  if (!field || field.includes('.')) return items;
  return items.filter((item) => {
    const v = item[field];
    return v === tenantId || (Array.isArray(v) && v.includes(tenantId));
  });
}

/**
 * Gör om ett PocketBase-fel till ett ÅTGÄRDBART felmeddelande för modellen.
 * PB svarar med ett generiskt 400 ("Something went wrong while processing
 * your request.") vid t.ex. okänt fältnamn i filter/sort — det gav modellen
 * noll att självkorrigera på, så den körde om samma fråga tills steg-taket
 * tog slut. Här pekar vi i stället ut trolig orsak + nästa steg.
 */
function pbErrorMessage(err: unknown, fallback: string): string {
  const e = err as {
    status?: number;
    response?: { message?: string; data?: Record<string, unknown> };
    message?: string;
  };
  const status = typeof e?.status === 'number' ? e.status : undefined;
  const fieldErrors: string[] = [];
  const data = e?.response?.data;
  if (data && typeof data === 'object') {
    for (const [field, info] of Object.entries(data)) {
      const msg = (info as { message?: unknown } | null)?.message;
      if (typeof msg === 'string' && msg) fieldErrors.push(`${field}: ${msg}`);
    }
  }
  const detail = fieldErrors.length > 0 ? ` Detaljer: ${fieldErrors.join('; ')}.` : '';
  if (status === 400) {
    return (
      'Ogiltig fråga (400) — troligen ett okänt fältnamn i filter/sort eller ' +
      'ogiltig filtersyntax.' +
      detail +
      ' Kör describe_collection för att se kollektionens giltiga fält och ' +
      'försök sedan med ett ÄNDRAT anrop — upprepa inte exakt samma.'
    );
  }
  if (status === 403 || status === 404) {
    return (
      `Åtkomst nekad eller hittades inte (${status}) — kollektionen/posten ` +
      'är inte läsbar i detta sammanhang. Prova en annan kollektion.' +
      detail
    );
  }
  if (typeof e?.message === 'string' && e.message) return e.message + detail;
  return fallback;
}

function truncateValue(value: unknown): unknown {
  if (typeof value === 'string' && value.length > MAX_FIELD_LENGTH) {
    return value.slice(0, MAX_FIELD_LENGTH) + '…';
  }
  if (Array.isArray(value)) {
    return value.map(truncateValue);
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = truncateValue(v);
    }
    return out;
  }
  return value;
}

async function runQueryCollection(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const collectionName = String(args.collection ?? '');
  const collection = getExposedCollection(ctx.collections, collectionName);
  if (!collection) {
    const available = ctx.collections.map((c) => c.name).join(', ');
    return {
      ok: false,
      error: `Kollektion '${collectionName}' är inte exponerad. Välj från: ${available}`
    };
  }

  const modelFilter = typeof args.filter === 'string' ? args.filter.trim() : '';
  if (modelFilter) {
    const err = validateFilter(modelFilter);
    if (err) return { ok: false, error: err };
  }

  const sort = typeof args.sort === 'string' ? args.sort.trim().slice(0, MAX_SORT_LENGTH) : undefined;
  const expand =
    typeof args.expand === 'string' ? args.expand.trim().slice(0, MAX_EXPAND_LENGTH) : undefined;
  let fields =
    typeof args.fields === 'string' ? args.fields.trim().slice(0, MAX_EXPAND_LENGTH) : undefined;
  // Tenant-efterkontrollen (dropForeignTenantRows) behöver tenantfältet på
  // varje rad — en `fields`-projektion utan det får inte tömma resultatet
  // (och inte heller kringgå kontrollen).
  const directTenantField =
    collection.tenantField && !collection.tenantField.includes('.') ? collection.tenantField : null;
  if (fields && directTenantField) {
    const listed = fields.split(',').map((f) => f.trim());
    if (!listed.includes(directTenantField) && !listed.includes('*')) fields = `${fields},${directTenantField}`;
  }

  let limit = 20;
  if (typeof args.limit === 'number' && Number.isFinite(args.limit)) {
    limit = Math.max(1, Math.min(MAX_RESULT_ROWS, Math.floor(args.limit)));
  }

  const finalFilter = composeFilter(collection, ctx.tenantId, modelFilter);

  try {
    const result = await ctx.pb.collection(collection.name).getList(1, limit, {
      filter: finalFilter || undefined,
      sort: sort || undefined,
      expand: expand || undefined,
      fields: fields || undefined
    });

    const own = dropForeignTenantRows(result.items as Record<string, unknown>[], collection, ctx.tenantId);
    const items = own.map((item: Record<string, unknown>) => {
      const masked = maskRecord(item, collection);
      return truncateValue(masked) as Record<string, unknown>;
    });

    return {
      ok: true,
      data: {
        collection: collection.name,
        total: result.totalItems,
        returned: items.length,
        items
      }
    };
  } catch (err) {
    return { ok: false, error: pbErrorMessage(err, 'Okänt fel vid query.') };
  }
}

async function runCountCollection(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const collectionName = String(args.collection ?? '');
  const collection = getExposedCollection(ctx.collections, collectionName);
  if (!collection) {
    const available = ctx.collections.map((c) => c.name).join(', ');
    return {
      ok: false,
      error: `Kollektion '${collectionName}' är inte exponerad. Välj från: ${available}`
    };
  }

  const modelFilter = typeof args.filter === 'string' ? args.filter.trim() : '';
  if (modelFilter) {
    const err = validateFilter(modelFilter);
    if (err) return { ok: false, error: err };
  }

  const finalFilter = composeFilter(collection, ctx.tenantId, modelFilter);

  try {
    const result = await ctx.pb.collection(collection.name).getList(1, 1, {
      filter: finalFilter || undefined,
      fields: 'id'
    });
    return {
      ok: true,
      data: { collection: collection.name, count: result.totalItems }
    };
  } catch (err) {
    return { ok: false, error: pbErrorMessage(err, 'Okänt fel vid count.') };
  }
}

/** Plockar ut de (redan maskade) strängvärden en post kan fuzzy-matchas mot. */
function recordSearchTexts(record: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(record)) {
    if (SYSTEM_RECORD_KEYS.has(k)) continue;
    if (typeof v === 'string' && v.trim()) out.push(v);
  }
  return out;
}

async function runSearchRecords(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const collectionName = String(args.collection ?? '');
  const collection = getExposedCollection(ctx.collections, collectionName);
  if (!collection) {
    const available = ctx.collections.map((c) => c.name).join(', ');
    return { ok: false, error: `Kollektion '${collectionName}' är inte exponerad. Välj från: ${available}` };
  }

  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query) return { ok: false, error: 'query saknas.' };

  let limit = 8;
  if (typeof args.limit === 'number' && Number.isFinite(args.limit)) {
    limit = Math.max(1, Math.min(MAX_SEARCH_LIMIT, Math.floor(args.limit)));
  }

  const tokens = significantTokens(query);
  // Bred OR-`~`-förfiltrering på fria textfält (aldrig maskade fält) för att
  // dra in kandidater billigt. Felstavningar fångas av JS-rankingen nedan via
  // den ofiltrerade fallbacken.
  const textFields = searchableTextFields(collection);
  const prefilterClauses: string[] = [];
  for (const tok of tokens.slice(0, 6)) {
    const safe = escFilter(tok);
    for (const f of textFields.slice(0, 6)) prefilterClauses.push(`${f} ~ "${safe}"`);
  }
  const prefilter = prefilterClauses.join(' || ');

  const candidates: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  const addFrom = async (modelFilter: string): Promise<void> => {
    const res = await ctx.pb
      .collection(collection.name)
      .getList(1, SEARCH_CANDIDATE_FETCH, {
        filter: composeFilter(collection, ctx.tenantId, modelFilter) || undefined
      });
    for (const item of res.items as Record<string, unknown>[]) {
      const id = String(item.id ?? '');
      if (id && !seen.has(id)) {
        seen.add(id);
        candidates.push(item);
      }
    }
  };

  try {
    if (prefilter && prefilter.length <= MAX_FILTER_LENGTH) await addFrom(prefilter);
    // Ofiltrerad fallback: ger felstavnings-recall + funkar när schemats
    // textfält är okända (statisk fallback). Capad till SEARCH_CANDIDATE_FETCH.
    if (candidates.length < Math.max(limit, 10)) await addFrom('');
  } catch (err) {
    return { ok: false, error: pbErrorMessage(err, 'Okänt fel vid sökning.') };
  }

  const masked = candidates.map((c) => maskRecord(c, collection));
  const ranked = rankCandidates(query, masked, recordSearchTexts, {
    limit,
    threshold: SEARCH_THRESHOLD
  });

  return {
    ok: true,
    data: {
      collection: collection.name,
      query,
      matched: ranked.length,
      items: ranked.map((r) => ({
        score: r.score,
        record: truncateValue(r.item)
      }))
    }
  };
}

async function runDescribeCollection(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const collectionName = String(args.collection ?? '');
  const collection = getExposedCollection(ctx.collections, collectionName);
  if (!collection) {
    const available = ctx.collections.map((c) => c.name).join(', ');
    return { ok: false, error: `Kollektion '${collectionName}' är inte exponerad. Välj från: ${available}` };
  }

  const fields = collection.fields.map((f) => ({
    name: f.name,
    type: f.type,
    ...(f.values && f.values.length > 0 ? { values: f.values } : {}),
    ...(collection.maskedFields.includes(f.name) ? { masked: true } : {})
  }));

  const data: Record<string, unknown> = {
    collection: collection.name,
    tenant_scoped: Boolean(collection.tenantField),
    fields
  };

  const field = typeof args.field === 'string' ? args.field.trim() : '';
  if (field) {
    if (field.includes('.')) {
      return { ok: false, error: 'Endast enkla fältnamn stöds (inga punkter).' };
    }
    if (collection.maskedFields.includes(field)) {
      return { ok: false, error: `Fältet '${field}' är maskat (PII) och kan inte listas.` };
    }
    try {
      const res = await ctx.pb.collection(collection.name).getList(1, MAX_AGG_SCAN, {
        filter: composeFilter(collection, ctx.tenantId, '') || undefined,
        fields: field
      });
      const distinct: unknown[] = [];
      const seen = new Set<string>();
      for (const item of res.items as Record<string, unknown>[]) {
        const v = item[field];
        if (v === null || v === undefined || v === '') continue;
        const key = String(v);
        if (!seen.has(key)) {
          seen.add(key);
          distinct.push(v);
          if (distinct.length >= MAX_DISTINCT_VALUES) break;
        }
      }
      data.distinct_values = {
        field,
        values: distinct,
        capped: res.totalItems > res.items.length
      };
    } catch (err) {
      return { ok: false, error: pbErrorMessage(err, 'Kunde inte läsa fältvärden.') };
    }
  }

  return { ok: true, data };
}

async function runAggregateCollection(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const collectionName = String(args.collection ?? '');
  const collection = getExposedCollection(ctx.collections, collectionName);
  if (!collection) {
    const available = ctx.collections.map((c) => c.name).join(', ');
    return { ok: false, error: `Kollektion '${collectionName}' är inte exponerad. Välj från: ${available}` };
  }

  const op = String(args.op ?? '') as AggOp;
  if (!AGG_OPS.includes(op)) {
    return { ok: false, error: `Ogiltig op. Välj en av: ${AGG_OPS.join(', ')}` };
  }

  const field = typeof args.field === 'string' ? args.field.trim() : '';
  const groupBy = typeof args.group_by === 'string' ? args.group_by.trim() : '';

  for (const [label, name] of [
    ['field', field],
    ['group_by', groupBy]
  ] as const) {
    if (!name) continue;
    if (name.includes('.')) return { ok: false, error: `Endast enkla fältnamn stöds (${label}).` };
    if (collection.maskedFields.includes(name)) {
      return { ok: false, error: `Fältet '${name}' är maskat (PII) och kan inte aggregeras.` };
    }
  }
  if (op !== 'count' && !field) {
    return { ok: false, error: `op '${op}' kräver ett numeriskt 'field'.` };
  }

  const modelFilter = typeof args.filter === 'string' ? args.filter.trim() : '';
  if (modelFilter) {
    const err = validateFilter(modelFilter);
    if (err) return { ok: false, error: err };
  }

  const finalFilter = composeFilter(collection, ctx.tenantId, modelFilter) || undefined;

  // Ogrupperad count behöver inga rader — PB:s totalItems är det exakta svaret.
  if (op === 'count' && !groupBy) {
    try {
      const head = await ctx.pb.collection(collection.name).getList(1, 1, { filter: finalFilter, fields: 'id' });
      const result = computeAggregate({ op, rows: [], total: head.totalItems });
      return { ok: true, data: { collection: collection.name, ...result } };
    } catch (err) {
      return { ok: false, error: pbErrorMessage(err, 'Okänt fel vid aggregering.') };
    }
  }

  // Om group_by pekar på ett relationsfält expanderar vi det till ett
  // läsbart namn (name/title/label) så grupperna blir bolagsnamn i stället
  // för id:n. Bara icke-maskade display-fält läses → ingen PII-bakväg.
  const groupField = groupBy
    ? collection.fields.find((f) => f.name === groupBy)
    : undefined;
  const groupIsRelation = groupField?.type === 'relation';

  // Hämta bara de fält som behövs (dataminimering § 9.3). Paginera upp till en
  // hård säkerhetsgräns så att sum/avg/min/max blir EXAKTA för realistiska
  // tenant-storlekar — capas bara vid extrema radmängder (då markeras
  // resultatet `incomplete`, aldrig tyst fel).
  const fieldParts = ['id', field, groupBy].filter(Boolean);
  if (groupIsRelation) {
    for (const disp of GROUP_LABEL_FIELDS) fieldParts.push(`expand.${groupBy}.${disp}`);
  }
  const wanted = fieldParts.join(',');
  try {
    const rawRows: Record<string, unknown>[] = [];
    let total = 0;
    const maxPages = Math.ceil(MAX_AGG_ROWS / AGG_PAGE);
    for (let page = 1; page <= maxPages; page++) {
      const res = await ctx.pb.collection(collection.name).getList(page, AGG_PAGE, {
        filter: finalFilter,
        fields: wanted || undefined,
        expand: groupIsRelation ? groupBy : undefined
      });
      total = res.totalItems;
      rawRows.push(...(res.items as Record<string, unknown>[]));
      if (rawRows.length >= total || res.items.length < AGG_PAGE) break;
    }
    // Normalisera grupp-nyckeln: relations-fält → läsbart namn så att
    // computeAggregate grupperar på "Acme AB" snarare än relations-id.
    const rows = groupIsRelation && groupBy
      ? rawRows.map((r) => ({ ...r, [groupBy]: relationGroupLabel(r, groupBy) }))
      : rawRows;

    const result = computeAggregate({ op, field, groupBy, rows, total });
    return { ok: true, data: { collection: collection.name, ...result } };
  } catch (err) {
    return { ok: false, error: pbErrorMessage(err, 'Okänt fel vid aggregering.') };
  }
}

/**
 * Söker i den tenant-breda kunskapsbasen (org_knowledge, § 26) via RAG. Read-
 * only och tenant-scopad. Loggar query-embeddingens token-utfall i
 * ai_usage_events (surface 'suggestions') när en actor-id finns. Kunskapsbasen
 * är denylistad för query_collection — detta är dess ENDA väg till modellen.
 */
/**
 * Loggar RAG-sökningens token-utfall. Embeddings (mistral-embed) och en ev.
 * LLM-rerank (mistral-small) loggas som SEPARATA ai_usage_events eftersom
 * modellen — och därmed kostnaden — skiljer sig. No-op utan actor-id.
 */
function logKnowledgeUsage(
  ctx: ToolDispatchContext,
  usage: { tokensIn: number; tokensOut: number; rerank?: { tokensIn: number; tokensOut: number } }
): void {
  if (!ctx.actor?.id) return;
  if (usage.tokensIn > 0 || usage.tokensOut > 0) {
    void logAiUsage(ctx.pb, {
      tenant: ctx.tenantId,
      userId: ctx.actor.id,
      surface: 'suggestions',
      model: 'mistral-embed',
      tokensIn: usage.tokensIn,
      tokensOut: usage.tokensOut
    });
  }
  if (usage.rerank && (usage.rerank.tokensIn > 0 || usage.rerank.tokensOut > 0)) {
    void logAiUsage(ctx.pb, {
      tenant: ctx.tenantId,
      userId: ctx.actor.id,
      surface: 'suggestions',
      model: 'mistral-small-latest',
      tokensIn: usage.rerank.tokensIn,
      tokensOut: usage.rerank.tokensOut
    });
  }
}

/**
 * `web_search` — riktig internetsökning via Mistral Web Search (§ 9.8). Ett
 * isolerat conversations-anrop per sökning; bara den sanerade frågan lämnar
 * plattformen. Tokens loggas i `ai_usage_events` (surface dashboard_chat)
 * så sökningen räknas mot månadstaket (§ 9.6). Fel returneras som tydligt
 * verktygsfel så modellen kan säga det rakt ut i stället för att gissa.
 */
async function runWebSearchTool(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query) return { ok: false, error: 'query saknas.' };
  const focus = typeof args.focus === 'string' ? args.focus : undefined;

  // Varje sökning debiteras och ger ett långt underlag — taket hindrar en
  // tur från att skena (art. 15). Räknas innan anropet, så parallella
  // sökningar i samma steg också omfattas.
  // Kontexten skapas per tur; saknar den en räknare får den en här, så
  // taket gäller oavsett vilken yta som exponerar verktyget.
  const calls = (ctx.webSearchCalls ??= { count: 0 });
  if (calls.count >= MAX_WEB_SEARCHES_PER_TURN) {
    return {
      ok: false,
      error:
        `Taket på ${MAX_WEB_SEARCHES_PER_TURN} webbsökningar i en tur är nått. ` +
        'Svara utifrån underlaget du redan har och säg vad som återstår att söka.'
    };
  }
  calls.count += 1;

  let result;
  try {
    result = await runWebSearch({ query, focus });
  } catch (err) {
    console.warn('[web_search] failed', {
      tenant: ctx.tenantId,
      error: err instanceof Error ? err.message : err
    });
    return {
      ok: false,
      error:
        'Webbsökningen misslyckades just nu (tjänsten svarade inte). Säg det ' +
        'rakt ut för användaren och svara utifrån intern data om det går — ' +
        'hitta inte på externa uppgifter.'
    };
  }

  if (ctx.actor?.id && (result.usage.tokensIn > 0 || result.usage.tokensOut > 0)) {
    void logAiUsage(ctx.pb, {
      tenant: ctx.tenantId,
      userId: ctx.actor.id,
      surface: 'dashboard_chat',
      model: result.model,
      tokensIn: result.usage.tokensIn,
      tokensOut: result.usage.tokensOut
    });
  }

  // Källorna får sina nummer i tråden (samma sida = samma nummer i varje
  // tur), och markörerna i underlaget skrivs om till dem.
  const numbers = ctx.webSources
    ? registerSources(ctx.webSources, result.references)
    : result.references.map((_, i) => i + 1);
  if (ctx.webSourcesFetched) for (const n of numbers) ctx.webSourcesFetched.add(n);

  return {
    ok: true,
    data: {
      result: formatWebSearchForModel({
        text: result.text,
        references: result.references,
        numbers
      }),
      sources: result.references.map((r, i) => ({ ...r, n: numbers[i] }))
    }
  };
}

async function runSearchKnowledge(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query) return { ok: false, error: 'query saknas.' };
  let limit: number | undefined;
  if (typeof args.limit === 'number' && Number.isFinite(args.limit)) {
    limit = Math.max(1, Math.min(12, Math.floor(args.limit)));
  }

  const topic = isFileTopic(args.topic) ? args.topic : undefined;

  let result;
  try {
    result = await searchOrgKnowledge(ctx.pb, { tenant: ctx.tenantId, query, topK: limit, topic });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Kunde inte söka i kunskapsbasen.' };
  }

  if (ctx.actor?.id) {
    logKnowledgeUsage(ctx, result.usage);
  }

  if (result.hits.length === 0) {
    return {
      ok: true,
      data: {
        matched: 0,
        note:
          'Inga relevanta textstycken hittades. Gäller frågan ett SPECIFIKT ' +
          'dokument vid namn, eller vill användaren att du analyserar ett helt ' +
          'dokument? Använd read_knowledge_document (lista utan query, läs sedan ' +
          'rätt dokument) — det fångar dokument som fragment-sökningen missar. ' +
          'Annars: svara utifrån databasen om möjligt, annars säg att underlag saknas.'
      }
    };
  }

  return {
    ok: true,
    data: {
      matched: result.hits.length,
      mode: result.mode,
      sources: [...new Set(result.hits.map((h) => h.title))],
      material: renderKnowledgeHits(result.hits)
    }
  };
}

interface OrgKnowledgeRow {
  id: string;
  title?: string;
  filename?: string;
  topic?: string;
  char_count?: number;
  indexed?: boolean;
  extracted_text?: string;
}

/** Kompakt katalog-rad (utan tung extracted_text) för listnings-läget. */
function knowledgeCatalogEntry(r: OrgKnowledgeRow): Record<string, unknown> {
  return {
    document_id: String(r.id),
    title: String(r.title || r.filename || 'Namnlöst dokument'),
    topic: r.topic || null,
    char_count: typeof r.char_count === 'number' ? r.char_count : undefined,
    indexed: Boolean(r.indexed)
  };
}

/** Returnerar (ett sid-fönster av) ETT dokuments hela text till modellen. */
function renderKnowledgeDocSlice(doc: OrgKnowledgeRow, offset: number): ToolResult {
  const text = String(doc.extracted_text ?? '');
  if (!text) {
    return {
      ok: true,
      data: {
        document_id: String(doc.id),
        title: String(doc.title || doc.filename || 'Namnlöst dokument'),
        note:
          'Dokumentet saknar extraherad text (kan vara en skannad bild-PDF). ' +
          'Be användaren ladda upp en textbaserad version.'
      }
    };
  }
  const slice = text.slice(offset, offset + MAX_DOC_CHARS);
  const truncated = offset + MAX_DOC_CHARS < text.length;
  return {
    ok: true,
    data: {
      document_id: String(doc.id),
      title: String(doc.title || doc.filename || 'Namnlöst dokument'),
      topic: doc.topic || null,
      char_count: text.length,
      offset,
      returned_chars: slice.length,
      truncated,
      ...(truncated ? { next_offset: offset + MAX_DOC_CHARS } : {}),
      content: slice,
      ...(truncated
        ? { note: 'Dokumentet är längre — fortsätt med samma verktyg och offset=next_offset.' }
        : {})
    }
  };
}

/**
 * Listar kunskapsbasen eller läser HELA innehållet i ETT namngivet dokument
 * (org_knowledge, § 26). Komplement till `search_knowledge` (fragment-RAG): när
 * användaren refererar ett SPECIFIKT dokument vid namn eller ber om en analys av
 * hela dokumentet räcker inte de topp-K styckena. Read-only och tenant-scopad —
 * läser den redan sanerade (personnummer-fria) `extracted_text`, ingen ny
 * dataväg utöver det `search_knowledge` redan exponerar. Kunskapsbasen är
 * denylistad för query_collection; detta är dess andra kurerade väg till modellen.
 */
async function runReadKnowledgeDocument(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const documentId = typeof args.document_id === 'string' ? args.document_id.trim() : '';
  let offset = 0;
  if (typeof args.offset === 'number' && Number.isFinite(args.offset)) {
    offset = Math.max(0, Math.floor(args.offset));
  }

  const tenantClause = `tenant = "${escFilter(ctx.tenantId)}"`;
  const docFields = 'id,title,filename,topic,char_count,indexed,extracted_text';

  try {
    // 1) Exakt dokument via id — tenant enforce:as i filtret (oavsett pb-typ).
    if (documentId) {
      const doc = await ctx.pb
        .collection(ORG_KNOWLEDGE_COLLECTION)
        .getFirstListItem<OrgKnowledgeRow>(`id = "${escFilter(documentId)}" && ${tenantClause}`, {
          fields: docFields
        })
        .catch(() => null);
      if (!doc) {
        return {
          ok: false,
          error: `Inget kunskapsdokument med id '${documentId}' i kunskapsbasen. Lista först utan query.`
        };
      }
      return renderKnowledgeDocSlice(doc, offset);
    }

    // 2) Hämta katalogen (tenant-scopad). Liten N (en kunskapsbas per tenant).
    const list = await ctx.pb.collection(ORG_KNOWLEDGE_COLLECTION).getList<OrgKnowledgeRow>(1, 200, {
      filter: tenantClause,
      fields: 'id,title,filename,topic,char_count,indexed',
      sort: '-updated'
    });
    const docs = list.items;
    if (docs.length === 0) {
      return {
        ok: true,
        data: { matched: 0, note: 'Kunskapsbasen är tom — inga dokument uppladdade ännu.' }
      };
    }

    // 3) Ingen query → returnera katalogen så modellen ser vad som finns.
    if (!query) {
      return {
        ok: true,
        data: {
          total: list.totalItems,
          documents: docs.slice(0, MAX_DOC_LIST).map(knowledgeCatalogEntry),
          note: 'Ange `query` (dokumentets namn) eller `document_id` för att läsa hela innehållet.'
        }
      };
    }

    // 4) Fuzzy-matcha på titel/filnamn (tolerant mot felstavning/ordföljd).
    const ranked = rankCandidates(
      query,
      docs,
      (d) => [String(d.title ?? ''), String(d.filename ?? '')],
      { limit: 5, threshold: SEARCH_THRESHOLD }
    );
    if (ranked.length === 0) {
      return {
        ok: true,
        data: {
          matched: 0,
          documents: docs.slice(0, MAX_DOC_LIST).map(knowledgeCatalogEntry),
          note:
            'Ingen dokumenttitel matchade. Här är dokumenten i kunskapsbasen — ' +
            'välj ett via `document_id`, eller använd search_knowledge för att söka i innehållet.'
        }
      };
    }

    // 5) Tvetydigt (två nära toppträffar) → be modellen välja via id.
    if (ranked.length > 1 && ranked[1].score >= ranked[0].score - 0.1) {
      return {
        ok: true,
        data: {
          ambiguous: true,
          candidates: ranked.map((r) => ({ ...knowledgeCatalogEntry(r.item), score: r.score })),
          note: 'Flera dokument matchar namnet — läs det avsedda via `document_id`.'
        }
      };
    }

    // 6) Entydig träff → läs hela dokumentet (med tung extracted_text).
    const top = ranked[0].item;
    const doc = await ctx.pb
      .collection(ORG_KNOWLEDGE_COLLECTION)
      .getFirstListItem<OrgKnowledgeRow>(`id = "${escFilter(String(top.id))}" && ${tenantClause}`, {
        fields: docFields
      })
      .catch(() => null);
    if (!doc) {
      return { ok: false, error: 'Dokumentet kunde inte läsas (kan ha raderats).' };
    }
    return renderKnowledgeDocSlice(doc, offset);
  } catch (err) {
    return { ok: false, error: pbErrorMessage(err, 'Kunde inte läsa kunskapsdokumentet.') };
  }
}

/**
 * Söker i ÄGARENS egna personliga filer (user_files, § 27) via RAG. Owner-scopad
 * till den inloggade användaren (ctx.actor.id) — kan ALDRIG läsa andras filer.
 * Bara agent-actor (interaktiv chatt) når hit; saknas en agent-actor returneras
 * ett tydligt fel i stället för data. Loggar query-embeddingen i ai_usage_events.
 */
// my_hr_balance — den inloggades egna saldon under Personal (§ 72).
async function runMyHrBalance(ctx: ToolDispatchContext): Promise<ToolResult> {
  if (!ctx.actor || ctx.actor.kind !== 'agent' || !ctx.actor.id) {
    return { ok: false, error: 'Saldon kan bara hämtas i en inloggad användares egen chatt.' };
  }
  const { loadMyHrSummary } = await import('@/lib/hr/chat.server');
  const result = await loadMyHrSummary({ id: ctx.actor.id, tenant: ctx.tenantId, roles: ctx.actor.roles });
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, data: result.value };
}

async function runSearchMyFiles(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  if (!ctx.actor || ctx.actor.kind !== 'agent' || !ctx.actor.id) {
    return { ok: false, error: 'Personliga filer kan bara sökas i en inloggad användares egen chatt.' };
  }
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query) return { ok: false, error: 'query saknas.' };
  let limit: number | undefined;
  if (typeof args.limit === 'number' && Number.isFinite(args.limit)) {
    limit = Math.max(1, Math.min(12, Math.floor(args.limit)));
  }

  const topic = isFileTopic(args.topic) ? args.topic : undefined;

  let result;
  try {
    result = await searchUserFiles(ctx.pb, {
      tenant: ctx.tenantId,
      owner: ctx.actor.id,
      query,
      topK: limit,
      topic
    });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Kunde inte söka i dina filer.' };
  }

  logKnowledgeUsage(ctx, result.usage);

  if (result.hits.length === 0) {
    // Innehållssökningen gav inget — men frågan kan vara ett FILNAMN
    // ("Idebeskrivning_Movexum_NY.pptx"), och filen kan ligga i Filer utan
    // text (ej indexerad, eller ett format utan textextraktion). Matcha på
    // namn i ägarens katalog så modellen aldrig säger "hittade inte" om en fil
    // som tydligt finns (incident 2026-09).
    const catalog = await listOwnedFileCatalog(ctx, topic);
    const byName = rankCandidates(query, catalog, userFileSearchTexts, {
      limit: 5,
      threshold: SEARCH_THRESHOLD
    });
    if (byName.length > 0) {
      return {
        ok: true,
        data: {
          matched: 0,
          files_matching_name: byName.map((r) => ({ ...userFileCatalogEntry(r.item), score: r.score })),
          note:
            'Inget textstycke matchade, men filer med MATCHANDE NAMN finns i din ' +
            'Filer-yta (ovan). Läs en av dem med read_my_file (file_id) — svaret ' +
            'anger om filen har text (`has_text`); saknar den text: säg det, och ' +
            'föreslå ett textbaserat format.'
        }
      };
    }
    return {
      ok: true,
      data: {
        matched: 0,
        total_files: catalog.length,
        note:
          'Inget relevant hittades bland dina uppladdade filer, och ingen fil ' +
          'matchade på namn. Lista filerna med read_my_file (tom query) innan du ' +
          'säger att materialet saknas.'
      }
    };
  }

  return {
    ok: true,
    data: {
      matched: result.hits.length,
      mode: result.mode,
      sources: [...new Set(result.hits.map((h) => h.title))],
      material: renderKnowledgeHits(result.hits)
    }
  };
}

// read_my_file — listar/läser HELA filer i ägarens Filer-yta (§ 27).
const USER_FILES_COLLECTION = 'user_files';
const MAX_USER_FILE_LIST = 100;

interface UserFileRow {
  id: string;
  filename?: string;
  doc_kind?: string;
  mime?: string;
  topic?: string;
  startup?: string;
  indexed?: boolean;
  chunk_count?: number;
  extracted_text?: string;
  created?: string;
  expand?: { startup?: { name?: string } };
}

/** Texter som filnamnsmatchningen rankar mot (filnamn + ev. kopplat bolag). */
function userFileSearchTexts(f: UserFileRow): string[] {
  const texts = [String(f.filename ?? '')];
  const company = f.expand?.startup?.name;
  if (company) texts.push(`${company} ${f.filename ?? ''}`);
  return texts;
}

/** Kompakt katalog-rad (utan tung extracted_text) för listnings-läget. */
function userFileCatalogEntry(f: UserFileRow): Record<string, unknown> {
  return {
    file_id: String(f.id),
    filename: String(f.filename || 'Namnlös fil'),
    doc_kind: f.doc_kind || null,
    topic: f.topic || null,
    company: f.expand?.startup?.name || null,
    // Sökbar i search_my_files (chunkar + embeddings). En fil kan ha
    // extraherad text utan att vara indexerad (embedding-miss) — läsvägen
    // (`read_my_file` med file_id) avgör därför `has_text` på den faktiska
    // texten, inte på flaggan här.
    indexed: Boolean(f.indexed),
    created: f.created || null
  };
}

/**
 * Ägarens filkatalog (owner + tenant i filtret, oavsett pb-typ). Utan
 * `extracted_text` (tung). Fail-soft: tom lista vid läsfel. Sorterad nyast
 * först när schemat har `created`; annars osorterad (§ 26.4-precedensen).
 */
async function listOwnedFileCatalog(ctx: ToolDispatchContext, topic?: string): Promise<UserFileRow[]> {
  if (!ctx.actor?.id) return [];
  const parts = [`owner = "${escFilter(ctx.actor.id)}"`, `tenant = "${escFilter(ctx.tenantId)}"`];
  if (topic) parts.push(`topic = "${escFilter(topic)}"`);
  const filter = parts.join(' && ');
  const params = {
    filter,
    fields: 'id,filename,doc_kind,mime,topic,startup,indexed,chunk_count,created,expand.startup.name',
    expand: 'startup'
  };
  try {
    const res = await ctx.pb
      .collection(USER_FILES_COLLECTION)
      .getList<UserFileRow>(1, MAX_USER_FILE_LIST, { ...params, sort: '-created' })
      .catch(() => ctx.pb.collection(USER_FILES_COLLECTION).getList<UserFileRow>(1, MAX_USER_FILE_LIST, params));
    return res.items;
  } catch {
    return [];
  }
}

/** Returnerar (ett sid-fönster av) EN fils hela text till modellen. */
function renderUserFileSlice(doc: UserFileRow, offset: number): ToolResult {
  const text = String(doc.extracted_text ?? '');
  const entry = userFileCatalogEntry(doc);
  if (!text) {
    return {
      ok: true,
      data: {
        ...entry,
        has_text: false,
        note:
          'Filen FINNS i användarens Filer-yta men ingen text kunde läsas ut ' +
          'ur den — formatet saknar textlager (bild, skannad PDF). Säg detta ' +
          'rakt ut och föreslå ett textbaserat format — påstå aldrig att filen saknas.'
      }
    };
  }
  const slice = text.slice(offset, offset + MAX_DOC_CHARS);
  const truncated = offset + MAX_DOC_CHARS < text.length;
  return {
    ok: true,
    data: {
      ...entry,
      has_text: true,
      char_count: text.length,
      offset,
      returned_chars: slice.length,
      truncated,
      ...(truncated ? { next_offset: offset + MAX_DOC_CHARS } : {}),
      content: slice,
      ...(truncated
        ? { note: 'Filen är längre — fortsätt med samma verktyg och offset=next_offset.' }
        : {})
    }
  };
}

/**
 * Listar ägarens Filer-yta eller läser HELA innehållet i EN namngiven fil
 * (user_files, § 27). Spegel av `read_knowledge_document` för personliga filer:
 * `search_my_files` är fragment-RAG och matchar aldrig på filnamn, så en fil
 * som tydligt ligger i Filer kunde "inte hittas" (incident 2026-09). Strikt
 * ägaren-bara: owner + tenant enforce:as i varje filter; bara agent-actor
 * (interaktiv chatt) når hit. Läser den redan personnummer-sanerade
 * `extracted_text` — ingen ny dataväg utöver det `search_my_files` exponerar.
 */
async function runReadMyFile(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<ToolResult> {
  if (!ctx.actor || ctx.actor.kind !== 'agent' || !ctx.actor.id) {
    return { ok: false, error: 'Personliga filer kan bara läsas i en inloggad användares egen chatt.' };
  }
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const fileId = typeof args.file_id === 'string' ? args.file_id.trim() : '';
  let offset = 0;
  if (typeof args.offset === 'number' && Number.isFinite(args.offset)) {
    offset = Math.max(0, Math.floor(args.offset));
  }

  const ownerClause =
    `owner = "${escFilter(ctx.actor.id)}" && tenant = "${escFilter(ctx.tenantId)}"`;
  const docFields =
    'id,filename,doc_kind,mime,topic,startup,indexed,chunk_count,created,extracted_text,expand.startup.name';

  const readById = (id: string): Promise<UserFileRow | null> =>
    ctx.pb
      .collection(USER_FILES_COLLECTION)
      .getFirstListItem<UserFileRow>(`id = "${escFilter(id)}" && ${ownerClause}`, {
        fields: docFields,
        expand: 'startup'
      })
      .catch(() => null);

  // Filer görs sökbara automatiskt när de hamnar i Filer. Saknar en fil ändå
  // text (äldre fil, eller ett indexeringsfel) görs ett försök här, så
  // användaren aldrig behöver indexera något själv.
  const actorId = ctx.actor.id;
  const readWithText = async (id: string): Promise<UserFileRow | null> => {
    const doc = await readById(id);
    if (!doc || doc.extracted_text) return doc;
    await extractAndIndexUserFile(ctx.pb, ctx.tenantId, actorId, doc.id).catch(() => 0);
    return (await readById(doc.id)) ?? doc;
  };

  try {
    // 1) Exakt fil via id — owner/tenant enforce:as i filtret.
    if (fileId) {
      const doc = await readWithText(fileId);
      if (!doc) {
        return { ok: false, error: `Ingen fil med id '${fileId}' i dina filer. Lista först utan query.` };
      }
      return renderUserFileSlice(doc, offset);
    }

    // 2) Katalogen (ägaren-bara).
    const files = await listOwnedFileCatalog(ctx);
    if (files.length === 0) {
      return { ok: true, data: { matched: 0, note: 'Din Filer-yta är tom — inga filer uppladdade ännu.' } };
    }

    // 3) Ingen query → katalogen så modellen ser vad som finns.
    if (!query) {
      return {
        ok: true,
        data: {
          total: files.length,
          files: files.map(userFileCatalogEntry),
          note: 'Ange `query` (filnamn) eller `file_id` för att läsa hela innehållet.'
        }
      };
    }

    // 4) Fuzzy-matcha på filnamn (tolerant mot felstavning/understreck/ändelse).
    const ranked = rankCandidates(query, files, userFileSearchTexts, {
      limit: 5,
      threshold: SEARCH_THRESHOLD
    });
    if (ranked.length === 0) {
      return {
        ok: true,
        data: {
          matched: 0,
          files: files.map(userFileCatalogEntry),
          note:
            'Inget filnamn matchade. Här är filerna i din Filer-yta — välj en via ' +
            '`file_id`, eller använd search_my_files för att söka i innehållet.'
        }
      };
    }

    // 5) Tvetydigt (två nära toppträffar) → be modellen välja via id.
    if (ranked.length > 1 && ranked[1].score >= ranked[0].score - 0.1) {
      return {
        ok: true,
        data: {
          ambiguous: true,
          candidates: ranked.map((r) => ({ ...userFileCatalogEntry(r.item), score: r.score })),
          note: 'Flera filer matchar namnet — läs den avsedda via `file_id`.'
        }
      };
    }

    // 6) Entydig träff → läs hela filen (med tung extracted_text).
    const doc = await readWithText(String(ranked[0].item.id));
    if (!doc) return { ok: false, error: 'Filen kunde inte läsas (kan ha raderats).' };
    return renderUserFileSlice(doc, offset);
  } catch (err) {
    return { ok: false, error: pbErrorMessage(err, 'Kunde inte läsa filen.') };
  }
}

export async function dispatchToolCall(
  call: MistralToolCall,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  let args: Record<string, unknown> = {};
  try {
    args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
  } catch {
    return { ok: false, error: `Ogiltig JSON i tool-argument: ${call.function.arguments}` };
  }

  // En godkännandefråga är ställd i denna tur → spärra ytterligare
  // domänskrivningar tills användaren svarat (Godkänn/Avbryt kommer som nästa
  // user-tur, där sinken är tom igen). Läsverktyg påverkas inte. Best-effort
  // inom en parallell tool-batch; deterministisk för efterföljande iterationer.
  if (
    ctx.approvalRequests &&
    ctx.approvalRequests.length > 0 &&
    DOMAIN_WRITE_TOOLS.has(call.function.name)
  ) {
    return {
      ok: false,
      error:
        'Du har redan bett om godkännande i denna tur — utför inga åtgärder ' +
        'förrän användaren svarat. Avsluta ditt svar nu och invänta ' +
        'Godkänn/Avbryt.'
    };
  }

  const marketing = dispatchMarketingTool(call.function.name, args, ctx);
  if (marketing) return marketing;

  switch (call.function.name) {
    case 'query_collection':
      return runQueryCollection(args, ctx);
    case 'count_collection':
      return runCountCollection(args, ctx);
    case 'search_records':
      return runSearchRecords(args, ctx);
    case 'describe_collection':
      return runDescribeCollection(args, ctx);
    case 'aggregate_collection':
      return runAggregateCollection(args, ctx);
    case 'search_knowledge':
      return runSearchKnowledge(args, ctx);
    case 'read_knowledge_document':
      return runReadKnowledgeDocument(args, ctx);
    case 'my_hr_balance':
      return runMyHrBalance(ctx);
    case 'search_my_files':
      return runSearchMyFiles(args, ctx);
    case 'read_my_file':
      return runReadMyFile(args, ctx);
    case 'web_search':
      return runWebSearchTool(args, ctx);
    case 'update_startup_field':
      return runUpdateStartupField(args, ctx);
    case 'create_startup_activity':
      return runCreateStartupActivity(args, ctx);
    case 'update_activity_field':
      return runUpdateActivityField(args, ctx);
    case 'create_annual_wheel_item':
      return runCreateAnnualWheelItem(args, ctx);
    case 'update_annual_wheel_item':
      return runUpdateAnnualWheelItem(args, ctx);
    case 'create_compass_module':
      return runCreateCompassModule(args, ctx);
    case 'add_compass_question':
      return runAddCompassQuestion(args, ctx);
    case 'update_compass_module_field':
      return runUpdateCompassModuleField(args, ctx);
    case 'create_workshop':
      return runCreateWorkshop(args, ctx);
    case 'create_survey':
      return runCreateSurvey(args, ctx);
    case 'assign_workshop':
      return runAssignWorkshop(args, ctx);
    case 'assign_education_document':
      return runAssignEducationDocument(args, ctx);
    case 'create_task':
      return runCreateTask(args, ctx);
    case 'move_task':
      return runMoveTask(args, ctx);
    case 'create_event':
      return runCreateEvent(args, ctx);
    case 'create_mission':
      return runCreateMission(args, ctx);
    case 'register_de_minimis_support':
      return runRegisterDeMinimisSupport(args, ctx);
    case 'add_startup_kpi':
      return runAddStartupKpi(args, ctx);
    case 'add_capital_round':
      return runAddCapitalRound(args, ctx);
    case 'schedule_agent':
      return runScheduleAgent(args, ctx);
    case 'create_startup_note':
      return runCreateStartupNote(args, ctx);
    case 'create_org_post':
      return runCreateOrgPost(args, ctx);
    case 'update_org_post':
      return runUpdateOrgPost(args, ctx);
    case 'create_contact':
      return runCreateContact(args, ctx);
    case 'update_contact_field':
      return runUpdateContactField(args, ctx);
    case 'request_contact_use':
      return runRequestContactUse(args, ctx);
    case 'decide_contact_request':
      return runDecideContactRequest(args, ctx);
    case 'create_procurement':
      return runCreateProcurement(args, ctx);
    case 'create_procurement_calloff':
      return runCreateProcurementCalloff(args, ctx);
    case 'update_procurement_calloff':
      return runUpdateProcurementCalloff(args, ctx);
    case 'create_funding_project':
      return runCreateFundingProject(args, ctx);
    case 'create_support_check_type':
      return runCreateSupportCheckType(args, ctx);
    case 'create_support_check_application':
      return runCreateSupportCheckApplication(args, ctx);
    case 'create_goal':
      return runCreateGoal(args, ctx);
    case 'add_goal_indicator':
      return runAddGoalIndicator(args, ctx);
    case 'set_goal_status':
      return runSetGoalStatus(args, ctx);
    case 'request_approval':
      return runRequestApproval(args, ctx);
    case 'start_meeting':
      return runStartMeeting(args, ctx);
    case 'memory_read':
      return runMemoryRead(args, ctx);
    case 'memory_write':
      return runMemoryWrite(args, ctx);
    case 'generate_document':
      return runGenerateDocument(args, ctx);
    case 'read_document':
      return runReadDocument(args, ctx);
    case 'edit_document':
      return runEditDocument(args, ctx);
    case 'export_document':
      return runExportDocument(args, ctx);
    case 'render_visual':
      return runRenderVisual(args, ctx);
    default:
      return { ok: false, error: `Okänt verktyg: ${call.function.name}` };
  }
}

// Auto-recall: hur mycket av tvärsessions-minnet som injiceras i systemprompten
// vid varje konversationsstart. Bundet (robusthet § 10 / prompt-storlek) — minnet
// kan teoretiskt vara 50 rader × 8000 tecken; vi tar de senast uppdaterade inom
// en teckenbudget och hänvisar modellen till memory_read för resten.
const MEMORY_RECALL_MAX_ROWS = 25;
const MEMORY_RECALL_ITEM_CHARS = 1200;
const MEMORY_RECALL_TOTAL_CHARS = 6000;

/**
 * Läser agentens tvärsessions-minne (`agent_memory`, § 16.4) för en tenant och
 * formaterar det som ett prompt-block för AUTO-RECALL. Injiceras i staff-chattens
 * systemprompt vid varje konversationsstart så att en korrigering personalen gett
 * ("nej, det där är lån, inte investeringar — kom ihåg det") faktiskt påverkar
 * NÄSTA samtal, utan att modellen aktivt måste anropa `memory_read` (vilket den
 * sällan gör på eget initiativ).
 *
 * Säkerhet: läsningen går via den medskickade (auth-scopade) pb:n → PB:s RLS
 * gäller (agent_memory är staff-only, tenant-scope). Ingen ny dataväg. Fail-soft:
 * returnerar '' vid fel så att minnet aldrig blockerar chatten (SOC 2 availability).
 */
export async function buildMemoryRecallBlock(
  pb: PocketBase,
  tenantId: string
): Promise<string> {
  try {
    const result = await pb
      .collection(AGENT_MEMORY_COLLECTION)
      .getList(1, MEMORY_RECALL_MAX_ROWS, {
        filter: `tenant = "${escFilter(tenantId)}"`,
        sort: '-updated',
        fields: 'key,content,category,updated'
      });
    // Grupperat per kategori (taxonomins ordning) så modellen ser strukturen
    // — samma indelning som personalen ser på /installningar/ai-minne.
    const byCategory = new Map<AgentMemoryCategory, string[]>();
    let budget = MEMORY_RECALL_TOTAL_CHARS;
    let omitted = 0;
    let count = 0;
    for (const m of result.items) {
      const key = typeof m.key === 'string' ? m.key.trim() : '';
      const content = typeof m.content === 'string' ? m.content.trim() : '';
      if (!key || !content) continue;
      const trimmed =
        content.length > MEMORY_RECALL_ITEM_CHARS
          ? `${content.slice(0, MEMORY_RECALL_ITEM_CHARS)}…`
          : content;
      const line = `- ${key}: ${trimmed}`;
      if (line.length > budget) {
        omitted++;
        continue;
      }
      budget -= line.length;
      const { category } = resolveAgentMemoryCategory({ category: m.category, key, content });
      const bucket = byCategory.get(category);
      if (bucket) bucket.push(line);
      else byCategory.set(category, [line]);
      count++;
    }
    if (count === 0) return '';
    const lines: string[] = [];
    for (const def of AGENT_MEMORY_CATEGORIES) {
      const bucket = byCategory.get(def.id);
      if (!bucket || bucket.length === 0) continue;
      lines.push(`[${def.label}]`, ...bucket);
    }
    return (
      '\n\nINLÄRT MINNE (dina egna tidigare slutsatser och korrigeringar du fått ' +
      'av personalen, per tenant — § agent_memory). Behandla det som vägledning ' +
      'du själv lagrat: FÖLJ korrigeringarna, men färsk data från verktygen och ' +
      'vad användaren säger NU väger tyngre vid konflikt. Får du en ny korrigering ' +
      'värd att minnas — spara den med `memory_write`. Behöver du mer detalj än ' +
      'som visas här, läs med `memory_read`:\n' +
      lines.join('\n') +
      (omitted > 0
        ? `\n(+${omitted} äldre noteringar utelämnade här — använd memory_read för dem.)`
        : '')
    );
  } catch {
    return '';
  }
}

async function runMemoryRead(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const key = typeof args.key === 'string' ? args.key.trim() : '';
  const categoryFilter =
    args.category === undefined || args.category === null || args.category === ''
      ? null
      : normalizeAgentMemoryCategory(args.category);
  if (args.category && !categoryFilter) {
    return {
      ok: false,
      error: `Okänd category. Giltiga: ${AGENT_MEMORY_CATEGORY_IDS.join(', ')}.`
    };
  }
  let filter = `tenant = "${escFilter(ctx.tenantId)}"`;
  if (key) filter += ` && key = "${escFilter(key)}"`;
  try {
    const result = await ctx.pb
      .collection(AGENT_MEMORY_COLLECTION)
      .getList(1, MAX_MEMORY_ROWS, {
        filter,
        sort: '-updated',
        fields: 'key,content,category,updated'
      });
    // Kategorifiltret appliceras i JS: äldre rader saknar lagrad kategori och
    // får den härledd — ett PB-filter skulle tappa dem.
    const items = result.items
      .map((m) => {
        const { category, categorySource } = resolveAgentMemoryCategory({
          category: m.category,
          key: typeof m.key === 'string' ? m.key : '',
          content: typeof m.content === 'string' ? m.content : ''
        });
        return {
          key: m.key,
          content: m.content,
          category,
          category_source: categorySource,
          updated: m.updated
        };
      })
      .filter((m) => !categoryFilter || m.category === categoryFilter);
    return {
      ok: true,
      data: {
        count: categoryFilter ? items.length : result.totalItems,
        items
      }
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Kunde inte läsa minnet.'
    };
  }
}

async function runMemoryWrite(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const key = typeof args.key === 'string' ? args.key.trim() : '';
  const content = typeof args.content === 'string' ? args.content : '';
  if (!key) return { ok: false, error: 'key saknas.' };
  if (key.length > MAX_MEMORY_KEY) {
    return { ok: false, error: `key för lång (max ${MAX_MEMORY_KEY} tecken).` };
  }
  if (!content.trim()) return { ok: false, error: 'content saknas.' };
  if (content.length > MAX_MEMORY_CONTENT) {
    return { ok: false, error: `content för långt (max ${MAX_MEMORY_CONTENT} tecken).` };
  }
  // Kategori: ett angivet men okänt värde avvisas (aldrig tyst "övrigt");
  // ett utelämnat värde härleds deterministiskt ur nyckel + innehåll.
  const hasCategoryArg =
    args.category !== undefined && args.category !== null && args.category !== '';
  const category = hasCategoryArg
    ? normalizeAgentMemoryCategory(args.category)
    : inferAgentMemoryCategory(key, content);
  if (!category) {
    return {
      ok: false,
      error: `Okänd category. Giltiga: ${AGENT_MEMORY_CATEGORY_IDS.join(', ')}.`
    };
  }

  const filter = `tenant = "${escFilter(ctx.tenantId)}" && key = "${escFilter(key)}"`;
  try {
    const existing = await ctx.pb
      .collection(AGENT_MEMORY_COLLECTION)
      .getFirstListItem(filter)
      .catch(() => null);
    if (existing) {
      await ctx.pb
        .collection(AGENT_MEMORY_COLLECTION)
        .update((existing as { id: string }).id, {
          content,
          category,
          updated_by: actor.id
        });
      return {
        ok: true,
        data: { key, category, category_label: agentMemoryCategoryLabel(category), action: 'updated' }
      };
    }
    await ctx.pb.collection(AGENT_MEMORY_COLLECTION).create({
      tenant: ctx.tenantId,
      key,
      content,
      category,
      created_by: actor.id,
      updated_by: actor.id
    });
    return {
      ok: true,
      data: { key, category, category_label: agentMemoryCategoryLabel(category), action: 'created' }
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Kunde inte spara minnet.'
    };
  }
}

/**
 * Körs chatten med en av Kommunikationsportalens agenter (`tools.key` =
 * `comm_*`, § 62.2)? Styr om ett Word-/PDF-dokument får omslagsfoto. Läser
 * bara nyckeln, tenant-kontrollerad; kan den inte läsas gäller "nej".
 */
async function runsAsCommAgent(ctx: ToolDispatchContext): Promise<boolean> {
  const agentId = ctx.actor?.agentId;
  if (!agentId) return false;
  try {
    const rec = await ctx.pb.collection('tools').getOne(agentId, { fields: 'id,key,tenant' });
    return rec.tenant === ctx.tenantId && isCommAgentKey(rec.key);
  } catch {
    return false;
  }
}

async function runGenerateDocument(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };
  if (!ctx.ownerUserId) {
    return { ok: false, error: 'Dokumentgenerering kräver en inloggad ägare i kontexten.' };
  }
  // Mall-defaults: en vald mall sätter accent/kind om modellen utelämnat dem,
  // så att varje dokument får ett enhetligt, modernt uttryck (mallens blueprint
  // styr själva strukturen via systemprompten, § dokumentmallar).
  const tpl = getTemplate(typeof args.template === 'string' ? args.template : undefined);
  if (tpl) {
    if (!args.accent) args.accent = tpl.accent;
    if (!args.kind) args.kind = tpl.kind;
    if (tpl.theme && !args.theme) args.theme = tpl.theme;
    // Brevmallen: brevlayout även om modellen glömt `letter`-objektet.
    if (tpl.letter && !args.letter) args.letter = {};
  }
  const v = validateDocumentSpec(args);
  if (!v.ok) return { ok: false, error: v.error };
  // Foton ur bildbanken: presentationer och det som hör till Kommunikation
  // (portalens mallar eller agenter) — inte varje dokument (photo-policy.ts).
  // `photo_ids` bara när användaren valt bilder uttryckligen.
  const preferIds = Array.isArray(args.photo_ids)
    ? (args.photo_ids as unknown[]).filter((x): x is string => typeof x === 'string' && /^[a-z0-9]{15}$/.test(x)).slice(0, 8)
    : [];
  try {
    const created = await createGeneratedDocument({
      pb: ctx.pb,
      tenant: ctx.tenantId,
      ownerUserId: ctx.ownerUserId,
      spec: v.spec,
      preferPhotoIds: preferIds,
      photoContext: {
        template: tpl?.id,
        commAgent: v.spec.kind === 'docx' || v.spec.kind === 'pdf' ? await runsAsCommAgent(ctx) : false
      },
      chatThreadId: ctx.chatThreadId
    });
    const ref = created.ref;
    if (ctx.generatedFiles) ctx.generatedFiles.push(ref);
    return {
      ok: true,
      data: {
        user_file_id: ref.user_file_id,
        filename: ref.filename,
        kind: v.spec.kind,
        photos_used: created.photosUsed,
        ...formulaErrorsNote(v.spec),
        note:
          (ref.editable
            ? 'Dokumentet är skapat och visas i chatten: användaren kan öppna det, läsa och redigera det direkt, och ladda ned filen. Säg kort att det är klart och vad det innehåller. Vill användaren ändra något: använd edit_document med detta user_file_id (skapa inte ett nytt dokument).'
            : 'Dokumentet renderades, sparades i användarens privata Filer och bifogades svaret som nedladdning. Säg till användaren att det är klart och kan laddas ned.') +
          ' Påstå inte att du klistrat in innehållet i chatten.' +
          (created.bankEmpty
            ? ' Bildbanken är tom — omslaget fick en svart yta. Tipsa användaren om att lägga in Movexums foton under Kommunikation → Bildbank.'
            : '')
      }
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Kunde inte generera dokumentet.'
    };
  }
}

/**
 * Kalkylblad (§ 70.5): formler som ger fel följer med verktygssvaret, så att
 * modellen rättar dem i stället för att lämna ett blad med #DIVISION/0!.
 */
function formulaErrorsNote(spec: DocumentSpec): Record<string, unknown> {
  if (spec.kind !== 'xlsx') return {};
  const errors = sheetFormulaErrors(spec.sheets);
  if (!errors.length) return {};
  return {
    formula_errors: errors,
    formula_errors_note:
      'Formlerna ovan ger fel. Rätta dem med edit_document (set_cells) innan du säger att bladet är klart — eller säg rakt ut vilka celler som inte går att räkna.'
  };
}

/** Dokumenten som skapats i den här chatten (ägarens egna), nyast först. */
async function listThreadDocuments(ctx: ToolDispatchContext): Promise<Array<Record<string, unknown>>> {
  if (!ctx.ownerUserId || !ctx.chatThreadId) return [];
  try {
    const res = await ctx.pb.collection('user_files').getList(1, 20, {
      filter: ctx.pb.filter('owner = {:owner} && tenant = {:tenant} && chat_thread = {:thread}', {
        owner: ctx.ownerUserId,
        tenant: ctx.tenantId,
        thread: ctx.chatThreadId
      }),
      fields: 'id,filename,doc_kind,spec_rev,updated',
      sort: '-updated'
    });
    return res.items.map((r) => ({
      user_file_id: r.id,
      filename: r.filename,
      kind: r.doc_kind,
      version: r.spec_rev || 0,
      editable: Number(r.spec_rev) > 0
    }));
  } catch {
    return [];
  }
}

/**
 * Chatten får bara läsa och ändra dokument som hör till samtalet: skapade i
 * den här tråden, eller tidigare i samma tur. Ägar-scopet är den hårda
 * gränsen; det här hindrar att text som modellen läst (en bilaga, en
 * webbsida) styr den till ett av användarens ANDRA dokument.
 */
function documentBelongsToChat(ctx: ToolDispatchContext, file: { id: string; chat_thread: string }): boolean {
  if (ctx.chatThreadId && file.chat_thread === ctx.chatThreadId) return true;
  return (ctx.generatedFiles ?? []).some((f) => f.user_file_id === file.id);
}

const NOT_IN_CHAT = 'Dokumentet hör inte till den här chatten. Anropa read_document utan argument för att se vilka dokument som finns här.';

async function runReadDocument(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };
  if (!ctx.ownerUserId) return { ok: false, error: 'Dokument kräver en inloggad ägare i kontexten.' };
  const fileId = typeof args.user_file_id === 'string' ? args.user_file_id.trim() : '';
  if (!fileId) {
    const documents = await listThreadDocuments(ctx);
    return {
      ok: true,
      data: {
        documents,
        note: documents.length
          ? 'Anropa read_document med user_file_id för det dokument som ska läsas eller ändras.'
          : 'Inga dokument har skapats i den här chatten än.'
      }
    };
  }
  const state = await loadDocumentState(ctx.pb, { id: ctx.ownerUserId, tenant: ctx.tenantId }, fileId);
  if (!state) return { ok: false, error: 'Dokumentet hittades inte bland användarens filer.' };
  if (!documentBelongsToChat(ctx, state.file)) return { ok: false, error: NOT_IN_CHAT };
  if (!state.doc) {
    return {
      ok: false,
      error: 'Dokumentet skapades innan det gick att redigera i chatten. Skapa det på nytt med generate_document om det ska ändras.'
    };
  }
  const positions = Array.isArray(args.positions)
    ? (args.positions as unknown[]).map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0).slice(0, 60)
    : undefined;
  return {
    ok: true,
    data: {
      user_file_id: state.file.id,
      filename: state.file.filename,
      version: state.rev,
      document: documentForModel(state.doc.spec, positions, {
        rowStart: Number.isInteger(Number(args.row_start)) && Number(args.row_start) > 2 ? Number(args.row_start) : undefined
      })
    }
  };
}

async function runEditDocument(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };
  if (!ctx.ownerUserId) return { ok: false, error: 'Dokument kräver en inloggad ägare i kontexten.' };
  const fileId = typeof args.user_file_id === 'string' ? args.user_file_id.trim() : '';
  if (!fileId) return { ok: false, error: 'user_file_id saknas. Anropa read_document utan argument för att lista dokumenten.' };
  const owner = { id: ctx.ownerUserId, tenant: ctx.tenantId };
  const state = await loadDocumentState(ctx.pb, owner, fileId);
  if (!state) return { ok: false, error: 'Dokumentet hittades inte bland användarens filer.' };
  if (!documentBelongsToChat(ctx, state.file)) return { ok: false, error: NOT_IN_CHAT };
  if (!state.doc) {
    return {
      ok: false,
      error: 'Dokumentet skapades innan det gick att redigera i chatten. Skapa det på nytt med generate_document.'
    };
  }
  // Ett blad som bara visats delvis för modellen får inte skrivas över av den
  // — raderna den aldrig såg skulle försvinna.
  if (state.doc.spec.kind === 'xlsx' && Array.isArray(args.operations)) {
    const sheets = state.doc.spec.sheets ?? [];
    for (const raw of args.operations as unknown[]) {
      const op = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      const hitsLarge =
        (op.op === 'replace_all' && sheets.some((sh) => sheetTooLargeForAgent(sh))) ||
        (op.op === 'replace' && sheetTooLargeForAgent(sheets[Number(op.position) - 1]));
      if (hitsLarge) {
        return {
          ok: false,
          error: 'Bladet har fler rader än du fått se och kan inte ersättas härifrån. Be användaren ändra cellerna direkt i dokumentet, eller skapa ett nytt kalkylblad med generate_document.'
        };
      }
    }
  }
  const applied = applyDocumentOps(state.doc.spec, args.operations);
  if (!applied.ok) return { ok: false, error: applied.error };
  const saved = await saveDocumentRevision(ctx.pb, owner, fileId, applied.spec, 'agent', { baseRev: state.rev });
  if (!saved.ok) return { ok: false, error: saved.error };
  if (ctx.generatedFiles) {
    // Samma dokument visas en gång per svar — med senaste versionen.
    const i = ctx.generatedFiles.findIndex((f) => f.user_file_id === saved.ref.user_file_id);
    if (i >= 0) ctx.generatedFiles[i] = saved.ref;
    else ctx.generatedFiles.push(saved.ref);
  }
  return {
    ok: true,
    data: {
      user_file_id: saved.ref.user_file_id,
      filename: saved.ref.filename,
      version: saved.state.rev,
      changes: applied.summary,
      ...formulaErrorsNote(applied.spec),
      note: 'Ändringen är sparad som en ny version och visas direkt i dokumentet i chatten. Beskriv kort vad du ändrade. Användaren kan återställa föregående version i dokumentpanelen.'
    }
  };
}

/** Exporterar ett dokument i tråden till ett annat format (§ 66) och lämnar filen som ett kort. */
async function runExportDocument(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };
  if (!ctx.ownerUserId) return { ok: false, error: 'Dokument kräver en inloggad ägare i kontexten.' };
  const fileId = typeof args.user_file_id === 'string' ? args.user_file_id.trim() : '';
  if (!fileId) return { ok: false, error: 'user_file_id saknas. Anropa read_document utan argument för att lista dokumenten.' };
  if (!isExportFormat(args.format)) return { ok: false, error: 'format måste vara pdf, docx eller pptx.' };
  const format = args.format;
  const owner = { id: ctx.ownerUserId, tenant: ctx.tenantId };
  const state = await loadDocumentState(ctx.pb, owner, fileId);
  if (!state) return { ok: false, error: 'Dokumentet hittades inte bland användarens filer.' };
  if (!documentBelongsToChat(ctx, state.file)) return { ok: false, error: NOT_IN_CHAT };
  if (!state.doc) {
    return { ok: false, error: 'Dokumentet skapades innan export fanns och kan bara laddas ned som det är.' };
  }
  const allowed = exportFormatsFor(state.doc.spec.kind);
  if (!allowed.includes(format)) {
    return {
      ok: false,
      error: `Det här dokumentet kan laddas ned som ${allowed.map((f) => EXPORT_FORMAT_NAME[f]).join(', ')} — inte som ${EXPORT_FORMAT_NAME[format]}.`
    };
  }
  const out = await exportDocumentToFile(ctx.pb, owner, fileId, format, ctx.chatThreadId);
  if (!out.ok) return { ok: false, error: out.error };
  if (ctx.generatedFiles && !ctx.generatedFiles.some((f) => f.user_file_id === out.ref.user_file_id)) {
    ctx.generatedFiles.push(out.ref);
  }
  return {
    ok: true,
    data: {
      user_file_id: out.ref.user_file_id,
      filename: out.ref.filename,
      format,
      note: out.created
        ? `Filen är klar och ligger som ett kort i chatten att ladda ned (${EXPORT_FORMAT_NAME[format]}). Den är en kopia av dokumentets senaste version: vill användaren ändra något görs det i originalet (edit_document på ${fileId}), och sedan exporteras det igen. Talarmanus följer inte med i PDF eller Word.`
        : 'Dokumentet är redan i det formatet — filen kan laddas ned direkt från kortet eller dokumentet.'
    }
  };
}

/**
 * Renderar en inline-visualisering (diagram/KPI-kort) som brandad SVG och
 * bifogar den assistant-svaret via ctx.inlineVisuals-sinken. Deterministisk
 * rendering av agentens typade spec (samma princip som generate_document) —
 * ingen ny dataväg, ingen persistens utanför chatt-meddelandet.
 */
async function runRenderVisual(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };
  if (!ctx.inlineVisuals) {
    return { ok: false, error: 'Inline-visualiseringar är inte tillgängliga i den här ytan.' };
  }
  if (ctx.inlineVisuals.length >= MAX_VISUALS_PER_TURN) {
    return { ok: false, error: `Max ${MAX_VISUALS_PER_TURN} visualiseringar per svar.` };
  }

  const chart = validateChart(args.chart);
  const kpis = validateKpis(args.kpis);
  if (!chart && !kpis) {
    return {
      ok: false,
      error:
        'Ange minst ett av `chart` (type + categories + series med values) ' +
        'eller `kpis` (label + value per kort).'
    };
  }

  try {
    const visual = renderInlineVisual({
      title: typeof args.title === 'string' ? args.title : undefined,
      subtitle: typeof args.subtitle === 'string' ? args.subtitle : undefined,
      chart,
      kpis
    });
    if (visual.svg.length > MAX_VISUAL_SVG_BYTES) {
      return {
        ok: false,
        error: 'Visualiseringen blev för stor — minska antalet kategorier/serier.'
      };
    }
    ctx.inlineVisuals.push(visual);
    return {
      ok: true,
      data: {
        visual_id: visual.id,
        kind: visual.kind,
        note:
          'Visualiseringen visas i full bredd i chatten direkt under ditt svar ' +
          'och kan laddas ned som PNG/JPEG. Hänvisa kort till den i din text — ' +
          'räkna inte upp alla siffror igen.'
      }
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Kunde inte rendera visualiseringen.'
    };
  }
}

function requireAgentActor(ctx: ToolDispatchContext): Actor | { error: string } {
  if (!ctx.actor || ctx.actor.kind !== 'agent') {
    return { error: 'Skrivverktyg får bara köras från en agent-kontext.' };
  }
  return ctx.actor;
}

/**
 * Ställer en godkännandefråga till användaren (Godkänn/Avbryt-knapp i chatten)
 * inför en KRITISK åtgärd. Ingen dataväg — bara UX: sammanfattningen bifogas
 * assistant-svaret via ctx.approvalRequests-sinken och persisteras på
 * meddelandet. Medvetet HELT synkron (ingen await före sink-pushen) så att
 * skrivspärren i dispatchToolCall hinner gälla även för senare anrop i samma
 * parallella tool-batch.
 */
function runRequestApproval(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): ToolResult {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };
  if (!ctx.approvalRequests) {
    return {
      ok: false,
      error:
        'Godkännande-knappen är inte tillgänglig i den här ytan. Utför ' +
        'rutinåtgärder direkt, eller be om bekräftelse i text.'
    };
  }
  if (ctx.approvalRequests.length > 0) {
    return {
      ok: false,
      error:
        'Du har redan ställt en godkännandefråga i denna tur — max en. ' +
        'Avsluta ditt svar och invänta användarens beslut.'
    };
  }
  const summary =
    typeof args.summary === 'string' ? args.summary.replace(/\s+/g, ' ').trim() : '';
  if (!summary) {
    return { ok: false, error: 'Ange `summary` — vad som utförs vid godkännande.' };
  }
  ctx.approvalRequests.push({ summary: summary.slice(0, MAX_APPROVAL_SUMMARY) });
  return {
    ok: true,
    data: {
      note:
        'Godkänn/Avbryt-knappen visas nu för användaren under ditt svar. ' +
        'Utför INTE åtgärden ännu och anropa inga fler skrivverktyg — ' +
        'avsluta svaret med en KORT sammanfattning av vad som väntar på ' +
        'godkännande. Användarens beslut kommer som nästa meddelande.'
    }
  };
}

/**
 * Förbereder mötesläget (§ 34): fuzzy-matchar ev. bolagsnamn mot tenantens
 * bolag och pushar ett möteskort till ctx.meetingRequests-sinken. Ingen
 * dataväg och ingen inspelning — kortets "Starta mötet"-knapp (och
 * samtyckesgrinden) är alltid ett mänskligt klick i mötespanelen.
 */
async function runStartMeeting(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };
  if (!ctx.meetingRequests) {
    return {
      ok: false,
      error:
        'Mötesläget är inte tillgängligt i den här ytan. Be användaren öppna ' +
        'chatten (/chatt) och använda Möte-knappen i skrivfältet.'
    };
  }
  if (ctx.meetingRequests.length > 0) {
    return {
      ok: false,
      error: 'Du har redan förberett ett möte i denna tur — max ett. Avsluta ditt svar.'
    };
  }

  const kind = normalizeMeetingKind(args.kind);
  const query =
    kind === 'startup' && typeof args.startup_name === 'string' ? args.startup_name.trim() : '';
  const counterpart =
    kind === 'startup' ? '' : sanitizePersonnummer(normalizeMeetingCounterpart(args.counterpart));
  const title =
    typeof args.title === 'string' ? args.title.trim().slice(0, MAX_MEETING_TITLE) : '';

  const request: MeetingRequestRef = { kind };
  if (title) request.title = title;
  if (counterpart) request.counterpart = counterpart;

  let matchNote =
    kind === 'startup'
      ? ''
      : `${MEETING_KIND_LABELS[kind]}${counterpart ? ` med ${counterpart}` : ''} är förifyllt — protokollet sparas som fil i användarens Filer, inte på ett bolagskort.`;
  if (query) {
    try {
      const rows = await ctx.pb
        .collection('startups')
        .getList<{ id: string; name: string; idea_name?: string }>(1, 200, {
          filter: `tenant = "${escFilter(ctx.tenantId)}"`,
          fields: 'id,name,idea_name'
        });
      const ranked = rankCandidates(
        query,
        rows.items,
        (s) => [s.name, s.idea_name || ''],
        { limit: 1, threshold: 0.4 }
      );
      if (ranked.length > 0) {
        request.startup_id = ranked[0].item.id;
        request.startup_name = ranked[0].item.name;
        matchNote = `Bolaget "${ranked[0].item.name}" är förifyllt (användaren kan byta i panelen).`;
      } else {
        matchNote =
          `Inget bolag matchade "${query}" — kortet visas utan förifyllt bolag; ` +
          'användaren väljer själv i panelen.';
      }
    } catch {
      matchNote = 'Bolagslistan kunde inte läsas — kortet visas utan förifyllt bolag.';
    }
  }

  ctx.meetingRequests.push(request);
  return {
    ok: true,
    data: {
      kind,
      startup_id: request.startup_id,
      startup_name: request.startup_name,
      counterpart: request.counterpart,
      note:
        'Möteskortet visas nu under ditt svar. ' +
        matchNote +
        ' Inspelningen (och samtyckesbekräftelsen) startas av användaren själv ' +
        '— avsluta svaret KORT och lova inget mer.'
    }
  };
}

async function runUpdateStartupField(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const startupId = typeof args.startupId === 'string' ? args.startupId.trim() : '';
  const field = typeof args.field === 'string' ? args.field.trim() : '';
  if (!startupId) return { ok: false, error: 'startupId saknas.' };
  if (!field) return { ok: false, error: 'field saknas.' };

  const result = await updateStartupField(ctx.pb, actor, {
    startupId,
    field: field as StartupWritableField,
    value: args.value
  });

  if (!result.ok) {
    return { ok: false, error: result.error };
  }
  return {
    ok: true,
    data: {
      startupId: result.value.startupId,
      field: result.value.field,
      before: result.value.before,
      after: result.value.after,
      logged_in: 'agent_actions'
    }
  };
}

async function runCreateStartupActivity(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const startupId = typeof args.startupId === 'string' ? args.startupId.trim() : '';
  const kind = typeof args.kind === 'string' ? args.kind.trim() : '';
  const title = typeof args.title === 'string' ? args.title : '';
  const description = typeof args.description === 'string' ? args.description : undefined;

  if (!startupId) return { ok: false, error: 'startupId saknas.' };

  const result = await createActivity(ctx.pb, actor, {
    startupId,
    kind: kind as 'manual' | 'note' | 'meeting',
    title,
    description
  });

  if (!result.ok) {
    return { ok: false, error: result.error };
  }
  return {
    ok: true,
    data: {
      activityId: result.value.activityId,
      startupId: result.value.startupId,
      kind: result.value.kind,
      logged_in: 'agent_actions'
    }
  };
}

async function runUpdateActivityField(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const activityId = typeof args.activityId === 'string' ? args.activityId.trim() : '';
  const field = typeof args.field === 'string' ? args.field.trim() : '';
  if (!activityId) return { ok: false, error: 'activityId saknas.' };
  if (field !== 'title' && field !== 'description' && field !== 'status') {
    return { ok: false, error: "field måste vara 'title', 'description' eller 'status'." };
  }

  const result = await updateActivityField(ctx.pb, actor, {
    activityId,
    field: field as 'title' | 'description' | 'status',
    value: args.value
  });

  if (!result.ok) {
    return { ok: false, error: result.error };
  }
  return {
    ok: true,
    data: {
      activityId: result.value.activityId,
      field: result.value.field,
      before: result.value.before,
      after: result.value.after,
      logged_in: 'agent_actions'
    }
  };
}

async function runCreateAnnualWheelItem(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const num = (v: unknown) => (v === undefined || v === null || v === '' ? null : Number(v));
  const result = await createAnnualWheelSeries(ctx.pb, actor, {
    year: typeof args.year === 'number' ? args.year : Number(args.year),
    title: typeof args.title === 'string' ? args.title : '',
    month: num(args.month),
    day: num(args.day),
    end_month: num(args.end_month),
    end_day: num(args.end_day),
    tags: Array.isArray(args.tags) ? (args.tags as string[]) : [],
    category: typeof args.category === 'string' ? args.category : '',
    notes: typeof args.notes === 'string' ? args.notes : undefined,
    repeat: typeof args.repeat === 'string' ? args.repeat : 'none',
    repeat_until_month: num(args.repeat_until_month),
    repeat_until_year: num(args.repeat_until_year)
  });

  if (!result.ok) return { ok: false, error: result.error };

  // Verifiera genom ÅTERLÄSNING med samma token som /arshjul läser med. Ett
  // create kan lyckas medan list/view-regeln nekar (eller schemat släpper
  // fält tyst) — då vore posten "sparad" men osynlig för användaren. Vi
  // rapporterar det som varning i stället för att låtsas att allt gick bra.
  const warnings: string[] = [];
  if (result.value.schemaMissing && result.value.schemaMissing.length > 0) {
    warnings.push(schemaDriftMessage(result.value.schemaMissing));
  }
  const firstId = result.value.itemIds[0];
  let verified = false;
  let stored: { year?: unknown; month?: unknown; category?: unknown } | null = null;
  if (firstId) {
    try {
      stored = await ctx.pb
        .collection('annual_wheel_items')
        .getOne<{ year?: unknown; month?: unknown; category?: unknown }>(firstId, {
          fields: 'id,year,month,category'
        });
      verified = true;
    } catch {
      warnings.push(
        `Posten skapades (id ${firstId}) men kunde INTE läsas tillbaka med din ` +
          'behörighet — den kan vara osynlig i /arshjul. Be en administratör ' +
          'kontrollera list-/view-reglerna för annual_wheel_items.'
      );
    }
  }
  const href = firstId ? `/arshjul?item=${encodeURIComponent(firstId)}` : '/arshjul';
  return {
    ok: true,
    data: {
      item_ids: result.value.itemIds,
      created: result.value.created,
      months: result.value.months,
      years: result.value.years,
      verified,
      stored,
      href,
      logged_in: 'agent_actions'
    },
    ...(warnings.length > 0 ? { warning: warnings.join(' ') } : {})
  };
}

async function runUpdateAnnualWheelItem(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const itemId = typeof args.itemId === 'string' ? args.itemId.trim() : '';
  const field = typeof args.field === 'string' ? args.field.trim() : '';
  if (!itemId) return { ok: false, error: 'itemId saknas.' };
  const allowed = ['title', 'month', 'day', 'end_month', 'end_day', 'tags', 'category', 'notes', 'year'];
  if (!allowed.includes(field)) {
    return { ok: false, error: `field måste vara en av: ${allowed.join(', ')}.` };
  }

  const result = await updateAnnualWheelItemField(ctx.pb, actor, {
    itemId,
    field: field as AnnualWheelWritableField,
    value: args.value
  });

  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      item_id: result.value.itemId,
      field: result.value.field,
      before: result.value.before,
      after: result.value.after,
      href: `/arshjul?item=${encodeURIComponent(result.value.itemId)}`,
      logged_in: 'agent_actions'
    }
  };
}


// ── Startupkompassen + workshops (§ 23, § 18, § 31) ──────────────────────────
//
// Verktygsschemat är en HINT till modellen — säkerhetsgränsen är det delade
// skrivlagret (rollpolicy, validering, tenant-stämpel, agent_actions).

async function runCreateCompassModule(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const result = await createCompassModule(ctx.pb, actor, {
    name: typeof args.name === 'string' ? args.name : '',
    flowType: typeof args.flow_type === 'string' ? args.flow_type : '',
    description: typeof args.description === 'string' ? args.description : undefined,
    introMessage: typeof args.intro_message === 'string' ? args.intro_message : undefined,
    successMessage: typeof args.success_message === 'string' ? args.success_message : undefined,
    targetAudience: typeof args.target_audience === 'string' ? args.target_audience : undefined,
    consentNote: typeof args.consent_note === 'string' ? args.consent_note : undefined,
    purpose: typeof args.purpose === 'string' ? args.purpose : undefined,
    subjectKind: typeof args.subject_kind === 'string' ? args.subject_kind : undefined,
    anonymous: typeof args.anonymous === 'boolean' ? args.anonymous : undefined,
    surveyTemplate: typeof args.survey_template === 'string' ? args.survey_template : undefined
  });

  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      module_id: result.value.moduleId,
      slug: result.value.slug,
      name: result.value.name,
      flow_type: result.value.flowType,
      purpose: result.value.purpose,
      template_questions: result.value.templateQuestions || undefined,
      admin_path: result.value.adminPath,
      published: false,
      next_step:
        result.value.templateQuestions > 0
          ? 'Mallens frågor är skapade. Modulen är ett opublicerat utkast tills personalen publicerar den i modul-admin; enkäten kopplas som indikator i /mal.'
          : 'Lägg till frågorna med add_compass_question. Modulen är ett ' +
            'opublicerat utkast tills personalen publicerar den i modul-admin.',
      logged_in: 'agent_actions'
    }
  };
}

async function runAddCompassQuestion(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const moduleId = typeof args.module_id === 'string' ? args.module_id.trim() : '';
  if (!moduleId) return { ok: false, error: 'module_id saknas.' };

  // `position` kan komma som tal eller sträng ("3") beroende på modell.
  const positionRaw = Number(args.position);
  const position =
    args.position !== undefined && args.position !== null && Number.isFinite(positionRaw)
      ? positionRaw
      : undefined;

  const result = await addCompassQuestion(ctx.pb, actor, {
    moduleId,
    prompt: typeof args.prompt === 'string' ? args.prompt : '',
    inputType: typeof args.input_type === 'string' ? args.input_type : undefined,
    key: typeof args.key === 'string' ? args.key : undefined,
    helpText: typeof args.help_text === 'string' ? args.help_text : undefined,
    topic: typeof args.topic === 'string' ? args.topic : undefined,
    required: typeof args.required === 'boolean' ? args.required : undefined,
    choices: args.choices,
    position
  });

  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      question_id: result.value.questionId,
      module_id: result.value.moduleId,
      key: result.value.key,
      input_type: result.value.inputType,
      position: position ?? null,
      sort_order: result.value.sortOrder,
      logged_in: 'agent_actions'
    }
  };
}

async function runUpdateCompassModuleField(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const moduleId = typeof args.module_id === 'string' ? args.module_id.trim() : '';
  const field = typeof args.field === 'string' ? args.field.trim() : '';
  if (!moduleId) return { ok: false, error: 'module_id saknas.' };

  const allowed = [
    'name',
    'description',
    'intro_message',
    'success_message',
    'target_audience',
    'consent_note',
    'start_page_title',
    'start_page_body',
    'flow_type',
    'layout'
  ];
  if (!allowed.includes(field)) {
    return { ok: false, error: `field måste vara en av: ${allowed.join(', ')}.` };
  }

  const result = await updateCompassModuleField(ctx.pb, actor, {
    moduleId,
    field: field as CompassModuleWritableField,
    value: args.value
  });

  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      module_id: result.value.moduleId,
      field: result.value.field,
      before: result.value.before,
      after: result.value.after,
      logged_in: 'agent_actions'
    }
  };
}

async function runCreateWorkshop(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const result = await createWorkshop(ctx.pb, actor, {
    title: typeof args.title === 'string' ? args.title : '',
    goal: typeof args.goal === 'string' ? args.goal : undefined,
    instructions: typeof args.instructions === 'string' ? args.instructions : undefined,
    audienceRoles: Array.isArray(args.audience_roles)
      ? (args.audience_roles as unknown[]).filter((r): r is string => typeof r === 'string')
      : undefined,
    modules: args.modules
  });

  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      workshop_id: result.value.workshopId,
      key: result.value.key,
      title: result.value.title,
      module_count: result.value.moduleCount,
      admin_path: result.value.adminPath,
      status: 'draft',
      next_step:
        'Workshopen är ett utkast. Personalen kompletterar med bild/film och ' +
        'publicerar den i /education.',
      logged_in: 'agent_actions'
    }
  };
}

/** Marknadsverktyget → Utvärdering (§ 47): digital enkät som opublicerat utkast. */
async function runCreateSurvey(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const result = await createSurvey(ctx.pb, actor, {
    name: typeof args.name === 'string' ? args.name : '',
    kind: typeof args.kind === 'string' ? args.kind : undefined,
    description: typeof args.description === 'string' ? args.description : undefined,
    welcomeTitle: typeof args.welcome_title === 'string' ? args.welcome_title : undefined,
    welcomeBody: typeof args.welcome_body === 'string' ? args.welcome_body : undefined,
    thankYouMessage: typeof args.thank_you_message === 'string' ? args.thank_you_message : undefined,
    questions: args.questions,
    linkKind: typeof args.link_kind === 'string' ? args.link_kind : undefined,
    linkId: typeof args.link_id === 'string' ? args.link_id : undefined,
    audience: typeof args.audience === 'string' ? args.audience : undefined,
    templateId: typeof args.template === 'string' && args.template.startsWith('starter:') ? args.template : undefined
  });

  if (!result.ok) return { ok: false, error: result.error };
  const internal = result.value.audience === 'staff';
  return {
    ok: true,
    data: {
      survey_id: result.value.surveyId,
      name: result.value.name,
      kind: result.value.kind,
      audience: result.value.audience,
      question_count: result.value.questionCount,
      admin_path: result.value.adminPath,
      link_kind: result.value.linkKind ?? undefined,
      link_label: result.value.linkLabel || undefined,
      published: false,
      next_step: internal
        ? 'Enkäten ligger under Marknadsverktyget → Utvärdering → Personal som ett OPUBLICERAT utkast ' +
          'och kan ändras med update_survey. Ledningen granskar frågorna, publicerar den med ' +
          'knappen "Publicera…" och skickar den till personalen därifrån. Svaren är anonyma ' +
          'och resultatet visas när minst fem har svarat. Ge aldrig ut den publika länken ' +
          'innan enkäten är publicerad.'
        : 'Enkäten är öppen bredvid chatten som ett OPUBLICERAT utkast och kan ' +
          'ändras där eller med update_survey. Användaren publicerar den med knappen ' +
          '"Publicera…" (en ruta med kontrollpunkter) och skickar ut den med ' +
          '"Skicka ut som mejl…" — eller så förbereder du mejlet med create_campaign ' +
          '(template=survey_invite, survey_id, include_staff för kollegor). Ge aldrig ' +
          'ut den publika länken innan enkäten är publicerad.',
      logged_in: 'agent_actions'
    }
  };
}

// ── Utökad chatt-skrivyta (§ 33) — dispatch-funktioner ──────────────────────
// Tunna omslag: typa upp argumenten och delegera till det delade skrivlagret
// (rollpolicy, validering, tenant-verifiering och agent_actions-logg bor där).

function argStr(args: Record<string, unknown>, key: string): string {
  return typeof args[key] === 'string' ? (args[key] as string).trim() : '';
}

function argNum(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key];
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

async function runAssignWorkshop(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const result = await assignWorkshop(ctx.pb, actor, {
    workshopId: argStr(args, 'workshop_id'),
    startupId: argStr(args, 'startup_id'),
    dueDate: argStr(args, 'due_date') || null,
    instructions: argStr(args, 'instructions') || null
  });
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      assignment_id: result.value.assignmentId,
      workshop: result.value.workshopTitle,
      startup: result.value.startupName,
      path: result.value.startupPath,
      next_step:
        'Tilldelningen syns på bolagskortet och i bolagets Aktiviteter. ' +
        'Medarbetare/möte kopplas på i /education vid behov.',
      logged_in: 'agent_actions'
    }
  };
}

async function runAssignEducationDocument(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const result = await assignEducationDocument(ctx.pb, actor, {
    documentId: argStr(args, 'document_id'),
    startupId: argStr(args, 'startup_id'),
    instructions: argStr(args, 'instructions') || null,
    dueDate: argStr(args, 'due_date') || null
  });
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      assignment_id: result.value.assignmentId,
      document: result.value.documentTitle,
      startup: result.value.startupName,
      updated_existing: result.value.updatedExisting,
      path: result.value.startupPath,
      logged_in: 'agent_actions'
    }
  };
}

async function runCreateTask(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const result = await createTask(ctx.pb, actor, {
    description: typeof args.description === 'string' ? args.description : '',
    startupId: argStr(args, 'startup_id') || null,
    missionId: argStr(args, 'mission_id') || null,
    status: argStr(args, 'status') || null,
    kind: argStr(args, 'kind') || null,
    dueAt: argStr(args, 'due_at') || null
  });
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      task_id: result.value.taskId,
      status: result.value.status,
      board_path: result.value.boardPath,
      logged_in: 'agent_actions'
    }
  };
}

async function runMoveTask(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const result = await moveTask(ctx.pb, actor, {
    taskId: argStr(args, 'task_id'),
    status: argStr(args, 'status')
  });
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      task_id: result.value.taskId,
      before: result.value.before,
      after: result.value.after,
      board_path: result.value.boardPath,
      logged_in: 'agent_actions'
    }
  };
}

async function runCreateEvent(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const result = await createEvent(ctx.pb, actor, {
    name: typeof args.name === 'string' ? args.name : '',
    type: argStr(args, 'type') || null,
    startsAt: argStr(args, 'starts_at'),
    endsAt: argStr(args, 'ends_at') || null,
    location: argStr(args, 'location') || null,
    description: typeof args.description === 'string' ? args.description : null
  });
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      event_id: result.value.eventId,
      name: result.value.name,
      starts_at: result.value.startsAt,
      path: result.value.eventPath,
      next_step: 'Deltagare bjuds in av personalen under Marknadsverktyg → Events/Inbjudningar.',
      logged_in: 'agent_actions'
    }
  };
}

async function runCreateMission(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const result = await createMissionDraft(ctx.pb, actor, {
    title: typeof args.title === 'string' ? args.title : '',
    type: argStr(args, 'type') || null,
    description: typeof args.description === 'string' ? args.description : null,
    startupId: argStr(args, 'startup_id') || null,
    dueDate: argStr(args, 'due_date') || null
  });
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      mission_id: result.value.missionId,
      title: result.value.title,
      status: 'draft',
      path: result.value.missionPath,
      next_step:
        'Uppdraget är ett utkast. Personalen kopplar på teamet (AI-teamförslaget ' +
        'finns i formuläret) och startar det i /uppdrag.',
      logged_in: 'agent_actions'
    }
  };
}

async function runRegisterDeMinimisSupport(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const result = await registerDeMinimisSupport(ctx.pb, actor, {
    startupId: argStr(args, 'startup_id'),
    forordning: argStr(args, 'forordning'),
    stodgivare: argStr(args, 'stodgivare'),
    beslutsdatum: argStr(args, 'beslutsdatum'),
    beloppEur: argNum(args, 'belopp_eur'),
    beloppSek: argNum(args, 'belopp_sek'),
    valutakurs: argNum(args, 'valutakurs'),
    syfte: argStr(args, 'syfte') || null,
    beslutReferens: argStr(args, 'beslut_referens') || null
  });
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      stod_id: result.value.stodId,
      stodgivare: result.value.stodgivare,
      belopp_eur: result.value.beloppEur,
      startup: result.value.startupName,
      warnings: result.value.warnings,
      path: result.value.deMinimisPath,
      logged_in: 'agent_actions'
    }
  };
}

async function runAddStartupKpi(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const result = await addStartupKpi(ctx.pb, actor, {
    startupId: argStr(args, 'startup_id'),
    kpiName: typeof args.kpi_name === 'string' ? args.kpi_name : '',
    valueText: typeof args.value_text === 'string' ? args.value_text : '',
    valueNumeric: argNum(args, 'value_numeric') ?? null,
    unit: argStr(args, 'unit') || null,
    measuredAt: argStr(args, 'measured_at') || null,
    isCurrent: args.is_current === undefined ? undefined : args.is_current !== false
  });
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      kpi_id: result.value.kpiId,
      kpi_name: result.value.kpiName,
      startup: result.value.startupName,
      path: result.value.startupPath,
      logged_in: 'agent_actions'
    }
  };
}

async function runAddCapitalRound(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const amount = argNum(args, 'amount_sek');
  if (amount === undefined) return { ok: false, error: 'amount_sek (belopp i kronor) saknas.' };

  const result = await addCapitalRound(ctx.pb, actor, {
    startupId: argStr(args, 'startup_id'),
    type: argStr(args, 'type'),
    source: typeof args.source === 'string' ? args.source : '',
    amountSek: amount,
    receivedAt: argStr(args, 'received_at'),
    purpose: argStr(args, 'purpose') || null
  });
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      round_id: result.value.roundId,
      source: result.value.source,
      amount_sek: result.value.amountSek,
      startup: result.value.startupName,
      path: result.value.startupPath,
      logged_in: 'agent_actions'
    }
  };
}

async function runScheduleAgent(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const result = await scheduleAgent(ctx.pb, actor, {
    toolId: argStr(args, 'tool_id'),
    cronExpression: argStr(args, 'cron_expression'),
    timezone: argStr(args, 'timezone') || null,
    enabled: args.enabled === undefined ? undefined : args.enabled !== false
  });
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      schedule_id: result.value.scheduleId,
      tool: result.value.toolName,
      cron_expression: result.value.cronExpression,
      enabled: result.value.enabled,
      next_run_at: result.value.nextRunAt,
      updated_existing: result.value.updatedExisting,
      path: result.value.toolPath,
      logged_in: 'agent_actions'
    }
  };
}

async function runCreateStartupNote(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const result = await createStartupNote(ctx.pb, actor, {
    startupId: argStr(args, 'startup_id'),
    body: typeof args.body === 'string' ? args.body : ''
  });
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      note_id: result.value.noteId,
      startup: result.value.startupName,
      confidential: false,
      path: result.value.startupPath,
      logged_in: 'agent_actions'
    }
  };
}

/** Var syns inlägget? Kvittot ska säga sanningen om målgruppen (§ 33.4). */
function orgPostAudienceNote(kind: OrgPostKind, audience: OrgPostAudience): string {
  const where =
    kind === 'training' ? 'under fliken Internutbildningar på dashboarden' : 'på dashboarden';
  if (audience === 'startups') {
    return `Inlägget är riktat bara till bolagen: bolagsmedlemmarna ser det på Mitt bolag. Teamet ser det ${where} märkt "Bara bolagen".`;
  }
  if (audience === 'all') {
    return `Inlägget syns nu ${where} och för bolagsmedlemmarna på Mitt bolag.`;
  }
  return `Inlägget syns nu ${where} (bara Movexum-teamet).`;
}

async function runCreateOrgPost(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const result = await createOrgPost(ctx.pb, actor, {
    title: argStr(args, 'title'),
    body: typeof args.body === 'string' ? args.body : '',
    kind: argStr(args, 'kind') || 'news',
    audience: argStr(args, 'audience') || 'staff',
    pinned: args.pinned === true,
    publishedAt: argStr(args, 'published_at') || null,
    expiresAt: argStr(args, 'expires_at') || null,
    linkUrl: argStr(args, 'link_url') || null
  });
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      post_id: result.value.postId,
      title: result.value.title,
      kind: result.value.kind,
      kind_label: result.value.kindLabel,
      audience: result.value.audience,
      pinned: result.value.pinned,
      path: result.value.homePath,
      audience_label: ORG_POST_AUDIENCE_LABELS[result.value.audience],
      note: orgPostAudienceNote(result.value.kind, result.value.audience),
      logged_in: 'agent_actions'
    }
  };
}

async function runUpdateOrgPost(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const changes: Record<string, unknown> = {};
  for (const key of ['title', 'body', 'kind', 'audience', 'published_at', 'expires_at', 'link_url'] as const) {
    if (typeof args[key] === 'string') changes[key] = args[key];
  }
  if (typeof args.pinned === 'boolean') changes.pinned = args.pinned;

  const result = await updateOrgPostFields(ctx.pb, actor, argStr(args, 'post_id'), changes);
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      post_id: result.value.postId,
      title: result.value.title,
      kind: result.value.kind,
      kind_label: result.value.kindLabel,
      audience: result.value.audience,
      audience_label: ORG_POST_AUDIENCE_LABELS[result.value.audience],
      pinned: result.value.pinned,
      updated_fields: Object.keys(changes),
      path: result.value.homePath,
      logged_in: 'agent_actions'
    }
  };
}

// ── Kontaktboken (§ 45) ──────────────────────────────────────────────────────
//
// Skrivlagret (lib/core/write/contacts.ts) äger validering, ägar-/rollkontroll,
// GDPR-kravet, audit och notiser — verktygen är tunna skal.

async function runCreateContact(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };
  if (args.gdpr_confirmed !== true) {
    return {
      ok: false,
      error:
        'gdpr_confirmed saknas: fråga användaren om personen har informerats om att Movexum lagrar ' +
        'kontaktuppgifterna (GDPR) innan kontakten skapas, och skicka gdpr_confirmed=true först då.'
    };
  }
  const result = await createContact(ctx.pb, actor, {
    firstName: argStr(args, 'first_name'),
    lastName: argStr(args, 'last_name') || null,
    organization: argStr(args, 'organization') || null,
    primaryRole: argStr(args, 'primary_role') || null,
    category: argStr(args, 'category') || null,
    email: argStr(args, 'email') || null,
    phone: argStr(args, 'phone') || null,
    kommun: argStr(args, 'kommun') || null,
    skills: argStr(args, 'skills') || null,
    info: argStr(args, 'info') || null,
    gdprConsent: true
  });
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      contact_id: result.value.contactId,
      name: result.value.name,
      organization: result.value.organization,
      owner_ids: result.value.ownerIds,
      path: result.value.path,
      note: 'Kontakten finns nu i kontaktboken med den inloggade som ägare. Fler ägare, kön och kontaktuppgifter sätts i UI:t.',
      logged_in: 'agent_actions'
    }
  };
}

async function runUpdateContactField(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };
  const field = argStr(args, 'field');
  if (!field) return { ok: false, error: 'field saknas.' };
  const changes: ContactChanges = { [field]: typeof args.value === 'string' ? args.value : '' } as ContactChanges;
  const result = await updateContactFields(ctx.pb, actor, argStr(args, 'contact_id'), changes);
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      contact_id: result.value.contactId,
      name: result.value.name,
      field,
      after: typeof args.value === 'string' ? args.value : '',
      path: result.value.path,
      logged_in: 'agent_actions'
    }
  };
}

async function runRequestContactUse(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };
  const result = await requestContactUse(ctx.pb, actor, {
    contactId: argStr(args, 'contact_id'),
    purpose: argStr(args, 'purpose'),
    startupId: argStr(args, 'startup_id') || null,
    startupRole: argStr(args, 'startup_role') || null
  });
  if (!result.ok) return { ok: false, error: result.error };
  const v = result.value;
  return {
    ok: true,
    warning: v.warning,
    data: {
      request_id: v.requestId,
      status: v.status,
      contact_id: v.contactId,
      name: v.contactName,
      startup: v.startupName,
      startup_id: v.startupId,
      owner_ids: v.ownerIds,
      path: v.path,
      note: v.selfApproved
        ? v.startupName
          ? `Användaren äger kontakten — den är nu kopplad till ${v.startupName}.`
          : 'Användaren äger kontakten — användningen är registrerad och godkänd direkt.'
        : v.ownerIds.length > 0
          ? 'Förfrågan är skickad till kontaktens ägare som får en notis. Kontakten kopplas till bolaget först när ägaren godkänt.'
          : 'Kontakten saknar ägare — förfrågan gick till admin/incubator lead.',
      logged_in: 'agent_actions'
    }
  };
}

async function runDecideContactRequest(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };
  const decision = argStr(args, 'decision');
  if (decision !== 'approved' && decision !== 'declined') {
    return { ok: false, error: 'decision måste vara approved eller declined.' };
  }
  const result = await decideContactRequest(ctx.pb, actor, {
    requestId: argStr(args, 'request_id'),
    decision,
    note: argStr(args, 'note') || null
  });
  if (!result.ok) return { ok: false, error: result.error };
  const v = result.value;
  return {
    ok: true,
    warning: v.warning,
    data: {
      request_id: v.requestId,
      status: v.status,
      contact_id: v.contactId,
      name: v.contactName,
      startup: v.startupName,
      linked: v.linked,
      path: v.path,
      note:
        decision === 'approved'
          ? v.linked && v.startupName
            ? `Godkänd — ${v.contactName} är nu kopplad till ${v.startupName}. Den som frågade har fått en notis.`
            : 'Godkänd. Den som frågade har fått en notis.'
          : 'Avböjd. Den som frågade har fått en notis.',
      logged_in: 'agent_actions'
    }
  };
}

// ── Upphandlingar (§ 39) ─────────────────────────────────────────────────────
//
// Skrivlagret validerar + auditar; uppföljningssynken (regler → tasks) körs
// direkt efter så att kvittot kan tala om hur många uppgifter som skapades.

const PROCUREMENT_ARG_KEYS = [
  'title',
  'supplier',
  'procedure',
  'diarienummer',
  'description',
  'status',
  'tender_deadline',
  'contract_start',
  'contract_end',
  'extension_option_months',
  'estimated_value_sek',
  'estimated_calloffs',
  'is_excellence_activity',
  'notes'
] as const;

const CALLOFF_ARG_KEYS = [
  'title',
  'status',
  'started_at',
  'ends_at',
  'milestone_1_due',
  'milestone_1_approved_at',
  'milestone_2_due',
  'milestone_2_approved_at',
  'final_report_received_at',
  'amount_sek',
  'movexum_share_pct',
  'state_aid_relevant',
  'is_excellence_activity',
  'notes'
] as const;

function pickArgs(args: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    const v = args[k];
    if (v === undefined || v === null) continue;
    if (typeof v === 'string' && v.trim() === '') continue;
    out[k] = v;
  }
  return out;
}

async function syncFollowupsNote(
  ctx: ToolDispatchContext,
  actor: Actor,
  procurementId: string
): Promise<{ note: string; warning?: string }> {
  const { syncProcurementFollowups } = await import('@/lib/procurements/followups');
  const res = await syncProcurementFollowups(ctx.pb, actor, procurementId);
  const parts: string[] = [];
  if (res.created) parts.push(`${res.created} uppföljningsuppgift(er) skapade`);
  if (res.updated) parts.push(`${res.updated} flyttade`);
  if (res.resolved) parts.push(`${res.resolved} auto-stängda`);
  return {
    note: parts.length > 0 ? parts.join(', ') + '.' : 'Inga nya uppföljningar behövdes.',
    warning: res.error
  };
}

// ── Stödcheckar & finansieringsprojekt (§ 46) ──────────────────────────────

const FUNDING_PROJECT_ARG_KEYS = [
  'title', 'kind', 'status', 'funder', 'diarienummer', 'description', 'budget_sek', 'starts_at', 'ends_at',
  'default_state_aid_basis', 'default_stodgivare'
] as const;

const CHECK_TYPE_ARG_KEYS = [
  'title', 'kind', 'description', 'max_amount_sek', 'min_irl_level', 'requires_final_report', 'report_due_days',
  'changes_due_days', 'is_excellence_activity', 'funding_project', 'default_state_aid_basis', 'active', 'opens_at', 'closes_at'
] as const;

async function runCreateFundingProject(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };
  const result = await createFundingProject(ctx.pb, actor, { ...pickArgs(args, FUNDING_PROJECT_ARG_KEYS), title: argStr(args, 'title') });
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      project_id: result.value.projectId,
      title: result.value.title,
      path: result.value.path,
      note: 'Projektet är skapat. Arbetspaket (AP) och ansvarig läggs till av en människa på ' + result.value.path + '.',
      logged_in: 'agent_actions'
    }
  };
}

async function runCreateSupportCheckType(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };
  const result = await createSupportCheckType(ctx.pb, actor, { ...pickArgs(args, CHECK_TYPE_ARG_KEYS), title: argStr(args, 'title') });
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      check_type_id: result.value.typeId,
      title: result.value.title,
      path: result.value.path,
      note: 'Checktypen är skapad som INAKTIVT utkast med standardkriterier — den är inte öppen för ansökningar förrän en människa aktiverar den på ' + result.value.path + ' (där sätts även bedömningskriterier, obligatorisk workshop och arbetspaket).',
      logged_in: 'agent_actions'
    }
  };
}

async function runCreateSupportCheckApplication(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };
  const result = await createSupportCheckApplication(ctx.pb, actor, {
    checkTypeId: argStr(args, 'check_type_id'),
    startupId: argStr(args, 'startup_id'),
    title: args.title,
    activities: args.activities,
    requested_amount_sek: args.requested_amount_sek,
    activity_end_date: args.activity_end_date,
    applicant_note: args.applicant_note
  });
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      application_id: result.value.applicationId,
      startup_id: result.value.startupId,
      startup: result.value.startupName,
      title: result.value.title,
      status: 'draft',
      path: result.value.path,
      note:
        'Utkastet är sparat. Bolagets firmatecknare (eller staff) granskar, skickar in och signerar det på ' +
        result.value.path +
        ' — först då startar bedömningen.',
      logged_in: 'agent_actions'
    }
  };
}

// ── Målstyrning & verksamhetsplan (§ 42) ────────────────────────────────────

/** Metriker agenten får föreslå som indikator: tenant-scope och inget art. 9-aggregat. */
const AGENT_METRIC_KEYS = METRIC_KEYS.filter(
  (k) => METRIC_DEFINITIONS[k].scope === 'tenant' && METRIC_DEFINITIONS[k].sensitivity !== 'aggregate_only'
);

async function resolveGoalPeriod(
  ctx: ToolDispatchContext,
  tenant: string,
  year: number | undefined
): Promise<{ id: string; year: number } | { error: string }> {
  try {
    const filter = year
      ? ctx.pb.filter('tenant = {:t} && year = {:y}', { t: tenant, y: year })
      : ctx.pb.filter('tenant = {:t} && status = "active"', { t: tenant });
    const res = await ctx.pb.collection('goal_periods').getList<{ id: string; year: number }>(1, 1, {
      filter,
      sort: '-year',
      fields: 'id,year'
    });
    const row = res.items[0];
    if (row) return { id: row.id, year: row.year };
  } catch {
    /* faller till felet nedan */
  }
  return {
    error: year
      ? `Det finns inget verksamhetsår ${year} i /mal — ledningen skapar det där först.`
      : 'Det finns inget aktivt verksamhetsår i /mal — ange year eller be ledningen skapa/aktivera året.'
  };
}

async function runCreateGoal(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };
  const period = await resolveGoalPeriod(ctx, actor.tenant, argNum(args, 'year'));
  if ('error' in period) return { ok: false, error: period.error };
  const result = await createGoal(ctx.pb, actor, {
    period: period.id,
    focus_area: argStr(args, 'focus_area'),
    title: argStr(args, 'title'),
    description: argStr(args, 'description') || null,
    owner_team: argStr(args, 'owner_team') || undefined,
    kind: argStr(args, 'kind') || undefined,
    level: argStr(args, 'level') || undefined,
    subteam: argStr(args, 'subteam') || undefined,
    parent_goal: argStr(args, 'parent_goal_id') || undefined
  });
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      goal_id: result.value.id,
      title: result.value.title,
      kind: result.value.kind === 'personal' ? 'personal' : 'overall',
      year: period.year,
      path: goalsPath(period.year, result.value.id),
      note: 'Målet är tillagt. Lägg till indikatorer med add_goal_indicator; måltal sätter ledningen i /mal.',
      logged_in: 'agent_actions'
    }
  };
}

async function runAddGoalIndicator(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };
  const result = await createGoalIndicator(ctx.pb, actor, {
    goal: argStr(args, 'goal_id'),
    label: argStr(args, 'label'),
    source: argStr(args, 'source'),
    metric_key: argStr(args, 'metric_key') || undefined,
    unit: argStr(args, 'unit') || undefined
  });
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    data: {
      indicator_id: result.value.id,
      goal_id: result.value.goal,
      label: result.value.label,
      source: result.value.source,
      metric_key: result.value.metric_key || undefined,
      path: goalsPath(undefined, result.value.goal),
      note: 'Indikatorn saknar måltal tills ledningen sätter det i /mal.',
      logged_in: 'agent_actions'
    }
  };
}

async function runSetGoalStatus(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };
  const result = await recordGoalStatus(ctx.pb, actor, {
    indicator: argStr(args, 'indicator_id'),
    quarter: argNum(args, 'quarter') ?? currentQuarter(),
    status: argStr(args, 'status'),
    comment: argStr(args, 'comment') || null
  });
  if (!result.ok) return { ok: false, error: result.error };
  const r = result.value.reading;
  const sensitive = result.value.aggregateOnly;
  const skipped = result.value.skipReason;
  return {
    ok: true,
    warning:
      !sensitive && r && r.value === null
        ? `Värdet kunde inte beräknas${r.note ? `: ${r.note}` : '.'} Statusen är sparad utan nytt värde — säg det.`
        : !sensitive && skipped
          ? `${skipped} Säg det till användaren.`
          : undefined,
    data: {
      entry_id: result.value.entry.id,
      indicator_id: result.value.entry.indicator,
      quarter: result.value.entry.quarter,
      status: result.value.entry.status,
      // Känsliga aggregat/anonyma enkäter lämnar aldrig skrivlagret mot modellen (§ 41.2, § 43.2).
      value: sensitive || (skipped && !result.value.valueWritten && result.value.entry.value === null) ? undefined : (result.value.entry.value ?? null),
      value_note: sensitive ? 'Indikatorn är ett känsligt aggregat — värdet visas bara för behöriga i /mal.' : skipped,
      value_written: result.value.valueWritten,
      value_complete: r ? r.complete : true,
      path: goalsPath(),
      logged_in: 'agent_actions'
    }
  };
}

async function runCreateProcurement(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const result = await createProcurement(ctx.pb, actor, {
    ...pickArgs(args, PROCUREMENT_ARG_KEYS),
    title: argStr(args, 'title')
  });
  if (!result.ok) return { ok: false, error: result.error };
  const sync = await syncFollowupsNote(ctx, actor, result.value.procurementId);
  return {
    ok: true,
    warning: sync.warning,
    data: {
      procurement_id: result.value.procurementId,
      title: result.value.title,
      path: result.value.path,
      followups: sync.note,
      note:
        'Upphandlingen är registrerad. Avrop per bolag registreras med ' +
        'create_procurement_calloff; underlaget kan laddas upp på ' +
        result.value.path +
        ' och regler/utvärderingskriterier justeras där.',
      logged_in: 'agent_actions'
    }
  };
}

async function runCreateProcurementCalloff(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const result = await createProcurementCalloff(ctx.pb, actor, {
    ...pickArgs(args, CALLOFF_ARG_KEYS),
    procurementId: argStr(args, 'procurement_id'),
    startupId: argStr(args, 'startup_id') || null
  });
  if (!result.ok) return { ok: false, error: result.error };
  const sync = await syncFollowupsNote(ctx, actor, result.value.procurementId);
  return {
    ok: true,
    warning: sync.warning,
    data: {
      calloff_id: result.value.calloffId,
      procurement_id: result.value.procurementId,
      startup_id: result.value.startupId ?? undefined,
      startup: result.value.startupName ?? undefined,
      title: result.value.title,
      path: result.value.path,
      followups: sync.note,
      logged_in: 'agent_actions'
    }
  };
}

async function runUpdateProcurementCalloff(
  args: Record<string, unknown>,
  ctx: ToolDispatchContext
): Promise<ToolResult> {
  const actor = requireAgentActor(ctx);
  if ('error' in actor) return { ok: false, error: actor.error };

  const changes = pickArgs(args, CALLOFF_ARG_KEYS);
  const result = await updateProcurementCalloffFields(ctx.pb, actor, argStr(args, 'calloff_id'), changes);
  if (!result.ok) return { ok: false, error: result.error };
  const sync = await syncFollowupsNote(ctx, actor, result.value.procurementId);
  return {
    ok: true,
    warning: sync.warning,
    data: {
      calloff_id: result.value.calloffId,
      procurement_id: result.value.procurementId,
      startup: result.value.startupName ?? undefined,
      title: result.value.title,
      updated_fields: result.value.changed,
      path: result.value.path,
      followups: sync.note,
      logged_in: 'agent_actions'
    }
  };
}

export { type ExposedCollection };
