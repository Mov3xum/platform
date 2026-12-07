/**
 * Hur mycket modellen ska resonera innan den svarar (`reasoning_effort`).
 * Ren modul utan IO — enhetstestad i reasoning-effort.test.ts.
 *
 * Varför den finns (incident 2026-12): Mistral Large 4 resonerar på HÖGSTA
 * nivå när parametern utelämnas. Resonemanget räknas som svarstokens och tar
 * tid — ett analyssteg som bara ska fylla i ett JSON-objekt blev flera gånger
 * långsammare och nådde taket för antal tokens. Källa: docs.mistral.ai
 * (Reasoning), läst via sökning 2026-12-07; dokumentationen nås inte från
 * byggmiljön, så varje anrop har en reserv: avvisar leverantören parametern
 * (400/422) görs anropet om utan den.
 *
 * Nivåer per modell enligt samma källa: Large 4 tar low/medium/high (inte
 * none), Small 4 tar none/high. Övriga modeller får nivån som den är.
 */

export type ReasoningEffort = 'low' | 'medium' | 'high';

export const REASONING_EFFORTS: readonly ReasoningEffort[] = ['low', 'medium', 'high'];

export function parseReasoningEffort(value: unknown): ReasoningEffort | null {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (REASONING_EFFORTS as readonly string[]).includes(v) ? (v as ReasoningEffort) : null;
}

/** Värdet som skickas till leverantören för en given modell. */
export function reasoningEffortParam(model: string, effort: ReasoningEffort): string {
  if (/small/i.test(model)) return effort === 'low' ? 'none' : 'high';
  return effort;
}

/** Ett avvisat anrop (inte kapacitet/utfall) där parametern kan vara orsaken. */
export function shouldRetryWithoutReasoning(status: number): boolean {
  return status === 400 || status === 422;
}
