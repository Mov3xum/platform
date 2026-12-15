/// <reference path="../pb_data/types.d.ts" />

// CLAUDE.md § 49 — Önskemål & buggar: bilagor på korten (2026-12).
//
// `attachments` (filfält, högst 6 filer à 25 MB): skärmbilder, dokument och
// korta skärminspelningar som visar vad kortet gäller.
//
//   • protected: filen kräver en fil-token och serveras bara genom appens
//     egen väg (/api/onskemal/<id>/attachments/<fil>), som prövar inloggning,
//     modul och tenant. En skärmbild ur plattformen kan visa personuppgifter.
//   • mimeTypes MÅSTE spegla FEEDBACK_ATTACHMENT_MIMES i
//     packages/shared/src/feedback.ts. Ingen SVG eller HTML.
//   • thumbs: miniatyren som kortet visar (MÅSTE spegla THUMB i routen).
//
// Filerna raderas med kortet. Reglerna är oförändrade (uppladdning kräver
// samma rätt som att ändra kortet; rollen prövas i routen). Speglas i
// scripts/setup-via-api.mjs och asserteras i verify-baseline.mjs
// (REQUIRED_APP_FIELDS), eftersom PocketBase släpper okända fält tyst.
// Oföränderlig migration (nytt filnummer, § 10.3 A.8.32). Riskklass n/a.

migrate(
  (app) => {
    let col;
    try {
      col = app.findCollectionByNameOrId('feedback_items');
    } catch (e) {
      return; // modulen (1700000176) saknas — inget att utöka
    }
    if (col.fields.getByName('attachments')) return;
    col.fields.add(
      new Field({
        name: 'attachments',
        type: 'file',
        required: false,
        maxSelect: 6,
        maxSize: 26214400,
        protected: true,
        mimeTypes: [
          'image/png',
          'image/jpeg',
          'image/webp',
          'image/gif',
          'application/pdf',
          'text/plain',
          'text/markdown',
          'text/csv',
          'application/json',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          'video/mp4',
          'video/webm',
          'video/quicktime'
        ],
        thumbs: ['480x0']
      })
    );
    app.save(col);
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('feedback_items');
      const f = col.fields.getByName('attachments');
      if (f) {
        col.fields.removeById(f.id);
        app.save(col);
      }
    } catch (e) {
      /* ignore */
    }
  }
);
