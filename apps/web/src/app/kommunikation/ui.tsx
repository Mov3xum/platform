// Delade, neutrala byggstenar för Kommunikationsportalen (§ 62): inga ikoner,
// inga färgade ytor — text, hårlinjer och typografi.

/** Länk/knapp i portalens enda stil: halvfet text med understrykning. */
export const LINK =
  'font-semibold text-foreground underline decoration-strong underline-offset-4 hover:decoration-foreground disabled:opacity-50';

/** Sekundär textknapp (ändra, ta bort, avbryt). */
export const QUIET =
  'text-foreground-muted underline decoration-transparent underline-offset-4 hover:text-foreground hover:decoration-strong disabled:opacity-50';

/** Liten etikett i versaler (format, märkning, grupprubrik). */
export const LABEL = 'text-[10.5px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle';

/** Neutral notis — fel och varningar utan färgade ytor. */
export function Notice({ children }: { children: React.ReactNode }) {
  return <p className="border-l-2 border-foreground pl-3 text-[13px] text-foreground">{children}</p>;
}
