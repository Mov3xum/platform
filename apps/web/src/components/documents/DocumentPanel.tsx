'use client';

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { GeneratedFileRef } from '@platform/shared';
import type { DocumentSpec } from '@/lib/documents/types';
import { DOCUMENT_KIND_LABEL, documentItems, itemNoun, type DocumentState } from '@/lib/documents/doc-edit';
import { AI_DISCLAIMER } from '@/lib/documents/brand';
import { EXPORT_FORMAT_LABEL, exportFormatsFor, type ExportFormat } from '@/lib/documents/export';
import { Icon } from '@/components/proto/Icon';
import { DeckView } from './DeckView';
import { PaperView } from './PaperView';
import { SheetView } from './SheetView';
import { DocDndProvider, DocSurface } from './DocDnd';
import { DocLogosProvider } from './DocLogo';
import BrandSvgImage from '@/components/BrandSvgImage';

// Dokumentpanelen (§ 64): ett dokument som chatten skapat visas och redigeras
// direkt i chatten — ingen nedladdning krävs. Panelen läser dokumentets
// struktur från servern, låter användaren ändra i den och sparar; servern
// validerar och bygger om filen. Ändringar från chatten (edit_document) dyker
// upp som en ny version och läses in automatiskt.

export interface DocumentPanelHandle {
  /** Sparar ev. osparade ändringar. false = kunde inte sparas. */
  saveIfDirty: () => Promise<boolean>;
  isDirty: () => boolean;
}

interface Props {
  file: GeneratedFileRef;
  /** Senaste versionen chatten känner till (ur trådens meddelanden). */
  remoteRev?: number;
  /** Chatten arbetar i tråden just nu. */
  chatBusy?: boolean;
  onClose: () => void;
  onSaved?: (ref: GeneratedFileRef) => void;
  /** 'side' = bredvid chatten (helskärm på liten skärm), 'modal' = över sidan. */
  variant?: 'side' | 'modal';
}

const HEAD_BTN =
  'inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium text-foreground-muted transition hover:bg-canvas-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40';
const MAX_UNDO = 60;
const COALESCE_MS = 700;

function relative(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const min = Math.round((Date.now() - t) / 60000);
  if (min < 1) return 'nyss';
  if (min < 60) return `${min} min sedan`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} tim sedan`;
  return new Date(t).toLocaleDateString('sv-SE', { day: 'numeric', month: 'short', timeZone: 'Europe/Stockholm' });
}

async function readError(res: Response, fallback: string): Promise<string> {
  try {
    const j = (await res.json()) as { error?: string };
    if (j?.error) return j.error;
  } catch {
    /* svaret var inte JSON (t.ex. 502 från proxyn) */
  }
  return `${fallback} (HTTP ${res.status})`;
}

export const DocumentPanel = forwardRef<DocumentPanelHandle, Props>(function DocumentPanel(
  { file, remoteRev, chatBusy, onClose, onSaved, variant = 'side' },
  ref
) {
  const [state, setState] = useState<DocumentState | null>(null);
  const [draft, setDraft] = useState<DocumentSpec | null>(null);
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [undoCount, setUndoCount] = useState(0);
  // Ökar när dokumentet byts utifrån (inläst version, ångra) så att fält som
  // håller sitt eget värde medan man skriver (celler, diagramdata) läses om.
  const [epoch, setEpoch] = useState(0);

  const past = useRef<DocumentSpec[]>([]);
  const future = useRef<DocumentSpec[]>([]);
  const [redoCount, setRedoCount] = useState(0);
  const lastChange = useRef(0);
  const draftRef = useRef<DocumentSpec | null>(null);
  const dirtyRef = useRef(false);
  const stateRef = useRef<DocumentState | null>(null);
  const savingRef = useRef<Promise<boolean> | null>(null);
  const fileId = file.user_file_id;

  const adopt = useCallback((next: DocumentState) => {
    stateRef.current = next;
    draftRef.current = next.doc?.spec ?? null;
    dirtyRef.current = false;
    past.current = [];
    future.current = [];
    setRedoCount(0);
    setState(next);
    setDraft(next.doc?.spec ?? null);
    setDirty(false);
    setUndoCount(0);
    setConflict(false);
    setEpoch((e) => e + 1);
  }, []);

  const load = useCallback(async (fromChat = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/files/${encodeURIComponent(fileId)}/document`, { cache: 'no-store' });
      if (!res.ok) {
        setError(await readError(res, 'Kunde inte öppna dokumentet'));
        return;
      }
      const next = (await res.json()) as DocumentState;
      adopt(next);
      setNotice(fromChat && next.rev > 0 ? `Chatten har ändrat dokumentet — det här är version ${next.rev}.` : null);
    } catch {
      setError('Kunde inte öppna dokumentet — kontrollera uppkopplingen och försök igen.');
    } finally {
      setLoading(false);
    }
  }, [fileId, adopt]);

  useEffect(() => {
    void load();
  }, [load]);

  // Chatten har sparat en nyare version: läs in den — om inget osparat finns.
  useEffect(() => {
    const cur = stateRef.current;
    if (!cur || !remoteRev || remoteRev <= cur.rev) return;
    if (dirtyRef.current) setConflict(true);
    else void load(true);
  }, [remoteRev, load]);

  const change = useCallback((next: DocumentSpec, opts?: { discrete?: boolean }) => {
    const prev = draftRef.current;
    if (!prev) return;
    const now = Date.now();
    // Tangenttryckningar i samma svep blir ETT ångra-steg. En ändring märkt
    // `discrete` (en cell i ett kalkylblad, en flytt) är alltid ett eget steg.
    if (opts?.discrete || now - lastChange.current > COALESCE_MS) {
      past.current = [...past.current.slice(-(MAX_UNDO - 1)), prev];
      setUndoCount(past.current.length);
    }
    future.current = [];
    setRedoCount(0);
    lastChange.current = opts?.discrete ? 0 : now;
    draftRef.current = next;
    dirtyRef.current = true;
    setDraft(next);
    setDirty(true);
    setNotice(null);
  }, []);

  const undo = useCallback(() => {
    const prev = past.current.pop();
    if (!prev) return;
    if (draftRef.current) future.current.push(draftRef.current);
    lastChange.current = 0;
    draftRef.current = prev;
    dirtyRef.current = true;
    setDraft(prev);
    setDirty(true);
    setUndoCount(past.current.length);
    setRedoCount(future.current.length);
    setEpoch((e) => e + 1);
  }, []);

  const redo = useCallback(() => {
    const next = future.current.pop();
    if (!next) return;
    if (draftRef.current) past.current.push(draftRef.current);
    lastChange.current = 0;
    draftRef.current = next;
    dirtyRef.current = true;
    setDraft(next);
    setDirty(true);
    setUndoCount(past.current.length);
    setRedoCount(future.current.length);
    setEpoch((e) => e + 1);
  }, []);

  const save = useCallback(async (): Promise<boolean> => {
    if (savingRef.current) return savingRef.current;
    const spec = draftRef.current;
    const cur = stateRef.current;
    if (!spec || !cur || !dirtyRef.current) return true;
    const run = (async () => {
      setSaving(true);
      setError(null);
      try {
        const res = await fetch(`/api/files/${encodeURIComponent(fileId)}/document`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ spec, baseRev: cur.rev })
        });
        if (res.status === 409) {
          setConflict(true);
          setError(await readError(res, 'Dokumentet har ändrats'));
          return false;
        }
        if (!res.ok) {
          setError(await readError(res, 'Kunde inte spara'));
          return false;
        }
        const body = (await res.json()) as { state: DocumentState; ref: GeneratedFileRef };
        // Skrev användaren vidare medan sparningen pågick behålls det hen skrev.
        const typedOn = draftRef.current !== spec;
        const keep = typedOn ? draftRef.current : null;
        const before = documentItems(spec).length;
        adopt(body.state);
        if (keep) {
          draftRef.current = keep;
          dirtyRef.current = true;
          setDraft(keep);
          setDirty(true);
        }
        const after = body.state.doc ? documentItems(body.state.doc.spec).length : before;
        const noun = itemNoun(spec.kind, before - after !== 1);
        setNotice(
          after < before
            ? `Sparat. ${before - after} ${noun} utan innehåll togs bort.`
            : `Sparat som version ${body.state.rev}. Filen är uppdaterad.`
        );
        onSaved?.(body.ref);
        return true;
      } catch {
        setError('Kunde inte spara — kontrollera uppkopplingen och försök igen.');
        return false;
      } finally {
        setSaving(false);
        savingRef.current = null;
      }
    })();
    savingRef.current = run;
    return run;
  }, [fileId, adopt, onSaved]);

  useImperativeHandle(ref, () => ({ saveIfDirty: save, isDirty: () => dirtyRef.current }), [save]);

  async function restore(rev: number) {
    setVersionsOpen(false);
    if (dirtyRef.current && !window.confirm('Du har osparade ändringar som försvinner om du återställer en äldre version. Fortsätta?')) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/files/${encodeURIComponent(fileId)}/document`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ restoreRev: rev })
      });
      if (!res.ok) {
        setError(await readError(res, 'Kunde inte återställa versionen'));
        return;
      }
      const body = (await res.json()) as { state: DocumentState; ref: GeneratedFileRef };
      adopt(body.state);
      setNotice(`Version ${rev} är återställd (som version ${body.state.rev}).`);
      onSaved?.(body.ref);
    } catch {
      setError('Kunde inte återställa versionen — försök igen.');
    } finally {
      setSaving(false);
    }
  }

  /** Laddar ned dokumentet — i sitt eget format, eller exporterat till ett annat (§ 66). */
  async function download(format?: ExportFormat) {
    setDownloadOpen(false);
    // Exporten byggs ur den sparade versionen — spara det som är osparat först.
    if (dirtyRef.current && !(await save())) return;
    const own = stateRef.current?.doc?.spec.kind;
    const base = `/api/files/${encodeURIComponent(fileId)}`;
    window.location.assign(format && format !== own ? `${base}/export?format=${format}` : base);
  }

  function close() {
    if (dirtyRef.current && !window.confirm('Du har osparade ändringar. Stänga dokumentet ändå?')) return;
    onClose();
  }

  // Ctrl/Cmd+S sparar; Ctrl/Cmd+Z ångrar (utanför textfält, där webbläsaren sköter det).
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void save();
        return;
      }
      const el = e.target as HTMLElement | null;
      const typing = !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
      if (mod && !e.shiftKey && e.key.toLowerCase() === 'z' && !typing) {
        e.preventDefault();
        undo();
      } else if (mod && !typing && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) {
        e.preventDefault();
        redo();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [save, undo, redo]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const kind = draft?.kind;
  const title = draft?.title || file.title || file.filename;
  const rev = state?.rev ?? 0;
  const versions = state?.versions ?? [];
  const full = expanded || variant === 'modal';
  // Formaten dokumentet kan laddas ned i (bara redigerbara dokument har en struktur att exportera ur).
  const formats: ExportFormat[] = kind && state?.editable ? exportFormatsFor(kind) : [];

  return (
    <section
      className={`flex min-h-0 min-w-0 flex-col bg-canvas ${
        full
          ? 'fixed inset-0 z-[70]'
          : 'fixed inset-0 z-[70] lg:static lg:z-auto lg:min-w-[420px] lg:flex-1 lg:border-l lg:border-default'
      }`}
      aria-label={`Dokument: ${title}`}
      // Mobilens bottenmeny ligger kvar under panelen — ge den sin plats.
      style={{ paddingBottom: 'var(--mx-bnav-total, 0px)' }}
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-default bg-surface px-3 py-2">
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-heading text-[14px] font-semibold text-foreground" title={title}>
            {title}
          </h2>
          <div className="flex flex-wrap items-center gap-x-2 text-[11.5px] text-foreground-subtle">
            <span>{kind ? DOCUMENT_KIND_LABEL[kind] : (file.doc_kind || '').toUpperCase()}</span>
            {rev > 0 && (
              <span className="relative">
                <button
                  type="button"
                  onClick={() => setVersionsOpen((v) => !v)}
                  aria-expanded={versionsOpen}
                  className="inline-flex items-center gap-1 rounded px-1 text-foreground-muted transition hover:bg-canvas-muted hover:text-foreground"
                  title="Visa tidigare versioner"
                >
                  Version {rev}
                  <Icon name="chevdown" size={11} />
                </button>
                {versionsOpen && (
                  <div className="absolute left-0 top-full z-30 mt-1 w-72 overflow-hidden rounded-xl border border-default bg-surface py-1 text-[12.5px] shadow-md shadow-movexum-svart/10">
                    {versions.map((v) => (
                      <div key={v.rev} className="flex items-center gap-2 px-3 py-1.5">
                        <span className="min-w-0 flex-1">
                          <span className="block text-foreground">
                            Version {v.rev}
                            {v.rev === rev ? ' (aktuell)' : ''}
                          </span>
                          <span className="block text-[11px] text-foreground-subtle">
                            {v.by === 'agent' ? 'Chatten' : 'Du'} · {relative(v.at)}
                          </span>
                        </span>
                        {v.rev !== rev && (
                          <button
                            type="button"
                            onClick={() => void restore(v.rev)}
                            className="shrink-0 rounded-md border border-default px-2 py-1 text-[11.5px] text-foreground-muted transition hover:border-strong hover:text-foreground"
                          >
                            Återställ
                          </button>
                        )}
                      </div>
                    ))}
                    <p className="border-t border-default px-3 py-1.5 text-[11px] text-foreground-subtle">
                      De tio senaste versionerna sparas. Att återställa skapar en ny version — inget skrivs över.
                    </p>
                  </div>
                )}
              </span>
            )}
            <span aria-live="polite">
              {saving ? 'Sparar …' : dirty ? 'Osparade ändringar' : chatBusy ? 'Chatten arbetar …' : rev > 0 ? 'Sparat' : ''}
            </span>
          </div>
        </div>
        {draft && (
          <>
            <button type="button" className={HEAD_BTN} onClick={undo} disabled={undoCount === 0 || saving} title="Ångra (Ctrl+Z)">
              <Icon name="rotate-ccw" size={13} />
              <span className="hidden sm:inline">Ångra</span>
            </button>
            <button type="button" className={HEAD_BTN} onClick={redo} disabled={redoCount === 0 || saving} title="Gör om (Ctrl+Y)" aria-label="Gör om">
              <Icon name="redo" size={13} />
            </button>
            <button
              type="button"
              onClick={() => void save()}
              disabled={!dirty || saving}
              title="Spara (Ctrl+S)"
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-[12.5px] font-medium transition disabled:cursor-not-allowed ${
                dirty ? 'bg-brand text-brand-foreground hover:bg-brand-hover' : 'border border-default text-foreground-subtle'
              }`}
            >
              <Icon name="check" size={13} />
              Spara
            </button>
          </>
        )}
        {formats.length > 1 ? (
          <div className="relative">
            <button
              type="button"
              className={HEAD_BTN}
              onClick={() => setDownloadOpen((v) => !v)}
              disabled={saving}
              aria-haspopup="menu"
              aria-expanded={downloadOpen}
              title="Ladda ned eller exportera"
            >
              <Icon name="download" size={13} />
              <span className="hidden sm:inline">Ladda ned</span>
              <Icon name="chevdown" size={11} />
            </button>
            {downloadOpen && (
              <>
                <button type="button" aria-hidden tabIndex={-1} className="fixed inset-0 z-20 cursor-default" onClick={() => setDownloadOpen(false)} />
                <div
                  role="menu"
                  aria-label="Ladda ned som"
                  className="absolute right-0 top-full z-30 mt-1 w-56 overflow-hidden rounded-xl border border-default bg-surface py-1 text-[12.5px] shadow-md shadow-movexum-svart/10"
                >
                  <div className="px-3 pb-1 pt-1.5 text-[11px] text-foreground-subtle">Ladda ned som</div>
                  {formats.map((f) => (
                    <button
                      key={f}
                      type="button"
                      role="menuitem"
                      onClick={() => void download(f)}
                      className="flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-foreground transition hover:bg-canvas-muted"
                    >
                      <span>{EXPORT_FORMAT_LABEL[f]}</span>
                      {f === kind ? <span className="text-[11px] text-foreground-subtle">original</span> : null}
                    </button>
                  ))}
                  {kind === 'pptx' ? (
                    <p className="border-t border-default px-3 py-1.5 text-[11px] text-foreground-subtle">
                      PDF: bild för bild. Word: samma innehåll som löpande dokument. Talarmanuset följer bara med i PowerPoint.
                    </p>
                  ) : null}
                </div>
              </>
            )}
          </div>
        ) : (
          <button type="button" className={HEAD_BTN} onClick={() => void download()} disabled={saving} title={`Ladda ned ${state?.file.filename || file.filename}`}>
            <Icon name="download" size={13} />
            <span className="hidden sm:inline">Ladda ned</span>
          </button>
        )}
        {variant === 'side' && (
          <button
            type="button"
            className={`${HEAD_BTN.replace('inline-flex ', '')} hidden lg:inline-flex`}
            onClick={() => setExpanded((v) => !v)}
            title={expanded ? 'Visa bredvid chatten' : 'Visa i helskärm'}
            aria-label={expanded ? 'Visa bredvid chatten' : 'Visa i helskärm'}
          >
            <Icon name={expanded ? 'panel-right' : 'expand'} size={13} />
          </button>
        )}
        <button type="button" className={HEAD_BTN} onClick={close} title="Stäng dokumentet" aria-label="Stäng dokumentet">
          <Icon name="x" size={14} />
        </button>
      </header>

      {conflict && (
        <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-default bg-movexum-pastell-gul px-4 py-2 text-[12.5px] text-movexum-morkorange">
          <span className="min-w-0 flex-1">Chatten har sparat en nyare version av dokumentet medan du redigerade.</span>
          <button
            type="button"
            onClick={() => void load(true)}
            className="shrink-0 rounded-lg border border-movexum-morkgul px-3 py-1 font-medium transition hover:opacity-80"
          >
            Läs in senaste (dina osparade ändringar försvinner)
          </button>
        </div>
      )}
      {error && (
        <div className="flex shrink-0 items-start gap-2 border-b border-default bg-movexum-pastell-orange px-4 py-2 text-[12.5px] text-movexum-morkorange" role="alert">
          <span className="min-w-0 flex-1">{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Stäng meddelandet">
            <Icon name="x" size={12} />
          </button>
        </div>
      )}
      {notice && !error && (
        <div className="shrink-0 border-b border-default bg-movexum-pastell-gron px-4 py-1.5 text-[12.5px] text-movexum-morkgron" role="status">
          {notice}
        </div>
      )}

      {loading && !draft ? (
        <div className="flex flex-1 items-center justify-center text-[13px] text-foreground-subtle">Öppnar dokumentet …</div>
      ) : draft && state ? (
        // En flytt (dra och släpp) blir alltid ett eget ångra-steg.
        <DocLogosProvider logos={state.logos ?? { light: null, dark: null }}>
        <DocDndProvider onBegin={() => (lastChange.current = 0)}>
          <DocSurface className="mx-doc flex min-h-0 flex-1 flex-col" data-accent={draft.accent ?? 'blue'} data-theme={draft.theme ?? 'light'}>
            {draft.kind === 'pptx' ? (
              <DeckView spec={draft} photos={state.photos} onChange={change} epoch={epoch} />
            ) : draft.kind === 'xlsx' ? (
              <SheetView spec={draft} onChange={change} epoch={epoch} />
            ) : (
              <PaperView spec={draft} photos={state.photos} onChange={change} epoch={epoch} />
            )}
          </DocSurface>
        </DocDndProvider>
        </DocLogosProvider>
      ) : state && !state.editable ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 overflow-y-auto p-6 text-center">
          {file.preview_svg && (
            <BrandSvgImage
              svg={file.preview_svg}
              alt={`Förhandsgranskning av ${file.filename}`}
              className="w-full max-w-[560px] rounded-2xl border border-default"
            />
          )}
          <p className="max-w-[440px] text-[13px] text-foreground-muted">
            Det här dokumentet skapades innan dokument kunde visas och redigeras i chatten. Ladda ned filen, eller be chatten skapa
            dokumentet på nytt så öppnas det här.
          </p>
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center p-6 text-center text-[13px] text-foreground-subtle">
          Dokumentet kunde inte öppnas.
        </div>
      )}

      <footer className="shrink-0 border-t border-default bg-surface px-4 py-1.5 text-[11px] text-foreground-subtle">
        {kind === 'xlsx' ? (
          <>
            Skriv i en cell eller i formelfältet — formler börjar med = (t.ex. =SUMMA(B2:B10)). Dra i cellens hörn för att fylla, högerklicka
            för fler val. Excel-filen har samma celler och formler, och ett blad sist (”Om dokumentet”) med titel och AI-raden.{' '}
          </>
        ) : (
          <>
            Klicka i texten för att ändra, och dra i handtaget (de sex prickarna) för att flytta punkter, block och bilder — större ändringar
            kan du be chatten om. Den nedladdade filen har samma innehåll; radbrytningar kan skilja något.{' '}
          </>
        )}
        {AI_DISCLAIMER}.
      </footer>
    </section>
  );
});
