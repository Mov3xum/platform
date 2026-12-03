/// <reference path="../pb_data/types.d.ts" />

// CLAUDE.md § 62 — Kommunikationsportalen: logotyper och album i bildbanken.
//
//   section  += 'logotyper'  Personalen laddar upp Movexums riktiga
//                            logotypfiler under Varumärke → Logotyp; de
//                            ersätter de inbyggda wordmark-filerna i portalen.
//                            (UNION — befintliga värden behålls, § 21.3-läxan
//                            från 1700000049.)
//   backdrop  select light|dark, valfri — ytan en logotyp förhandsvisas på
//             (en vit logotyp syns inte på ljus bakgrund).
//   album     text ≤ 60, valfri — bildbankens foton grupperas i album så att
//             portalen inte behöver visa alla foton på en gång.
//   file.thumbs = ['640x0'] — miniatyrer till galleriet (PB skapar dem vid
//             första hämtningen; originalet rörs inte).
//
// Värdelistorna MÅSTE spegla COMM_RESOURCE_SECTIONS / COMM_LOGO_BACKDROPS /
// COMM_ALBUM_MAX i packages/shared/src/comm-portal.ts. Ingen personuppgift
// i schemat, ingen ny dataväg; reglerna på kollektionen är oförändrade.
// Speglas i setup-via-api.mjs och asserteras i verify-baseline.mjs.
// Oföränderlig migration.

migrate(
  (app) => {
    let collection;
    try {
      collection = app.findCollectionByNameOrId('comm_resources');
    } catch (e) {
      return; // 1700000226 inte körd — synken skapar kollektionen med värdena nedan.
    }
    let changed = false;
    const section = collection.fields.getByName('section');
    if (section) {
      const values = Array.from(section.values || []).map((v) => String(v));
      if (!values.includes('logotyper')) {
        values.splice(Math.min(1, values.length), 0, 'logotyper');
        section.values = values;
        changed = true;
      }
    }
    if (!collection.fields.getByName('backdrop')) {
      collection.fields.add(
        new SelectField({ name: 'backdrop', required: false, maxSelect: 1, values: ['light', 'dark'] })
      );
      changed = true;
    }
    if (!collection.fields.getByName('album')) {
      collection.fields.add(new TextField({ name: 'album', required: false, max: 60 }));
      changed = true;
    }
    const file = collection.fields.getByName('file');
    if (file) {
      const thumbs = Array.from(file.thumbs || []).map((v) => String(v));
      if (!thumbs.includes('640x0')) {
        thumbs.push('640x0');
        file.thumbs = thumbs;
        changed = true;
      }
    }
    if (changed) app.save(collection);
  },
  (app) => {
    // Ingen nedgradering: att ta bort värdet skulle göra befintliga rader ogiltiga.
  }
);
