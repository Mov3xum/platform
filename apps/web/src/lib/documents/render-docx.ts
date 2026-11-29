import {
  Document,
  Packer,
  Paragraph,
  TextRun,
  HeadingLevel,
  Table,
  TableRow,
  TableCell,
  WidthType,
  ShadingType,
  ImageRun,
  Footer,
  Header,
  PageNumber,
  BorderStyle,
  TabStopType,
  VerticalAlign,
  AlignmentType
} from 'docx';
import type { DocumentSpec, LetterSpec, SectionSpec, TableSpec, KpiSpec, CalloutSpec, QuoteSpec, ChartSpec } from './types';
import {
  BRAND,
  FONT_HEADING,
  FONT_BODY,
  hex,
  generatedFooter,
  accentTheme,
  trendColor,
  LETTER_DEFAULT_SENDER,
  letterDate,
  LOGO_RATIO,
  AI_DISCLAIMER
} from './brand';
import { TRANSPARENT_PNG, loadLogoPng } from './assets';
import { minimalChartSvg, valueLabel } from './chart-design';
import { splitKpiValue } from './deck-layout';

// Word-renderare (docx, ren JS) i Movexums formspråk — samma som
// presentationerna och Movexums sociala kanaler (§ 62): svart omslag med foto
// ur bildbanken, vit text, versala etiketter med spärrning, Sora i normal vikt,
// tunna linjer, svart/vitt och EN accentfärg. Inga rutor med kant, inga
// skuggor, inga ringar. Typsnitt by-name; logotypen är den riktiga wordmarken.

const INK = '121212';
const INK_SOFT = hex(BRAND.inkSoft);
const MUTED = '76767E';
const RULE = 'E4E4E7';
const PANEL = 'F4F4F5';
const NONE = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
const NO_BORDERS = { top: NONE, bottom: NONE, left: NONE, right: NONE };
/** Teckenavstånd för versala etiketter (twips: 1/20 pt). */
const SPACED = 40;

interface Assets {
  logoLight: Buffer | null;
  logoDark: Buffer | null;
}

function logoRun(buf: Buffer, heightPx: number): ImageRun {
  return new ImageRun({ type: 'png', data: buf, transformation: { width: Math.round(heightPx * LOGO_RATIO), height: heightPx } });
}

function eyebrow(text: string, color = MUTED, size = 15): TextRun {
  return new TextRun({ text: text.toUpperCase(), font: FONT_BODY, size, color, characterSpacing: SPACED });
}

function headingLevel(level?: 1 | 2 | 3) {
  if (level === 2) return HeadingLevel.HEADING_2;
  if (level === 3) return HeadingLevel.HEADING_3;
  return HeadingLevel.HEADING_1;
}

function fullWidthTable(rows: TableRow[]): Table {
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: { ...NO_BORDERS, insideHorizontal: NONE, insideVertical: NONE },
    rows
  });
}

/** Nyckeltal: stora siffror i kolumner med tunna avdelare — ingen ram, ingen fyllning. */
function buildKpis(kpis: KpiSpec[], accent: string): Table {
  const items = kpis.slice(0, 4);
  const cells = items.map((k, i) => {
    const p = splitKpiValue(k.value);
    return new TableCell({
      width: { size: Math.floor(100 / items.length), type: WidthType.PERCENTAGE },
      margins: { top: 40, bottom: 80, left: i === 0 ? 0 : 200, right: 160 },
      borders: { ...NO_BORDERS, left: i === 0 ? NONE : { style: BorderStyle.SINGLE, size: 4, color: RULE } },
      children: [
        new Paragraph({ spacing: { after: 60 }, children: [new TextRun({ text: k.label.toUpperCase(), font: FONT_BODY, size: 13, color: MUTED, characterSpacing: 16 })] }),
        new Paragraph({
          spacing: { after: 40 },
          children: [
            new TextRun({ text: p.number, font: FONT_HEADING, size: 60, color: INK }),
            ...(p.suffix ? [new TextRun({ text: ` ${p.suffix}`, font: FONT_HEADING, size: 26, color: INK })] : [])
          ]
        }),
        new Paragraph({
          children: [
            ...(k.delta ? [new TextRun({ text: `${k.delta}  `, font: FONT_BODY, bold: true, size: 17, color: k.trend === 'down' ? hex(trendColor('down')) : accent })] : []),
            ...(k.caption ? [new TextRun({ text: k.caption, font: FONT_BODY, size: 17, color: INK_SOFT })] : [])
          ]
        })
      ]
    });
  });
  return fullWidthTable([new TableRow({ children: cells })]);
}

/** Insikt: diskret grå yta utan kant, etikett i spärrade versaler. */
function buildCallout(c: CalloutSpec): Table {
  return fullWidthTable([
    new TableRow({
      children: [
        new TableCell({
          width: { size: 100, type: WidthType.PERCENTAGE },
          shading: { type: ShadingType.SOLID, color: PANEL, fill: PANEL },
          margins: { top: 220, bottom: 220, left: 280, right: 280 },
          borders: NO_BORDERS,
          children: [
            ...(c.title ? [new Paragraph({ spacing: { after: 100 }, children: [eyebrow(c.title, MUTED, 14)] })] : []),
            new Paragraph({ spacing: { line: 300 }, children: [new TextRun({ text: c.body, font: FONT_BODY, size: 22, color: INK })] })
          ]
        })
      ]
    })
  ]);
}

function buildQuote(q: QuoteSpec): Paragraph[] {
  return [
    new Paragraph({
      spacing: { before: 200, after: 120 },
      children: [new TextRun({ text: `“${q.text}”`, font: FONT_HEADING, size: 34, color: INK })]
    }),
    ...(q.attribution ? [new Paragraph({ spacing: { after: 200 }, children: [new TextRun({ text: '——  ', font: FONT_BODY, size: 15, color: INK }), eyebrow(q.attribution, MUTED, 14)] })] : [])
  ];
}

function isNumeric(v: string | number): boolean {
  return typeof v === 'number' || (/\d/.test(String(v)) && /^[-+−]?[\d\s .,]+(%|\s?[a-zA-ZåäöÅÄÖ]{1,4})?$/.test(String(v).trim()));
}

/** Tabell: versal rubrikrad över en svart linje, tunna radlinjer, inga fyllningar. */
function buildTable(table: TableSpec, accent: string): Table {
  const cols = table.columns.length;
  const numeric = table.columns.map((_, ci) => table.rows.length > 0 && table.rows.every((r) => r[ci] === undefined || r[ci] === '' || isNumeric(r[ci])));
  const emph = table.emphasizeLastColumn ? cols - 1 : -1;
  const align = (ci: number) => (numeric[ci] ? AlignmentType.RIGHT : AlignmentType.LEFT);
  const header = new TableRow({
    tableHeader: true,
    children: table.columns.map(
      (c, ci) =>
        new TableCell({
          verticalAlign: VerticalAlign.BOTTOM,
          margins: { top: 60, bottom: 80, left: ci === 0 ? 0 : 120, right: 120 },
          borders: { ...NO_BORDERS, bottom: { style: BorderStyle.SINGLE, size: 8, color: INK } },
          children: [new Paragraph({ alignment: align(ci), children: [eyebrow(c, MUTED, 14)] })]
        })
    )
  });
  const body = table.rows.map(
    (r) =>
      new TableRow({
        children: table.columns.map((_, ci) => {
          const v = r[ci];
          const text = typeof v === 'number' ? valueLabel(v, Number.isInteger(v) ? 0 : 1) : String(v ?? '');
          return new TableCell({
            verticalAlign: VerticalAlign.CENTER,
            margins: { top: 90, bottom: 90, left: ci === 0 ? 0 : 120, right: 120 },
            borders: { ...NO_BORDERS, bottom: { style: BorderStyle.SINGLE, size: 4, color: RULE } },
            children: [
              new Paragraph({
                alignment: align(ci),
                children: [new TextRun({ text, font: ci === 0 || ci === emph ? FONT_HEADING : FONT_BODY, color: ci === emph ? accent : INK, size: 20 })]
              })
            ]
          });
        })
      })
  );
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: { ...NO_BORDERS, insideHorizontal: NONE, insideVertical: NONE },
    rows: [header, ...body]
  });
}

function buildChart(chart: ChartSpec, accent: string): Paragraph[] {
  const isShare = chart.type === 'pie' || chart.type === 'donut';
  const height = isShare ? Math.min(320, 50 + chart.categories.length * 44) : 320;
  const svg = minimalChartSvg(chart, { width: 640, height, accent: `#${accent}` });
  return [
    ...(chart.title ? [new Paragraph({ keepNext: true, spacing: { before: 160, after: 100 }, children: [eyebrow(chart.title, MUTED, 14)] })] : []),
    new Paragraph({
      spacing: { after: 220 },
      children: [
        new ImageRun({
          type: 'svg',
          data: Buffer.from(svg, 'utf8'),
          transformation: { width: 600, height: Math.round((height * 600) / 640) },
          fallback: { type: 'png', data: TRANSPARENT_PNG }
        })
      ]
    })
  ];
}

function buildSection(s: SectionSpec, accent: string): Array<Paragraph | Table> {
  const out: Array<Paragraph | Table> = [];
  if (s.heading) out.push(new Paragraph({ heading: headingLevel(s.level), keepNext: true, children: [new TextRun({ text: s.heading })] }));
  for (const p of s.paragraphs || []) out.push(new Paragraph({ spacing: { after: 140, line: 300 }, children: [new TextRun({ text: p })] }));
  for (const b of s.bullets || []) out.push(new Paragraph({ bullet: { level: 0 }, spacing: { after: 70, line: 288 }, children: [new TextRun({ text: b })] }));
  const gap = () => new Paragraph({ spacing: { after: 200 }, children: [] });
  if (s.kpis && s.kpis.length) out.push(buildKpis(s.kpis, accent), gap());
  if (s.callout) out.push(buildCallout(s.callout), gap());
  if (s.quote) out.push(...buildQuote(s.quote));
  if (s.chart) out.push(...buildChart(s.chart, accent));
  if (s.table && s.table.columns.length > 0) out.push(buildTable(s.table, accent), gap());
  return out;
}

function buildHeader(assets: Assets, title: string): Header {
  return new Header({
    children: [
      new Paragraph({
        tabStops: [{ type: TabStopType.RIGHT, position: 9026 }],
        border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: RULE, space: 8 } },
        children: [
          ...(assets.logoLight ? [logoRun(assets.logoLight, 14)] : [new TextRun({ text: 'movexum', font: FONT_HEADING, bold: true, size: 20, color: INK })]),
          new TextRun({ text: '\t' }),
          eyebrow(title.slice(0, 60), MUTED, 13)
        ]
      })
    ]
  });
}

function buildFooter(): Footer {
  return new Footer({
    children: [
      new Paragraph({
        tabStops: [{ type: TabStopType.RIGHT, position: 9026 }],
        children: [
          new TextRun({ text: generatedFooter(), font: FONT_BODY, size: 14, color: MUTED }),
          new TextRun({ text: '\t', font: FONT_BODY }),
          new TextRun({ children: [PageNumber.CURRENT], font: FONT_BODY, size: 14, color: MUTED }),
          new TextRun({ text: ' / ', font: FONT_BODY, size: 14, color: MUTED }),
          new TextRun({ children: [PageNumber.TOTAL_PAGES], font: FONT_BODY, size: 14, color: MUTED })
        ]
      })
    ]
  });
}

function docStyles() {
  return {
    default: { document: { run: { font: FONT_BODY, size: 21, color: INK } } },
    paragraphStyles: [
      { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: FONT_HEADING, size: 40, bold: false, color: INK }, paragraph: { spacing: { before: 420, after: 160 } } },
      { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: FONT_HEADING, size: 28, bold: false, color: INK }, paragraph: { spacing: { before: 300, after: 120 } } },
      { id: 'Heading3', name: 'Heading 3', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: FONT_HEADING, size: 22, bold: false, color: INK_SOFT }, paragraph: { spacing: { before: 220, after: 80 } } }
    ]
  };
}

const plain = (text: string, opts: { bold?: boolean; color?: string; size?: number; font?: string } = {}) =>
  new TextRun({ text, font: opts.font ?? FONT_BODY, bold: opts.bold, color: opts.color ?? INK, size: opts.size ?? 21 });

/**
 * Brevmallen (§ 62): brevhuvud (wordmark + avsändare | ort/datum +
 * referens), mottagare, ämnesrad (= title), hälsning, brödtext ur sections,
 * avslutning och signatur. Inget omslag.
 */
async function renderLetterDocx(spec: DocumentSpec, letter: LetterSpec, assets: Assets, accent: string): Promise<Buffer> {
  const sender = letter.sender && letter.sender.length ? letter.sender : LETTER_DEFAULT_SENDER;
  const dateLine = [letter.place, letter.date || letterDate()].filter(Boolean).join(' ');

  const cell = (children: Paragraph[]) =>
    new TableCell({ width: { size: 50, type: WidthType.PERCENTAGE }, borders: NO_BORDERS, verticalAlign: VerticalAlign.TOP, children });

  const left: Paragraph[] = [
    new Paragraph({
      spacing: { after: 120 },
      children: [assets.logoLight ? logoRun(assets.logoLight, 22) : new TextRun({ text: 'movexum', font: FONT_HEADING, bold: true, size: 40, color: INK })]
    }),
    ...sender.map((l) => new Paragraph({ spacing: { after: 0 }, children: [plain(l, { color: MUTED, size: 17 })] }))
  ];
  const right: Paragraph[] = [
    new Paragraph({ alignment: AlignmentType.RIGHT, children: [plain(dateLine, { color: INK_SOFT, size: 19 })] }),
    ...(letter.reference ? [new Paragraph({ alignment: AlignmentType.RIGHT, children: [plain(`Vår referens: ${letter.reference}`, { color: MUTED, size: 17 })] })] : [])
  ];
  const body: Array<Paragraph | Table> = [
    fullWidthTable([new TableRow({ children: [cell(left), cell(right)] })]),
    new Paragraph({ spacing: { before: 160, after: 0 }, border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: RULE, space: 4 } }, children: [] })
  ];
  const recipient = letter.recipient || [];
  recipient.forEach((l, i) => body.push(new Paragraph({ spacing: { before: i === 0 ? 520 : 0, after: 0 }, children: [plain(l)] })));
  body.push(
    new Paragraph({
      spacing: { before: recipient.length ? 520 : 400, after: 240 },
      children: [new TextRun({ text: spec.title, font: FONT_HEADING, size: 30, color: INK })]
    })
  );
  if (letter.greeting) body.push(new Paragraph({ spacing: { after: 180 }, children: [plain(letter.greeting)] }));
  for (const s of spec.sections || []) body.push(...buildSection(s, accent));
  body.push(new Paragraph({ spacing: { before: 280, after: 0 }, children: [plain(letter.closing || 'Med vänliga hälsningar')] }));
  const sig = letter.signature;
  if (sig) {
    body.push(new Paragraph({ spacing: { before: 520, after: 0 }, children: [new TextRun({ text: sig.name, font: FONT_HEADING, size: 24, color: INK })] }));
    for (const l of [sig.title, sig.organization, sig.email, sig.phone].filter(Boolean) as string[]) {
      body.push(new Paragraph({ spacing: { after: 0 }, children: [plain(l, { color: INK_SOFT, size: 19 })] }));
    }
  }

  const doc = new Document({
    creator: spec.author || sig?.name || 'Movexum OS',
    title: spec.title,
    description: generatedFooter(),
    styles: docStyles(),
    sections: [{ properties: {}, footers: { default: buildFooter() }, children: body }]
  });
  return Packer.toBuffer(doc);
}

export async function renderDocx(spec: DocumentSpec): Promise<Buffer> {
  const [logoLight, logoDark] = await Promise.all([loadLogoPng('light'), loadLogoPng('dark')]);
  const assets: Assets = { logoLight, logoDark };
  const accent = hex(accentTheme(spec.accent).base);
  if (spec.letter) return renderLetterDocx(spec, spec.letter, assets, accent);

  // ── Omslag: foto ur bildbanken + svart fält med vit text (som Movexums inlägg)
  const photo = spec.photos?.[0];
  const coverChildren: Paragraph[] = [
    new Paragraph({
      spacing: { after: 480 },
      tabStops: [{ type: TabStopType.RIGHT, position: 8600 }],
      children: [
        assets.logoDark ? logoRun(assets.logoDark, 22) : new TextRun({ text: 'movexum', font: FONT_HEADING, bold: true, size: 40, color: 'FFFFFF' }),
        new TextRun({ text: '\t' }),
        eyebrow(spec.eyebrow || 'Movexum', 'E4E4E7', 15)
      ]
    }),
    new Paragraph({ spacing: { before: 600, after: 160 }, children: [new TextRun({ text: spec.title, font: FONT_HEADING, size: 64, color: 'FFFFFF' })] }),
    ...(spec.subtitle ? [new Paragraph({ spacing: { after: 360 }, children: [new TextRun({ text: spec.subtitle, font: FONT_BODY, size: 26, color: 'E4E4E7' })] })] : []),
    new Paragraph({ spacing: { before: 240 }, children: [eyebrow(letterDate(), 'FFFFFF', 15), ...(spec.author ? [new TextRun({ text: `     ${spec.author}`, font: FONT_BODY, size: 18, color: 'E4E4E7' })] : [])] })
  ];
  const coverRows: TableRow[] = [];
  if (photo) {
    const w = 600;
    const h = Math.round(Math.min(560, (photo.height / photo.width) * w));
    coverRows.push(
      new TableRow({
        children: [
          new TableCell({
            borders: NO_BORDERS,
            margins: { top: 0, bottom: 0, left: 0, right: 0 },
            shading: { type: ShadingType.SOLID, color: INK, fill: INK },
            children: [new Paragraph({ children: [new ImageRun({ type: photo.type === 'png' ? 'png' : 'jpg', data: photo.data, transformation: { width: w, height: h } })] })]
          })
        ]
      })
    );
  }
  coverRows.push(
    new TableRow({
      children: [
        new TableCell({
          borders: NO_BORDERS,
          shading: { type: ShadingType.SOLID, color: INK, fill: INK },
          margins: { top: 480, bottom: 520, left: 420, right: 420 },
          children: coverChildren
        })
      ]
    })
  );
  const cover: Array<Paragraph | Table> = [
    fullWidthTable(coverRows),
    new Paragraph({ spacing: { before: 200 }, children: [new TextRun({ text: AI_DISCLAIMER, font: FONT_BODY, size: 16, color: MUTED })] })
  ];

  const body: Array<Paragraph | Table> = [];
  for (const s of spec.sections || []) body.push(...buildSection(s, accent));

  const doc = new Document({
    creator: spec.author || 'Movexum OS',
    title: spec.title,
    description: generatedFooter(),
    styles: docStyles(),
    sections: [
      { properties: {}, children: cover },
      { properties: {}, headers: { default: buildHeader(assets, spec.title) }, footers: { default: buildFooter() }, children: body }
    ]
  });

  return Packer.toBuffer(doc);
}
