/// <reference path="../pb_data/types.d.ts" />

// CLAUDE.md § 9.10 — tumme upp / tumme ned på svar i chatten (/chatt).
//
// `tool_run_feedback` (1700000070) täcker verktygskörningar. Chattens trådar
// (`chat_threads`) är strikt ägaren-bara, så feedbacken på ett chattsvar får
// en egen kollektion som bär BARA betyget, en frivillig kommentar, modellen
// som svarade och vald agent — aldrig frågan eller svaret. Ledningen
// (admin/incubator_lead) kan därmed följa kvaliteten utan att läsa någons
// samtal.
//
// Nyckel: `message_at` = svarets tidsstämpel (`ToolRunMessage.at`). Ett index
// i `messages[]` duger inte — äldre turer kan rensas ur tråden. Unikt index
// (user, thread, message_at) → en rad per svar; ändrat betyg uppdaterar raden.
//
// RLS (§ 21.3): list/view = ägaren eller ledningen i tenanten (`:each ?=`).
// createRule jämför bara auth mot body/ägare (ingen roll-check, ingen join);
// rollen (Movexum-personal) prövas i route-handlern. Update/delete = ägaren;
// flyttlås på tenant (§ 21.8) och identitetsfälten låsta.
//
// GDPR § 5: rating + frivillig fritext (kapad, personnummer maskas på
// skrivvägen; UI:t ber om inga personuppgifter). Rättslig grund: berättigat
// intresse (förbättra tjänsten). Art. 17: cascade på tenant, user och thread —
// raderas tråden eller kontot försvinner feedbacken. Denylistad för AI
// (`lib/ai/redaction.ts`). EU AI Act art. 72: signalen är post-market
// monitoring. Autodate explicit (§ 28.5). Speglas i setup-via-api.mjs och
// asserteras i verify-baseline.mjs. Oföränderlig migration.

const ANY_AUTH = '@request.auth.id != ""';
const TENANT_MATCH = '@request.auth.tenant = tenant';
const OWNER = '@request.auth.id = user';
const LEAD = '(@request.auth.roles:each ?= "admin" || @request.auth.roles:each ?= "incubator_lead")';
const TENANT_MOVE_LOCK = '(@request.body.tenant:isset = false || @request.body.tenant = tenant)';

migrate(
  (app) => {
    const tenantsCol = app.findCollectionByNameOrId('tenants');
    const usersCol = app.findCollectionByNameOrId('users');
    const threadsCol = app.findCollectionByNameOrId('chat_threads');
    const toolsCol = app.findCollectionByNameOrId('tools');

    const collection = new Collection({
      id: 'chat_feedback_collection',
      name: 'chat_feedback',
      type: 'base',
      fields: [
        { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
        { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
        {
          name: 'tenant',
          type: 'relation',
          required: true,
          collectionId: tenantsCol.id,
          cascadeDelete: true,
          minSelect: 1,
          maxSelect: 1
        },
        {
          name: 'user',
          type: 'relation',
          required: true,
          collectionId: usersCol.id,
          cascadeDelete: true,
          minSelect: 1,
          maxSelect: 1
        },
        {
          name: 'thread',
          type: 'relation',
          required: true,
          collectionId: threadsCol.id,
          cascadeDelete: true,
          minSelect: 1,
          maxSelect: 1
        },
        // Svarets tidsstämpel (ISO) — nyckeln inom tråden.
        { name: 'message_at', type: 'text', required: true, min: 1, max: 40 },
        // MÅSTE spegla CHAT_FEEDBACK_RATINGS i packages/shared/src/chat-feedback.ts.
        { name: 'rating', type: 'select', required: true, maxSelect: 1, values: ['up', 'down'] },
        // MÅSTE spegla CHAT_FEEDBACK_REASON_MAX.
        { name: 'reason', type: 'text', required: false, max: 1000 },
        // Modellen som svarade (per-turn-metadata) — för sammanställning.
        { name: 'model', type: 'text', required: false, max: 120 },
        // Vald agent i tråden (tom = chatten utan agent).
        {
          name: 'agent',
          type: 'relation',
          required: false,
          collectionId: toolsCol.id,
          cascadeDelete: false,
          minSelect: 0,
          maxSelect: 1
        }
      ],
      indexes: [
        'CREATE UNIQUE INDEX idx_chat_feedback_unique ON chat_feedback (user, thread, message_at)',
        'CREATE INDEX idx_chat_feedback_tenant_created ON chat_feedback (tenant, created)',
        'CREATE INDEX idx_chat_feedback_thread ON chat_feedback (thread)'
      ],
      listRule: `${ANY_AUTH} && ${TENANT_MATCH} && (${OWNER} || ${LEAD})`,
      viewRule: `${ANY_AUTH} && ${TENANT_MATCH} && (${OWNER} || ${LEAD})`,
      createRule: `${ANY_AUTH} && @request.auth.tenant != "" && ${OWNER} && @request.body.tenant = @request.auth.tenant`,
      updateRule: `(${ANY_AUTH} && ${TENANT_MATCH} && ${OWNER} && @request.body.user:isset = false && @request.body.thread:isset = false && @request.body.message_at:isset = false) && ${TENANT_MOVE_LOCK}`,
      deleteRule: `${ANY_AUTH} && ${TENANT_MATCH} && ${OWNER}`
    });

    return app.save(collection);
  },
  (app) => {
    try {
      app.delete(app.findCollectionByNameOrId('chat_feedback'));
    } catch (e) {
      /* ignore */
    }
  }
);
