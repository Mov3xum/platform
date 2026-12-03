'use client';

import {
  PROMPT_FORMULA,
  type CommPromptGuide,
  type PromptPartKey
} from '@/lib/communication/prompt-guide';

/**
 * Skrivtips i chattrutan för en av Kommunikationsportalens agenter (CLAUDE.md
 * § 62.7): fyra korta rader — uppgift och mål, kontext, ramar och kriterier,
 * intervju — med vad varje del bör innehålla för just den här mallen. Fälls
 * ut med knappen "Skrivtips" och ligger INNE i chattrutan; ingen egen ruta,
 * ingen rubrik. Ren presentation, ingen dataväg.
 */
export default function PromptTips({
  id,
  guide,
  interviewAdded,
  onAddInterview
}: {
  id: string;
  guide: CommPromptGuide;
  /** Står intervjuraden redan i rutan? */
  interviewAdded: boolean;
  /** Lägger intervjuraden sist i rutan (skickas inte). */
  onAddInterview: () => void;
}) {
  const hintFor = (key: PromptPartKey, fallback: string): string =>
    key === 'task' ? guide.task : key === 'context' ? guide.context : key === 'frame' ? guide.frame : fallback;

  return (
    <dl
      id={id}
      className="mt-2 grid gap-x-4 gap-y-1 border-t border-default pt-2.5 text-[12.5px] leading-snug sm:grid-cols-[auto_minmax(0,1fr)]"
    >
      {PROMPT_FORMULA.map((part) => (
        <div key={part.key} className="contents">
          <dt className="font-medium text-foreground-muted">{part.label}</dt>
          <dd className="mb-1 text-foreground-subtle sm:mb-0">
            {hintFor(part.key, part.hint)}
            {part.key === 'interview' && !interviewAdded ? (
              <>
                {' '}
                <button
                  type="button"
                  onClick={onAddInterview}
                  className="text-foreground-muted underline decoration-strong underline-offset-2 hover:text-foreground"
                  title="Lägg raden sist i din fråga (skickas inte)"
                >
                  Lägg till
                </button>
              </>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}
