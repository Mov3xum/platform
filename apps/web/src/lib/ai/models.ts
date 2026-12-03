/**
 * Modellregistret (CLAUDE.md § 9.9) — vilka Mistral-modeller som kan väljas,
 * vad de kostar och vad de klarar.
 *
 * Listan är INTE längre hårdkodad: servern läser Mistrals egen modellista
 * (`GET /v1/models`, se `model-catalog.server.ts`) och ersätter ögonblicks-
 * bilden här. En modell Mistral avvecklar försvinner ur väljarna av sig själv,
 * och en ny huvudmodell dyker upp utan kodändring. `BUILTIN_CATALOG` är
 * reserven när API:t inte nås (ingen nyckel, nätverksfel).
 *
 * Modulen är ren (ingen IO, ingen `server-only`) så den kan enhetstestas och
 * importeras av klientkomponenter — men ögonblicksbilden uppdateras bara på
 * SERVERN. Klientkomponenter får därför alltid modellistan som prop
 * (`models`) och ska aldrig läsa `listModels()` själva.
 */

export interface ModelMeta {
  /** Det id som skickas till Mistral — alltid ett `-latest`-alias. */
  id: string;
  label: string;
  /** Familj: `large`, `medium`, `small` eller ett nytt namn från Mistral. */
  family: string;
  /** Den konkreta modellen aliaset pekar på just nu, t.ex. `mistral-large-4-0`. */
  version?: string;
  supportsVision: boolean;
  /** Mistrals inbyggda verktyg + connectors (/v1/conversations, § 13.5). */
  supportsBuiltinTools: boolean;
  priceInPerMillion: number; // USD per 1M input tokens
  priceOutPerMillion: number; // USD per 1M output tokens
  /** false = priset är en uppskattning (modellen saknas i `MODEL_PRICES`). */
  priceKnown: boolean;
  blurb: string;
  /** Kort rekommendation ("använd till …") — visas i chattens modellväljare. */
  recommendation: string;
}

export interface ModelCatalog {
  /** Aktuella, valbara modeller — störst först. */
  models: ModelMeta[];
  /** Avvecklat id → aktuellt id (sparade val och gamla flikar fungerar ändå). */
  replacements: Record<string, string>;
  source: 'mistral' | 'builtin';
  /** ISO-tid när listan hämtades från Mistral (saknas för reserven). */
  fetchedAt?: string;
}

/**
 * Listpriser i USD per 1M tokens (in, ut). Mistrals API lämnar inte ut
 * priser, så tabellen underhålls för hand.
 * Källa: docs.mistral.ai, modellsidorna, lästa 2026-12-03.
 */
export const MODEL_PRICES: Record<string, [number, number]> = {
  'mistral-large-latest': [0.7, 2.1], // Mistral Large 4
  'mistral-medium-latest': [1.5, 7.5], // Mistral Medium 3.5 (avvecklas 2027-04-30)
  'mistral-small-latest': [0.15, 0.6], // Mistral Small 4
  // Embeddings: bara input debiteras.
  'mistral-embed': [0.1, 0.0],
  // Voxtral (§ 31) — reserv när ljudlängden saknas; annars pris per minut.
  'voxtral-mini-latest': [0.04, 0.04],
  'voxtral-small-latest': [0.1, 0.3]
};

/** Okänd modell prissätts som den dyraste huvudmodellen — hellre för högt än 0. */
const UNKNOWN_PRICE: [number, number] = [1.5, 7.5];

export function modelPrice(id: string): { price: [number, number]; known: boolean } {
  const hit = MODEL_PRICES[id];
  if (hit) return { price: hit, known: true };
  if (/^voxtral/i.test(id)) return { price: [0.04, 0.04], known: false };
  return { price: UNKNOWN_PRICE, known: false };
}

interface FamilyCopy {
  label: string;
  blurb: string;
  recommendation: string;
  supportsBuiltinTools: boolean;
}

/** Svensk text per känd familj. Okända familjer får en generisk text. */
const FAMILY_COPY: Record<string, FamilyCopy> = {
  large: {
    label: 'Mistral Large',
    blurb: 'Djup analys, högst kvalitet',
    recommendation: 'Analyser, rapporter och dokument där kvaliteten avgör.',
    supportsBuiltinTools: true
  },
  medium: {
    label: 'Mistral Medium',
    blurb: 'Balans mellan kvalitet och kostnad',
    recommendation: 'Vardagsfrågor och sammanställningar — bra balans.',
    supportsBuiltinTools: true
  },
  small: {
    label: 'Mistral Small',
    blurb: 'Snabb och billig',
    recommendation: 'Snabba uppslag och enkla frågor till lägst kostnad.',
    // Oförändrat sedan tidigare: de inbyggda verktygen körs på de större modellerna.
    supportsBuiltinTools: false
  }
};

/** Ordning i listor och i reservkedjor: störst först. */
const FAMILY_RANK: Record<string, number> = { large: 0, medium: 1, small: 2 };

function titleCase(word: string): string {
  return word ? word.charAt(0).toUpperCase() + word.slice(1) : word;
}

/** Bygger en komplett modellrad ur id + det API:t vet om modellen. */
export function describeModel(input: {
  id: string;
  family: string;
  version?: string;
  supportsVision: boolean;
}): ModelMeta {
  const copy = FAMILY_COPY[input.family];
  const { price, known } = modelPrice(input.id);
  return {
    id: input.id,
    family: input.family,
    version: input.version,
    label: copy?.label ?? `Mistral ${titleCase(input.family)}`,
    blurb: copy?.blurb ?? 'Ny modell från Mistral',
    recommendation: copy?.recommendation ?? 'Ny modell från Mistral — prova och jämför med de andra.',
    supportsVision: input.supportsVision,
    supportsBuiltinTools: copy?.supportsBuiltinTools ?? false,
    priceInPerMillion: price[0],
    priceOutPerMillion: price[1],
    priceKnown: known
  };
}

export function compareModels(a: ModelMeta, b: ModelMeta): number {
  const ra = FAMILY_RANK[a.family] ?? 99;
  const rb = FAMILY_RANK[b.family] ?? 99;
  return ra - rb || a.label.localeCompare(b.label, 'sv');
}

/**
 * Reserven när Mistrals modellista inte kan läsas. Speglar docs.mistral.ai
 * 2026-12-03: Large 4 och Small 4 är aktuella (text + bild, verktyg);
 * Medium 3.5 är under avveckling och Pixtral Large togs bort 2026-05-31 —
 * Mistral anger Large 4 som ersättare för båda.
 */
export const BUILTIN_CATALOG: ModelCatalog = {
  models: [
    describeModel({ id: 'mistral-large-latest', family: 'large', version: 'mistral-large-4-0', supportsVision: true }),
    describeModel({ id: 'mistral-small-latest', family: 'small', version: 'mistral-small-2603', supportsVision: true })
  ],
  replacements: {
    'mistral-medium-latest': 'mistral-large-latest',
    'pixtral-large-latest': 'mistral-large-latest'
  },
  source: 'builtin'
};

let current: ModelCatalog = BUILTIN_CATALOG;

/** Aktuell ögonblicksbild (bara servern uppdaterar den). */
export function getModelCatalog(): ModelCatalog {
  return current;
}

/** Ersätter ögonblicksbilden. En tom lista ignoreras — väljaren får aldrig bli tom. */
export function setModelCatalog(next: ModelCatalog): void {
  if (next.models.length === 0) return;
  current = next;
}

/** Bara för tester: tillbaka till reserven. */
export function resetModelCatalog(): void {
  current = BUILTIN_CATALOG;
}

export function listModels(catalog: ModelCatalog = current): ModelMeta[] {
  return catalog.models;
}

/** Är id:t en aktuell, valbar modell? */
export function isAllowedModel(
  id: string | undefined | null,
  catalog: ModelCatalog = current
): id is string {
  return !!id && catalog.models.some((m) => m.id === id);
}

/**
 * Gör om ett modell-id till ett aktuellt: ett valbart id returneras som det
 * är, ett avvecklat byts mot sin ersättare. Okänt id → undefined.
 */
export function resolveModelId(
  id: string | undefined | null,
  catalog: ModelCatalog = current
): string | undefined {
  if (!id) return undefined;
  if (isAllowedModel(id, catalog)) return id;
  const replacement = catalog.replacements[id];
  if (replacement && isAllowedModel(replacement, catalog)) return replacement;
  // Äldre id som inte längre finns i Mistrals lista (t.ex. Pixtral Large):
  // samma nivå i dagens utbud.
  return legacyTierModel(id, catalog);
}

const LEGACY_TIER = /^(?:mistral|pixtral|magistral)-(large|medium|small)(?:-|$)/;

/** `pixtral-large-latest` → den aktuella Large-modellen (eller närmaste). */
export function legacyTierModel(id: string, catalog: ModelCatalog = current): string | undefined {
  const m = LEGACY_TIER.exec(id);
  return m ? modelForTier(m[1] as ModelTier, catalog) : undefined;
}

export type ModelTier = 'small' | 'medium' | 'large';

const TIER_FALLBACK: Record<ModelTier, ModelTier[]> = {
  // Saknas nivån väljs närmaste större modell först (kvalitet före pris),
  // därefter en mindre.
  small: ['small', 'medium', 'large'],
  medium: ['medium', 'large', 'small'],
  large: ['large', 'medium', 'small']
};

/** Modellen för en nivå — eller närmaste aktuella när nivån inte finns. */
export function modelForTier(tier: ModelTier, catalog: ModelCatalog = current): string {
  for (const family of TIER_FALLBACK[tier]) {
    const hit = catalog.models.find((m) => m.family === family);
    if (hit) return hit.id;
  }
  return catalog.models[0]?.id ?? `mistral-${tier}-latest`;
}

/** Modeller som kan läsa bilder, i den ordning de ska provas. */
export function visionModelChain(catalog: ModelCatalog = current): string[] {
  const vision = catalog.models.filter((m) => m.supportsVision).map((m) => m.id);
  const first = modelForTier('medium', catalog);
  const chain = vision.includes(first) ? [first, ...vision.filter((id) => id !== first)] : vision;
  // Ingen modell märkt med bildstöd (ofullständig lista): prova den största.
  return chain.length > 0 ? chain : [modelForTier('large', catalog)];
}

/** Standardmodellen när inget valts: mellannivån, eller närmaste aktuella. */
export function defaultModelId(catalog: ModelCatalog = current): string {
  return modelForTier('medium', catalog);
}

/** Kostnadsnivå 1–3 utifrån inpriset — för kompakt visning ("€", "€€", "€€€"). */
export function modelCostTier(m: Pick<ModelMeta, 'priceInPerMillion'>): 1 | 2 | 3 {
  if (m.priceInPerMillion >= 1.0) return 3;
  if (m.priceInPerMillion >= 0.3) return 2;
  return 1;
}

/** Metadata för ett id. Okänt eller avvecklat id ger ersättaren, annars standardmodellen. */
export function getModelMeta(
  id: string | undefined | null,
  catalog: ModelCatalog = current
): ModelMeta {
  const resolved = resolveModelId(id, catalog) ?? defaultModelId(catalog);
  return (
    catalog.models.find((m) => m.id === resolved) ??
    describeModel({ id: resolved, family: 'large', supportsVision: false })
  );
}

const ALIAS_NAME = /^(mistral|pixtral|magistral)-([a-z0-9]+)-latest$/;

/**
 * Visningsnamn. Aktuella modeller får sin etikett; ett äldre alias som står
 * kvar under ett gammalt svar (t.ex. `pixtral-large-latest`) skrivs ut som
 * "Pixtral Large"; allt annat visas med sitt id.
 */
export function modelLabel(id: string | undefined | null, models: ModelMeta[]): string {
  if (!id) return '';
  const hit = models.find((m) => m.id === id);
  if (hit) return hit.label;
  const alias = ALIAS_NAME.exec(id);
  return alias ? `${titleCase(alias[1])} ${titleCase(alias[2])}` : id;
}

export function modelSupportsVision(
  id: string | undefined | null,
  catalog: ModelCatalog = current
): boolean {
  return getModelMeta(id, catalog).supportsVision;
}

export function modelSupportsBuiltinTools(
  id: string | undefined | null,
  catalog: ModelCatalog = current
): boolean {
  return getModelMeta(id, catalog).supportsBuiltinTools;
}

/** Standardmodell för connector-chattar: den största med stöd för Mistrals inbyggda verktyg. */
export function defaultModelForConnectors(catalog: ModelCatalog = current): string {
  return catalog.models.find((m) => m.supportsBuiltinTools)?.id ?? defaultModelId(catalog);
}

/**
 * De modell-id:n som kan sparas som en agents standardmodell
 * (`tools.model` är ett valfält i PocketBase med exakt dessa värden).
 */
export const PERSISTABLE_TOOL_MODELS = [
  'mistral-large-latest',
  'mistral-medium-latest',
  'mistral-small-latest'
];
