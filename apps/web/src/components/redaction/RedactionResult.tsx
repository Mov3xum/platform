'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  countPdfEndMarkers,
  formatPageRanges,
  redactionBasisText,
  summarizeRedactionMasks,
  type RedactionMask,
  type RedactionReport
} from '@platform/shared';
import { Icon } from '@/components/proto';
import { FileDropZone } from '@/components/FileDropZone';
import { PdfPageView } from './PdfPageView';
import { openPdf, type OpenedPdf } from './pdf-client';
import { Notice, SidePanel, apiJson, btnGhost, btnPrimary, formatBytes, inputClass } from './ui';

export interface ResultRedaction {
  id: string;
  /** Listan ärendet hör till (upphandlingens eller den fristående). */
  listHref: string;
  outputName: string;
  outputSize: number;
  masks: RedactionMask[];
  report: RedactionReport | null;
  finalizedAt: string;
  finalizedByName: string | null;
  canManage: boolean;
  /** Får logga utlämnanden i diariet (admin/inkubatorledning). */
  canLogDisclosure: boolean;
  disclosedAt: string;
  disclosureCount: number;
  keep: boolean;
  /** Datum då ärendet tas bort automatiskt (`null` = tas inte bort). */
  expiresOn: string | null;
  /** Gallringstiden i dagar (`null` = avstängd). */
  retentionDays: number | null;
}

interface Recheck {
  ok: boolean;
  checkedAt: string;
  revisions: number;
  problems: string[];
}

/** Utfallet när en fil från datorn jämförs med den maskade filen som skapades här. */
type Compare =
  | { state: 'same'; name: string }
  | { state: 'different'; name: string; revisions: number; isPdf: boolean }
  | { state: 'error'; message: string };

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function swedishTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('sv-SE', { timeZone: 'Europe/Stockholm', dateStyle: 'short', timeStyle: 'short' });
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}

function Check({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2">
      <span className={ok ? 'text-movexum-gron' : 'text-movexum-morkorange'} aria-hidden>
        <Icon name={ok ? 'check' : 'alert'} size={14} />
      </span>
      <span>{children}</span>
    </li>
  );
}

/**
 * Den färdiga maskade filen (CLAUDE.md § 71): kontrollrapporten, nedladdning
 * och en visning av FILEN SJÄLV — det som visas här är det som lämnas ut.
 */
export function RedactionResult({ redaction }: { redaction: ResultRedaction }) {
  const router = useRouter();
  const apiBase = `/api/procurements/redactions/${redaction.id}`;
  const maskedUrl = `${apiBase}/file?kind=masked`;
  const [pdf, setPdf] = useState<OpenedPdf | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [recheck, setRecheck] = useState<Recheck | null>(null);
  const [rechecking, setRechecking] = useState(false);
  const [compare, setCompare] = useState<Compare | null>(null);
  const [comparing, setComparing] = useState(false);
  const [keep, setKeep] = useState(redaction.keep);
  const [disclosedAt, setDisclosedAt] = useState(redaction.disclosedAt);
  const [disclosureCount, setDisclosureCount] = useState(redaction.disclosureCount);
  const [summaryText, setSummaryText] = useState('');
  const [requestedAt, setRequestedAt] = useState('');
  const [basisText, setBasisText] = useState(() => redactionBasisText(redaction.masks));
  const [note, setNote] = useState('');
  const [disclosing, setDisclosing] = useState(false);
  const [disclosureError, setDisclosureError] = useState<string | null>(null);
  const [width, setWidth] = useState(800);
  const columnRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    let opened: OpenedPdf | null = null;
    (async () => {
      try {
        const res = await fetch(maskedUrl, { cache: 'no-store' });
        if (!res.ok) throw new Error('Den maskade filen kunde inte hämtas.');
        opened = await openPdf(await res.arrayBuffer());
        if (cancelled) {
          void opened.doc.destroy();
          return;
        }
        setPdf(opened);
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : 'Den maskade filen kunde inte öppnas.');
      }
    })();
    return () => {
      cancelled = true;
      if (opened) void opened.doc.destroy();
    };
  }, [maskedUrl]);

  useEffect(() => {
    const el = columnRef.current;
    if (!el) return;
    const measure = () => setWidth(Math.max(280, Math.min(el.clientWidth - 24, 980)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  async function reopen() {
    if (!window.confirm('Öppna ärendet för ändring? Den maskade filen tas bort och skapas på nytt när du är klar.')) return;
    setBusy(true);
    const res = await apiJson(apiBase, 'POST', { action: 'reopen' });
    setBusy(false);
    if (!res.ok) setError(res.error);
    else router.refresh();
  }

  async function remove() {
    if (!window.confirm('Ta bort ärendet med original, maskningar och maskad fil? Det går inte att ångra.')) return;
    setBusy(true);
    const res = await apiJson(apiBase, 'DELETE');
    setBusy(false);
    if (!res.ok) setError(res.error);
    else router.push(redaction.listHref);
  }

  async function verifyAgain() {
    setRechecking(true);
    setError(null);
    const res = await apiJson<Recheck>(apiBase, 'POST', { action: 'verify' });
    setRechecking(false);
    if (!res.ok) setError(res.error);
    else
      setRecheck({
        ok: res.data.ok === true,
        checkedAt: String(res.data.checkedAt ?? ''),
        revisions: Number(res.data.revisions) || 0,
        problems: Array.isArray(res.data.problems) ? res.data.problems.map(String) : []
      });
  }

  /**
   * Jämför en fil från datorn med den maskade filen som skapades här. Filen
   * läses i webbläsaren och skickas ingenstans: bara dess kontrollsumma
   * (SHA-256) räknas och ställs mot den som sparades när filen skapades.
   */
  async function compareFile(file: File | undefined) {
    if (!file) return;
    const expected = redaction.report?.outputSha256;
    if (!expected) {
      setCompare({ state: 'error', message: 'Ärendet saknar kontrollsumma att jämföra mot.' });
      return;
    }
    if (!window.crypto?.subtle) {
      setCompare({ state: 'error', message: 'Jämförelsen kräver en säker anslutning (https).' });
      return;
    }
    setComparing(true);
    setCompare(null);
    try {
      const buffer = await file.arrayBuffer();
      const sum = toHex(await window.crypto.subtle.digest('SHA-256', buffer));
      if (sum === expected) {
        setCompare({ state: 'same', name: file.name });
      } else {
        const bytes = new Uint8Array(buffer);
        const isPdf = bytes.length > 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
        setCompare({ state: 'different', name: file.name, revisions: isPdf ? countPdfEndMarkers(bytes) : 0, isPdf });
      }
    } catch {
      setCompare({ state: 'error', message: 'Filen kunde inte läsas.' });
    } finally {
      setComparing(false);
    }
  }

  async function toggleKeep(next: boolean) {
    setKeep(next);
    const res = await apiJson(apiBase, 'POST', { action: 'keep', keep: next });
    if (!res.ok) {
      setKeep(!next);
      setError(res.error);
    } else {
      router.refresh();
    }
  }

  async function logDisclosure() {
    setDisclosureError(null);
    if (summaryText.trim().length < 3) {
      setDisclosureError('Beskriv vad som begärdes ut.');
      return;
    }
    setDisclosing(true);
    const res = await apiJson<{ disclosedAt: string; count: number }>(apiBase, 'POST', {
      action: 'disclose',
      request_summary: summaryText,
      requested_at: requestedAt,
      secrecy_basis: basisText,
      note
    });
    setDisclosing(false);
    if (!res.ok) {
      setDisclosureError(res.error);
      return;
    }
    setDisclosedAt(String(res.data.disclosedAt ?? new Date().toISOString()));
    setDisclosureCount(Number(res.data.count) || disclosureCount + 1);
    setSummaryText('');
    setNote('');
    setRequestedAt('');
  }

  const report = redaction.report;
  const summary = summarizeRedactionMasks(redaction.masks);
  const fromAi = redaction.masks.filter((m) => m.origin).length;

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="min-w-0">
        <div ref={columnRef} className="overflow-x-auto rounded-3xl border border-default bg-canvas-muted p-3">
          {loadError ? (
            <Notice kind="error">{loadError}</Notice>
          ) : !pdf ? (
            <p className="p-10 text-center text-sm text-foreground-subtle">Öppnar den maskade filen…</p>
          ) : (
            <div className="space-y-4">
              {pdf.sizes.map((size, i) => (
                <div key={i}>
                  <div className="mx-auto mb-1 text-xs text-foreground-subtle mx-tnum" style={{ width }}>
                    Sidan {i + 1}
                  </div>
                  <PdfPageView doc={pdf.doc} pageNumber={i + 1} size={size} width={width} />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <aside className="space-y-4 lg:sticky lg:top-4 lg:max-h-[calc(100dvh-7rem)] lg:self-start lg:overflow-y-auto">
        {error && <Notice kind="error">{error}</Notice>}

        <SidePanel title="Maskad fil">
          <p className="break-words text-sm text-foreground">{redaction.outputName}</p>
          <p className="mt-1 text-xs text-foreground-subtle mx-tnum">
            {formatBytes(redaction.outputSize)}
            {redaction.finalizedAt ? ` · skapad ${redaction.finalizedAt.slice(0, 16).replace('T', ' ')}` : ''}
            {redaction.finalizedByName ? ` av ${redaction.finalizedByName}` : ''}
          </p>
          <a href={maskedUrl} className={`${btnPrimary} mt-3 w-full justify-center`} download>
            <Icon name="download" size={14} /> Ladda ned maskad fil
          </a>
          <p className="mt-3 text-xs text-foreground-subtle">
            Bläddra igenom filen till vänster innan den lämnas ut. Det som visas där är filen som laddas ned.
          </p>
        </SidePanel>

        <SidePanel title="Kontroll av filen">
          {report ? (
            <>
              <ul className="space-y-1.5 text-sm text-foreground-muted">
                <Check ok={report.imagesOnly}>Varje sida är en bild och inget annat ({report.pages} sidor)</Check>
                <Check ok={report.textChars === 0}>
                  {report.textChars === 0 ? 'Ingen text går att läsa ut ur filen' : `${report.textChars} tecken text i filen`}
                </Check>
                <Check ok={report.pixelCheckedMasks === report.masks}>
                  {report.pixelCheckedMasks} av {report.masks} maskerade ytor kontrollerade pixel för pixel: helsvarta
                </Check>
                <Check ok={report.annotations === 0 && report.attachments === 0 && !report.hasForms && !report.hasJavascript && !report.hasOutline}>
                  Inga kommentarer, bilagor, bokmärken, formulär eller skript
                </Check>
                <Check ok={!report.hasXmpMetadata}>Ingen metadata från originalet</Check>
                {report.revisions > 0 && (
                  <Check ok={report.revisions === 1}>
                    {report.revisions === 1
                      ? 'Filen har en enda PDF-revision och är skapad från noll: inget tidigare innehåll ligger kvar'
                      : `Filen har ${report.revisions} PDF-revisioner`}
                  </Check>
                )}
              </ul>
              <dl className="mt-3 space-y-1 text-xs text-foreground-subtle">
                <div>
                  <dt className="inline font-semibold">Upplösning: </dt>
                  <dd className="inline mx-tnum">{report.dpi} dpi</dd>
                </div>
                <div className="break-all">
                  <dt className="inline font-semibold">Kontrollsumma maskad fil: </dt>
                  <dd className="inline mx-tnum">{report.outputSha256}</dd>
                </div>
                <div className="break-all">
                  <dt className="inline font-semibold">Kontrollsumma original: </dt>
                  <dd className="inline mx-tnum">{report.originalSha256}</dd>
                </div>
              </dl>
            </>
          ) : (
            <p className="text-sm text-foreground-subtle">Kontrollrapporten saknas.</p>
          )}
          <button type="button" className={`${btnGhost} mt-3`} onClick={verifyAgain} disabled={rechecking}>
            <Icon name="shield" size={12} /> {rechecking ? 'Kontrollerar…' : 'Kontrollera filen på nytt'}
          </button>
          {recheck && (
            <div className="mt-2 text-xs" aria-live="polite">
              {recheck.ok ? (
                <p className="text-movexum-morkgron dark:text-movexum-pastell-gron">
                  Kontrollerad {swedishTime(recheck.checkedAt)}: den sparade filen är oförändrad och klarar alla kontroller.
                  {recheck.revisions === 1 ? ' Den har en enda PDF-revision — inget tidigare innehåll ligger kvar i filen.' : ''}
                </p>
              ) : (
                <div className="text-movexum-morkorange dark:text-movexum-pastell-orange">
                  <p className="font-semibold">Kontrollen gick inte igenom. Lämna inte ut filen.</p>
                  <ul className="mt-1 list-disc pl-4">
                    {recheck.problems.slice(0, 8).map((p, i) => (
                      <li key={i}>{p}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
          {report && (
            <div className="mt-4 border-t border-default pt-3">
              <p className="text-xs font-semibold text-foreground-muted">Är filen på din dator samma fil?</p>
              <p className="mt-1 text-xs text-foreground-subtle">
                Välj eller släpp en fil för att jämföra den med den maskade filen som skapades här. Filen läses i webbläsaren och
                skickas ingenstans.
              </p>
              <FileDropZone accept=".pdf,application/pdf" label="Släpp filen för att jämföra" className="mt-2">
                <label className={`${btnGhost} cursor-pointer`}>
                  <Icon name="copy" size={12} /> {comparing ? 'Jämför…' : 'Jämför en fil'}
                  <input
                    type="file"
                    accept=".pdf,application/pdf"
                    className="sr-only"
                    disabled={comparing}
                    onChange={(e) => {
                      void compareFile(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                </label>
              </FileDropZone>
              {compare && (
                <div className="mt-2 text-xs" aria-live="polite">
                  {compare.state === 'same' ? (
                    <p className="text-movexum-morkgron dark:text-movexum-pastell-gron">
                      <span className="break-words font-semibold">{compare.name}</span> är identisk med den maskade filen som skapades
                      här (samma kontrollsumma). Kontrollen ovan gäller den filen.
                    </p>
                  ) : compare.state === 'different' ? (
                    <div className="text-movexum-morkorange dark:text-movexum-pastell-orange">
                      <p>
                        <span className="break-words font-semibold">{compare.name}</span> är inte samma fil som skapades här. Den
                        har ändrats efter nedladdningen, till exempel sparats om i ett annat program, eller är en annan fil.
                      </p>
                      {compare.isPdf && compare.revisions !== 1 && (
                        <p className="mt-1">
                          Filen du jämförde har {compare.revisions} PDF-revisioner. Filen som skapades här har en.
                        </p>
                      )}
                      <p className="mt-1 font-semibold">Lämna ut filen som laddas ned härifrån, inte den här.</p>
                    </div>
                  ) : (
                    <p className="text-movexum-morkorange dark:text-movexum-pastell-orange">{compare.message}</p>
                  )}
                </div>
              )}
            </div>
          )}
        </SidePanel>

        <SidePanel title={`Maskningar · ${summary.total}`}>
          {summary.total === 0 ? (
            <p className="text-sm text-foreground-subtle">Filen har inga maskningar.</p>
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
          {fromAi > 0 && (
            <p className="mt-2 text-xs text-foreground-muted">
              {fromAi} av {summary.total} maskningar började som förslag från AI eller plattformens mönsterregel och godkändes av en
              människa.
            </p>
          )}
          <p className="mt-2 text-xs text-foreground-subtle">Underlag för beslutet om utlämnande.</p>
        </SidePanel>

        <SidePanel title="Utlämnande">
          {disclosureCount > 0 && (
            <p className="mb-2 text-sm text-foreground-muted">
              Loggat i diariet {disclosedAt ? swedishTime(disclosedAt) : ''}
              {disclosureCount > 1 ? ` (${disclosureCount} utlämnanden)` : ''}.{' '}
              <Link href="/diarium?vy=utlamnanden" className="text-link hover:underline">
                Visa i diariet
              </Link>
            </p>
          )}
          {redaction.canLogDisclosure ? (
            <div className="space-y-2">
              {disclosureError && <Notice kind="error">{disclosureError}</Notice>}
              <label className="block text-xs font-semibold text-foreground-muted">
                Vad begärdes ut?
                <input
                  value={summaryText}
                  onChange={(e) => setSummaryText(e.target.value)}
                  maxLength={400}
                  className={`${inputClass} mt-1`}
                  placeholder="T.ex. anbud i upphandlingen av stödtjänst"
                />
              </label>
              <label className="block text-xs font-semibold text-foreground-muted">
                Begäran kom in (tomt = i dag)
                <input type="date" value={requestedAt} onChange={(e) => setRequestedAt(e.target.value)} className={`${inputClass} mt-1`} />
              </label>
              {summary.total > 0 && (
                <label className="block text-xs font-semibold text-foreground-muted">
                  Lagrum för maskningen
                  <input value={basisText} onChange={(e) => setBasisText(e.target.value)} maxLength={300} className={`${inputClass} mt-1`} />
                </label>
              )}
              <label className="block text-xs font-semibold text-foreground-muted">
                Anteckning (valfritt)
                <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={600} className={`${inputClass} mt-1`} />
              </label>
              <button type="button" className={btnGhost} onClick={logDisclosure} disabled={disclosing}>
                <Icon name="check" size={12} /> {disclosing ? 'Loggar…' : 'Logga utlämnandet i diariet'}
              </button>
              <p className="text-xs text-foreground-subtle">
                Loggas som {summary.total > 0 ? '”Utlämnad med maskning”' : '”Utlämnad”'}. Skriv inte vem som begärde ut handlingen.
              </p>
            </div>
          ) : (
            <p className="text-xs text-foreground-subtle">
              Ledningen loggar utlämnandet i diariet när filen lämnas ut.{' '}
              <Link href="/diarium?vy=utlamnanden" className="text-link hover:underline">
                Öppna diariet
              </Link>
            </p>
          )}
        </SidePanel>

        <SidePanel title="Gallring">
          <p className="text-sm text-foreground-muted">
            {keep
              ? 'Ärendet behålls tills någon tar bort det.'
              : redaction.expiresOn
                ? `Ärendet med original och maskad fil tas bort automatiskt ${redaction.expiresOn}${
                    redaction.retentionDays ? ` (${redaction.retentionDays} dagar efter senaste ändring)` : ''
                  }.`
                : 'Ärendet tas inte bort automatiskt.'}
          </p>
          {redaction.canManage && (
            <label className="mt-2 flex items-center gap-2 text-sm text-foreground">
              <input type="checkbox" checked={keep} onChange={(e) => toggleKeep(e.target.checked)} />
              Behåll tills vidare
            </label>
          )}
        </SidePanel>

        <div className="flex flex-wrap gap-2">
          <button type="button" className={btnGhost} onClick={reopen} disabled={busy}>
            <Icon name="pencil" size={12} /> Öppna för ändring
          </button>
          {redaction.canManage && (
            <button type="button" className={btnGhost} onClick={remove} disabled={busy}>
              <Icon name="trash" size={12} /> Ta bort ärendet
            </button>
          )}
        </div>
      </aside>
    </div>
  );
}
