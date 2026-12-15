'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { buildHrImportTemplateCsv, formatDateKey } from '@platform/shared';
import { Icon } from '@/components/proto/Icon';
import { FileDropZone } from '@/components/FileDropZone';
import { BTN_PRIMARY, BTN_SECONDARY, CARD, CardTitle, Notice, StatusChip } from '@/components/hr/ui';
import { hrUpload } from '@/lib/hr/client';
import type { ImportResult } from '@/lib/hr/import.server';

const ACTION: Record<string, { label: string; tone: 'green' | 'blue' | 'orange' }> = {
  create: { label: 'Läggs upp', tone: 'green' },
  update: { label: 'Uppdateras', tone: 'blue' },
  skip: { label: 'Hoppas över', tone: 'orange' }
};

export function ImportForm({ columns }: { columns: Array<{ label: string; hint: string }> }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);

  function downloadTemplate() {
    const blob = new Blob([buildHrImportTemplateCsv()], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'personalregister-mall.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  async function run(commit: boolean) {
    if (!file || busy) return;
    setBusy(true);
    setError(null);
    const res = await hrUpload('employees-import', { commit: commit ? '1' : '0' }, file);
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setResult(res.result as ImportResult);
  }

  const toImport = result ? result.created + result.updated : 0;

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_420px]">
      <div className="min-w-0 space-y-6">
        <section className={`${CARD} space-y-5 p-5`}>
          <CardTitle
            icon="upload"
            tone="blue"
            title="Importera från Excel eller CSV"
            hint="Varje rad matchas på e-post mot en person som redan har konto. Inga konton skapas och inget sparas förrän du bekräftar."
          />
          <FileDropZone inputRef={fileRef}>
            <label className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-dashed border-strong bg-canvas-subtle px-4 py-8 text-center text-[13px] text-foreground-muted transition hover:bg-canvas-muted">
              <Icon name="upload" size={22} />
              <span className="font-semibold text-foreground">{file ? file.name : 'Välj fil eller släpp den här'}</span>
              <span>.xlsx eller .csv, högst 500 rader</span>
              <input
                ref={fileRef}
                type="file"
                accept=".xlsx,.csv,.txt"
                className="sr-only"
                onChange={(e) => {
                  setFile(e.target.files?.[0] ?? null);
                  setResult(null);
                  setError(null);
                }}
              />
            </label>
          </FileDropZone>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={BTN_PRIMARY} disabled={!file || busy} onClick={() => void run(false)}>
              <Icon name="eye" size={16} />
              {busy ? 'Läser…' : 'Förhandsgranska'}
            </button>
            <button type="button" className={BTN_SECONDARY} onClick={downloadTemplate}>
              <Icon name="download" size={15} />
              Ladda ned mall
            </button>
          </div>
          {error && <Notice tone="orange">{error}</Notice>}
        </section>

        {result && (
          <section className={`${CARD} space-y-4 p-5`}>
            <CardTitle
              icon={result.committed ? 'check' : 'eye'}
              tone={result.committed ? 'green' : 'ink'}
              title={result.committed ? 'Importen är klar' : 'Förhandsgranskning'}
              hint={`${result.created} läggs upp · ${result.updated} uppdateras · ${result.skipped} hoppas över`}
            />
            {result.warnings.length > 0 && (
              <Notice tone="yellow">
                <ul className="list-disc space-y-0.5 pl-4">
                  {result.warnings.slice(0, 20).map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </Notice>
            )}
            {result.ignoredColumns.length > 0 && (
              <p className="text-[12px] text-foreground-subtle">Kolumner som inte läses: {result.ignoredColumns.join(', ')}.</p>
            )}
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-left text-[13px]">
                <thead>
                  <tr className="border-b border-default text-[11px] uppercase tracking-wide text-foreground-subtle">
                    <th className="py-2 pr-3 font-semibold">Rad</th>
                    <th className="py-2 pr-3 font-semibold">Person</th>
                    <th className="py-2 pr-3 font-semibold">Anställning</th>
                    <th className="py-2 pr-3 font-semibold">Start</th>
                    <th className="py-2 pr-3 font-semibold">Chef</th>
                    <th className="py-2 font-semibold">Vad händer</th>
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((r) => (
                    <tr key={r.line} className="border-b border-default last:border-b-0">
                      <td className="py-2 pr-3 tabular-nums text-foreground-muted">{r.line}</td>
                      <td className="py-2 pr-3 font-semibold text-foreground">{r.name || '–'}</td>
                      <td className="py-2 pr-3 text-foreground">{r.employmentLabel || '–'}</td>
                      <td className="py-2 pr-3 text-foreground">{r.startDate ? formatDateKey(r.startDate) : '–'}</td>
                      <td className="py-2 pr-3 text-foreground">{r.managerName || '–'}</td>
                      <td className="py-2">
                        <StatusChip tone={ACTION[r.action].tone}>{ACTION[r.action].label}</StatusChip>
                        {r.note && <span className="ml-2 text-[12px] text-foreground-muted">{r.note}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {result.committed ? (
              <Link href="/personal/register" className={BTN_PRIMARY}>
                Öppna personalregistret
              </Link>
            ) : (
              <button type="button" className={BTN_PRIMARY} disabled={busy || toImport === 0} onClick={() => void run(true)}>
                <Icon name="check" size={16} />
                {busy ? 'Importerar…' : `Importera ${toImport} ${toImport === 1 ? 'person' : 'personer'}`}
              </button>
            )}
          </section>
        )}
      </div>

      <aside className={`${CARD} h-fit space-y-4 p-5`}>
        <CardTitle icon="table" tone="ink" title="Kolumner som läses" hint="Rubrikerna känns igen även med andra vanliga namn." />
        <dl className="space-y-3">
          {columns.map((c) => (
            <div key={c.label}>
              <dt className="text-[13px] font-semibold text-foreground">{c.label}</dt>
              <dd className="text-[12px] text-foreground-muted">{c.hint}</dd>
            </div>
          ))}
        </dl>
        <p className="border-t border-default pt-4 text-[12px] leading-snug text-foreground-subtle">
          Personnummer, lön och adress läses aldrig in, även om kolumnerna finns i filen.
        </p>
      </aside>
    </div>
  );
}
