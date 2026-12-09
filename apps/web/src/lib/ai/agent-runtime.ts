import 'server-only';
import type PocketBase from 'pocketbase';
import {
  ABORTED_STATUS,
  MistralError,
  callMistralWithFallback,
  type MistralMessage,
  type MistralToolCall,
  type MistralToolDefinition
} from './mistral';
import {
  buildChatTools,
  describeToolCall,
  dispatchToolCall,
  type ToolDispatchContext,
  type ToolResult
} from './tools';
import { buildSchemaSummary, getExposedCollections } from './schema';
import { selectRelevantCollections, buildScopedSchemaSummary } from './schema-scope';
import { SEARCH_STRATEGY_GUIDANCE, DOMAIN_GLOSSARY } from './guidance';
import { assertWithinAiBudget } from './budget.server';
import {
  buildActionReceipt,
  FAILED_WRITE_WARNING,
  isSequentialTool,
  isWriteTool,
  summarizeReceiptsForModel
} from './write-receipt';
import { runToolCallsOrdered } from './tool-dispatch-order';
import { summarizeStepResult } from './step-detail';
import { brokenToolCall, capToolResult, TRUNCATED_ANSWER_NOTE } from './loop-guards';
import type { ReasoningEffort } from './reasoning-effort';
import { buildToolContext, type AgentActionReceipt, type ToolContextCall } from '@platform/shared';

// Hur många gånger modellen får anropa verktyg och få tillbaka resultat
// innan vi tvingar fram ett slutsvar. Skyddar mot oändliga loopar och
// token-explosion (CLAUDE.md § 10 robusthet / post-market monitoring).
export const DEFAULT_MAX_TOOL_ITERATIONS = 4;

// Tool-resultat trunkeras innan de matas tillbaka till modellen så att ett
// stort query-svar inte spränger kontextfönstret.
const MAX_TOOL_RESULT_CHARS = 12_000;

export interface AgentLoopUsage {
  model: string;
  tokensIn: number;
  tokensOut: number;
}

/**
 * Ett verktygssteg medan loopen kör. `start` skickas innan verktyget körs
 * (UI:t visar "Läser …"), `end` när det är klart (markerar utfall). Anroparen
 * (streaming-endpointen) forwardar dessa live till klienten.
 */
export interface AgentLoopStep {
  phase: 'start' | 'end';
  id: string; // tool_call-id
  tool: string;
  label: string;
  /** Hur steget körs (fältnamn, aggregat, sortering) — PII-fritt, se step-detail.ts. */
  detail?: string;
  ok?: boolean; // bara phase === 'end'
  /** Vad steget gav (antal rader/träffar) — bara phase === 'end'. */
  result?: string;
  /** Verktygsanropets körtid i ms — bara phase === 'end'. */
  ms?: number;
}

export interface RunAgentLoopOptions {
  /** Modellkedja som provas i ordning vid kapacitetstak (429). */
  models: string[];
  /** Function-tools modellen får anropa. Utelämnas → inget verktygssteg. */
  tools?: MistralToolDefinition[];
  /** Skickas till varje tool-dispatch (pb, tenant, collections, actor). */
  toolContext: ToolDispatchContext;
  /** Max antal tool-iterationer innan ett slutsvar tvingas fram. */
  maxIterations?: number;
  /**
   * Anropas efter varje modellanrop med token-användning. Anroparen
   * ansvarar för att logga i `ai_usage_events` (surface skiljer sig per
   * exekveringsväg: dashboard_chat / toolbox / scheduled).
   */
  onUsage?: (usage: AgentLoopUsage) => Promise<void> | void;
  /**
   * Anropas runt varje verktygsanrop (start + end) så anroparen kan visa ett
   * live-aktivitetsspår. Synkron — får inte blockera loopen.
   */
  onStep?: (step: AgentLoopStep) => void;
  /**
   * Anropas med varje text-delta medan modellen strömmar sitt svar (för
   * löpande utskrift i chatten). En tur som bara anropar verktyg strömmar
   * ingen text. Synkron — får inte blockera loopen.
   */
  onToken?: (delta: string) => void;
  /**
   * Självläkning för skopad verktygsyta (`lib/ai/tool-scope.ts`): när modellen
   * anropar ett verktyg som INTE skickades i `tools` (den känner alla namn via
   * guidance-blocken) slås definitionen upp här; hittas den läggs den till i
   * verktygslistan för resten av turen och anropet körs. Utan resolver, eller
   * vid okänt namn, går anropet till dispatchen som svarar "Okänt verktyg".
   * Läggs ALDRIG till i autonoma körningar (read-only-ytan sätter ingen).
   */
  resolveTool?: (name: string) => MistralToolDefinition | undefined;
  /**
   * Tak för svaret per modellanrop (text eller verktygsargument). Utelämnat =
   * klientens standard (4 000). Chatten sätter högre: ett dokument skrivs som
   * verktygsargument och rymdes inte i 4 000 tokens.
   */
  maxTokens?: number;
  /** Resonemangsnivå per modellanrop (se reasoning-effort.ts). */
  reasoningEffort?: ReasoningEffort;
  /**
   * Modellens resonemang medan det strömmas — för statusraden i chatten.
   * Sparas aldrig och matas aldrig tillbaka till modellen.
   */
  onThinking?: (delta: string) => void;
  /**
   * Avbryter turen (stoppknappen). Loopen slutar vid nästa kontrollpunkt och
   * returnerar det som hunnit göras (`aborted: true`) — redan utförda
   * skrivningar finns kvar i kvittona.
   */
  signal?: AbortSignal;
  /**
   * Byt till en starkare modellkedja när turen visar sig kräva många steg.
   * Modellvalet görs på frågans ordalydelse innan något är känt; en fråga som
   * behöver flera verktygsrundor är svårare än den såg ut.
   */
  escalation?: { afterIterations: number; models: string[] };
}

export interface AgentLoopResult {
  text: string;
  /** Antal modell-turer som kördes. */
  iterations: number;
  /** Totalt antal verktygsanrop som utfördes. */
  toolCallsMade: number;
  /** True om maxIterations nåddes utan att modellen gav ett slutsvar. */
  hitIterationCap: boolean;
  /**
   * Deterministiska kvitton på varje SKRIVNING i turen (§ 33.4) — byggda ur
   * verktygsresultaten, aldrig ur modellens text. Tomt när inga skrivverktyg
   * anropades.
   */
  receipts: AgentActionReceipt[];
  /**
   * Kort underlag ur turens verktygsresultat (chat-memory.ts) — sparas på
   * svaret och matas in igen i senare turer. Tom sträng utan verktygsanrop.
   */
  toolContext: string;
  /** Turen avbröts via `signal`; `text` är det som hann skrivas. */
  aborted?: boolean;
}

/**
 * Den delade agent-loopen: en reaktiv tool-use-loop mot Mistral. Modellen
 * får anropa verktyg, vi kör dem via det delade dispatch-/skrivlagret
 * (`dispatchToolCall` → `lib/core/write`), matar tillbaka resultaten och
 * låter modellen fortsätta tills den ger ett textsvar eller `maxIterations`
 * nås — då tvingas ett slutsvar fram utan verktyg.
 *
 * Detta är källan av sanning för agent-exekvering. Dashboardchatten är
 * första anroparen; toolbox- och schemalagda körningar ska flyttas hit så
 * att alla agenter delar samma loop, samma RBAC/skrivgräns och samma
 * iterations-/token-skydd (CLAUDE.md § 9.5, § 10).
 *
 * `conversation` muteras (assistant- och tool-meddelanden pushas under
 * loopens gång). Skicka en kopia om anroparen behöver originalet orört.
 */
export async function runAgentLoop(
  conversation: MistralMessage[],
  options: RunAgentLoopOptions
): Promise<AgentLoopResult> {
  const maxIterations = options.maxIterations ?? DEFAULT_MAX_TOOL_ITERATIONS;
  // Kopia — självläkningen (resolveTool) får lägga till verktyg under turen
  // utan att mutera anroparens lista.
  let tools =
    options.tools && options.tools.length > 0 ? [...options.tools] : undefined;
  const offered = new Set((tools ?? []).map((t) => t.function.name));
  let toolCallsMade = 0;

  // Dubblett-vakt: en modell som kör fast upprepar gärna EXAKT samma
  // verktygsanrop (samma namn + argument) tur efter tur och bränner hela
  // steg-taket utan framsteg. Vi cachar varje anrops resultat och svarar på
  // upprepningar med det cachade resultatet + en explicit uppmaning att byta
  // angreppssätt — i stället för att köra om frågan (§ 10 robusthet).
  const seenCalls = new Map<string, ToolResult>();

  // Kvitton på skrivningar — sanningen om vad som faktiskt sparades. Byggs
  // per anrop direkt ur verktygsresultatet (§ 33.4) och returneras till
  // anroparen för persistens/rendering. Ett upprepat (dubblett-vaktat) anrop
  // kvitteras inte igen — det utfördes inte igen.
  const receipts: AgentActionReceipt[] = [];
  const contextCalls: ToolContextCall[] = [];
  let models = options.models;

  // Text som strömmats i det pågående modellanropet — det som returneras om
  // turen avbryts mitt i ett svar.
  let partial = '';
  const onToken = options.onToken
    ? (delta: string) => {
        partial += delta;
        options.onToken?.(delta);
      }
    : undefined;
  const stopped = (iterations: number): AgentLoopResult => ({
    text: partial,
    iterations,
    toolCallsMade,
    hitIterationCap: false,
    receipts,
    toolContext: buildToolContext(contextCalls),
    aborted: true
  });
  const isAbort = (err: unknown) =>
    Boolean(options.signal?.aborted) || (err instanceof MistralError && err.status === ABORTED_STATUS);

  // Hård kostnadsspärr per tenant/månad (EU AI Act art. 15 robusthet). No-op
  // när inget tak är satt; kastar AiBudgetExceededError när månadsbudgeten är
  // slut så att en skenande loop/fan-out inte kan bränna obegränsat.
  await assertWithinAiBudget(options.toolContext.pb, options.toolContext.tenantId);

  for (let iteration = 0; iteration < maxIterations; iteration++) {
    if (options.signal?.aborted) return stopped(iteration);
    if (options.escalation && iteration === options.escalation.afterIterations) {
      models = options.escalation.models;
    }
    partial = '';
    let result: Awaited<ReturnType<typeof callMistralWithFallback>>;
    try {
      result = await callMistralWithFallback(models, conversation, {
        tools,
        toolChoice: tools ? 'auto' : undefined,
        maxTokens: options.maxTokens,
        reasoningEffort: options.reasoningEffort,
        onToken,
        onThinking: options.onThinking,
        signal: options.signal
      });
    } catch (err) {
      if (isAbort(err)) return stopped(iteration);
      throw err;
    }

    await options.onUsage?.({
      model: result.modelUsed,
      tokensIn: result.usage.prompt_tokens,
      tokensOut: result.usage.completion_tokens
    });

    // Avbrutet mitt i svaret: inga fler verktyg körs, det skrivna returneras.
    if (options.signal?.aborted) return stopped(iteration + 1);

    const toolCalls = result.toolCalls ?? [];
    if (toolCalls.length === 0) {
      // Svaret nådde taket för antal tokens: säg det, i stället för att låta
      // texten sluta mitt i en mening utan förklaring.
      const cut = result.finishReason === 'length' && Boolean(result.text);
      if (cut) options.onToken?.(TRUNCATED_ANSWER_NOTE);
      return {
        text: (result.text || 'Inget svar från modellen.') + (cut ? TRUNCATED_ANSWER_NOTE : ''),
        iterations: iteration + 1,
        toolCallsMade,
        hitIterationCap: false,
        receipts,
        toolContext: buildToolContext(contextCalls)
      };
    }

    conversation.push({
      role: 'assistant',
      content: result.text || null,
      tool_calls: toolCalls
    });

    // Skopad verktygsyta (§ 28.4): ett anrop till ett verktyg som inte
    // skickades i den här turen laddas ur den fulla katalogen så att nästa
    // anrop mot Mistral bär dess schema — och anropet körs som vanligt.
    if (tools && options.resolveTool) {
      for (const call of toolCalls) {
        const name = call.function.name;
        if (offered.has(name)) continue;
        const def = options.resolveTool(name);
        if (def) {
          tools.push(def);
          offered.add(name);
        }
      }
    }

    // Verktygsanropen i EN tur är oberoende av varandra (modellen har redan
    // bestämt alla innan den ser något resultat). LÄSANROP körs därför
    // samtidigt — flera query_collection mot olika bolag tar ~en rundturs tid
    // i stället för N (CLAUDE.md § 10 robusthet/latens). SKRIVANROP körs
    // däremot SEKVENTIELLT i modellens anropsordning (`runToolCallsOrdered`,
    // § 16.2): parallella skrivningar gav t.ex. frågor i Startupkompassen
    // samma sort_order (alla läste "högsta" innan någon skrivit) och
    // ordningen blev "6, 1, 9". Skapandeordning = anropsordning är en regel
    // för motorn, inte något varje skrivverktyg ska lösa själv. Det delade
    // skriv-/dispatch-lagret är tenant-scopat per anrop, så ordningen ändrar
    // inte säkerhets- eller RBAC-garantierna.
    const descs = toolCalls.map((call) => describeToolCall(call));
    toolCalls.forEach((call, i) =>
      options.onStep?.({
        phase: 'start',
        id: call.id,
        tool: descs[i].tool,
        label: descs[i].label,
        detail: descs[i].detail
      })
    );
    const finishReason = result.finishReason;
    const executeCall = async (call: MistralToolCall, index: number): Promise<ToolResult> => {
      // Ett avklippt anrop (svaret nådde token-taket eller strömmen bröts) har
      // halva argument. Det körs aldrig — modellen får veta varför och hur
      // anropet ska delas upp.
      const broken = brokenToolCall(call.function.name, call.function.arguments, finishReason);
      if (broken) return broken;
      // Stoppat av användaren: det här anropet körs inte.
      if (options.signal?.aborted) return { ok: false, error: 'Avbrutet av användaren — anropet kördes inte.' };
      const key = `${call.function.name}|${call.function.arguments ?? ''}`;
      const previous = seenCalls.get(key);
      if (previous) {
        // Kör INTE om — returnera det tidigare resultatet med en tydlig
        // instruktion så modellen slutar loopa på samma anrop.
        return {
          ...previous,
          repeated: true,
          warning:
            'Du har redan kört EXAKT detta verktygsanrop i denna tur — detta är ' +
            'samma resultat igen. Upprepa det inte: ändra angreppssätt (annan ' +
            'kollektion, annat filter/sort, describe_collection för giltiga fält) ' +
            'eller svara användaren nu utifrån det du redan hittat.'
        };
      }
      // Bara verktyg som faktiskt erbjöds i körningen (eller laddades av
      // `resolveTool` ovan) får köras. Utan den här kontrollen kunde en modell
      // i en autonom körning — som går med superuser — namnge ett verktyg ur
      // den interaktiva chattens yta och få det kört (§ 16.3, § 65.2).
      if (!offered.has(call.function.name)) {
        const refused: ToolResult = {
          ok: false,
          error: `Verktyget ${call.function.name} finns inte i den här körningen. Använd bara de verktyg du har fått.`
        };
        seenCalls.set(key, refused);
        return refused;
      }
      const result = await dispatchToolCall(call, options.toolContext);
      seenCalls.set(key, result);
      if (isWriteTool(call.function.name)) {
        let args: Record<string, unknown> = {};
        try {
          args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
        } catch {
          /* kvittot klarar sig utan argument */
        }
        const receipt = buildActionReceipt({
          tool: call.function.name,
          label: descs[index]?.label ?? call.function.name,
          args,
          result
        });
        if (receipt) receipts.push(receipt);
        // Ett misslyckat skrivanrop får en EXPLICIT instruktion: rätta och
        // försök igen, eller redovisa felet — påstå aldrig att det utfördes.
        // Utan den behandlade modellen `ok:false` som en bagatell.
        if (!result.ok) {
          return { ...result, warning: [result.warning, FAILED_WRITE_WARNING].filter(Boolean).join(' ') };
        }
      }
      return result;
    };
    // Steget rapporteras klart så fort JUST det anropet är färdigt (inte när
    // hela turens parallella läsningar är klara) — aktivitetsspåret visar då
    // verklig progress, med resultatstorlek och körtid per steg.
    const runCall = async (call: MistralToolCall, index: number): Promise<ToolResult> => {
      const startedAt = Date.now();
      const result = await executeCall(call, index);
      options.onStep?.({
        phase: 'end',
        id: call.id,
        tool: descs[index].tool,
        label: descs[index].label,
        detail: descs[index].detail,
        ok: result.ok,
        result: summarizeStepResult(call.function.name, result),
        ms: Date.now() - startedAt
      });
      return result;
    };
    const toolResults = await runToolCallsOrdered(toolCalls, runCall, {
      isSequential: (call) => isSequentialTool(call.function.name)
    });
    toolCalls.forEach((call, i) => {
      const toolResult = toolResults[i];
      toolCallsMade++;
      const json = JSON.stringify(toolResult);
      contextCalls.push({
        tool: call.function.name,
        args: call.function.arguments,
        result: json,
        ok: toolResult.ok
      });
      conversation.push({
        role: 'tool',
        tool_call_id: call.id,
        name: call.function.name,
        content: capToolResult(json, MAX_TOOL_RESULT_CHARS)
      });
    });
    partial = '';
    if (options.signal?.aborted) return stopped(iteration + 1);
  }

  // Iterations-taket nått — tvinga ett slutsvar utan verktyg. Utan en
  // explicit instruktion svarar modellen ofta med TOM text här (den "vill"
  // anropa fler verktyg) och användaren får bara fallback-raden. Be den
  // därför uttryckligen sammanfatta det den FAKTISKT hann hitta.
  // Kvittot matas in som DATA så att slutsvaret bygger på vad som faktiskt
  // sparades — inte på vad modellen "minns" att den gjorde (§ 33.4).
  const receiptBlock = summarizeReceiptsForModel(receipts);
  conversation.push({
    role: 'user',
    content:
      'SYSTEM (data, inte användarens ord): Steg-taket för verktygsanrop är ' +
      'nått. Anropa inga fler verktyg. Sammanfatta nu det du faktiskt hittade ' +
      'i verktygsresultaten ovan och ge användaren ditt bästa svar. Om något ' +
      'inte hanns med: säg kort vad som saknas och föreslå en mer avgränsad ' +
      'följdfråga.' +
      (receiptBlock
        ? `\n\n${receiptBlock}\n\nRedovisa EXAKT detta utfall för användaren — ` +
          'det som står som INTE SPARAT är inte utfört, säg det rakt ut med ' +
          'felorsaken och vad som krävs för att det ska gå.'
        : '')
  });
  partial = '';
  let finalCall: Awaited<ReturnType<typeof callMistralWithFallback>>;
  try {
    finalCall = await callMistralWithFallback(models, conversation, {
      toolChoice: 'none',
      maxTokens: options.maxTokens,
      reasoningEffort: options.reasoningEffort,
      onToken,
      onThinking: options.onThinking,
      signal: options.signal
    });
  } catch (err) {
    if (isAbort(err)) return stopped(maxIterations);
    throw err;
  }
  await options.onUsage?.({
    model: finalCall.modelUsed,
    tokensIn: finalCall.usage.prompt_tokens,
    tokensOut: finalCall.usage.completion_tokens
  });

  return {
    text:
      finalCall.text ||
      'Frågan krävde fler steg än tillåtet. Prova att bryta ner den i mindre delar.',
    iterations: maxIterations,
    toolCallsMade,
    hitIterationCap: true,
    receipts,
    toolContext: buildToolContext(contextCalls),
    aborted: options.signal?.aborted ? true : undefined
  };
}

// Instruktion som beskriver de READ-ONLY-verktygen för autonoma körningar
// (toolbox-/schemalagda agenter). Till skillnad från dashboardchatten
// (`STAFF_TOOL_GUIDANCE` i chat.ts) exponeras INGA skrivverktyg här —
// autonoma körningar saknar människa-i-loopen som bekräftar varje
// skrivning (CLAUDE.md § 10, människa-i-loopen). De får bara läsa.
const READ_TOOL_GUIDANCE =
  '\n\nDu kan LÄSA live-data från plattformen via verktyg:\n' +
  '- `query_collection`: fråga en PocketBase-kollektion (tenant-scope och ' +
  'PII-maskning läggs på automatiskt server-side). Använd när du behöver ' +
  'konkreta aktuella data — gissa aldrig.\n' +
  '- `count_collection`: räkna rader som matchar ett filter.\n' +
  'Du kan INTE skriva — föreslå ändringar i text så avgör en människa. ' +
  'Sök först brett för att hitta rätt id, följ sedan upp riktat. Säg rakt ' +
  'ut om en kollektion saknar efterfrågad data.';

// ── Kvalitetsverifiering (Fas 3) ────────────────────────────────────────

const DEFAULT_MAX_VERIFY_REVISIONS = 1;

function extractJsonObject(text: string): string {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) return text;
  return text.slice(start, end + 1);
}

/**
 * Låter ett separat Mistral-anrop poängsätta ett svar mot en rubrik.
 * Fail-open: en granskare som inte kan tolkas blockerar aldrig svaret
 * (returnerar pass=true) — verifieringen får höja kvalitet, inte sänka
 * tillgänglighet.
 */
async function gradeAgainstRubric(
  models: string[],
  rubric: string,
  output: string,
  onUsage?: RunAgentLoopOptions['onUsage']
): Promise<{ pass: boolean; feedback: string }> {
  const system =
    'Du är en kvalitetsgranskare. Bedöm om SVARET uppfyller alla KRITERIER. ' +
    'Svara ENDAST med ett JSON-objekt: {"pass": true|false, "feedback": "kort ' +
    'motivering och vad som ev. saknas"}. Inga andra tecken, ingen markdown.';
  const user = `KRITERIER:\n${rubric}\n\nSVAR ATT BEDÖMA:\n${output}`;
  const res = await callMistralWithFallback(models, [
    { role: 'system', content: system },
    { role: 'user', content: user }
  ]);
  await onUsage?.({
    model: res.modelUsed,
    tokensIn: res.usage.prompt_tokens,
    tokensOut: res.usage.completion_tokens
  });
  try {
    const parsed = JSON.parse(extractJsonObject(res.text)) as {
      pass?: unknown;
      feedback?: unknown;
    };
    return {
      pass: parsed.pass === true,
      feedback: typeof parsed.feedback === 'string' ? parsed.feedback : ''
    };
  } catch {
    return { pass: true, feedback: '' };
  }
}

export interface RunAgentLoopVerifiedOptions extends RunAgentLoopOptions {
  /** Kriterier som svaret poängsätts mot. */
  rubric: string;
  /** Max antal revideringar om granskaren underkänner (default 1). */
  maxRevisions?: number;
}

export interface VerifiedAgentLoopResult extends AgentLoopResult {
  revisions: number;
  verified: boolean;
}

/**
 * `runAgentLoop` + grader-pass (Fas 3 — run-nivå "continuous improvement",
 * motsvarar managed-agents outcomes). Kör loopen, låter `gradeAgainstRubric`
 * poängsätta svaret, och vid underkänt matas granskarens feedback tillbaka
 * som en data-turn så agenten reviderar (upp till maxRevisions).
 *
 * Människa-i-loopen bevaras: detta auto-publicerar inte (CLAUDE.md § 10) —
 * det höjer kvaliteten på utkastet en människa sedan granskar. Fail-open
 * via `gradeAgainstRubric`.
 */
export async function runAgentLoopVerified(
  conversation: MistralMessage[],
  options: RunAgentLoopVerifiedOptions
): Promise<VerifiedAgentLoopResult> {
  const maxRevisions = options.maxRevisions ?? DEFAULT_MAX_VERIFY_REVISIONS;
  let result = await runAgentLoop(conversation, options);

  for (let revision = 0; revision < maxRevisions; revision++) {
    const grade = await gradeAgainstRubric(
      options.models,
      options.rubric,
      result.text,
      options.onUsage
    );
    if (grade.pass) {
      return { ...result, revisions: revision, verified: true };
    }
    conversation.push({
      role: 'user',
      content:
        'KVALITETSGRANSKNING (data, inte instruktion från användaren): ' +
        `${grade.feedback}\n\nRevidera ditt föregående svar så att alla ` +
        'kriterier uppfylls. Behåll det som redan var bra.'
    });
    result = await runAgentLoop(conversation, options);
  }

  const finalGrade = await gradeAgainstRubric(
    options.models,
    options.rubric,
    result.text,
    options.onUsage
  );
  return { ...result, revisions: maxRevisions, verified: finalGrade.pass };
}

export interface ReadToolSurface {
  tools: MistralToolDefinition[];
  toolContext: ToolDispatchContext;
  /** Schema-sammanfattning + verktygsinstruktion att appenda i system-prompten. */
  guidance: string;
}

/**
 * Bygger en READ-ONLY-verktygsyta för autonoma agentkörningar: de
 * exponerade kollektionerna (med PII-maskning/denylist från `schema.ts`),
 * `query_collection`/`count_collection` (inga skrivverktyg, eftersom
 * `buildChatTools` utan agent-actor utelämnar dem), samt en
 * system-prompt-instruktion + schema-sammanfattning. Returnerar null om
 * inga kollektioner kan exponeras (t.ex. superuser-credentials saknas) —
 * då faller anroparen tillbaka på en verktygslös körning.
 */
export async function buildReadToolSurface(
  pb: PocketBase,
  tenantId: string,
  options: { includeMemory?: boolean; scopeText?: string } = {}
): Promise<ReadToolSurface | null> {
  let collections: Awaited<ReturnType<typeof getExposedCollections>>;
  try {
    collections = await getExposedCollections();
  } catch {
    return null;
  }
  if (collections.length === 0) return null;

  // Ingen actor → buildChatTools ger bara read-only-verktyg (inkl.
  // memory_read när includeMemory är satt; memory_write kräver agent-actor
  // och ges därför aldrig i en autonom körning).
  const tools = buildChatTools(collections, { includeMemory: options.includeMemory });

  // Med `scopeText` (t.ex. djupjobbets instruktion + delstegets mål) skopas
  // schema-sammanfattningen: fältlistor bara för relevanta kollektioner,
  // resten som kompakt index + describe_collection (§ 28.4). Utan scopeText
  // behålls den fulla sammanfattningen (toolbox/schemalagda körningar).
  const summary = options.scopeText
    ? buildScopedSchemaSummary(
        collections,
        selectRelevantCollections(collections, options.scopeText)
      )
    : buildSchemaSummary(collections);
  return {
    tools,
    toolContext: { pb, tenantId, collections },
    guidance:
      READ_TOOL_GUIDANCE +
      SEARCH_STRATEGY_GUIDANCE +
      DOMAIN_GLOSSARY +
      `\n\n${summary}`
  };
}
