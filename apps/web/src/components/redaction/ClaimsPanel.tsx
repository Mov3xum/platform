'use client';

import { useRef, useState } from 'react';
import {
  REDACTION_CLAIM_ACCEPT,
  REDACTION_CLAIM_MAX_BYTES,
  REDACTION_MAX_CLAIMS,
  isClaimFilename,
  type RedactionClaimView
} from '@platform/shared';
import { Icon } from '@/components/proto';
import { FileDropZone } from '@/components/FileDropZone';
import { Notice, SidePanel, apiJson, btnGhost, btnPrimary, inputClass } from './ui';

/**
 * Anbudsgivarens sekretessbegäran (CLAUDE.md § 71.9). Underlaget laddas upp
 * som fil eller klistras in; bara den utlästa texten sparas på ärendet.
 * Texten följer med AI-förslagen och assistentens frågor — som underlag,
 * inte som beslut: begäran binder inte myndigheten.
 */
export function ClaimsPanel({
  apiBase,
  claims,
  aiEnabled,
  onChange
}: {
  apiBase: string;
  claims: RedactionClaimView[];
  aiEnabled: boolean;
  onChange: (claims: RedactionClaimView[]) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState('');
  const full = claims.length >= REDACTION_MAX_CLAIMS;

  async function upload(file: File) {
    setError(null);
    setNote(null);
    if (!isClaimFilename(file.name)) {
      setError('Filen måste vara PDF, Word (.docx) eller text (.txt, .md).');
      return;
    }
    if (file.size > REDACTION_CLAIM_MAX_BYTES) {
      setError('Filen är för stor (högst 15 MB).');
      return;
    }
    setBusy(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch(`${apiBase}/claims`, { method: 'POST', body: form });
      const data = (await res.json().catch(() => ({}))) as { claims?: RedactionClaimView[]; truncated?: boolean; error?: string };
      if (!res.ok || !data.claims) {
        setError(data.error ?? `Uppladdningen misslyckades (${res.status}).`);
        return;
      }
      onChange(data.claims);
      setNote(data.truncated ? 'Underlaget är sparat. Texten var lång och har kapats.' : 'Underlaget är sparat.');
    } catch {
      setError('Servern gick inte att nå. Försök igen.');
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  async function savePasted() {
    setError(null);
    setNote(null);
    setBusy(true);
    const res = await apiJson<{ claims: RedactionClaimView[]; truncated: boolean }>(`${apiBase}/claims`, 'POST', {
      text: pasted,
      name: 'Inklistrad text'
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    onChange(res.data.claims);
    setPasted('');
    setPasting(false);
    setNote(res.data.truncated ? 'Texten är sparad. Den var lång och har kapats.' : 'Texten är sparad.');
  }

  async function remove(id: string) {
    setError(null);
    setNote(null);
    setBusy(true);
    const res = await apiJson<{ claims: RedactionClaimView[] }>(`${apiBase}/claims?claim=${encodeURIComponent(id)}`, 'DELETE');
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    onChange(res.data.claims);
  }

  return (
    <SidePanel title={`Anbudsgivarens sekretessbegäran${claims.length > 0 ? ` · ${claims.length}` : ''}`}>
      <p className="text-xs text-foreground-muted">
        Ladda upp det anbudsgivaren har skrivit om vad den vill ha sekretess för.
        {aiEnabled ? ' AI-förslagen och assistenten tar hänsyn till det.' : ''} Begäran är ett underlag — den binder er inte.
      </p>

      {claims.length > 0 && (
        <ul className="mt-3 space-y-2">
          {claims.map((c) => (
            <li key={c.id} className="rounded-xl border border-default p-2 text-xs">
              <div className="flex items-start gap-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-foreground">{c.name}</span>
                  <span className="mx-tnum text-foreground-subtle">
                    {c.chars.toLocaleString('sv-SE')} tecken{c.truncated ? ' · kapad' : ''}
                  </span>
                </span>
                <button
                  type="button"
                  className="shrink-0 text-movexum-morkorange hover:underline disabled:opacity-50 dark:text-movexum-orange"
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm(`Ta bort underlaget "${c.name}"?`)) void remove(c.id);
                  }}
                >
                  Ta bort
                </button>
              </div>
              <p className="mt-1 line-clamp-3 text-foreground-muted">{c.preview}</p>
            </li>
          ))}
        </ul>
      )}

      {!full && (
        <div className="mt-3 space-y-2">
          <FileDropZone inputRef={inputRef} accept={REDACTION_CLAIM_ACCEPT} disabled={busy} label="Släpp underlaget här">
            <input
              ref={inputRef}
              type="file"
              accept={REDACTION_CLAIM_ACCEPT}
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void upload(file);
              }}
            />
            <div className="flex flex-wrap gap-2">
              <button type="button" className={btnGhost} disabled={busy} onClick={() => inputRef.current?.click()}>
                <Icon name="upload" size={12} /> {busy ? 'Läser…' : 'Ladda upp fil'}
              </button>
              <button type="button" className={btnGhost} disabled={busy} onClick={() => setPasting((v) => !v)}>
                <Icon name="pencil" size={12} /> Klistra in text
              </button>
            </div>
          </FileDropZone>
          {pasting && (
            <div>
              <textarea
                value={pasted}
                onChange={(e) => setPasted(e.target.value)}
                rows={5}
                placeholder="Klistra in anbudsgivarens begäran här"
                className={inputClass}
                aria-label="Anbudsgivarens begäran som text"
              />
              <button type="button" className={`${btnPrimary} mt-2`} disabled={busy || pasted.trim().length < 10} onClick={() => void savePasted()}>
                Spara texten
              </button>
            </div>
          )}
          <p className="text-[11px] text-foreground-subtle">
            PDF, Word eller text, högst 15 MB. Bara texten sparas, inte filen. Personnummer skrivs över.
          </p>
        </div>
      )}
      {full && <p className="mt-2 text-xs text-foreground-subtle">Högst {REDACTION_MAX_CLAIMS} underlag per ärende.</p>}

      {note && <p className="mt-2 text-xs text-movexum-gron">{note}</p>}
      {error && (
        <div className="mt-2">
          <Notice kind="error">{error}</Notice>
        </div>
      )}
    </SidePanel>
  );
}
