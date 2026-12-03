/**
 * Bygger modellkatalogen ur Mistrals egen modellista (`GET /v1/models`).
 * Ren och IO-fri — hämtningen ligger i `model-catalog.server.ts`.
 *
 * Vad som visas: Mistrals huvudmodeller för chatt, dvs. alias på formen
 * `mistral-<familj>-latest`, som klarar chatt + verktygsanrop och som Mistral
 * INTE har satt ett avvecklingsdatum på. Aliaset pekas om av Mistral när en
 * ny version släpps, så väljaren följer med utan kodändring; en familj som
 * avvecklas försvinner, en ny familj dyker upp.
 *
 * Fältnamnen följer Mistrals `BaseModelCard` (mistralai/client-python,
 * docs/models/basemodelcard.md + modelcapabilities.md, lästa 2026-12-03).
 */

import {
  compareModels,
  describeModel,
  legacyTierModel,
  type ModelCatalog,
  type ModelMeta
} from './models';

export interface MistralModelCard {
  id: string;
  name?: string | null;
  owned_by?: string | null;
  type?: string | null;
  aliases?: string[] | null;
  /** Satt (oavsett datum) = Mistral har börjat avveckla modellen. */
  deprecation?: string | null;
  deprecation_replacement_model?: string | null;
  capabilities?: {
    completion_chat?: boolean;
    function_calling?: boolean;
    vision?: boolean;
  } | null;
}

const PICKER_ID = /^mistral-([a-z0-9]+)-latest$/;

/** Alias som ser ut som huvudmodeller men är specialister eller äldre namn. */
const NOT_GENERALIST = new Set(['ocr', 'embed', 'moderation', 'saba', 'tiny']);

function cardIds(card: MistralModelCard): string[] {
  const aliases = Array.isArray(card.aliases) ? card.aliases : [];
  return [card.id, ...aliases].filter((v): v is string => typeof v === 'string' && v.length > 0);
}

/** `mistral-large-latest` → `large`; allt annat → null. */
export function pickerFamily(id: string): string | null {
  const m = PICKER_ID.exec(id);
  if (!m || NOT_GENERALIST.has(m[1])) return null;
  return m[1];
}

function isMistralBase(card: MistralModelCard): boolean {
  if (card.type && card.type !== 'base') return false; // finjusterade modeller
  if (card.owned_by && card.owned_by !== 'mistralai') return false; // tredjepartsmodeller
  return true;
}

function isDeprecated(card: MistralModelCard): boolean {
  return typeof card.deprecation === 'string' && card.deprecation.trim().length > 0;
}

/** Plockar ut modellkorten ur API-svaret (`{ data: [...] }` eller en ren lista). */
export function extractModelCards(payload: unknown): MistralModelCard[] {
  const list = Array.isArray(payload)
    ? payload
    : payload && typeof payload === 'object' && Array.isArray((payload as { data?: unknown }).data)
      ? (payload as { data: unknown[] }).data
      : [];
  return list.filter(
    (c): c is MistralModelCard =>
      !!c && typeof c === 'object' && typeof (c as { id?: unknown }).id === 'string'
  );
}

/**
 * Bygger katalogen. Returnerar null när listan inte innehåller en enda aktuell
 * huvudmodell — då behåller anroparen det den hade (väljaren blir aldrig tom).
 */
export function buildModelCatalog(
  cards: MistralModelCard[],
  fetchedAt?: string
): ModelCatalog | null {
  const byPickerId = new Map<string, ModelMeta>();

  for (const card of cards) {
    if (!isMistralBase(card) || isDeprecated(card)) continue;
    const caps = card.capabilities ?? {};
    if (!caps.completion_chat || !caps.function_calling) continue;
    const ids = cardIds(card);
    const id = ids.find((v) => pickerFamily(v) !== null);
    if (!id) continue;
    // Den konkreta modellen bakom aliaset (visas som version).
    const version = ids.find((v) => v !== id && !v.endsWith('-latest')) ?? undefined;
    const existing = byPickerId.get(id);
    if (existing && (existing.version || !version)) continue;
    byPickerId.set(
      id,
      describeModel({
        id,
        family: pickerFamily(id) as string,
        version,
        supportsVision: Boolean(caps.vision)
      })
    );
  }

  const models = [...byPickerId.values()].sort(compareModels);
  if (models.length === 0) return null;

  const catalog: ModelCatalog = { models, replacements: {}, source: 'mistral', fetchedAt };

  // Avvecklade modeller: följ Mistrals egen hänvisning när den leder till en
  // aktuell huvudmodell, annars samma nivå (eller närmaste).
  const pickerIdOf = new Map<string, string>();
  for (const card of cards) {
    if (isDeprecated(card)) continue;
    const ids = cardIds(card);
    const id = ids.find((v) => byPickerId.has(v));
    if (id) for (const alias of ids) pickerIdOf.set(alias, id);
  }
  for (const card of cards) {
    if (!isDeprecated(card)) continue;
    const explicit = card.deprecation_replacement_model
      ? pickerIdOf.get(card.deprecation_replacement_model)
      : undefined;
    for (const id of cardIds(card)) {
      if (byPickerId.has(id)) continue;
      const target = explicit ?? legacyTierModel(id, catalog);
      if (target) catalog.replacements[id] = target;
    }
  }

  return catalog;
}
