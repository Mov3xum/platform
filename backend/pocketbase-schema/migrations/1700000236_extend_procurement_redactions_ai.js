/// <reference path="../pb_data/types.d.ts" />

// CLAUDE.md § 71.7 — AI-förslag på maskningar i ett anbud.
//
//   suggestions      json — förslagen som väntar på ställningstagande eller
//                    har avvisats: ruta (andelar av sidan), kategori, lagrum,
//                    ett kort skäl och status. Ett förslag maskas ALDRIG; det
//                    blir en maskning först när en människa godkänner det
//                    (då flyttas rutan till `masks`).
//   ai_suggested_at  date — senaste gången handlingens text skickades till
//                    AI-tjänsten (Mistral, EU) för förslag.
//   ai_suggested_by  relation → users — vem som begärde det.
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
      return; // 1700000235 inte körd — synken skapar kollektionen med fälten nedan.
    }
    const usersCol = app.findCollectionByNameOrId('users');
    let changed = false;
    if (!collection.fields.getByName('suggestions')) {
      collection.fields.add(new JSONField({ name: 'suggestions', required: false, maxSize: 2000000 }));
      changed = true;
    }
    if (!collection.fields.getByName('ai_suggested_at')) {
      collection.fields.add(new DateField({ name: 'ai_suggested_at', required: false }));
      changed = true;
    }
    if (!collection.fields.getByName('ai_suggested_by')) {
      collection.fields.add(
        new RelationField({
          name: 'ai_suggested_by',
          required: false,
          collectionId: usersCol.id,
          cascadeDelete: false,
          minSelect: 0,
          maxSelect: 1
        })
      );
      changed = true;
    }
    if (changed) app.save(collection);
  },
  (app) => {
    let collection;
    try {
      collection = app.findCollectionByNameOrId('procurement_redactions');
    } catch (e) {
      return;
    }
    for (const name of ['suggestions', 'ai_suggested_at', 'ai_suggested_by']) {
      const field = collection.fields.getByName(name);
      if (field) collection.fields.removeById(field.id);
    }
    app.save(collection);
  }
);
