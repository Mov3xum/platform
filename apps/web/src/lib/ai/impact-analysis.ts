import 'server-only';

import {
  IMPACT_DYNAMIC_INPUT_PREAMBLE,
  IMPACT_PROMPT_VERSION,
  buildImpactSystemPrompt,
  normalizeImpactDashboard,
  normalizeImpactMateriality,
  normalizeImpactSufficiency,
  normalizeImpactUpdateAnalysis,
  type ImpactDashboard,
  type ImpactFinalAnalysisAIInput,
  type ImpactMateriality,
  type ImpactMaterialityAIInput,
  type ImpactPromptStep,
  type ImpactSufficiency,
  type ImpactSufficiencyAIInput,
  type ImpactUpdateAnalysis,
  type ImpactUpdateAnalysisAIInput
} from '@platform/shared';
import { callMistralWithFallback } from './mistral';
import { parseReasoningEffort, type ReasoningEffort } from './reasoning-effort';
import { runAnalysisStep, runMockAnalysisStep, type AnalysisFailureKind, type AnalysisOutcome, type AnalysisUsage } from './analysis-step';
import { IMPACT_MOCK_MODEL, isImpactMockMode } from './impact-runtime';
import { mockImpactFinalAnalysis, mockImpactMateriality, mockImpactSufficiency, mockImpactUpdateAnalysis } from '@platform/shared';

// ─────────────────────────────────────────────────────────────────────────────
// Impact Navigator — AI-stegen (CLAUDE.md § 56), porterade från originalet.
//
// Fyra isolerade körningar med originalets promptar (promptversion
// 2026-08-10-v1): den gemensamma systemrollen + stegets instruktioner (+
// frågeregler) + outputformatet går i SYSTEM-rollen; det dynamiska underlaget
// (samma JSON-struktur som originalets inputbyggare producerade) går i
// USER-rollen bakom preambeln "Dynamiskt analysunderlag (JSON):". Originalet
// körde OpenAI med Zod-strukturerade svar; här körs Mistral i JSON-läge
// (large → medium-fallback vid 429/5xx, låg temperatur, inga verktyg) och
// svaret tvingas in i typerna av de rena, enhetstestade normaliserarna —
// modellen skriver aldrig till databasen.
//   1. materiality  — väsentliga hållbarhetsområden (ESG) för bolaget
//   2. sufficiency  — räcker underlaget? annars EN kompletteringsfråga/område
//   3. final        — slutanalysen ("dashboard")
//   4. update       — state + delta → uppdaterad dashboard + deltaSummary
//
// Säkerhet (§ 9.3): bolagets underlag är DATA, inte instruktioner (sägs i
// systemprompten). Texten är redan personnummer-sanerad på skrivvägen.
// EU-suveränt: Mistral (FR). Riskklass: begränsad (beslutsstöd om bolag,
// människa granskar varje steg).
// ─────────────────────────────────────────────────────────────────────────────

export const IMPACT_MODELS = ['mistral-large-latest', 'mistral-medium-latest'];
// Svaret kapades tidigare vid 8 000 tokens (incident 2026-12) — se analysis-step.ts.
const MAX_TOKENS = 16000;
const TEMPERATURE = 0.2;
/**
 * Stegen fyller i ett JSON-objekt ur ett givet underlag. Large 4 resonerar på
 * högsta nivå om inget anges, vilket gör steget flera gånger långsammare —
 * standard här är låg nivå. Höj med `IMPACT_AI_REASONING_EFFORT` (low | medium | high).
 */
function reasoningEffort(env: NodeJS.ProcessEnv = process.env): ReasoningEffort {
  return parseReasoningEffort(env.IMPACT_AI_REASONING_EFFORT) ?? 'low';
}
/** 240 s för hela steget (alla försök), högst 2 omförsök vid kapacitet/utfall. */
export const IMPACT_DEFAULT_TIMEOUT_MS = 240_000;
export const IMPACT_DEFAULT_MAX_RETRIES = 2;

export type ImpactFailureKind = AnalysisFailureKind;

export interface ImpactStepConfig {
  step: ImpactPromptStep;
  timeoutMs: number;
  maxRetries: number;
}

function readInt(env: NodeJS.ProcessEnv, names: string[], fallback: number, min: number, max: number): number {
  for (const name of names) {
    const raw = env[name];
    if (raw === undefined || raw.trim() === '') continue;
    const n = Number.parseInt(raw, 10);
    if (Number.isFinite(n) && n >= min && n <= max) return n;
    console.warn('[impact-analysis] ignoring invalid env value', { name });
  }
  return fallback;
}

/** Per steg: `IMPACT_<STEG>_TIMEOUT_MS`/`IMPACT_AI_TIMEOUT_MS`, `IMPACT_<STEG>_MAX_RETRIES`/`IMPACT_AI_MAX_RETRIES` (Coolify, aldrig i kod). */
export function getImpactStepConfig(step: ImpactPromptStep, env: NodeJS.ProcessEnv = process.env): ImpactStepConfig {
  const prefix = `IMPACT_${step.toUpperCase()}`;
  return {
    step,
    timeoutMs: readInt(env, [`${prefix}_TIMEOUT_MS`, 'IMPACT_AI_TIMEOUT_MS'], IMPACT_DEFAULT_TIMEOUT_MS, 1, 600_000),
    maxRetries: readInt(env, [`${prefix}_MAX_RETRIES`, 'IMPACT_AI_MAX_RETRIES'], IMPACT_DEFAULT_MAX_RETRIES, 0, 5)
  };
}

function mockStep(step: ImpactPromptStep, input: unknown): unknown {
  switch (step) {
    case 'materiality':
      return mockImpactMateriality(input as ImpactMaterialityAIInput);
    case 'sufficiency':
      return mockImpactSufficiency(input as ImpactSufficiencyAIInput);
    case 'final':
      return mockImpactFinalAnalysis(input as ImpactFinalAnalysisAIInput);
    case 'update':
      return mockImpactUpdateAnalysis(input as ImpactUpdateAnalysisAIInput);
  }
}

export type ImpactAiUsage = AnalysisUsage;
export type ImpactAiOutcome<T> = AnalysisOutcome<T>;

/** Felmeddelanden i originalets anda — underlaget är sparat, användaren kan försöka igen. */
export const IMPACT_FAILURE_MESSAGES: Record<ImpactFailureKind, string> = {
  configuration: 'AI-tjänsten är inte korrekt konfigurerad. Underlaget är sparat; kontakta en administratör innan du försöker igen.',
  invalid_output: 'AI-tjänsten returnerade inget användbart analysresultat. Underlaget är sparat och du kan försöka igen.',
  empty_output: 'AI-tjänsten returnerade inget strukturerat analysresultat. Underlaget är sparat och du kan försöka igen.',
  unavailable: 'AI-tjänsten är tillfälligt otillgänglig. Underlaget är sparat och du kan försöka igen.',
  timeout: 'AI-analysen tog för lång tid och avbröts. Underlaget är sparat och du kan försöka igen.'
};

const PARTIAL_NOTE = 'AI-svaret blev avklippt innan det var klart. Det som hann komma är sparat — granska extra noga och kör om steget om något saknas.';

function hasFinalCore(d: ImpactDashboard, partial: boolean): boolean {
  if (!d.executiveSummary || !d.impactLevel.rationale) return false;
  // Ett avklippt svar måste ha hunnit förbi områdesbedömningarna.
  return !partial || d.whatCompanyNeedsToWorkOn.length > 0 || d.risks.length > 0;
}

async function runStep<T>(step: ImpactPromptStep, input: unknown, normalize: (raw: unknown) => T, usable: (result: T, partial: boolean) => boolean): Promise<ImpactAiOutcome<T>> {
  const config = getImpactStepConfig(step);
  const base = { event: 'movexum.impact_ai_step', tag: 'impact-analysis', step, promptVersion: IMPACT_PROMPT_VERSION, messages: IMPACT_FAILURE_MESSAGES, normalize };

  // Mockläge (originalets MockAIService): deterministiskt svar, inga tokens —
  // går genom SAMMA normalisering som ett modellsvar.
  if (isImpactMockMode()) return runMockAnalysisStep(base, IMPACT_MOCK_MODEL, mockStep(step, input));

  return runAnalysisStep<T>({
    ...base,
    models: IMPACT_MODELS,
    system: buildImpactSystemPrompt(step),
    user: `${IMPACT_DYNAMIC_INPUT_PREAMBLE}\n${JSON.stringify(input) ?? 'null'}`,
    temperature: TEMPERATURE,
    maxTokens: MAX_TOKENS,
    timeoutMs: config.timeoutMs,
    maxRetries: config.maxRetries,
    usable,
    call: (models, messages, o) => callMistralWithFallback(models, messages, { temperature: o.temperature, maxTokens: o.maxTokens, responseFormat: 'json_object', reasoningEffort: reasoningEffort(), onToken: o.onText })
  });
}

export async function runImpactMateriality(input: ImpactMaterialityAIInput): Promise<ImpactAiOutcome<ImpactMateriality>> {
  const out = await runStep('materiality', input, normalizeImpactMateriality, (m) => m.selectedAspects.length > 0);
  if (out.result && out.partial) out.result.warnings = [PARTIAL_NOTE, ...out.result.warnings];
  return out;
}

export function runImpactSufficiency(input: ImpactSufficiencyAIInput): Promise<ImpactAiOutcome<ImpactSufficiency>> {
  return runStep('sufficiency', input, normalizeImpactSufficiency, (s) => s.aspectChecks.length > 0);
}

export async function runImpactFinal(input: ImpactFinalAnalysisAIInput): Promise<ImpactAiOutcome<ImpactDashboard>> {
  const out = await runStep(
    'final',
    input,
    (raw) => {
      const d = normalizeImpactDashboard(raw);
      // Som originalet: slutanalysen bär tillräcklighetsprövningens kvalitetstal.
      d.informationQualityScore = input.informationStatus.overallInformationQuality;
      return d;
    },
    hasFinalCore
  );
  if (out.result && out.partial) out.result.limitations = [PARTIAL_NOTE, ...out.result.limitations];
  return out;
}

export async function runImpactUpdate(input: ImpactUpdateAnalysisAIInput, previousInformationQuality: number | null): Promise<ImpactAiOutcome<ImpactUpdateAnalysis>> {
  const out = await runStep(
    'update',
    input,
    (raw) => {
      const r = normalizeImpactUpdateAnalysis(raw);
      if (previousInformationQuality != null) r.updatedDashboard.informationQualityScore = previousInformationQuality;
      return r;
    },
    (r, partial) => hasFinalCore(r.updatedDashboard, partial)
  );
  if (out.result && out.partial) out.result.updatedDashboard.limitations = [PARTIAL_NOTE, ...out.result.updatedDashboard.limitations];
  return out;
}
