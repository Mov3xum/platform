/**
 * Provanbud för att prova maskningen (CLAUDE.md § 71).
 *
 * Ett PÅHITTAT anbud med påhittade uppgifter. Det innehåller medvetet det som
 * brukar läcka ur en dåligt maskad PDF, så att den som provar kan se att det
 * är borta ur den maskade filen:
 *  - synlig text märkt "HEMLIGT" (sök på ordet i editorn och maska träffarna),
 *  - dold vit text längst ned på varje sida,
 *  - en kommentar (annotation) med text,
 *  - en bifogad fil,
 *  - dokumentuppgifter (titel, författare, ämne, nyckelord).
 * Inga riktiga företag, personer eller belopp.
 */
import { PDFDocument, PDFName, PDFString, StandardFonts, rgb } from 'pdf-lib';

export const SAMPLE_REDACTION_FILENAME = 'Provanbud (påhittat).pdf';
export const SAMPLE_REDACTION_SUPPLIER = 'Provbolaget AB (påhittat)';
/** Ordet som markerar det som ska maskas i provfilen. */
export const SAMPLE_REDACTION_SEARCH_TERM = 'HEMLIGT';

const PAGE: [number, number] = [595.28, 841.89];

export async function buildSampleTenderPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle('Provanbud – dokumenttitel som inte ska följa med');
  doc.setAuthor('Anna Exempel (författare i dokumentuppgifterna)');
  doc.setSubject('Prisbilaga 4 200 000 kr (ämne i dokumentuppgifterna)');
  doc.setKeywords(['nyckelord-som-inte-ska-följa-med']);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.07, 0.07, 0.07);
  const grey = rgb(0.25, 0.25, 0.25);

  const secrets: string[][] = [
    [
      'HEMLIGT Totalpris: 4 200 000 kr exkl. moms',
      'HEMLIGT Timpris seniorkonsult: 1 450 kr',
      'HEMLIGT Kontaktperson: Anna Exempel, 070-000 00 00',
      // Påhittat nummer med ogiltig kontrollsiffra — visar att personnummer
      // skrivs över innan text skickas till AI (§ 71.7).
      'HEMLIGT Konsult: Karin Exempel, personnummer 19850101-0000'
    ],
    [
      'HEMLIGT Referenskund: Exempelkunden AB, kontakt Bo Referens',
      'HEMLIGT Kalkylmarginal: 37 procent',
      'HEMLIGT Underleverantör: Tredjeparten AB'
    ],
    ['HEMLIGT Rabattnivå vid förlängning: 12 procent', 'HEMLIGT Bemanning: 2,5 heltidstjänster']
  ];

  for (let p = 0; p < secrets.length; p++) {
    const page = doc.addPage(PAGE);
    let y = 780;
    page.drawText(`Provanbud – upphandling av stödtjänst (sida ${p + 1} av ${secrets.length})`, { x: 50, y, size: 16, font: bold, color: ink });
    y -= 26;
    page.drawText('Påhittat exempel för att prova maskningen. Inga riktiga uppgifter.', { x: 50, y, size: 10, font, color: grey });
    y -= 34;
    page.drawText('Anbudsgivare: Provbolaget AB', { x: 50, y, size: 12, font, color: ink });
    y -= 30;
    for (const line of secrets[p]) {
      page.drawText(line, { x: 50, y, size: 12, font, color: ink });
      y -= 24;
    }
    y -= 14;
    for (let i = 0; i < 16; i++) {
      page.drawText(`Allmän beskrivning av metod och genomförande, rad ${i + 1}. Den här texten är inte sekretessbelagd.`, {
        x: 50,
        y: y - i * 20,
        size: 10,
        font,
        color: grey
      });
    }
    // Dold vit text: syns inte på sidan men finns i originalets textlager.
    page.drawText('DOLD VIT TEXT intern kommentar som inte syns på sidan', { x: 50, y: 60, size: 6, font, color: rgb(1, 1, 1) });
    // Kommentar (annotation) med text.
    const annot = doc.context.obj({
      Type: 'Annot',
      Subtype: 'Text',
      Rect: [470, 760, 490, 780],
      Contents: PDFString.of('Kommentar i originalet: vi kan gå ned till 3 900 000'),
      Open: false
    });
    page.node.set(PDFName.of('Annots'), doc.context.obj([doc.context.register(annot)]));
  }

  await doc.attach(new TextEncoder().encode('Bifogad fil i originalet: intern kalkyl'), 'kalkyl.txt', { mimeType: 'text/plain' });
  return doc.save();
}
