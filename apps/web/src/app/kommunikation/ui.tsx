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

/**
 * Rutnät av celler som fyller bredden: en kolumn på smal yta, fler när
 * avsnittets innehållsyta (`@container`) räcker till. Kolumnantalet väljs per
 * lista så att raderna går jämnt upp (3 agenter ⇒ 3 kolumner, 4 kanaler ⇒ 4).
 */
export const CELL_GRID = {
  three: 'grid gap-x-12 @2xl:grid-cols-2 @5xl:grid-cols-3',
  four: 'grid gap-x-12 @2xl:grid-cols-2 @6xl:grid-cols-4'
} as const;

/**
 * En cell i rutnätet: rubrik med liten etikett till höger, text under och
 * åtgärden längst ned (i linje med grannarna på samma rad). Hårlinje överst.
 */
export function Cell({
  title,
  text,
  meta,
  action,
  children
}: {
  title: string;
  text?: string;
  meta?: string;
  action?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <li className="flex min-w-0 flex-col border-t border-default py-4">
      <div className="flex items-baseline justify-between gap-4">
        <h3 className="min-w-0 font-heading text-[15px] font-semibold text-foreground">{title}</h3>
        {meta ? <span className={`shrink-0 ${LABEL}`}>{meta}</span> : null}
      </div>
      {text ? <p className="mt-1 max-w-prose text-[13px] leading-relaxed text-foreground-muted">{text}</p> : null}
      {children}
      {action ? <div className="mt-auto pt-3 text-[13px]">{action}</div> : null}
    </li>
  );
}

/** Rutnät för logotyper (i en `@container`). */
export const LOGO_GRID = 'grid grid-cols-2 gap-x-4 gap-y-6 @2xl:grid-cols-3 @5xl:grid-cols-4';

/**
 * Ytan en logotyp visas på. Färgerna är profilens fasta svart/vit (ändras
 * inte av mörkt läge) — en svart logotyp ska alltid ligga på ljus yta.
 */
export function LogoFrame({ dark, children }: { dark?: boolean; children: React.ReactNode }) {
  return (
    <div
      className={`flex aspect-[16/9] items-center justify-center rounded-lg p-6 ${
        dark ? 'bg-movexum-svart' : 'border border-default bg-movexum-vit'
      }`}
    >
      {children}
    </div>
  );
}
