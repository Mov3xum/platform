import type pptxgen from 'pptxgenjs';

// Ritytan en presentation byggs på. Bildernas uppställning (render-pptx.ts)
// ritar mot det här gränssnittet i stället för direkt mot pptxgenjs, så att
// SAMMA layout ger både PowerPoint-filen och PDF-exporten (render-deck-pdf.ts)
// — bild för bild, utan en andra kopia av layoutreglerna.
//
// Parametrarna är pptxgenjs egna typer (tum, punkter, hex utan #). Bara det
// som layouten faktiskt använder behöver en ritare stödja.

export interface DeckChartSeries {
  name: string;
  labels: string[];
  values: number[];
}

export interface DeckSlide {
  addText(text: string | pptxgen.TextProps[], options?: pptxgen.TextPropsOptions): unknown;
  /** `custGeom` = egen form: `options.points` i tum från formens övre vänstra hörn (§ 67). */
  addShape(shapeName: pptxgen.SHAPE_NAME | 'custGeom', options?: pptxgen.ShapeProps): unknown;
  addImage(options: pptxgen.ImageProps): unknown;
  addTable(tableRows: pptxgen.TableRow[], options?: pptxgen.TableProps): unknown;
  addChart(type: 'area' | 'bar' | 'line', data: DeckChartSeries[], options?: pptxgen.IChartOpts): unknown;
  addNotes(notes: string): unknown;
}

export interface DeckBackend {
  defineSlideMaster(props: pptxgen.SlideMasterProps): void;
  addSlide(props?: { masterName?: string }): DeckSlide;
}
