import type { ToolModel } from '@platform/shared';

export interface ModelMeta {
  id: ToolModel;
  label: string;
  // Tar modellen bilder som indata? Sedan Mistral Large 3/4, Medium 3.x och
  // Small 3.2/4 är ALLA tre generalistmodellerna multimodala (text + bild) —
  // det finns ingen separat bildmodell längre (Pixtral är pensionerad, se
  // RETIRED_MODELS nedan). Modellerna LÄSER bilder; ingen av dem skapar bilder.
  supportsVision: boolean;
  // Endast Large + Medium har robust stöd för Mistrals first-party
  // built-in tools (web_search, code_interpreter, m.fl.). Small kan ge
  // oförutsägbara tool-call-resultat.
  supportsBuiltinTools: boolean;
  priceInPerMillion: number; // USD per 1M input tokens
  priceOutPerMillion: number; // USD per 1M output tokens
  blurb: string;
  /** Kort rekommendation ("använd till …") — visas i chattens modellväljare (§ 9.9). */
  recommendation: string;
}

// Priser och bildstöd avstämda mot docs.mistral.ai/models 2026-12-03:
//   mistral-large-latest  → Mistral Large 4 (v26.10)  $0.70 / $2.10, text + bild
//   mistral-medium-latest → Mistral Medium 3.5 (v26.04) $1.50 / $7.50, text + bild
//     (utfasad av Mistral 2026-10-31, pensioneras 2027-04-30 — ersättare Large 4)
//   mistral-small-latest  → Mistral Small 4 (v26.03)  $0.15 / $0.60, text + bild
// `-latest`-aliasen följer med när Mistral släpper nya generationer, så pris
// och egenskaper kan ändras utan kodändring — stäm av listan vid behov.
export const AVAILABLE_MODELS: ModelMeta[] = [
  {
    id: 'mistral-large-latest',
    label: 'Mistral Large',
    supportsVision: true,
    supportsBuiltinTools: true,
    priceInPerMillion: 0.7,
    priceOutPerMillion: 2.1,
    blurb: 'Djup analys, högst kvalitet — multimodal',
    recommendation: 'Analyser, rapporter, dokument och bilder där kvaliteten avgör.'
  },
  {
    id: 'mistral-medium-latest',
    label: 'Mistral Medium',
    supportsVision: true,
    supportsBuiltinTools: true,
    priceInPerMillion: 1.5,
    priceOutPerMillion: 7.5,
    blurb: 'Allround — multimodal',
    recommendation: 'Vardagsfrågor, sammanställningar och bilder.'
  },
  {
    id: 'mistral-small-latest',
    label: 'Mistral Small',
    supportsVision: true,
    supportsBuiltinTools: false,
    priceInPerMillion: 0.15,
    priceOutPerMillion: 0.6,
    blurb: 'Snabb och billig — multimodal',
    recommendation: 'Snabba uppslag, enkla frågor och enklare bilder till lägst kostnad.'
  }
];

/**
 * Modeller som Mistral har pensionerat → den registrerade modell som tar över.
 *
 * Incident 2026-12-03: `pixtral-large-latest` låg kvar i modellväljaren fast
 * Mistral pensionerade Pixtral Large 2026-05-31 (ersättare: Mistral Medium
 * 3.5; Pixtral 12B gick 2025-12-31). Enligt Mistrals livscykelpolicy avvisas
 * ett pensionerat id (400 `invalid_model`) eller skickas till ersättaren, och
 * chatten föll bara vidare vid 429 — en tur med Pixtral vald slutade i
 * "Kunde inte hämta svar just nu". Kunskapsbasens bildigenkänning började på
 * samma modell.
 *
 * Id:n här är INTE valbara (`isAllowedModel` = false) men kan ligga kvar i
 * sparade val (webbläsarens modellval, `tools.model`, äldre körningar).
 * `resolveModelId` översätter dem innan något skickas till Mistral, och svaret
 * bokförs på modellen som faktiskt svarade (transparens, art. 13).
 */
export const RETIRED_MODELS: Record<string, ToolModel> = {
  'pixtral-large-latest': 'mistral-medium-latest',
  'pixtral-large-2411': 'mistral-medium-latest',
  'pixtral-12b-2409': 'mistral-medium-latest',
  'pixtral-12b-latest': 'mistral-medium-latest'
};

export function isRetiredModel(id: string | undefined | null): boolean {
  return !!id && Object.prototype.hasOwnProperty.call(RETIRED_MODELS, id);
}

/** Pensionerat id → ersättaren; alla andra id:n returneras oförändrade. */
export function resolveModelId(id: string): string {
  return isRetiredModel(id) ? RETIRED_MODELS[id] : id;
}

/**
 * Löser upp en modellkedja inför ett anrop: pensionerade id:n byts mot sina
 * ersättare och dubbletter tas bort (ordningen behålls).
 */
export function resolveModelChain(models: readonly string[]): string[] {
  const out: string[] = [];
  for (const m of models) {
    const id = resolveModelId(m);
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * Säger ett fel från Mistral att MODELLEN inte finns/inte får användas (till
 * skillnad från ett fel i själva begäran)? Då hjälper det att prova nästa
 * modell i kedjan — begäran är densamma, bara modellen byts. Mistral svarar
 * `400` med `type: "invalid_model"` för ett pensionerat eller okänt id
 * (docs.mistral.ai → Model lifecycle policy). Ren funktion, enhetstestad.
 */
export function isModelUnavailableError(err: {
  status?: number;
  code?: string;
  rawBody?: string;
  message?: string;
}): boolean {
  if (err.status !== 400 && err.status !== 404) return false;
  const text = `${err.code ?? ''} ${err.rawBody ?? ''} ${err.message ?? ''}`.toLowerCase();
  return /invalid[_ ]model|model[_ ]not[_ ]found|no such model|unknown model|model .{0,80}(does not exist|is not available|has been (retired|deprecated))/.test(
    text
  );
}

/** Kostnadsnivå 1–3 utifrån inpriset — för kompakt visning ("€", "€€", "€€€"). */
export function modelCostTier(m: Pick<ModelMeta, 'priceInPerMillion'>): 1 | 2 | 3 {
  if (m.priceInPerMillion >= 1.5) return 3;
  if (m.priceInPerMillion >= 0.3) return 2;
  return 1;
}

export const DEFAULT_MODEL: ToolModel = 'mistral-medium-latest';

const MODEL_INDEX = new Map<string, ModelMeta>(
  AVAILABLE_MODELS.map((m) => [m.id, m])
);

export function isAllowedModel(id: string | undefined | null): id is ToolModel {
  return !!id && MODEL_INDEX.has(id);
}

export function getModelMeta(id: ToolModel | string | undefined): ModelMeta {
  if (id && MODEL_INDEX.has(id)) return MODEL_INDEX.get(id)!;
  return MODEL_INDEX.get(DEFAULT_MODEL)!;
}

export function modelSupportsVision(id: ToolModel | string | undefined): boolean {
  return getModelMeta(id).supportsVision;
}

export function modelSupportsBuiltinTools(
  id: ToolModel | string | undefined
): boolean {
  return getModelMeta(id).supportsBuiltinTools;
}

/**
 * Hittar lämplig default-modell när användaren öppnar en connector-chatt.
 * Vi väljer den billigaste modellen som stödjer built-in tools (Medium).
 */
export function defaultModelForConnectors(): ToolModel {
  const candidate = AVAILABLE_MODELS.find((m) => m.supportsBuiltinTools);
  return candidate?.id ?? DEFAULT_MODEL;
}
