/**
 * Bygger den maskade PDF:en (CLAUDE.md § 71).
 *
 * Filen skapas från noll. Varje sida är EN bild av råa pixlar och ingenting
 * annat: ingen text, inga typsnitt, inga lager, inga kommentarer, inga
 * bilagor och ingen del av originalfilen. Det som inte finns i pixlarna finns
 * inte i filen. Filen har EN revision — inget tidigare innehåll kan följa med
 * (§ 71.12).
 */
import {
  PDFDocument,
  PDFName,
  concatTransformationMatrix,
  drawObject,
  popGraphicsState,
  pushGraphicsState
} from 'pdf-lib';
import type { PagePart } from './raster';

export const MASKED_PDF_PRODUCER = 'Movexum maskning';

export async function buildMaskedPdf(parts: readonly PagePart[]): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  // Bara neutrala uppgifter om hur filen skapats — ingen titel, författare
  // eller annat som kommer ur originalet.
  pdf.setProducer(MASKED_PDF_PRODUCER);
  pdf.setCreator(MASKED_PDF_PRODUCER);

  for (const part of parts) {
    const stream = pdf.context.stream(part.deflated, {
      Type: 'XObject',
      Subtype: 'Image',
      Width: part.width,
      Height: part.height,
      ColorSpace: 'DeviceRGB',
      BitsPerComponent: 8,
      Filter: 'FlateDecode'
    });
    const ref = pdf.context.register(stream);
    const page = pdf.addPage([part.widthPt, part.heightPt]);
    const name = page.node.newXObject('Im', ref);
    page.pushOperators(
      pushGraphicsState(),
      concatTransformationMatrix(part.widthPt, 0, 0, part.heightPt, 0, 0),
      drawObject(name),
      popGraphicsState()
    );
    // pdf-lib lägger tomma platshållare för typsnitt, grafiklägen och
    // kommentarer på varje sida. De innehåller ingenting, men filen ska inte
    // ens nämna dem: sidan har en bild och inget annat.
    const resources = page.node.Resources();
    resources?.delete(PDFName.of('Font'));
    resources?.delete(PDFName.of('ExtGState'));
    page.node.delete(PDFName.of('Annots'));
  }
  // En enda revision: filen skrivs i sin helhet, aldrig som tillägg till en
  // tidigare fil (pdf-structure.ts kontrollerar det i den färdiga filen).
  return pdf.save({ addDefaultPage: false, updateFieldAppearances: false });
}
