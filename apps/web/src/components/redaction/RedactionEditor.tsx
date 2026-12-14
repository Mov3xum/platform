'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  DEFAULT_REDACTION_BASIS,
  DEFAULT_REDACTION_DPI,
  REDACTION_BASES,
  REDACTION_BASIS_HINTS,
  REDACTION_BASIS_LABELS,
  REDACTION_DPI_LABELS,
  REDACTION_DPI_OPTIONS,
  REDACTION_MAX_MASKS,
  REDACTION_MAX_PAGE_PNG_BYTES,
  REDACTION_SUGGESTION_CATEGORY_LABELS,
  buildRedactionLines,
  chunkRedactionLines,
  formatPageRanges,
  maskFromSuggestion,
  masksForPage,
  mergeRedactionSuggestions,
  redactionRectForRange,
  redactionRenderScale,
  summarizeRedactionMasks,
  summarizeRedactionSuggestions,
  type RedactionAiFinding,
  type RedactionBasis,
  type RedactionClaimView,
  type RedactionDpi,
  type RedactionMask,
  type RedactionSuggestion,
  type RedactionSuggestionCategory,
  type RedactionTextLine
} from '@platform/shared';
import { Icon } from '@/components/proto';
import { MaskLayer, type MaskRect } from './MaskLayer';
import { PdfPageView } from './PdfPageView';
import {
  canvasToPng,
  findTextOnPage,
  openPdf,
  readPageTextItems,
  renderPage,
  type OpenedPdf,
  type TextHit
} from './pdf-client';
import { apiJson, inputClass, btnGhost, btnPrimary, Notice, SidePanel } from './ui';
import { SplitHandle } from '@/components/SplitHandle';
import { parseStoredSplit, type SplitLimits } from '@/lib/split-pane';
import { MaskListPanel } from './MaskListPanel';
import { ClaimsPanel } from './ClaimsPanel';
import { InstructionsPanel } from './InstructionsPanel';
import { AssistantPanel } from './AssistantPanel';

export interface EditorRedaction {
  id: string;
  title: string;
  pageCount: number;
  masks: RedactionMask[];
  /** AI-förslag som väntar eller har avvisats (§ 71.7). */
  suggestions: RedactionSuggestion[];
  /** AI-förslag är påslagna i miljön. */
  aiEnabled: boolean;
  /** Senaste gången texten skickades till AI-tjänsten (ISO), eller tomt. */
  aiSuggestedAt: string;
  /** Anbudsgivarens sekretessbegäran (§ 71.9) — aldrig hela texten, bara en början. */
  claims: RedactionClaimView[];
  /** Handläggarens instruktioner till AI-förslagen och assistenten (§ 71.11). */
  instructions: string;
  /** Lagtextens version som assistenten svarar ur (§ 71.8). */
  lawVersion: string;
  canManage: boolean;
  sharedWith: string[];
}

interface Snapshot {
  masks: RedactionMask[];
  suggestions: RedactionSuggestion[];
}

interface AiRun {
  done: number;
  total: number;
  page: number;
  found: number;
  /** Omgångar som just nu väntar på svar. */
  active: number;
  /** En rad om läget när något dröjer ("AI-tjänsten är upptagen, försöker igen"). */
  waiting: string;
}

interface AiNote {
  added: number;
  unreadable: number[];
  rotated: number;
  unplaced: number;
  cancelled: boolean;
}

// Två omgångar åt gången: fler ger oftare "överbelastad" hos AI-tjänsten.
const AI_PARALLEL = 2;
/** Så länge väntar webbläsaren på EN omgång innan den försöker igen. */
const AI_REQUEST_TIMEOUT_MS = 135_000;

/** Dokumentet | panelen: båda ska gå att använda på sin minsta bredd (§ 71.10). */
const MASK_SPLIT: SplitLimits = { minFirst: 360, minSecond: 320 };
const MASK_SPLIT_KEY = 'movexum-mask-split';
const MASK_SPLIT_DEFAULT_CSS = 'calc(100% - 392px)';

const ZOOMS = [0.75, 1, 1.25, 1.5, 2] as const;
const MAX_HITS_SHOWN = 150;

function newMaskId(): string {
  return `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function newSuggestionId(): string {
  return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function swedishTime(iso: string): string {
  try {
    return new Date(iso.includes('T') ? iso : iso.replace(' ', 'T')).toLocaleString('sv-SE', {
      timeZone: 'Europe/Stockholm',
      dateStyle: 'short',
      timeStyle: 'short'
    });
  } catch {
    return iso.slice(0, 16);
  }
}

function hitCovered(hit: TextHit, masks: readonly RedactionMask[]): boolean {
  if (hit.w <= 0) return false;
  const cx = hit.x + hit.w / 2;
  const cy = hit.y + hit.h / 2;
  return masks.some((m) => m.page === hit.page && cx >= m.x && cx <= m.x + m.w && cy >= m.y && cy <= m.y + m.h);
}

type SaveState = 'saved' | 'dirty' | 'saving' | 'error';

interface ExportProgress {
  page: number;
  total: number;
  phase: 'pages' | 'building';
}

/**
 * Maskningseditorn (CLAUDE.md § 71). Sidorna ritas i webbläsaren; rutorna
 * sparas löpande. "Skapa maskad fil" renderar varje sida till en bild och
 * skickar den till servern, som själv målar över rutorna, bygger filen av
 * bara pixlar och kontrollerar resultatet innan något sparas.
 */
export function RedactionEditor({
  redaction,
  colleagues
}: {
  redaction: EditorRedaction;
  colleagues: { id: string; name: string }[];
}) {
  const router = useRouter();
  const fileUrl = `/api/procurements/redactions/${redaction.id}/file?kind=original`;
  const apiBase = `/api/procurements/redactions/${redaction.id}`;

  const [pdf, setPdf] = useState<OpenedPdf | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [masks, setMasksRaw] = useState<RedactionMask[]>(redaction.masks);
  const [suggestions, setSuggestionsRaw] = useState<RedactionSuggestion[]>(redaction.suggestions);
  // Förslagen skickas med när de har ändrats här (godkänt, avvisat, nya från AI).
  const suggestionsTouched = useRef(false);
  const history = useRef<Snapshot[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedSuggestionId, setSelectedSuggestionId] = useState<string | null>(null);
  const [aiRun, setAiRun] = useState<AiRun | null>(null);
  const [aiNote, setAiNote] = useState<AiNote | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiFrom, setAiFrom] = useState(1);
  const [aiTo, setAiTo] = useState(redaction.pageCount);
  const [aiLast, setAiLast] = useState(redaction.aiSuggestedAt);
  const [showDismissed, setShowDismissed] = useState(false);
  const cancelAi = useRef(false);
  const aiAbort = useRef<AbortController | null>(null);
  const [aiSeconds, setAiSeconds] = useState(0);
  const [tab, setTab] = useState<'mask' | 'assistant'>('mask');
  const [claims, setClaims] = useState<RedactionClaimView[]>(redaction.claims);
  const [instructions, setInstructions] = useState(redaction.instructions);
  /** Sparar osparade instruktioner — anropas innan text skickas till AI:n. */
  const instructionsSave = useRef<(() => Promise<boolean>) | null>(null);
  const saveInstructionsFirst = useCallback(async () => (instructionsSave.current ? instructionsSave.current() : true), []);
  const editInstructions = useCallback(() => {
    setTab('mask');
    requestAnimationFrame(() => document.getElementById('mask-instructions')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  }, []);
  // Dokumentets andel av bredden (dragbar avdelare) och helskärm.
  const [split, setSplit] = useState<number | null>(null);
  const [full, setFull] = useState(false);
  const splitRef = useRef<HTMLDivElement>(null);
  const [basis, setBasis] = useState<RedactionBasis>(DEFAULT_REDACTION_BASIS);
  const [solid, setSolid] = useState(false);
  // Pekskärm: ett finger rullar sidan tills ritläget slås på.
  const [hasTouch, setHasTouch] = useState(false);
  const [touchDraw, setTouchDraw] = useState(false);
  useEffect(() => {
    setHasTouch(typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0);
  }, []);
  const [zoom, setZoom] = useState<number>(1);
  const [columnWidth, setColumnWidth] = useState(800);
  const [currentPage, setCurrentPage] = useState(1);
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [dpi, setDpi] = useState<RedactionDpi>(DEFAULT_REDACTION_DPI);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const cancelExport = useRef(false);
  const [term, setTerm] = useState('');
  const [hits, setHits] = useState<TextHit[] | null>(null);
  // Maska hela raden träffen står på — inte bara det sökta ordet.
  const [wholeLine, setWholeLine] = useState(false);
  const [searching, setSearching] = useState(false);
  const [shared, setShared] = useState<string[]>(redaction.sharedWith);
  const [shareState, setShareState] = useState<string | null>(null);

  const columnRef = useRef<HTMLDivElement>(null);
  const masksRef = useRef(masks);
  masksRef.current = masks;
  const suggestionsRef = useRef(suggestions);
  suggestionsRef.current = suggestions;

  /* ── Ladda originalet ─────────────────────────────────────────────── */
  useEffect(() => {
    let cancelled = false;
    let opened: OpenedPdf | null = null;
    (async () => {
      try {
        const res = await fetch(fileUrl, { cache: 'no-store' });
        if (!res.ok) throw new Error('Originalet kunde inte hämtas.');
        opened = await openPdf(await res.arrayBuffer());
        if (cancelled) {
          void opened.doc.destroy();
          return;
        }
        setPdf(opened);
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : 'Originalet kunde inte öppnas.');
      }
    })();
    return () => {
      cancelled = true;
      if (opened) void opened.doc.destroy();
    };
  }, [fileUrl]);

  /* ── Sidbredd ─────────────────────────────────────────────────────── */
  useEffect(() => {
    const el = columnRef.current;
    if (!el) return;
    const measure = () => setColumnWidth(Math.max(280, Math.min(el.clientWidth - 24, 1800)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const pageWidth = Math.round(columnWidth * zoom);

  /* ── Delad yta: dokumentet | panelen (§ 71.10) ────────────────────── */
  useEffect(() => {
    try {
      setSplit(parseStoredSplit(window.localStorage.getItem(MASK_SPLIT_KEY)));
    } catch {
      /* ingen lagring — standardbredden gäller */
    }
  }, []);
  const commitSplit = useCallback((fraction: number | null) => {
    setSplit(fraction);
    try {
      if (fraction === null) window.localStorage.removeItem(MASK_SPLIT_KEY);
      else window.localStorage.setItem(MASK_SPLIT_KEY, fraction.toFixed(4));
    } catch {
      /* bekvämlighet, ingen datakälla */
    }
  }, []);
  // Helskärm: Esc lämnar, och sidan bakom ska inte rulla.
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFull(false);
    };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [full]);

  /* ── Sidornas text (delas av AI-förslagen och assistenten) ────────── */
  const pageLines = useRef(new Map<number, { lines: RedactionTextLine[]; rotated: number }>());
  const readPageLines = useCallback(
    async (n: number): Promise<{ lines: RedactionTextLine[]; rotated: number }> => {
      const cached = pageLines.current.get(n);
      if (cached) return cached;
      if (!pdf) return { lines: [], rotated: 0 };
      const page = await pdf.doc.getPage(n);
      const text = await readPageTextItems(page);
      const entry = { lines: buildRedactionLines(text.items, n, 0), rotated: text.rotated };
      pageLines.current.set(n, entry);
      return entry;
    },
    [pdf]
  );
  const getPageText = useCallback(
    async (n: number) => (await readPageLines(n)).lines.map((l) => l.text).join('\n'),
    [readPageLines]
  );

  /* ── Aktuell sida ─────────────────────────────────────────────────── */
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const holders = columnRef.current?.querySelectorAll<HTMLElement>('[data-page]');
      if (!holders) return;
      const mid = window.innerHeight / 2;
      for (const h of holders) {
        const r = h.getBoundingClientRect();
        if (r.top <= mid && r.bottom >= mid) {
          setCurrentPage(Number(h.dataset.page));
          return;
        }
      }
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    document.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('scroll', onScroll, true);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  const goToPage = useCallback((n: number) => {
    const holder = columnRef.current?.querySelector<HTMLElement>(`[data-page="${n}"]`);
    holder?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, []);

  /* ── Ändringar med ångra ──────────────────────────────────────────── */
  const snapshot = useCallback(() => {
    history.current.push({ masks: masksRef.current, suggestions: suggestionsRef.current });
    if (history.current.length > 80) history.current.shift();
  }, []);
  /** En ändring = ett ångra-steg. Förslagen följer med när de ändras i samma steg. */
  const commit = useCallback(
    (next: RedactionMask[], nextSuggestions?: RedactionSuggestion[]) => {
      snapshot();
      masksRef.current = next;
      setMasksRaw(next);
      if (nextSuggestions) {
        suggestionsTouched.current = true;
        suggestionsRef.current = nextSuggestions;
        setSuggestionsRaw(nextSuggestions);
      }
      setSaveState('dirty');
    },
    [snapshot]
  );
  const undo = useCallback(() => {
    const prev = history.current.pop();
    if (!prev) return;
    masksRef.current = prev.masks;
    setMasksRaw(prev.masks);
    if (prev.suggestions !== suggestionsRef.current) {
      suggestionsTouched.current = true;
      suggestionsRef.current = prev.suggestions;
      setSuggestionsRaw(prev.suggestions);
    }
    setSelectedId(null);
    setSelectedSuggestionId(null);
    setSaveState('dirty');
  }, []);

  /* ── AI-förslag: godkänn eller avvisa (§ 71.7) ────────────────────── */
  const acceptSuggestions = useCallback(
    (ids: readonly string[], basisOverride?: RedactionBasis) => {
      const wanted = new Set(ids);
      const picked = suggestionsRef.current.filter((sg) => wanted.has(sg.id) && sg.status === 'pending');
      if (picked.length === 0) return;
      const room = REDACTION_MAX_MASKS - masksRef.current.length;
      if (picked.length > room) {
        setError(`Högst ${REDACTION_MAX_MASKS} maskningar per handling.`);
        return;
      }
      const taken = new Set(picked.map((sg) => sg.id));
      commit(
        [...masksRef.current, ...picked.map((sg) => maskFromSuggestion(sg, newMaskId(), basisOverride))],
        suggestionsRef.current.filter((sg) => !taken.has(sg.id))
      );
      setSelectedSuggestionId(null);
    },
    [commit]
  );
  const setSuggestionStatus = useCallback(
    (ids: readonly string[], status: RedactionSuggestion['status']) => {
      const wanted = new Set(ids);
      commit(
        masksRef.current,
        suggestionsRef.current.map((sg) => (wanted.has(sg.id) ? { ...sg, status } : sg))
      );
      setSelectedSuggestionId(null);
    },
    [commit]
  );

  const addMask = useCallback(
    (page: number, rect: MaskRect) => {
      if (masksRef.current.length >= REDACTION_MAX_MASKS) {
        setError(`Högst ${REDACTION_MAX_MASKS} maskningar per handling.`);
        return;
      }
      const id = newMaskId();
      commit([...masksRef.current, { id, page, ...rect, basis }]);
      setSelectedId(id);
    },
    [basis, commit]
  );
  const updateMask = useCallback((id: string, rect: MaskRect) => {
    setMasksRaw((list) => list.map((m) => (m.id === id ? { ...m, ...rect } : m)));
    setSaveState('dirty');
  }, []);
  const removeMask = useCallback(
    (id: string) => {
      commit(masksRef.current.filter((m) => m.id !== id));
      setSelectedId((cur) => (cur === id ? null : cur));
    },
    [commit]
  );

  /** Tar bort flera rutor i ETT ångra-steg (listan: en sida, alla). */
  const removeMasks = useCallback(
    (ids: readonly string[]) => {
      if (ids.length === 0) return;
      const gone = new Set(ids);
      commit(masksRef.current.filter((m) => !gone.has(m.id)));
      setSelectedId((cur) => (cur && gone.has(cur) ? null : cur));
    },
    [commit]
  );
  const showMask = useCallback(
    (m: RedactionMask) => {
      setSelectedSuggestionId(null);
      setSelectedId(m.id);
      goToPage(m.page);
    },
    [goToPage]
  );
  /** Ungefär den text som ligger under en ruta (tom för bilder och skannade sidor). */
  const getBoxText = useCallback(
    async (box: { page: number; x: number; y: number; w: number; h: number }): Promise<string> => {
      const { lines } = await readPageLines(box.page);
      const out: string[] = [];
      for (const l of lines) {
        const cy = l.y + l.h / 2;
        if (cy < box.y || cy > box.y + box.h) continue;
        let piece = '';
        for (const sg of l.segs) {
          const from = Math.max(box.x, sg.x);
          const to = Math.min(box.x + box.w, sg.x + sg.w);
          if (to <= from || sg.w <= 0) continue;
          const len = sg.end - sg.start;
          const a = sg.start + Math.floor(((from - sg.x) / sg.w) * len);
          const b = sg.start + Math.ceil(((to - sg.x) / sg.w) * len);
          piece += l.text.slice(a, b);
        }
        if (piece.trim()) out.push(piece.trim());
      }
      return out.join('\n');
    },
    [readPageLines]
  );
  /** Texten under den valda rutan eller det valda förslaget — för assistentens fråga. */
  const getSelectionText = useCallback(async (): Promise<string> => {
    const box =
      masksRef.current.find((m) => m.id === selectedId) ??
      suggestionsRef.current.find((sg) => sg.id === selectedSuggestionId) ??
      null;
    return box ? getBoxText(box) : '';
  }, [getBoxText, selectedId, selectedSuggestionId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
        e.preventDefault();
        removeMask(selectedId);
      } else if (e.key === 'Escape') {
        setSelectedId(null);
        setSelectedSuggestionId(null);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedId, removeMask, undo]);

  /* ── Spara löpande ────────────────────────────────────────────────── */
  const exporting = progress !== null;
  useEffect(() => {
    if (saveState !== 'dirty' || exporting) return;
    const timer = setTimeout(async () => {
      setSaveState('saving');
      const sent = masksRef.current;
      const sentSuggestions = suggestionsRef.current;
      const res = await apiJson(
        apiBase,
        'PUT',
        suggestionsTouched.current ? { masks: sent, suggestions: sentSuggestions } : { masks: sent }
      );
      if (!res.ok) {
        setSaveState('error');
        setError(res.error);
        return;
      }
      // Har något ändrats under tiden sparas det i nästa varv.
      setSaveState(masksRef.current === sent && suggestionsRef.current === sentSuggestions ? 'saved' : 'dirty');
    }, 900);
    return () => clearTimeout(timer);
  }, [saveState, masks, suggestions, apiBase, exporting]);

  useEffect(() => {
    if (saveState === 'saved' && !exporting && aiRun === null) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [saveState, exporting, aiRun]);

  /* ── Sök i texten ─────────────────────────────────────────────────── */
  async function runSearch() {
    if (!pdf || term.trim().length < 2) return;
    setSearching(true);
    setHits(null);
    try {
      const found: TextHit[] = [];
      for (let n = 1; n <= pdf.doc.numPages; n++) {
        const page = await pdf.doc.getPage(n);
        found.push(...(await findTextOnPage(page, n, term)));
      }
      setHits(found);
    } catch {
      setError('Sökningen misslyckades.');
    } finally {
      setSearching(false);
    }
  }
  const uncoveredHits = useMemo(() => (hits ?? []).filter((h) => !hitCovered(h, masks)), [hits, masks]);
  function maskAllHits() {
    const placeable = uncoveredHits.filter((h) => h.w > 0);
    if (placeable.length === 0) return;
    const room = REDACTION_MAX_MASKS - masksRef.current.length;
    const added = placeable.slice(0, Math.max(0, room)).map((h) => ({
      id: newMaskId(),
      page: h.page,
      x: wholeLine && h.lineW > 0 ? h.lineX : h.x,
      y: h.y,
      w: wholeLine && h.lineW > 0 ? h.lineW : h.w,
      h: h.h,
      basis
    }));
    commit([...masksRef.current, ...added]);
  }

  /* ── Hämta förslag från AI (§ 71.7) ───────────────────────────────── */
  async function runAiSuggestions() {
    if (!pdf || aiRun) return;
    const from = Math.min(Math.max(1, aiFrom), pdf.doc.numPages);
    const to = Math.min(Math.max(from, aiTo), pdf.doc.numPages);
    if (
      !window.confirm(
        `Hämta förslag från AI för sidan ${from}–${to}?\n\n` +
          'Texten på sidorna skickas till Mistral AI (Frankrike, EU). Personnummer skrivs över innan något skickas. ' +
          'Bilder och skannade sidor läses inte.' +
          (instructions ? ' Dina instruktioner för ärendet följer med.' : '') +
          '\n\nFörslagen är inte en sekretessprövning. Ingenting maskas förrän du godkänner det.'
      )
    ) {
      return;
    }
    // Det som står i instruktionsrutan ska vara det som gäller för körningen.
    if (!(await saveInstructionsFirst())) {
      setAiError('Instruktionerna kunde inte sparas. Spara dem i rutan ovanför och hämta förslag igen.');
      return;
    }
    setAiError(null);
    setAiNote(null);
    cancelAi.current = false;
    const abort = new AbortController();
    aiAbort.current = abort;
    let done = 0;
    let total = 0;
    let active = 0;
    let lastPage = from;
    let waiting = '';
    let timeouts = 0;
    const report = () => setAiRun({ done, total, page: lastPage, found: added, active, waiting });
    const lineById = new Map<number, RedactionTextLine>();
    const unreadable: number[] = [];
    let rotated = 0;
    let unplaced = 0;
    let added = 0;
    report();
    try {
      const all: RedactionTextLine[] = [];
      for (let n = from; n <= to; n++) {
        if (cancelAi.current) break;
        const text = await readPageLines(n);
        rotated += text.rotated;
        if (text.lines.length === 0) unreadable.push(n);
        // Löpnummer som är unika i hela körningen — det modellen pekar på.
        for (const cached of text.lines) {
          const line = { ...cached, id: all.length };
          lineById.set(line.id, line);
          all.push(line);
        }
      }
      const queue = chunkRedactionLines(all).map((lines) => ({ lines, split: false }));
      total = queue.length;
      report();

      const takeFindings = (findings: RedactionAiFinding[]) => {
        const incoming: RedactionSuggestion[] = [];
        for (const f of findings) {
          const line = lineById.get(f.line);
          const rect = line ? redactionRectForRange(line, f.start, f.end) : null;
          if (!line || !rect) {
            unplaced++;
            continue;
          }
          incoming.push({
            id: newSuggestionId(),
            page: line.page,
            ...rect,
            basis: f.basis,
            category: f.category,
            reason: f.reason,
            status: 'pending',
            source: f.source,
            ...(f.indirect ? { indirect: true } : {})
          });
        }
        if (incoming.length === 0) return;
        const merged = mergeRedactionSuggestions(suggestionsRef.current, incoming, masksRef.current);
        if (merged.added === 0) return;
        added += merged.added;
        // Ångra-stegen före körningen känner inte till de nya förslagen och
        // skulle ta bort dem (och AI-anropen de kostade).
        history.current = [];
        suggestionsTouched.current = true;
        suggestionsRef.current = merged.suggestions;
        setSuggestionsRaw(merged.suggestions);
        setSaveState('dirty');
      };

      // Svarar true när omgången är läst; false när den delades i två nya (eller avbröts).
      const runChunk = async (chunk: { lines: RedactionTextLine[]; split: boolean }): Promise<boolean> => {
        const body = { lines: chunk.lines.map((l) => ({ id: l.id, page: l.page, text: l.text })) };
        let lastError = 'AI-tjänsten kunde inte nås.';
        for (let attempt = 0; attempt < 3; attempt++) {
          if (cancelAi.current) return false;
          const res = await apiJson<{ findings: RedactionAiFinding[]; truncated: boolean }>(`${apiBase}/suggest`, 'POST', body, {
            signal: abort.signal,
            timeoutMs: AI_REQUEST_TIMEOUT_MS
          });
          if (cancelAi.current) return false;
          if (res.ok) {
            waiting = '';
            takeFindings(res.data.findings ?? []);
            // Ett avklippt svar kan sakna förslag i slutet: läs omgången igen i två halvor.
            if (res.data.truncated && !chunk.split && chunk.lines.length > 1) {
              const mid = Math.ceil(chunk.lines.length / 2);
              queue.push({ lines: chunk.lines.slice(0, mid), split: true }, { lines: chunk.lines.slice(mid), split: true });
              total += 2;
            }
            return true;
          }
          lastError = res.error;
          if (res.status !== 0 && res.status !== 429 && res.status < 500) break;
          if (res.status === 503) break;
          if (res.status === 504) {
            // Andra gången AI-tjänsten inte svarar i tid: sluta, i stället för att vänta om och om igen.
            timeouts++;
            if (timeouts >= 2 || chunk.split || chunk.lines.length <= 8) {
              lastError = 'AI-tjänsten svarar inte just nu. Försök igen om en stund — du kan maska för hand under tiden.';
              break;
            }
            // Första gången: dela omgången i två mindre och försök med dem.
            const mid = Math.ceil(chunk.lines.length / 2);
            queue.push({ lines: chunk.lines.slice(0, mid), split: true }, { lines: chunk.lines.slice(mid), split: true });
            total += 1;
            waiting = 'AI-tjänsten svarade inte i tid. Delar upp texten i mindre bitar.';
            report();
            return false;
          }
          if (attempt < 2) {
            const wait = (res.status === 429 ? 8000 : 3000) * (attempt + 1);
            waiting =
              res.status === 429
                ? `AI-tjänsten är upptagen. Försöker igen om ${Math.round(wait / 1000)} s.`
                : `${res.error} Försöker igen om ${Math.round(wait / 1000)} s.`;
            report();
            await new Promise((r) => setTimeout(r, wait));
          }
        }
        throw new Error(lastError);
      };

      const worker = async () => {
        for (;;) {
          if (cancelAi.current) return;
          const chunk = queue.shift();
          if (!chunk) return;
          active++;
          report();
          let read = false;
          try {
            read = await runChunk(chunk);
          } finally {
            active--;
          }
          if (cancelAi.current) return;
          if (read) {
            done++;
            lastPage = Math.max(lastPage, chunk.lines[chunk.lines.length - 1].page);
          }
          report();
        }
      };
      // Första omgången ensam: den bokför körningen på servern. Resten parallellt.
      const first = queue.shift();
      if (first && !cancelAi.current) {
        active = 1;
        report();
        let read = false;
        try {
          read = await runChunk(first);
        } finally {
          active = 0;
        }
        if (!cancelAi.current) {
          if (read) {
            done++;
            lastPage = first.lines[first.lines.length - 1].page;
          }
          report();
        }
      }
      await Promise.all(Array.from({ length: AI_PARALLEL }, () => worker()));
      setAiNote({ added, unreadable, rotated, unplaced, cancelled: cancelAi.current });
      if (!cancelAi.current) setAiLast(new Date().toISOString());
    } catch (err) {
      cancelAi.current = true;
      abort.abort();
      setAiError(
        `${err instanceof Error ? err.message : 'Förslagen kunde inte hämtas.'} ${done} av ${total} delar hann läsas — välj Hämta förslag igen för resten.`
      );
      if (added > 0) setAiNote({ added, unreadable, rotated, unplaced, cancelled: true });
    } finally {
      aiAbort.current = null;
      setAiRun(null);
    }
  }
  /** Avbryter direkt — även anrop som väntar på svar. */
  function stopAiSuggestions() {
    cancelAi.current = true;
    aiAbort.current?.abort();
  }
  const aiRunning = aiRun !== null;
  useEffect(() => {
    if (!aiRunning) return;
    setAiSeconds(0);
    const timer = setInterval(() => setAiSeconds((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [aiRunning]);
  useEffect(() => () => aiAbort.current?.abort(), []);

  /* ── Skapa den maskade filen ──────────────────────────────────────── */
  async function createMaskedFile() {
    if (!pdf) return;
    const waiting = suggestionsRef.current.filter((sg) => sg.status === 'pending').length;
    if (
      !window.confirm(
        `Skapa den maskade filen med ${masks.length} maskningar på ${new Set(masks.map((m) => m.page)).size} sidor?\n\n` +
          (waiting > 0
            ? `${waiting} förslag från AI är inte godkända och maskas INTE. Bara det du har godkänt eller ritat själv maskas.\n\n`
            : '') +
          'Du kan öppna ärendet för ändring efteråt.'
      )
    ) {
      return;
    }
    setError(null);
    setProblems([]);
    cancelExport.current = false;
    const total = pdf.doc.numPages;
    setProgress({ page: 0, total, phase: 'pages' });
    try {
      const start = await apiJson<{ rev: string }>(`${apiBase}/export`, 'POST', { action: 'start', masks: masksRef.current, dpi });
      if (!start.ok) throw new Error(start.error);
      const rev = start.data.rev;
      const canvas = document.createElement('canvas');
      for (let n = 1; n <= total; n++) {
        if (cancelExport.current) throw new Error('cancelled');
        setProgress({ page: n, total, phase: 'pages' });
        const page = await pdf.doc.getPage(n);
        const size = pdf.sizes[n - 1];
        let scale = redactionRenderScale(size.width, size.height, dpi);
        let blob: Blob | null = null;
        for (let attempt = 0; attempt < 4; attempt++) {
          const task = await renderPage(page, scale, canvas);
          await task.done;
          blob = await canvasToPng(canvas);
          if (blob.size <= REDACTION_MAX_PAGE_PNG_BYTES) break;
          blob = null;
          scale *= 0.75;
        }
        if (!blob) throw new Error(`Sidan ${n} är för stor för att skickas.`);
        let sent = false;
        let lastError = 'Sidan kunde inte skickas.';
        for (let attempt = 0; attempt < 3 && !sent; attempt++) {
          const fd = new FormData();
          fd.append('rev', rev);
          fd.append('page', String(n));
          fd.append('width_pt', String(size.width));
          fd.append('height_pt', String(size.height));
          fd.append('image', blob, `p${n}.png`);
          try {
            const res = await fetch(`${apiBase}/pages`, { method: 'POST', body: fd });
            if (res.ok) {
              sent = true;
            } else {
              const data = (await res.json().catch(() => ({}))) as { error?: string };
              lastError = data.error || lastError;
              if (res.status < 500 && res.status !== 429) break;
              await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
            }
          } catch {
            await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
          }
        }
        if (!sent) throw new Error(`Sidan ${n}: ${lastError}`);
      }
      canvas.width = 0;
      canvas.height = 0;
      setProgress({ page: total, total, phase: 'building' });
      const done = await apiJson(`${apiBase}/export`, 'POST', { action: 'complete', rev });
      if (!done.ok) {
        setProblems(done.problems ?? []);
        throw new Error(done.error);
      }
      setSaveState('saved');
      router.refresh();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Den maskade filen kunde inte skapas.';
      await apiJson(`${apiBase}/export`, 'POST', { action: 'cancel' });
      if (message !== 'cancelled') setError(message);
      setProgress(null);
    }
  }

  async function saveSharing(next: string[]) {
    setShared(next);
    setShareState('Sparar…');
    const res = await apiJson(apiBase, 'POST', { action: 'share', userIds: next });
    setShareState(res.ok ? 'Sparat' : res.error);
  }

  const summary = useMemo(() => summarizeRedactionMasks(masks), [masks]);
  const selected = masks.find((m) => m.id === selectedId) ?? null;
  const pendingSuggestions = useMemo(() => suggestions.filter((sg) => sg.status === 'pending'), [suggestions]);
  const dismissedSuggestions = useMemo(() => suggestions.filter((sg) => sg.status === 'dismissed'), [suggestions]);
  const suggestionSummary = useMemo(() => summarizeRedactionSuggestions(suggestions), [suggestions]);
  const selectedSuggestion = pendingSuggestions.find((sg) => sg.id === selectedSuggestionId) ?? null;
  const suggestionsByPage = useMemo(() => {
    const map = new Map<number, RedactionSuggestion[]>();
    for (const sg of pendingSuggestions) {
      const list = map.get(sg.page) ?? [];
      list.push(sg);
      map.set(sg.page, list);
    }
    return map;
  }, [pendingSuggestions]);
  const showSuggestion = useCallback(
    (sg: RedactionSuggestion) => {
      setSelectedId(null);
      setSelectedSuggestionId(sg.id);
      goToPage(sg.page);
    },
    [goToPage]
  );
  const idsInCategory = (category: RedactionSuggestionCategory) =>
    pendingSuggestions.filter((sg) => sg.category === category).map((sg) => sg.id);
  const hitsByPage = useMemo(() => {
    const map = new Map<number, TextHit[]>();
    for (const h of hits ?? []) {
      const list = map.get(h.page) ?? [];
      list.push(h);
      map.set(h.page, list);
    }
    return map;
  }, [hits]);

  if (loadError) return <Notice kind="error">{loadError}</Notice>;

  const splitStyle = {
    '--mx-mask-doc-w': split === null ? MASK_SPLIT_DEFAULT_CSS : `${(split * 100).toFixed(3)}%`
  } as React.CSSProperties;

  return (
    <div
      ref={splitRef}
      style={splitStyle}
      data-fullscreen={full ? 'true' : undefined}
      className={`lg:flex lg:items-start ${full ? 'fixed inset-0 z-40 overflow-y-auto bg-canvas p-3 lg:overflow-hidden' : ''}`}
    >
      <div className={`min-w-0 lg:w-[var(--mx-mask-doc-w)] lg:shrink-0 lg:pr-3 ${full ? 'lg:h-full lg:overflow-y-auto' : ''}`}>
        <div
          className={`sticky z-10 mb-3 flex flex-wrap items-center gap-3 rounded-2xl border border-default bg-surface px-3 py-2 text-sm shadow-sm shadow-movexum-svart/5 ${
            full ? 'top-0' : '-top-4 lg:-top-[22px]'
          }`}
        >
          <label className="flex items-center gap-2 text-foreground-muted">
            Sida
            <input
              type="number"
              min={1}
              max={redaction.pageCount}
              value={currentPage}
              onChange={(e) => {
                const n = Math.min(redaction.pageCount, Math.max(1, Number(e.target.value) || 1));
                setCurrentPage(n);
                goToPage(n);
              }}
              className={`${inputClass} w-20 py-1`}
              aria-label="Gå till sida"
            />
            av {redaction.pageCount}
          </label>
          <label className="flex items-center gap-2 text-foreground-muted">
            Zoom
            <select value={zoom} onChange={(e) => setZoom(Number(e.target.value))} className={`${inputClass} w-24 py-1`}>
              {ZOOMS.map((z) => (
                <option key={z} value={z}>
                  {Math.round(z * 100)} %
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 text-foreground-muted">
            <input type="checkbox" checked={solid} onChange={(e) => setSolid(e.target.checked)} />
            Visa som i färdig fil
          </label>
          {hasTouch && (
            <button
              type="button"
              className={touchDraw ? btnPrimary : btnGhost}
              onClick={() => setTouchDraw((v) => !v)}
              aria-pressed={touchDraw}
              title="På pekskärm: slå på för att rita rutor med fingret. Slå av för att rulla sidan."
            >
              <Icon name="pencil" size={12} /> {touchDraw ? 'Ritar med fingret' : 'Rita med fingret'}
            </button>
          )}
          <span className="flex-1" />
          <button
            type="button"
            className={`${btnGhost} lg:hidden`}
            onClick={() => document.getElementById('mask-panel')?.scrollIntoView({ block: 'start', behavior: 'smooth' })}
          >
            <Icon name="chevdown" size={12} /> Verktyg och assistent
          </button>
          <button
            type="button"
            className={btnGhost}
            onClick={() => setFull((v) => !v)}
            aria-pressed={full}
            title={full ? 'Lämna helskärm (Esc)' : 'Visa dokumentet och panelen i helskärm'}
          >
            <Icon name={full ? 'close' : 'expand'} size={12} /> {full ? 'Lämna helskärm' : 'Helskärm'}
          </button>
          <button type="button" className={btnGhost} onClick={undo} disabled={history.current.length === 0}>
            <Icon name="rotate-ccw" size={12} /> Ångra
          </button>
          <span
            className={`text-xs ${saveState === 'error' ? 'text-movexum-morkorange' : 'text-foreground-subtle'}`}
            aria-live="polite"
          >
            {saveState === 'saved' ? 'Sparat' : saveState === 'saving' ? 'Sparar…' : saveState === 'dirty' ? 'Ej sparat' : 'Kunde inte spara'}
          </span>
        </div>

        <div ref={columnRef} className="overflow-x-auto rounded-3xl border border-default bg-canvas-muted p-3">
          {!pdf ? (
            <p className="p-10 text-center text-sm text-foreground-subtle">Öppnar handlingen…</p>
          ) : (
            <div className="space-y-4">
              {pdf.sizes.map((size, i) => {
                const n = i + 1;
                return (
                  <div key={n}>
                    <div className="mx-auto mb-1 flex items-center gap-2 text-xs text-foreground-subtle" style={{ width: pageWidth }}>
                      <span className="mx-tnum">Sidan {n}</span>
                      <span className="flex-1" />
                      <button
                        type="button"
                        className="text-link hover:underline"
                        onClick={() => addMask(n, { x: 0, y: 0, w: 1, h: 1 })}
                      >
                        Maska hela sidan
                      </button>
                    </div>
                    <PdfPageView doc={pdf.doc} pageNumber={n} size={size} width={pageWidth}>
                      <MaskLayer
                        masks={masksForPage(masks, n)}
                        hits={solid ? [] : hitsByPage.get(n) ?? []}
                        suggestions={solid ? [] : suggestionsByPage.get(n) ?? []}
                        selectedSuggestionId={selectedSuggestionId}
                        onSelectSuggestion={setSelectedSuggestionId}
                        onAcceptSuggestion={(sid) => acceptSuggestions([sid])}
                        onDismissSuggestion={(sid) => setSuggestionStatus([sid], 'dismissed')}
                        selectedId={selectedId}
                        solid={solid}
                        readOnly={exporting}
                        touchDraw={touchDraw}
                        onSelect={setSelectedId}
                        onCreate={(rect) => addMask(n, rect)}
                        onBegin={snapshot}
                        onUpdate={updateMask}
                        onRemove={removeMask}
                      />
                    </PdfPageView>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <SplitHandle
        containerRef={splitRef}
        cssVar="--mx-mask-doc-w"
        value={split}
        limits={MASK_SPLIT}
        onCommit={commitSplit}
        label="Ändra bredden på dokumentet"
        className={`hidden lg:block lg:self-stretch ${full ? '' : 'lg:sticky lg:top-4 lg:h-[calc(100dvh-7rem)]'}`}
      />

      <aside
        id="mask-panel"
        className={`scroll-mt-4 mt-4 flex min-w-0 flex-col gap-3 lg:mt-0 lg:min-w-[320px] lg:flex-1 lg:pl-3 ${
          full ? 'lg:h-full' : 'lg:sticky lg:top-4 lg:h-[calc(100dvh-7rem)] lg:self-start'
        }`}
      >
        <div role="tablist" aria-label="Panel" className="flex shrink-0 gap-1 rounded-2xl border border-default bg-surface p-1 text-sm">
          {(
            [
              { id: 'mask', label: 'Maskning', count: masks.length + pendingSuggestions.length },
              { id: 'assistant', label: 'Assistent', count: 0 }
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={`flex-1 rounded-xl px-3 py-1.5 font-semibold transition-colors ${
                tab === t.id ? 'bg-brand text-brand-foreground' : 'text-foreground-muted hover:bg-canvas-muted'
              }`}
              onClick={() => setTab(t.id)}
            >
              {t.id === 'assistant' && <Icon name="message" size={12} className="mr-1 inline" />}
              {t.label}
              {t.count > 0 && <span className="mx-tnum ml-1 font-normal opacity-80">{t.count}</span>}
            </button>
          ))}
        </div>

        {/* Assistenten ligger kvar monterad så att samtalet finns kvar när man byter flik. */}
        <div className={tab === 'assistant' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
          <AssistantPanel
            apiBase={apiBase}
            pageCount={redaction.pageCount}
            currentPage={currentPage}
            claimsCount={claims.length}
            hasInstructions={instructions.length > 0}
            onEditInstructions={editInstructions}
            beforeAsk={saveInstructionsFirst}
            lawVersion={redaction.lawVersion}
            enabled={redaction.aiEnabled}
            hasSelection={Boolean(selectedId || selectedSuggestionId)}
            getPageText={getPageText}
            getSelectionText={getSelectionText}
            onGoToPage={goToPage}
          />
        </div>

        <div className={tab === 'mask' ? 'min-h-0 space-y-4 lg:flex-1 lg:overflow-y-auto lg:pr-1' : 'hidden'}>
        {error && (
          <Notice kind="error">
            {error}
            {problems.length > 0 && (
              <ul className="mt-1 list-disc pl-4">
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
          </Notice>
        )}

        <SidePanel title="Ny maskning">
          <label className="block text-xs font-semibold text-foreground-muted">
            Lagrum för nya rutor
            <select value={basis} onChange={(e) => setBasis(e.target.value as RedactionBasis)} className={`${inputClass} mt-1`}>
              {REDACTION_BASES.map((b) => (
                <option key={b} value={b}>
                  {REDACTION_BASIS_LABELS[b]} — {REDACTION_BASIS_HINTS[b]}
                </option>
              ))}
            </select>
          </label>
          <p className="mt-2 text-xs text-foreground-subtle">Dra med musen över det som ska maskas.</p>
        </SidePanel>

        {selected && (
          <SidePanel title={`Vald ruta · sidan ${selected.page}`}>
            <select
              value={selected.basis}
              onChange={(e) => commit(masks.map((m) => (m.id === selected.id ? { ...m, basis: e.target.value as RedactionBasis } : m)))}
              className={inputClass}
              aria-label="Lagrum för vald ruta"
            >
              {REDACTION_BASES.map((b) => (
                <option key={b} value={b}>
                  {REDACTION_BASIS_LABELS[b]}
                </option>
              ))}
            </select>
            {selected.origin && (
              <p className="mt-2 text-xs text-foreground-subtle">
                {selected.origin === 'ai' ? 'Från ett AI-förslag som du har godkänt.' : 'Från plattformens mönsterregel, godkänd av dig.'}
              </p>
            )}
            <button type="button" className={`${btnGhost} mt-2`} onClick={() => removeMask(selected.id)}>
              <Icon name="trash" size={12} /> Ta bort rutan
            </button>
          </SidePanel>
        )}

        {selectedSuggestion && (
          <SidePanel title={`Valt förslag · sidan ${selectedSuggestion.page}`}>
            <p className="text-sm text-foreground">
              <span className="font-semibold">{REDACTION_SUGGESTION_CATEGORY_LABELS[selectedSuggestion.category]}</span>
              {selectedSuggestion.reason ? ` — ${selectedSuggestion.reason}` : ''}
            </p>
            <p className="mt-1 text-xs text-foreground-subtle">
              {selectedSuggestion.source === 'pattern'
                ? 'Hittat av plattformens mönsterregel (ingen AI).'
                : selectedSuggestion.indirect
                  ? 'Indirekt uppgift: AI:n bedömer att texten röjer något som inte står rakt ut. Läs stycket och avgör om kopplingen håller.'
                  : 'Förslag från AI. Kontrollera det mot sidan.'}
            </p>
            <label className="mt-2 block text-xs font-semibold text-foreground-muted">
              Lagrum om du maskar
              <select
                value={selectedSuggestion.basis}
                onChange={(e) =>
                  commit(
                    masksRef.current,
                    suggestionsRef.current.map((sg) =>
                      sg.id === selectedSuggestion.id ? { ...sg, basis: e.target.value as RedactionBasis } : sg
                    )
                  )
                }
                className={`${inputClass} mt-1`}
              >
                {REDACTION_BASES.map((b) => (
                  <option key={b} value={b}>
                    {REDACTION_BASIS_LABELS[b]}
                  </option>
                ))}
              </select>
            </label>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" className={btnPrimary} onClick={() => acceptSuggestions([selectedSuggestion.id])}>
                Maska
              </button>
              <button type="button" className={btnGhost} onClick={() => setSuggestionStatus([selectedSuggestion.id], 'dismissed')}>
                Avvisa
              </button>
            </div>
          </SidePanel>
        )}

        <ClaimsPanel apiBase={apiBase} claims={claims} aiEnabled={redaction.aiEnabled} onChange={setClaims} />

        {(redaction.aiEnabled || instructions) && (
          <div id="mask-instructions">
            <InstructionsPanel
              apiBase={apiBase}
              initial={redaction.instructions}
              disabled={exporting}
              hasSuggestions={suggestions.length > 0}
              saveRef={instructionsSave}
              onSaved={setInstructions}
            />
          </div>
        )}

        {(redaction.aiEnabled || suggestions.length > 0) && (
          <SidePanel title={`Förslag från AI${suggestionSummary.pending > 0 ? ` · ${suggestionSummary.pending}` : ''}`}>
            {redaction.aiEnabled && (
              <>
                <p className="text-xs text-foreground-muted">
                  Mistral (EU) läser texten och föreslår vad som kan behöva maskas. Du avgör: inget maskas förrän du godkänner det.
                </p>
                <div className="mt-2 flex flex-wrap items-end gap-2 text-xs text-foreground-muted">
                  <label>
                    Från sida
                    <input
                      type="number"
                      min={1}
                      max={redaction.pageCount}
                      value={aiFrom}
                      onChange={(e) => setAiFrom(Math.min(redaction.pageCount, Math.max(1, Number(e.target.value) || 1)))}
                      className={`${inputClass} mt-1 w-20 py-1`}
                      disabled={aiRun !== null}
                    />
                  </label>
                  <label>
                    Till sida
                    <input
                      type="number"
                      min={1}
                      max={redaction.pageCount}
                      value={aiTo}
                      onChange={(e) => setAiTo(Math.min(redaction.pageCount, Math.max(1, Number(e.target.value) || 1)))}
                      className={`${inputClass} mt-1 w-20 py-1`}
                      disabled={aiRun !== null}
                    />
                  </label>
                  <button type="button" className={btnGhost} onClick={runAiSuggestions} disabled={!pdf || aiRun !== null || exporting}>
                    <Icon name="sparkle" size={12} /> {aiRun ? 'Hämtar…' : 'Hämta förslag'}
                  </button>
                </div>
              </>
            )}
            {aiRun && (
              <div className="mt-3" aria-live="polite">
                <p className="text-xs text-foreground-muted">
                  {aiRun.total === 0
                    ? 'Läser texten på sidorna…'
                    : `${aiRun.done} av ${aiRun.total} delar klara · ${aiRun.found} nya förslag`}
                  <span className="mx-tnum"> · {aiSeconds} s</span>
                </p>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-canvas-muted">
                  <div
                    className={`h-full bg-brand transition-all ${aiRun.active > 0 ? 'animate-pulse' : ''}`}
                    style={{ width: `${aiRun.total === 0 ? 4 : Math.max(4, Math.round((aiRun.done / aiRun.total) * 100))}%` }}
                  />
                </div>
                <p className="mt-1 text-[11px] text-foreground-subtle">
                  {aiRun.waiting ||
                    (aiRun.active > 0
                      ? `Väntar på svar från Mistral för ${aiRun.active} ${aiRun.active === 1 ? 'del' : 'delar'}. En del kan ta upp till en minut.`
                      : '')}
                </p>
                <button type="button" className={`${btnGhost} mt-2`} onClick={stopAiSuggestions}>
                  Avbryt
                </button>
              </div>
            )}
            {aiError && (
              <div className="mt-2">
                <Notice kind="error">{aiError}</Notice>
              </div>
            )}
            {aiNote && !aiRun && (
              <div className="mt-2 space-y-1 text-xs text-foreground-muted">
                <p>
                  {aiNote.cancelled ? 'Avbrutet. ' : 'Klart. '}
                  {aiNote.added === 0 ? 'Inga nya förslag.' : `${aiNote.added} nya förslag.`}
                </p>
                {aiNote.unreadable.length > 0 && (
                  <p className="text-movexum-morkorange">
                    Ingen läsbar text på s. {formatPageRanges(aiNote.unreadable)} (skannade sidor eller bilder). De är inte lästa — gå igenom dem själv.
                  </p>
                )}
                {aiNote.rotated > 0 && <p>{aiNote.rotated} textstycken är roterade och lästes inte.</p>}
                {aiNote.unplaced > 0 && <p>{aiNote.unplaced} förslag gick inte att placera på sidan.</p>}
              </div>
            )}

            {suggestionSummary.pending > 0 && (
              <ul className="mt-3 space-y-2 text-sm">
                {suggestionSummary.byCategory.map((group) => (
                  <li key={group.category} className="rounded-xl border border-default p-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-foreground">{group.label}</span>
                      <span className="mx-tnum text-foreground-muted">{group.pending}</span>
                      <span className="flex-1" />
                      <button
                        type="button"
                        className="text-xs font-semibold text-link hover:underline"
                        onClick={() => {
                          if (window.confirm(`Maska alla ${group.pending} förslag i kategorin ${group.label}?`)) {
                            acceptSuggestions(idsInCategory(group.category));
                          }
                        }}
                      >
                        Maska alla
                      </button>
                      <button
                        type="button"
                        className="text-xs text-foreground-muted hover:underline"
                        onClick={() => setSuggestionStatus(idsInCategory(group.category), 'dismissed')}
                      >
                        Avvisa alla
                      </button>
                    </div>
                    <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto text-xs">
                      {pendingSuggestions
                        .filter((sg) => sg.category === group.category)
                        .slice(0, MAX_HITS_SHOWN)
                        .map((sg) => (
                          <li key={sg.id} className="flex items-center gap-2">
                            <button
                              type="button"
                              // Ett indirekt förslag förstås bara genom sitt skäl — det klipps inte av.
                              className={`min-w-0 flex-1 text-left hover:underline ${sg.indirect ? '' : 'truncate'} ${
                                sg.id === selectedSuggestionId ? 'font-semibold text-foreground' : 'text-foreground-muted'
                              }`}
                              title={sg.reason || undefined}
                              onClick={() => showSuggestion(sg)}
                            >
                              <span className="mx-tnum font-semibold text-foreground">s. {sg.page}</span>{' '}
                              {sg.indirect && (
                                <span className="mr-1 rounded-full border border-default px-1.5 py-px text-[10px] font-semibold text-foreground-muted">
                                  Indirekt
                                </span>
                              )}
                              {sg.reason || (sg.source === 'pattern' ? 'Mönsterregel' : 'Förslag')}
                            </button>
                            <button type="button" className="font-semibold text-link hover:underline" onClick={() => acceptSuggestions([sg.id])}>
                              Maska
                            </button>
                            <button
                              type="button"
                              className="text-foreground-subtle hover:underline"
                              onClick={() => setSuggestionStatus([sg.id], 'dismissed')}
                              aria-label="Avvisa förslaget"
                            >
                              Avvisa
                            </button>
                          </li>
                        ))}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
            {dismissedSuggestions.length > 0 && (
              <div className="mt-2 text-xs text-foreground-subtle">
                <button type="button" className="hover:underline" onClick={() => setShowDismissed((v) => !v)} aria-expanded={showDismissed}>
                  {dismissedSuggestions.length} avvisade {showDismissed ? '▾' : '▸'}
                </button>
                {showDismissed && (
                  <div className="mt-1 flex flex-wrap gap-3">
                    <button
                      type="button"
                      className="text-link hover:underline"
                      onClick={() => setSuggestionStatus(dismissedSuggestions.map((sg) => sg.id), 'pending')}
                    >
                      Ta fram dem igen
                    </button>
                    <button
                      type="button"
                      className="hover:underline"
                      onClick={() => commit(masksRef.current, suggestionsRef.current.filter((sg) => sg.status !== 'dismissed'))}
                    >
                      Glöm dem
                    </button>
                  </div>
                )}
              </div>
            )}
            <p className="mt-3 text-xs text-foreground-subtle">
              Genererat av AI – kontrollera varje förslag. AI:n kan missa uppgifter; det som inte föreslagits kan ändå vara sekretess.
              {aiLast ? ` Senast hämtat ${swedishTime(aiLast)}.` : ''}
            </p>
          </SidePanel>
        )}

        <SidePanel title="Sök i texten">
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void runSearch();
            }}
          >
            <input
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              placeholder="Namn, belopp, ord"
              className={inputClass}
              aria-label="Sök i handlingens text"
            />
            <button type="submit" className={btnGhost} disabled={!pdf || searching || term.trim().length < 2}>
              {searching ? 'Söker…' : 'Sök'}
            </button>
          </form>
          {hits && (
            <div className="mt-2 text-xs text-foreground-muted">
              <p>
                {hits.length} träffar, {uncoveredHits.length} omaskade.
              </p>
              {uncoveredHits.some((h) => h.w > 0) && (
                <>
                  <label className="mt-2 flex items-center gap-2">
                    <input type="checkbox" checked={wholeLine} onChange={(e) => setWholeLine(e.target.checked)} />
                    Maska hela raden, inte bara ordet
                  </label>
                  <button type="button" className={`${btnGhost} mt-2`} onClick={maskAllHits}>
                    Maska alla omaskade träffar
                  </button>
                </>
              )}
              <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto">
                {hits.slice(0, MAX_HITS_SHOWN).map((h, i) => {
                  const covered = hitCovered(h, masks);
                  return (
                    <li key={i}>
                      <button type="button" className="w-full text-left hover:underline" onClick={() => goToPage(h.page)}>
                        <span className="mx-tnum font-semibold text-foreground">s. {h.page}</span>{' '}
                        <span className={covered ? 'text-movexum-gron' : 'text-movexum-morkorange'}>
                          {covered ? 'maskad' : h.w > 0 ? 'omaskad' : 'maska för hand'}
                        </span>{' '}
                        <span className="text-foreground-subtle">{h.snippet}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {hits.length > MAX_HITS_SHOWN && <p className="mt-1">Visar de första {MAX_HITS_SHOWN}.</p>}
            </div>
          )}
        </SidePanel>

        <MaskListPanel masks={masks} selectedId={selectedId} disabled={exporting} describe={pdf ? getBoxText : undefined} onShow={showMask} onRemove={removeMasks} />

        <SidePanel title="Skapa maskad fil">
          <label className="block text-xs font-semibold text-foreground-muted">
            Upplösning
            <select value={dpi} onChange={(e) => setDpi(Number(e.target.value) as RedactionDpi)} className={`${inputClass} mt-1`}>
              {REDACTION_DPI_OPTIONS.map((d) => (
                <option key={d} value={d}>
                  {REDACTION_DPI_LABELS[d]}
                </option>
              ))}
            </select>
          </label>
          {suggestionSummary.pending > 0 && (
            <p className="mt-2 text-xs text-movexum-morkorange">
              {suggestionSummary.pending} förslag från AI är inte godkända. De maskas inte.
            </p>
          )}
          <button type="button" className={`${btnPrimary} mt-3 w-full justify-center`} onClick={createMaskedFile} disabled={!pdf || exporting || aiRun !== null}>
            <Icon name="shield" size={14} /> Skapa maskad fil
          </button>
        </SidePanel>

        {redaction.canManage && colleagues.length > 0 && (
          <SidePanel title="Åtkomst">
            <p className="mb-2 text-xs text-foreground-subtle">Ledningen och du ser ärendet. Ge fler kollegor åtkomst:</p>
            <ul className="space-y-1 text-sm">
              {colleagues.map((c) => (
                <li key={c.id}>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={shared.includes(c.id)}
                      onChange={(e) => void saveSharing(e.target.checked ? [...shared, c.id] : shared.filter((x) => x !== c.id))}
                    />
                    {c.name}
                  </label>
                </li>
              ))}
            </ul>
            {shareState && <p className="mt-2 text-xs text-foreground-subtle">{shareState}</p>}
          </SidePanel>
        )}
        </div>
      </aside>

      {progress && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-movexum-svart/40 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md rounded-3xl border border-default bg-surface p-6 shadow-xl shadow-movexum-svart/20">
            <h2 className="text-base font-semibold text-foreground">Skapar maskad fil</h2>
            <p className="mt-2 text-sm text-foreground-muted" aria-live="polite">
              {progress.phase === 'pages'
                ? `Sida ${progress.page} av ${progress.total}`
                : 'Bygger filen och kontrollerar den…'}
            </p>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-canvas-muted">
              <div
                className="h-full bg-brand transition-all"
                style={{ width: `${progress.phase === 'building' ? 100 : Math.round(((progress.page - 1) / progress.total) * 100)}%` }}
              />
            </div>
            <p className="mt-3 text-xs text-foreground-subtle">Låt fliken vara öppen tills filen är klar.</p>
            {progress.phase === 'pages' && (
              <button
                type="button"
                className={`${btnGhost} mt-4`}
                onClick={() => {
                  cancelExport.current = true;
                }}
              >
                Avbryt
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
