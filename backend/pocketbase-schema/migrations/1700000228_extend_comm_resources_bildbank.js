/// <reference path="../pb_data/types.d.ts" />

// CLAUDE.md § 62 — Kommunikationsportalens bildbank. Lägger till sektionen
// `bildbank` på `comm_resources.section` (UNION — befintliga värden behålls,
// § 21.3-läxan från 1700000049). Fotona i bildbanken används av de
// genererade presentationerna, rapporterna och Word-dokumenten på omslag,
// sektioner och citat. Ingen ny kollektion, inga nya fält, ingen personuppgift
// i schemat. Värdelistan MÅSTE spegla COMM_RESOURCE_SECTIONS i
// packages/shared/src/comm-portal.ts.

migrate(
  (app) => {
    let collection;
    try {
      collection = app.findCollectionByNameOrId('comm_resources');
    } catch (e) {
      return; // 1700000226 inte körd — den skapar kollektionen med listan nedan via synken.
    }
    const field = collection.fields.getByName('section');
    if (!field) return;
    const values = Array.from(field.values || []).map((v) => String(v));
    if (!values.includes('bildbank')) {
      values.splice(Math.min(1, values.length), 0, 'bildbank');
      field.values = values;
      app.save(collection);
    }
  },
  (app) => {
    // Ingen nedgradering: att ta bort värdet skulle göra befintliga rader ogiltiga.
  }
);
