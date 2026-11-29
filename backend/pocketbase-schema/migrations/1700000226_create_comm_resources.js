/// <reference path="../pb_data/types.d.ts" />

// CLAUDE.md § 62 — Kommunikationsportalen: material som personalen delar
// (grafisk manual, logotypfiler, presskit, Office-mallar, signatur, länkar
// till Drive/Canva).
//
//   comm_resources   en rad per material: sektion, rubrik, beskrivning,
//                    märkning (extern/intern), länk ELLER fil (riktig PB-fil,
//                    protected — serveras bara via den tenant-scopade proxyn
//                    /api/kommunikation/resources/<id>/file som nedladdning).
//
// RLS (§ 21.3): list/view staff/observer i tenanten (intern arbetsyta — en
// bolagsmedlem når inte portalen). createRule refererar bara auth-fält och
// pinnar tenant + skapare (§ 21.8); rollen (admin/incubator_lead/coach)
// prövas i server-action/route. update/delete samma roller + flyttlås på
// tenant. Sektion/märkning är select och MÅSTE spegla COMM_RESOURCE_SECTIONS
// / COMM_RESOURCE_BADGES i packages/shared/src/comm-portal.ts; mime-listan
// och maxSize MÅSTE spegla COMM_RESOURCE_MIMES / COMM_RESOURCE_MAX_BYTES.
//
// GDPR § 5: verksamhetsmaterial, inga personuppgifter (UI varnar). Läsbar för
// AI-chattens query_collection under RLS + fältmaskning (så chatten kan svara
// "var hittar jag logotyperna?"); filinnehållet läses aldrig härifrån — det
// som agenterna ska följa läggs i kunskapsbasen. cascadeDelete på tenant.
// Autodate explicit (§ 28.5). Riskklass n/a. Speglas i setup-via-api.mjs och
// asserteras i verify-baseline.mjs. Oföränderlig migration.

const ANY_AUTH = '@request.auth.id != ""';
const TENANT_MATCH = '@request.auth.tenant = tenant';
const MANAGE =
  '(@request.auth.roles:each ?= "admin" || @request.auth.roles:each ?= "incubator_lead" || @request.auth.roles:each ?= "coach")';
const STAFF_OR_OBSERVER =
  '(@request.auth.roles:each ?= "admin" || @request.auth.roles:each ?= "incubator_lead" || @request.auth.roles:each ?= "coach" || @request.auth.roles:each ?= "mentor" || @request.auth.roles:each ?= "observer")';
const TENANT_MOVE_LOCK = '(@request.body.tenant:isset = false || @request.body.tenant = tenant)';

migrate(
  (app) => {
    const usersCol = app.findCollectionByNameOrId('users');
    const tenantsCol = app.findCollectionByNameOrId('tenants');

    const col = new Collection({
      id: 'comm_resources_collection',
      name: 'comm_resources',
      type: 'base',
      fields: [
        { name: 'tenant', type: 'relation', required: true, collectionId: tenantsCol.id, cascadeDelete: true, minSelect: 1, maxSelect: 1 },
        { name: 'section', type: 'select', required: true, maxSelect: 1, values: ['varumarke', 'mallar', 'kanaler', 'riktlinjer'] },
        { name: 'title', type: 'text', required: true, max: 120 },
        { name: 'description', type: 'text', required: false, max: 400 },
        { name: 'badge', type: 'select', required: false, maxSelect: 1, values: ['extern', 'intern'] },
        { name: 'link_url', type: 'text', required: false, max: 500 },
        {
          name: 'file',
          type: 'file',
          required: false,
          maxSelect: 1,
          maxSize: 52428800, // 50 MB — MÅSTE spegla COMM_RESOURCE_MAX_BYTES
          protected: true,
          // MÅSTE spegla COMM_RESOURCE_MIMES i packages/shared/src/comm-portal.ts.
          mimeTypes: [
            'application/pdf',
            'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            'application/vnd.openxmlformats-officedocument.presentationml.template',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.template',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'image/png',
            'image/jpeg',
            'image/webp',
            'image/svg+xml',
            'application/postscript',
            'application/zip',
            'text/plain',
            'text/markdown'
          ]
        },
        { name: 'filename', type: 'text', required: false, max: 200 },
        { name: 'mime', type: 'text', required: false, max: 150 },
        { name: 'size_bytes', type: 'number', required: false, min: 0 },
        { name: 'sort_order', type: 'number', required: false, min: 0 },
        { name: 'created_by', type: 'relation', required: false, collectionId: usersCol.id, cascadeDelete: false, maxSelect: 1 },
        { name: 'updated_by', type: 'relation', required: false, collectionId: usersCol.id, cascadeDelete: false, maxSelect: 1 },
        { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
        { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true }
      ],
      indexes: ['CREATE INDEX idx_comm_resources_tenant_section ON comm_resources (tenant, section)'],
      listRule: `${ANY_AUTH} && ${TENANT_MATCH} && ${STAFF_OR_OBSERVER}`,
      viewRule: `${ANY_AUTH} && ${TENANT_MATCH} && ${STAFF_OR_OBSERVER}`,
      createRule: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
      updateRule: `${ANY_AUTH} && ${TENANT_MATCH} && ${MANAGE} && ${TENANT_MOVE_LOCK}`,
      deleteRule: `${ANY_AUTH} && ${TENANT_MATCH} && ${MANAGE}`
    });
    app.save(col);
  },
  (app) => {
    try {
      app.delete(app.findCollectionByNameOrId('comm_resources'));
    } catch (e) {
      /* ignore */
    }
  }
);
