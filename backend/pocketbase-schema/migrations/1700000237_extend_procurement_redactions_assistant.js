/// <reference path="../pb_data/types.d.ts" />

// CLAUDE.md § 71.8–71.9 — maskningsassistenten och anbudsgivarens
// sekretessbegäran.
//
//   claims           json — underlag från anbudsgivaren om vad den vill ha
//                    sekretess för (högst fem): namn, antal tecken och den
//                    utlästa texten med personnummer överskrivna. Filen själv
//                    sparas inte. Texten följer med AI-förslagen och
//                    assistentens frågor som DATA.
//   ai_assistant_at  date — senaste gången handlingens text eller begäran
//                    skickades till AI-tjänsten (Mistral, EU) via assistenten.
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
    let changed = false;
    if (!collection.fields.getByName('claims')) {
      collection.fields.add(new JSONField({ name: 'claims', required: false, maxSize: 1000000 }));
      changed = true;
    }
    if (!collection.fields.getByName('ai_assistant_at')) {
      collection.fields.add(new DateField({ name: 'ai_assistant_at', required: false }));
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
    for (const name of ['claims', 'ai_assistant_at']) {
      const field = collection.fields.getByName(name);
      if (field) collection.fields.removeById(field.id);
    }
    app.save(collection);
  }
);
