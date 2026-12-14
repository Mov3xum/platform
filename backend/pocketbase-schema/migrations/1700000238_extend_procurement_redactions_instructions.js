/// <reference path="../pb_data/types.d.ts" />

// CLAUDE.md § 71.11 — handläggarens instruktioner till AI:n i ett
// maskningsärende.
//
//   instructions  text (≤ 5 000) — vad AI-förslagen och assistenten ska ta
//                 hänsyn till i just det här ärendet, till exempel vilka
//                 sorters uppgifter som ska föreslås (även sådana som bara
//                 framgår indirekt). Skrivs av handläggaren; appen kapar vid
//                 4 000 tecken och skriver över personnummer innan texten
//                 sparas. Instruktionerna maskar ingenting.
//
// Skrivreglerna är oförändrat null (bara servern skriver) och läsregeln är
// densamma. Kollektionen är fortsatt denylistad för chattens
// query_collection. Speglas i setup-via-api.mjs och asserteras i
// verify-baseline.mjs. Oföränderlig migration.

migrate(
  (app) => {
    let collection;
    try {
      collection = app.findCollectionByNameOrId('procurement_redactions');
    } catch (e) {
      return; // 1700000235 inte körd — synken skapar kollektionen med fältet.
    }
    if (collection.fields.getByName('instructions')) return;
    collection.fields.add(new TextField({ name: 'instructions', required: false, max: 5000 }));
    app.save(collection);
  },
  (app) => {
    let collection;
    try {
      collection = app.findCollectionByNameOrId('procurement_redactions');
    } catch (e) {
      return;
    }
    const field = collection.fields.getByName('instructions');
    if (field) {
      collection.fields.removeById(field.id);
      app.save(collection);
    }
  }
);
