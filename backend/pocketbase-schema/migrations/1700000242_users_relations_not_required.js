/// <reference path="../pb_data/types.d.ts" />

// CLAUDE.md § 36.2 — "Radera användaren" fungerade inte.
//
// PocketBase vägrar radera en post som refereras av ett OBLIGATORISKT
// relationsfält utan kaskad. Fjorton sådana fält pekade på `users`
// (agent_actions.actor, notes.author, missions.issuer, tool_runs.triggered_by,
// agreement_signatures.signer …), och agent_actions skrivs vid nästan varje
// ändring i plattformen — så i praktiken kunde inget konto som använts
// raderas. Raderingen svarade 400 och kontot låg kvar.
//
// Fälten görs valfria (kaskaden ändras inte). När ett konto raderas nollar
// PocketBase då referensen och posten ligger kvar utan koppling till kontot.
// Appen sätter fortfarande fälten vid varje skrivning; createRules som pinnar
// fältet till den inloggade (§ 21.8) gäller som förut.
//
// Generiskt svep: varje relation mot `users` som är obligatorisk utan kaskad.
// Samma regel som scripts/lib/user-erasure.mjs (synken + verify-baseline).
// Ingen nedgradering — att göra fälten obligatoriska igen skulle åter låsa
// raderingen, och nollade referenser kan inte återställas.
// Oföränderlig migration.

migrate(
  (app) => {
    const users = app.findCollectionByNameOrId('users');
    const collections = app.findAllCollections();
    for (let i = 0; i < collections.length; i++) {
      const collection = collections[i];
      const fields = collection.fields;
      let changed = false;
      for (let j = 0; j < fields.length; j++) {
        const field = fields[j];
        if (String(field.type()) !== 'relation') continue;
        if (String(field.collectionId) !== String(users.id)) continue;
        if (field.required && !field.cascadeDelete) {
          field.required = false;
          changed = true;
        }
      }
      if (changed) app.save(collection);
    }
  },
  (app) => {
    // Ingen nedgradering (se ovan).
  }
);
