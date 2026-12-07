import 'server-only';

import {
  EXPORT_DYNAMIC_INPUT_PREAMBLE,
  EXPORT_PROMPT_VERSION,
  buildExportSystemPrompt,
  mockExportPlan,
  mockExportProfile,
  mockExportSufficiency,
  mockExportUpdate,
  normalizeExportPlan,
  normalizeExportProfile,
  normalizeExportSufficiency,
  normalizeExportUpdateAnalysis,
  type ExportPlan,
  type ExportPlanAIInput,
  type ExportProfile,
  type ExportProfileAIInput,
  type ExportStep,
  type ExportSufficiency,
  type ExportSufficiencyAIInput,
  type ExportUpdateAIInput,
  type ExportUpdateAnalysis
} from '@platform/shared';
import { callMistralWithFallback } from './mistral';
import { parseReasoningEffort, type ReasoningEffort } from './reasoning-effort';
import { runAnalysisStep, runMockAnalysisStep, type AnalysisFailureKind, type AnalysisOutcome, type AnalysisUsage } from './analysis-step';
import { EXPORT_MOCK_MODEL, isExportMockMode } from './export-runtime';

// ─────────────────────────────────────────────────────────────────────────────
// Export Lab — AI-stegen (CLAUDE.md § 58). Fyra isolerade Mistral-körningar
// (large → medium vid 429/5xx, låg temperatur, inga verktyg, JSON-läge) med
// systemprompten ur export-lab-prompts.ts och det dynamiska underlaget i
// USER-rollen. Svaret tvingas in i typerna av de rena, enhetstestade
// normaliserarna — modellen skriver aldrig till databasen.
//   1. profile     — exportprofil, väg, mognad, marknadsurval (CAGE), regelverk
//   2. sufficiency — räcker underlaget? annars EN fråga per marknad/dimension
//   3. plan        — exportplanen
//   4. update      — state + delta → uppdaterad plan + deltaSummary
// Säkerhet (§ 9.3): bolagets underlag är DATA, inte instruktioner. Texten är
// personnummer-sanerad på skrivvägen. EU-suveränt: Mistral (FR). Riskklass:
// begränsad (beslutsstöd om bolag, människa granskar varje steg).
// ─────────────────────────────────────────────────────────────────────────────

export const EXPORT_MODELS = ['mistral-large-latest', 'mistral-medium-latest'];
const MAX_TOKENS = 16000;
const TEMPERATURE = 0.2;
/**
 * Stegen fyller i ett JSON-objekt ur ett givet underlag. Large 4 resonerar på
 * högsta nivå om inget anges, vilket gör steget flera gånger långsammare —
 * standard här är låg nivå. Höj med `EXPORT_LAB_AI_REASONING_EFFORT` (low | medium | high).
 */
function reasoningEffort(env: NodeJS.ProcessEnv = process.env): ReasoningEffort {
  return parseReasoningEffort(env.EXPORT_LAB_AI_REASONING_EFFORT) ?? 'low';
}
export const EXPORT_DEFAULT_TIMEOUT_MS = 240_000;
export const EXPORT_DEFAULT_MAX_RETRIES = 2;

export type ExportFailureKind = AnalysisFailureKind;

export interface ExportStepConfig {
  step: ExportStep;
  timeoutMs: number;
  maxRetries: number;
}

function readInt(env: NodeJS.ProcessEnv, names: string[], fallback: number, min: number, max: number): number {
  for (const name of names) {
    const raw = env[name];
    if (raw === undefined || raw.trim() === '') continue;
    const n = Number.parseInt(raw, 10);
    if (Number.isFinite(n) && n >= min && n <= max) return n;
    console.warn('[export-analysis] ignoring invalid env value', { name });
  }
  return fallback;
}

/** Per steg: `EXPORT_LAB_<STEG>_TIMEOUT_MS`/`EXPORT_LAB_AI_TIMEOUT_MS`, `EXPORT_LAB_<STEG>_MAX_RETRIES`/`EXPORT_LAB_AI_MAX_RETRIES`. */
export function getExportStepConfig(step: ExportStep, env: NodeJS.ProcessEnv = process.env): ExportStepConfig {
  const prefix = `EXPORT_LAB_${step.toUpperCase()}`;
  return {
    step,
    timeoutMs: readInt(env, [`${prefix}_TIMEOUT_MS`, 'EXPORT_LAB_AI_TIMEOUT_MS'], EXPORT_DEFAULT_TIMEOUT_MS, 1, 600_000),
    maxRetries: readInt(env, [`${prefix}_MAX_RETRIES`, 'EXPORT_LAB_AI_MAX_RETRIES'], EXPORT_DEFAULT_MAX_RETRIES, 0, 5)
  };
}

function mockStep(step: ExportStep, input: unknown): unknown {
  switch (step) {
    case 'profile':
      return mockExportProfile(input as ExportProfileAIInput);
    case 'sufficiency':
      return mockExportSufficiency(input as ExportSufficiencyAIInput);
    case 'plan':
      return mockExportPlan(input as ExportPlanAIInput);
    case 'update':
      return mockExportUpdate(input as ExportUpdateAIInput);
  }
}

export type ExportAiUsage = AnalysisUsage;
export type ExportAiOutcome<T> = AnalysisOutcome<T>;

export const EXPORT_FAILURE_MESSAGES: Record<ExportFailureKind, string> = {
  configuration: 'AI-tjänsten är inte korrekt konfigurerad. Underlaget är sparat; kontakta en administratör innan du försöker igen.',
  invalid_output: 'AI-tjänsten returnerade inget användbart analysresultat. Underlaget är sparat och du kan försöka igen.',
  empty_output: 'AI-tjänsten returnerade inget strukturerat analysresultat. Underlaget är sparat och du kan försöka igen.',
  unavailable: 'AI-tjänsten är tillfälligt otillgänglig. Underlaget är sparat och du kan försöka igen.',
  timeout: 'AI-analysen tog för lång tid och avbröts. Underlaget är sparat och du kan försöka igen.'
};

const PARTIAL_NOTE = 'AI-svaret blev avklippt innan det var klart. Det som hann komma är sparat — granska extra noga och kör om steget om något saknas.';

function hasPlanCore(p: ExportPlan, partial: boolean): boolean {
  if (!p.executiveSummary || p.marketPlans.length === 0) return false;
  // Ett avklippt svar måste ha hunnit till själva exportplanen.
  return !partial || p.firstExportPlan.phases.length > 0;
}

async function runStep<T>(step: ExportStep, input: unknown, normalize: (raw: unknown) => T, usable: (result: T, partial: boolean) => boolean): Promise<ExportAiOutcome<T>> {
  const config = getExportStepConfig(step);
  const base = { event: 'movexum.export_ai_step', tag: 'export-analysis', step, promptVersion: EXPORT_PROMPT_VERSION, messages: EXPORT_FAILURE_MESSAGES, normalize };
  if (isExportMockMode()) return runMockAnalysisStep(base, EXPORT_MOCK_MODEL, mockStep(step, input));
  return runAnalysisStep<T>({
    ...base,
    models: EXPORT_MODELS,
    system: buildExportSystemPrompt(step),
    user: `${EXPORT_DYNAMIC_INPUT_PREAMBLE}\n${JSON.stringify(input) ?? 'null'}`,
    temperature: TEMPERATURE,
    maxTokens: MAX_TOKENS,
    timeoutMs: config.timeoutMs,
    maxRetries: config.maxRetries,
    usable,
    call: (models, messages, o) => callMistralWithFallback(models, messages, { temperature: o.temperature, maxTokens: o.maxTokens, responseFormat: 'json_object', reasoningEffort: reasoningEffort(), onToken: o.onText })
  });
}

export async function runExportProfile(input: ExportProfileAIInput): Promise<ExportAiOutcome<ExportProfile>> {
  const out = await runStep('profile', input, normalizeExportProfile, (p) => p.candidateMarkets.length > 0);
  if (out.result && out.partial) out.result.warnings = [PARTIAL_NOTE, ...out.result.warnings];
  return out;
}
export function runExportSufficiency(input: ExportSufficiencyAIInput): Promise<ExportAiOutcome<ExportSufficiency>> {
  return runStep('sufficiency', input, normalizeExportSufficiency, (s) => s.checks.length > 0);
}
export async function runExportPlan(input: ExportPlanAIInput): Promise<ExportAiOutcome<ExportPlan>> {
  const out = await runStep('plan', input, normalizeExportPlan, hasPlanCore);
  if (out.result && out.partial) out.result.limitations = [PARTIAL_NOTE, ...out.result.limitations];
  return out;
}
export async function runExportUpdate(input: ExportUpdateAIInput): Promise<ExportAiOutcome<ExportUpdateAnalysis>> {
  const out = await runStep('update', input, normalizeExportUpdateAnalysis, (r, partial) => hasPlanCore(r.updatedPlan, partial));
  if (out.result && out.partial) out.result.updatedPlan.limitations = [PARTIAL_NOTE, ...out.result.updatedPlan.limitations];
  return out;
}
