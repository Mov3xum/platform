'use client';

import { Icon } from '@/components/proto/Icon';
import type { CommPromptGuide } from '@/lib/communication/prompt-guide';

/**
 * Skrivhjälp ovanför chattrutan när en av Kommunikationsportalens agenter är
 * vald (CLAUDE.md § 62.7): vad frågan bör innehålla och färdiga exempel.
 * Ett exempel läggs i rutan men SKICKAS inte — användaren läser, justerar och
 * skickar själv (människa-i-loopen). Ren presentation, ingen dataväg.
 */
export default function PromptTips({
  guide,
  agentName,
  onUseExample,
  onClose
}: {
  guide: CommPromptGuide;
  agentName: string;
  onUseExample: (text: string) => void;
  onClose: () => void;
}) {
  return (
    <section
      aria-label={`Skrivtips för ${agentName}`}
      className="rounded-2xl border border-default bg-surface px-4 py-3.5 text-[13px]"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-heading text-[14px] font-semibold text-foreground">Så får du ett bra resultat</h2>
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-foreground-subtle">
            Ta med det här i din fråga. Byt hakparenteserna i rutan mot ditt eget innehåll — Tab hoppar till nästa.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-foreground-subtle transition hover:bg-canvas-muted hover:text-foreground"
          aria-label="Dölj skrivtipsen"
          title="Dölj skrivtipsen"
        >
          <Icon name="x" size={13} />
        </button>
      </div>

      <dl className="mt-3 grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
        {guide.include.map((part) => (
          <div key={part.label} className="flex min-w-0 gap-2 leading-snug">
            <dt className="shrink-0 font-semibold text-foreground">{part.label}</dt>
            <dd className="min-w-0 text-foreground-muted">{part.hint}</dd>
          </div>
        ))}
      </dl>

      {guide.examples.length > 0 ? (
        <div className="mt-3.5 border-t border-default pt-3">
          <div className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">
            Exempel — klicka för att lägga i rutan
          </div>
          <ul className="mt-2 flex flex-col gap-1.5">
            {guide.examples.map((ex) => (
              <li key={ex}>
                <button
                  type="button"
                  onClick={() => onUseExample(ex)}
                  className="w-full rounded-xl bg-canvas-subtle px-3 py-2 text-left text-[12.5px] leading-snug text-foreground-muted transition hover:bg-canvas-muted hover:text-foreground focus:outline-none focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila"
                  title="Lägg exemplet i chattrutan (skickas inte)"
                >
                  <span className="line-clamp-3 whitespace-pre-line">{ex}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
