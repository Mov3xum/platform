// Typade kontrakt för dokument-specifikationer. Agenten producerar ett
// DocumentSpec (validerat); en deterministisk renderare bygger filen. Detta
// är kvalitetsgarantin: modellen skriver aldrig filformatet, bara en typad
// struktur — siffror kommer från query_collection-svar, inte hallucineras.
//
// 2026-designspråket (CLAUDE.md § 17.3): utöver bullets/tabell/diagram finns
// moderna primitiver — KPI-/stat-kort, callout-rutor och citat — som varje
// renderare ritar med rundade hörn, mjuka skuggor och brand-typografi.

export type DocumentKind = 'pptx' | 'xlsx' | 'docx' | 'pdf';

// Accent-tema per dokument (signaturfärg på omslag/accenter). Default 'blue'
// (Movexum mörkblå). Påverkar bara accentdetaljer — inte brödtext/ytor.
export type DocumentAccent = 'blue' | 'purple' | 'teal' | 'green';

// Ljus eller mörk variant (Kommunikationsportalen, § 62). Gäller PowerPoint:
// 'dark' ger mörkblå bakgrund med ljus text på alla slides. Default 'light'.
export type DocumentTheme = 'light' | 'dark';

export interface TableSpec {
  columns: string[];
  rows: Array<Array<string | number>>;
  /** Visa proportionella data-barer i sista numeriska kolumnen (modern look). */
  emphasizeLastColumn?: boolean;
}

export interface ChartSpec {
  type: 'bar' | 'hbar' | 'line' | 'area' | 'pie' | 'donut';
  title?: string;
  categories: string[];
  series: Array<{ name: string; values: number[] }>;
  /** Enhet som suffix (t.ex. "kr", "%", "st"). */
  unit?: string;
  /** Staplad bar/area. */
  stacked?: boolean;
}

// KPI-/stat-kort: stort tal + etikett + valfri förändringsindikator. Ritas som
// rundade kort med mjuk skugga i en responsiv rad.
export interface KpiSpec {
  label: string;
  value: string;
  /** Förändring, t.ex. "+12 %" — färgas grönt/orange efter `trend`. */
  delta?: string;
  /** Riktning för delta-färg (grön = positivt, orange = negativt). */
  trend?: 'up' | 'down' | 'flat';
  /** Liten bildtext under värdet. */
  caption?: string;
}

export type CalloutVariant = 'info' | 'success' | 'warning' | 'accent';

// Callout-ruta: avgränsad, färgkodad box med rundade hörn för nyckelinsikter.
export interface CalloutSpec {
  variant?: CalloutVariant;
  title?: string;
  body: string;
}

// Citat / pull-quote — stort, med accent-streck och valfri attribution.
export interface QuoteSpec {
  text: string;
  attribution?: string;
}

// ── PPTX ────────────────────────────────────────────────────────────────
/** Innehållsblocken på en bild (allt utom rubrik, underrubrik och talarmanus). */
export type SlideBlockKey = 'kpis' | 'bullets' | 'callout' | 'quote' | 'chart' | 'table';

export interface SlideSpec {
  /**
   * `company` (bolagspresentation med bild), `photo` (bild och text),
   * `statement` (budskap på färgad yta) och `timeline` (tidslinje) är egna
   * mallar med fast uppställning (§ 68) — övriga är innehållsbilder där
   * uppställningen följer av innehållet.
   */
  layout: 'title' | 'content' | 'section' | 'table' | 'chart' | 'kpi' | 'quote' | 'company' | 'photo' | 'statement' | 'timeline';
  heading?: string;
  subheading?: string;
  bullets?: string[];
  kpis?: KpiSpec[];
  callout?: CalloutSpec;
  quote?: QuoteSpec;
  table?: TableSpec;
  chart?: ChartSpec;
  notes?: string;
  /**
   * Bildens foto: id för ett foto i bildbanken, eller `none` för ingen bild.
   * Utelämnat = plattformen väljer (fotona delas ut i tur och ordning).
   */
  photo?: string;
  /**
   * Blockens ordning på bilden när den avviker från standard (nyckeltal,
   * punkter, insikt, citat, diagram, tabell). Sätts när användaren drar ett
   * block till en annan plats i dokumentpanelen (§ 64.6). Renderaren och
   * panelen läser den via `slideBlocks` — block som saknas hoppas över.
   */
  order?: SlideBlockKey[];
}

// ── XLSX ────────────────────────────────────────────────────────────────
// Kalkylblad (§ 70). Bladet är ett rutnät som i Excel: rad 1 är kolumnernas
// etiketter (`columns[].label`), rad 2 och nedåt är `rows`. En cell är ett
// tal, en text eller en formel (en text som börjar med "=", lagrad med
// engelska funktionsnamn: "=SUM(B2:B10)").
export type CellType = 'text' | 'number' | 'currency' | 'percent' | 'date';

/** Talformat för en cell. 'general' = som det skrevs; 'text' = alltid text. */
export type CellFormatKind = 'general' | 'text' | 'number' | 'currency' | 'percent' | 'date';

export interface CellStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  /** Textfärg — hex ur Movexums palett (se SHEET_COLORS). */
  color?: string;
  /** Fyllning — hex ur paletten. */
  fill?: string;
  align?: 'left' | 'center' | 'right';
  wrap?: boolean;
  format?: CellFormatKind;
  /** Antal decimaler (0–6). Utelämnat = automatiskt. */
  decimals?: number;
  /** Kantlinjer: delmängd av "tblr" (top, bottom, left, right). */
  border?: string;
}

/** Format för ett område, t.ex. { range: "A1:D1", bold: true }. Senare poster vinner. */
export interface SheetFormat extends CellStyle {
  range: string;
}

export interface SheetColumn {
  key: string;
  label: string;
  /** Kolumnens talformat ('text' = inget särskilt format). */
  type?: CellType;
  /** Bredd i bildpunkter i panelen (räknas om till Excels kolumnbredd i filen). */
  width?: number;
  /** Format för hela kolumnen (även rader som läggs till senare). */
  style?: CellStyle;
}

export interface SheetSpec {
  name: string;
  columns: SheetColumn[];
  rows: Array<Array<string | number>>;
  /**
   * Äldre summeringsrad. Läggs vid validering sist bland raderna som en
   * vanlig rad med SUM-formler — sparade blad har aldrig fältet.
   */
  totals?: Array<string | number>;
  /** Nyckeltal för bladet (visas ovanför rutnätet och på filens blad "Om dokumentet"). */
  kpis?: KpiSpec[];
  /** Cellformat per område. */
  formats?: SheetFormat[];
  /** false = rad 1 är en vanlig rad (ingen rubrikstil, inget filter, ingen låsning). */
  header?: boolean;
  /** Antal låsta kolumner från vänster (0–3). */
  freeze_columns?: number;
}

// ── DOCX / PDF ──────────────────────────────────────────────────────────
export interface SectionSpec {
  heading?: string;
  level?: 1 | 2 | 3;
  paragraphs?: string[];
  bullets?: string[];
  kpis?: KpiSpec[];
  callout?: CalloutSpec;
  quote?: QuoteSpec;
  table?: TableSpec;
  chart?: ChartSpec;
}

// ── Brev (DOCX / PDF) ───────────────────────────────────────────────────
// När `letter` är satt renderas dokumentet som ett brev i Movexums brevmall:
// brevhuvud med wordmark, avsändare, mottagare, ort/datum, ämnesrad (= title),
// brödtext ur `sections`, hälsning och signatur — inget omslag.
export interface LetterSignature {
  name: string;
  title?: string;
  organization?: string;
  email?: string;
  phone?: string;
}

export interface LetterSpec {
  /** Mottagarens adressrader (namn, organisation, adress). */
  recipient?: string[];
  /** Avsändarens rader under logotypen i brevhuvudet. Tomt = bara logotypen. */
  sender?: string[];
  /** Ort, t.ex. "Gävle". */
  place?: string;
  /** Datum som text. Default: dagens datum. */
  date?: string;
  /** Vår referens / diarienummer. */
  reference?: string;
  /** Inledande hälsning, t.ex. "Hej Anna,". */
  greeting?: string;
  /** Avslutning, t.ex. "Med vänliga hälsningar". */
  closing?: string;
  signature?: LetterSignature;
}

/**
 * Foto ur bildbanken (Kommunikationsportalen, § 62) för omslag, sektioner,
 * citat och avslut. Sätts av servern efter validering — aldrig av modellen.
 */
export interface DocumentPhoto {
  data: Buffer;
  type: 'jpeg' | 'png';
  width: number;
  height: number;
  alt?: string;
}

/**
 * Logotyp som bäddas in i dokumentet (PNG eller JPEG). Sätts av servern ur
 * Kommunikationsportalens logotyper (§ 66) — aldrig av modellen.
 */
export interface DocumentLogo {
  data: Buffer;
  type: 'png' | 'jpeg';
  width: number;
  height: number;
}

/** `light` = logotypen för ljus yta (mörk logotyp), `dark` = för mörk yta (vit logotyp). */
export interface DocumentLogos {
  light?: DocumentLogo;
  dark?: DocumentLogo;
  /**
   * Organisationens SYMBOL (ungefär kvadratisk, uppladdad i portalen) för
   * ljus respektive mörk yta — bara den får ligga som mönster i bakgrunden
   * (§ 68). En ordbild används aldrig så.
   */
  symbolLight?: DocumentLogo;
  symbolDark?: DocumentLogo;
}

export interface DocumentSpec {
  kind: DocumentKind;
  title: string;
  subtitle?: string;
  /** Kort versal etikett (t.ex. "Frukostmöte" eller "Kvartalsrapport") på omslag och sidor. */
  eyebrow?: string;
  author?: string;
  /** Accent-tema (omslag + accentdetaljer). Default 'blue'. */
  accent?: DocumentAccent;
  /** pptx: ljus eller mörk variant. Default 'light'. */
  theme?: DocumentTheme;
  /** docx + pdf: rendera som brev (brevmall) i stället för rapport med omslag. */
  letter?: LetterSpec;
  /** pptx */
  slides?: SlideSpec[];
  /** xlsx */
  sheets?: SheetSpec[];
  /** docx + pdf */
  sections?: SectionSpec[];
  /** pptx + docx + pdf: omslagets foto (bildbankens id, eller `none`). Utelämnat = plattformen väljer. */
  cover_photo?: string;
  /** pptx: avslutningsbildens foto (bildbankens id, eller `none`). */
  closing_photo?: string;
  /** Foton ur bildbanken (server-satta, se DocumentPhoto). */
  photos?: DocumentPhoto[];
  /** Foton som valts uttryckligen per bild, per id (server-satta — aldrig av modellen). */
  photoBank?: Record<string, DocumentPhoto>;
  /** Logotyper (server-satta, se DocumentLogo). Saknas de används plattformens inbyggda bild. */
  logos?: DocumentLogos;
}

export interface RenderedDocument {
  buffer: Buffer;
  filename: string;
  mime: string;
  /** Kompakt SVG-förhandsgranskning av första sidan (inline-preview i chatt). */
  previewSvg?: string;
}
