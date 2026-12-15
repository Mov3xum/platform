import { helpTextLines } from '@platform/shared';

/**
 * Hjälptexten under en fråga. Delfrågor visas en per rad (`helpTextLines`):
 * egna radbrytningar gäller, annars bryts raden efter varje fråga.
 */
export function QuestionHelp({ text, compact = false }: { text?: string | null; compact?: boolean }) {
  const lines = helpTextLines(text);
  if (lines.length === 0) return null;
  return (
    <div className={`mx-qhelp ${compact ? 'mx-t-12' : 'mx-t-13'} mx-muted`} data-compact={compact || undefined}>
      {lines.map((line, i) => (
        <div key={i}>{line}</div>
      ))}
    </div>
  );
}
