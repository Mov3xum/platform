/// <reference path="../pb_data/types.d.ts" />

// Dokument i chatten (CLAUDE.md § 64): ett agent-genererat dokument sparas
// inte bara som fil utan också som sin STRUKTUR — den validerade
// specifikation som renderaren byggde filen av. Då kan presentationer,
// rapporter, brev och kalkylblad visas och redigeras direkt i chatten, och
// varje ändring bygger om filen ur samma struktur.
//
//   spec          json  { v, spec, photo_ids } — aldrig bilddata
//   spec_rev      tal   version (ökar vid varje ändring)
//   spec_history  json  tidigare versioner (högst 10) för "Återställ"
//
// GDPR/§ 9.3: `user_files` är oförändrat STRIKT ägaren-bara och denylistad
// för AI. Strukturen innehåller exakt det filen redan innehåller — ingen ny
// dataväg. owner/tenant cascadeDelete tar bort den med filen (art. 17).
// Appen skriver fälten bara efter validering (lib/documents/store.server.ts).
// Regeln är ägaren-bara, så ägaren kan tekniskt skriva sina egna fält via
// API:t — därför LÄSES strukturen alltid genom samma validator och litas
// aldrig på som den står.

migrate(
  (app) => {
    const collection = app.findCollectionByNameOrId('user_files');

    const addField = (field) => {
      if (!collection.fields.getByName(field.name)) {
        collection.fields.add(new Field(field));
      }
    };

    addField({ name: 'spec', type: 'json', required: false, maxSize: 2000000 });
    addField({ name: 'spec_rev', type: 'number', required: false, min: 0, onlyInt: true });
    addField({ name: 'spec_history', type: 'json', required: false, maxSize: 5000000 });

    app.save(collection);
  },
  (app) => {
    const collection = app.findCollectionByNameOrId('user_files');
    for (const name of ['spec', 'spec_rev', 'spec_history']) {
      const field = collection.fields.getByName(name);
      if (field) collection.fields.remove(field);
    }
    app.save(collection);
  }
);
