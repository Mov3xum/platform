'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import DashboardChat, {
  type DashboardAgent,
  type DashboardConnector,
  type DashboardActivity,
  type LiveStep,
  type QueuedItem,
  type UiMessage
} from '@/components/DashboardChat';
import { Icon } from '@/components/proto/Icon';
import MeetingMode, { type MeetingInitial } from '@/components/meeting/MeetingMode';
import { DocumentPanel, type DocumentPanelHandle } from '@/components/documents/DocumentPanel';
import { WorkItemPanel, type WorkItemPanelHandle } from '@/components/workspace/WorkItemPanel';
import { SplitHandle } from '@/components/SplitHandle';
import { CHAT_DOC_SPLIT, CHAT_DOC_SPLIT_DEFAULT_CSS, CHAT_DOC_SPLIT_KEY, parseStoredSplit } from '@/lib/split-pane';
import type { ChatAttachment } from '@/lib/ai/chat-input';
import {
  chatWorkItemFromHref,
  parseLiveSources,
  type AgentActivityStep,
  type ChatFeedbackRating,
  type ChatFeedbackState,
  type ChatWorkItem,
  type GeneratedFileRef,
  type MeetingRequestRef,
  type ToolRunMessage,
  type WebSearchSourceRef
} from '@platform/shared';
import {
  listResumableMeetingsAction,
  type ResumableMeeting
} from '@/lib/actions/meetings';
import {
  createThreadAction,
  listThreadsAction,
  getThreadMessagesAction,
  renameThreadAction,
  pinThreadAction,
  archiveThreadAction,
  deleteThreadAction,
  sendThreadMessageAction,
  type ThreadListResult,
  type ThreadListItem
} from '@/lib/actions/chat-threads';
import { getFileDownloadUrlAction } from '@/lib/actions/files';
import { actionErrorMessage } from '@/lib/action-error';
import type { ModelMeta } from '@/lib/ai/models';
import type { Role } from '@platform/shared';

interface Props {
  greeting: string;
  /** Vad användaren döpt chatten till (§ 73). */
  assistantName: string;
  agents: DashboardAgent[];
  connectors: DashboardConnector[];
  activities: DashboardActivity[];
  /** Inloggad användares roller — hjälp-guiden är rollspecifik (§ 33.3). */
  userRoles: Role[];
  initialThreads: ThreadListResult;
  /** Aktuella modeller för modellväljaren (från servern, följer Mistrals lista). */
  models: ModelMeta[];
  /** Förvald agent från en länk (`/chatt?agent=<id>`, § 62). Validerad på servern. */
  initialAgentId?: string | null;
  /** Förifylld fråga från en länk (`?q=`). Skickas aldrig automatiskt. */
  initialPrompt?: string;
}

type SubmitOpts = { attachments: ChatAttachment[]; model?: string };

// Modellvalet (§ 9.9) sparas per webbläsare — bekvämlighet, ingen datakälla
// (servern validerar alltid mot modellkatalogen i lib/ai/models.ts).
const MODEL_STORAGE_KEY = 'movexum-chat-model';

/** Sparat val — eller Auto när modellen inte längre finns hos Mistral. */
function readStoredModel(models: ModelMeta[]): string {
  try {
    const v = window.localStorage.getItem(MODEL_STORAGE_KEY) || '';
    if (v && !models.some((m) => m.id === v)) {
      window.localStorage.removeItem(MODEL_STORAGE_KEY);
      return '';
    }
    return v;
  } catch {
    return '';
  }
}

// Ett köat meddelande med all info som behövs för att köra det senare.
type QueuedTurn = { id: string; text: string; opts: SubmitOpts; displayText: string };

// Ett `step`-event från /api/chat/stream (AgentLoopStep, serialiserat).
type StepEvent = AgentActivityStep & { phase: 'start' | 'end'; id: string };

// Körtillstånd PER TRÅD — flera trådar kan ha varsin pågående turn samtidigt.
// Turer i olika trådar är oberoende server-side (varje turn laddar och sparar
// sin egen tråd-rad), så parallellitet är rent klient-tillstånd. Inom EN tråd
// gäller fortsatt kö-semantiken (en turn i taget, ordningen bevaras).
interface ConvState {
  messages: UiMessage[];
  /** Meddelandena är inlästa (skapad denna session eller hämtade från servern). */
  loaded: boolean;
  agentId: string | null;
  /** En turn förbereds (tråd skapas) — räknas som upptagen. */
  starting: boolean;
  streaming: boolean;
  liveSteps: LiveStep[];
  liveText: string;
  /** Modellens resonemang sedan senaste steget (statusraden). */
  liveThought: string;
  /** Lägesrad från servern medan turen förbereds. */
  liveStatus: string;
  /** Webbkällor som sökts fram hittills i den pågående turen. */
  liveSources: WebSearchSourceRef[];
  queue: QueuedTurn[];
  error: string | null;
  /** En turn blev klar medan tråden inte var öppen → grön prick tills den öppnas. */
  unread: boolean;
  /** Den inloggades tumme upp/ned per svar (nyckel = svarets `at`, § 9.10). */
  feedback: Record<string, ChatFeedbackState>;
}

// En pågående tur som går att stoppa.
interface RunningTurn {
  turnId: string;
  local: AbortController;
  stopped: boolean;
}

function newTurnId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

// Nyckel för den ännu inte sparade "Ny chatt"-konversationen. Migreras till
// det riktiga tråd-id:t när tråden skapats (kö + meddelanden följer med).
const DRAFT_KEY = '__draft__';

function emptyConv(): ConvState {
  return {
    messages: [],
    loaded: false,
    agentId: null,
    starting: false,
    streaming: false,
    liveSteps: [],
    liveText: '',
    liveThought: '',
    liveStatus: '',
    liveSources: [],
    queue: [],
    error: null,
    unread: false,
    feedback: {}
  };
}

/** Sätter (eller, med null, tar bort) betyget för ett svar. */
function withFeedback(
  map: Record<string, ChatFeedbackState>,
  messageAt: string,
  state: ChatFeedbackState | null
): Record<string, ChatFeedbackState> {
  const next = { ...map };
  if (state) next[messageAt] = state;
  else delete next[messageAt];
  return next;
}

/** Tråden kör (eller har köat) något — nya meddelanden i den köas. */
function isBusy(c?: ConvState | null): boolean {
  return !!c && (c.starting || c.streaming || c.queue.length > 0);
}

// ── Statusprickar per tråd (som Claude Code) ────────────────────────────────
// blå (pulserande) = agenten arbetar · gul = väntar på dig · orange = fel ·
// grön = klart, oläst svar. Movexum-paletten (§ 2.3) — aldrig röd.
type ThreadStatus = 'working' | 'action' | 'error' | 'done';

function statusFor(c?: ConvState): ThreadStatus | null {
  if (!c) return null;
  if (c.starting || c.streaming || c.queue.length > 0) return 'working';
  if (c.error) return 'error';
  const last = c.messages[c.messages.length - 1];
  if (last?.role === 'assistant' && (last.approval_request || last.meeting_request)) {
    return 'action';
  }
  if (c.unread) return 'done';
  return null;
}

const STATUS_DOT: Record<ThreadStatus, { cls: string; label: string }> = {
  working: { cls: 'bg-movexum-bla animate-pulse', label: 'Agenten arbetar' },
  action: { cls: 'bg-movexum-gul', label: 'Väntar på dig — godkännande eller möte' },
  error: { cls: 'bg-movexum-orange', label: 'Något gick fel — öppna chatten' },
  done: { cls: 'bg-movexum-gron', label: 'Klart — nytt svar att läsa' }
};

// Dokument i chatten (§ 64): senaste kända läge per dokument. En referens med
// högre (eller samma) version ersätter den som finns.
function mergeFileRefs(
  prev: Record<string, GeneratedFileRef>,
  refs: GeneratedFileRef[]
): Record<string, GeneratedFileRef> {
  let next = prev;
  for (const r of refs) {
    if (!r?.user_file_id) continue;
    const cur = next[r.user_file_id];
    if (cur && (cur.rev ?? 0) > (r.rev ?? 0)) continue;
    if (next === prev) next = { ...prev };
    next[r.user_file_id] = r;
  }
  return next;
}

function refsIn(messages: Array<{ generated_files?: GeneratedFileRef[] }>): GeneratedFileRef[] {
  return messages.flatMap((m) => m.generated_files ?? []);
}

function toUiMessages(messages: ToolRunMessage[]): UiMessage[] {
  return messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({
      role: m.role as 'user' | 'assistant',
      content: m.content,
      attachments:
        m.role === 'user' && m.chat_attachments && m.chat_attachments.length > 0
          ? m.chat_attachments.map((a) => ({
              name: a.name,
              mime: a.mime,
              kind: a.kind,
              truncated: a.truncated,
              text_dropped: a.text_dropped
            }))
          : undefined,
      generated_files: m.generated_files,
      visuals: m.visuals,
      steps: m.steps,
      actions: m.actions,
      approval_request: m.approval_request,
      meeting_request: m.meeting_request,
      sources: m.sources,
      stopped: m.stopped,
      model: m.role === 'assistant' ? m.model : undefined,
      at: m.at
    }));
}

export default function ChattWorkspace({
  greeting,
  assistantName,
  agents,
  connectors,
  activities,
  userRoles,
  initialThreads,
  models,
  initialAgentId = null,
  initialPrompt = ''
}: Props) {
  const [threads, setThreads] = useState<ThreadListResult>(initialThreads);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  // Alla konversationers körtillstånd, nycklat på tråd-id (eller DRAFT_KEY).
  // `convsRef` är sanningen (synkron åtkomst i körnings-callbacks som löper
  // parallellt); state speglar den för rendering.
  const [convs, setConvs] = useState<Record<string, ConvState>>({});
  // Pågående turer per tråd (för stoppknappen).
  const runningTurns = useRef(new Map<string, RunningTurn>());
  const [activeAgent, setActiveAgent] = useState<DashboardAgent | null>(
    () => (initialAgentId ? agents.find((a) => a.id === initialAgentId) || null : null)
  );

  // Länkens parametrar har gjort sitt (agent vald, rutan ifylld) — ta bort dem
  // ur adressfältet så att en omladdning eller ett bokmärke inte fyller rutan igen.
  useEffect(() => {
    if (!initialAgentId && !initialPrompt) return;
    try {
      window.history.replaceState(window.history.state, '', window.location.pathname);
    } catch {
      /* ignoreras — påverkar bara adressfältet */
    }
  }, [initialAgentId, initialPrompt]);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [rightOpen, setRightOpen] = useState(true);
  // Valt modell-id ('' = Auto). Läses från localStorage EFTER mount så servern
  // och klienten renderar samma initialvärde vid hydreringen (§ 9.9).
  const [model, setModel] = useState('');
  // Mötesläget (§ 34): null = stängt; objektet bär ev. förifyllnad/återupptag.
  const [meetingPanel, setMeetingPanel] = useState<MeetingInitial | null>(null);
  const [resumableMeetings, setResumableMeetings] = useState<ResumableMeeting[]>([]);
  // Dokument i chatten (§ 64): dokumentet som är öppet i panelen bredvid
  // chatten, och senaste läget för de dokument som förekommer i trådarna.
  const [openDoc, setOpenDoc] = useState<GeneratedFileRef | null>(null);
  const [fileOverrides, setFileOverrides] = useState<Record<string, GeneratedFileRef>>({});
  const openDocRef = useRef<GeneratedFileRef | null>(null);
  // Chattens andel av bredden när ett dokument är öppet bredvid (§ 64.6) —
  // dras med avdelaren och sparas per webbläsare (bekvämlighet, ingen datakälla).
  // null = standardbredden (ingen har dragit, eller dubbelklick på avdelaren).
  const splitRef = useRef<HTMLDivElement>(null);
  const [chatSplit, setChatSplit] = useState<number | null>(null);
  useEffect(() => {
    try {
      setChatSplit(parseStoredSplit(window.localStorage.getItem(CHAT_DOC_SPLIT_KEY)));
    } catch {
      /* localStorage kan vara avstängt — standardbredden gäller */
    }
  }, []);
  const commitChatSplit = useCallback((fraction: number | null) => {
    setChatSplit(fraction);
    try {
      if (fraction === null) window.localStorage.removeItem(CHAT_DOC_SPLIT_KEY);
      else window.localStorage.setItem(CHAT_DOC_SPLIT_KEY, fraction.toFixed(4));
    } catch {
      /* se ovan */
    }
  }, []);
  const docPanelRef = useRef<DocumentPanelHandle>(null);
  // Marknadsverktyget i chatten (§ 65): utskicket eller enkäten som är öppen
  // bredvid chatten. Ett dokument och en sådan post visas aldrig samtidigt.
  const [openItem, setOpenItem] = useState<ChatWorkItem | null>(null);
  const [itemReload, setItemReload] = useState(0);
  const openItemRef = useRef<ChatWorkItem | null>(null);
  const itemPanelRef = useRef<WorkItemPanelHandle>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const convsRef = useRef<Record<string, ConvState>>({});
  const activeThreadIdRef = useRef<string | null>(null);

  function updateConv(key: string, updater: (c: ConvState) => ConvState) {
    const cur = convsRef.current[key] ?? emptyConv();
    convsRef.current = { ...convsRef.current, [key]: updater(cur) };
    setConvs(convsRef.current);
  }

  function dropConv(key: string) {
    if (!(key in convsRef.current)) return;
    const next = { ...convsRef.current };
    delete next[key];
    convsRef.current = next;
    setConvs(next);
  }

  function setActive(id: string | null) {
    activeThreadIdRef.current = id;
    setActiveThreadId(id);
  }

  function showDoc(file: GeneratedFileRef | null) {
    openDocRef.current = file;
    setOpenDoc(file);
  }

  function showItem(item: ChatWorkItem | null) {
    openItemRef.current = item;
    setOpenItem(item);
  }

  // Sparar osparade ändringar i det som är öppet bredvid chatten. false = en
  // sparning gick inte (felet visas i panelen) — då byter vi inte bort den.
  async function savePanels(): Promise<boolean> {
    if (docPanelRef.current?.isDirty()) await docPanelRef.current.saveIfDirty();
    if (itemPanelRef.current?.isDirty()) return itemPanelRef.current.saveIfDirty();
    return true;
  }

  // Byter eller stänger dokumentet. Osparade ändringar sparas först, så inget
  // går förlorat när man klickar vidare.
  async function openFile(file: GeneratedFileRef) {
    if (openDocRef.current?.user_file_id === file.user_file_id) return;
    if (!(await savePanels())) return;
    showItem(null);
    showDoc(file);
  }

  // Öppnar ett utskick eller en enkät bredvid chatten (§ 65).
  async function openWorkItem(item: ChatWorkItem) {
    const cur = openItemRef.current;
    if (cur?.kind === item.kind && cur.id === item.id) return;
    if (!(await savePanels())) return;
    showDoc(null);
    showItem(item);
  }

  function closeDocOnLeave() {
    if (docPanelRef.current?.isDirty()) void docPanelRef.current.saveIfDirty();
    if (itemPanelRef.current?.isDirty()) void itemPanelRef.current.saveIfDirty();
    showDoc(null);
    showItem(null);
  }

  function rememberFiles(refs: GeneratedFileRef[]) {
    if (refs.length) setFileOverrides((prev) => mergeFileRefs(prev, refs));
  }

  // Korten i en äldre tur bär dokumentets läge från när det skapades — hämta
  // det aktuella (filnamn, förhandsbild, version) så de visar dokumentet som
  // det ser ut nu. Fail-soft: utan svar visas korten som de sparades.
  async function refreshFileRefs(messages: UiMessage[]) {
    const ids = Array.from(new Set(refsIn(messages).filter((f) => f.editable).map((f) => f.user_file_id)));
    if (!ids.length) return;
    try {
      const res = await fetch('/api/files/documents', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ids })
      });
      if (!res.ok) return;
      const body = (await res.json()) as { refs?: GeneratedFileRef[] };
      rememberFiles(body.refs ?? []);
    } catch {
      /* korten visas som de sparades */
    }
  }

  // En tur är klar: dokument som skapades eller ändrades i svaret öppnas i
  // panelen (på bred skärm) — som när man ber om ett dokument och får se det.
  function afterTurnFiles(threadId: string, messages: UiMessage[]) {
    const last = messages[messages.length - 1];
    const refs = last?.role === 'assistant' ? (last.generated_files ?? []) : [];
    if (!refs.length) return;
    rememberFiles(refs);
    const first = refs.find((f) => f.editable);
    if (!first || activeThreadIdRef.current !== threadId) return;
    const open = openDocRef.current;
    if (open?.user_file_id === first.user_file_id) return;
    if (docPanelRef.current?.isDirty()) return;
    if (!window.matchMedia('(min-width: 1024px)').matches) return;
    showItem(null);
    showDoc(first);
  }

  // En tur är klar: ett utskick eller en enkät som chatten skapade eller
  // ändrade visas bredvid chatten (§ 65). Är posten redan öppen läses den om;
  // osparade ändringar i panelen skrivs aldrig över.
  function afterTurnItems(threadId: string, messages: UiMessage[]) {
    const last = messages[messages.length - 1];
    if (last?.role !== 'assistant' || activeThreadIdRef.current !== threadId) return;
    const touched = (last.actions ?? [])
      .filter((a) => a.ok)
      .map((a) => chatWorkItemFromHref(a.href))
      .filter((i): i is ChatWorkItem => i !== null);
    if (!touched.length) return;
    const open = openItemRef.current;
    if (open && touched.some((t) => t.kind === open.kind && t.id === open.id)) {
      if (!itemPanelRef.current?.isDirty()) setItemReload((n) => n + 1);
      return;
    }
    if (itemPanelRef.current?.isDirty() || docPanelRef.current?.isDirty()) return;
    if (!window.matchMedia('(min-width: 1024px)').matches) return;
    showDoc(null);
    showItem(touched[touched.length - 1]!);
  }

  function afterTurn(threadId: string, messages: UiMessage[]) {
    afterTurnFiles(threadId, messages);
    afterTurnItems(threadId, messages);
  }

  const activeKey = activeThreadId ?? DRAFT_KEY;
  const activeConv = convs[activeKey];
  const streaming = activeConv?.streaming ?? false;
  const starting = activeConv?.starting ?? false;
  const queuedItems: QueuedItem[] = (activeConv?.queue ?? []).map((q) => ({
    id: q.id,
    content: q.displayText
  }));

  // Kastar ALDRIG (anropas fire-and-forget från många ställen): trådlistan är
  // dekorativ — vid stale deploy/nätverksglapp behåller vi den lista vi har.
  const refreshThreads = useCallback(async () => {
    try {
      const next = await listThreadsAction();
      setThreads(next);
    } catch (err) {
      console.error('[ChattWorkspace] kunde inte uppdatera trådlistan', err);
    }
  }, []);

  // Oavslutade möten (kraschad flik / ej sparad granskning) → återuppta-banner.
  // Kastar aldrig (körs i useEffect utan felhantering hos anroparen).
  const refreshResumableMeetings = useCallback(async () => {
    try {
      const res = await listResumableMeetingsAction();
      setResumableMeetings(res.meetings);
    } catch (err) {
      console.error('[ChattWorkspace] kunde inte lista oavslutade möten', err);
    }
  }, []);

  useEffect(() => {
    void refreshResumableMeetings();
  }, [refreshResumableMeetings]);

  useEffect(() => {
    setModel(readStoredModel(models));
  }, [models]);

  function changeModel(next: string) {
    const clean = models.some((m) => m.id === next) ? next : '';
    setModel(clean);
    try {
      if (clean) window.localStorage.setItem(MODEL_STORAGE_KEY, clean);
      else window.localStorage.removeItem(MODEL_STORAGE_KEY);
    } catch {
      /* privat läge / blockerad lagring — valet gäller ändå för sessionen */
    }
  }

  function closeMeetingPanel() {
    setMeetingPanel(null);
    void refreshResumableMeetings();
  }

  // "Föreslå uppgifter i chatten" efter ett sparat möte: skickas som en vanlig
  // user-tur (mänskligt klick — samma mönster som Godkänn-knappen, § 33).
  function sendMeetingPromptToChat(prompt: string) {
    submit(prompt, { attachments: [], model });
  }

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuFor(null);
    }
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);

  function cancelQueued(id: string) {
    updateConv(activeKey, (c) => ({ ...c, queue: c.queue.filter((q) => q.id !== id) }));
  }

  function newChat() {
    closeDocOnLeave();
    // Kön i en pågående tråd lever kvar (den är per tråd) — bara utkastet nollas.
    dropConv(DRAFT_KEY);
    setActive(null);
    setActiveAgent(null);
  }

  async function openThread(id: string) {
    setMenuFor(null);
    if (id !== activeThreadIdRef.current) closeDocOnLeave();
    setActive(id);
    // Öppnad → läst. (Gul "väntar på dig" härleds ur meddelandena och ligger
    // kvar tills godkännandet faktiskt besvaras.)
    updateConv(id, (c) => ({ ...c, unread: false }));
    const existing = convsRef.current[id];
    if (existing?.loaded) {
      // Tråden är redan i minnet (ev. mitt i en körning) — visa den direkt.
      setActiveAgent(existing.agentId ? agents.find((a) => a.id === existing.agentId) || null : null);
      return;
    }
    try {
      const res = await getThreadMessagesAction(id);
      if (res.error) {
        // `loaded` lämnas false så nästa klick på tråden försöker läsa igen.
        updateConv(id, (c) => ({ ...c, error: res.error! }));
        return;
      }
      const loadedMessages = toUiMessages(res.messages || []);
      updateConv(id, (c) => ({
        ...c,
        messages: loadedMessages,
        loaded: true,
        agentId: res.agent || null,
        unread: false,
        feedback: res.feedback ?? {}
      }));
      void refreshFileRefs(loadedMessages);
      setActiveAgent(res.agent ? agents.find((a) => a.id === res.agent) || null : null);
    } catch (err) {
      updateConv(id, (c) => ({
        ...c,
        error: actionErrorMessage(err, 'Kunde inte öppna chatten — försök igen.')
      }));
    }
  }

  function applyStep(threadId: string, ev: StepEvent) {
    updateConv(threadId, (c) => {
      // Ett verktygssteg startar → ev. text som strömmats innan dess var en
      // inledning före verktygsanropet, inte slutsvaret. Nolla den löpande
      // texten så bara det riktiga svaret (som strömmas EFTER stegen) blir kvar.
      const liveText = ev.phase === 'start' ? '' : c.liveText;
      if (ev.phase === 'start') {
        if (c.liveSteps.some((s) => s.id === ev.id)) return { ...c, liveText };
        return {
          ...c,
          liveText,
          // Ny runda: statusraden visar steget, och resonemanget börjar om.
          liveThought: '',
          liveStatus: '',
          liveSteps: [
            ...c.liveSteps,
            { id: ev.id, tool: ev.tool, label: ev.label, detail: ev.detail, running: true }
          ]
        };
      }
      return {
        ...c,
        liveText,
        liveSteps: c.liveSteps.map((s) =>
          s.id === ev.id ? { ...s, running: false, ok: ev.ok, result: ev.result, ms: ev.ms } : s
        )
      };
    });
  }

  // Icke-streamande fallback (server-action) om streaming inte är tillgänglig.
  // Returnerar true när svaret faktiskt landade i tråden.
  async function fallbackTurn(threadId: string, text: string, opts: SubmitOpts): Promise<boolean> {
    const res = await sendThreadMessageAction(threadId, text, {
      attachments: opts.attachments,
      model: opts.model || undefined,
      openDocumentId: openDocRef.current?.user_file_id,
      openWorkItem: openItemRef.current
    });
    if (res.error) {
      updateConv(threadId, (c) => ({ ...c, error: res.error! }));
      return false;
    }
    if (res.messages) {
      const msgs = toUiMessages(res.messages);
      updateConv(threadId, (c) => ({ ...c, messages: msgs, loaded: true }));
      afterTurn(threadId, msgs);
    }
    await refreshThreads();
    return true;
  }

  // Utkastet ("Ny chatt") har fått sitt tråd-id av servern: flytta utkastets
  // tillstånd (meddelanden, kö, pågående körning) till det riktiga id:t.
  function adoptDraftThread(id: string) {
    const draft = convsRef.current[DRAFT_KEY] ?? emptyConv();
    const next = {
      ...convsRef.current,
      [id]: { ...draft, starting: false, loaded: true, agentId: activeAgent?.id ?? null }
    };
    delete next[DRAFT_KEY];
    convsRef.current = next;
    setConvs(next);
    // Byt bara vy om användaren står kvar i utkastet — har hen hunnit öppna en
    // annan tråd fortsätter körningen i bakgrunden.
    if (activeThreadIdRef.current === null) setActive(id);
    void refreshThreads();
  }

  // `startKey` är tråd-id:t, eller DRAFT_KEY för en ny chatt. En ny chatt får
  // sin tråd skapad av /api/chat/stream (första händelsen i strömmen) — hela
  // skickavägen är alltså en vanlig fetch. Server actions byter id vid varje
  // deploy, och en flik som laddats före deployen kunde då inte starta en chatt
  // ("Server Action … was not found on the server").
  async function runStreamingTurn(startKey: string, text: string, opts: SubmitOpts) {
    let threadId = startKey;
    const realId = () => (threadId === DRAFT_KEY ? null : threadId);
    // Reserv utan strömning kräver en tråd — skapa den om strömmen aldrig hann.
    const fallback = async (): Promise<boolean> => {
      if (threadId === DRAFT_KEY) {
        const created = await createThreadAction(activeAgent?.id);
        if (created.error || !created.threadId) {
          updateConv(threadId, (c) => ({ ...c, error: created.error || 'Kunde inte skapa tråd.' }));
          return false;
        }
        adoptDraftThread(created.threadId);
        threadId = created.threadId;
      }
      return fallbackTurn(threadId, text, opts);
    };
    updateConv(threadId, (c) => ({
      ...c,
      streaming: true,
      liveSteps: [],
      liveText: '',
      liveThought: '',
      liveStatus: '',
      liveSources: []
    }));
    // true när assistentens svar landade (styr den gröna oläst-pricken).
    let landed = false;
    // Turens id gör den stoppbar (/api/chat/stop). `local` avbryter bara
    // läsningen här — används om servern inte hittar turen.
    const turn: RunningTurn = { turnId: newTurnId(), local: new AbortController(), stopped: false };
    runningTurns.current.set(startKey, turn);
    try {
      let res: Response;
      try {
        res = await fetch('/api/chat/stream', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          signal: turn.local.signal,
          body: JSON.stringify({
            turnId: turn.turnId,
            threadId: realId() ?? undefined,
            agentId: activeAgent?.id,
            text,
            attachments: opts.attachments,
            model: opts.model || undefined,
            // Dokumentet i panelen (§ 64) — "ändra bild 3" gäller det.
            openDocumentId: openDocRef.current?.user_file_id,
            // Utskicket/enkäten i panelen (§ 65) — "gör ämnesraden kortare" gäller det.
            openWorkItem: openItemRef.current ?? undefined
          })
        });
      } catch {
        if (turn.stopped) return;
        // Nätverks-/uppkopplingsfel → degradera till server-action.
        landed = await fallback();
        return;
      }

      if (!res.ok || !res.body) {
        if (res.status >= 500) {
          landed = await fallback();
        } else {
          let msg = 'Kunde inte hämta svar just nu — försök igen.';
          try {
            const j = (await res.json()) as { error?: string };
            if (j?.error) msg = j.error;
          } catch {
            /* behåll default */
          }
          updateConv(threadId, (c) => ({ ...c, error: msg }));
        }
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let gotFinal = false;
      let gotError = false;

      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let ev: Record<string, unknown>;
          try {
            ev = JSON.parse(line) as Record<string, unknown>;
          } catch {
            continue;
          }
          if (ev.type === 'thread') {
            if (threadId === DRAFT_KEY && typeof ev.threadId === 'string' && ev.threadId) {
              adoptDraftThread(ev.threadId);
              threadId = ev.threadId;
              runningTurns.current.delete(startKey);
              runningTurns.current.set(threadId, turn);
            }
          } else if (ev.type === 'step') {
            applyStep(threadId, ev as unknown as StepEvent);
          } else if (ev.type === 'thinking') {
            const delta = ev.delta;
            if (typeof delta === 'string' && delta) {
              // Bara slutet behövs för statusraden.
              updateConv(threadId, (c) => ({ ...c, liveThought: (c.liveThought + delta).slice(-600) }));
            }
          } else if (ev.type === 'status') {
            if (typeof ev.text === 'string') {
              const text = ev.text.slice(0, 160);
              updateConv(threadId, (c) => ({ ...c, liveStatus: text }));
            }
          } else if (ev.type === 'sources') {
            const sources = parseLiveSources(ev.sources);
            updateConv(threadId, (c) => ({ ...c, liveSources: sources }));
          } else if (ev.type === 'token') {
            const delta = ev.delta;
            if (typeof delta === 'string' && delta) {
              updateConv(threadId, (c) => ({ ...c, liveText: c.liveText + delta }));
            }
          } else if (ev.type === 'final') {
            gotFinal = true;
            landed = true;
            // Persisterade meddelandet ersätter den live-strömmade texten —
            // nolla liveText så svaret inte visas dubbelt en kort stund.
            if (Array.isArray(ev.messages)) {
              const msgs = toUiMessages(ev.messages as ToolRunMessage[]);
              const warning = typeof ev.warning === 'string' ? ev.warning : null;
              updateConv(threadId, (c) => ({
                ...c,
                liveText: '',
                messages: msgs,
                loaded: true,
                // Svaret visas, men kunde inte sparas — säg det.
                error: warning ?? c.error
              }));
              afterTurn(threadId, msgs);
            } else {
              updateConv(threadId, (c) => ({ ...c, liveText: '' }));
            }
          } else if (ev.type === 'error') {
            gotError = true;
            updateConv(threadId, (c) => ({
              ...c,
              error: typeof ev.error === 'string' ? (ev.error as string) : 'Kunde inte hämta svar just nu — försök igen.'
            }));
          }
        }
      }

      // Strömmen stängdes utan ett slutgiltigt meddelande (t.ex. proxy bröt
      // anslutningen) — turen kan ändå ha sparats server-side, så ladda om.
      const savedId = realId();
      if (!gotFinal && !gotError && savedId) {
        const msgs = await getThreadMessagesAction(savedId).catch(() => null);
        if (msgs?.messages) {
          landed = true;
          const reloaded = toUiMessages(msgs.messages);
          updateConv(threadId, (c) => ({ ...c, messages: reloaded, loaded: true }));
          afterTurn(threadId, reloaded);
        }
      }
      await refreshThreads();
    } catch (err) {
      if (turn.stopped) {
        // Läsningen avbröts här för att servern inte hittade turen. Den kan
        // ändå ha körts klart och sparats — läs in tråden som den är.
        const savedId = realId();
        const msgs = savedId ? await getThreadMessagesAction(savedId).catch(() => null) : null;
        if (msgs?.messages) {
          const reloaded = toUiMessages(msgs.messages);
          updateConv(threadId, (c) => ({ ...c, messages: reloaded, loaded: true }));
        }
        return;
      }
      // Oväntat fel mitt i turen (t.ex. avbruten läsning, stale deploy i
      // fallbackTurn) — visa ett fel i tråden i stället för att tyst lämna
      // den hängande.
      console.error('[ChattWorkspace] chatturen misslyckades', err);
      updateConv(threadId, (c) => ({
        ...c,
        error: c.error || actionErrorMessage(err, 'Kunde inte hämta svar just nu — försök igen.')
      }));
    } finally {
      runningTurns.current.delete(threadId);
      runningTurns.current.delete(startKey);
      const inactive = activeThreadIdRef.current !== threadId;
      updateConv(threadId, (c) => ({
        ...c,
        streaming: false,
        liveSteps: [],
        liveText: '',
        liveThought: '',
        liveStatus: '',
        liveSources: [],
        // Blev klar i bakgrunden → grön prick tills tråden öppnas.
        unread: landed && inactive ? true : c.unread
      }));
      // Turen klar → kör nästa köade meddelande i samma tråd. Andra trådars
      // körningar är oberoende och påverkas inte.
      runNext(threadId);
    }
  }

  // Stoppknappen: be servern avbryta turen. Det som hunnit göras sparas och
  // kommer tillbaka som ett vanligt slutmeddelande ("Stoppat av dig"). Hittar
  // servern inte turen (redan klar, eller i en annan container) slutar vi
  // lyssna här; turen körs då klart och finns i tråden när den öppnas igen.
  async function stopTurn(key: string) {
    const turn = runningTurns.current.get(key);
    if (!turn || turn.stopped) return;
    turn.stopped = true;
    updateConv(key, (c) => ({ ...c, liveStatus: 'Stoppar', liveThought: '' }));
    let found = false;
    try {
      const res = await fetch('/api/chat/stop', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ turnId: turn.turnId })
      });
      found = res.ok && ((await res.json()) as { stopped?: boolean }).stopped === true;
    } catch {
      /* faller igenom till lokalt avbrott */
    }
    if (!found) turn.local.abort();
  }

  // Kör nästa köade meddelande i EN tråd om den inte redan kör något.
  function runNext(threadId: string) {
    const conv = convsRef.current[threadId];
    if (!conv) return;
    if (conv.starting || conv.streaming) return;
    const next = conv.queue[0];
    if (!next) return;
    updateConv(threadId, (c) => ({ ...c, queue: c.queue.slice(1) }));
    runTurn(threadId, next);
  }

  // Visar användarmeddelandet i transkriptet och kör turen (streaming/djupt).
  function runTurn(threadId: string, item: QueuedTurn) {
    updateConv(threadId, (c) => ({
      ...c,
      messages: [
        ...c.messages,
        {
          role: 'user',
          content: item.displayText,
          attachments:
            item.opts.attachments.length > 0
              ? item.opts.attachments.map((a) => ({
                  name: a.name,
                  mime: a.mime,
                  kind: a.kind,
                  truncated: a.truncated
                }))
              : undefined
        }
      ],
      error: null,
      unread: false
    }));
    void runStreamingTurn(threadId, item.text, item.opts);
  }

  async function dispatchSubmit(item: QueuedTurn) {
    // Osparade ändringar i det öppna dokumentet sparas innan meddelandet går
    // iväg — annars läser chatten en äldre version än den användaren ser.
    if (docPanelRef.current?.isDirty()) await docPanelRef.current.saveIfDirty();
    if (itemPanelRef.current?.isDirty()) await itemPanelRef.current.saveIfDirty();
    // En ny chatt körs under utkastets nyckel tills servern gett den ett id.
    const key = activeThreadIdRef.current ?? DRAFT_KEY;
    updateConv(key, (c) => ({ ...c, error: null, loaded: key === DRAFT_KEY ? true : c.loaded }));
    if (isBusy(convsRef.current[key])) {
      updateConv(key, (c) => ({ ...c, queue: [...c.queue, item] }));
      return;
    }
    runTurn(key, item);
  }

  function submit(text: string, opts: SubmitOpts) {
    const displayText =
      text || (opts.attachments.length === 1 ? '(bilaga skickad)' : '(bilagor skickade)');
    const item: QueuedTurn = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      text,
      opts,
      displayText
    };
    void dispatchSubmit(item);
  }

  // Tumme upp/ned på ett svar (§ 9.10). Vanlig fetch mot en route handler —
  // fungerar även i en flik som laddades före en deploy (§ 17.8). Betyget
  // visas direkt och tas tillbaka om servern säger nej.
  async function rateMessage(
    messageAt: string,
    rating: ChatFeedbackRating | 'clear',
    reason?: string
  ): Promise<string | null> {
    const threadId = activeThreadIdRef.current;
    if (!threadId) return 'Chatten är inte sparad än — försök igen om en stund.';
    const previous = convsRef.current[threadId]?.feedback?.[messageAt] ?? null;
    const optimistic = rating === 'clear' ? null : { rating, reason: reason || undefined };
    updateConv(threadId, (c) => ({ ...c, feedback: withFeedback(c.feedback, messageAt, optimistic) }));
    const revert = (message: string) => {
      updateConv(threadId, (c) => ({ ...c, feedback: withFeedback(c.feedback, messageAt, previous) }));
      return message;
    };
    let res: Response;
    try {
      res = await fetch('/api/chat/feedback', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ threadId, messageAt, rating, reason })
      });
    } catch {
      return revert('Kunde inte spara feedbacken — kontrollera anslutningen och försök igen.');
    }
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      error?: string;
      feedback?: ChatFeedbackState | null;
    } | null;
    if (!res.ok || !data?.ok) {
      return revert(data?.error || 'Kunde inte spara feedbacken. Försök igen.');
    }
    updateConv(threadId, (c) => ({
      ...c,
      feedback: withFeedback(c.feedback, messageAt, data.feedback ?? null)
    }));
    return null;
  }

  // Svar på agentens godkännandefråga (§ 33): skickas som en vanlig user-tur
  // ("Godkänn"/"Avbryt") så beslutet syns i transkriptet och persisteras i
  // tråden — agenten utför (eller avstår) i nästa svar.
  function onApproval(approved: boolean) {
    submit(approved ? 'Godkänn' : 'Avbryt', {
      attachments: [],
      model
    });
  }

  async function onDownload(file: GeneratedFileRef) {
    try {
      const res = await getFileDownloadUrlAction(file.user_file_id);
      if (res.url) {
        window.open(res.url, '_blank', 'noopener,noreferrer');
      } else {
        updateConv(activeKey, (c) => ({ ...c, error: res.error || 'Kunde inte hämta filen.' }));
      }
    } catch (err) {
      updateConv(activeKey, (c) => ({
        ...c,
        error: actionErrorMessage(err, 'Kunde inte hämta filen — försök igen.')
      }));
    }
  }

  async function doRename(item: ThreadListItem) {
    setMenuFor(null);
    const title = window.prompt('Byt namn på chatten', item.title);
    if (title == null) return;
    try {
      await renameThreadAction(item.id, title);
    } catch (err) {
      updateConv(activeKey, (c) => ({
        ...c,
        error: actionErrorMessage(err, 'Kunde inte byta namn på chatten.')
      }));
    }
    await refreshThreads();
  }

  async function doPin(item: ThreadListItem) {
    setMenuFor(null);
    try {
      await pinThreadAction(item.id, !item.pinned);
    } catch (err) {
      updateConv(activeKey, (c) => ({
        ...c,
        error: actionErrorMessage(err, 'Kunde inte fästa chatten.')
      }));
    }
    await refreshThreads();
  }

  async function doArchive(item: ThreadListItem) {
    setMenuFor(null);
    try {
      await archiveThreadAction(item.id, item.status !== 'archived');
    } catch (err) {
      updateConv(activeKey, (c) => ({
        ...c,
        error: actionErrorMessage(err, 'Kunde inte arkivera chatten.')
      }));
    }
    await refreshThreads();
  }

  async function doDelete(item: ThreadListItem) {
    setMenuFor(null);
    if (!window.confirm(`Radera chatten "${item.title}"? Den tas bort från listan (mjuk radering).`)) {
      return;
    }
    try {
      await deleteThreadAction(item.id);
      dropConv(item.id);
      if (activeThreadId === item.id) newChat();
    } catch (err) {
      updateConv(activeKey, (c) => ({
        ...c,
        error: actionErrorMessage(err, 'Kunde inte radera chatten.')
      }));
    }
    await refreshThreads();
  }

  function ThreadRow({ item }: { item: ThreadListItem }) {
    const selected = item.id === activeThreadId;
    const status = statusFor(convs[item.id]);
    return (
      <div
        className={`group relative flex items-center gap-1 rounded-xl px-2 py-1.5 text-[13px] transition ${
          selected ? 'bg-canvas-muted text-foreground' : 'text-foreground-muted hover:bg-canvas-subtle'
        }`}
      >
        <button
          type="button"
          onClick={() => void openThread(item.id)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {status && (
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[status].cls}`}
              title={STATUS_DOT[status].label}
              aria-label={STATUS_DOT[status].label}
            />
          )}
          {item.pinned && <Icon name="star" size={11} />}
          <span className="truncate">{item.title}</span>
        </button>
        <button
          type="button"
          onClick={() => setMenuFor((cur) => (cur === item.id ? null : item.id))}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-foreground-muted transition hover:bg-canvas-muted hover:text-foreground"
          aria-label="Fler val (byt namn, fäst, arkivera, radera)"
          aria-haspopup="menu"
          aria-expanded={menuFor === item.id}
        >
          <Icon name="more" size={16} fill="currentColor" />
        </button>
        {menuFor === item.id && (
          <div
            ref={menuRef}
            className="absolute right-1 top-8 z-10 w-40 overflow-hidden rounded-xl border border-default bg-surface py-1 text-[13px] shadow-md shadow-movexum-svart/10"
          >
            <button type="button" onClick={() => doRename(item)} className="flex w-full items-center gap-2 px-3 py-1.5 text-foreground transition hover:bg-canvas-subtle">
              <Icon name="doc" size={12} /> Byt namn
            </button>
            <button type="button" onClick={() => doPin(item)} className="flex w-full items-center gap-2 px-3 py-1.5 text-foreground transition hover:bg-canvas-subtle">
              <Icon name="star" size={12} /> {item.pinned ? 'Ta bort fäst' : 'Fäst'}
            </button>
            <button type="button" onClick={() => doArchive(item)} className="flex w-full items-center gap-2 px-3 py-1.5 text-foreground transition hover:bg-canvas-subtle">
              <Icon name="inbox" size={12} /> {item.status === 'archived' ? 'Återställ' : 'Arkivera'}
            </button>
            <button type="button" onClick={() => doDelete(item)} className="flex w-full items-center gap-2 px-3 py-1.5 text-movexum-morkorange transition hover:bg-movexum-pastell-orange">
              <Icon name="close" size={12} /> Radera
            </button>
          </div>
        )}
      </div>
    );
  }

  function Section({ label, items }: { label: string; items: ThreadListItem[] }) {
    if (items.length === 0) return null;
    return (
      <div className="mb-3">
        <p className="px-2 pb-1 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-foreground-subtle">
          {label}
        </p>
        <div className="flex flex-col gap-0.5">
          {items.map((i) => (
            <ThreadRow key={i.id} item={i} />
          ))}
        </div>
      </div>
    );
  }

  const hasThreads =
    threads.pinned.length + threads.active.length + threads.archived.length > 0;

  // Antal trådar med en pågående körning — visas i sidopanelens sidfot så det
  // syns att andra chattar arbetar även när man står i en annan.
  const workingCount = Object.entries(convs).filter(
    ([key, c]) => key !== DRAFT_KEY && (c.starting || c.streaming || c.queue.length > 0)
  ).length;

  return (
    <div ref={splitRef} className="flex min-h-0 flex-1" style={{ '--mx-chat-w': chatSplit === null ? CHAT_DOC_SPLIT_DEFAULT_CSS : `${(chatSplit * 100).toFixed(3)}%` } as React.CSSProperties}>
      {meetingPanel && (
        <MeetingMode
          initial={meetingPanel}
          onClose={closeMeetingPanel}
          onSendToChat={sendMeetingPromptToChat}
        />
      )}
      <div
        className={`relative flex min-h-0 min-w-0 flex-col ${
          openDoc || openItem ? 'flex-1 lg:min-w-[300px] lg:flex-[0_1_var(--mx-chat-w)]' : 'flex-1'
        }`}
      >
        {resumableMeetings.length > 0 && !meetingPanel && (
          <div className="flex items-center justify-between gap-3 border-b border-default bg-movexum-pastell-gul px-4 py-2">
            <p className="min-w-0 truncate text-[12.5px] text-movexum-morkgul">
              <span className="font-semibold">Oavslutat möte:</span>{' '}
              {resumableMeetings[0].title} ({resumableMeetings[0].segmentCount} transkriberade
              segment). Osparade möten raderas efter 7 dagar.
            </p>
            <button
              type="button"
              onClick={() => setMeetingPanel({ resumeMeetingId: resumableMeetings[0].id })}
              className="shrink-0 rounded-lg bg-movexum-morkgul px-3 py-1 text-[12px] font-medium text-movexum-vit transition hover:opacity-90"
            >
              Återuppta granskningen
            </button>
          </div>
        )}
        <DashboardChat
          greeting={greeting}
          assistantName={assistantName}
          agents={agents}
          connectors={connectors}
          activities={activities}
          userRoles={userRoles}
          initialInput={initialPrompt}
          messages={activeConv?.messages ?? []}
          isPending={streaming || starting}
          error={activeConv?.error ?? null}
          activeAgent={activeAgent}
          model={model}
          models={models}
          onModelChange={changeModel}
          liveSteps={activeConv?.liveSteps ?? []}
          liveText={activeConv?.liveText ?? ''}
          liveThought={activeConv?.liveThought ?? ''}
          liveStatus={activeConv?.liveStatus ?? ''}
          liveSources={activeConv?.liveSources ?? []}
          onStop={streaming ? () => void stopTurn(activeThreadId ?? DRAFT_KEY) : undefined}
          queued={queuedItems}
          resetSignal={activeThreadId ?? 'new'}
          onPickAgent={setActiveAgent}
          onReset={newChat}
          onSubmit={(text, opts) => submit(text, { ...opts, model })}
          onDownload={onDownload}
          onOpenFile={(f) => void openFile(f)}
          fileOverrides={fileOverrides}
          openFileId={openDoc?.user_file_id ?? null}
          onOpenWorkItem={(item) => void openWorkItem(item)}
          openWorkItem={openItem}
          onCancelQueued={cancelQueued}
          onApproval={onApproval}
          feedback={activeThreadId ? activeConv?.feedback : undefined}
          onFeedback={activeThreadId ? rateMessage : undefined}
          onOpenMeeting={() => setMeetingPanel({})}
          onStartMeeting={(req: MeetingRequestRef) =>
            setMeetingPanel({
              kind: req.kind,
              startupId: req.startup_id,
              startupName: req.startup_name,
              counterpart: req.counterpart,
              title: req.title
            })
          }
        />
        {!rightOpen && !openDoc && !openItem && (
          <button
            type="button"
            onClick={() => setRightOpen(true)}
            className="absolute right-3 top-3 z-10 hidden h-8 w-8 items-center justify-center rounded-lg border border-default bg-surface text-foreground-subtle transition hover:bg-canvas-muted hover:text-foreground md:flex"
            title="Visa trådar"
            aria-label="Visa trådar"
          >
            <Icon name="panel-right" size={14} />
          </button>
        )}
      </div>

      {(openDoc || openItem) && (
        <SplitHandle
          containerRef={splitRef}
          cssVar="--mx-chat-w"
          value={chatSplit}
          limits={CHAT_DOC_SPLIT}
          onCommit={commitChatSplit}
          label="Bredd på chatten bredvid panelen"
          className="hidden lg:block"
        />
      )}
      {openDoc && (
        <DocumentPanel
          key={openDoc.user_file_id}
          ref={docPanelRef}
          file={fileOverrides[openDoc.user_file_id] ?? openDoc}
          remoteRev={fileOverrides[openDoc.user_file_id]?.rev}
          chatBusy={streaming || starting}
          onClose={() => showDoc(null)}
          onSaved={(ref) => rememberFiles([ref])}
        />
      )}

      {openItem && !openDoc && (
        <WorkItemPanel
          key={`${openItem.kind}:${openItem.id}`}
          ref={itemPanelRef}
          item={openItem}
          reloadToken={itemReload}
          onClose={() => showItem(null)}
          onOpen={(item) => showItem(item)}
        />
      )}

      {rightOpen && !openDoc && !openItem && (
        <aside className="hidden w-64 shrink-0 flex-col border-l border-default bg-canvas-subtle md:flex">
          <div className="flex items-center gap-2 p-3">
            <button
              type="button"
              onClick={newChat}
              className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-default bg-surface px-3 py-2 text-[13px] font-medium text-foreground transition hover:border-strong hover:shadow-sm hover:shadow-movexum-svart/5"
            >
              <Icon name="plus" size={14} />
              Ny chatt
            </button>
            <button
              type="button"
              onClick={() => setRightOpen(false)}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-foreground-subtle transition hover:bg-canvas-muted hover:text-foreground"
              title="Stäng"
              aria-label="Stäng trådar"
            >
              <Icon name="x" size={13} />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
            {!hasThreads ? (
              <p className="px-2 py-6 text-center text-[12px] text-foreground-subtle">
                Inga sparade chattar än. Dina konversationer hamnar här.
              </p>
            ) : (
              <>
                <Section label="Fäst" items={threads.pinned} />
                <Section label="Senaste" items={threads.active} />
                <Section label="Arkiverade" items={threads.archived} />
              </>
            )}
          </div>
          {/* Förklaring av statusprickarna — flera chattar kan arbeta parallellt. */}
          <div className="border-t border-default px-3 py-2.5">
            {workingCount > 0 && (
              <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-foreground-muted">
                <span className="h-2 w-2 animate-pulse rounded-full bg-movexum-bla" aria-hidden />
                {workingCount === 1 ? '1 chatt arbetar' : `${workingCount} chattar arbetar`}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-foreground-subtle">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-movexum-bla" aria-hidden /> Arbetar
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-movexum-gul" aria-hidden /> Väntar på dig
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-movexum-gron" aria-hidden /> Klart
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-movexum-orange" aria-hidden /> Fel
              </span>
            </div>
          </div>
        </aside>
      )}
    </div>
  );
}
