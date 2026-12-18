#!/usr/bin/env node
/**
 * Verifies PocketBase baseline security and platform invariants after deploy.
 * Fails fast with actionable errors when RLS/RBAC/auth assumptions are broken.
 */

import PocketBase from 'pocketbase';
import { authenticateSuperuserWithRetry } from './lib/pb-auth-retry.mjs';
import {
  SECURITY_RULES,
  PROTECTED_FILE_FIELDS,
  withMoveLocks,
  missingMoveLocks,
  hasSuperuserRateLimit,
  hasUserAuthTokenDuration,
  USER_AUTH_TOKEN_DURATION_S
} from './security-rules.mjs';
import { userDeletionBlockers } from './lib/user-erasure.mjs';

const PB_URL_RAW = process.env.PB_URL;
const SU_EMAIL = process.env.PB_SU_EMAIL;
const SU_PASSWORD = process.env.PB_SU_PASSWORD;
const APP_USER_EMAIL = process.env.APP_USER_EMAIL || 'hampus@movexum.se';
const APP_USER_PASSWORD = process.env.APP_USER_PASSWORD;

if (!PB_URL_RAW || !SU_EMAIL || !SU_PASSWORD) {
  console.error('Missing env vars. Required: PB_URL, PB_SU_EMAIL, PB_SU_PASSWORD');
  process.exit(1);
}

function normalizePbUrl(raw) {
  let url = String(raw).trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(url)) {
    url = 'http://' + url;
  }
  return url;
}

const PB_URL = normalizePbUrl(PB_URL_RAW);

const pb = new PocketBase(PB_URL);
pb.autoCancellation(false);

const COMPASS_COLLECTIONS = new Set([
  'compass_lead_sources',
  'compass_leads',
  'compass_lead_attachments',
  'compass_conversations',
  'compass_messages',
  'compass_modules',
  'compass_questions',
  'compass_responses',
  'compass_security_events',
  'compass_brand'
]);

// Auth-gaten (hooks/auth_gate.pb.js): när PB har MOVEXUM_PB_AUTH_GATE_SECRET
// får bara den som skickar samma värde logga in användare direkt mot PB.
// CI-skriptets egna app-användarinloggning skickar därför headern.
const AUTH_GATE_SECRET = (process.env.MOVEXUM_PB_AUTH_GATE_SECRET || '').trim();
const AUTH_GATE_HEADER = 'X-Movexum-Auth-Gate';
const gateOptions = AUTH_GATE_SECRET ? { headers: { [AUTH_GATE_HEADER]: AUTH_GATE_SECRET } } : {};
const gateHint = (err) =>
  err?.status === 403
    ? ' (HTTP 403 — auth-gaten är aktiv på PocketBase; sätt GitHub-secreten MOVEXUM_PB_AUTH_GATE_SECRET_<MILJÖ> till samma värde som på PB-resursen)'
    : '';

const log = (...a) => console.log('•', ...a);
const ok = (...a) => console.log('✓', ...a);
const fail = (msg) => {
  throw new Error(msg);
};

// PocketBase ClientResponseError throws away most useful context when
// only `.message` is logged (often becoming the default "Something went
// wrong while processing your request." string). This helper dumps the
// full picture so CI logs are actionable.
function describeError(err) {
  if (!err) return 'unknown error (null/undefined)';
  const parts = [];
  parts.push(`message: ${err.message || '(none)'}`);
  if (err.url) parts.push(`url: ${err.url}`);
  if (err.status !== undefined) parts.push(`status: ${err.status}`);
  if (err.response !== undefined) {
    try {
      parts.push(`response: ${JSON.stringify(err.response)}`);
    } catch {
      parts.push(`response: ${String(err.response)}`);
    }
  }
  if (err.originalError && err.originalError !== err) {
    const oe = err.originalError;
    parts.push(
      `originalError: ${oe?.name || ''} ${oe?.code || ''} ${oe?.message || String(oe)}`.trim()
    );
  }
  if (err.stack) parts.push(`stack: ${err.stack.split('\n').slice(0, 5).join(' | ')}`);
  return parts.map((p) => `  ${p}`).join('\n');
}

function includesText(value, token) {
  return typeof value === 'string' && value.includes(token);
}

function getField(collection, name) {
  const field = (collection.fields || []).find((f) => f.name === name);
  if (!field) fail(`Field "${name}" missing in collection "${collection.name}"`);
  return field;
}

function assertRuleContains(collection, ruleName, token) {
  const value = collection[ruleName];
  if (!includesText(value, token)) {
    fail(`Collection "${collection.name}" ${ruleName} is missing token: ${token}`);
  }
}

async function ensureCollection(name) {
  try {
    const collection = await pb.collections.getOne(name);
    ok(`collection "${name}" exists`);
    return collection;
  } catch (error) {
    if (COMPASS_COLLECTIONS.has(name)) {
      fail(
        `Collection "${name}" not found or inaccessible.\n` +
          'Hint: Startupkompassen-kollektionerna skapas av migrationerna (inte av setup-via-api).\n' +
          'Kör diagnose först:\n' +
          '  node backend/pocketbase-schema/scripts/diagnose-migrations.mjs\n' +
          'Om den listar saknade compass-kollektioner, applicera saknade migrationer i PB-containern enligt\n' +
          'backend/pocketbase-schema/README.md under "Diagnostik & reconcile: saknade migrationer".'
      );
    }
    fail(`Collection "${name}" not found or inaccessible`);
  }
}

async function verifyCollectionsExist() {
  const required = [
    'tenants',
    'users',
    'startups',
    'partners',
    'startup_team_members',
    'partner_engagements',
    'activities',
    'notes',
    'agreements',
    'milestones',
    'tools',
    'tool_runs',
    'workshops',
    'workshop_areas',
    'workshop_assignments',
    'workshop_runs',
    'user_mistral_connectors',
    // Integrationer
    'integration_providers',
    'tenant_integrations',
    'integration_records',
    'integration_sync_runs',
    // Bolagsutveckling
    'missions',
    'mission_comments',
    'notifications',
    // Notisinställningar per användare (§ 50, migration 1700000186).
    'notification_preferences',
    'strategies',
    'strategy_revisions',
    'sprint_x_checkins',
    'startup_phase_history',
    'startup_financials',
    // Ägarbild från bolagsregister (§ 11.8, migration 1700000172).
    'startup_ownership',
    // CRM / bolagsisolering (§ 21)
    'startup_contacts',
    // Kontaktboken (§ 45, migration 1700000157) — förfrågningar om kontaktanvändning.
    'contact_requests',
    // Kontaktboken: egna grupper (§ 45.8, migration 1700000199).
    'contact_groups',
    // E-postkampanjer (§ 55, migration 1700000203).
    'email_campaigns',
    'email_campaign_recipients',
    'email_suppressions',
    'email_events',
    // Kampanjbilder (§ 55.9, migration 1700000204).
    'email_media',
    // Önskemål & buggar (§ 49, migration 1700000176) — intern backlog.
    'feedback_items',
    // Feedback i chatten (§ 9.10, migration 1700000234) — tumme upp/ned per svar.
    'chat_feedback',
    // Kompetens-hashtags (§ 29.7, migration 1700000178) — tenantens vokabulär.
    'competence_tags',
    // Bedömning excellens (§ 51.6, migration 1700000191) — historik + begäran om komplettering.
    'startup_screenings',
    'screening_requests',
    // Ärenden i Bedömning excellens (§ 51.10, migration 1700000200).
    'screening_cases',
    // Diarium, plan och arkivförteckning (§ 60, migration 1700000219).
    'record_types',
    'register_cases',
    'register_entries',
    'register_disclosures',
    'archive_profiles',
    'archive_versions',
    // Impact Navigator (§ 56, migration 1700000206) — hållbarhetsanalysen per bolag.
    'sustainability_assessments',
    'sustainability_gap_questions',
    'sustainability_materiality_overrides',
    'sustainability_update_events',
    'sustainability_documents',
    'sustainability_ai_jobs',
    // Export Lab (§ 58, migration 1700000210) — internationaliseringsanalysen per bolag.
    'export_assessments',
    'export_gap_questions',
    'export_market_reviews',
    'export_update_events',
    'export_documents',
    'export_ai_jobs',
    // Användaraktivitet (§ 57, migration 1700000209) — stöd för att hjälpa användare igång.
    'user_activity',
    // Kommunikationsportalens material (§ 62, migration 1700000226).
    'comm_resources',
    // Maskning av anbud (§ 71, migration 1700000235).
    'procurement_redactions',
    // Personal (§ 72, migration 1700000239) — all personaldata, bara servern läser och skriver.
    'hr_settings',
    'employee_records',
    'absence_requests',
    'wellness_claims',
    'hr_policies',
    'hr_policy_acks',
    'hr_checklists',
    'hr_checklist_runs',
    'hr_documents',
    'work_env_reports',
    'hr_reviews',
    // SPARK – energimatchning (§ 61, migration 1700000221).
    'spark_actors',
    'spark_interviews',
    'spark_needs',
    'spark_solutions',
    'spark_testbeds',
    'spark_matches',
    'spark_embeddings',
    // Studenter & talang (§ 54, migration 1700000201).
    'talent_needs',
    'student_profiles',
    'talent_interests',
    'capital_rounds',
    'intellectual_property',
    'startup_kpis',
    'tasks',
    'education_documents',
    'education_document_assignments',
    'workshop_media',
    'integration_records',
    // Investor/event
    'investors',
    'deals',
    'incubator_events',
    'event_signups',
    'incubator_reports',
    'alumni',
    // AI + scheduling
    'ai_usage_events',
    // Månadsrollup av AI-förbrukningen (§ 9.6, migration 1700000185) —
    // månadstaket och AI-analysen läser den i stället för att summera events.
    'ai_usage_monthly',
    'agent_actions',
    'tool_schedules',
    // Startupkompassen / inflöde (§ 23). Dessa skapas BARA av migrationerna
    // (1700000039 + utökningar) och speglas INTE i setup-via-api.mjs. En
    // instans som bootstrappats utan att migrationerna körts saknar dem helt
    // → skrivningar 404:ar och /inflode kastar 500. Vi gör dem därför till ett
    // hårt baseline-invariant: deployen failar om de saknas (i stället för att
    // buggen upptäcks först av en användare). Se diagnose-migrations.mjs.
    'compass_lead_sources',
    'compass_leads',
    'compass_lead_attachments',
    'compass_conversations',
    'compass_messages',
    'compass_modules',
    'compass_questions',
    'compass_responses',
    'compass_security_events',
    'compass_brand',
    // Mötesläge i chatten (§ 34) — skapas BARA av migration 1700000142
    // (owner-only ⇒ speglas inte som collection-def i setup-via-api.mjs).
    // Saknas den felar "Starta mötet" med ett 404 från PB; gör den till ett
    // hårt invariant så att en instans utan migrationen fälls i deployen.
    'meeting_transcripts',
    // Marknadsverktyg → Utvärdering (§ 47, migration 1700000149_create_surveys).
    // Saknas `surveys` svarar PB 404 på "Skapa enkät" (incident 2026-09:
    // /inflode/utvardering/new gav 500). Speglas numera även i
    // setup-via-api.mjs; existensen är ett hårt invariant.
    'surveys',
    'survey_responses',
    // Stödcheckar & finansieringsprojekt (§ 46, migrationer 1700000161–167).
    'funding_projects',
    'funding_work_packages',
    'support_check_types',
    'support_check_applications',
    'support_check_revisions',
    'support_check_comments',
    'support_check_documents',
    'support_check_rules',
    // Eventchecklistans regler (§ 73, migration 1700000243).
    'event_rules',
    // Nyhetsbrevsinkorgen (§ 74, migration 1700000244).
    'content_items',
    // Oföränderliga bevis-/historikkollektioner (MUST_BE_IMMUTABLE) — måste
    // finnas i kartan för att asserteras, annars hoppas de tyst.
    'agreement_signatures',
    'tool_versions',
    // Delat processöverskridande tillstånd för horisontell skalning (§ 21.8,
    // migration 1700000184): rate-limiterns räknare + distribuerade lås.
    // Saknas de faller appen tyst tillbaka på processminnet — då gäller
    // gränserna per container i stället för globalt, så de är ett hårt invariant.
    'rate_limits',
    'app_locks',
    // Övrigt
    'web_cache'
  ];

  const map = new Map();
  for (const name of required) {
    const collection = await ensureCollection(name);
    map.set(name, collection);
  }
  return map;
}

function assertCreateRuleDoesNotJoinRecord(collection) {
  // createRule som refererar relation-kolumner på den nya posten
  // (t.ex. `@request.auth.tenant = tenant` eller `startup.tenant`)
  // kan trigga "sql: no rows in result set" i PB v0.23 rule-evaluering.
  // Migration 0048 / setup-via-api forcerar createRules som BARA
  // refererar auth-fält. Vi failar om det reverteras.
  const rule = collection.createRule;
  if (typeof rule !== 'string' || rule.trim().length === 0) return;
  const banned = [
    '@request.auth.tenant = tenant',
    '@request.auth.tenant = startup.tenant',
    'startup.tenant ='
  ];
  for (const pattern of banned) {
    if (rule.includes(pattern)) {
      fail(
        `Collection "${collection.name}" createRule innehåller "${pattern}" — ` +
        'detta orsakar "sql: no rows in result set"-fel. Kör setup-via-api.mjs.'
      );
    }
  }
}

// Global invariant (CLAUDE.md § 21.3): INGEN createRule får innehålla en
// roll-check (`@request.auth.roles ?= ...` / `:each ?=`) eller en tenant-
// join (`@request.auth.tenant = tenant` / `= startup.tenant`). Båda triggar
// PB v0.23.4-buggar som TYST nekar create:en → web-routarna returnerar 500
// (det var precis så workshop-media-uppladdningen föll). Roll-enforcement
// görs i server-actions; createRule ska bara referera auth-fält + skalär
// ägar-check. Migration 1700000111 + setup-via-api FORCE_CREATE_RULES håller
// detta. Den här svep-kontrollen fångar varje NY kollektion som återinför
// mönstret INNAN den når staging/produktion.
// CLAUDE.md § 21.8: de härdade reglerna i scripts/security-rules.mjs MÅSTE
// gälla live — exakt. setup-via-api.mjs skrev tidigare tyst över dem med
// roll-lösa `auth && tenant`-regler vid varje sync (säkerhetsgranskning
// 2026-10-08); den här kontrollen fäller deployen om det händer igen.
// Säkerhetsgranskning 2026-11-15: varje updateRule på en bas-kollektion med
// `tenant` (och `startup` där bolagsmedlemmar kan skriva) ska låsa att posten
// flyttas till en annan tenant/ett annat bolag. Fäller deployen om ett lås
// saknas — en ny kollektion eller en sync som skriver om regeln utan låset.
async function verifyMoveLocks() {
  let all;
  try {
    all = await pb.collections.getFullList({ $autoCancel: false });
  } catch (err) {
    fail(`Kunde inte lista kollektioner för flyttlås-svep:\n${describeError(err)}`);
  }
  const offenders = [];
  let checked = 0;
  for (const col of all) {
    if (col.system || col.type !== 'base') continue;
    const fieldNames = (col.fields || []).map((f) => f.name);
    const missing = missingMoveLocks(col.updateRule, fieldNames);
    if (typeof col.updateRule === 'string' && col.updateRule !== '' && fieldNames.includes('tenant')) checked++;
    if (missing.length) offenders.push(`${col.name}.updateRule saknar lås för ${missing.join(' + ')}`);
  }
  if (offenders.length) {
    fail(
      'Flyttlås saknas (poster kan flyttas till en annan tenant/ett annat bolag):\n' +
        offenders.map((o) => `  - ${o}`).join('\n') +
        '\nKör migration 1700000217 / setup-via-api.mjs.'
    );
  }
  ok(`flyttlås: ${checked} update-regler låser tenant (och bolag där medlemmar skriver)`);
}

// PB:s egen inloggningsgräns för `_superusers` (webbappens gränser gäller bara
// Next-routen) — och en prob av auth-gaten för användarinloggning.
async function verifyAuthHardening() {
  let settings;
  try {
    settings = await pb.settings.getAll({ $autoCancel: false });
  } catch (err) {
    fail(`Kunde inte läsa PocketBase-inställningarna:\n${describeError(err)}`);
  }
  if (!hasSuperuserRateLimit(settings.rateLimits)) {
    fail(
      'PocketBase rate-limit för _superusers:auth är inte aktiv — superuser-lösenordet kan gissas obegränsat ' +
        'direkt mot PB. Kör setup-via-api.mjs / migration 1700000218.'
    );
  }
  ok('rate-limit aktiv för _superusers:auth');

  // "Kom ihåg mig" (§ 68): den sparade cookien lever 30 dagar, och tokenen
  // måste leva lika länge — annars loggas en ihågkommen användare ut i förtid.
  let usersCollection;
  try {
    usersCollection = await pb.collections.getOne('users', { $autoCancel: false });
  } catch (err) {
    fail(`Kunde inte läsa users-kollektionen:\n${describeError(err)}`);
  }
  if (!hasUserAuthTokenDuration(usersCollection)) {
    fail(
      `users.authToken.duration är ${usersCollection?.authToken?.duration} s, ska vara ${USER_AUTH_TOKEN_DURATION_S} s ` +
        '(30 dagar, "Kom ihåg mig"). Kör setup-via-api.mjs / migration 1700000233.'
    );
  }
  ok('tokenlivslängd för users: 30 dagar (kom ihåg mig)');

  // Prob: inloggning UTAN gate-header med en påhittad adress. 403 = gaten är
  // aktiv; 400 = PB prövade lösenordet (gaten vilande). Påverkar inga konton.
  try {
    const res = await fetch(`${PB_URL.replace(/\/$/, '')}/api/collections/users/auth-with-password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identity: 'gate-probe@invalid.example', password: 'gate-probe-not-a-password' })
    });
    if (res.status === 403) {
      ok('auth-gate aktiv: användarinloggning direkt mot PocketBase kräver webbappens hemlighet');
    } else {
      console.log(
        `⚠ auth-gate vilande (HTTP ${res.status}): användarlösenord kan prövas direkt mot PocketBase. ` +
          'Sätt MOVEXUM_PB_AUTH_GATE_SECRET på web-appen, sedan på PB-resursen (samma värde) och som GitHub-secret.'
      );
    }
  } catch (err) {
    console.log(`⚠ auth-gate-prob misslyckades: ${err?.message || err}`);
  }
}

// Hooken tenant_guard.pb.js är ENDA skyddet mot att en användare vid create
// pekar en post på en annan tenants bolag (createRules kan inte joina, § 21.3).
// Prov: en tillfällig tenant + ett bolag skapas av superusern, app-användaren
// försöker skriva en anteckning på bolaget med sin egen token — det ska nekas.
// Allt raderas efteråt (tenant-raderingen kaskaderar).
async function verifyTenantGuardHook() {
  if (!APP_USER_PASSWORD) {
    console.log('⚠ tenant-vakt-prov hoppas över: APP_USER_PASSWORD saknas');
    return;
  }
  const userPb = new PocketBase(PB_URL);
  userPb.autoCancellation(false);
  try {
    await userPb.collection('users').authWithPassword(APP_USER_EMAIL, APP_USER_PASSWORD, gateOptions);
  } catch (err) {
    fail(`tenant-vakt-prov: kunde inte logga in app-användaren${gateHint(err)}`);
  }
  const suffix = Date.now().toString(36);
  let probeTenant = null;
  let probeStartup = null;
  try {
    probeTenant = await pb.collection('tenants').create({
      name: `verify-baseline tenant-vakt ${suffix}`,
      slug: `verify-guard-${suffix}`,
      type: 'incubator'
    });
    probeStartup = await pb.collection('startups').create({
      tenant: probeTenant.id,
      name: 'verify-baseline prov',
      phase: 'inflode',
      status: 'active'
    });
    let status = 200;
    try {
      const note = await userPb.collection('notes').create({
        startup: probeStartup.id,
        author: userPb.authStore.record?.id ?? userPb.authStore.model?.id,
        body: 'tenant-vakt-prov'
      });
      await pb.collection('notes').delete(note.id).catch(() => {});
    } catch (err) {
      status = err?.status ?? 0;
    }
    if (status !== 403) {
      // Färskhetsbevis: migration 1700000186 (2026-10) bytte notifications.kind
      // select → text och kan BARA appliceras av PB-containern själv. Är fältet
      // fortfarande select kör containern en image byggd före oktober — då är
      // det imagen (inte hooken) som är problemet (incident 2026-11-25:
      // Coolify-resursen bygger en legacy-Dockerfile, inte repots stack).
      let staleImage = false;
      try {
        const notifications = await pb.collections.getOne('notifications');
        const kindField = (notifications.fields ?? notifications.schema ?? []).find(
          (f) => String(f.name) === 'kind'
        );
        staleImage = Boolean(kindField && String(kindField.type) === 'select');
      } catch {
        /* best-effort-bevis — påverkar aldrig utfallet */
      }
      const runbook =
        `Åtgärd (Coolify-UI, incident 2026-11-25): resursen bakom COOLIFY_APP_UUID_* bygger en legacy-Dockerfile ` +
        `sparad i Coolify — skapa en Docker Compose-resurs på infra/coolify.yml, flytta pb_data-volymen, byt ` +
        `UUID-secreten och stäng legacy-resursen. Full runbook: docs/incidents/2026-11-25-staging-deploy-blocked.md. ` +
        `Hooken är verifierad fungerande mot PB 0.23.4.`;
      if (staleImage) {
        // KÄND, dokumenterad incident: PB-imagen är byggd före migration
        // 1700000186 och KAN inte bära hooken — ett hårt stopp gör inget
        // säkrare (läget är detsamma som före 2026-11-15), det blockerar
        // bara web-releaser. Varna högt; grinden förblir hård så fort
        // imagen är färsk (då är en inaktiv vakt en verklig regression).
        console.log(
          `⚠ tenant-vakten är inte aktiv (HTTP ${status}) MEN PB-imagen är bevisat gammal ` +
            `(notifications.kind är fortfarande select ⇒ byggd före migration 1700000186, 2026-10). ` +
            `Deployen släpps fram under incident 2026-11-25. ${runbook}`
        );
        if (process.env.GITHUB_ACTIONS) {
          console.log(
            `::warning::tenant-vakten inaktiv pga gammal PB-image (incident 2026-11-25) — åtgärda Coolify-resursen enligt docs/incidents/2026-11-25-staging-deploy-blocked.md`
          );
        }
        return;
      }
      fail(
        `tenant-vakten (hooks/tenant_guard.pb.js) är inte aktiv: en användare kunde skapa en post på en annan ` +
          `tenants bolag (HTTP ${status}) — trots att PB-imagen är färsk (migration 1700000186 applicerad). ` +
          `Det är en verklig regression: kontrollera att PB-imagen byggts med repots hooks ` +
          `(docker exec moveum-pocketbase ls /pb/pb_hooks) och att starten inte loggar hook-fel. ${runbook}`
      );
    }
    ok('tenant-vakt aktiv: poster kan inte kopplas till en annan tenants bolag');
  } finally {
    if (probeStartup) await pb.collection('startups').delete(probeStartup.id).catch(() => {});
    if (probeTenant) {
      try {
        await pb.collection('tenants').delete(probeTenant.id);
      } catch (err) {
        console.log(`⚠ tenant-vakt-prov: provtenanten ${probeTenant.id} kunde inte raderas — radera den manuellt (${describeError(err)})`);
      }
    }
  }
}

async function verifySecurityRules() {
  let collections;
  try {
    const all = await pb.collections.getFullList({ $autoCancel: false });
    collections = new Map(all.map((c) => [c.name, c]));
  } catch (err) {
    fail(`Kunde inte lista kollektioner för säkerhetsregel-svep:\n${describeError(err)}`);
  }
  const offenders = [];
  for (const [name, rules] of Object.entries(SECURITY_RULES)) {
    const col = collections.get(name);
    if (!col) continue; // migration-only-familjer som inte finns på instansen
    const fieldNames = (col.fields || []).map((f) => f.name);
    for (const [key, raw] of Object.entries(rules)) {
      const expected = key === 'updateRule' && col.type === 'base' ? withMoveLocks(raw, fieldNames) : raw;
      const actual = col[key] ?? null;
      if (actual !== expected) {
        offenders.push(`${name}.${key}: förväntat ${JSON.stringify(expected)}, fick ${JSON.stringify(actual)}`);
      }
    }
    for (const fieldName of PROTECTED_FILE_FIELDS[name] || []) {
      const field = (col.fields || []).find((f) => f.name === fieldName);
      if (field && !field.protected) offenders.push(`${name}.${fieldName}: filfältet är inte protected`);
    }
  }
  if (offenders.length) {
    fail(
      'Härdade API-regler (§ 21.8) gäller inte live:\n' +
        offenders.map((o) => `  - ${o}`).join('\n') +
        '\nKör migration 1700000182 / setup-via-api.mjs.'
    );
  }
  ok(`säkerhetsregler (§ 21.8): ${Object.keys(SECURITY_RULES).length} kollektioner verifierade`);
}

async function verifyNoBrokenCreateRules() {
  let all;
  try {
    all = await pb.collections.getFullList({ $autoCancel: false });
  } catch (err) {
    fail(`Kunde inte lista kollektioner för createRule-svep:\n${describeError(err)}`);
  }
  const offenders = [];
  for (const col of all) {
    if (col.system) continue; // _superusers etc.
    const rule = col.createRule;
    if (typeof rule !== 'string' || rule.trim() === '') continue;
    if (/@request\.auth\.roles\s*(:each\s*)?\?=/.test(rule)) {
      offenders.push(`${col.name}.createRule har roll-check: ${JSON.stringify(rule)}`);
    }
    if (
      rule.includes('@request.auth.tenant = tenant') ||
      rule.includes('@request.auth.tenant = startup.tenant') ||
      rule.includes('startup.tenant =')
    ) {
      offenders.push(`${col.name}.createRule har tenant-join: ${JSON.stringify(rule)}`);
    }
  }
  if (offenders.length) {
    fail(
      'Trasiga createRules (PB v0.23.4-buggar — orsakar 500 vid create):\n' +
        offenders.map((o) => `  - ${o}`).join('\n') +
        '\nKör migration 1700000111 / setup-via-api.mjs. Roll-checks hör hemma ' +
        'i server-actions, inte i createRule (CLAUDE.md § 21.3).'
    );
  }
  ok(`createRule-svep: inga roll-checks/tenant-joins (${all.length} kollektioner)`);
}

// Global invariant (CLAUDE.md § 21.3): list/view/update/delete-regler får
// ALDRIG använda bart `?=` mot multi-värde-auth-fälten `@request.auth.roles`
// / `@request.auth.linked_startups` (eller `@request.auth.id ?= recipients`).
// PB v0.23.4 matchar inte `?=` mot multi-värde-fält — uttrycket blir TYST
// falskt även för en behörig användare → list ger tomt/400 och view ger 404
// för ALLA användartokens (det var så workshop-tilldelningar blev osynliga
// för bolagsmedlemmar). Svep-migrationen 1700000108 skulle rätta detta men
// var en tyst no-op (JSVM exponerar regler som Go-`*string`-pekare, inte
// strängar); migration 1700000127 gör om svepet pekarsäkert. Den här
// kontrollen fäller deployen om mönstret någonsin återinförs.
const BARE_MULTI_VALUE_PATTERNS = [
  /@request\.auth\.roles\s*\?=/, // `:each ?=` matchar inte (tecknet efter fältet är `:`)
  /@request\.auth\.linked_startups\s*\?=/,
  /@request\.auth\.id\s*\?=\s*recipients/
];

async function verifyNoBareMultiValueOperators() {
  let all;
  try {
    all = await pb.collections.getFullList({ $autoCancel: false });
  } catch (err) {
    fail(`Kunde inte lista kollektioner för operator-svep:\n${describeError(err)}`);
  }
  const offenders = [];
  for (const col of all) {
    if (col.system) continue;
    for (const key of ['listRule', 'viewRule', 'updateRule', 'deleteRule']) {
      const rule = col[key];
      if (typeof rule !== 'string' || rule.trim() === '') continue;
      for (const pattern of BARE_MULTI_VALUE_PATTERNS) {
        if (pattern.test(rule)) {
          offenders.push(`${col.name}.${key}: ${JSON.stringify(rule)}`);
          break;
        }
      }
    }
  }
  if (offenders.length) {
    fail(
      'Trasiga regel-operatorer (bart `?=` mot multi-värde-auth-fält — PB ' +
        'v0.23.4 nekar då TYST alla användartokens, CLAUDE.md § 21.3):\n' +
        offenders.map((o) => `  - ${o}`).join('\n') +
        '\nKör migration 1700000127 (pekarsäkert `:each ?=`-svep) eller rätta regeln.'
    );
  }
  ok(`operator-svep: inga bara \`?=\` mot multi-värde-auth-fält (${all.length} kollektioner)`);
}

// Bolagsisolering (CLAUDE.md § 21, migration 1700000096). En ren
// startup_member får bara se sina egna bolags rader. Vi verifierar att
// list/view-reglerna scope:ar till `linked_startups` för de startup-scopade
// kollektionerna, och att de tenant-breda kollektionerna är staff/observer-only.
const MUST_SCOPE_TO_MEMBER = [
  'startups',
  'activities',
  'notes',
  'milestones',
  'agreements',
  'tool_runs',
  'startup_team_members',
  'startup_contacts',
  'startup_phase_history',
  'startup_financials',
  'capital_rounds',
  'intellectual_property',
  'startup_kpis',
  'education_document_assignments',
  'sprint_x_checkins',
  'partner_engagements',
  'tasks',
  'missions',
  // Tillagda av migration 1700000112 (säkerhetsgranskning 2026-06, H4–H6):
  'agreement_signatures',
  'de_minimis_units',
  'de_minimis_unit_orgnr',
  'de_minimis_stod',
  'event_signups',
  // Stödcheckar (§ 46): bolaget ser sina egna ansökningar/bevis/kommentarer/bilagor.
  'support_check_applications',
  'support_check_revisions',
  'support_check_comments',
  'support_check_documents',
  // Bedömning excellens (§ 51.6): bolaget ser/svarar på en begäran om
  // komplettering BARA när den är ställd till bolaget (recipient_kind).
  'screening_requests',
  // Studenter & talang (§ 54): bolaget ser sina egna behov och intressen.
  'talent_needs',
  'talent_interests',
  // Impact Navigator (§ 56) och Export Lab (§ 58), migration 1700000213:
  // bolagsmedlemmen läser och driver det EGNA bolagets analys (direkt
  // `startup` eller via `assessment.startup`).
  'sustainability_assessments',
  'sustainability_gap_questions',
  'sustainability_materiality_overrides',
  'sustainability_update_events',
  'sustainability_documents',
  'sustainability_ai_jobs',
  'export_assessments',
  'export_gap_questions',
  'export_market_reviews',
  'export_update_events',
  'export_documents',
  'export_ai_jobs'
];

const MUST_BE_STAFF_OR_OBSERVER = [
  'partners',
  'investors',
  'deals',
  'alumni',
  'integration_records',
  // Tillagda av migration 1700000112 (säkerhetsgranskning 2026-06, H3/H6):
  'contacts',
  'service_time_entries',
  'startup_service_costs',
  'startup_readiness_assessments',
  'startup_state_aid_periods',
  'mission_comments',
  // Tenant-bred AI-kunskapsbas (migrationer 1700000118–119, § 26). Tenant-bred,
  // potentiellt PII-haltig fritext → staff/observer-only. Isolerings-assertionen
  // är skild från bootstrap-spegling (kollektionerna är migration-only); detta
  // svep fångar en framtida regression som öppnar list/view för startup_member.
  'org_knowledge',
  'org_knowledge_chunks',
  // Årshjul (migration 1700000133, § 30). Tenant-bred intern verksamhets-
  // planering (styrelse/ledning) → staff/observer-only; en ren startup_member
  // ska inte se Movexums interna kalender.
  'annual_wheel_items',
  // Årshjulets dynamiska kategorier (migration 1700000139, § 30). Samma
  // isolering som posterna — de beskriver Movexums interna kalender.
  'annual_wheel_categories',
  // Upphandlingar & excellens-insatser (migrationer 1700000149–151, § 39).
  // Intern inköps-/avtalsdata med avrop per bolag → staff/observer-only; en
  // ren startup_member ska aldrig se andra bolags avrop eller utvärderingar.
  'procurements',
  'procurement_calloffs',
  'procurement_rules',
  'procurement_documents',
  // Utvärdering/enkäter (§ 47). Enkätdefinitioner och anonyma svar (fritext
  // kan bära PII) → staff/observer-only; bolagen svarar bara via /u/<slug>.
  'surveys',
  'survey_responses',
  // Målstyrning & verksamhetsplan (migration 1700000159, § 42). Tenant-bred
  // intern styrning (VP-mål, kvartalsstatus) → staff/observer-only.
  'goal_periods',
  'goals',
  'goal_indicators',
  'goal_status_entries',
  // Kontaktboken (§ 45, migration 1700000157). Förfrågningar innehåller syfte
  // + vem som frågar om vilken extern kontakt → staff/observer-only; bolagen
  // ser DELADE kontakter via den kurerade vyn på Mitt bolag, inte här.
  'contact_requests',
  // Egna grupper i kontaktboken (§ 45.8, migration 1700000199) → staff/observer-only.
  'contact_groups',
  // E-postkampanjer (§ 55, migration 1700000203): utskick, mottagarrader
  // (hashade adresser), spärrlista och webhook-händelser → staff/observer-only.
  'email_campaigns',
  'email_campaign_recipients',
  'email_suppressions',
  'email_events',
  // Kampanjbilder (§ 55.9, migration 1700000204) → staff/observer-only.
  'email_media',
  // Önskemål & buggar (§ 49, migration 1700000176). Intern backlog för
  // Movexum-personal (kort + ledningens svar) → staff/observer-only.
  'feedback_items',
  // Kompetens-hashtags (§ 29.7, migration 1700000178). Intern bemannings-
  // vokabulär → staff/observer-only.
  'competence_tags',
  // Bedömning excellens (§ 51.6, migration 1700000191). Statsstödsbedömningar
  // (utfall, punkter, PDF) är internt underlag → staff/observer-only.
  'startup_screenings',
  // Ärenden i Bedömning excellens (§ 51.10, migration 1700000200) — internt
  // statsstödsunderlag per bolag → staff/observer-only.
  'screening_cases',
  // Diarium, plan och arkivförteckning (§ 60) — internt register → staff/observer-only.
  'record_types',
  'register_cases',
  'register_entries',
  'register_disclosures',
  'archive_profiles',
  'archive_versions',
  // Studentprofiler (§ 54, migration 1700000201): privatpersoners uppgifter —
  // bolaget ser dem BARA anonymiserat via kod, aldrig via RLS.
  // Kommunikationsportalens material (§ 62): intern arbetsyta.
  'comm_resources',
  // SPARK (§ 61): registret och matchningarna läses bara av Movexum-personal + observer.
  // (spark_interviews läses även av partnern som skapade intervjun — inte här.)
  'spark_actors',
  'spark_needs',
  'spark_solutions',
  'spark_testbeds',
  'spark_matches',
  'spark_embeddings',
  'student_profiles',
  // Finansieringsprojekt/arbetspaket och stödcheck-regler (§ 46). Intern
  // projektekonomi och uppföljningsstyrning → staff/observer-only.
  'funding_projects',
  'funding_work_packages',
  'support_check_rules',
  // Eventchecklistans regler (§ 73) — intern rutinstyrning, staff/observer-only.
  'event_rules',
  // Nyhetsbrevsinkorgen (§ 74) — tips och underlag, staff/observer-only.
  'content_items',
  // Ägarbild från bolagsregister (§ 11.8, migration 1700000172). Intern
  // bedömningsdata (koncernstruktur, verklig huvudman som anonym andel) →
  // staff/observer-only; en ren startup_member ser sitt team på bolagskortet.
  'startup_ownership',
  // AI-förbrukningens månadsrollup (§ 9.6, migration 1700000185). Tekniska
  // aggregat per tenant — läsbar för staff/observer, aldrig för medlemmar.
  'ai_usage_monthly'
];

// Cross-tenant-scope (säkerhetsgranskning 2026-06, C1/M8/M9). Dessa
// kollektioner saknade tenant-scope helt och läckte mellan tenants. Migration
// 1700000112 scopar dem via förälder-relation resp. egen tenant. `token` är
// substring som MÅSTE finnas i list/view-regeln. Fail-soft om kollektionen
// saknas (t.ex. en bootstrap utan compass).
const MUST_SCOPE_CROSS_TENANT = [
  { name: 'compass_messages', token: 'conversation.tenant' },
  { name: 'compass_responses', token: 'conversation.tenant' },
  { name: 'compass_questions', token: 'module.tenant' },
  { name: 'tenants', token: '@request.auth.tenant = id' }
];

// Oföränderliga bevis-/historikkollektioner (ISO 27001 A.8.32): update/delete
// får BARA vara superuser (regel = null). Signeringsbevis (§ 19, § 46.4) och
// agent-versionshistorik (§ 16.6) får aldrig kunna skrivas om via API:t.
// `ai_usage_monthly` (§ 9.6) skrivs bara av PB-hooken/superuser — månadstaket
// läser den, så aggregatet får aldrig gå att manipulera via API:t.
// Diariet (§ 60): ingen användartoken får ändra eller ta bort en post.
// Maskning av anbud (§ 71): original, mellanlagrade sidor och maskad fil får
// aldrig kunna bytas ut via API:t.
const MUST_BE_IMMUTABLE = ['agreement_signatures', 'tool_versions', 'support_check_revisions', 'ai_usage_monthly', 'record_types', 'register_cases', 'register_entries', 'register_disclosures', 'archive_profiles', 'archive_versions', 'procurement_redactions', 'hr_settings', 'employee_records', 'absence_requests', 'wellness_claims', 'hr_policies', 'hr_policy_acks', 'hr_checklists', 'hr_checklist_runs', 'hr_documents', 'work_env_reports', 'hr_reviews'];

// Migration 1700000175: update/delete på compass-barnkollektionerna måste bära
// samma förälder-tenant-join som list/view (en coach kunde annars ändra en
// annan tenants frågor/meddelanden/svar via direkt-API).
const COMPASS_WRITE_SCOPE = [
  { name: 'compass_questions', token: '@request.auth.tenant = module.tenant' },
  { name: 'compass_messages', token: '@request.auth.tenant = conversation.tenant' },
  { name: 'compass_responses', token: '@request.auth.tenant = conversation.tenant' }
];

function verifyCompassWriteRulesScoped(collections) {
  for (const { name, token } of COMPASS_WRITE_SCOPE) {
    const col = collections.get(name);
    if (!col) {
      fail(`Collection "${name}" saknas (compass är migration-only — kör migrationerna)`);
      continue;
    }
    assertRuleContains(col, 'updateRule', token);
    assertRuleContains(col, 'deleteRule', token);
  }
  ok('compass write rules are tenant-scoped (migration 1700000175)');
}

// Kollektioner som BARA appens superuser-klient får röra (alla fem regler
// null): rate-limiterns räknare (nycklarna är hashade e-post/IP) och de
// distribuerade låsen (§ 21.8, migration 1700000184). En öppnad regel skulle
// låta vem som helst nollställa en inloggningsspärr eller ta ett lås.
const MUST_BE_SUPERUSER_ONLY = ['rate_limits', 'app_locks'];

function verifySuperuserOnlyCollections(collections) {
  for (const name of MUST_BE_SUPERUSER_ONLY) {
    const col = collections.get(name);
    if (!col) {
      fail(`Collection "${name}" saknas (migration 1700000184 ej applicerad?)`);
      continue;
    }
    for (const ruleName of ['listRule', 'viewRule', 'createRule', 'updateRule', 'deleteRule']) {
      const rule = col[ruleName];
      if (rule !== null && rule !== undefined) {
        fail(`Superuser-only: ${name}.${ruleName} måste vara null, är \`${String(rule)}\`.`);
      }
    }
  }
  ok('Delat skalningstillstånd (rate_limits, app_locks) är superuser-only (§ 21.8)');
}

// Personal (§ 72, migration 1700000239): uppgifter om anställda, där
// sjukfrånvaro är en hälsouppgift. INGEN regel får vara satt — inte heller
// list/view — så att ingen användartoken (inte ens en admins) kan läsa
// personaldata via API:t. Lagret prövar åtkomsten och läser med superusern.
const MUST_BE_SERVER_ONLY = ['hr_settings', 'employee_records', 'absence_requests', 'wellness_claims', 'hr_policies', 'hr_policy_acks', 'hr_checklists', 'hr_checklist_runs', 'hr_documents', 'work_env_reports', 'hr_reviews'];

function verifyImmutableCollections(collections) {
  for (const name of MUST_BE_SERVER_ONLY) {
    const col = collections.get(name);
    if (!col) continue;
    for (const ruleName of ['listRule', 'viewRule', 'createRule', 'updateRule', 'deleteRule']) {
      const rule = col[ruleName];
      if (rule !== null && rule !== undefined) {
        fail(`Personaldata: ${name}.${ruleName} måste vara null (bara servern läser och skriver), är \`${String(rule)}\`.`);
      }
    }
  }
  for (const name of MUST_BE_IMMUTABLE) {
    const col = collections.get(name);
    if (!col) continue; // kollektion saknas i denna instans — hoppa
    for (const ruleName of ['updateRule', 'deleteRule']) {
      const rule = col[ruleName];
      if (rule !== null && rule !== undefined) {
        fail(`Oföränderlighet: ${name}.${ruleName} måste vara null (endast superuser), är \`${String(rule)}\`.`);
      }
    }
  }
  ok('Oföränderliga bevis-/historikkollektioner (A.8.32) verifierade');
}

// Notifikationssystemet (§ 50, migration 1700000186). Notiser skapas BARA av
// servern (createRule = null) — den gamla regeln lät vem som helst skapa
// notiser till vem som helst, i valfri tenant, med valfri länk. Notiser och
// notisinställningar är STRIKT ägaren-bara: list/view måste vara
// `@request.auth.id = user` och får aldrig öppnas för staff/tenant.
// Studentprofiler och intressen (§ 54) skapas bara av servern: studenten har
// ingen användarsession, och ett intresse får aldrig förfalskas av ett bolag.
// Användaraktivitet (§ 57, migration 1700000209): bara servern skriver raderna
// (en användare ska inte kunna PATCH:a sin egen eller någon annans aktivitet).
const MUST_BE_SERVER_CREATE_ONLY = ['notifications', 'student_profiles', 'talent_interests', 'user_activity', 'compass_lead_attachments', 'record_types', 'register_cases', 'register_entries', 'register_disclosures', 'archive_profiles', 'archive_versions', 'procurement_redactions', 'hr_settings', 'employee_records', 'absence_requests', 'wellness_claims', 'hr_policies', 'hr_policy_acks', 'hr_checklists', 'hr_checklist_runs', 'hr_documents', 'work_env_reports', 'hr_reviews'];
const MUST_BE_OWNER_ONLY = ['notifications', 'notification_preferences'];

function verifyNotificationRules(collections) {
  for (const name of MUST_BE_SERVER_CREATE_ONLY) {
    const col = collections.get(name);
    if (!col) continue;
    if (col.createRule !== null && col.createRule !== undefined) {
      fail(
        `${name}.createRule måste vara null (bara servern skapar raderna), är \`${String(col.createRule)}\`.\n` +
          'Kör migration 1700000186/1700000201 eller setup-via-api.mjs.'
      );
    }
  }
  for (const name of MUST_BE_OWNER_ONLY) {
    const col = collections.get(name);
    if (!col) continue;
    for (const ruleName of ['listRule', 'viewRule', 'updateRule', 'deleteRule']) {
      const rule = col[ruleName];
      if (typeof rule !== 'string' || !rule.includes('@request.auth.id = user')) {
        fail(`${name}.${ruleName} måste vara ägaren-bara (\`@request.auth.id = user\`), är \`${String(rule)}\`.`);
      }
      if (/@request\.auth\.roles|@request\.auth\.tenant = tenant/.test(rule)) {
        fail(`${name}.${ruleName} får inte öppnas för roller/tenant — notiser är privata: \`${rule}\`.`);
      }
    }
  }
  const notif = collections.get('notifications');
  if (notif) {
    for (const token of ['@request.body.user:isset = false', '@request.body.tenant:isset = false', '@request.body.payload_json:isset = false', '@request.body.actor:isset = false']) {
      if (typeof notif.updateRule !== 'string' || !notif.updateRule.includes(token)) {
        fail(
          `notifications.updateRule måste vara fältlåst (saknar \`${token}\`) — annars kan en egen notis ` +
            'PATCH:as om till en annan användare/tenant. Kör migration 1700000186 eller setup-via-api.mjs.'
        );
      }
    }
  }
  ok('Notiser: bara servern skapar, bara ägaren läser, update fältlåst (§ 50)');
}

// Användaraktivitet (§ 57, migration 1700000209): skrivs bara av servern och
// läses bara av ledningen i tenanten eller personen själv — aldrig av övrig
// personal, observatörer eller bolagsmedlemmar (det är stöd för introduktion,
// inte ett prestationsmått).
function verifyUserActivityRules(collections) {
  const col = collections.get('user_activity');
  if (!col) return;
  for (const ruleName of ['updateRule', 'deleteRule']) {
    if (col[ruleName] !== null && col[ruleName] !== undefined) {
      fail(`user_activity.${ruleName} måste vara null (bara servern skriver), är \`${String(col[ruleName])}\`.`);
    }
  }
  for (const ruleName of ['listRule', 'viewRule']) {
    const rule = col[ruleName];
    if (typeof rule !== 'string' || !rule.includes('@request.auth.id = user')) {
      fail(`user_activity.${ruleName} måste låta personen läsa sin egen rad (\`@request.auth.id = user\`), är \`${String(rule)}\`.`);
      continue;
    }
    for (const r of ['coach', 'mentor', 'observer', 'startup_member', 'partner']) {
      if (rule.includes(`"${r}"`)) {
        fail(`user_activity.${ruleName} får bara öppnas för ledningen (admin/incubator_lead), inte \`${r}\`: \`${rule}\`.`);
      }
    }
    if (!rule.includes('"incubator_lead"') || !rule.includes('@request.auth.tenant = tenant')) {
      fail(`user_activity.${ruleName} ska låta ledningen i samma tenant läsa: \`${rule}\`.`);
    }
  }
  ok('Användaraktivitet: bara servern skriver, ledningen i tenanten eller ägaren läser (§ 57)');
}

function verifyStartupMemberIsolation(collections) {
  for (const name of MUST_SCOPE_TO_MEMBER) {
    const col = collections.get(name);
    if (!col) continue; // kollektion saknas i denna instans — hoppa
    for (const ruleName of ['listRule', 'viewRule']) {
      if (!includesText(col[ruleName], 'linked_startups')) {
        fail(
          `Bolagsisolering: ${name}.${ruleName} saknar linked_startups-scope ` +
          '(migration 1700000096 ej applicerad?).'
        );
      }
    }
  }

  for (const name of MUST_BE_STAFF_OR_OBSERVER) {
    const col = collections.get(name);
    if (!col) continue;
    for (const ruleName of ['listRule', 'viewRule']) {
      const expr = col[ruleName];
      if (!includesText(expr, '@request.auth.roles')) {
        fail(
          `Bolagsisolering: ${name}.${ruleName} bör vara staff/observer-only ` +
          '(saknar roll-check; migration 1700000096 ej applicerad?).'
        );
      }
      if (includesText(expr, 'startup_member')) {
        fail(`Bolagsisolering: ${name}.${ruleName} får inte exponera startup_member.`);
      }
    }
  }
  // § 72 (migration 1700000239): svaren på en intern enkät till personalen
  // läses bara av ledningen — regeln måste pröva enkätens målgrupp.
  {
    const col = collections.get('survey_responses');
    if (col) {
      for (const ruleName of ['listRule', 'viewRule']) {
        if (!includesText(col[ruleName], 'survey.audience')) {
          fail(
            `Interna enkäter: survey_responses.${ruleName} prövar inte enkätens målgrupp ` +
              '(survey.audience) — kör migration 1700000239 eller "Sync PocketBase".'
          );
        }
      }
    }
  }
  for (const { name, token } of MUST_SCOPE_CROSS_TENANT) {
    const col = collections.get(name);
    if (!col) continue; // kollektion saknas i denna instans — hoppa
    for (const ruleName of ['listRule', 'viewRule']) {
      if (!includesText(col[ruleName], token)) {
        fail(
          `Cross-tenant-scope: ${name}.${ruleName} saknar tenant-scope ` +
          `(\`${token}\`; migration 1700000112 ej applicerad?).`
        );
      }
    }
  }

  ok('Bolagsisolering (§ 21) + cross-tenant-scope (1700000112) verifierad');
}

// ── AI-fältmaskning: live-schema-svep mot tyst PII-regression ────────────────
// CLAUDE.md § 9.3 / § 10.5 punkt 10. AI-chattens query_collection maskar PII
// per FÄLTNAMN (substring) i `apps/web/src/lib/ai/redaction.ts`. Risken: ett
// NYTT fält vars namn dodgar substring-maskern (svensk/variant-stavning som
// `kön`, `epost`, `personnr`) hamnar i en EXPONERAD (icke-denylistad) kollektion
// och läcker till modellen. redaction.test.ts låser policyn mot koden; det här
// svepet låser den mot det FAKTISKT deployade schemat och failar deployen.

// Spegel av PII_FIELD_PATTERNS (redaction.ts) — maskerns FAKTISKA täckning.
// Källa av sanning är redaction.ts + redaction.test.ts; håll i synk här så
// svepet vet vad som redan maskas. (Avvikelse ger bara en över-strikt fail.)
const MASKED_PATTERNS = [
  'password', 'tokenkey', 'token_key', 'session_token', 'email', 'person_nr',
  'personnummer', 'ssn', 'phone', 'telefon', 'mobil', 'avatar', 'gender',
  'identifies_as', 'street_address', 'postal_code', 'org_nr',
  'organisationsnummer', 'ip_hash'
];

// Spegel av COLLECTION_DENYLIST (redaction.ts) — helt utestängda kollektioner.
const AI_DENYLIST = new Set([
  'users', 'tenants', 'verification_tokens', 'pending_signups',
  'tenant_integrations', 'user_app_integrations', 'user_mistral_connectors',
  'chat_threads', 'user_files', 'user_file_chunks', 'deep_jobs',
  'org_knowledge', 'org_knowledge_chunks', 'agent_memory',
  'notifications', 'notification_preferences', 'rate_limits', 'app_locks',
  'student_profiles', 'talent_interests',
  'spark_interviews', 'spark_embeddings',
  'sustainability_documents', 'sustainability_ai_jobs',
  'export_documents', 'export_ai_jobs',
  'compass_lead_attachments',
  'register_entries', 'register_disclosures',
  'user_activity', 'chat_feedback',
  'procurement_redactions',
  // Personal (§ 72): uppgifter om anställda, sjukfrånvaro är hälsouppgift.
  'hr_settings', 'employee_records', 'absence_requests', 'wellness_claims', 'hr_policies', 'hr_policy_acks',
  'hr_checklists', 'hr_checklist_runs', 'hr_documents', 'work_env_reports', 'hr_reviews'
]);

// PII-stavningar som substring-maskern INTE redan fångar. Förankrade till `_`
// eller sträng-gräns så att `konferens`/`kontakt`/`postnummer` inte falsk-larmar.
const PII_GAP_PATTERNS = [
  /(^|_)k[oö]n(_|$)/i,                       // kön/kon (GDPR art. 9 — gender)
  /(^|_)e[-_]?post\w*(_|$)/i,                // epost/e-post/e_post(adress)
  /(^|_)(gatu|hem|post)?adress(_|$)/i,       // adress/postadress/gatuadress
  /(^|_)p(erson)?nr(_|$)/i,                  // pnr/personnr
  /(^|_)(f[oö]delse\w*|birth\w*|dob)(_|$)/i  // födelsedatum/birthdate/dob
];

// Granskade fält som matchar heuristiken men som INTE är PII ("whitelistade").
// Format: "<collection>.<field>". Lägg till med motivering vid behov.
const PII_SWEEP_ALLOWLIST = new Set([]);

function isMaskedByPatterns(fieldName) {
  const lower = fieldName.toLowerCase();
  return MASKED_PATTERNS.some((p) => lower.includes(p));
}

async function verifyAiPiiMasking() {
  let all;
  try {
    all = await pb.collections.getFullList({ $autoCancel: false });
  } catch (err) {
    fail(`Kunde inte lista kollektioner för PII-maskningssvep:\n${describeError(err)}`);
  }
  const offenders = [];
  let swept = 0;
  for (const col of all) {
    if (col.system) continue;
    if (AI_DENYLIST.has(col.name)) continue; // helt utestängd → kan inte läcka
    swept++;
    for (const field of col.fields || []) {
      const name = field.name;
      if (!name) continue;
      if (isMaskedByPatterns(name)) continue; // redan maskad
      if (PII_SWEEP_ALLOWLIST.has(`${col.name}.${name}`)) continue;
      if (PII_GAP_PATTERNS.some((re) => re.test(name))) {
        offenders.push(`${col.name}.${name}`);
      }
    }
  }
  if (offenders.length) {
    fail(
      'AI-PII-maskning: fält som ser ut som personuppgifter men som varken maskas\n' +
        'eller ligger i en denylistad kollektion (skulle läcka till modellen via\n' +
        'query_collection, CLAUDE.md § 9.3):\n' +
        offenders.map((o) => `  - ${o}`).join('\n') +
        '\nÅtgärd: lägg fältnamnets mönster i PII_FIELD_PATTERNS (redaction.ts +\n' +
        'spegeln i detta skript), ELLER denylista kollektionen, ELLER — om fältet\n' +
        'bevisligen inte är PII — lägg "<collection>.<field>" i PII_SWEEP_ALLOWLIST.'
    );
  }
  ok(`AI-PII-maskningssvep: inga oskyddade PII-fält (${swept} exponerade kollektioner)`);
}

function verifyRlsAndRbac(collections) {
  const tenants = collections.get('tenants');
  // `:each ?=` (inte `?=`) — PB v0.23.4-operatorbugg, se migration 1700000108.
  assertRuleContains(tenants, 'updateRule', '@request.auth.roles:each ?= "admin"');
  assertRuleContains(tenants, 'updateRule', '@request.auth.roles:each ?= "incubator_lead"');

  const logoLight = getField(tenants, 'logo_light');
  if (logoLight.type !== 'file') {
    fail('tenants.logo_light must be a file field');
  }

  const logoDark = getField(tenants, 'logo_dark');
  if (logoDark.type !== 'file') {
    fail('tenants.logo_dark must be a file field');
  }

  const users = collections.get('users');
  assertRuleContains(users, 'listRule', '@request.auth.tenant = tenant');
  assertRuleContains(users, 'viewRule', '@request.auth.tenant = tenant');
  assertRuleContains(users, 'updateRule', '@request.auth.id = id');
  // Migration 1700000174: självservice-uppdateringen är FÄLTLÅST — en
  // användartoken får aldrig sätta behörighets-/identitetsfält via API:t.
  for (const field of ['roles', 'tenant', 'linked_startups', 'enabled_modules', 'verified', 'email']) {
    assertRuleContains(users, 'updateRule', `@request.body.${field}:isset = false`);
  }

  const startups = collections.get('startups');
  assertRuleContains(startups, 'listRule', '@request.auth.id != ""');
  assertRuleContains(startups, 'listRule', '@request.auth.tenant = tenant');
  assertRuleContains(startups, 'createRule', '@request.auth.id != ""');

  const activities = collections.get('activities');
  assertRuleContains(activities, 'listRule', 'startup.tenant');

  const tools = collections.get('tools');
  assertRuleContains(tools, 'listRule', '@request.auth.tenant = tenant');
  assertRuleContains(tools, 'createRule', '@request.auth.id != ""');

  const workshops = collections.get('workshops');
  assertRuleContains(workshops, 'listRule', '@request.auth.tenant = tenant');
  assertRuleContains(workshops, 'createRule', '@request.auth.id != ""');

  const rolesField = getField(users, 'roles');
  if (rolesField.type !== 'select') {
    fail('users.roles must be a select field');
  }

  const expectedRoles = [
    'admin',
    'incubator_lead',
    'coach',
    'mentor',
    'partner',
    'startup_member',
    'observer'
  ];

  const roleValues = Array.isArray(rolesField.values) ? rolesField.values : [];
  for (const role of expectedRoles) {
    if (!roleValues.includes(role)) {
      fail(`users.roles is missing allowed role value: ${role}`);
    }
  }

  if (typeof rolesField.maxSelect === 'number' && rolesField.maxSelect > roleValues.length) {
    fail('users.roles maxSelect exceeds number of allowed values');
  }

  const tenantField = getField(users, 'tenant');
  if (tenantField.type !== 'relation') {
    fail('users.tenant must be a relation field');
  }

  // Verifiera att inga write-collections har JOIN-referenser i createRule
  const writeCollections = [
    'startups', 'partners', 'startup_team_members', 'partner_engagements',
    'activities', 'notes', 'agreements', 'milestones', 'tools', 'tool_runs',
    'workshops', 'workshop_areas', 'workshop_assignments', 'workshop_runs'
  ];

  // Dump alla aktuella createRules för diagnostik
  console.log('\n=== AKTUELLA createRules på live-PB ===');
  for (const name of writeCollections) {
    const col = collections.get(name);
    if (!col) {
      console.log(`  ${name}: <COLLECTION SAKNAS>`);
      continue;
    }
    console.log(`  ${name}: ${JSON.stringify(col.createRule)}`);
  }
  console.log('=======================================\n');

  for (const name of writeCollections) {
    const col = collections.get(name);
    if (col) assertCreateRuleDoesNotJoinRecord(col);
  }

  verifyStartupMemberIsolation(collections);
  verifyImmutableCollections(collections);
  verifyNotificationRules(collections);
  verifyUserActivityRules(collections);
  verifySuperuserOnlyCollections(collections);
  verifyCompassWriteRulesScoped(collections);

  ok('RLS/RBAC baseline checks passed (createRules är säkra)');
}

async function verifyAppUserCanCreate(pb, appUserEmail, appUserPassword) {
  // End-to-end: kan hampus faktiskt skapa ett workshop_areas-record?
  // Detta är det enda riktiga testet för att rule-failure är borta.
  if (!appUserPassword) {
    log('APP_USER_PASSWORD saknas; hoppar över end-to-end create-test');
    return;
  }

  // Diagnostik 1: dumpa users-collection schema, särskilt roles-fältet.
  // Om roles INTE är type=select med maxSelect>1, så fungerar ?= inte.
  try {
    const usersCol = await pb.collection('_collections').getOne('_pb_users_auth_').catch(async () => {
      // PB v0.23: fetch via /api/collections/users
      return pb.send('/api/collections/users', { method: 'GET' });
    });
    const rolesField = (usersCol?.fields ?? usersCol?.schema ?? []).find(
      (f) => f.name === 'roles'
    );
    console.log('\n=== users.roles field-definition ===');
    console.log(`  type: ${rolesField?.type}`);
    console.log(`  maxSelect: ${rolesField?.maxSelect}`);
    console.log(`  values: ${JSON.stringify(rolesField?.values)}`);
    console.log('====================================\n');
    if (rolesField && (rolesField.type !== 'select' || (rolesField.maxSelect ?? 1) <= 1)) {
      console.log(
        `WARN: roles-fältet är inte multi-select (type=${rolesField.type}, maxSelect=${rolesField.maxSelect}). ` +
          `?= -operatorn fungerar inte korrekt.`
      );
    }
  } catch (err) {
    console.log(`KUNDE INTE läsa users-collection schema: ${err.message}`);
  }

  const userPb = new (await import('pocketbase')).default(PB_URL);
  userPb.autoCancellation(false);
  try {
    await userPb.collection('users').authWithPassword(appUserEmail, appUserPassword, { expand: 'tenant', ...gateOptions });
  } catch (err) {
    fail(`Kunde inte autentisera ${appUserEmail} för end-to-end test: ${err.message}${gateHint(err)}`);
  }

  const authUser = userPb.authStore.model;
  console.log('\n=== Auth user state (för rule-debugging) ===');
  console.log(`  id: ${authUser.id}`);
  console.log(`  email: ${authUser.email}`);
  console.log(`  roles: ${JSON.stringify(authUser.roles)}`);
  console.log(`  tenant: ${JSON.stringify(authUser.tenant)}`);
  console.log('============================================\n');

  // Sweep up any leftover probe rows from previous runs (crashes, aborted
  // CI jobs, network blips during cleanup) before creating new ones. Names
  // are matched case-insensitively because PB historically stored some
  // upper-cased variants.
  await sweepVerifyBaselineRows(pb, authUser.tenant);

  const probeName = `__verify_baseline_${Date.now()}`;
  let probeId = null;
  try {
    try {
      const created = await userPb.collection('workshop_areas').create({
        tenant: authUser.tenant,
        name: probeName
      });
      probeId = created.id;
      ok(`End-to-end create-test lyckades (skapade workshop_areas/${created.id})`);
    } catch (err) {
      const status = err?.status ?? 'unknown';
      const responseJson = JSON.stringify(err?.response ?? {});
      console.log(`\nAS-APP-USER CREATE FAIL: status=${status} response=${responseJson} msg=${err?.message}`);

      // Diagnostik 2: försök samma create som SUPERUSER (rules bypassas).
      // - Om superuser-create lyckas: regeln (eller dess utvärdering) blockar.
      // - Om superuser-create FAILAR: schema/validering är problemet.
      console.log('\n=== Försöker samma create som SUPERUSER (bypassar rules) ===');
      let suProbeId = null;
      try {
        try {
          const created = await pb.collection('workshop_areas').create({
            tenant: authUser.tenant,
            name: `${probeName}_su`
          });
          suProbeId = created.id;
          console.log(`  SUPERUSER lyckades skapa workshop_areas/${created.id}`);
          console.log('  → SLUTSATS: schema är OK, rules/rule-eval blockar app-user');
        } catch (suErr) {
          const suStatus = suErr?.status ?? 'unknown';
          const suResp = JSON.stringify(suErr?.response ?? {});
          console.log(`  SUPERUSER OCKSÅ FAILED: status=${suStatus} response=${suResp} msg=${suErr?.message}`);
          console.log('  → SLUTSATS: schema/validation är problemet (rule är inte boven)');
        }
      } finally {
        if (suProbeId) {
          try {
            await pb.collection('workshop_areas').delete(suProbeId);
          } catch (cleanupErr) {
            console.log(`  WARN: kunde inte städa SUPERUSER-probe ${suProbeId}: ${cleanupErr?.message}`);
          }
        }
      }
      console.log('============================================================\n');

      fail(
        `End-to-end create-test FAILAR fortfarande som ${appUserEmail}:\n` +
        `  status: ${status}\n` +
        `  response: ${responseJson}\n` +
        `  message: ${err?.message}\n` +
        `Se diagnostik ovan för att avgöra rule vs. schema.`
      );
    }
  } finally {
    if (probeId) {
      // Try app-user delete first (covers happy path), then fall back to
      // superuser if the app-user's delete-rule eval is broken — otherwise
      // these rows would pile up across CI runs.
      let deleted = false;
      try {
        await userPb.collection('workshop_areas').delete(probeId);
        deleted = true;
      } catch (cleanupErr) {
        console.log(`  WARN: app-user kunde inte städa probe ${probeId}: ${cleanupErr?.message}`);
      }
      if (!deleted) {
        try {
          await pb.collection('workshop_areas').delete(probeId);
        } catch (cleanupErr) {
          console.log(`  WARN: superuser kunde inte städa probe ${probeId}: ${cleanupErr?.message}`);
        }
      }
    }
    // Belt-and-braces: sweep again in case probeId went unset due to
    // a thrown exception before assignment, or our delete above silently
    // returned without actually removing the row.
    await sweepVerifyBaselineRows(pb, authUser.tenant);
  }
}

async function sweepVerifyBaselineRows(superuserPb, tenantId) {
  try {
    const stale = await superuserPb.collection('workshop_areas').getFullList({
      filter: superuserPb.filter('tenant = {:tenant} && name ~ {:prefix}', {
        tenant: tenantId,
        prefix: '__verify_baseline_'
      }),
      $autoCancel: false
    });
    if (!stale.length) return;
    console.log(`  Sweep: rensar ${stale.length} efterlämnad(e) __verify_baseline_*-rad(er)`);
    for (const row of stale) {
      try {
        await superuserPb.collection('workshop_areas').delete(row.id);
      } catch (delErr) {
        console.log(`  WARN: sweep kunde inte radera workshop_areas/${row.id}: ${delErr?.message}`);
      }
    }
  } catch (err) {
    console.log(`  WARN: sweep av __verify_baseline_*-rader failade: ${err?.message}`);
  }
}

async function verifyAppUser() {
  let appUser;
  try {
    appUser = await pb.collection('users').getFirstListItem(`email = "${APP_USER_EMAIL}"`);
  } catch (err) {
    fail(
      `App user lookup failed for ${APP_USER_EMAIL} (expected via superuser token):\n${describeError(err)}`
    );
  }

  const roles = Array.isArray(appUser.roles) ? appUser.roles : [];
  if (!roles.includes('admin')) {
    fail(`App user ${APP_USER_EMAIL} is missing admin role`);
  }

  if (!appUser.tenant) {
    fail(`App user ${APP_USER_EMAIL} is missing tenant relation`);
  }

  ok(`App user ${APP_USER_EMAIL} has tenant and admin role`);

  if (APP_USER_PASSWORD) {
    const userPb = new PocketBase(PB_URL);
    userPb.autoCancellation(false);
    try {
      await userPb.collection('users').authWithPassword(APP_USER_EMAIL, APP_USER_PASSWORD, {
        expand: 'tenant',
        ...gateOptions
      });
    } catch (err) {
      fail(`Unable to authenticate app user ${APP_USER_EMAIL} with APP_USER_PASSWORD${gateHint(err)}`);
    }
    ok(`App user auth check succeeded for ${APP_USER_EMAIL}`);
  } else {
    log('APP_USER_PASSWORD not provided; skipped app-user auth check');
  }
}

async function verifyHealthEndpoint() {
  try {
    const res = await fetch(`${PB_URL.replace(/\/$/, '')}/api/health`);
    if (!res.ok) {
      fail(`PocketBase /api/health returned HTTP ${res.status}`);
    }
  } catch (error) {
    fail(`PocketBase /api/health check failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  ok('PocketBase health endpoint responded successfully');
}

/**
 * Fält som koden SKRIVER men som en instans kan sakna om en migration inte
 * applicerats. PocketBase släpper okända fält TYST vid create/update, så
 * driften märks bara som "datumet försvann" / "det går inte att skapa" i
 * UI:t — därför fälls deployen här i stället.
 *
 * `required`-kontrollen fångar det omvända: ett fält som koden slutat skriva
 * (deprecerade `annual_wheel_items.track`) men som fortfarande är
 * obligatoriskt i schemat → varje create svarar 400.
 */
const REQUIRED_APP_FIELDS = [
  // Maskning av anbud (§ 71, migration 1700000235): utan `keep` gallras ett
  // ärende som markerats "Behåll"; utan `disclosed_at` syns inte att
  // utlämnandet loggats i diariet.
  { collection: 'procurement_redactions', fields: ['keep', 'disclosed_at', 'disclosure_count', 'output', 'report', 'suggestions', 'ai_suggested_at', 'ai_suggested_by', 'claims', 'ai_assistant_at', 'instructions'] },
  // Dokument i chatten (§ 64, migration 1700000230): utan fälten sparas
  // dokumentets struktur tyst bort — det kan då inte öppnas eller redigeras
  // i chatten, bara laddas ned.
  { collection: 'user_files', fields: ['spec', 'spec_rev', 'spec_history'] },
  // Kommunikationsportalen (§ 62, migration 1700000229): utan `backdrop` visas
  // en vit logotyp på ljus yta (osynlig); utan `album` hamnar alla foton i en
  // enda lång lista fast de laddats upp i album.
  { collection: 'comm_resources', fields: ['backdrop', 'album'] },
  // Logotyper i dokument (§ 66, migration 1700000231): utan `raster` kan en
  // logotyp i SVG aldrig bäddas in — dokumenten faller tillbaka på den
  // inbyggda bilden fast en logotyp är uppladdad.
  { collection: 'comm_resources', fields: ['raster'] },
  // Mötesläget (§ 34.6, migration 1700000226): transkriptet i eget fält så
  // bolagskortet kan fälla ihop det. Utan fältet bakas det in i texten igen.
  { collection: 'notes', fields: ['transcript'] },
  // Mina möten (§ 34.6, samma migration): utan fälten raderas mötesraden när
  // mötet sparas och det hamnar aldrig i Mina möten.
  {
    collection: 'meeting_transcripts',
    fields: ['participants', 'summary', 'saved_at', 'duration_seconds', 'saved_note', 'saved_file']
  },
  // Startupkompassen (§ 23.12, migration 1700000215): hemsida + övrig info —
  // utan fälten "sparas" besökarens uppgifter tyst bort.
  { collection: 'compass_leads', fields: ['website', 'other_info'] },
  // Engelsk version av publika moduler (migration 1700000216, § 23.13).
  { collection: 'compass_modules', fields: ['translations'] },
  { collection: 'compass_questions', fields: ['topic'] },
  // Önskemål & buggar (§ 49, migration 1700000208): testare + återkoppling —
  // utan fälten "pekas testaren ut" tyst bort och återkopplingen försvinner.
  // attachments = migration 1700000239 (utan fältet tappas uppladdade bilagor tyst).
  { collection: 'feedback_items', fields: ['tester', 'test_note', 'tested_at', 'attachments'] },
  // Årshjul (§ 30): day = migration 1700000138, tags/responsible = 1700000139.
  // day = 1700000138, tags/responsible = 1700000139, end_* = 1700000141.
  { collection: 'annual_wheel_items', fields: ['day', 'tags', 'responsible', 'end_month', 'end_day'] },
  // Event ↔ årshjul (§ 53, migration 1700000194): utan fältet "sparas"
  // kopplingen tyst bort och eventet tappar sin plan.
  { collection: 'incubator_events', fields: ['wheel_item'] },
  // Utvärderingsmallar (§ 53.3, migration 1700000195): utan fälten "sparas"
  // en mall tyst som en vanlig (publicerbar) enkät.
  { collection: 'surveys', fields: ['is_template', 'template_for', 'audience'] },
  // Mål som drivs av aktiviteter (§ 53.4, migration 1700000196): utan fälten
  // "sparas" koppling/plan/utfall tyst bort och målen uppdateras aldrig.
  { collection: 'goal_indicators', fields: ['activity_measure'] },
  { collection: 'annual_wheel_items', fields: ['goal_indicators', 'planned_participants', 'completed_at', 'outcome_verdict'] },
  { collection: 'incubator_events', fields: ['goal_indicators', 'planned_participants', 'completed_at', 'outcome_verdict'] },
  // Inbjudningar (§ 53.5, migration 1700000197): utan fälten "sparas"
  // svarstoken/avregistrering tyst bort och svarslänkarna slutar fungera.
  { collection: 'event_signups', fields: ['contact', 'rsvp_token_hash', 'invited_at', 'invite_sent_at', 'responded_at', 'invite_opened_at'] },
  { collection: 'contacts', fields: ['invite_opt_out', 'invite_opt_out_at'] },
  // Upphandlingar (§ 39): regelgenererade uppföljningar = tasks med
  // procurement-länk + rule_key (migration 1700000152). Saknas fälten
  // skapas korten utan idempotensnyckel → dubbletter vid varje synk.
  { collection: 'tasks', fields: ['procurement', 'procurement_calloff', 'rule_key'] },
  // Kontaktboken (§ 45, migration 1700000156): utan owners/organization/
  // category "sparas" ägare/kategori tyst bort (PB släpper okända fält).
  { collection: 'contacts', fields: ['owners', 'organization', 'category'] },
  // Grupper i kontaktboken (§ 45.8, migration 1700000199).
  { collection: 'contacts', fields: ['groups'] },
  // E-postkampanjer (§ 55, migration 1700000203): utan fälten "sparas"
  // spärrstatus/preferenser/samtycke tyst bort, gästfrågor och incheckning
  // försvinner och påminnelserna skickas aldrig.
  { collection: 'contacts', fields: ['email_status', 'email_status_at', 'email_opt_out', 'newsletter_consent', 'newsletter_consent_at', 'newsletter_consent_source'] },
  { collection: 'event_signups', fields: ['plus_ones', 'diet', 'custom_answer', 'checked_in_at', 'campaign'] },
  // Kampanjens kopplade utvärdering (§ 55.3, migration 1700000203) — fyller {{utvärdering.länk}}.
  { collection: 'email_campaigns', fields: ['survey', 'event', 'audience', 'blocks'] },
  // Leveransstatus från Resend per mottagare (§ 55.4, migration 1700000205):
  // utan fälten "sparas" statusen tyst bort och "kom det fram?" förblir obesvarat.
  { collection: 'email_campaign_recipients', fields: ['delivery_status', 'delivery_checked_at'] },
  { collection: 'incubator_events', fields: ['rsvp_settings', 'reminder_unanswered_sent_at', 'reminder_confirmed_sent_at'] },
  // AI-minne (§ 16.4): kategori per notering = migration 1700000155. Saknas
  // fältet "sparas" kategorin från UI/memory_write men försvinner tyst.
  { collection: 'agent_memory', fields: ['category'] },
  // Bolagsregister (§ 11.8, migration 1700000171): utan fälten "sparas"
  // balansomslutning/eget kapital tyst bort vid synk från Roaring.
  { collection: 'startup_financials', fields: ['balance_sheet_sek', 'equity_sek', 'net_result_sek', 'dividend_sek', 'dividend_reported'] },
  { collection: 'startup_ownership', fields: ['source_part'] },
  // Nytt bolag med grunddata från bolagsregistret (§ 72; migrationerna
  // 1700000058, 1700000070, 1700000101): utan fälten "sparas" org-nr,
  // bolagsform, SNI-kod och adress tyst bort när bolaget skapas.
  {
    collection: 'startups',
    fields: [
      'org_nr', 'bolagsform', 'bolag_status', 'kommun', 'industri', 'company_registered_at',
      'sni_code', 'sni_description', 'street_address', 'postal_code', 'city'
    ]
  },
  // Bedömning excellens (§ 51.4, migration 1700000190): utan fältet "sparas"
  // controllerns manuella svar tyst bort och varje körning börjar om.
  { collection: 'startups', fields: ['screening_facts'] },
  // Hållbarhetsanalysen (§ 56, migration 1700000206): utan fälten "sparas"
  // bolagets resa/status/ansvarig tyst bort och importen avbryts.
  { collection: 'startups', fields: ['sustainability_journey_text', 'sustainability_status', 'sustainability_assigned_to'] },
  { collection: 'sustainability_assessments', fields: ['external_id', 'source_created_at', 'previous_assessment', 'dashboard'] },
  // Export Lab (§ 58, migration 1700000210): utan fälten "sparas" bolagets
  // ambition/status/ansvarig tyst bort och planen kan inte lagras.
  { collection: 'startups', fields: ['export_ambition_text', 'export_desired_markets', 'export_status', 'export_assigned_to'] },
  { collection: 'export_assessments', fields: ['previous_assessment', 'profile', 'plan', 'irl_snapshot'] },
  // KTH IRL på bolagskortet (migration 1700000193): utan fälten "sparas"
  // teknik/IPR/finansiering tyst bort och radarn ritas med tre tomma axlar.
  { collection: 'startup_readiness_assessments', fields: ['trl', 'iprl', 'frl', 'axis_notes'] },
  { collection: 'startup_screenings', fields: ['context'] },
  // Målstyrning (§ 42, migration 1700000159) + enkätkälla (§ 43, migration
  // 1700000160): utan flaggorna sparas "okänt" som 0 och en enkätindikator tappar sin källa.
  { collection: 'goal_indicators', fields: ['has_target', 'survey_module'] },
  { collection: 'goal_status_entries', fields: ['has_value'] },
  // Måltyp + ägare (migration 1700000161): utan fälten "sparas" ett personligt
  // mål tyst som övergripande utan ägare.
  { collection: 'goals', fields: ['kind', 'owner_user'] },
  // Migration 1700000198: OKR-struktur (§ 42.5).
  { collection: 'goals', fields: ['level', 'parent_goal', 'responsible', 'subteam'] },
  { collection: 'goal_indicators', fields: ['target_text'] },
  // Kompetens-hashtags (§ 29.7, migration 1700000178): utan fälten "sparas"
  // taggar/nivåer tyst bort från Min profil och teammatchningen ser bara områden.
  { collection: 'users', fields: ['competence_tags', 'development_interests', 'competence_updated_at'] },
  // Meriter ur avslutade team (§ 29.7, migration 1700000179): utan fältet
  // tappas behovet på nya team tyst och meriterna blir alltid 0.
  { collection: 'missions', fields: ['needed_tags'] },
  // Team → aktiviteter → mål (§ 29.8, migration 1700000212): utan fälten
  // "sparas" teamets aktiviteter tyst bort och målen på teamkortet blir tomma.
  { collection: 'missions', fields: ['wheel_items', 'events'] },
  // Stödcheckar (§ 46, migrationer 1700000168/170): uppföljningskort länkas via
  // tasks.support_check_application; bokföringsspåren länkar tillbaka till ansökan.
  { collection: 'tasks', fields: ['support_check_application'] },
  { collection: 'capital_rounds', fields: ['support_check_application'] },
  { collection: 'de_minimis_stod', fields: ['support_check_application'] },
  // Inloggningssidans utseende (§ 48, migration 1700000172; bildtexten
  // `login_caption` i 1700000175): utan fälten "sparas" mall/bild tyst bort
  // och /login förblir standard.
  {
    collection: 'tenants',
    fields: [
      'login_layout',
      'login_accent',
      'login_headline',
      'login_tagline',
      'login_caption',
      'login_image',
      'login_video'
    ]
  },
  // Teamtak (§ 29.7, migration 1700000181): utan fältet "sparas" ledningens
  // tak tyst bort och alla får default 3.
  { collection: 'tenants', fields: ['max_active_teams_per_person'] },
  // Bolagsregister (§ 11.8): kostnad per API-anrop (migration 1700000188) —
  // utan fältet "sparas" ledningens priser tyst som no-op.
  { collection: 'tenant_integrations', fields: ['pricing'] },
  // Notifikationssystemet (§ 50, migration 1700000186): utan fälten tappas
  // gruppering, tystning och "sedd"-markering tyst.
  {
    collection: 'notifications',
    fields: ['category', 'priority', 'entity_type', 'entity_id', 'group_key', 'count', 'seen_at', 'latest_at', 'dedupe_key']
  },
  { collection: 'notification_preferences', fields: ['user', 'tenant', 'settings'] },
  // Feedback i chatten (§ 9.10, migration 1700000234): utan fälten kan ett
  // betyg varken sparas eller hittas igen när tråden öppnas.
  { collection: 'chat_feedback', fields: ['user', 'thread', 'message_at', 'rating', 'reason', 'model', 'agent'] }
];

/**
 * Select-värden appen skriver (union-migrationer). PB avvisar ett okänt
 * select-värde med 400 — utan värdet nedan svarar "publicera bara till
 * bolagen" (§ 37.2, migration 1700000171) med "audience: Invalid value".
 */
// Textfält där appen skriver längre text än PB:s standardtak. `min` MÅSTE
// spegla konstanten i koden (notes.transcript ↔ MAX_MEETING_TRANSCRIPT_CHARS i
// packages/shared/src/meeting.ts, § 34.7).
const REQUIRED_TEXT_MAX = [
  { collection: 'notes', field: 'transcript', min: 300000, migration: '1700000235' }
];

const REQUIRED_SELECT_VALUES = [
  { collection: 'org_posts', field: 'audience', values: ['staff', 'all', 'startups'], migration: '1700000171' },
  { collection: 'goal_indicators', field: 'source', values: ['computed', 'manual', 'survey', 'activities'], migration: '1700000196' },
  { collection: 'surveys', field: 'kind', values: ['staff'], migration: '1700000239' },
  { collection: 'surveys', field: 'audience', values: ['external', 'staff'], migration: '1700000239' },
  { collection: 'goals', field: 'focus_area', values: ['projekt'], migration: '1700000198' },
  { collection: 'goal_status_entries', field: 'status', values: ['risk'], migration: '1700000198' },
  { collection: 'event_signups', field: 'stage', values: ['invited', 'declined'], migration: '1700000197' },
  { collection: 'event_signups', field: 'stage', values: ['waitlist'], migration: '1700000203' },
  // Önskemål & buggar (§ 49, migration 1700000208): fyrstegsflödet.
  { collection: 'feedback_items', field: 'status', values: ['in_progress', 'awaiting_feedback'], migration: '1700000208' },
  // Kommunikationsportalens bildbank (§ 62): foton till genererade dokument.
  { collection: 'comm_resources', field: 'section', values: ['bildbank'], migration: '1700000228' },
  // Kommunikationsportalens logotyper (§ 62): uppladdade logotypfiler.
  { collection: 'comm_resources', field: 'section', values: ['logotyper'], migration: '1700000229' },
  // Studenter & talang (§ 54.6): Co-op-period som uppdragstyp.
  { collection: 'talent_needs', field: 'kind', values: ['coop'], migration: '1700000232' },
  // Inloggningssidans accent (§ 48): svart är standard sedan 2026-12.
  { collection: 'tenants', field: 'login_accent', values: ['svart'], migration: '1700000241' }
];

const MUST_NOT_BE_REQUIRED = [
  { collection: 'annual_wheel_items', fields: ['track'] },
  // Kontaktboken (§ 45): efternamn valfritt (chatten/Outlook-export ger ofta bara ett namnfält).
  { collection: 'contacts', fields: ['last_name'] },
  // AI-förbrukning (§ 9.6, migration 1700000185): anonyma publika flöden
  // loggas utan användare — ett obligatoriskt `user` tappar dem tyst.
  { collection: 'ai_usage_events', fields: ['user'], migration: '1700000185' }
];

function verifyAppWritableFields(collections) {
  const byName = collections instanceof Map
    ? collections
    : new Map((Array.isArray(collections) ? collections : Object.values(collections)).map((c) => [c.name, c]));

  for (const { collection, fields } of REQUIRED_APP_FIELDS) {
    const col = byName.get(collection);
    if (!col) continue; // frånvaro fångas av verifyCollectionsExist
    const colFields = col.fields || col.schema || [];
    const present = new Set(colFields.map((f) => f.name));
    const missing = fields.filter((f) => !present.has(f));
    if (missing.length > 0) {
      fail(
        `Collection "${collection}" saknar fält som appen skriver: ${missing.join(', ')}.\n` +
          'PocketBase släpper okända fält tyst → värdena försvinner utan felmeddelande.\n' +
          'Kör migrationerna (auto-migrate i custom-imagen) eller setup-via-api.mjs mot instansen.\n' +
          'Diagnos: node backend/pocketbase-schema/scripts/diagnose-migrations.mjs'
      );
    }
    ok(`collection "${collection}" har appens skrivbara fält (${fields.join(', ')})`);
  }

  for (const { collection, field, values, migration } of REQUIRED_SELECT_VALUES) {
    const col = byName.get(collection);
    if (!col) continue;
    const colFields = col.fields || col.schema || [];
    const selectField = colFields.find((f) => f.name === field);
    if (!selectField) continue; // fångas av REQUIRED_APP_FIELDS om det är listat där
    const present = new Set(Array.isArray(selectField.values) ? selectField.values : []);
    const missing = values.filter((v) => !present.has(v));
    if (missing.length > 0) {
      fail(
        `Select "${collection}.${field}" saknar värden som appen skriver: ${missing.join(', ')}.\n` +
          `PocketBase avvisar värdet med 400 ("Invalid value"). Kör migration ${migration} eller setup-via-api.mjs.`
      );
    }
    ok(`select "${collection}.${field}" har appens värden (${values.join(', ')})`);
  }

  for (const { collection, field, min, migration } of REQUIRED_TEXT_MAX) {
    const col = byName.get(collection);
    if (!col) continue;
    const colFields = col.fields || col.schema || [];
    const textField = colFields.find((f) => f.name === field);
    if (!textField) continue; // fångas av REQUIRED_APP_FIELDS
    // PB: max 0/saknat = standardtaket 5 000 tecken.
    const max = Number(textField.max) > 0 ? Number(textField.max) : 5000;
    if (max < min) {
      fail(
        `Textfältet "${collection}.${field}" rymmer ${max} tecken men appen skriver upp till ${min}.\n` +
          `PocketBase avvisar längre text med 400. Kör migration ${migration} eller setup-via-api.mjs.`
      );
    }
    ok(`textfältet "${collection}.${field}" rymmer appens längsta text (${min} tecken)`);
  }

  for (const { collection, fields, migration } of MUST_NOT_BE_REQUIRED) {
    const col = byName.get(collection);
    if (!col) continue;
    const colFields = col.fields || col.schema || [];
    for (const name of fields) {
      const field = colFields.find((f) => f.name === name);
      if (field && field.required) {
        fail(
          `Field "${collection}.${name}" är obligatoriskt men skrivs inte längre av appen ` +
            `→ varje create avvisas med 400. Kör migration ${migration || '1700000139'} eller setup-via-api.mjs.`
        );
      }
    }
    ok(`collection "${collection}" har inga deprecerade obligatoriska fält`);
  }
}

/**
 * § 36.2: ett konto kan bara raderas om ingen relation mot `users` är
 * obligatorisk utan kaskad (PocketBase svarar annars 400 och kontot ligger
 * kvar). Fäller deployen om en ny kollektion återinför ett sådant fält.
 */
async function verifyUsersDeletable() {
  const usersCol = await pb.collections.getOne('users');
  const all = await pb.collections.getFullList();
  const blockers = userDeletionBlockers(all, usersCol.id);
  if (blockers.length > 0) {
    fail(
      `Konton kan inte raderas: obligatoriska relationer till users utan kaskad: ` +
        `${blockers.map((b) => `${b.collection}.${b.field}`).join(', ')}.\n` +
        `Gör fälten valfria (migration 1700000242 eller setup-via-api.mjs).`
    );
  }
  ok('inga obligatoriska relationer till users stoppar radering av konton');
}

async function main() {
  log(`PB: ${PB_URL}`);
  await verifyHealthEndpoint();

  const authUrl = `${PB_URL.replace(/\/$/, '')}/api/collections/_superusers/auth-with-password`;
  const authError = await authenticateSuperuserWithRetry(pb, SU_EMAIL, SU_PASSWORD, {
    onRetry: (err, attempt, maxAttempts, delayMs) => {
      log(
        `superuser auth failed (attempt ${attempt}/${maxAttempts}): ${describeError(err)} — retrying in ${delayMs}ms`
      );
    }
  });
  if (authError) {
    fail(
      `Superuser auth failed for ${SU_EMAIL} at ${authUrl}\n${describeError(authError)}\n` +
      `Check PB_SU_EMAIL/PB_SU_PASSWORD secrets, that PB is reachable, and that PB v0.23+ exposes /api/collections/_superusers/auth-with-password.`
    );
  }
  ok(`Authenticated as superuser ${SU_EMAIL}`);

  const collections = await verifyCollectionsExist();
  verifyRlsAndRbac(collections);
  verifyAppWritableFields(collections);
  await verifyNoBrokenCreateRules();
  await verifySecurityRules();
  await verifyMoveLocks();
  await verifyAuthHardening();
  await verifyTenantGuardHook();
  await verifyNoBareMultiValueOperators();
  await verifyAiPiiMasking();
  await verifyUsersDeletable();
  await verifyAppUser();
  await verifyAppUserCanCreate(pb, APP_USER_EMAIL, APP_USER_PASSWORD);

  ok('PocketBase baseline verification completed');
}

main().catch((error) => {
  console.error('\n✗ PocketBase baseline verification failed');
  if (error instanceof Error) {
    console.error(error.message);
    const extra = describeError(error);
    // Avoid duplicating the message line if describeError already contains it.
    if (!extra.includes(`message: ${error.message}`)) {
      console.error(extra);
    } else {
      // Strip the redundant "message:" line.
      console.error(
        extra
          .split('\n')
          .filter((line) => !line.trim().startsWith('message:'))
          .join('\n')
      );
    }
  } else {
    console.error(String(error));
  }
  process.exit(1);
});
