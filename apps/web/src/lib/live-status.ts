/**
 * Statusraden i chatten medan ett svar tas fram — ren och IO-fri
 * (enhetstestad i live-status.test.ts).
 *
 * Tidigare radades varje verktygssteg upp som en växande lista medan turen
 * körde. Nu visas EN rad som byts ut: det verktyg som körs just nu, annars
 * det modellen resonerar om, annars en kort lägesrad. Hela listan finns kvar
 * under det färdiga svaret ("N steg").
 */

export interface LiveStatusStep {
  label: string;
  detail?: string;
  running: boolean;
}

export interface LiveStatusInput {
  steps: LiveStatusStep[];
  /** Modellens resonemang sedan senaste steget (ackumulerat). */
  thought?: string;
  /** Lägesrad från servern ("Sammanfattar tidigare delar av samtalet"). */
  status?: string;
}

export interface LiveStatusLine {
  /** Raden som visas. */
  text: string;
  /** Mindre text efter raden (hur steget körs, "+2 till"). */
  meta?: string;
  /** Vad raden är — styr bara utseendet. */
  kind: 'step' | 'thought' | 'status' | 'idle';
  /** Antal steg som påbörjats i turen (visas som räknare från 2). */
  stepCount: number;
  /** Byts när raden ska tona in som NY rad (nytt steg, ny mening). */
  key: string;
}

export const LIVE_THOUGHT_MAX_CHARS = 160;

/**
 * Sista meningen i resonemanget, städad för en rad: utan markdown-tecken och
 * radbrytningar, och kapad från början så att slutet (det senast skrivna)
 * alltid syns.
 */
export function lastThoughtLine(thought: string, max: number = LIVE_THOUGHT_MAX_CHARS): string {
  const flat = (thought || '')
    .replace(/^\s*(?:[-•]|\d+[.)])\s+/gm, '')
    .replace(/[`*_#>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!flat) return '';
  // Dela vid meningsslut. Den sista biten kan vara en påbörjad mening — den
  // visas medan den växer, så länge den är lång nog att säga något.
  const parts = flat.split(/(?<=[.!?…:])\s+/).filter(Boolean);
  let line = parts[parts.length - 1] ?? flat;
  if (line.length < 12 && parts.length > 1) line = `${parts[parts.length - 2]} ${line}`;
  if (line.length > max) line = `…${line.slice(line.length - max + 1).replace(/^\S*\s/, '')}`;
  return line;
}

/** Väljer vad statusraden visar just nu. */
export function liveStatusLine(input: LiveStatusInput): LiveStatusLine {
  const stepCount = input.steps.length;
  const running = input.steps.filter((s) => s.running);
  if (running.length > 0) {
    const current = running[running.length - 1];
    const others = running.length - 1;
    const meta = [current.detail, others > 0 ? `+${others} till` : ''].filter(Boolean).join(' · ');
    return { text: current.label, meta: meta || undefined, kind: 'step', stepCount, key: `s${stepCount}:${current.label}` };
  }
  const thought = lastThoughtLine(input.thought ?? '');
  if (thought) {
    // En ny mening är en ny rad; en mening som växer är samma rad.
    const sentences = ((input.thought ?? '').match(/[.!?…:]\s/g) ?? []).length;
    return { text: thought, kind: 'thought', stepCount, key: `t${stepCount}:${sentences}` };
  }
  if (input.status) return { text: input.status, kind: 'status', stepCount, key: `u:${input.status}` };
  return {
    text: stepCount > 0 ? 'Går igenom det som kom tillbaka' : 'Tänker',
    kind: 'idle',
    stepCount,
    key: `i${stepCount}`
  };
}
