import 'server-only';

import { buildModelCatalog, extractModelCards } from './model-catalog';
import { primaryBase } from './mistral-endpoints';
import {
  PERSISTABLE_TOOL_MODELS,
  getModelCatalog,
  setModelCatalog,
  type ModelCatalog,
  type ModelMeta
} from './models';

/**
 * Håller modellkatalogen (lib/ai/models.ts) i takt med Mistral: läser
 * `GET /v1/models` och ersätter ögonblicksbilden. Anropas av de server-ytor
 * som visar eller validerar ett modellval.
 *
 * - Första anropet i processen väntar på svaret (högst FETCH_TIMEOUT_MS).
 * - Därefter returneras ögonblicksbilden direkt; är den äldre än TTL_MS
 *   uppdateras den i bakgrunden (en hämtning åt gången).
 * - Vid fel behålls det som fanns (reserven eller senaste lyckade svar) och
 *   ett nytt försök görs efter RETRY_MS. Chatten stannar aldrig för att
 *   modellistan inte kan läsas.
 *
 * Inget lagras i databasen och inga personuppgifter skickas — anropet bär
 * bara API-nyckeln.
 */

const TTL_MS = 60 * 60 * 1000; // en ny modell syns inom en timme
const RETRY_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 4000;

let lastAttemptAt = 0;
let lastOk = false;
let inflight: Promise<void> | null = null;

async function refresh(): Promise<void> {
  const apiKey = process.env.MISTRAL_API_KEY?.trim();
  lastAttemptAt = Date.now();
  if (!apiKey) {
    lastOk = false;
    return;
  }
  try {
    const res = await fetch(`${primaryBase(process.env).replace(/\/+$/, '')}/v1/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const cards = extractModelCards(await res.json());
    const catalog = buildModelCatalog(cards, new Date().toISOString());
    if (!catalog) throw new Error(`inga aktuella huvudmodeller bland ${cards.length} modeller`);
    setModelCatalog(catalog);
    lastOk = true;
  } catch (err) {
    lastOk = false;
    console.warn('[models] kunde inte läsa Mistrals modellista — behåller senaste', {
      reason: err instanceof Error ? err.message : 'okänt fel'
    });
  }
}

function startRefresh(): Promise<void> {
  if (!inflight) {
    inflight = refresh().finally(() => {
      inflight = null;
    });
  }
  return inflight;
}

export async function ensureModelCatalog(): Promise<ModelCatalog> {
  if (lastAttemptAt === 0) {
    await startRefresh();
  } else if (Date.now() - lastAttemptAt > (lastOk ? TTL_MS : RETRY_MS)) {
    void startRefresh();
  }
  return getModelCatalog();
}

/**
 * Aktuella modeller som kan sparas som en agents standardmodell
 * (`tools.model` är ett valfält i PocketBase med fasta värden).
 */
export async function listPersistableToolModels(): Promise<ModelMeta[]> {
  const catalog = await ensureModelCatalog();
  return catalog.models.filter((m) => PERSISTABLE_TOOL_MODELS.includes(m.id));
}

/** För /api/health: varifrån listan kommer och när den senast lästes. */
export function modelCatalogStatus(): { source: string; fetched_at: string | null; models: string[] } {
  const catalog = getModelCatalog();
  return {
    source: catalog.source,
    fetched_at: catalog.fetchedAt ?? null,
    models: catalog.models.map((m) => m.version ?? m.id)
  };
}
