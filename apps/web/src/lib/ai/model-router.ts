/**
 * Ren, IO-fri modell-routing för chatten (CLAUDE.md § 9.2, § 16).
 *
 * Tidigare planerade ALL chatt på `mistral-small-latest` (kedjan föll bara
 * uppåt vid 429). Small är svag på flerstegsresonemang över tool-resultat —
 * det var roten till N+1/fan-out i chatten. Här klassas frågans komplexitet
 * och rätt modell-tier väljs som STARTPUNKT; kedjan faller fortfarande uppåt
 * vid kapacitetstak (429).
 *
 * Medvetet fri från `server-only`/PocketBase/`@/`-importer så att routing-
 * logiken kan ENHETSTESTAS (apps/web/src/lib/ai/model-router.test.ts), samma
 * mönster som fuzzy.ts/redaction.ts/rank.ts.
 */

import {
  isAllowedModel,
  modelForTier,
  modelSupportsVision,
  resolveModelId,
  visionModelChain,
  type ModelTier
} from './models';

// Modellerna hämtas ur katalogen (lib/ai/models.ts), aldrig som fasta id:n:
// en nivå Mistral avvecklat ersätts av närmaste aktuella, så Auto väljer
// aldrig en modell som inte längre visas i väljaren.

export type ComplexityTier = 'low' | 'medium' | 'high';

export interface RouteSignals {
  /** Bilder bifogade → vision-modell krävs (overstyr komplexitet). */
  hasImages?: boolean;
  /** En agent/persona är vald → ofta analytiskt arbete. */
  hasAgent?: boolean;
  /** Antal turer i historiken (lång tråd → mer kontext att resonera kring). */
  historyTurns?: number;
  /** Filer bifogade i turen → minst Medium (Small läser långa dokument dåligt). */
  hasAttachments?: boolean;
  /**
   * Tidigare användarmeddelanden i tråden, äldst först. En kort följdfråga
   * ("gör det", "som en presentation") ärver nivån från det den syftar på.
   */
  previousUserMessages?: string[];
  /** Ett dokument eller utskick är öppet bredvid chatten → minst Medium. */
  hasOpenItem?: boolean;
}

// Ord som signalerar analys/aggregering/flerstegsarbete (hög komplexitet).
const HIGH_SIGNALS = [
  'analys',
  'analysera',
  'jämför',
  'jämföra',
  'utvärdera',
  'bedöm',
  'strategi',
  'rekommend',
  'prognos',
  'trend',
  'varför',
  'sammanställ',
  'sammanfatta hela',
  'rapport',
  'presentation',
  'powerpoint',
  'pptx',
  'deck',
  'excel',
  'dokument',
  'fördelning',
  'korrelation',
  'insikt',
  'portfölj',
  'alla bolag',
  'hela portföljen',
  'översikt över'
];

// Ord som signalerar lättare uppslag/aggregat (medel-komplexitet).
const MEDIUM_SIGNALS = [
  'hur många',
  'hur mycket',
  'summa',
  'totalt',
  'snitt',
  'genomsnitt',
  'lista',
  'vilka',
  'vilket',
  'antal',
  'störst',
  'flest',
  'topp',
  'mellan',
  'grupp',
  // Omvärldsfrågor leder oftast till en webbsökning, där källor ska vägas
  // ihop — den minsta modellen gör det sämre.
  'statistik',
  'nyheter',
  'utlysning',
  'marknad',
  'konkurrent',
  'bransch',
  'källa',
  'källor',
  'enligt'
];

/** Räknar hur många av en ordlista som förekommer i texten. */
function countSignals(text: string, signals: string[]): number {
  let n = 0;
  for (const s of signals) if (text.includes(s)) n++;
  return n;
}

/**
 * Klassar en chatt-frågas komplexitet utifrån den senaste användartexten +
 * signaler. Heuristik (ingen extra LLM-runda → ingen latens). Avsiktligt
 * försiktig uppåt: hellre medium än large om det är tveksamt.
 */
export function classifyComplexity(message: string, signals: RouteSignals = {}): ComplexityTier {
  const own = classifyText(message, signals);
  if (own === 'high') return own;
  // En följdfråga säger sällan själv hur svår den är: "gör det", "och för
  // förra året?", "som en presentation". Den ärver nivån från de två senaste
  // frågorna den bygger på.
  const prev = signals.previousUserMessages ?? [];
  if (prev.length > 0 && isFollowUp(message)) {
    const inherited = prev.slice(-2).map((m) => classifyText(m, {}));
    return maxTier(own, ...inherited);
  }
  return own;
}

const TIER_ORDER: ComplexityTier[] = ['low', 'medium', 'high'];

function maxTier(...tiers: ComplexityTier[]): ComplexityTier {
  return tiers.reduce((a, b) => (TIER_ORDER.indexOf(b) > TIER_ORDER.indexOf(a) ? b : a), 'low');
}

// Ord som pekar bakåt i samtalet.
const FOLLOW_UP_WORDS =
  /\b(det|den|dem|detta|denna|dessa|samma|ovan|ovanstående|istället|i stället|också|även|fortsätt|vidare|igen|ja|japp|ok|okej|kör|gör så)\b/;

/** Kort meddelande, eller ett som syftar tillbaka på samtalet. */
export function isFollowUp(message: string): boolean {
  const text = (message || '').toLowerCase().trim();
  if (!text) return false;
  if (text.length <= 60) return true;
  return text.length <= 200 && FOLLOW_UP_WORDS.test(text);
}

/** Nivån för EN text, utan hänsyn till samtalet före. */
function classifyText(message: string, signals: RouteSignals): ComplexityTier {
  const text = (message || '').toLowerCase();
  const high = countSignals(text, HIGH_SIGNALS);
  const medium = countSignals(text, MEDIUM_SIGNALS);
  const longMsg = text.length > 320;
  const veryLongThread = (signals.historyTurns ?? 0) >= 8;
  // Flera frågor i samma meddelande, eller en uppräkning av delar, är
  // flerstegsarbete även utan något av nyckelorden.
  const questions = (text.match(/\?/g) ?? []).length;
  const listed = (text.match(/(^|\n)\s*(?:[-•*]|\d+[.)])\s+\S/g) ?? []).length;
  const multiPart = questions >= 2 || listed >= 2;

  if (high >= 1 || (medium >= 2 && longMsg) || (multiPart && longMsg)) return 'high';
  if (
    medium >= 1 ||
    longMsg ||
    multiPart ||
    text.length > 160 ||
    signals.hasAgent ||
    veryLongThread ||
    signals.hasAttachments ||
    signals.hasOpenItem
  ) {
    return 'medium';
  }
  return 'low';
}

/**
 * Kedjan en tur byter till när den visar sig kräva många verktygssteg
 * (`runAgentLoop.escalation`). null när turen redan startade på högsta nivån.
 */
export function escalationChain(tier: ComplexityTier): string[] | null {
  if (tier === 'high') return null;
  return modelChainForTier('high');
}

/** Antal verktygsrundor innan en tur på låg/medel nivå byter till den starkaste kedjan. */
export const ESCALATE_AFTER_ITERATIONS = 3;

/**
 * Modell-kedjan för en tier. Startar på rätt nivå men behåller uppåt-fallback
 * vid 429 (kapacitetstak) och en sista small-utväg så chatten aldrig dör bara
 * för att de större modellerna är överbelastade.
 */
export function modelChainForTier(tier: ComplexityTier): string[] {
  const order: ModelTier[] =
    tier === 'high'
      ? ['large', 'medium', 'small']
      : tier === 'medium'
        ? ['medium', 'large', 'small']
        : ['small', 'medium', 'large'];
  // Två nivåer kan peka på samma modell (t.ex. när Medium är avvecklad).
  return [...new Set(order.map((t) => modelForTier(t)))];
}

export interface RouteInput extends RouteSignals {
  /** Senaste användarmeddelandet (det som ska besvaras). */
  message?: string;
  /**
   * Modell som användaren valt uttryckligen i chatten (modellväljaren i
   * komposern). Tom/okänd → automatiskt val efter komplexitet. Den valda
   * modellen blir STARTPUNKT; resten av tier-kedjan behålls som fallback vid
   * kapacitetstak (429) så chatten aldrig dör för att en modell är
   * överbelastad. Varje faktiskt använd modell loggas per turn (art. 13).
   */
  preferredModel?: string;
}

/**
 * Väljer modell-kedjan för en chatt-turn. Bilder → vision-kedja (komplexitet
 * irrelevant, en vision-kapabel modell krävs). Annars: uttryckligt val från
 * användaren först, annars klassa komplexitet → tier-kedja.
 */
export function routeChatModels(input: RouteInput = {}): string[] {
  // Ett avvecklat id (sparat val, gammal flik) byts mot sin ersättare.
  const preferred = resolveModelId(input.preferredModel);
  if (input.hasImages) {
    // En vald vision-kapabel modell respekteras; annars standard-vision-kedjan.
    // (En vald modell UTAN vision avvisas uppströms med tydligt fel, § 9.9 —
    // aldrig tyst fallback.)
    const chain = visionModelChain();
    if (preferred && isAllowedModel(preferred) && modelSupportsVision(preferred)) {
      return [preferred, ...chain.filter((m) => m !== preferred)];
    }
    return chain;
  }
  const tier = classifyComplexity(input.message ?? '', input);
  const chain = modelChainForTier(tier);
  if (!preferred) return chain;
  return [preferred, ...chain.filter((m) => m !== preferred)];
}
