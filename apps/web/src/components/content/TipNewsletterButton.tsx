'use client';

import { useState, useTransition } from 'react';
import { Icon } from '@/components/proto/Icon';
import { actionErrorMessage } from '@/lib/action-error';
import { submitContentTipAction } from '@/lib/actions/content-items';

/**
 * "Tipsa nyhetsbrevet" (CLAUDE.md § 74) — samma knapp på anslagstavlan, i
 * Kommunikation och på Mitt bolag. Öppnar ett kort formulär på plats; tipset
 * hamnar i nyhetsbrevsinkorgen och den som har inkorgen får en notis.
 * Personal tipsar som kollega, en bolagsmedlem från sitt bolag — det avgörs
 * på servern, inte här.
 */
export function TipNewsletterButton({ variant = 'button', className }: { variant?: 'button' | 'link'; className?: string }) {
  const [open, setOpen] = useState(false);
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [url, setUrl] = useState('');

  function submit() {
    start(async () => {
      setError(null);
      try {
        const res = await submitContentTipAction({ title, text, url });
        if (!res.ok) {
          setError(res.error ?? 'Kunde inte spara tipset.');
          return;
        }
        setDone(res.notice ?? 'Tack för tipset!');
        setTitle('');
        setText('');
        setUrl('');
        setOpen(false);
      } catch (err) {
        setError(actionErrorMessage(err, 'Kunde inte spara tipset. Ladda om sidan och försök igen.'));
      }
    });
  }

  const trigger =
    variant === 'link' ? (
      <button type="button" onClick={() => setOpen((v) => !v)} className={className ?? 'font-semibold text-foreground underline decoration-strong underline-offset-4 hover:decoration-foreground'}>
        Tipsa nyhetsbrevet
      </button>
    ) : (
      <button type="button" onClick={() => setOpen((v) => !v)} className={className ?? 'mx-btn mx-sm'} aria-expanded={open}>
        <Icon name="inbox" size={12} /> Tipsa nyhetsbrevet
      </button>
    );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        {trigger}
        {done && !open ? <span className="text-[12.5px] text-foreground-muted">{done}</span> : null}
      </div>
      {open ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
          className="grid max-w-xl gap-3 rounded-2xl border border-default bg-surface p-4"
        >
          <p className="text-[12.5px] leading-relaxed text-foreground-muted">
            Något som borde med i nästa nyhetsbrev? En nyhet, ett event, en artikel. Kommunikatören väljer vad som går
            ut. Skriv inga personuppgifter.
          </p>
          <label className="mx-field">
            <span className="mx-label">Rubrik</span>
            <input className="mx-input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} placeholder="Vad handlar det om?" />
          </label>
          <label className="mx-field">
            <span className="mx-label">Några rader</span>
            <textarea className="mx-textarea" rows={3} value={text} onChange={(e) => setText(e.target.value)} maxLength={3000} placeholder="Varför är det intressant för läsarna?" />
          </label>
          <label className="mx-field">
            <span className="mx-label">Länk (valfritt)</span>
            <input className="mx-input" value={url} onChange={(e) => setUrl(e.target.value)} inputMode="url" placeholder="https://…" />
          </label>
          {error ? <p className="text-[12.5px] text-movexum-morkorange dark:text-movexum-orange">{error}</p> : null}
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" className="mx-btn mx-sm mx-primary" disabled={busy || (!title.trim() && !text.trim())}>
              {busy ? 'Skickar…' : 'Skicka tipset'}
            </button>
            <button type="button" className="mx-btn mx-sm" onClick={() => setOpen(false)} disabled={busy}>
              Avbryt
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
