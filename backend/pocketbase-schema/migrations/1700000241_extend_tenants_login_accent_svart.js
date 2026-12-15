/// <reference path="../pb_data/types.d.ts" />

// CLAUDE.md § 48 / § 2.3 — inloggningssidans accent "svart". Sedan 2026-12 är
// svart plattformens primärfärg (inget blått i gränssnittet), och svart är
// standard för /login. UNION — befintliga värden behålls (§ 21.3-läxan från
// 1700000049), sparade val rörs inte. Värdelistan MÅSTE spegla LOGIN_ACCENTS i
// packages/shared/src/login-branding.ts. Ingen personuppgift i schemat.

migrate(
  (app) => {
    let collection;
    try {
      collection = app.findCollectionByNameOrId('tenants');
    } catch (e) {
      return;
    }
    const field = collection.fields.getByName('login_accent');
    if (!field) return; // 1700000172 inte körd — synken skapar fältet med hela listan.
    const values = Array.from(field.values || []).map((v) => String(v));
    if (!values.includes('svart')) {
      values.unshift('svart');
      field.values = values;
      app.save(collection);
    }
  },
  (app) => {
    // Ingen nedgradering: att ta bort värdet skulle göra sparade val ogiltiga.
  }
);
