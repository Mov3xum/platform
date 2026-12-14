'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  formatPageRanges,
  summarizeRedactionMasks,
  type RedactionMask,
  type RedactionReport
} from '@platform/shared';
import { Icon } from '@/components/proto';
import { PdfPageView } from './PdfPageView';
import { openPdf, type OpenedPdf } from './pdf-client';
import { Notice, SidePanel, apiJson, btnGhost, btnPrimary, formatBytes } from './ui';

export interface ResultRedaction {
  id: string;
  procurementId: string;
  outputName: string;
  outputSize: number;
  masks: RedactionMask[];
  report: RedactionReport | null;
  finalizedAt: string;
  finalizedByName: string | null;
  canManage: boolean;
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
    else router.push(`/upphandlingar/${redaction.procurementId}/maskning`);
  }

  const report = redaction.report;
  const summary = summarizeRedactionMasks(redaction.masks);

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
          <p className="mt-2 text-xs text-foreground-subtle">
            Underlag för beslutet om utlämnande.{' '}
            <Link href="/diarium?vy=utlamnanden" className="text-link hover:underline">
              Logga utlämnandet i diariet
            </Link>
          </p>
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
