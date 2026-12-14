/// <reference path="../pb_data/types.d.ts" />

// CLAUDE.md § 71 — maskning av anbud och andra upphandlingshandlingar.
//
// Ett ärende per handling: originalet (PDF, skyddad fil), maskningarna
// (rektanglar per sida med lagrum), de mellanlagrade sidbilderna medan den
// maskade filen skapas, och den färdiga maskade filen med kontrollrapport.
//
// ALLA skrivregler är null — bara servern skriver (superuser efter roll- och
// åtkomstkontroll i lib/redaction/store.server.ts). Ingen användartoken kan
// byta ut originalet, en mellanlagrad sida eller den maskade filen via API:t;
// kedjan från uppladdat original till maskad fil går därför inte att påverka
// utanför appen (samma modell som diariet, § 60).
//
// Läsning (§ 21.3): ledningen, den som lade upp handlingen och de kollegor
// som uttryckligen fått åtkomst (`shared_with`). Anbud omfattas av sekretess
// och ska inte synas för hela personalen — snävare än övriga
// upphandlingskollektioner (staff/observer).
//
// GDPR § 5 / § 9.3: originalen är tredjepartsmaterial med affärshemligheter
// och ev. personuppgifter. Ingen text extraheras, ingenting skickas till AI
// och kollektionen är denylistad för query_collection (lib/ai/redaction.ts).
// Art. 17: cascade på tenant och upphandling; automatisk gallring ett år efter
// senaste ändring (`keep` undantar). Autodate explicit (§ 28.5).
// Speglas i setup-via-api.mjs och asserteras i verify-baseline.mjs.
// Oföränderlig migration.

const ANY_AUTH = '@request.auth.id != ""';
const TENANT_MATCH = '@request.auth.tenant = tenant';
const LEAD = '(@request.auth.roles:each ?= "admin" || @request.auth.roles:each ?= "incubator_lead")';
const READ = `${ANY_AUTH} && ${TENANT_MATCH} && (${LEAD} || @request.auth.id = created_by || shared_with:each ?= @request.auth.id)`;

migrate(
  (app) => {
    const tenantsCol = app.findCollectionByNameOrId('tenants');
    const usersCol = app.findCollectionByNameOrId('users');
    const procurementsCol = app.findCollectionByNameOrId('procurements');

    const user = (name) => ({
      name,
      type: 'relation',
      required: false,
      collectionId: usersCol.id,
      cascadeDelete: false,
      minSelect: 0,
      maxSelect: 1
    });

    const collection = new Collection({
      id: 'procurement_redactions_collection',
      name: 'procurement_redactions',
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
          // Valfri: en handling kan maskas fristående (Upphandlingar →
          // Maskning) utan att upphandlingen finns upplagd i plattformen.
          name: 'procurement',
          type: 'relation',
          required: false,
          collectionId: procurementsCol.id,
          cascadeDelete: true,
          minSelect: 0,
          maxSelect: 1
        },
        { name: 'title', type: 'text', required: true, min: 1, max: 200 },
        // Anbudsgivaren (FÖRETAGSNAMN) — valfri etikett för listan.
        { name: 'supplier', type: 'text', required: false, max: 200 },
        // MÅSTE spegla REDACTION_STATUSES i packages/shared/src/tender-redaction.ts.
        { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['draft', 'processing', 'done'] },
        {
          name: 'original',
          type: 'file',
          required: true,
          protected: true,
          maxSelect: 1,
          maxSize: 31457280, // 30 MB (REDACTION_MAX_ORIGINAL_BYTES)
          mimeTypes: ['application/pdf'],
          thumbs: []
        },
        { name: 'original_name', type: 'text', required: false, max: 300 },
        { name: 'original_size', type: 'number', required: false, min: 0 },
        { name: 'original_sha256', type: 'text', required: false, max: 80 },
        { name: 'page_count', type: 'number', required: true, min: 1, max: 400, onlyInt: true },
        // RedactionMask[] — rektanglar per sida som andelar av sidan.
        { name: 'masks', type: 'json', required: false, maxSize: 1500000 },
        // Pågående export: nyckel som varje uppladdad sida måste bära.
        { name: 'export_rev', type: 'text', required: false, max: 40 },
        { name: 'export_dpi', type: 'number', required: false, min: 0, max: 600, onlyInt: true },
        // Mellanlagrade, redan övermålade sidbilder (en fil per sida).
        {
          name: 'parts',
          type: 'file',
          required: false,
          protected: true,
          maxSelect: 400,
          maxSize: 41943040, // 40 MB per sida
          mimeTypes: [],
          thumbs: []
        },
        {
          name: 'output',
          type: 'file',
          required: false,
          protected: true,
          maxSelect: 1,
          maxSize: 262144000, // 250 MB (REDACTION_MAX_OUTPUT_BYTES)
          mimeTypes: ['application/pdf'],
          thumbs: []
        },
        { name: 'output_name', type: 'text', required: false, max: 300 },
        { name: 'output_size', type: 'number', required: false, min: 0 },
        { name: 'output_sha256', type: 'text', required: false, max: 80 },
        // Maskningarna som den färdiga filen byggdes med (fryst kopia).
        { name: 'output_masks', type: 'json', required: false, maxSize: 1500000 },
        // RedactionReport — kontrollen av den färdiga filen.
        { name: 'report', type: 'json', required: false, maxSize: 20000 },
        { name: 'finalized_at', type: 'date', required: false },
        user('finalized_by'),
        user('created_by'),
        // Gallring: ärendet tas bort automatiskt ett år efter senaste ändring
        // om det inte markerats `keep` (retention_tick + lagret).
        { name: 'keep', type: 'bool', required: false },
        // Utlämnanden som loggats i diariet (§ 60) från ärendet.
        { name: 'disclosed_at', type: 'date', required: false },
        { name: 'disclosure_count', type: 'number', required: false, min: 0, onlyInt: true },
        {
          name: 'shared_with',
          type: 'relation',
          required: false,
          collectionId: usersCol.id,
          cascadeDelete: false,
          minSelect: 0,
          maxSelect: 20
        }
      ],
      indexes: [
        'CREATE INDEX idx_procurement_redactions_tenant ON procurement_redactions (tenant)',
        'CREATE INDEX idx_procurement_redactions_procurement ON procurement_redactions (procurement)'
      ],
      listRule: READ,
      viewRule: READ,
      createRule: null,
      updateRule: null,
      deleteRule: null
    });

    return app.save(collection);
  },
  (app) => {
    try {
      app.delete(app.findCollectionByNameOrId('procurement_redactions'));
    } catch (e) {
      /* ignore */
    }
  }
);
