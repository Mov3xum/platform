'use client';

import { useState } from 'react';

/**
 * Tipsformuläret på den publika sidan (§ 74). POST:ar till
 * /api/public/tips/<slug>; servern validerar och skriver — klienten är
 * aldrig gränsen.
 */
export function PublicTipForm({ endpoint, tenantName }: { endpoint: string; tenantName: string }) {
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title, text, url, submitter_name: name, submitter_email: email, consent })
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? 'Tipset kunde inte skickas. Försök igen.');
        return;
      }
      setDone(true);
    } catch {
      setError('Tipset kunde inte skickas. Kontrollera uppkopplingen och försök igen.');
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="rounded-3xl border border-default bg-surface p-6">
        <h2 className="font-heading text-xl font-semibold">Tack för tipset!</h2>
        <p className="mt-2 text-[14px] leading-relaxed text-foreground-muted">
          Det ligger nu hos {tenantName}s kommunikatör, som väljer vad som går ut i nästa nummer.
        </p>
        <button
          type="button"
          className="mt-4 text-[13px] font-semibold underline decoration-strong underline-offset-4"
          onClick={() => {
            setDone(false);
            setTitle('');
            setText('');
            setUrl('');
          }}
        >
          Skicka ett tips till
        </button>
      </div>
    );
  }

  const input = 'w-full rounded-xl border border-default bg-surface px-3 py-2.5 text-[15px] text-foreground outline-none focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila';
  const label = 'block text-[12px] font-semibold uppercase tracking-[0.12em] text-foreground-subtle';

  return (
    <form onSubmit={submit} className="grid gap-5 rounded-3xl border border-default bg-surface p-6">
      <label className="grid gap-1.5">
        <span className={label}>Rubrik</span>
        <input className={input} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} placeholder="Vad handlar det om?" />
      </label>
      <label className="grid gap-1.5">
        <span className={label}>Berätta mer</span>
        <textarea className={input} rows={5} value={text} onChange={(e) => setText(e.target.value)} maxLength={3000} placeholder="Varför är det intressant för läsarna? Skriv inga personuppgifter om andra." />
      </label>
      <label className="grid gap-1.5">
        <span className={label}>Länk (valfritt)</span>
        <input className={input} value={url} onChange={(e) => setUrl(e.target.value)} inputMode="url" placeholder="https://…" />
      </label>
      <div className="grid gap-5 sm:grid-cols-2">
        <label className="grid gap-1.5">
          <span className={label}>Ditt namn (valfritt)</span>
          <input className={input} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="name" />
        </label>
        <label className="grid gap-1.5">
          <span className={label}>Din e-post (valfritt)</span>
          <input className={input} value={email} onChange={(e) => setEmail(e.target.value)} inputMode="email" autoComplete="email" maxLength={200} />
        </label>
      </div>
      <label className="flex items-start gap-3 text-[13px] leading-relaxed text-foreground-muted">
        <input type="checkbox" className="mt-1" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        <span>
          Jag godkänner att {tenantName} sparar tipset och, om jag angett dem, mitt namn och min e-post för att kunna
          återkoppla. Uppgifterna hanteras inom EU och används bara för nyhetsbrevet.
        </span>
      </label>
      {error ? <p className="text-[13px] text-movexum-morkorange dark:text-movexum-orange">{error}</p> : null}
      <div>
        <button
          type="submit"
          disabled={busy || !consent || (!title.trim() && !text.trim())}
          className="inline-flex items-center gap-2 rounded-full bg-brand px-6 py-3 text-sm font-semibold text-brand-foreground transition hover:bg-brand-hover disabled:opacity-50"
        >
          {busy ? 'Skickar…' : 'Skicka tipset'}
        </button>
      </div>
    </form>
  );
}
