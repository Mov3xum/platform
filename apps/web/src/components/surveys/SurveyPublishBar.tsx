'use client';

import { useState } from 'react';
import { Icon } from '@/components/proto';
import { surveyPublishBlocked, type SurveyPublishCheck } from '@platform/shared';

// Publicering och utskick av en enkät (CLAUDE.md § 47.7). Allt är mänskliga
// klick: "Publicera" kräver att rutan med kontrollpunkter bekräftas, "Skicka
// ut" skapar ett mejlutskick som öppnas i kampanjeditorn där mottagarna
// väljs och mejlet skickas. Servern prövar samma regler igen.

export type PublishIntent = 'publish' | 'mail';

interface BarProps {
  isActive: boolean;
  busy: boolean;
  publicUrl: string;
  forEvent: boolean;
  onPublish: (intent: PublishIntent) => void;
  onMail: () => void;
  onClose: () => void;
  onPreview: () => void;
}

export function SurveyPublishBar({ isActive, busy, publicUrl, forEvent, onPublish, onMail, onClose, onPreview }: BarProps) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(publicUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      window.prompt('Kopiera länken:', publicUrl);
    }
  };

  return (
    <div className="rounded-xl border border-default bg-surface p-4">
      <div className="flex flex-wrap items-center gap-3">
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] font-semibold ${
            isActive
              ? 'bg-movexum-pastell-gron text-movexum-morkgron'
              : 'bg-canvas-muted text-foreground-muted'
          }`}
        >
          <span className={`h-1.5 w-1.5 rounded-full ${isActive ? 'bg-movexum-gron' : 'bg-foreground-subtle'}`} />
          {isActive ? 'Publicerad' : 'Utkast'}
        </span>
        <p className="min-w-0 flex-1 text-[13px] text-foreground-muted">
          {isActive
            ? 'Tar emot svar på länken. Skicka ut den som mejl, eller dela länken och QR-koden nedan.'
            : 'Ingen kan svara än. Publicera när frågorna är klara — sedan kan du skicka ut den eller dela länken.'}
        </p>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {isActive ? (
          <>
            <button type="button" className="mx-btn mx-primary" disabled={busy} onClick={onMail}>
              <Icon name="send" size={13} /> {forEvent ? 'Skicka till deltagarna…' : 'Skicka ut som mejl…'}
            </button>
            <button type="button" className="mx-btn" onClick={copy}>
              <Icon name={copied ? 'check' : 'link'} size={13} /> {copied ? 'Kopierad' : 'Kopiera länk'}
            </button>
            <button
              type="button"
              className="mx-btn"
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm(
                    'Stänga enkäten för svar?\n\nLänken slutar ta emot svar direkt. Resultaten finns kvar och du kan publicera igen senare.'
                  )
                )
                  onClose();
              }}
            >
              <Icon name="lock" size={13} /> Stäng för svar
            </button>
          </>
        ) : (
          <>
            <button type="button" className="mx-btn mx-primary" disabled={busy} onClick={() => onPublish('publish')}>
              <Icon name="globe" size={13} /> Publicera…
            </button>
            <button type="button" className="mx-btn" disabled={busy} onClick={() => onPublish('mail')}>
              <Icon name="send" size={13} /> Publicera och skicka ut…
            </button>
            <button type="button" className="mx-btn" onClick={onPreview}>
              <Icon name="eye" size={13} /> Förhandsgranska
            </button>
          </>
        )}
      </div>
    </div>
  );
}

interface DialogProps {
  intent: PublishIntent;
  checks: SurveyPublishCheck[];
  dirty: boolean;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
  onPreview: () => void;
}

/** Säkerhetssteget före publicering: kontrollpunkter + uttrycklig bekräftelse. */
export function SurveyPublishDialog({ intent, checks, dirty, busy, error, onCancel, onConfirm, onPreview }: DialogProps) {
  const [confirmed, setConfirmed] = useState(false);
  const blocked = surveyPublishBlocked(checks);
  return (
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-movexum-svart/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="survey-publish-title"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) onCancel();
      }}
    >
      <div className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-xl border border-default bg-surface p-6 shadow-lg shadow-movexum-svart/20">
        <h2 id="survey-publish-title" className="text-lg font-semibold text-foreground">
          {intent === 'mail' ? 'Publicera och skicka ut enkäten' : 'Publicera enkäten'}
        </h2>
        <p className="mt-2 text-[13.5px] text-foreground-muted">
          När enkäten är publicerad kan alla som har länken svara.
          {intent === 'mail'
            ? ' Därefter öppnas ett mejlutskick med länken, där du väljer mottagare och skickar.'
            : ' Du kan stänga den för svar när som helst.'}
        </p>

        <ul className="mt-4 grid gap-2">
          {checks.map((c) => {
            const tone = c.ok ? 'ok' : c.blocking ? 'block' : 'warn';
            return (
              <li key={c.key} className="flex items-start gap-2 text-[13px]">
                <span
                  className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${
                    tone === 'ok'
                      ? 'bg-movexum-pastell-gron text-movexum-morkgron'
                      : tone === 'block'
                        ? 'bg-movexum-pastell-orange text-movexum-morkorange'
                        : 'bg-movexum-pastell-gul text-movexum-morkgul'
                  }`}
                  aria-hidden
                >
                  <Icon name={tone === 'ok' ? 'check' : tone === 'block' ? 'x' : 'alert'} size={10} />
                </span>
                <span className={tone === 'block' ? 'text-movexum-morkorange dark:text-movexum-orange' : 'text-foreground'}>
                  {c.label}
                </span>
              </li>
            );
          })}
        </ul>

        {dirty && !blocked && (
          <p className="mt-3 text-[12.5px] text-foreground-subtle">Dina osparade ändringar sparas först.</p>
        )}

        <label className="mt-4 flex items-start gap-2 rounded-lg bg-canvas-subtle p-3 text-[13px] text-foreground">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={confirmed}
            disabled={blocked}
            onChange={(e) => setConfirmed(e.target.checked)}
            style={{ accentColor: 'var(--movexum-morkbla)' }}
          />
          <span>
            Jag har gått igenom frågorna och{' '}
            <button type="button" className="text-link underline" onClick={onPreview}>
              förhandsgranskat enkäten
            </button>
            .
          </span>
        </label>

        {error && (
          <p role="alert" className="mt-3 rounded-lg bg-movexum-pastell-orange px-3 py-2 text-[13px] text-movexum-morkorange">
            {error}
          </p>
        )}

        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" className="mx-btn" onClick={onCancel} disabled={busy}>
            Avbryt
          </button>
          <button
            type="button"
            className="mx-btn mx-primary"
            disabled={busy || blocked || !confirmed}
            onClick={onConfirm}
          >
            {busy ? 'Publicerar…' : intent === 'mail' ? 'Publicera och skapa mejlet' : 'Publicera'}
          </button>
        </div>
      </div>
    </div>
  );
}
