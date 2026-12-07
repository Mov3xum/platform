import { parseModelJson } from '@platform/shared';

// ─────────────────────────────────────────────────────────────────────────────
// Ett AI-steg som ska ge ETT JSON-objekt (Impact Navigator § 56, Export Lab
// § 58). Ren orkestrering med injicerat modellanrop — enhetstestad i
// analysis-step.test.ts; impact-analysis.ts och export-analysis.ts är tunna
// omslag.
//
// Varför den finns (incident 2026-12): stegen gav upp vid första svar som inte
// gick att läsa. Ett långt svar som nådde modellens tak för antal tokens blev
// avklippt JSON → "AI-tjänsten returnerade inget användbart analysresultat",
// varje gång, för samma underlag. Nu:
//   1. Svaret strömmas, så texten som hunnit komma finns kvar även om
//      tidsgränsen nås.
//   2. Ett avklippt svar lagas (parseModelJson) och sparas som reserv.
//   3. Steget försöker igen (högst två gånger, inom samma tidsgräns) med en
//      uppmaning om kortare svar, varannan gång med reservmodellen först.
//   4. Går inget försök hela vägen används reserven, märkt `partial`.
//   5. Orsaken (avslutsorsak, antal tecken, antal försök) följer med som
//      `diagnostic` — aldrig innehåll.
// ─────────────────────────────────────────────────────────────────────────────

export type AnalysisFailureKind = 'configuration' | 'invalid_output' | 'unavailable' | 'empty_output' | 'timeout';

export interface AnalysisUsage {
  tokensIn: number;
  tokensOut: number;
}

export interface AnalysisOutcome<T> {
  result: T | null;
  raw: unknown;
  model: string;
  promptVersion: string;
  usage: AnalysisUsage;
  latencyMs: number;
  error?: string;
  errorKind?: AnalysisFailureKind;
  /** Svaret var avklippt och har lagats — fält i slutet kan saknas. */
  partial?: boolean;
  /** PII-fri förklaring till utfallet (avslutsorsak, längd, försök). */
  diagnostic?: string;
}

export interface AnalysisModelResponse {
  text: string;
  finishReason: string;
  modelUsed: string;
  usage: { prompt_tokens: number; completion_tokens: number };
}

export interface AnalysisChatMessage {
  role: 'system' | 'user';
  content: string;
}

export interface AnalysisStepSpec<T> {
  /** Händelsenamn i den strukturerade loggen, t.ex. `movexum.impact_ai_step`. */
  event: string;
  /** Loggprefix, t.ex. `impact-analysis`. */
  tag: string;
  step: string;
  models: string[];
  system: string;
  user: string;
  temperature: number;
  maxTokens: number;
  /** Tidsgräns för HELA steget, alla försök inräknade. */
  timeoutMs: number;
  /** Omförsök vid kapacitet/utfall hos leverantören. */
  maxRetries: number;
  promptVersion: string;
  messages: Record<AnalysisFailureKind, string>;
  normalize: (raw: unknown) => T;
  /** Bär resultatet det steget behöver? `partial` = svaret var avklippt. */
  usable: (result: T, partial: boolean) => boolean;
  call: (
    models: string[],
    messages: AnalysisChatMessage[],
    options: { temperature: number; maxTokens: number; onText: (delta: string) => void }
  ) => Promise<AnalysisModelResponse>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Högst så här många nya försök när svaret inte gick att använda. */
export const ANALYSIS_MAX_OUTPUT_RETRIES = 2;
/** Ett nytt försök startas bara om minst så här lång tid återstår. */
export const ANALYSIS_MIN_RETRY_WINDOW_MS = 45_000;

export const ANALYSIS_RETRY_HINT =
  'Ditt förra svar gick inte att läsa: det var avklippt eller inte ett komplett JSON-objekt. ' +
  'Svara igen med exakt ETT komplett JSON-objekt enligt OUTPUTFORMAT. ' +
  'Skriv kortare den här gången: högst två meningar per textfält, högst fem poster per lista och högst ett belägg per område, så att hela svaret ryms.';

const RETRYABLE = new Set([0, 408, 429, 500, 502, 503, 504]);

class StepTimeout extends Error {}

function statusOf(err: unknown): number {
  const s = (err as { status?: unknown } | null)?.status;
  return typeof s === 'number' ? s : -1;
}

interface Candidate<T> {
  result: T;
  raw: unknown;
  model: string;
  chars: number;
}

export async function runAnalysisStep<T>(spec: AnalysisStepSpec<T>): Promise<AnalysisOutcome<T>> {
  const now = spec.now ?? Date.now;
  const sleep = spec.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const startedAt = now();
  const deadline = startedAt + spec.timeoutMs;
  const usage: AnalysisUsage = { tokensIn: 0, tokensOut: 0 };
  let transportRetries = 0;
  let outputRetries = 0;
  const reserve: { best: Candidate<T> | null } = { best: null };
  let lastKind: AnalysisFailureKind = 'empty_output';
  let lastRaw: unknown = null;
  let lastModel = spec.models[0] ?? '';
  const notes: string[] = [];

  const finish = (o: Partial<AnalysisOutcome<T>> & { result: T | null; raw: unknown; model: string }): AnalysisOutcome<T> => {
    const latencyMs = now() - startedAt;
    const diagnostic = notes.join(' | ') || undefined;
    console.info(
      JSON.stringify({
        event: spec.event,
        step: spec.step,
        model: o.model,
        latencyMs,
        retryCount: transportRetries,
        outputRetries,
        ...usage,
        success: o.result !== null,
        ...(o.partial ? { partial: true } : {}),
        ...(o.errorKind ? { errorKind: o.errorKind } : {}),
        ...(diagnostic ? { diagnostic } : {})
      })
    );
    return { promptVersion: spec.promptVersion, usage, latencyMs, diagnostic, ...o };
  };
  const fail = (kind: AnalysisFailureKind): AnalysisOutcome<T> =>
    finish({ result: null, raw: lastRaw, model: lastModel, error: spec.messages[kind], errorKind: kind });
  const acceptPartial = (c: Candidate<T>): AnalysisOutcome<T> => finish({ result: c.result, raw: c.raw, model: c.model, partial: true });

  /** Tolka en svarstext; returnerar ett komplett resultat eller sparar en reserv. */
  const consider = (text: string, finishReason: string, model: string): T | null => {
    const parsed = parseModelJson(text);
    const cut = finishReason === 'length' || finishReason === 'timeout' || (parsed !== null && !parsed.complete);
    notes.push(`försök ${outputRetries + 1}: ${model}, avslut=${finishReason || 'okänt'}, ${text.length} tecken${parsed ? (parsed.complete ? '' : ', avklippt JSON lagad') : ', ingen JSON'}`);
    if (!parsed) {
      lastKind = 'empty_output';
      return null;
    }
    lastRaw = parsed.value;
    let result: T;
    try {
      result = spec.normalize(parsed.value);
    } catch (err) {
      console.warn(`[${spec.tag}] normalize failed`, { step: spec.step, model, kind: err instanceof Error ? err.name : 'error' });
      lastKind = 'invalid_output';
      return null;
    }
    if (!spec.usable(result, cut)) {
      lastKind = 'invalid_output';
      return null;
    }
    if (!cut) return result;
    if (!reserve.best || text.length > reserve.best.chars) reserve.best = { result, raw: parsed.value, model, chars: text.length };
    lastKind = 'invalid_output';
    return null;
  };

  for (;;) {
    const remaining = deadline - now();
    if (remaining <= 0) break;
    const retrying = outputRetries > 0;
    // Varannan gång reservmodellen först — ett svar som en modell klipper av
    // kan en annan få plats med.
    const models = outputRetries % 2 === 1 && spec.models.length > 1 ? [...spec.models.slice(1), spec.models[0]] : spec.models;
    const messages: AnalysisChatMessage[] = [
      { role: 'system', content: spec.system },
      { role: 'user', content: spec.user },
      ...(retrying ? [{ role: 'user' as const, content: ANALYSIS_RETRY_HINT }] : [])
    ];
    let streamed = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const res = await Promise.race([
        spec.call(models, messages, {
          temperature: spec.temperature,
          maxTokens: spec.maxTokens,
          onText: (d) => {
            streamed += d;
          }
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new StepTimeout()), remaining);
        })
      ]);
      clearTimeout(timer);
      usage.tokensIn += res.usage.prompt_tokens;
      usage.tokensOut += res.usage.completion_tokens;
      lastModel = res.modelUsed;
      const result = consider(res.text || streamed, res.finishReason, res.modelUsed);
      if (result !== null) return finish({ result, raw: lastRaw, model: res.modelUsed });
      console.warn(`[${spec.tag}] unusable model answer`, { step: spec.step, model: res.modelUsed, finish: res.finishReason, chars: (res.text || streamed).length, attempt: outputRetries + 1 });
    } catch (err) {
      clearTimeout(timer);
      if (err instanceof StepTimeout) {
        console.warn(`[${spec.tag}] timeout`, { step: spec.step, timeoutMs: spec.timeoutMs, streamedChars: streamed.length });
        // Det som hann strömmas kan vara nästan hela svaret.
        if (streamed) consider(streamed, 'timeout', models[0]);
        if (reserve.best) return acceptPartial(reserve.best);
        return fail('timeout');
      }
      const status = statusOf(err);
      if (status === 0 && /saknas/i.test(String((err as Error)?.message ?? ''))) {
        console.warn(`[${spec.tag}] not configured`, { step: spec.step });
        return fail('configuration');
      }
      if (RETRYABLE.has(status) && transportRetries < spec.maxRetries && deadline - now() > 1_000) {
        transportRetries += 1;
        console.warn(`[${spec.tag}] retrying`, { step: spec.step, status, retryCount: transportRetries });
        await sleep(500 * transportRetries);
        continue;
      }
      console.warn(`[${spec.tag}] failed`, { step: spec.step, status, retryCount: transportRetries });
      notes.push(`leverantörsfel: status ${status}`);
      if (reserve.best) return acceptPartial(reserve.best);
      return fail('unavailable');
    }
    if (outputRetries >= ANALYSIS_MAX_OUTPUT_RETRIES) break;
    if (deadline - now() < ANALYSIS_MIN_RETRY_WINDOW_MS) {
      notes.push('inget nytt försök: för lite tid kvar');
      break;
    }
    outputRetries += 1;
  }

  if (reserve.best) return acceptPartial(reserve.best);
  return fail(lastKind);
}

/** Mockläge: deterministiskt svar genom SAMMA normalisering som ett modellsvar. */
export function runMockAnalysisStep<T>(
  spec: Pick<AnalysisStepSpec<T>, 'event' | 'tag' | 'step' | 'promptVersion' | 'messages' | 'normalize'>,
  model: string,
  raw: unknown
): AnalysisOutcome<T> {
  const usage = { tokensIn: 0, tokensOut: 0 };
  try {
    const result = spec.normalize(raw);
    console.info(JSON.stringify({ event: spec.event, step: spec.step, model, latencyMs: 0, retryCount: 0, ...usage, success: true }));
    return { result, raw, model, promptVersion: spec.promptVersion, usage, latencyMs: 0 };
  } catch (err) {
    console.warn(`[${spec.tag}] mock normalize failed`, { step: spec.step, kind: err instanceof Error ? err.name : 'error' });
    return { result: null, raw, model, promptVersion: spec.promptVersion, usage, latencyMs: 0, error: spec.messages.invalid_output, errorKind: 'invalid_output' };
  }
}
