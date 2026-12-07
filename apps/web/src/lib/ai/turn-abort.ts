/**
 * Pågående chatt-turer som går att stoppa (stoppknappen i chatten).
 *
 * Klienten ger varje tur ett slumpat id. Strömningsrouten registrerar turen
 * här och ger loopen en AbortSignal; `/api/chat/stop` avbryter den. Att
 * webbläsaren tappar anslutningen stoppar INTE turen — den körs klart och
 * sparas som förut, så ett nätavbrott kostar inget arbete.
 *
 * Registret lever i processens minne. Hamnar stoppanropet i en annan
 * container än den som kör turen hittas den inte (`stopTurn` ger false);
 * klienten slutar då lyssna, och turen körs klart och sparas.
 *
 * Ingen IO — enhetstestad i turn-abort.test.ts.
 */

interface RunningTurn {
  userId: string;
  controller: AbortController;
  startedAt: number;
}

const turns = new Map<string, RunningTurn>();
const MAX_TURNS = 2000;
const MAX_AGE_MS = 30 * 60 * 1000;

export function isValidTurnId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(value);
}

function prune(now: number) {
  for (const [id, t] of turns) {
    if (now - t.startedAt > MAX_AGE_MS) turns.delete(id);
  }
  // Hårt tak: de äldsta först (Map håller insättningsordning).
  while (turns.size >= MAX_TURNS) {
    const first = turns.keys().next().value;
    if (first === undefined) break;
    turns.delete(first);
  }
}

/** Registrerar en tur och ger dess AbortController. */
export function registerTurn(turnId: string, userId: string, now = Date.now()): AbortController {
  prune(now);
  const controller = new AbortController();
  turns.set(turnId, { userId, controller, startedAt: now });
  return controller;
}

/** Avbryter turen om den finns och tillhör användaren. */
export function stopTurn(turnId: string, userId: string): boolean {
  const t = turns.get(turnId);
  if (!t || t.userId !== userId) return false;
  t.controller.abort();
  return true;
}

export function releaseTurn(turnId: string): void {
  turns.delete(turnId);
}

/** Bara för test. */
export function runningTurnCount(): number {
  return turns.size;
}
