/// <reference path="../pb_data/types.d.ts" />

// CLAUDE.md § 66 — Logotyper i dokument.
//
//   raster   file (PNG, ≤ 2 MB, protected), valfri — logotypens PNG-version.
//
// Presentationer, rapporter, brev och PDF:er bär tenantens uppladdade
// logotyper (sektionen `logotyper`). Dokumenten kan bara bädda in PNG och
// JPEG, så en logotyp i SVG eller WEBP (eller en mycket stor bild) får en
// PNG-version som webbläsaren gör vid uppladdningen — servern har ingen
// rasterare (ren JS, EU-suveränt). Originalfilen i `file` rörs inte och är
// fortfarande den som laddas ned i portalen.
//
// maxSize MÅSTE spegla COMM_LOGO_RASTER_MAX_BYTES i
// packages/shared/src/comm-portal.ts. Fältet är `protected` som `file` och
// serveras aldrig direkt: dokumenten läser det server-side med fil-token.
// Ingen personuppgift, ingen ny dataväg; reglerna på kollektionen är
// oförändrade. Speglas i setup-via-api.mjs och asserteras i
// verify-baseline.mjs. Oföränderlig migration.

migrate(
  (app) => {
    let collection;
    try {
      collection = app.findCollectionByNameOrId('comm_resources');
    } catch (e) {
      return; // 1700000226 inte körd — synken skapar kollektionen med fältet.
    }
    if (collection.fields.getByName('raster')) return;
    collection.fields.add(
      new Field({
        name: 'raster',
        type: 'file',
        required: false,
        maxSelect: 1,
        maxSize: 2000000,
        protected: true,
        mimeTypes: ['image/png']
      })
    );
    app.save(collection);
  },
  (app) => {
    let collection;
    try {
      collection = app.findCollectionByNameOrId('comm_resources');
    } catch (e) {
      return;
    }
    const field = collection.fields.getByName('raster');
    if (!field) return;
    collection.fields.removeById(field.id);
    app.save(collection);
  }
);
