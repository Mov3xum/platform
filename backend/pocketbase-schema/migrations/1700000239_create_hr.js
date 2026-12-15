/// <reference path="../pb_data/types.d.ts" />

// CLAUDE.md § 72 — Personal: personalregister, ledighet, friskvård,
// introduktion och avslut, policyer, personaldokument, arbetsmiljö och
// medarbetarsamtal.
//
// ALLA API-regler är null på alla elva kollektionerna — även läsning. Ingen
// användartoken, inte heller en admins, kan läsa eller skriva personaldata
// via PocketBases API. Allt går genom lagret i apps/web/src/lib/hr/*.server.ts,
// som prövar åtkomsten i koden (personen själv, närmaste chef, utpekad
// HR-ansvarig) och skriver med den cachade superusern.
//
// GDPR: uppgifter om anställda, där sjukfrånvaro är en hälsouppgift (art. 9).
// Inga personnummer, diagnoser eller läkarintyg lagras. Kollektionerna är
// denylistade för AI (lib/ai/redaction.ts). Art. 17: cascade på tenant och
// på personen. DPIA: docs/privacy/dpia-hr.md.
// Speglas i setup-via-api.mjs och asserteras i verify-baseline.mjs.
// Oföränderlig migration.

migrate(
  (app) => {
    const tenantsCol = app.findCollectionByNameOrId('tenants');
    const usersCol = app.findCollectionByNameOrId('users');

    const created = { name: 'created', type: 'autodate', onCreate: true, onUpdate: false };
    const updated = { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true };
    const tenant = {
      name: 'tenant',
      type: 'relation',
      required: true,
      collectionId: tenantsCol.id,
      cascadeDelete: true,
      minSelect: 1,
      maxSelect: 1
    };
    // Personen posten gäller — raderas kontot försvinner posten.
    const person = (name) => ({
      name,
      type: 'relation',
      required: true,
      collectionId: usersCol.id,
      cascadeDelete: true,
      minSelect: 1,
      maxSelect: 1
    });
    // Kollega som handlagt något — kontot kan raderas utan att posten följer med.
    const user = (name, max) => ({
      name,
      type: 'relation',
      required: false,
      collectionId: usersCol.id,
      cascadeDelete: false,
      minSelect: 0,
      maxSelect: max || 1
    });
    const text = (name, max, required) => ({ name, type: 'text', required: !!required, max });
    const number = (name) => ({ name, type: 'number', required: false });
    const date = (name, required) => ({ name, type: 'date', required: !!required });
    const bool = (name) => ({ name, type: 'bool', required: false });
    const json = (name, maxSize) => ({ name, type: 'json', required: false, maxSize });
    const select = (name, values) => ({ name, type: 'select', required: true, maxSelect: 1, values });
    const file = (name, maxSize, mimeTypes) => ({
      name,
      type: 'file',
      required: false,
      protected: true,
      maxSelect: 1,
      maxSize,
      mimeTypes,
      thumbs: []
    });
    const locked = { listRule: null, viewRule: null, createRule: null, updateRule: null, deleteRule: null };
    const IMAGES_PDF = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

    const save = (def) => {
      const collection = new Collection(Object.assign({ type: 'base' }, def, locked));
      app.save(collection);
      return app.findCollectionByNameOrId(def.name);
    };

    // 1. Inställningar per tenant: HR-ansvariga, semesterår, friskvårdsbelopp.
    save({
      id: 'hr_settings_collection',
      name: 'hr_settings',
      fields: [
        created,
        updated,
        tenant,
        user('hr_managers', 10),
        number('vacation_days_default'),
        number('vacation_year_start_month'),
        number('wellness_amount_sek'),
        text('wellness_info', 2000),
        text('payroll_system', 120),
        user('updated_by')
      ],
      indexes: ['CREATE UNIQUE INDEX idx_hr_settings_tenant ON hr_settings (tenant)']
    });

    // 2. Personalregistret: en rad per anställd.
    save({
      id: 'employee_records_collection',
      name: 'employee_records',
      fields: [
        created,
        updated,
        tenant,
        person('user'),
        // MÅSTE spegla EMPLOYMENT_TYPES i packages/shared/src/hr.ts.
        select('employment_type', ['tillsvidare', 'provanstallning', 'visstid', 'timanstalld', 'konsult']),
        date('start_date'),
        date('end_date'),
        number('employment_pct'),
        user('manager'),
        number('vacation_days_per_year'),
        // { "<semesterårets startår>": { entitled?, saved? } }
        json('vacation_years', 20000),
        user('created_by')
      ],
      indexes: [
        'CREATE UNIQUE INDEX idx_employee_records_user ON employee_records (user)',
        'CREATE INDEX idx_employee_records_tenant ON employee_records (tenant)',
        'CREATE INDEX idx_employee_records_manager ON employee_records (manager)'
      ]
    });

    // 3. Ledighet och frånvaro. `kind = sjuk` är en hälsouppgift (art. 9).
    save({
      id: 'absence_requests_collection',
      name: 'absence_requests',
      fields: [
        created,
        updated,
        tenant,
        person('user'),
        // MÅSTE spegla ABSENCE_KINDS / ABSENCE_STATUSES.
        select('kind', ['semester', 'sjuk', 'vab', 'foraldraledig', 'tjanstledig', 'annan']),
        date('start_date', true),
        date('end_date'),
        number('days'),
        bool('half_day'),
        select('status', ['pending', 'approved', 'declined', 'cancelled']),
        text('note', 500),
        user('decided_by'),
        date('decided_at'),
        text('decision_note', 500)
      ],
      indexes: [
        'CREATE INDEX idx_absence_requests_user ON absence_requests (tenant, user)',
        'CREATE INDEX idx_absence_requests_start ON absence_requests (tenant, start_date)',
        'CREATE INDEX idx_absence_requests_status ON absence_requests (tenant, status)'
      ]
    });

    // 4. Friskvård: kvitto + begärt belopp per kalenderår.
    save({
      id: 'wellness_claims_collection',
      name: 'wellness_claims',
      fields: [
        created,
        updated,
        tenant,
        person('user'),
        number('year'),
        number('amount_sek'),
        date('receipt_date', true),
        text('description', 200),
        file('receipt', 10485760, IMAGES_PDF),
        // MÅSTE spegla WELLNESS_STATUSES.
        select('status', ['pending', 'approved', 'declined', 'cancelled']),
        user('decided_by'),
        date('decided_at'),
        text('decision_note', 500)
      ],
      indexes: [
        'CREATE INDEX idx_wellness_claims_user ON wellness_claims (tenant, user, year)',
        'CREATE INDEX idx_wellness_claims_status ON wellness_claims (tenant, status)'
      ]
    });

    // 5. Policyer som personalen läser och bekräftar.
    const policies = save({
      id: 'hr_policies_collection',
      name: 'hr_policies',
      fields: [
        created,
        updated,
        tenant,
        text('title', 160, true),
        text('summary', 400),
        text('body', 20000),
        text('link_url', 500),
        number('version'),
        bool('requires_ack'),
        bool('active'),
        number('sort_order'),
        user('created_by'),
        user('updated_by')
      ],
      indexes: ['CREATE INDEX idx_hr_policies_tenant ON hr_policies (tenant)']
    });

    // 6. Bekräftelser: vem som bekräftat vilken version och när.
    save({
      id: 'hr_policy_acks_collection',
      name: 'hr_policy_acks',
      fields: [
        created,
        updated,
        tenant,
        {
          name: 'policy',
          type: 'relation',
          required: true,
          collectionId: policies.id,
          cascadeDelete: true,
          minSelect: 1,
          maxSelect: 1
        },
        person('user'),
        number('version'),
        date('acked_at', true)
      ],
      indexes: [
        'CREATE UNIQUE INDEX idx_hr_policy_acks_unique ON hr_policy_acks (policy, user, version)',
        'CREATE INDEX idx_hr_policy_acks_user ON hr_policy_acks (tenant, user)'
      ]
    });

    // 7. Checklistmallar för introduktion och avslut.
    const checklists = save({
      id: 'hr_checklists_collection',
      name: 'hr_checklists',
      fields: [
        created,
        updated,
        tenant,
        // MÅSTE spegla HR_CHECKLIST_KINDS i packages/shared/src/hr-flows.ts.
        select('kind', ['onboarding', 'offboarding']),
        text('title', 160, true),
        text('description', 500),
        json('items', 100000),
        bool('active'),
        user('created_by')
      ],
      indexes: ['CREATE INDEX idx_hr_checklists_tenant ON hr_checklists (tenant, kind)']
    });

    // 8. En checklista som körs för en person.
    save({
      id: 'hr_checklist_runs_collection',
      name: 'hr_checklist_runs',
      fields: [
        created,
        updated,
        tenant,
        person('user'),
        {
          name: 'template',
          type: 'relation',
          required: false,
          collectionId: checklists.id,
          cascadeDelete: false,
          minSelect: 0,
          maxSelect: 1
        },
        select('kind', ['onboarding', 'offboarding']),
        text('title', 160, true),
        json('items', 150000),
        date('anchor_date'),
        select('status', ['active', 'completed']),
        user('started_by'),
        date('completed_at')
      ],
      indexes: ['CREATE INDEX idx_hr_checklist_runs_user ON hr_checklist_runs (tenant, user)']
    });

    // 9. Personaldokument med signering (samma bevismodell som avtal, § 19).
    save({
      id: 'hr_documents_collection',
      name: 'hr_documents',
      fields: [
        created,
        updated,
        tenant,
        person('user'),
        text('title', 200, true),
        // MÅSTE spegla HR_DOCUMENT_KINDS.
        select('kind', ['anstallningsavtal', 'tillagg', 'intyg', 'policy', 'ovrigt']),
        file('file', 26214400, [
          'application/pdf',
          'image/jpeg',
          'image/png',
          'image/webp',
          'application/msword',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        ]),
        text('filename', 300),
        number('size_bytes'),
        text('document_hash', 80),
        bool('requires_employee_signature'),
        bool('requires_employer_signature'),
        // { name, user, at, ip_hash, hash, intent }
        json('employee_signature', 5000),
        json('employer_signature', 5000),
        user('uploaded_by')
      ],
      indexes: ['CREATE INDEX idx_hr_documents_user ON hr_documents (tenant, user)']
    });

    // 10. Arbetsmiljö: tillbud, olyckor, risker och förbättringsförslag.
    save({
      id: 'work_env_reports_collection',
      name: 'work_env_reports',
      fields: [
        created,
        updated,
        tenant,
        user('reporter'),
        bool('anonymous'),
        // MÅSTE spegla WORK_ENV_KINDS / _SEVERITIES / _STATUSES.
        select('kind', ['tillbud', 'olycka', 'risk', 'forbattring']),
        select('severity', ['lag', 'medel', 'hog']),
        date('occurred_on', true),
        text('location', 200),
        text('title', 160, true),
        text('description', 4000),
        text('immediate_action', 2000),
        select('status', ['reported', 'investigating', 'action', 'closed']),
        text('investigation', 4000),
        text('actions', 4000),
        user('responsible'),
        date('due_date'),
        bool('authority_reported'),
        text('authority_note', 500),
        user('handled_by'),
        date('closed_at'),
        user('closed_by')
      ],
      indexes: [
        'CREATE INDEX idx_work_env_reports_tenant ON work_env_reports (tenant, status)',
        'CREATE INDEX idx_work_env_reports_reporter ON work_env_reports (reporter)'
      ]
    });

    // 11. Medarbetarsamtal: bara medarbetaren och chefen läser innehållet.
    save({
      id: 'hr_reviews_collection',
      name: 'hr_reviews',
      fields: [
        created,
        updated,
        tenant,
        person('user'),
        user('manager'),
        text('title', 160, true),
        date('scheduled_on'),
        // MÅSTE spegla HR_REVIEW_STATUSES.
        select('status', ['planned', 'held', 'completed']),
        json('questions', 40000),
        json('employee_answers', 80000),
        bool('employee_shared'),
        text('manager_notes', 8000),
        text('summary', 8000),
        text('agreements', 4000),
        date('held_at'),
        date('employee_confirmed_at'),
        user('created_by')
      ],
      indexes: [
        'CREATE INDEX idx_hr_reviews_user ON hr_reviews (tenant, user)',
        'CREATE INDEX idx_hr_reviews_manager ON hr_reviews (tenant, manager)'
      ]
    });
  },
  (app) => {
    const names = [
      'hr_reviews',
      'work_env_reports',
      'hr_documents',
      'hr_checklist_runs',
      'hr_checklists',
      'hr_policy_acks',
      'hr_policies',
      'wellness_claims',
      'absence_requests',
      'employee_records',
      'hr_settings'
    ];
    for (const name of names) {
      try {
        app.delete(app.findCollectionByNameOrId(name));
      } catch (e) {
        /* ignore */
      }
    }
  }
);
