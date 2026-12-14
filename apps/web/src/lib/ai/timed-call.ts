import 'server-only';
import {
  ABORTED_STATUS,
  MistralError,
  callMistral,
  type CallMistralOptions,
  type MistralMessage,
  type MistralResponse
} from './mistral';
import { shouldTryNextModel } from './loop-guards';

/**
 * Ett modellanrop med EGEN tidsgräns per försök och modellbyte när gränsen nås
 * (CLAUDE.md § 71.7, incident 2026-12-14: förslagen "körde fast").
 *
 * `callMistralWithFallback` väntar upp till den allmänna gränsen (180 s) per
 * modell. För korta, avgränsade anrop som användaren sitter och väntar på är
 * det för länge: två modeller = sex minuter innan ett fel visas. Här avbryts
 * ett försök efter `attemptMs` och nästa modell får ta över; `signal` (klienten
 * har avbrutit) stoppar allt direkt och provar ingen fler modell.
 */
export async function callMistralTimed(
  models: readonly string[],
  messages: MistralMessage[],
  options: CallMistralOptions,
  limits: { attemptMs: number | readonly number[]; signal?: AbortSignal }
): Promise<MistralResponse & { modelUsed: string }> {
  const chain = [...new Set(models)];
  if (chain.length === 0) throw new MistralError('Ingen modell angiven.', 0);
  let last: MistralError = new MistralError('AI-tjänsten svarade inte.', 504);
  for (let i = 0; i < chain.length; i++) {
    const model = chain[i];
    // En lista ger varje modell i kedjan sin egen gräns (den sista gäller resten).
    const attemptMs =
      typeof limits.attemptMs === 'number' ? limits.attemptMs : (limits.attemptMs[Math.min(i, limits.attemptMs.length - 1)] ?? 60_000);
    if (limits.signal?.aborted) throw new MistralError('Avbrutet.', ABORTED_STATUS);
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, attemptMs);
    const onAbort = () => controller.abort();
    limits.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await callMistral(model, messages, { ...options, signal: controller.signal });
      return { ...res, modelUsed: model };
    } catch (err) {
      if (limits.signal?.aborted) throw new MistralError('Avbrutet.', ABORTED_STATUS);
      const status = err instanceof MistralError ? err.status : -1;
      if (timedOut) {
        last = new MistralError('AI-tjänsten svarade inte i tid.', 504);
      } else if (err instanceof MistralError && shouldTryNextModel(status)) {
        last = err;
      } else {
        throw err;
      }
      console.warn('[mistral] timed call: next model', { from: model, status: timedOut ? 504 : status });
    } finally {
      clearTimeout(timer);
      limits.signal?.removeEventListener('abort', onAbort);
    }
  }
  throw last;
}
