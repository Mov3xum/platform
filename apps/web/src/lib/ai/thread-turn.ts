import 'server-only';
import type PocketBase from 'pocketbase';
import { estimateCostUsd } from './mistral';
import {
  runStaffChatTurn,
  summarizeThreadHistory,
  generateChatTitle,
  buildAgentBlock
} from './staff-chat';
import { normalizeAttachments, type ChatAttachment } from './chat-input';
import type { AgentLoopStep } from './agent-runtime';
import { chatDocumentsBlock, collectChatDocuments } from '@/lib/documents/doc-edit';
import { getSuperuserPbOrNull } from '@/lib/integrations/credentials';
import {
  applyChatAttachmentPersistBudget,
  applyToolContextPersistBudget,
  buildChatPromptMessages,
  chatMessagesForClient,
  CHAT_MAX_THREAD_TURNS,
  collectThreadSources,
  parseThreadSummary,
  planHistory,
  readChatMessageAttachments,
  selectToolContexts,
  serializeThreadSummary,
  slimMessagesForSave,
  summaryTranscript,
  threadSummaryPrefix,
  toolContextBlock,
  type ThreadSummary,
  type AgentActivityStep,
  type ChatHistoryEntry,
  type ChatThread,
  type ToolRunMessage,
  type WebSearchSourceRef,
  chatWorkItemBlock,
  type ChatWorkItem
} from '@platform/shared';

// Delad kärna för en persistent chatt-turn (köra staff-chatt + spara i
// `chat_threads`). Bor i ett rent server-only-modul (INTE 'use server') så att
// både server-actionen (`lib/actions/chat-threads.ts`, icke-streamande
// fallback) och streaming-route-handlern (`app/api/chat/stream`) delar EXAKT
// samma turn-/persistenslogik — en divergerande kopia vore en regression.

// Prompten begränsas av sammanfattningen (chat-memory.ts), inte av ett tak på
// antal turer. Det här taket skyddar bara trådens lagring (fältet rymmer 2 MB).
const MAX_CHAT_TURNS = CHAT_MAX_THREAD_TURNS;

export interface ThreadTurnUser {
  id: string;
  tenant: string;
  tenantName?: string;
  roles: string[];
  name: string;
  /** Vad användaren döpt chatten till (§ 73). */
  assistantName?: string;
}

export interface ThreadTurnOptions {
  attachments?: ChatAttachment[];
  /** Uttryckligt modellval från chatten (tomt = automatiskt, § 9.9). */
  model?: string;
  /**
   * Dokumentet användaren har öppet i dokumentpanelen (§ 64). Godtas bara om
   * det skapats i den här tråden — annars ignoreras det.
   */
  openDocumentId?: string;
  /** Utskicket/enkäten som är öppen bredvid chatten (§ 65). */
  openWorkItem?: ChatWorkItem;
  /** Live-callback för verktygssteg (forwardas av streaming-endpointen). */
  onStep?: (step: AgentLoopStep) => void;
  /** Källorna som sökts fram hittills i turen (se `RunStaffChatTurnOptions`). */
  onSources?: (sources: WebSearchSourceRef[]) => void;
  /** Live-callback för text-deltan (löpande utskrift, streaming-endpoint). */
  onToken?: (delta: string) => void;
  /** Modellens resonemang medan det strömmas (statusraden; sparas aldrig). */
  onThinking?: (delta: string) => void;
  /** Kort statusrad för arbete utanför modellen ("Sammanfattar tidigare delar …"). */
  onStatus?: (text: string) => void;
  /** Avbryter turen (stoppknappen). Det som hunnit göras sparas. */
  signal?: AbortSignal;
}

export interface ThreadTurnResult {
  error?: string;
  messages?: ToolRunMessage[];
  /** Svaret finns i `messages` men kunde inte sparas i tråden. */
  warning?: string;
}

const SAVE_FAILED_WARNING =
  'Svaret kunde inte sparas i tråden. Det visas här men finns inte kvar om du laddar om sidan — kopiera det du behöver.';

/**
 * Sparar turen. Tre försök innan vi ger upp: samma skrivning igen, en
 * slimmad tråd (fältet rymmer 2 MB) och till sist den slimmade tråden med
 * superusern (tråden är redan ägar- och tenant-verifierad). Loggar status och
 * fältnycklar — aldrig innehåll.
 */
async function saveThreadTurn(
  pb: PocketBase,
  threadId: string,
  data: Record<string, unknown>,
  messages: ToolRunMessage[]
): Promise<{ saved: boolean; messages: ToolRunMessage[] }> {
  const attempt = async (client: PocketBase, msgs: ToolRunMessage[]) => {
    await client.collection('chat_threads').update(threadId, { ...data, messages: msgs });
  };
  const log = (step: string, err: unknown) => {
    const e = err as { status?: number; response?: { data?: Record<string, unknown> } };
    console.error('[chat-threads] kunde inte spara turen', {
      step,
      status: e?.status,
      fields: Object.keys(e?.response?.data ?? {})
    });
  };
  try {
    await attempt(pb, messages);
    return { saved: true, messages };
  } catch (err) {
    log('first', err);
  }
  await new Promise((r) => setTimeout(r, 400));
  try {
    await attempt(pb, messages);
    return { saved: true, messages };
  } catch (err) {
    log('retry', err);
  }
  const slim = slimMessagesForSave(messages);
  try {
    await attempt(pb, slim);
    return { saved: true, messages: slim };
  } catch (err) {
    log('slim', err);
  }
  const su = await getSuperuserPbOrNull().catch(() => null);
  if (su) {
    try {
      await attempt(su, slim);
      return { saved: true, messages: slim };
    } catch (err) {
      log('superuser', err);
    }
  }
  return { saved: false, messages };
}

/** Laddar en tråd och verifierar ägarskap + tenant (defense-in-depth). */
export async function loadOwnedThread(
  pb: PocketBase,
  threadId: string,
  user: { id: string; tenant: string }
): Promise<ChatThread | null> {
  try {
    const t = (await pb.collection('chat_threads').getOne(threadId)) as unknown as ChatThread;
    if (t.owner !== user.id || t.tenant !== user.tenant || t.deleted_at) return null;
    return t;
  } catch {
    return null;
  }
}

/**
 * Skapar en ny ägar-scopad tråd. Delas av server-actionen
 * (`createThreadAction`) OCH streaming-endpointen (`/api/chat/stream`), som
 * skapar tråden själv när klienten saknar en — så fungerar "skicka" även i en
 * flik vars build är äldre än serverns (server action-id:n byts vid deploy,
 * men route-handler-fetchen påverkas inte). Kastar vidare PB-fel; anroparen
 * översätter via `friendlyThreadError`.
 */
export async function createOwnedThread(
  pb: PocketBase,
  user: { id: string; tenant: string },
  agentId?: string
): Promise<ChatThread> {
  const data: Record<string, unknown> = {
    tenant: user.tenant,
    owner: user.id,
    status: 'active',
    pinned: false,
    messages: [],
    last_message_at: new Date().toISOString()
  };
  if (agentId) data.agent = agentId;
  return (await pb.collection('chat_threads').create(data)) as unknown as ChatThread;
}

/**
 * Översätter PocketBase-fel till begripliga meddelanden. Speciellt: en 404 med
 * "no rows in result set" (eller "missing or invalid collection context")
 * betyder att själva kollektionen saknas på den körande PB-instansen —
 * migrationerna är inte deployade (migrations bakas in i PB-imagen och
 * appliceras vid start, se backend/pocketbase-schema/Dockerfile). Samma
 * signaturhantering som lib/actions/workshops.ts. Delas av server-actions och
 * streaming-endpointen (ingen divergerande kopia).
 */
export function friendlyThreadError(err: unknown, fallback: string): string {
  const e = err as { status?: number; message?: string; response?: unknown };
  const msg = (e?.message || '').toLowerCase();
  const details = JSON.stringify(e?.response ?? {}).toLowerCase();
  const missingCollection =
    msg.includes('missing or invalid collection context') ||
    details.includes('missing or invalid collection context') ||
    (e?.status === 404 && (details.includes('no rows in result set') || msg.includes('no rows in result set')));
  if (missingCollection) {
    console.error('[chat-threads] saknad kollektion / serverkonfiguration', {
      status: e?.status,
      message: e?.message
    });
    return 'Chatten kan inte sparas just nu på grund av en serverkonfiguration — chatt-tabellerna saknas på servern. Be en administratör att deploya om PocketBase så att de senaste migrationerna (chat_threads, deep_jobs, user_files) appliceras.';
  }
  return e?.message || fallback;
}

/**
 * Kör en staff-chatt-turn mot en (redan ägar-verifierad) tråd och sparar hela
 * samtalet i `chat_threads.messages`. Genererade dokument bifogas
 * assistant-svaret som nedladdnings-chips, och de verktygssteg agenten utförde
 * persisteras på meddelandet (PII-fria etiketter) så återöppnade trådar visar
 * vad agenten gjorde. `onStep` streamar samma steg live till klienten.
 */
export async function executeThreadTurn(
  pb: PocketBase,
  user: ThreadTurnUser,
  thread: ChatThread,
  userText: string,
  options: ThreadTurnOptions = {}
): Promise<ThreadTurnResult> {
  const existing: ToolRunMessage[] = Array.isArray(thread.messages) ? thread.messages : [];
  const userTurns = existing.filter((m) => m.role === 'user').length;
  if (userTurns >= MAX_CHAT_TURNS) {
    return { error: `Tråden har nått ${MAX_CHAT_TURNS} turer. Starta en ny chatt.` };
  }

  const att = normalizeAttachments(options.attachments);
  if (att.error) return { error: att.error };

  const typed = String(userText || '').trim();
  if (!typed && att.attachments.length === 0) {
    return { error: 'Meddelandet är tomt.' };
  }

  const displayText =
    typed || (att.attachments.length > 1 ? '(bilagor skickade)' : '(bilaga skickad)');

  // Historik → user/assistant-turer (systemet byggs färskt i motorn). Bilagor
  // som laddats upp i chatten tidigare matas in igen ur meddelandets sparade
  // `chat_attachments` — annars "glömde" modellen filen efter första svaret och
  // letade i Filer i stället. Aktuell tur prioriteras i prompt-budgeten.
  const history = existing.filter((m) => m.role === 'user' || m.role === 'assistant');

  // Äldre delar av samtalet sammanfattas; de senaste turerna skickas
  // ordagrant (chat-memory.ts). Misslyckas sammanfattningen skickas allt efter
  // den förra — aldrig ett hål i samtalet.
  const plan = planHistory(
    history.map((m) => m.role as 'user' | 'assistant'),
    parseThreadSummary(thread.summary)
  );
  let summary: ThreadSummary | null = plan.summary;
  let verbatimFrom = plan.verbatimFrom;
  let summaryChanged = false;
  if (plan.compact) {
    options.onStatus?.('Sammanfattar tidigare delar av samtalet');
    const text = await summarizeThreadHistory(pb, user, {
      previous: plan.summary?.text,
      transcript: summaryTranscript(history.slice(plan.compact.from, plan.compact.to))
    });
    if (text) {
      summary = { upto: plan.compact.to, text };
      summaryChanged = true;
    } else {
      verbatimFrom = plan.compact.from;
    }
  }

  const verbatim = history.slice(verbatimFrom);
  // Underlaget ur tidigare turers verktygsresultat följer med de senaste
  // svaren, så en följdfråga inte behöver hämta samma sak igen.
  const withContext = selectToolContexts(verbatim.map((m) => m.tool_context));
  const entries: ChatHistoryEntry[] = verbatim.map((m, i) => ({
    role: m.role as 'user' | 'assistant',
    content: m.content,
    attachments: m.role === 'user' ? readChatMessageAttachments(m.chat_attachments) : undefined,
    suffix: withContext[i] && m.tool_context ? toolContextBlock(m.tool_context) : undefined
  }));
  entries.push({ role: 'user', content: displayText, attachments: att.attachments });
  const userMessages = buildChatPromptMessages(entries);
  if (summary && userMessages.length > 0) {
    userMessages[0] = {
      ...userMessages[0],
      content: threadSummaryPrefix(summary.text) + userMessages[0].content
    };
  }
  // Ämnes-/verktygsskopning och modellval utgår från det användaren SKREV —
  // inte från en bifogad fils hela text (som annars drog in allt).
  const scopeMessages = entries.map((e) => ({ role: e.role, content: e.content }));
  const titleBasis =
    typed || att.attachments.map((a) => a.name).join(', ') || displayText;

  const agentBlock = thread.agent ? await buildAgentBlock(pb, user, thread.agent) : '';

  // Sätt en kort, beskrivande titel utifrån första prompten. Körs parallellt
  // med själva svaret så den inte lägger till serie-latens. generateChatTitle
  // sväljer egna fel (returnerar null) → ingen unhandled rejection vid early return.
  const needsTitle = !(thread.title && thread.title.trim());
  const titlePromise = needsTitle
    ? generateChatTitle(pb, user, titleBasis)
    : Promise.resolve<string | null>(null);

  // Ackumulera verktygsstegen (per tool_call-id) för persistens och forwarda
  // dem live till klienten via options.onStep.
  const stepMap = new Map<string, AgentActivityStep>();
  const onStep = (step: AgentLoopStep) => {
    const prev = stepMap.get(step.id);
    const ended = step.phase === 'end';
    stepMap.set(step.id, {
      tool: step.tool,
      label: step.label,
      detail: step.detail,
      ok: ended ? step.ok : prev?.ok,
      result: ended ? step.result : prev?.result,
      ms: ended ? step.ms : prev?.ms
    });
    options.onStep?.(step);
  };

  const turn = await runStaffChatTurn(pb, user, {
    userMessages,
    // Webbsökningen är alltid tillgänglig (§ 9.8). Källorna numreras per
    // tråd, så tidigare svars källor följer med.
    priorSources: collectThreadSources(existing),
    agentBlock,
    images: att.images,
    scopeMessages,
    hasAttachments: att.attachments.length > 0,
    agentId: thread.agent,
    includeDocuments: true,
    ownerUserId: user.id,
    chatThreadId: thread.id,
    documentsBlock: chatDocumentsBlock(collectChatDocuments(existing), options.openDocumentId),
    workItemBlock: chatWorkItemBlock(options.openWorkItem ?? null),
    surface: 'dashboard_chat',
    model: options.model,
    onStep,
    onSources: options.onSources,
    onToken: options.onToken,
    onThinking: options.onThinking,
    signal: options.signal
  });

  if (!turn.ok) return { error: turn.error };
  const stopped = turn.result.aborted === true;

  const steps = Array.from(stepMap.values());
  const nowIso = new Date().toISOString();
  const userMsg: ToolRunMessage = {
    role: 'user',
    content: displayText,
    chat_attachments: att.attachments.length > 0 ? att.attachments : undefined,
    at: nowIso
  };
  const assistantMsg: ToolRunMessage = {
    role: 'assistant',
    // Ett stoppat svar utan text får en rad, så historiken aldrig bär ett
    // tomt assistentmeddelande.
    content: turn.result.text || (stopped ? 'Avbrutet innan något svar hann skrivas.' : ''),
    stopped: stopped ? true : undefined,
    tool_context: turn.result.toolContext || undefined,
    model: turn.result.model || undefined,
    tokens_in: turn.result.tokensIn,
    tokens_out: turn.result.tokensOut,
    api_calls: turn.result.calls > 0 ? turn.result.calls : undefined,
    cost_usd: estimateCostUsd(
      turn.result.model || 'mistral-large-latest',
      turn.result.tokensIn,
      turn.result.tokensOut
    ),
    generated_files: turn.result.generatedFiles.length > 0 ? turn.result.generatedFiles : undefined,
    visuals: turn.result.visuals.length > 0 ? turn.result.visuals : undefined,
    steps: steps.length > 0 ? steps : undefined,
    // Systemkvitto (§ 33.4): vad som FAKTISKT sparades — oberoende av texten.
    actions: turn.result.receipts.length > 0 ? turn.result.receipts : undefined,
    approval_request: turn.result.approvalRequest,
    meeting_request: turn.result.meetingRequest,
    sources: turn.result.sources.length > 0 ? turn.result.sources : undefined,
    at: new Date().toISOString()
  };

  // Tråden får inte växa förbi `chat_threads.messages`-taket (2 MB): äldsta
  // bilagornas text och äldre svars verktygsunderlag rensas först.
  const updatedMessages = applyToolContextPersistBudget(
    applyChatAttachmentPersistBudget([...existing, userMsg, assistantMsg])
  );
  let title = thread.title && thread.title.trim() ? thread.title : '';
  if (needsTitle) {
    const aiTitle = await titlePromise;
    const basis = titleBasis;
    title = aiTitle || basis.replace(/\s+/g, ' ').trim().slice(0, 80);
  }
  if (!title) title = 'Ny chatt';

  const data: Record<string, unknown> = {
    title,
    status: 'active',
    model: turn.result.model || thread.model || null,
    tokens_in: (thread.tokens_in || 0) + turn.result.tokensIn,
    tokens_out: (thread.tokens_out || 0) + turn.result.tokensOut,
    cost_estimate_usd: (thread.cost_estimate_usd || 0) + (assistantMsg.cost_usd || 0),
    last_message_at: new Date().toISOString()
  };
  if (summaryChanged && summary) data.summary = serializeThreadSummary(summary);

  // Ett färdigt svar kastas aldrig för att det inte gick att spara: klienten
  // får det ändå, med en varning.
  const saved = await saveThreadTurn(pb, thread.id, data, updatedMessages);

  // Klienten behöver varken bilagornas text eller verktygsunderlaget.
  return {
    messages: chatMessagesForClient(saved.messages),
    warning: saved.saved ? undefined : SAVE_FAILED_WARNING
  };
}
