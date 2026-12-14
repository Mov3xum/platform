/// <reference path="../pb_data/types.d.ts" />
//
// Mötesanteckningens transkript (`notes.transcript`, § 34.6) rymde 150 000
// tecken. Ett möte på över två timmar ger mer än så med tidsstämplar, och
// appen kapade dessutom redan vid 120 000 tecken utan att säga det — slutet på
// ett långt möte försvann när mötet sparades (§ 34.7).
//
// Taket höjs till 300 000 tecken, vilket rymmer ett möte på tre timmar (längsta
// möjliga inspelning). MÅSTE vara ≥ MAX_MEETING_TRANSCRIPT_CHARS i
// packages/shared/src/meeting.ts. Speglat i setup-via-api.mjs.
migrate(
  (app) => {
    const notes = app.findCollectionByNameOrId('notes');
    const field = notes.fields.getByName('transcript');
    if (field) {
      field.max = 300000;
    } else {
      notes.fields.add(new Field({ name: 'transcript', type: 'text', required: false, max: 300000 }));
    }
    app.save(notes);
  },
  (app) => {
    try {
      const notes = app.findCollectionByNameOrId('notes');
      const field = notes.fields.getByName('transcript');
      if (field) {
        field.max = 150000;
        app.save(notes);
      }
    } catch (e) {
      /* ignore */
    }
  }
);
