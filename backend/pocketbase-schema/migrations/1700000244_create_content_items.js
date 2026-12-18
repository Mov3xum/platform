/// <reference path="../pb_data/types.d.ts" />

// CLAUDE.md § 74 — Nyhetsbrevsinkorgen: underlag till nyhetsbrevet. En rad är
// ett tips (från en kollega, ett bolag eller den publika tipssidan) eller en
// post kommunikatören plockat ur plattformens förslag (kommande event,
// bolagsnytt). Flödet new → picked → used (sätts av kampanjmotorn när numret
// skickats) · dismissed. `campaign` pekar på numret (email_campaigns, § 55).
//
// RLS: list/view staff/observer; create pinnad (tenant + created_by, § 21.8 —
// en bolagsmedlem kan tipsa från Mitt bolag, det publika formuläret skrivs av
// servern); update/delete Movexum-personal med flyttlås på tenant.
// `submitter_email` fältmaskas för AI (substring `email`, § 9.3).

const ANY_AUTH = '@request.auth.id != ""';
const TENANT_MATCH = '@request.auth.tenant = tenant';
const STAFF_OR_OBSERVER =
  '(@request.auth.roles:each ?= "admin" || @request.auth.roles:each ?= "incubator_lead" || @request.auth.roles:each ?= "coach" || @request.auth.roles:each ?= "mentor" || @request.auth.roles:each ?= "observer")';
const STAFF =
  '(@request.auth.roles:each ?= "admin" || @request.auth.roles:each ?= "incubator_lead" || @request.auth.roles:each ?= "coach" || @request.auth.roles:each ?= "mentor")';
// Ordagrann spegel av TENANT_MOVE_LOCK i scripts/security-rules.mjs.
const TENANT_MOVE_LOCK = '(@request.body.tenant:isset = false || @request.body.tenant = tenant)';

migrate(
  (app) => {
    const tenantsCol = app.findCollectionByNameOrId('tenants');
    const usersCol = app.findCollectionByNameOrId('users');
    const startupsCol = app.findCollectionByNameOrId('startups');
    const campaignsCol = app.findCollectionByNameOrId('email_campaigns');

    const collection = new Collection({
      id: 'content_items_collection',
      name: 'content_items',
      type: 'base',
      fields: [
        { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
        { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
        { name: 'tenant', type: 'relation', required: true, collectionId: tenantsCol.id, cascadeDelete: true, minSelect: 1, maxSelect: 1 },
        // Select-värdena MÅSTE spegla CONTENT_ITEM_* i packages/shared/src/content-items.ts.
        { name: 'kind', type: 'select', required: true, maxSelect: 1, values: ['tips', 'watch', 'event', 'bolagsnytt', 'manual'] },
        { name: 'source', type: 'select', required: true, maxSelect: 1, values: ['staff', 'startup', 'public', 'platform'] },
        { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['new', 'picked', 'used', 'dismissed'] },
        { name: 'title', type: 'text', required: true, min: 1, max: 160 },
        { name: 'text', type: 'text', required: false, max: 3000 },
        { name: 'url', type: 'url', required: false },
        // Spår till förslaget posten kom ur (`event:<id>`, `activity:<id>`, `watch:<id>`).
        { name: 'source_ref', type: 'text', required: false, max: 120 },
        { name: 'startup', type: 'relation', required: false, collectionId: startupsCol.id, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
        { name: 'submitted_by', type: 'relation', required: false, collectionId: usersCol.id, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
        // Frivilligt på den publika tipssidan — för återkoppling. E-posten maskas för AI.
        { name: 'submitter_name', type: 'text', required: false, max: 120 },
        { name: 'submitter_email', type: 'email', required: false },
        { name: 'campaign', type: 'relation', required: false, collectionId: campaignsCol.id, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
        { name: 'picked_at', type: 'date', required: false },
        { name: 'used_at', type: 'date', required: false },
        { name: 'created_by', type: 'relation', required: false, collectionId: usersCol.id, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
      ],
      indexes: [
        'CREATE INDEX idx_content_items_tenant_status ON content_items (tenant, status)',
        'CREATE INDEX idx_content_items_campaign ON content_items (campaign)'
      ],
      listRule: `${ANY_AUTH} && ${TENANT_MATCH} && ${STAFF_OR_OBSERVER}`,
      viewRule: `${ANY_AUTH} && ${TENANT_MATCH} && ${STAFF_OR_OBSERVER}`,
      createRule: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
      updateRule: `(${ANY_AUTH} && ${TENANT_MATCH} && ${STAFF}) && ${TENANT_MOVE_LOCK}`,
      deleteRule: `${ANY_AUTH} && ${TENANT_MATCH} && ${STAFF}`
    });
    return app.save(collection);
  },
  (app) => {
    try {
      app.delete(app.findCollectionByNameOrId('content_items'));
    } catch (e) {
      /* ignore */
    }
  }
);
