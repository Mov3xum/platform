/// <reference path="../pb_data/types.d.ts" />

// CLAUDE.md § 73 — users.chat_assistant_name: vad personen döpt sin chatt
// till ("Saga", "Atlas" …). Visas i chattens startvy och skrivruta och
// används av modellen när den presenterar sig. Tomt = standardnamnet.
//
// Självservice-fält: fältlåset på users (1700000174) omfattar det inte, och
// det ger ingen behörighet. Ingen personuppgift om någon annan; tvättas i
// packages/shared/src/chat-assistant.ts. Speglas i setup-via-api.mjs och
// asserteras i verify-baseline.mjs.

migrate(
  (app) => {
    const users = app.findCollectionByNameOrId('users');
    if (!users.fields.getByName('chat_assistant_name')) {
      users.fields.add(new Field({ name: 'chat_assistant_name', type: 'text', required: false, max: 40 }));
      app.save(users);
    }
  },
  (app) => {
    const users = app.findCollectionByNameOrId('users');
    const f = users.fields.getByName('chat_assistant_name');
    if (f) {
      users.fields.remove(f);
      app.save(users);
    }
  }
);
