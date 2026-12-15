import type { CSSProperties, TextareaHTMLAttributes } from 'react';

type Props = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'className' | 'style'> & {
  value: string;
  /** Rutans minsta höjd i pixlar — den växer därifrån med texten. */
  minHeight?: number;
  style?: CSSProperties;
};

/**
 * Textruta som växer med innehållet, så att den som skriver ser hela sin text
 * utan att scrolla inne i rutan.
 *
 * Höjden räknas av CSS, inte av skript: omslaget är ett rutnät med en osynlig
 * kopia av texten (`data-value` → `::after`) i samma cell som textrutan.
 * Kopian bestämmer cellens höjd och textrutan fyller den. Sidan hoppar därför
 * inte när man skriver, och rutan har rätt höjd redan i serverns HTML.
 * Stilarna ligger i `prototype.css` (`.mx-autogrow`).
 */
export function AutoGrowTextarea({ value, minHeight, style, ...rest }: Props) {
  const vars = minHeight ? ({ '--mx-autogrow-min': `${minHeight}px` } as CSSProperties) : undefined;
  return (
    // <span>: rutan används även inuti <label>, där ett <div> inte är giltigt.
    <span className="mx-autogrow" data-value={value} style={{ ...vars, ...style }}>
      <textarea className="mx-textarea" value={value} {...rest} />
    </span>
  );
}
