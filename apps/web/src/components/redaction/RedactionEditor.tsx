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
  formatPageRanges,
  masksForPage,
  redactionRenderScale,
  summarizeRedactionMasks,
  type RedactionBasis,
  type RedactionDpi,
  type RedactionMask
} from '@platform/shared';
import { Icon } from '@/components/proto';
import { MaskLayer, type MaskRect } from './MaskLayer';
import { PdfPageView } from './PdfPageView';
import { canvasToPng, findTextOnPage, openPdf, renderPage, type OpenedPdf, type TextHit } from './pdf-client';
import { apiJson, inputClass, btnGhost, btnPrimary, Notice, SidePanel } from './ui';

export interface EditorRedaction {
  id: string;
  title: string;
  pageCount: number;
  masks: RedactionMask[];
  canManage: boolean;
  sharedWith: string[];
}

const ZOOMS = [0.75, 1, 1.25, 1.5, 2] as const;
const MAX_HITS_SHOWN = 150;

function newMaskId(): string {
  return `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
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
  const history = useRef<RedactionMask[][]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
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
    const measure = () => setColumnWidth(Math.max(280, Math.min(el.clientWidth - 24, 980)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const pageWidth = Math.round(columnWidth * zoom);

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
    history.current.push(masksRef.current);
    if (history.current.length > 80) history.current.shift();
  }, []);
  const commit = useCallback(
    (next: RedactionMask[]) => {
      snapshot();
      setMasksRaw(next);
      setSaveState('dirty');
    },
    [snapshot]
  );
  const undo = useCallback(() => {
    const prev = history.current.pop();
    if (!prev) return;
    setMasksRaw(prev);
    setSelectedId(null);
    setSaveState('dirty');
  }, []);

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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
        e.preventDefault();
        removeMask(selectedId);
      } else if (e.key === 'Escape') {
        setSelectedId(null);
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
      const res = await apiJson(apiBase, 'PUT', { masks: sent });
      if (!res.ok) {
        setSaveState('error');
        setError(res.error);
        return;
      }
      // Har något ändrats under tiden sparas det i nästa varv.
      setSaveState(masksRef.current === sent ? 'saved' : 'dirty');
    }, 900);
    return () => clearTimeout(timer);
  }, [saveState, masks, apiBase, exporting]);

  useEffect(() => {
    if (saveState === 'saved' && !exporting) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [saveState, exporting]);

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

  /* ── Skapa den maskade filen ──────────────────────────────────────── */
  async function createMaskedFile() {
    if (!pdf) return;
    if (
      !window.confirm(
        `Skapa den maskade filen med ${masks.length} maskningar på ${new Set(masks.map((m) => m.page)).size} sidor?\n\nDu kan öppna ärendet för ändring efteråt.`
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

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="min-w-0">
        <div className="sticky -top-4 z-10 mb-3 flex flex-wrap items-center gap-3 rounded-2xl border border-default bg-surface px-3 py-2 text-sm shadow-sm shadow-movexum-svart/5 lg:-top-[22px]">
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
                        selectedId={selectedId}
                        solid={solid}
                        readOnly={exporting}
                        touchDraw={touchDraw}
                        onSelect={setSelectedId}
                        onCreate={(rect) => addMask(n, rect)}
                        onBegin={snapshot}
                        onUpdate={updateMask}
                      />
                    </PdfPageView>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <aside className="space-y-4 lg:sticky lg:top-4 lg:max-h-[calc(100dvh-7rem)] lg:self-start lg:overflow-y-auto">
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
            <button type="button" className={`${btnGhost} mt-2`} onClick={() => removeMask(selected.id)}>
              <Icon name="trash" size={12} /> Ta bort rutan
            </button>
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

        <SidePanel title={`Maskningar · ${summary.total}`}>
          {summary.total === 0 ? (
            <p className="text-sm text-foreground-subtle">Inga maskningar än.</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {summary.byBasis.map((b) => (
                <li key={b.basis}>
                  <span className="font-semibold text-foreground">{b.label}</span>{' '}
                  <span className="text-foreground-muted mx-tnum">
                    {b.count} st · s. {formatPageRanges(b.pages)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </SidePanel>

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
          <button type="button" className={`${btnPrimary} mt-3 w-full justify-center`} onClick={createMaskedFile} disabled={!pdf || exporting}>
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
