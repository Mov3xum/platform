/// <reference path="../pb_data/types.d.ts" />

// CLAUDE.md § 34.6 — Mina möten + transkriptet bakom en utfällning.
//
// 1. `meeting_transcripts` blir även ARKIVET över coachens egna möten: när ett
//    möte sparas behålls raden (status `saved`) med protokollet (`summary`),
//    deltagarna (`participants`, namn som coachen angav — bara för att döpa
//    talarna), längden och en länk till anteckningen/filen där protokollet
//    ligger. Råtranskriptet (`segments`) töms vid sparandet som förut — det
//    finns i anteckningen/filen. Kollektionen är fortsatt STRIKT ägaren-bara
//    (regler oförändrade) och denylistad för AI. Länkarna har cascadeDelete:
//    raderas anteckningen, bolaget (notes kaskadraderas) eller filen följer
//    kortet med — kopian av protokollet och deltagarnamnen får aldrig överleva
//    sin källa (GDPR art. 17, art. 5.1 e).
// 2. `notes.transcript` — mötesanteckningens transkript i ett eget fält i
//    stället för inbakat i texten, så att bolagskortet kan visa det hopfällt
//    och så att det aldrig hamnar i den kurerade AI-kontexten (som bara läser
//    `body`). Fältmaskas för chattens query_collection (`transcript`-mönstret).
//
// Saknas fälten (omigrerad instans) sparar appen som förut: transkriptet i
// texten, mötesraden raderas. Nytt, oföränderligt filnummer (§ 10.3 A.8.32).
// `meeting_transcripts` är migration-only (precedens 1700000142/148);
// `notes.transcript` speglas i setup-via-api.mjs.

migrate(
  (app) => {
    const meetings = app.findCollectionByNameOrId('meeting_transcripts');
    const notes = app.findCollectionByNameOrId('notes');
    const userFiles = app.findCollectionByNameOrId('user_files');

    let changed = false;
    const add = (field) => {
      if (!meetings.fields.getByName(field.name)) {
        meetings.fields.add(new Field(field));
        changed = true;
      }
    };
    add({ name: 'participants', type: 'json', required: false, maxSize: 8000 });
    add({ name: 'summary', type: 'text', required: false, max: 20000 });
    add({ name: 'saved_at', type: 'date', required: false });
    add({ name: 'duration_seconds', type: 'number', required: false, min: 0 });
    add({
      name: 'saved_note',
      type: 'relation',
      required: false,
      collectionId: notes.id,
      cascadeDelete: true,
      maxSelect: 1
    });
    add({
      name: 'saved_file',
      type: 'relation',
      required: false,
      collectionId: userFiles.id,
      cascadeDelete: true,
      maxSelect: 1
    });
    if (changed) app.save(meetings);

    if (!notes.fields.getByName('transcript')) {
      notes.fields.add(new Field({ name: 'transcript', type: 'text', required: false, max: 150000 }));
      app.save(notes);
    }
  },
  (app) => {
    try {
      const meetings = app.findCollectionByNameOrId('meeting_transcripts');
      for (const name of ['participants', 'summary', 'saved_at', 'duration_seconds', 'saved_note', 'saved_file']) {
        const field = meetings.fields.getByName(name);
        if (field) meetings.fields.removeById(field.id);
      }
      app.save(meetings);
    } catch (e) {
      /* ignore */
    }
    try {
      const notes = app.findCollectionByNameOrId('notes');
      const field = notes.fields.getByName('transcript');
      if (field) {
        notes.fields.removeById(field.id);
        app.save(notes);
      }
    } catch (e) {
      /* ignore */
    }
  }
);
