'use client';

import { Icon } from '@/components/proto/Icon';
import {
  INTERVIEW_REQUEST,
  PROMPT_FORMULA,
  type CommPromptGuide,
  type PromptPartKey
} from '@/lib/communication/prompt-guide';

/**
 * Skrivhjälp ovanför chattrutan när en av Kommunikationsportalens agenter är
 * vald (CLAUDE.md § 62.7): uppgiftsprompten i fyra delar — uppgift och mål,
 * kontext, ramar och kriterier, intervju — med vad varje del bör innehålla
 * för just den här mallen, och färdiga exempel. Ett exempel läggs i rutan men
 * SKICKAS inte — användaren läser, justerar och skickar själv
 * (människa-i-loopen). Ren presentation, ingen dataväg.
 */
export default function PromptTips({
  guide,
  agentName,
  interviewAdded,
  onUseExample,
  onAddInterview,
  onClose
}: {
  guide: CommPromptGuide;
  agentName: string;
  /** Står intervjuraden redan i rutan? */
  interviewAdded: boolean;
  onUseExample: (text: string) => void;
  onAddInterview: () => void;
  onClose: () => void;
}) {
  const hintFor = (key: PromptPartKey, fallback: string): string =>
    key === 'task' ? guide.task : key === 'context' ? guide.context : key === 'frame' ? guide.frame : fallback;

  return (
    <section
      aria-label={`Skrivtips för ${agentName}`}
      className="rounded-2xl border border-default bg-surface px-4 py-3.5 text-[13px]"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-heading text-[14px] font-semibold text-foreground">Din fråga i fyra delar</h2>
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-foreground-subtle">
            Byt hakparenteserna i rutan mot ditt eget innehåll — Tab hoppar till nästa.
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

      <ol className="mt-3 grid gap-x-8 gap-y-3 sm:grid-cols-2">
        {PROMPT_FORMULA.map((part, i) => (
          <li key={part.key} className="min-w-0">
            <div className="flex items-baseline gap-1.5">
              <span className="mx-tnum text-[12px] text-foreground-subtle">{i + 1}.</span>
              <span className="font-heading text-[13px] font-semibold text-foreground">{part.label}</span>
            </div>
            <p className="mt-0.5 leading-snug text-foreground-muted">{hintFor(part.key, part.hint)}</p>
            {part.key === 'interview' ? (
              interviewAdded ? (
                <p className="mt-1 text-[12px] text-foreground-subtle">Står redan i din fråga.</p>
              ) : (
                <button
                  type="button"
                  onClick={onAddInterview}
                  className="mt-1 text-left text-[12.5px] font-semibold text-foreground underline decoration-strong underline-offset-4 hover:decoration-foreground"
                  title="Lägg raden sist i chattrutan (skickas inte)"
                >
                  Lägg till: ”{INTERVIEW_REQUEST}”
                </button>
              )
            ) : null}
          </li>
        ))}
      </ol>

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
