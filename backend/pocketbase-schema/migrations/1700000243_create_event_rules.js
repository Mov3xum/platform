/// <reference path="../pb_data/types.d.ts" />

// CLAUDE.md § 73 — Eventchecklistan: kommunikationsstegen kring ett event som
// uppföljningsregler. Samma kolumner som `support_check_rules` (§ 46.6) men
// egna ankare (eventets start/slut, första inbjudan), egna villkor (läser
// utskick § 55, påminnelser § 55.11, utvärdering § 47 och utfall § 53.4) och
// en ÅTGÄRD per regel som styr vilken knapp steget får i gränssnittet.
// Expanderas till `tasks` (link_kind = 'event', rule_key-prefix `ev:`) av
// `planEventFollowups` (@platform/shared, enhetstestad) via den generiska
// motorn (§ 40) — ingen AI. Standardreglerna (DEFAULT_EVENT_RULES: save the
// date, inbjudan, påminnelse, utvärdering kopplad, körschema, incheckning,
// tack & utvärdering, inlägg, utfall) materialiseras lazy per tenant.
//
// RLS: list/view staff/observer; create pinnad (tenant + created_by, § 21.8);
// update/delete admin/incubator_lead med flyttlås på tenant (§ 21.8).

const ANY_AUTH = '@request.auth.id != ""';
const TENANT_MATCH = '@request.auth.tenant = tenant';
const STAFF_OR_OBSERVER =
  '(@request.auth.roles:each ?= "admin" || @request.auth.roles:each ?= "incubator_lead" || @request.auth.roles:each ?= "coach" || @request.auth.roles:each ?= "mentor" || @request.auth.roles:each ?= "observer")';
const STAFF_OR_LEAD = '(@request.auth.roles:each ?= "admin" || @request.auth.roles:each ?= "incubator_lead")';
// Ordagrann spegel av TENANT_MOVE_LOCK i scripts/security-rules.mjs.
const TENANT_MOVE_LOCK = '(@request.body.tenant:isset = false || @request.body.tenant = tenant)';

migrate(
  (app) => {
    const tenantsCol = app.findCollectionByNameOrId('tenants');
    const usersCol = app.findCollectionByNameOrId('users');

    const collection = new Collection({
      id: 'event_rules_collection',
      name: 'event_rules',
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
        { name: 'name', type: 'text', required: true, min: 1, max: 120 },
        // Tom = alla eventtyper; satt = BARA denna. Speglar incubator_events.type (1700000032).
        {
          name: 'event_type',
          type: 'select',
          required: false,
          maxSelect: 1,
          values: ['pitch', 'conference', 'matching', 'hack', 'mingle', 'workshop', 'other']
        },
        // Select-värdena MÅSTE spegla EVENT_RULE_* i packages/shared/src/event-checklist.ts.
        { name: 'anchor', type: 'select', required: true, maxSelect: 1, values: ['event_start', 'event_end', 'invite_sent'] },
        { name: 'offset_days', type: 'number', required: false, onlyInt: true, min: -730, max: 730 },
        { name: 'repeat', type: 'select', required: true, maxSelect: 1, values: ['once', 'monthly', 'quarterly'] },
        {
          name: 'condition',
          type: 'select',
          required: true,
          maxSelect: 1,
          values: ['always', 'save_the_date_not_sent', 'invite_not_sent', 'reminder_not_sent', 'no_evaluation', 'thank_you_not_sent', 'not_completed']
        },
        {
          name: 'action',
          type: 'select',
          required: true,
          maxSelect: 1,
          values: ['none', 'save_the_date', 'invite', 'reminder', 'confirmed_reminder', 'program', 'evaluation', 'checkin', 'thank_you', 'post', 'outcome']
        },
        { name: 'task_title', type: 'text', required: true, min: 1, max: 300 },
        {
          name: 'task_kind',
          type: 'select',
          required: true,
          maxSelect: 1,
          values: ['followup', 'meeting', 'admin', 'email', 'call', 'prep', 'other']
        },
        { name: 'active', type: 'bool', required: false },
        {
          name: 'created_by',
          type: 'relation',
          required: false,
          collectionId: usersCol.id,
          cascadeDelete: false,
          minSelect: 0,
          maxSelect: 1
        }
      ],
      indexes: ['CREATE INDEX idx_event_rules_tenant ON event_rules (tenant)'],
      listRule: `${ANY_AUTH} && ${TENANT_MATCH} && ${STAFF_OR_OBSERVER}`,
      viewRule: `${ANY_AUTH} && ${TENANT_MATCH} && ${STAFF_OR_OBSERVER}`,
      createRule: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
      updateRule: `(${ANY_AUTH} && ${TENANT_MATCH} && ${STAFF_OR_LEAD}) && ${TENANT_MOVE_LOCK}`,
      deleteRule: `${ANY_AUTH} && ${TENANT_MATCH} && ${STAFF_OR_LEAD}`
    });
    return app.save(collection);
  },
  (app) => {
    try {
      app.delete(app.findCollectionByNameOrId('event_rules'));
    } catch (e) {
      /* ignore */
    }
  }
);
