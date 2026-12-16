/// <reference path="../pb_data/types.d.ts" />

// CLAUDE.md § 72 — Utvärdering: interna enkäter till personalen.
//
//   • surveys.audience  ← `external` (deltagare och bolag, som förut) eller
//                         `staff` (intern enkät till personalen). Saknat värde
//                         tolkas som `external`. MÅSTE spegla SURVEY_AUDIENCES
//                         i packages/shared/src/survey.ts.
//   • surveys.kind      ← + `staff` (union — befintliga värden behålls).
//   • survey_responses  ← list/view: svaren på en intern enkät läses bara av
//                         ledningen (admin/incubator_lead). Svaren på övriga
//                         enkäter läses som förut av personal och observer.
//
// Svaren är anonyma (ingen användarrelation, ingen e-post, ingen IP — § 47.2),
// men fritextsvar från kollegor i en liten organisation kan ändå peka ut en
// person. Därför snävas läsningen in i regeln och inte bara i gränssnittet.
// Regeln använder `:each ?=` (§ 21.3). Joinen `survey.audience` ligger i
// list/view — aldrig i en createRule. Ingen AI-inferens (riskklass n/a).
// Speglas i scripts/setup-via-api.mjs och asserteras i verify-baseline.mjs.
// Oföränderlig migration (nytt filnummer, § 10.3 A.8.32).

const AUDIENCES = ['external', 'staff'];
const KINDS = ['course', 'event', 'program', 'followup', 'staff', 'custom'];

const ANY_AUTH = '@request.auth.id != ""';
const TENANT = '@request.auth.tenant = tenant';
const STAFF_OR_OBSERVER =
  '(@request.auth.roles:each ?= "admin" || @request.auth.roles:each ?= "incubator_lead" || @request.auth.roles:each ?= "coach" || @request.auth.roles:each ?= "mentor" || @request.auth.roles:each ?= "observer")';
const LEAD = '(@request.auth.roles:each ?= "admin" || @request.auth.roles:each ?= "incubator_lead")';
const READ_RESPONSES = `${ANY_AUTH} && ${TENANT} && ${STAFF_OR_OBSERVER} && (survey.audience != "staff" || ${LEAD})`;
const READ_RESPONSES_BEFORE = `${ANY_AUTH} && ${TENANT} && ${STAFF_OR_OBSERVER}`;

migrate(
  (app) => {
    const surveys = app.findCollectionByNameOrId('surveys');
    if (!surveys.fields.getByName('audience')) {
      surveys.fields.add(new Field({ name: 'audience', type: 'select', required: false, maxSelect: 1, values: AUDIENCES }));
    }
    const kind = surveys.fields.getByName('kind');
    if (kind) {
      const current = Array.from(kind.values || []).map((v) => String(v));
      kind.values = Array.from(new Set([...current, ...KINDS]));
    }
    app.save(surveys);

    const responses = app.findCollectionByNameOrId('survey_responses');
    responses.listRule = READ_RESPONSES;
    responses.viewRule = READ_RESPONSES;
    app.save(responses);
  },
  (app) => {
    const responses = app.findCollectionByNameOrId('survey_responses');
    responses.listRule = READ_RESPONSES_BEFORE;
    responses.viewRule = READ_RESPONSES_BEFORE;
    app.save(responses);

    const surveys = app.findCollectionByNameOrId('surveys');
    const f = surveys.fields.getByName('audience');
    if (f) surveys.fields.removeById(f.id);
    app.save(surveys);
  }
);
