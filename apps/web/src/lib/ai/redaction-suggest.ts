import 'server-only';

import {
  dedupeRedactionFindings,
  parseModelJson,
  personnummerFindings,
  redactionAiDisabledByEnv,
  scrubPersonnummer,
  validateRedactionAiFindings,
  type RedactionAiFinding,
  type RedactionAiLine
} from '@platform/shared';
import { ABORTED_STATUS, MistralError } from './mistral';
import { callMistralTimed } from './timed-call';
import { ensureModelCatalog } from './model-catalog.server';
import { modelForTier } from './models';
import { buildRedactionAiSystemPrompt, buildRedactionAiUserPrompt } from '@/lib/redaction/suggest-prompt';

// ─────────────────────────────────────────────────────────────────────────────
// AI-förslag på maskningar i ett anbud (CLAUDE.md § 71.7).
//
// En isolerad Mistral-körning (EU; large → small när den stora inte svarar inom
// 55 s eller är överbelastad, temp 0, JSON-läge, inga verktyg) får en omgång av handlingens text, rad för rad,
// och pekar ut rad + ordagrant citat. Svaret kontrolleras av
// `validateRedactionAiFindings`: bara citat som faktiskt står på en skickad
// rad blir förslag. Modellen skriver aldrig till databasen och beslutar
// ingenting — förslagen granskas av en människa (art. 14). Handläggarens
// instruktioner för ärendet (§ 71.11) står i systemprompten och styr VAD som
// föreslås, aldrig formen eller kontrollen.
//
// Dataskydd: texten skickas transient och sparas inte här; personnummer
// skrivs över INNAN något skickas och blir i stället förslag från
// plattformens egen mönsterregel. Loggen bär antal och status — aldrig text.
// Riskklass: begränsad.
// ─────────────────────────────────────────────────────────────────────────────

const MAX_TOKENS = 4000;

export interface RedactionSuggestOutcome {
  findings: RedactionAiFinding[];
  /** Förslag från modellen som inte stod på raden och därför släpptes. */
  rejected: number;
  /** Svaret nådde taket och kan sakna förslag i slutet — dela omgången och försök igen. */
  truncated: boolean;
  model: string;
  usage: { tokensIn: number; tokensOut: number };
  error?: { status: number; message: string };
}

/** Är AI-förslagen påslagna i den här miljön? (Nyckel finns och MOVEXUM_REDACTION_AI stänger inte av.) */
export function isRedactionAiEnabled(): boolean {
  if (redactionAiDisabledByEnv(process.env['MOVEXUM_REDACTION_AI'])) return false;
  return Boolean(process.env['MISTRAL_API_KEY']?.trim());
}

/**
 * Så länge får varje modell på sig innan nästa tar över (§ 71.7): den stora
 * 55 s, den lilla 35 s. En omgång svarar alltså — med förslag eller ett fel —
 * inom en och en halv minut.
 */
const ATTEMPT_MS = [55_000, 35_000] as const;

export async function suggestRedactionFindings(
  lines: readonly RedactionAiLine[],
  opts: { claimsText?: string; instructions?: string; signal?: AbortSignal } = {}
): Promise<RedactionSuggestOutcome> {
  // Plattformens egen regel körs alltid — även om modellen inte svarar.
  const pattern = personnummerFindings(lines);
  await ensureModelCatalog();
  // Stor modell först; svarar den inte i tid tar den lilla över (snabbare, enklare).
  const models = [...new Set([modelForTier('large'), modelForTier('small')])];
  try {
    const res = await callMistralTimed(
      models,
      [
        { role: 'system', content: buildRedactionAiSystemPrompt(opts.instructions) },
        { role: 'user', content: buildRedactionAiUserPrompt(lines, opts.claimsText) }
      ],
      { temperature: 0, maxTokens: MAX_TOKENS, responseFormat: 'json_object', reasoningEffort: 'low' },
      { attemptMs: ATTEMPT_MS, signal: opts.signal }
    );
    const usage = { tokensIn: res.usage.prompt_tokens ?? 0, tokensOut: res.usage.completion_tokens ?? 0 };
    const parsed = parseModelJson(res.text);
    if (!parsed) {
      return {
        findings: pattern,
        rejected: 0,
        truncated: res.finishReason === 'length',
        model: res.modelUsed,
        usage,
        error: { status: 502, message: 'AI-tjänsten gav ett svar som inte gick att läsa. Försök igen.' }
      };
    }
    // Modellen såg texten med personnummer överskrivna; lägena i raden är desamma.
    const { findings, rejected } = validateRedactionAiFindings(parsed.value, lines.map(scrubbedLine));
    return {
      findings: dedupeRedactionFindings([...pattern, ...findings]),
      rejected,
      truncated: res.finishReason === 'length' || parsed.complete === false,
      model: res.modelUsed,
      usage
    };
  } catch (err) {
    const status = err instanceof MistralError ? err.status : -1;
    console.error('[redaction-ai] call failed', { status, lines: lines.length });
    const message =
      status === 0
        ? 'AI-tjänsten är inte konfigurerad (MISTRAL_API_KEY saknas på web-appen).'
        : status === 429
          ? 'AI-tjänsten är överbelastad just nu. Vänta en stund och försök igen.'
          : status === 504
            ? 'AI-tjänsten svarade inte i tid. Försök igen.'
            : 'AI-tjänsten kunde inte nås. Försök igen.';
    return {
      findings: pattern,
      rejected: 0,
      truncated: false,
      model: models[0],
      usage: { tokensIn: 0, tokensOut: 0 },
      error: { status: status === 429 ? 429 : status === 0 ? 503 : status === 504 ? 504 : status === ABORTED_STATUS ? 499 : 502, message }
    };
  }
}


function scrubbedLine(line: RedactionAiLine): RedactionAiLine {
  return { ...line, text: scrubPersonnummer(line.text) };
}
