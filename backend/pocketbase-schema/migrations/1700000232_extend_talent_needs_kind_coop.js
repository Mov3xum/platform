/// <reference path="../pb_data/types.d.ts" />

// CLAUDE.md § 54.6 — Studenter & talang: uppdragstypen `coop` (arbetsperiod i
// en Co-op-utbildning, t.ex. Högskolan i Gävles Co-op-program) på
// `talent_needs.kind`. UNION — befintliga värden behålls (§ 21.3-läxan från
// 1700000049). Studentens `seeking` är json och behöver ingen ändring.
// Värdelistan MÅSTE spegla TALENT_NEED_KINDS i packages/shared/src/talent.ts.
// Ingen ny kollektion, inga nya fält, ingen personuppgift i schemat.

migrate(
  (app) => {
    let collection;
    try {
      collection = app.findCollectionByNameOrId('talent_needs');
    } catch (e) {
      return; // 1700000201 inte körd — synken skapar kollektionen med hela listan.
    }
    const field = collection.fields.getByName('kind');
    if (!field) return;
    const values = Array.from(field.values || []).map((v) => String(v));
    if (!values.includes('coop')) {
      const at = values.indexOf('praktik');
      values.splice(at >= 0 ? at + 1 : values.length, 0, 'coop');
      field.values = values;
      app.save(collection);
    }
  },
  (app) => {
    // Ingen nedgradering: att ta bort värdet skulle göra befintliga rader ogiltiga.
  }
);
