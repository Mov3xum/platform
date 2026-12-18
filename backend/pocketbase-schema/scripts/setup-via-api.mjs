#!/usr/bin/env node
/**
 * One-shot setup script: connects to a running PocketBase v0.23+ instance
 * as superuser and creates all collections, the Movexum tenant, and the
 * Hampus app-user. Use this when migrations can't run via PB's startup
 * (e.g. PB is deployed from a raw image without the migrations Dockerfile).
 *
 * Covers core schema bootstrap for tenants, users, startups, partners,
 * activities/tools/workshops and syncs critical tenant fields/rules used by
 * the web settings pages (e.g. disabled modules and logos).
 *
 * Idempotent: skips collections/records that already exist.
 *
 * Usage:
 *   PB_URL='https://your-pb-domain' \
 *   PB_SU_EMAIL='hampus@movexum.se' \
 *   PB_SU_PASSWORD='<your superuser password>' \
 *   # Optional when app-user already exists:
 *   APP_USER_PASSWORD='<password for app login (required only if user is missing)>' \
 *   node backend/pocketbase-schema/scripts/setup-via-api.mjs
 *
 * After it finishes you can log into the Next.js app at /login with
 * hampus@movexum.se + APP_USER_PASSWORD (om kontot behöver skapas).
 */

import PocketBase from 'pocketbase';
import { authenticateSuperuserWithRetry } from './lib/pb-auth-retry.mjs';
import {
  SECURITY_RULES,
  PROTECTED_FILE_FIELDS,
  withMoveLocks,
  desiredRateLimits,
  hasUserAuthTokenDuration,
  USER_AUTH_TOKEN_DURATION_S,
  hasSuperuserRateLimit
} from './security-rules.mjs';
import { userDeletionBlockers } from './lib/user-erasure.mjs';

const PB_URL_RAW = process.env.PB_URL;
const SU_EMAIL = process.env.PB_SU_EMAIL;
const SU_PASSWORD = process.env.PB_SU_PASSWORD;
const APP_USER_PASSWORD = process.env.APP_USER_PASSWORD;

const APP_USER_EMAIL = 'hampus@movexum.se';
const APP_USER_NAME = 'Hampus Granström';

if (!PB_URL_RAW || !SU_EMAIL || !SU_PASSWORD) {
  console.error('Missing env vars. Required: PB_URL, PB_SU_EMAIL, PB_SU_PASSWORD');
  process.exit(1);
}

const log = (...a) => console.log('•', ...a);
const ok = (...a) => console.log('✓', ...a);
const warn = (...a) => console.log('!', ...a);

function describeError(err) {
  if (!err) return 'Unknown error';
  const parts = [];
  if (typeof err.status === 'number') {
    parts.push(`status=${err.status}`);
  }
  if (typeof err.message === 'string' && err.message.trim()) {
    parts.push(err.message.trim());
  }
  if (typeof err.response?.message === 'string' && err.response.message.trim()) {
    parts.push(`response.message=${err.response.message.trim()}`);
  }
  if (err.originalError?.message) {
    parts.push(`cause=${err.originalError.message}`);
  }
  return parts.length > 0 ? parts.join(' | ') : String(err);
}

function containsErrorCode(value, expectedCode, seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  if (value.code === expectedCode) return true;
  return Object.values(value).some((nested) => containsErrorCode(nested, expectedCode, seen));
}

// Normalisera defensivt:
// - Behåll explicit schema (http/https) från PB_URL.
// - Lägg bara till schema om det saknas.
// Detta behövs eftersom vissa Coolify-resurser exponeras på http och
// tidigare tvångskonvertering till https gav falska 503 i CI.
function normalizePbUrl(raw) {
  let url = String(raw).trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(url)) {
    warn('PB_URL saknar protokoll — prependar http://');
    url = 'http://' + url;
  }
  return url;
}

const PB_URL = normalizePbUrl(PB_URL_RAW);

const pb = new PocketBase(PB_URL);
pb.autoCancellation(false);

const relationTargetCache = new Map();

function normalizeSelectFields(fields, context = 'collection') {
  return (fields || []).map((field) => {
    if (field?.type !== 'select') return field;
    const valuesCount = Array.isArray(field.values) ? field.values.length : 0;
    if (typeof field.maxSelect !== 'number' || valuesCount === 0) return field;
    if (field.maxSelect <= valuesCount) return field;
    warn(
      `${context}.${field.name}: maxSelect=${field.maxSelect} > values=${valuesCount} — justerar maxSelect till ${valuesCount}`
    );
    return { ...field, maxSelect: valuesCount };
  });
}

async function resolveRelationCollectionId(rawTarget, context, fieldName) {
  if (typeof rawTarget !== 'string' || rawTarget.trim().length === 0) {
    return rawTarget;
  }

  if (relationTargetCache.has(rawTarget)) {
    return relationTargetCache.get(rawTarget);
  }

  const candidates = [rawTarget];
  if (rawTarget.endsWith('_collection')) {
    candidates.push(rawTarget.replace(/_collection$/, ''));
  }

  for (const candidate of candidates) {
    try {
      const col = await pb.collections.getOne(candidate);
      relationTargetCache.set(rawTarget, col.id);
      if (candidate !== rawTarget) {
        warn(
          `${context}.${fieldName}: relation target "${rawTarget}" mapped to existing collection "${col.name}" (${col.id})`
        );
      }
      return col.id;
    } catch {
      // try next candidate
    }
  }

  warn(`${context}.${fieldName}: kunde inte resolve:a relation target "${rawTarget}"`);
  return rawTarget;
}

async function normalizeFields(fields, context = 'collection') {
  const selected = normalizeSelectFields(fields, context);
  const resolved = [];

  for (const field of selected) {
    if (field?.type !== 'relation') {
      resolved.push(field);
      continue;
    }

    const resolvedCollectionId = await resolveRelationCollectionId(field.collectionId, context, field.name);
    resolved.push({ ...field, collectionId: resolvedCollectionId });
  }

  return resolved;
}

async function findExistingCollection(definition) {
  const candidates = [definition?.name, definition?.id].filter(Boolean);

  for (const candidate of candidates) {
    try {
      return await pb.collections.getOne(candidate);
    } catch (err) {
      if (err?.status !== 404) throw err;
    }
  }

  return null;
}

function isAlreadyExistingCollectionError(err) {
  if (err?.status !== 400) return false;
  const data = err?.response?.data || err?.data?.data || {};
  const nameCode = data?.name?.code;
  const idCode = data?.id?.code;
  return (
    nameCode === 'validation_collection_name_exists' ||
    idCode === 'validation_invalid_or_existing_id'
  );
}

// Kollektioner vars relationsmål inte finns ännu (tom instans där defs:en
// ligger före målets def i filen). Skapas i ett andra pass före seedningen.
const deferredCollections = [];
const deferredPatches = [];

function isMissingRelationCollectionError(err) {
  const fields = err?.response?.data?.fields ?? err?.data?.data?.fields;
  if (!fields || typeof fields !== 'object') return false;
  return Object.values(fields).some((f) => f?.collectionId?.code === 'validation_field_relation_missing_collection');
}

async function ensureCollection(definition, { allowDefer = true } = {}) {
  const normalizedDefinition = {
    ...definition,
    fields: await normalizeFields(definition.fields, definition.name)
  };
  // De härdade reglerna (§ 21.8, SECURITY_RULES) och flyttlåsen gäller redan
  // här. Tidigare skrev varje sync först definitionens lösare regler (t.ex.
  // tools.updateRule utan rollkrav) och rättade dem först i sista steget — ett
  // fönster på några sekunder per deploy där sårbarheten var öppen.
  // Härdade createRules gäller också direkt (FORCE_CREATE_RULES-passen sätter
  // dem igen senare; övriga createRules lämnas åt dem).
  const hardened = SECURITY_RULES[definition.name] || {};
  for (const key of ['listRule', 'viewRule', 'createRule', 'updateRule', 'deleteRule']) {
    if (Object.prototype.hasOwnProperty.call(hardened, key)) normalizedDefinition[key] = hardened[key];
  }
  if ((definition.type ?? 'base') === 'base') {
    const defFieldNames = (normalizedDefinition.fields || []).map((f) => f?.name).filter(Boolean);
    normalizedDefinition.updateRule = withMoveLocks(normalizedDefinition.updateRule, defFieldNames);
  }

  try {
    const existing = await findExistingCollection(definition);
    if (existing) {
      const existingNames = (existing.fields || []).map((f) => f.name);
      const desiredRules = {
        listRule: normalizedDefinition.listRule ?? null,
        viewRule: normalizedDefinition.viewRule ?? null,
        createRule: normalizedDefinition.createRule ?? null,
        updateRule:
          existing.type === 'base'
            ? withMoveLocks(normalizedDefinition.updateRule ?? null, [
                ...existingNames,
                ...(normalizedDefinition.fields || []).map((f) => f?.name).filter(Boolean)
              ]) ?? null
            : normalizedDefinition.updateRule ?? null,
        deleteRule: normalizedDefinition.deleteRule ?? null
      };
      const needsRuleSync =
        (existing.listRule ?? null) !== desiredRules.listRule ||
        (existing.viewRule ?? null) !== desiredRules.viewRule ||
        (existing.createRule ?? null) !== desiredRules.createRule ||
        (existing.updateRule ?? null) !== desiredRules.updateRule ||
        (existing.deleteRule ?? null) !== desiredRules.deleteRule;

      // Detect fields present in the desired definition but missing from the
      // existing collection. This can happen when a migration adds a new field
      // AFTER the collection was first created (e.g. migration 1700000092 adds
      // `user` to `event_signups`). Rules that reference such a field will be
      // rejected with HTTP 400 unless the field is added first.
      const existingFieldNames = new Set((existing.fields || []).map((f) => f.name));
      const missingFields = (normalizedDefinition.fields || []).filter(
        (f) => f && f.name && !existingFieldNames.has(f.name)
      );
      const needsFieldSync = missingFields.length > 0;

      if (needsRuleSync || needsFieldSync) {
        // When adding missing fields we must send the full fields array
        // (existing + new) because PocketBase replaces the array on update.
        const updatePayload = { ...desiredRules };
        if (needsFieldSync) {
          updatePayload.fields = [...(existing.fields || []), ...missingFields];
        }
        try {
          await pb.collections.update(definition.name, updatePayload);
        } catch (err) {
          const what = needsFieldSync && needsRuleSync ? 'field+rule-sync' : needsFieldSync ? 'field-sync' : 'rule-sync';
          throw new Error(`collection "${definition.name}" ${what} failed: ${describeError(err)}`);
        }
        if (needsFieldSync && needsRuleSync) {
          ok(`collection "${definition.name}" finns redan — fält och regler synkade`);
        } else if (needsFieldSync) {
          ok(`collection "${definition.name}" finns redan — fält synkade`);
        } else {
          ok(`collection "${definition.name}" finns redan — regler synkade`);
        }
        return;
      }

      warn(`collection "${definition.name}" finns redan — hoppar över`);
      return;
    }
  } catch (e) {
    throw e;
  }

  // PB avvisar en relation som pekar på kollektionen själv vid create
  // ("The relation collection doesn't exist") — skapa utan self-relationerna
  // och lägg dem till direkt efteråt när id:t finns.
  const selfRefs = new Set([definition.id, definition.name].filter(Boolean));
  const selfRelationFields = (normalizedDefinition.fields || []).filter(
    (f) => f?.type === 'relation' && selfRefs.has(f.collectionId)
  );
  const createPayload = selfRelationFields.length
    ? { ...normalizedDefinition, fields: (normalizedDefinition.fields || []).filter((f) => !selfRelationFields.includes(f)) }
    : normalizedDefinition;

  try {
    const created = await pb.collections.create(createPayload);
    if (selfRelationFields.length) {
      await pb.collections.update(created.id, {
        fields: [...(created.fields || []), ...selfRelationFields.map((f) => ({ ...f, collectionId: created.id }))]
      });
    }
  } catch (err) {
    // Idempotency guard: in some environments the pre-check can miss an
    // already existing collection and create then returns name/id conflict.
    // Treat that as "already exists" instead of hard-failing sync.
    if (isAlreadyExistingCollectionError(err)) {
      const existing = await findExistingCollection(definition);
      if (existing) {
        warn(`collection "${definition.name}" finns redan (upptäckt vid create) — fortsätter`);
        return;
      }
    }
    if (allowDefer && isMissingRelationCollectionError(err)) {
      deferredCollections.push(definition);
      warn(`collection "${definition.name}" refererar en kollektion som inte finns ännu — skapas i andra passet`);
      return;
    }
    console.error(
      `\n✗ create collection failed: ${definition.name}\n` +
      `${describeError(err)}\n` +
      `Relation fields: ${JSON.stringify((normalizedDefinition.fields || []).filter((f) => f?.type === 'relation').map((f) => ({ name: f.name, collectionId: f.collectionId })))}\n`
    );
    throw err;
  }
  ok(`collection "${definition.name}" skapad`);
  await drainDeferredCollections();
}

// Försök skapa uppskjutna kollektioner så snart en ny kollektion finns —
// deras relationsmål kan ha kommit på plats. Ingen rekursion (flaggan).
let drainingDeferred = false;
async function drainDeferredCollections() {
  if (drainingDeferred || deferredCollections.length === 0) return;
  drainingDeferred = true;
  try {
    let progress = true;
    while (progress && deferredCollections.length > 0) {
      const batch = deferredCollections.splice(0, deferredCollections.length);
      for (const definition of batch) await ensureCollection(definition);
      progress = deferredCollections.length < batch.length;
    }
    if (deferredPatches.length > 0 && deferredCollections.length === 0) {
      for (const replay of deferredPatches.splice(0, deferredPatches.length)) await replay();
    }
  } finally {
    drainingDeferred = false;
  }
}

async function patchUsersCollectionInner(addFields, ruleUpdates = {}) {
  const users = await pb.collections.getOne('users');
  const existingNames = new Set((users.fields || []).map((f) => f.name));
  const newFields = addFields.filter((f) => !existingNames.has(f.name));
  if (newFields.length === 0 && Object.keys(ruleUpdates).length === 0) {
    warn('users-collectionen redan utökad — hoppar över');
    return;
  }
  await pb.collections.update('users', {
    fields: await normalizeFields([...users.fields, ...newFields], 'users'),
    ...ruleUpdates
  });
  ok(`users uppdaterad (+${newFields.length} fält${Object.keys(ruleUpdates).length ? ', regler' : ''})`);
}

async function patchTenantsCollectionInner(addFields, ruleUpdates = {}) {
  const tenants = await pb.collections.getOne('tenants');
  const existingNames = new Set((tenants.fields || []).map((f) => f.name));
  const newFields = addFields.filter((f) => !existingNames.has(f.name));
  if (newFields.length === 0 && Object.keys(ruleUpdates).length === 0) {
    warn('tenants-collectionen redan utökad — hoppar över');
    return;
  }
  await pb.collections.update('tenants', {
    fields: await normalizeFields([...tenants.fields, ...newFields], 'tenants'),
    ...ruleUpdates
  });
  ok(`tenants uppdaterad (+${newFields.length} fält${Object.keys(ruleUpdates).length ? ', regler' : ''})`);
}

async function patchActivitiesCollectionInner(addFields) {
  const activities = await pb.collections.getOne('activities');
  const existingNames = new Set((activities.fields || []).map((f) => f.name));
  const newFields = addFields.filter((f) => !existingNames.has(f.name));
  if (newFields.length === 0) {
    warn('activities-collectionen redan utökad — hoppar över');
    return;
  }
  await pb.collections.update('activities', {
    fields: await normalizeFields([...activities.fields, ...newFields], 'activities')
  });
  ok(`activities uppdaterad (+${newFields.length} fält)`);
}

async function patchToolRunsCollectionInner(addFields, fieldUpdates = {}) {
  // Generic helper for extending tool_runs:
  //  - addFields: new fields appended if absent (idempotent by name)
  //  - fieldUpdates: { fieldName: { required?: boolean, ... } } — flips
  //    properties on existing fields (used to make `tool` optional once
  //    connector-chats can write rows without a parent tool).
  const toolRuns = await pb.collections.getOne('tool_runs');
  const fields = [...(toolRuns.fields || [])];
  const existingNames = new Set(fields.map((f) => f.name));
  const newFields = addFields.filter((f) => !existingNames.has(f.name));

  let touched = false;
  for (const [name, patch] of Object.entries(fieldUpdates)) {
    const idx = fields.findIndex((f) => f.name === name);
    if (idx === -1) continue;
    let changed = false;
    for (const [k, v] of Object.entries(patch)) {
      if (JSON.stringify(fields[idx][k]) !== JSON.stringify(v)) {
        fields[idx] = { ...fields[idx], [k]: v };
        changed = true;
      }
    }
    if (changed) touched = true;
  }

  if (newFields.length === 0 && !touched) {
    warn('tool_runs-collectionen redan utökad — hoppar över');
    return;
  }

  await pb.collections.update('tool_runs', {
    fields: await normalizeFields([...fields, ...newFields], 'tool_runs')
  });
  ok(
    `tool_runs uppdaterad (+${newFields.length} fält` +
      (touched ? `, ${Object.keys(fieldUpdates).length} fält-patches` : '') +
      ')'
  );
}

// Generic patch helper for any collection. Same shape as
// patchToolRunsCollection but takes collection name as a parameter.
// Used by all the *Collection-patches at the bottom of the file.
async function patchUsersCollection(...args) {
  try {
    await patchUsersCollectionInner(...args);
  } catch (err) {
    if (isMissingRelationCollectionError(err)) {
      deferredPatches.push(() => patchUsersCollectionInner(...args));
      warn(`patchUsersCollection: patch refererar en kollektion som inte finns ännu — görs om i andra passet`);
      return;
    }
    throw err;
  }
}

async function patchTenantsCollection(...args) {
  try {
    await patchTenantsCollectionInner(...args);
  } catch (err) {
    if (isMissingRelationCollectionError(err)) {
      deferredPatches.push(() => patchTenantsCollectionInner(...args));
      warn(`patchTenantsCollection: patch refererar en kollektion som inte finns ännu — görs om i andra passet`);
      return;
    }
    throw err;
  }
}

async function patchActivitiesCollection(...args) {
  try {
    await patchActivitiesCollectionInner(...args);
  } catch (err) {
    if (isMissingRelationCollectionError(err)) {
      deferredPatches.push(() => patchActivitiesCollectionInner(...args));
      warn(`patchActivitiesCollection: patch refererar en kollektion som inte finns ännu — görs om i andra passet`);
      return;
    }
    throw err;
  }
}

async function patchToolRunsCollection(...args) {
  try {
    await patchToolRunsCollectionInner(...args);
  } catch (err) {
    if (isMissingRelationCollectionError(err)) {
      deferredPatches.push(() => patchToolRunsCollectionInner(...args));
      warn(`patchToolRunsCollection: patch refererar en kollektion som inte finns ännu — görs om i andra passet`);
      return;
    }
    throw err;
  }
}

async function patchCollection(name, addFields = [], fieldUpdates = {}) {
  let collection;
  try {
    collection = await pb.collections.getOne(name);
  } catch (err) {
    // En tom instans (lokal dev, ny miljö) saknar kollektionen tills dess
    // ensureCollection körts längre ned — defs där bär redan patch-fälten,
    // så hoppa över i stället för att fälla hela bootstrapen.
    if (err?.status === 404) {
      warn(`${name} finns inte ännu — patch hoppas över (skapas av ensureCollection)`);
      return;
    }
    throw err;
  }
  const fields = [...(collection.fields || [])];
  const existingNames = new Set(fields.map((f) => f.name));
  const newFields = addFields.filter((f) => !existingNames.has(f.name));

  let touched = false;
  for (const [fname, patch] of Object.entries(fieldUpdates)) {
    const idx = fields.findIndex((f) => f.name === fname);
    if (idx === -1) continue;
    for (const [k, v] of Object.entries(patch)) {
      if (JSON.stringify(fields[idx][k]) !== JSON.stringify(v)) {
        fields[idx] = { ...fields[idx], [k]: v };
        touched = true;
      }
    }
  }

  if (newFields.length === 0 && !touched) {
    warn(`${name} redan i synk — hoppar över`);
    return;
  }

  try {
    await pb.collections.update(name, {
      fields: await normalizeFields([...fields, ...newFields], name)
    });
  } catch (err) {
    if (isMissingRelationCollectionError(err)) {
      deferredPatches.push(() => patchCollection(name, addFields, fieldUpdates));
      warn(`${name}: patch refererar en kollektion som inte finns ännu — görs om i andra passet`);
      return;
    }
    throw err;
  }
  ok(`${name} uppdaterad (+${newFields.length} fält, ${Object.keys(fieldUpdates).length} patches)`);
}

async function patchActivitiesKindValues(addValues) {
  const activities = await pb.collections.getOne('activities');
  const kindField = (activities.fields || []).find((f) => f.name === 'kind');
  if (!kindField) {
    warn('activities "kind"-fält saknas — hoppar över kind-patch');
    return;
  }
  const existing = new Set(kindField.values || []);
  const toAdd = addValues.filter((v) => !existing.has(v));
  if (toAdd.length === 0) {
    warn('activities "kind"-värden redan uppdaterade — hoppar över');
    return;
  }
  kindField.values = [...(kindField.values || []), ...toAdd];
  await pb.collections.update('activities', { fields: activities.fields });
  ok(`activities "kind" uppdaterad (+${toAdd.join(', ')})`);
}

async function ensureRecord(collection, filter, data) {
  try {
    const existing = await pb.collection(collection).getFirstListItem(filter);
    warn(`record i "${collection}" matchar redan filter (${filter}) — hoppar över`);
    return existing;
  } catch (e) {
    if (e?.status !== 404) throw e;
  }
  const created = await pb.collection(collection).create(data);
  ok(`record skapad i "${collection}"`);
  return created;
}

async function ensureAppUser(tenantId) {
  try {
    const existing = await pb.collection('users').getFirstListItem(`email = "${APP_USER_EMAIL}"`);
    const currentRoles = Array.isArray(existing.roles) ? existing.roles : [];
    const nextRoles = currentRoles.includes('admin') ? currentRoles : [...currentRoles, 'admin'];
    const needsUpdate =
      existing.tenant !== tenantId ||
      !currentRoles.includes('admin') ||
      existing.display_name !== APP_USER_NAME;

    if (needsUpdate) {
      await pb.collection('users').update(existing.id, {
        tenant: tenantId,
        roles: nextRoles,
        display_name: APP_USER_NAME,
        verified: true
      });
      ok(`app-user "${APP_USER_EMAIL}" uppdaterad (tenant/roller/profil)`);
      const refreshed = await pb.collection('users').getOne(existing.id);
      return refreshed;
    }

    warn(`app-user "${APP_USER_EMAIL}" finns redan och är korrekt — hoppar över`);
    return existing;
  } catch (e) {
    if (e?.status !== 404) throw e;
  }

  if (!APP_USER_PASSWORD) {
    throw new Error(
      `APP_USER_PASSWORD saknas och app-user "${APP_USER_EMAIL}" finns inte. Ange APP_USER_PASSWORD för att skapa kontot.`
    );
  }

  const created = await pb.collection('users').create({
    email: APP_USER_EMAIL,
    emailVisibility: true,
    verified: true,
    password: APP_USER_PASSWORD,
    passwordConfirm: APP_USER_PASSWORD,
    tenant: tenantId,
    roles: ['admin'],
    display_name: APP_USER_NAME
  });
  ok(`app-user "${APP_USER_EMAIL}" skapad`);
  return created;
}

// ----------------------------------------------------------------------------
// Common rule expressions
// ----------------------------------------------------------------------------
const ANY_AUTH = '@request.auth.id != ""';
// users.updateRule — speglar migration 1700000174 (fältlåst självservice).
const USERS_LOCKED_SELF_UPDATE_FIELDS = [
  'roles', 'tenant', 'linked_startups', 'enabled_modules', 'disabled_modules', 'verified', 'email', 'emailVisibility'
];
const USERS_SELF_UPDATE_RULE =
  '@request.auth.id = id && ' + USERS_LOCKED_SELF_UPDATE_FIELDS.map((f) => `@request.body.${f}:isset = false`).join(' && ');
const TENANT_DIRECT = '@request.auth.tenant = tenant';
const TENANT_VIA_STARTUP = '@request.auth.tenant = startup.tenant';
// Bara den egna tenanten, även för admin (§ 21.8) — samma som SECURITY_RULES.
// Tidigare lät den här regeln en admin ändra VILKEN tenant som helst under
// tiden mellan collection-def-steget och säkerhetssteget i varje sync.
const TENANTS_UPDATE_RULE = SECURITY_RULES.tenants.updateRule;
const STAFF_ROLES =
  '(@request.auth.roles:each ?= "admin" || @request.auth.roles:each ?= "incubator_lead" || @request.auth.roles:each ?= "coach")';
const STAFF_OR_LEAD =
  '(@request.auth.roles:each ?= "admin" || @request.auth.roles:each ?= "incubator_lead")';
// `:each ?=`-variant — korrekt operator mot multi-select `roles` i PB v0.23.4
// (se migration 1700000107 / § 21.3). Använd den för nyligen rättade regler.
const STAFF_OR_LEAD_EACH =
  '(@request.auth.roles:each ?= "admin" || @request.auth.roles:each ?= "incubator_lead")';
const COMPASS_STAFF_EACH =
  '(@request.auth.roles:each ?= "admin" || @request.auth.roles:each ?= "incubator_lead" || @request.auth.roles:each ?= "coach")';
const ADMIN_EACH = '@request.auth.roles:each ?= "admin"';
const STAFF_INCL_MENTOR =
  '(@request.auth.roles:each ?= "admin" || @request.auth.roles:each ?= "incubator_lead" || @request.auth.roles:each ?= "coach" || @request.auth.roles:each ?= "mentor")';

// ----------------------------------------------------------------------------
// Main
// ----------------------------------------------------------------------------

log(`PB: ${PB_URL}`);
log(`Superuser: ${SU_EMAIL}`);

{
  const authUrl = `${PB_URL.replace(/\/$/, '')}/api/collections/_superusers/auth-with-password`;
  const authError = await authenticateSuperuserWithRetry(pb, SU_EMAIL, SU_PASSWORD, {
    onRetry: (err, attempt, maxAttempts, delayMs) => {
      warn(
        `superuser auth failed (attempt ${attempt}/${maxAttempts}): ${describeError(err)} — retrying in ${delayMs}ms`
      );
    }
  });

  if (authError) {
    console.error(
      `\n✗ Superuser auth failed for ${SU_EMAIL} at ${authUrl}\n${describeError(authError)}\n` +
      `Check PB_SU_EMAIL/PB_SU_PASSWORD secrets, that PB is reachable, and that PB v0.23+ exposes /api/collections/_superusers/auth-with-password.`
    );
    process.exit(1);
  }
}
ok('inloggad som superuser');

// 1. tenants ----------------------------------------------------------------
await ensureCollection({
  id: 'tenants_collection',
  name: 'tenants',
  type: 'base',
  fields: [
    { name: 'name', type: 'text', required: true, min: 2, max: 200 },
    { name: 'slug', type: 'text', required: true, min: 2, max: 64, pattern: '^[a-z0-9-]+$' },
    { name: 'type', type: 'select', required: true, maxSelect: 1, values: ['incubator', 'partner_org'] },
    { name: 'disabled_modules', type: 'json', required: false, maxSize: 4000 },
    {
      name: 'logo_light',
      type: 'file',
      required: false,
      maxSelect: 1,
      maxSize: 2097152,
      mimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'],
      thumbs: []
    },
    {
      name: 'logo_dark',
      type: 'file',
      required: false,
      maxSelect: 1,
      maxSize: 2097152,
      mimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'],
      thumbs: []
    }
  ],
  indexes: ['CREATE UNIQUE INDEX idx_tenants_slug ON tenants (slug)'],
  // Cross-tenant-fix (migration 1700000112 / M8): bara den egna tenanten.
  listRule: `${ANY_AUTH} && @request.auth.tenant = id`,
  viewRule: `${ANY_AUTH} && @request.auth.tenant = id`,
  createRule: null,
  updateRule: TENANTS_UPDATE_RULE,
  deleteRule: null
});

await patchTenantsCollection(
  [
    { name: 'disabled_modules', type: 'json', required: false, maxSize: 4000 },
    {
      name: 'logo_light',
      type: 'file',
      required: false,
      maxSelect: 1,
      maxSize: 2097152,
      mimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'],
      thumbs: []
    },
    {
      name: 'logo_dark',
      type: 'file',
      required: false,
      maxSelect: 1,
      maxSize: 2097152,
      mimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'],
      thumbs: []
    }
  ],
  {
    updateRule: TENANTS_UPDATE_RULE
  }
);

// 2. users — add tenant, roles, display_name -------------------------------
await patchUsersCollection(
  [
    {
      name: 'tenant', type: 'relation', required: true,
      collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1
    },
    {
      name: 'roles', type: 'select', required: true, maxSelect: 7,
      values: ['admin', 'incubator_lead', 'coach', 'mentor', 'partner', 'startup_member', 'observer']
    },
    { name: 'display_name', type: 'text', required: false, max: 200 }
  ],
  {
    listRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
    viewRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
    // Fältlåst självservice (migration 1700000174): kontoinnehavaren får aldrig
    // sätta roller/tenant/bolagskoppling/moduler/verified/e-post via API:t.
    updateRule: USERS_SELF_UPDATE_RULE,
    createRule: null,
    deleteRule: null
  }
);

// fetch users id (used as relation target everywhere)
const usersCol = await pb.collections.getOne('users');
const usersId = usersCol.id;

// Bolagsisolering (CLAUDE.md § 21, migration 1700000096). Staff + observer har
// tenant-bred read; en ren startup_member ser bara sina länkade bolag. Sanningen
// är migration 1700000096 — denna bootstrap speglar den för de viktigaste
// kollektionerna (startups + barn med direkt startup-relation).
// OBS: `:each ?=` (INTE `?=`) — PocketBase v0.23.4 matchar inte `?=` mot
// multi-select/multi-relation-fält (samma bugg som migration 1700000049/
// 1700000106). `:each ?=` är den korrekta operatorn för multi-värde-membership.
const STAFF_OR_OBSERVER_READ =
  '(@request.auth.roles:each ?= "admin" || @request.auth.roles:each ?= "incubator_lead" || @request.auth.roles:each ?= "coach" || @request.auth.roles:each ?= "mentor" || @request.auth.roles:each ?= "observer")';
const MEMBER_OF_STARTUP_REL = '@request.auth.linked_startups:each ?= startup';
const MEMBER_OF_THIS_REL = '@request.auth.linked_startups:each ?= id';
// list/view scopade till medlemmens egna bolag:
const READ_OWN_STARTUP_DIRECT = `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_READ} || ${MEMBER_OF_STARTUP_REL})`;
const READ_OWN_STARTUP_VIA = `${ANY_AUTH} && ${TENANT_VIA_STARTUP} && (${STAFF_OR_OBSERVER_READ} || ${MEMBER_OF_STARTUP_REL})`;
const READ_OWN_THIS_DIRECT = `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_READ} || ${MEMBER_OF_THIS_REL})`;
// tenant-bred data en medlem inte får läsa alls:
const READ_STAFF_OR_OBSERVER = `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_READ}`;

// 3. startups --------------------------------------------------------------
await ensureCollection({
  id: 'startups_collection',
  name: 'startups',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'name', type: 'text', required: true, min: 1, max: 200 },
    { name: 'description', type: 'editor', required: false },
    { name: 'phase', type: 'select', required: true, maxSelect: 1, values: ['idea', 'pre_revenue', 'early_revenue', 'growth', 'scale', 'exit'] },
    { name: 'irl_level', type: 'number', required: false, min: 1, max: 9 },
    { name: 'next_step', type: 'text', required: false, max: 500 },
    { name: 'owner', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'coaches', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 10 },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['active', 'alumni', 'paused', 'rejected'] },
    { name: 'tags', type: 'text', required: false, max: 500 }
  ],
  indexes: [
    'CREATE INDEX idx_startups_tenant ON startups (tenant)',
    'CREATE INDEX idx_startups_phase ON startups (phase)',
    'CREATE INDEX idx_startups_status ON startups (status)'
  ],
  listRule: READ_OWN_THIS_DIRECT,
  viewRule: READ_OWN_THIS_DIRECT,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && @request.auth.roles:each ?= "admin"`
});

// 4. users — add linked_startups -------------------------------------------
await patchUsersCollection([
  {
    name: 'linked_startups', type: 'relation', required: false,
    collectionId: 'startups_collection', cascadeDelete: false, minSelect: 0, maxSelect: 50
  }
]);

// 4a. users — modulåtkomst per användare (migration 1700000144, § 36.3) ----
// Allow-lista över modul-id:n som syns i sidofältet. null = rollens standard.
await patchUsersCollection([
  { name: 'enabled_modules', type: 'json', required: false, maxSize: 4000 }
]);

// 4b. users — kompetensmodell (migration 1700000130, CLAUDE.md § 29) ---------
// Speglar CompetenceId i packages/shared/src/competences.ts. Yrkeskompetens
// (berättigat intresse) — sätts av användaren själv (updateRule oförändrad).
await patchUsersCollection([
  {
    name: 'competences', type: 'select', required: false, maxSelect: 14,
    values: [
      'affarscoaching', 'affarsutveckling', 'projektledning', 'kommunikation',
      'hr_personal', 'juridik', 'finansiering_kapital', 'ai_teknik', 'hallbarhet',
      'internationalisering', 'boost_chamber', 'design', 'branschspecifik', 'annat'
    ]
  },
  { name: 'title', type: 'text', required: false, max: 120 },
  { name: 'bio', type: 'text', required: false, max: 1000 }
]);

// 4c. users — kompetens-hashtags + utvecklingsintressen (migration 1700000178,
// CLAUDE.md § 29.7). json: [{ tag, area, level }] respektive [slug]. Självservice
// (fältlåset 1700000174 låser dem inte); `competences` härleds ur taggarna.
await patchUsersCollection([
  { name: 'competence_tags', type: 'json', required: false, maxSize: 8000 },
  { name: 'development_interests', type: 'json', required: false, maxSize: 2000 },
  // Migration 1700000179: när kompetensprofilen senast sparades (inaktuell-påminnelse).
  { name: 'competence_updated_at', type: 'date', required: false },
  // Migration 1700000223 (§ 61): organisationen användaren företräder (SPARK:s delningslänk).
  { name: 'organization', type: 'text', required: false, max: 120 }
]);

// Migration 1700000179 (§ 29.7): missions.needed_tags på befintliga installs.
await patchCollection('missions', [
  { name: 'needed_tags', type: 'json', required: false, maxSize: 2000 }
]);

// 5. partners ---------------------------------------------------------------
await ensureCollection({
  id: 'partners_collection',
  name: 'partners',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'name', type: 'text', required: true, min: 1, max: 200 },
    { name: 'type', type: 'select', required: true, maxSelect: 1, values: ['investor', 'corporate', 'public', 'academic', 'other'] },
    { name: 'contact_user', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'website', type: 'url', required: false },
    { name: 'notes', type: 'editor', required: false }
  ],
  indexes: ['CREATE INDEX idx_partners_tenant ON partners (tenant)'],
  listRule: READ_STAFF_OR_OBSERVER,
  viewRule: READ_STAFF_OR_OBSERVER,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && @request.auth.roles:each ?= "admin"`
});

// 6. startup_team_members ---------------------------------------------------
await ensureCollection({
  id: 'startup_team_members_collection',
  name: 'startup_team_members',
  type: 'base',
  fields: [
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'user', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'name', type: 'text', required: true, min: 1, max: 200 },
    { name: 'role_title', type: 'text', required: false, max: 200 },
    { name: 'email', type: 'email', required: false },
    { name: 'is_founder', type: 'bool', required: false },
    { name: 'equity_pct', type: 'number', required: false, min: 0, max: 100 }
  ],
  indexes: ['CREATE INDEX idx_team_members_startup ON startup_team_members (startup)'],
  listRule: READ_OWN_STARTUP_VIA,
  viewRule: READ_OWN_STARTUP_VIA,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_VIA_STARTUP}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_VIA_STARTUP} && ${STAFF_ROLES}`
});

// 6b. contacts --------------------------------------------------------------
await ensureCollection({
  id: 'contacts_collection',
  name: 'contacts',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'first_name', type: 'text', required: true, min: 1, max: 100 },
    { name: 'last_name', type: 'text', required: true, min: 1, max: 100 },
    { name: 'email', type: 'email', required: false },
    { name: 'phone', type: 'text', required: false, max: 30 },
    { name: 'primary_role', type: 'text', required: false, max: 100 },
    { name: 'gender', type: 'select', required: false, maxSelect: 1, values: ['kvinna', 'man', 'icke_binar', 'uppger_ej'] },
    { name: 'skills', type: 'text', required: false, max: 1000 },
    { name: 'gdpr_consent', type: 'bool', required: false },
    { name: 'gdpr_consent_at', type: 'date', required: false },
    { name: 'kommun', type: 'text', required: false, max: 100 },
    { name: 'info', type: 'editor', required: false }
  ],
  indexes: [
    'CREATE INDEX idx_contacts_tenant ON contacts (tenant)',
    'CREATE INDEX idx_contacts_last_name ON contacts (last_name)',
    'CREATE INDEX idx_contacts_email ON contacts (email)'
  ],
  // H3 (migration 1700000112): contacts har PII (inkl. art. 9 gender) →
  // staff/observer-only läsning (ingen direkt startup-relation att scopa mot).
  listRule: READ_STAFF_OR_OBSERVER,
  viewRule: READ_STAFF_OR_OBSERVER,
  createRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`
});

// 6c. startup_contacts ------------------------------------------------------
await ensureCollection({
  id: 'startup_contacts_collection',
  name: 'startup_contacts',
  type: 'base',
  fields: [
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'contact', type: 'relation', required: true, collectionId: 'contacts_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'role', type: 'text', required: false, max: 100 },
    { name: 'is_primary', type: 'bool', required: false }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_startup_contacts_unique ON startup_contacts (startup, contact)',
    'CREATE INDEX idx_startup_contacts_startup ON startup_contacts (startup)',
    'CREATE INDEX idx_startup_contacts_contact ON startup_contacts (contact)'
  ],
  listRule: READ_OWN_STARTUP_VIA,
  viewRule: READ_OWN_STARTUP_VIA,
  createRule: `${ANY_AUTH}`,
  updateRule: `${ANY_AUTH} && ${TENANT_VIA_STARTUP} && ${STAFF_ROLES}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_VIA_STARTUP} && ${STAFF_ROLES}`
});

// 7. partner_engagements ----------------------------------------------------
await ensureCollection({
  id: 'partner_engagements_collection',
  name: 'partner_engagements',
  type: 'base',
  fields: [
    { name: 'partner', type: 'relation', required: true, collectionId: 'partners_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'engagement_type', type: 'select', required: true, maxSelect: 1, values: ['investment', 'pilot', 'mentorship', 'customer', 'loi', 'other'] },
    { name: 'started_at', type: 'date', required: false },
    { name: 'ended_at', type: 'date', required: false },
    { name: 'amount_sek', type: 'number', required: false, min: 0 },
    { name: 'notes', type: 'editor', required: false }
  ],
  indexes: [
    'CREATE INDEX idx_pe_partner ON partner_engagements (partner)',
    'CREATE INDEX idx_pe_startup ON partner_engagements (startup)'
  ],
  listRule: READ_OWN_STARTUP_VIA,
  viewRule: READ_OWN_STARTUP_VIA,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_VIA_STARTUP}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_VIA_STARTUP} && ${STAFF_ROLES}`
});

// 8. activities -------------------------------------------------------------
const STAFF_OR_OWNER =
  '(@request.auth.roles:each ?= "admin" || @request.auth.roles:each ?= "incubator_lead" || @request.auth.roles:each ?= "coach" || @request.auth.id = owner)';
await ensureCollection({
  id: 'activities_collection',
  name: 'activities',
  type: 'base',
  fields: [
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'type', type: 'select', required: true, maxSelect: 1, values: ['meeting', 'call', 'email', 'task', 'workshop', 'other'] },
    { name: 'title', type: 'text', required: true, min: 1, max: 200 },
    { name: 'description', type: 'editor', required: false },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['planned', 'in_progress', 'done', 'cancelled'] },
    { name: 'due_date', type: 'date', required: false },
    { name: 'completed_at', type: 'date', required: false },
    { name: 'owner', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_activities_startup ON activities (startup)',
    'CREATE INDEX idx_activities_owner ON activities (owner)',
    'CREATE INDEX idx_activities_due ON activities (due_date)'
  ],
  listRule: READ_OWN_STARTUP_VIA,
  viewRule: READ_OWN_STARTUP_VIA,
  createRule: `${ANY_AUTH}`,
  updateRule: `${ANY_AUTH} && ${TENANT_VIA_STARTUP} && ${STAFF_OR_OWNER}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_VIA_STARTUP} && ${STAFF_OR_OWNER}`
});

// 9. notes ------------------------------------------------------------------
await ensureCollection({
  id: 'notes_collection',
  name: 'notes',
  type: 'base',
  fields: [
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'author', type: 'relation', required: true, collectionId: usersId, cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'body', type: 'editor', required: true },
    { name: 'confidential', type: 'bool', required: false },
    // Mötesanteckningens transkript (§ 34.6, migration 1700000226). Taket
    // rymmer ett möte på tre timmar (§ 34.7, migration 1700000235) och MÅSTE
    // vara ≥ MAX_MEETING_TRANSCRIPT_CHARS i packages/shared/src/meeting.ts.
    { name: 'transcript', type: 'text', required: false, max: 300000 }
  ],
  indexes: [
    'CREATE INDEX idx_notes_startup ON notes (startup)',
    'CREATE INDEX idx_notes_author ON notes (author)'
  ],
  listRule: `${READ_OWN_STARTUP_VIA} && (confidential = false || ${STAFF_OR_OBSERVER_READ} || @request.auth.id = author)`,
  viewRule: `${READ_OWN_STARTUP_VIA} && (confidential = false || ${STAFF_OR_OBSERVER_READ} || @request.auth.id = author)`,
  createRule: `${ANY_AUTH} && @request.auth.id = author`,
  updateRule: `${ANY_AUTH} && @request.auth.id = author`,
  deleteRule: `${ANY_AUTH} && (@request.auth.id = author || @request.auth.roles:each ?= "admin")`
});

// 10. agreements ------------------------------------------------------------
await ensureCollection({
  id: 'agreements_collection',
  name: 'agreements',
  type: 'base',
  fields: [
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'title', type: 'text', required: true, min: 1, max: 200 },
    { name: 'kind', type: 'select', required: true, maxSelect: 1, values: ['nda', 'incubator_agreement', 'ip_assignment', 'addendum', 'other'] },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['draft', 'sent', 'partially_signed', 'signed', 'expired', 'terminated'] },
    { name: 'signed_at', type: 'date', required: false },
    { name: 'expires_at', type: 'date', required: false },
    { name: 'file', type: 'file', required: false, maxSelect: 1, maxSize: 26214400, mimeTypes: ['application/pdf'] },
    // In-app signering (1700000093) — avancerad elektronisk signatur
    { name: 'assigned_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'assigned_to', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'sent_at', type: 'date', required: false },
    { name: 'document_hash', type: 'text', required: false, max: 128 },
    { name: 'requires_company_signature', type: 'bool', required: false },
    { name: 'requires_movexum_signature', type: 'bool', required: false },
    { name: 'company_signed_at', type: 'date', required: false },
    { name: 'company_signed_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'movexum_signed_at', type: 'date', required: false },
    { name: 'movexum_signed_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: ['CREATE INDEX idx_agreements_startup ON agreements (startup)'],
  listRule: READ_OWN_STARTUP_VIA,
  viewRule: READ_OWN_STARTUP_VIA,
  // Staff-only create/update (matchar migration 1700000010 + skyddar de
  // denormaliserade signeringsfälten/document_hash från manipulation av
  // icke-staff vid direkt API-access; bolagsmedlemmens signaturskrivning går
  // via server-action + superuser-fallback).
  createRule: `${ANY_AUTH} && ${TENANT_VIA_STARTUP} && ${STAFF_OR_LEAD}`,
  updateRule: `${ANY_AUTH} && ${TENANT_VIA_STARTUP} && ${STAFF_OR_LEAD}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_VIA_STARTUP} && @request.auth.roles:each ?= "admin"`
});

// 10b. agreement_signatures (1700000094) — oföränderligt signeringsbevis (AES)
await ensureCollection({
  id: 'agreement_signatures_collection',
  name: 'agreement_signatures',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'agreement', type: 'relation', required: true, collectionId: 'agreements_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'signer', type: 'relation', required: true, collectionId: usersId, cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'party', type: 'select', required: true, maxSelect: 1, values: ['company', 'movexum'] },
    { name: 'signer_name', type: 'text', required: true, max: 200 },
    { name: 'signer_email', type: 'text', required: false, max: 200 },
    { name: 'document_hash', type: 'text', required: true, max: 128 },
    { name: 'signed_at', type: 'date', required: true },
    { name: 'ip_hash', type: 'text', required: false, max: 128 },
    { name: 'user_agent', type: 'text', required: false, max: 300 },
    { name: 'intent_text', type: 'text', required: false, max: 500 },
    { name: 'method', type: 'select', required: true, maxSelect: 1, values: ['aes', 'bankid'] }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_agreement_signatures_party ON agreement_signatures (agreement, party)',
    'CREATE INDEX idx_agreement_signatures_startup ON agreement_signatures (startup)',
    'CREATE INDEX idx_agreement_signatures_tenant ON agreement_signatures (tenant)'
  ],
  // H4 (migration 1700000112): signaturbevis (signer-email + ip_hash) →
  // medlems-scope via startup; staff/observer ser alla.
  listRule: READ_OWN_STARTUP_DIRECT,
  viewRule: READ_OWN_STARTUP_DIRECT,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: null,
  deleteRule: null
});

// 11. milestones ------------------------------------------------------------
await ensureCollection({
  id: 'milestones_collection',
  name: 'milestones',
  type: 'base',
  fields: [
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'title', type: 'text', required: true, min: 1, max: 200 },
    { name: 'description', type: 'editor', required: false },
    { name: 'category', type: 'select', required: true, maxSelect: 1, values: ['product', 'market', 'team', 'funding', 'sustainability', 'other'] },
    { name: 'target_date', type: 'date', required: false },
    { name: 'achieved_at', type: 'date', required: false },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['planned', 'in_progress', 'achieved', 'missed'] }
  ],
  indexes: ['CREATE INDEX idx_milestones_startup ON milestones (startup)'],
  listRule: READ_OWN_STARTUP_VIA,
  viewRule: READ_OWN_STARTUP_VIA,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_VIA_STARTUP}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_VIA_STARTUP} && ${STAFF_ROLES}`
});

// 12. tools -----------------------------------------------------------------
await ensureCollection({
  id: 'tools_collection',
  name: 'tools',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'key', type: 'text', required: true, min: 1, max: 100 },
    { name: 'name', type: 'text', required: true, min: 1, max: 200 },
    { name: 'description', type: 'editor', required: false },
    { name: 'category', type: 'select', required: true, maxSelect: 1, values: ['ai_per_startup', 'ai_system_wide', 'education', 'template', 'checklist'] },
    { name: 'icon', type: 'text', required: false, max: 50 },
    { name: 'prompt_template', type: 'editor', required: false },
    { name: 'model', type: 'select', required: false, maxSelect: 1, values: ['mistral-large-latest', 'mistral-medium-latest', 'mistral-small-latest'] },
    { name: 'requires_startup', type: 'bool', required: false },
    { name: 'roles_allowed', type: 'select', required: false, maxSelect: 7, values: ['admin', 'incubator_lead', 'coach', 'mentor', 'partner', 'startup_member', 'observer'] },
    { name: 'output_format', type: 'select', required: false, maxSelect: 1, values: ['markdown', 'json', 'text'] },
    { name: 'active', type: 'bool', required: false },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_tools_tenant_key ON tools (tenant, key)',
    'CREATE INDEX idx_tools_tenant_category ON tools (tenant, category)',
    'CREATE INDEX idx_tools_tenant_active ON tools (tenant, active)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`
});

// 13. tool_runs -------------------------------------------------------------
await ensureCollection({
  id: 'tool_runs_collection',
  name: 'tool_runs',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'tool', type: 'relation', required: true, collectionId: 'tools_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: false, collectionId: 'startups_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'activity', type: 'relation', required: false, collectionId: 'activities_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'triggered_by', type: 'relation', required: true, collectionId: usersId, cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['queued', 'running', 'succeeded', 'failed'] },
    { name: 'input', type: 'json', required: false },
    { name: 'output_md', type: 'editor', required: false },
    { name: 'output_json', type: 'json', required: false },
    { name: 'model', type: 'text', required: false, max: 100 },
    { name: 'tokens_in', type: 'number', required: false, min: 0 },
    { name: 'tokens_out', type: 'number', required: false, min: 0 },
    { name: 'cost_estimate_usd', type: 'number', required: false, min: 0 },
    { name: 'error', type: 'text', required: false, max: 1000 },
    { name: 'started_at', type: 'date', required: false },
    { name: 'completed_at', type: 'date', required: false }
  ],
  indexes: [
    'CREATE INDEX idx_tool_runs_tenant ON tool_runs (tenant)',
    'CREATE INDEX idx_tool_runs_startup ON tool_runs (startup)',
    'CREATE INDEX idx_tool_runs_tool ON tool_runs (tool)',
    'CREATE INDEX idx_tool_runs_triggered_by ON tool_runs (triggered_by)'
  ],
  listRule: READ_OWN_STARTUP_DIRECT,
  viewRule: READ_OWN_STARTUP_DIRECT,
  createRule: `${ANY_AUTH} && @request.auth.id = triggered_by`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && @request.auth.id = triggered_by`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT}`
});

// 14. extend activities for tools (kind, tool, tool_run) -------------------
await patchActivitiesCollection([
  { name: 'kind', type: 'select', required: false, maxSelect: 1, values: ['manual', 'tool_run'] },
  { name: 'tool', type: 'relation', required: false, collectionId: 'tools_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
  { name: 'tool_run', type: 'relation', required: false, collectionId: 'tool_runs_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 }
]);

// Cover-image file field for education (workshops + workshop_areas). Mirrors
// migrations 1700000087/1700000088 so the API-bootstrap path provisions the
// same `image` field as the Docker/migration path — otherwise PB silently
// ignores the uploaded image and the upload fails with the
// "redeploy PocketBase" warning (see lib/actions/workshops.ts).
// Non-protected file field (no token) — same pattern as tenant logos/avatars.
const EDUCATION_IMAGE_FIELD = {
  name: 'image',
  type: 'file',
  required: false,
  maxSelect: 1,
  maxSize: 5242880, // 5 MB
  mimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
  thumbs: ['800x450', '400x300']
};

// 14.5 workshop_areas (pre-create for workshops.area relation) -------------
const WORKSHOP_AREAS_CREATE_RULE =
  '@request.auth.id != "" && @request.auth.tenant != "" && (' +
  '@request.auth.roles:each ?= "admin" || ' +
  '@request.auth.roles:each ?= "incubator_lead" || ' +
  '@request.auth.roles:each ?= "coach" || ' +
  '@request.auth.roles:each ?= "mentor")';
// update/delete utan `?=`-roll-check: PB v0.23 evaluerar dem intermittent
// fel (samma bugg som migration 1700000049/1700000086). Roll-/tenant-skydd
// görs i server-actionlagret innan PB-anropet.
const WORKSHOP_AREAS_WRITE_RULE = '@request.auth.id != "" && @request.auth.tenant != ""';

await ensureCollection({
  id: 'workshop_areas_collection',
  name: 'workshop_areas',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'name', type: 'text', required: true, min: 1, max: 120 },
    { ...EDUCATION_IMAGE_FIELD }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_workshop_areas_tenant_name ON workshop_areas (tenant, name)'
  ],
  listRule: READ_STAFF_OR_OBSERVER,
  viewRule: READ_STAFF_OR_OBSERVER,
  createRule: WORKSHOP_AREAS_CREATE_RULE,
  updateRule: WORKSHOP_AREAS_WRITE_RULE,
  deleteRule: WORKSHOP_AREAS_WRITE_RULE
});

// 15. workshops -------------------------------------------------------------
await ensureCollection({
  id: 'workshops_collection',
  name: 'workshops',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'key', type: 'text', required: true, min: 1, max: 100 },
    { name: 'title', type: 'text', required: true, min: 1, max: 200 },
    { name: 'goal', type: 'editor', required: false },
    { name: 'instructions', type: 'editor', required: false },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['draft', 'active', 'archived'] },
    { name: 'version', type: 'text', required: true, min: 1, max: 20 },
    { name: 'audience_roles', type: 'select', required: false, maxSelect: 7, values: ['admin', 'incubator_lead', 'coach', 'mentor', 'partner', 'startup_member', 'observer'] },
    { name: 'ai_system_prompt', type: 'editor', required: false },
    { name: 'output_requirements', type: 'editor', required: false },
    { name: 'content_blocks', type: 'json', required: false },
    { name: 'modules', type: 'json', required: false },
    { name: 'source_tool', type: 'relation', required: false, collectionId: 'tools_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'active', type: 'bool', required: false },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    // area-fältet (relation till workshop_areas),
    { name: 'area', type: 'relation', required: false, collectionId: 'workshop_areas_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { ...EDUCATION_IMAGE_FIELD }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_workshops_tenant_key ON workshops (tenant, key)',
    'CREATE INDEX idx_workshops_tenant_status ON workshops (tenant, status)',
    'CREATE INDEX idx_workshops_tenant_active ON workshops (tenant, active)',
    'CREATE INDEX idx_workshops_tenant_area ON workshops (tenant, area)'
  ],
  listRule: READ_STAFF_OR_OBSERVER,
  viewRule: READ_STAFF_OR_OBSERVER,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT}`
});

// 21. workshop_areas --------------------------------------------------------
// workshop_areas säkerställs tidigare (14.5) eftersom workshops.area
// refererar den relationen vid collection-create.

// 16. workshop_assignments --------------------------------------------------
await ensureCollection({
  id: 'workshop_assignments_collection',
  name: 'workshop_assignments',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'workshop', type: 'relation', required: true, collectionId: 'workshops_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'assigned_by', type: 'relation', required: true, collectionId: usersId, cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'owner', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'activity', type: 'relation', required: false, collectionId: 'activities_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['planned', 'in_progress', 'done'] },
    { name: 'instructions', type: 'text', required: false, max: 2000 },
    { name: 'collaborators', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 20 },
    { name: 'meeting', type: 'relation', required: false, collectionId: 'incubator_events_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'due_date', type: 'date', required: false },
    { name: 'progress_json', type: 'json', required: false },
    { name: 'answers_json', type: 'json', required: false },
    { name: 'takeaway_json', type: 'json', required: false },
    { name: 'artifacts_json', type: 'json', required: false },
    { name: 'ai_thread_json', type: 'json', required: false },
    { name: 'started_at', type: 'date', required: false },
    { name: 'completed_at', type: 'date', required: false },
    { name: 'last_saved_at', type: 'date', required: false }
  ],
  indexes: [
    'CREATE INDEX idx_workshop_assignments_tenant ON workshop_assignments (tenant)',
    'CREATE INDEX idx_workshop_assignments_startup ON workshop_assignments (startup)',
    'CREATE INDEX idx_workshop_assignments_workshop ON workshop_assignments (workshop)',
    'CREATE INDEX idx_workshop_assignments_status ON workshop_assignments (status)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_INCL_MENTOR} || (@request.auth.roles:each ?= "startup_member" && @request.auth.linked_startups:each ?= startup))`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_INCL_MENTOR} || (@request.auth.roles:each ?= "startup_member" && @request.auth.linked_startups:each ?= startup))`,
  createRule: `${ANY_AUTH} && @request.auth.id = assigned_by`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT}`
});

// 17. workshop_runs ---------------------------------------------------------
await ensureCollection({
  id: 'workshop_runs_collection',
  name: 'workshop_runs',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'assignment', type: 'relation', required: true, collectionId: 'workshop_assignments_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'workshop', type: 'relation', required: true, collectionId: 'workshops_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'triggered_by', type: 'relation', required: true, collectionId: usersId, cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['queued', 'running', 'succeeded', 'failed'] },
    { name: 'input', type: 'json', required: false },
    { name: 'output_md', type: 'editor', required: false },
    { name: 'model', type: 'text', required: false, max: 100 },
    { name: 'tokens_in', type: 'number', required: false, min: 0 },
    { name: 'tokens_out', type: 'number', required: false, min: 0 },
    { name: 'cost_estimate_usd', type: 'number', required: false, min: 0 },
    { name: 'error', type: 'text', required: false, max: 1000 },
    { name: 'started_at', type: 'date', required: false },
    { name: 'completed_at', type: 'date', required: false }
  ],
  indexes: [
    'CREATE INDEX idx_workshop_runs_tenant ON workshop_runs (tenant)',
    'CREATE INDEX idx_workshop_runs_assignment ON workshop_runs (assignment)',
    'CREATE INDEX idx_workshop_runs_startup ON workshop_runs (startup)',
    'CREATE INDEX idx_workshop_runs_workshop ON workshop_runs (workshop)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_INCL_MENTOR} || (@request.auth.roles:each ?= "startup_member" && @request.auth.linked_startups:each ?= startup))`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_INCL_MENTOR} || (@request.auth.roles:each ?= "startup_member" && @request.auth.linked_startups:each ?= startup))`,
  createRule: `${ANY_AUTH} && @request.auth.id = triggered_by`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && @request.auth.id = triggered_by`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT}`
});

// 18. extend activities for workshops (workshop, workshop_assignment, workshop_run + kind values)
await patchActivitiesCollection([
  { name: 'workshop', type: 'relation', required: false, collectionId: 'workshops_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
  { name: 'workshop_assignment', type: 'relation', required: false, collectionId: 'workshop_assignments_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
  { name: 'workshop_run', type: 'relation', required: false, collectionId: 'workshop_runs_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 }
]);
await patchActivitiesKindValues(['workshop_assignment', 'workshop_run']);

// 18b. Mistral connectors (migrations 1700000064–66) -----------------------
// Per-användare aktiveringsstatus för Mistral built-ins och MCP-connectors.
// CLAUDE.md § 13.2 / § 13.4. Standalone-PB:s utan vår custom-image
// applicerar inte migrationsfilerna automatiskt — denna seed gör samma
// jobb idempotent via PB-superuser-API.
await ensureCollection({
  id: 'user_mistral_connectors_col',
  name: 'user_mistral_connectors',
  type: 'base',
  fields: [
    { name: 'user', type: 'relation', required: true, collectionId: usersId, cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'connector_kind', type: 'select', required: true, maxSelect: 1, values: ['builtin', 'mcp'] },
    { name: 'connector_id', type: 'text', required: true, max: 120 },
    { name: 'label', type: 'text', required: false, max: 200 },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['active', 'disabled', 'oauth_pending'] },
    { name: 'auth_data', type: 'json', required: false, maxSize: 5000 },
    { name: 'activated_at', type: 'date', required: false },
    { name: 'last_used_at', type: 'date', required: false },
    { name: 'monthly_budget_usd', type: 'number', required: false, min: 0 }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_umc_unique ON user_mistral_connectors (user, connector_kind, connector_id)',
    'CREATE INDEX idx_umc_tenant ON user_mistral_connectors (tenant)',
    'CREATE INDEX idx_umc_user ON user_mistral_connectors (user)'
  ],
  // listRule = read-rätt för ägaren eller staff (admin/incubator_lead).
  // createRule använder ANY_AUTH-only-mönstret (jfr § FORCE_CREATE_RULES
  // nedan) — tenant/owner verifieras av server actions innan write.
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (@request.auth.id = user || ${STAFF_ROLES})`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (@request.auth.id = user || ${STAFF_ROLES})`,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && @request.auth.id = user`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && @request.auth.id = user`
});

// Migration 1700000065: tool_runs får valfria connector_kind/connector_id
// och `tool` flippas till optional så connector-chattar kan skapas utan
// parent-verktyg.
await patchToolRunsCollection(
  [
    { name: 'connector_kind', type: 'select', required: false, maxSelect: 1, values: ['builtin', 'mcp'] },
    { name: 'connector_id', type: 'text', required: false, max: 120 }
  ],
  { tool: { required: false, minSelect: 0 } }
);

// Migration 1700000066: tenants.allowed_mistral_connectors — admin-styrd
// allowlist per tenant. Staff har bypass i koden (canActivateConnector).
await patchTenantsCollection([
  { name: 'allowed_mistral_connectors', type: 'json', required: false, maxSize: 4000 }
]);

// Migration 1700000068: user_mistral_connectors.is_pinned — markerar
// connectors som chips på /idag-dashboarden. Max 6 pinnade per
// användare hanteras i server action.
await patchCollection('user_mistral_connectors', [
  { name: 'is_pinned', type: 'bool', required: false }
]);

// Migration 1700000069: user_app_integrations — per-user OAuth-
// integrationer mot tredjepartstjänster (Outlook Calendar etc.) som
// vi själva OAuth:ar mot, utan Mistral i loopen. Generisk över
// providers via `provider`-slug-fältet.
await ensureCollection({
  id: 'user_app_integrations_col',
  name: 'user_app_integrations',
  type: 'base',
  fields: [
    { name: 'user', type: 'relation', required: true, collectionId: usersId, cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'provider', type: 'text', required: true, max: 60 },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['active', 'oauth_pending', 'expired', 'disabled'] },
    { name: 'auth_data', type: 'json', required: false, maxSize: 8000 },
    { name: 'account_label', type: 'text', required: false, max: 200 },
    { name: 'connected_at', type: 'date', required: false },
    { name: 'last_sync_at', type: 'date', required: false },
    { name: 'last_error', type: 'text', required: false, max: 500 },
    { name: 'is_pinned', type: 'bool', required: false }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_uai_unique ON user_app_integrations (user, provider)',
    'CREATE INDEX idx_uai_tenant ON user_app_integrations (tenant)',
    'CREATE INDEX idx_uai_user ON user_app_integrations (user)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (@request.auth.id = user || ${STAFF_ROLES})`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (@request.auth.id = user || ${STAFF_ROLES})`,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && @request.auth.id = user`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && @request.auth.id = user`
});

// Migration 1700000070: tool_run_feedback — explicit 👍/👎-kvalitetssignal
// per assistant-turn. Driver förbättrings-loopen (CLAUDE.md §9.10).
await ensureCollection({
  id: 'tool_run_feedback_col',
  name: 'tool_run_feedback',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'tool_run', type: 'relation', required: true, collectionId: 'tool_runs_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'tool', type: 'relation', required: false, collectionId: 'tools_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'user', type: 'relation', required: true, collectionId: usersId, cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'message_index', type: 'number', required: true, min: 0, onlyInt: true },
    { name: 'rating', type: 'select', required: true, maxSelect: 1, values: ['up', 'down'] },
    { name: 'reason', type: 'text', required: false, max: 1000 }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_tool_run_feedback_unique ON tool_run_feedback (user, tool_run, message_index)',
    'CREATE INDEX idx_tool_run_feedback_tenant ON tool_run_feedback (tenant)',
    'CREATE INDEX idx_tool_run_feedback_tool ON tool_run_feedback (tool)',
    'CREATE INDEX idx_tool_run_feedback_rating ON tool_run_feedback (rating)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (@request.auth.id = user || ${STAFF_OR_LEAD})`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (@request.auth.id = user || ${STAFF_OR_LEAD})`,
  createRule: `${ANY_AUTH} && ${TENANT_DIRECT} && @request.auth.id = user`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && @request.auth.id = user`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && @request.auth.id = user`
});

// =========================================================================
// 18c. Övriga saknade collections (porterade från migrations 24–62)
// Ordning är dependency-medveten: föräldrar före barn.
// =========================================================================

// Migration 1700000027: missions — uppdrag/leveranser för bolag och team.
// Innehåller även fält från 1700000050 (samarbete) — slås ihop i en seed.
await ensureCollection({
  id: 'missions_collection',
  name: 'missions',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'title', type: 'text', required: true, min: 1, max: 200 },
    { name: 'type', type: 'select', required: true, maxSelect: 1, values: ['workshop', 'sprint_x', 'community', 'report', 'onboarding', 'custom', 'project'] },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['draft', 'preparation', 'in_progress', 'review', 'done', 'archived'] },
    { name: 'issuer', type: 'relation', required: true, collectionId: usersId, cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'recipients', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 50 },
    { name: 'mentor', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: false, collectionId: 'startups_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'startups', type: 'relation', required: false, collectionId: 'startups_collection', cascadeDelete: false, minSelect: 0, maxSelect: 50 },
    { name: 'participants_json', type: 'json', required: false, maxSize: 50000 },
    { name: 'visibility', type: 'select', required: false, maxSelect: 1, values: ['tenant', 'participants'] },
    { name: 'due_date', type: 'date', required: false },
    { name: 'description', type: 'editor', required: false },
    { name: 'stages_json', type: 'json', required: false, maxSize: 200000 },
    { name: 'artifacts_json', type: 'json', required: false, maxSize: 200000 },
    // Migration 1700000179 (§ 29.7): hashtags teamet sattes ihop för → meriter.
    { name: 'needed_tags', type: 'json', required: false, maxSize: 2000 },
    { name: 'accent', type: 'text', required: false, max: 50 }
  ],
  indexes: [
    'CREATE INDEX idx_missions_tenant ON missions (tenant)',
    'CREATE INDEX idx_missions_status ON missions (status)',
    'CREATE INDEX idx_missions_due ON missions (due_date)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_READ} || ${MEMBER_OF_STARTUP_REL} || @request.auth.id = mentor || recipients:each ?= @request.auth.id)`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_READ} || ${MEMBER_OF_STARTUP_REL} || @request.auth.id = mentor || recipients:each ?= @request.auth.id)`,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && @request.auth.roles:each ?= "admin"`
});

// Migration 1700000051: mission_comments — trådad kommentarsfunktion.
await ensureCollection({
  id: 'mission_comments_collection',
  name: 'mission_comments',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'mission', type: 'relation', required: true, collectionId: 'missions_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'author', type: 'relation', required: true, collectionId: usersId, cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'body', type: 'text', required: true, min: 1, max: 4000 },
    { name: 'mentions', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 25 },
    { name: 'edited_at', type: 'date', required: false },
    { name: 'deleted', type: 'bool', required: false }
  ],
  indexes: [
    'CREATE INDEX idx_mission_comments_mission ON mission_comments (mission)',
    'CREATE INDEX idx_mission_comments_tenant_author ON mission_comments (tenant, author)'
  ],
  listRule: READ_STAFF_OR_OBSERVER,
  viewRule: READ_STAFF_OR_OBSERVER,
  createRule: `${ANY_AUTH} && @request.auth.id = author`,
  updateRule: `${ANY_AUTH} && @request.auth.id = author`,
  deleteRule: `${ANY_AUTH} && @request.auth.id = author`
});

// Self-relation kan inte alltid valideras vid första create i PB API.
// Lägg till den efter att mission_comments finns.
await patchCollection('mission_comments', [
  {
    name: 'parent',
    type: 'relation',
    required: false,
    collectionId: 'mission_comments_collection',
    cascadeDelete: false,
    minSelect: 0,
    maxSelect: 1
  }
]);

// Migration 1700000133: mission_documents — uppladdad dokumentation per uppdrag
// (CLAUDE.md § 29). Staff-/observer-läsning; createRule roll-lös (§ 21.3),
// roll-enforce i upload-routen. Autodate explicit (PB v0.23, § 28.5).
await ensureCollection({
  id: 'mission_documents_collection',
  name: 'mission_documents',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'mission', type: 'relation', required: true, collectionId: 'missions_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'title', type: 'text', required: false, max: 200 },
    {
      name: 'file', type: 'file', required: true, maxSelect: 1, maxSize: 26214400, thumbs: [],
      mimeTypes: [
        'application/pdf',
        'application/vnd.ms-excel',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.ms-powerpoint',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'text/plain', 'text/markdown', 'text/csv',
        'image/png', 'image/jpeg', 'image/webp'
      ]
    },
    { name: 'filename', type: 'text', required: false, max: 300 },
    { name: 'mime', type: 'text', required: false, max: 150 },
    { name: 'size_bytes', type: 'number', required: false },
    { name: 'uploaded_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true }
  ],
  indexes: [
    'CREATE INDEX idx_mission_documents_tenant ON mission_documents (tenant)',
    'CREATE INDEX idx_mission_documents_mission ON mission_documents (mission)'
  ],
  listRule: READ_STAFF_OR_OBSERVER,
  viewRule: READ_STAFF_OR_OBSERVER,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`
});

// Migration 1700000052: notifications — in-app-aviseringar för samarbete.
// + migration 1700000186 (§ 50): kind = TEXT (katalogen i
// packages/shared/src/notifications.ts), nya fält för gruppering/tystning/
// dedupe, tenant cascade och createRule = NULL (bara servern skapar notiser —
// den gamla regeln lät vem som helst skapa notiser till vem som helst).
await ensureCollection({
  id: 'notifications_collection',
  name: 'notifications',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'user', type: 'relation', required: true, collectionId: usersId, cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'kind', type: 'text', required: true, min: 1, max: 60 },
    { name: 'mission', type: 'relation', required: false, collectionId: 'missions_collection', cascadeDelete: true, minSelect: 0, maxSelect: 1 },
    { name: 'actor', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'comment', type: 'relation', required: false, collectionId: 'mission_comments_collection', cascadeDelete: true, minSelect: 0, maxSelect: 1 },
    { name: 'payload_json', type: 'json', required: false, maxSize: 8000 },
    { name: 'read_at', type: 'date', required: false },
    { name: 'category', type: 'text', required: false, max: 40 },
    { name: 'priority', type: 'text', required: false, max: 20 },
    { name: 'entity_type', type: 'text', required: false, max: 40 },
    { name: 'entity_id', type: 'text', required: false, max: 64 },
    { name: 'group_key', type: 'text', required: false, max: 160 },
    { name: 'count', type: 'number', required: false, onlyInt: true, min: 0, max: 999 },
    { name: 'seen_at', type: 'date', required: false },
    { name: 'latest_at', type: 'date', required: false },
    { name: 'dedupe_key', type: 'text', required: false, max: 160 }
  ],
  indexes: [
    'CREATE INDEX idx_notifications_user_read ON notifications (user, read_at)',
    'CREATE INDEX idx_notifications_tenant_user ON notifications (tenant, user)',
    'CREATE INDEX idx_notifications_user_group ON notifications (user, group_key)',
    "CREATE UNIQUE INDEX idx_notifications_user_dedupe ON notifications (user, dedupe_key) WHERE dedupe_key != ''"
  ],
  listRule: `${ANY_AUTH} && @request.auth.id = user`,
  viewRule: `${ANY_AUTH} && @request.auth.id = user`,
  // createRule utelämnad = NULL (bara superuser) — migration 1700000186.
  // updateRule fältlåst: mottagaren får bara skriva read_at/seen_at.
  updateRule: `${ANY_AUTH} && @request.auth.id = user && @request.body.user:isset = false && @request.body.tenant:isset = false && @request.body.kind:isset = false && @request.body.actor:isset = false && @request.body.mission:isset = false && @request.body.comment:isset = false && @request.body.payload_json:isset = false && @request.body.category:isset = false && @request.body.priority:isset = false && @request.body.entity_type:isset = false && @request.body.entity_id:isset = false && @request.body.group_key:isset = false && @request.body.count:isset = false && @request.body.dedupe_key:isset = false && @request.body.latest_at:isset = false`,
  deleteRule: `${ANY_AUTH} && @request.auth.id = user`
});

// Migration 1700000186: notification_preferences — valen under Mitt konto →
// Notiser. STRIKT ägaren-bara (users.viewRule är tenant-bred, därför egen
// collection). createRule refererar bara auth-fält + skalär ägarcheck (§ 21.3).
await ensureCollection({
  id: 'notification_preferences_collection',
  name: 'notification_preferences',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'user', type: 'relation', required: true, collectionId: usersId, cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'settings', type: 'json', required: false, maxSize: 30000 }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_notification_preferences_user ON notification_preferences (user)'
  ],
  listRule: `${ANY_AUTH} && @request.auth.id = user`,
  viewRule: `${ANY_AUTH} && @request.auth.id = user`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != "" && @request.auth.id = user && @request.body.tenant = @request.auth.tenant`,
  updateRule: `${ANY_AUTH} && @request.auth.id = user && @request.body.user:isset = false && @request.body.tenant:isset = false`,
  deleteRule: `${ANY_AUTH} && @request.auth.id = user`
});

// Migration 1700000209: user_activity — användaraktivitet (CLAUDE.md § 57).
// En rad per användare: inloggningar, senast aktiv och aggregat per MODUL
// (aldrig sökvägar/poster, ingen IP/user agent). Skrivs BARA av servern
// (create/update/delete = null, som notifications); läses av ledningen i
// tenanten (`:each ?=`) eller personen själv (skalär ägarcheck). AI-denylistad.
await ensureCollection({
  id: 'user_activity_collection',
  name: 'user_activity',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'user', type: 'relation', required: true, collectionId: usersId, cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'first_login_at', type: 'date', required: false },
    { name: 'last_login_at', type: 'date', required: false },
    { name: 'login_count', type: 'number', required: false, min: 0, onlyInt: true },
    { name: 'last_seen_at', type: 'date', required: false },
    { name: 'last_module', type: 'text', required: false, max: 40 },
    { name: 'modules', type: 'json', required: false, maxSize: 30000 },
    { name: 'active_days', type: 'json', required: false, maxSize: 4000 }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_user_activity_user ON user_activity (user)',
    'CREATE INDEX idx_user_activity_tenant_seen ON user_activity (tenant, last_seen_at)'
  ],
  listRule: `${ANY_AUTH} && ((${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}) || @request.auth.id = user)`,
  viewRule: `${ANY_AUTH} && ((${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}) || @request.auth.id = user)`,
  createRule: null,
  updateRule: null,
  deleteRule: null
});

// Migration 1700000024: strategies — strategiska planer per bolag.
await ensureCollection({
  id: 'strategies_collection',
  name: 'strategies',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'workshop_assignment', type: 'relation', required: true, collectionId: 'workshop_assignments_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['draft', 'coach_review', 'committed', 'archived'] },
    { name: 'recommended_band', type: 'select', required: false, maxSelect: 1, values: ['wait', 'discovery', 'execution'] },
    { name: 'position_assessment', type: 'editor', required: false },
    { name: 'recommendation', type: 'editor', required: false },
    { name: 'reasoning', type: 'editor', required: false },
    { name: 'quarterly_milestones', type: 'editor', required: false },
    { name: 'kill_criteria', type: 'editor', required: false },
    { name: 'scenarios_json', type: 'json', required: false },
    { name: 'coach_notes', type: 'editor', required: false },
    { name: 'coach_approved_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'coach_approved_at', type: 'date', required: false },
    { name: 'committed_at', type: 'date', required: false },
    { name: 'next_recalibration_at', type: 'date', required: false },
    { name: 'gdpr_legal_basis', type: 'text', required: true, max: 200 },
    { name: 'deleted_at', type: 'date', required: false }
  ],
  indexes: [
    'CREATE INDEX idx_strategies_tenant ON strategies (tenant)',
    'CREATE INDEX idx_strategies_startup ON strategies (startup)',
    'CREATE INDEX idx_strategies_status ON strategies (status)'
  ],
  listRule: READ_STAFF_OR_OBSERVER,
  viewRule: READ_STAFF_OR_OBSERVER,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`
});

// Migration 1700000025: strategy_revisions — audit-trail för strategiändringar.
await ensureCollection({
  id: 'strategy_revisions_collection',
  name: 'strategy_revisions',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'strategy', type: 'relation', required: true, collectionId: 'strategies_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'revision_type', type: 'select', required: true, maxSelect: 1, values: ['initial', 'quarterly', 'coach_override', 'manual'] },
    { name: 'snapshot_json', type: 'json', required: false },
    { name: 'change_summary', type: 'text', required: true, max: 1000 },
    { name: 'ai_output', type: 'editor', required: false },
    { name: 'triggered_by', type: 'relation', required: true, collectionId: usersId, cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'quarter_number', type: 'number', required: false, min: 0 }
  ],
  indexes: [
    'CREATE INDEX idx_strategy_revisions_tenant ON strategy_revisions (tenant)',
    'CREATE INDEX idx_strategy_revisions_strategy ON strategy_revisions (strategy)'
  ],
  listRule: READ_OWN_STARTUP_DIRECT,
  viewRule: READ_OWN_STARTUP_DIRECT,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`
});

// Migration 1700000029: sprint_x_checkins — utvecklingsaxlar per bolag.
await ensureCollection({
  id: 'sprint_x_checkins_collection',
  name: 'sprint_x_checkins',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'axis', type: 'select', required: true, maxSelect: 1, values: ['funding', 'intl', 'sustain', 'team'] },
    { name: 'value_from', type: 'number', required: true, min: 0, max: 100 },
    { name: 'value_to', type: 'number', required: true, min: 0, max: 100 },
    { name: 'note', type: 'text', required: false, max: 1000 },
    { name: 'logged_by', type: 'relation', required: true, collectionId: usersId, cascadeDelete: false, minSelect: 1, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_sprintx_tenant ON sprint_x_checkins (tenant)',
    'CREATE INDEX idx_sprintx_startup ON sprint_x_checkins (startup)'
  ],
  listRule: READ_OWN_STARTUP_DIRECT,
  viewRule: READ_OWN_STARTUP_DIRECT,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && @request.auth.roles:each ?= "admin"`
});

// Migration 1700000071: contacts — externa kontakter utan plattformskonto.
await ensureCollection({
  id: 'contacts_collection',
  name: 'contacts',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'first_name', type: 'text', required: true, min: 1, max: 100 },
    { name: 'last_name', type: 'text', required: true, min: 1, max: 100 },
    { name: 'email', type: 'email', required: false },
    { name: 'phone', type: 'text', required: false, max: 30 },
    { name: 'primary_role', type: 'text', required: false, max: 100 },
    { name: 'gender', type: 'select', required: false, maxSelect: 1, values: ['kvinna', 'man', 'icke_binar', 'uppger_ej'] },
    { name: 'skills', type: 'text', required: false, max: 1000 },
    { name: 'gdpr_consent', type: 'bool', required: false },
    { name: 'gdpr_consent_at', type: 'date', required: false },
    { name: 'kommun', type: 'text', required: false, max: 100 },
    { name: 'info', type: 'editor', required: false }
  ],
  indexes: [
    'CREATE INDEX idx_contacts_tenant ON contacts (tenant)',
    'CREATE INDEX idx_contacts_last_name ON contacts (last_name)',
    'CREATE INDEX idx_contacts_email ON contacts (email)'
  ],
  // H3 (migration 1700000112): contacts → staff/observer-only läsning.
  listRule: READ_STAFF_OR_OBSERVER,
  viewRule: READ_STAFF_OR_OBSERVER,
  createRule: `${ANY_AUTH} && ${STAFF_INCL_MENTOR}`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`
});

// Migration 1700000072: startup_contacts — M2M mellan startups och externa kontakter.
await ensureCollection({
  id: 'startup_contacts_collection',
  name: 'startup_contacts',
  type: 'base',
  fields: [
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'contact', type: 'relation', required: true, collectionId: 'contacts_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'role', type: 'text', required: false, max: 100 },
    { name: 'is_primary', type: 'bool', required: false }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_startup_contacts_unique ON startup_contacts (startup, contact)',
    'CREATE INDEX idx_startup_contacts_startup ON startup_contacts (startup)',
    'CREATE INDEX idx_startup_contacts_contact ON startup_contacts (contact)'
  ],
  listRule: READ_OWN_STARTUP_VIA,
  viewRule: READ_OWN_STARTUP_VIA,
  createRule: `${ANY_AUTH} && ${STAFF_ROLES}`,
  updateRule: `${ANY_AUTH} && ${TENANT_VIA_STARTUP} && ${STAFF_ROLES}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_VIA_STARTUP} && ${STAFF_ROLES}`
});

// Migration 1700000074: capital_rounds — historik över mottaget kapital.
await ensureCollection({
  id: 'capital_rounds_collection',
  name: 'capital_rounds',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'type', type: 'select', required: true, maxSelect: 1, values: ['grant', 'equity', 'loan', 'soft_funding', 'convertible', 'other'] },
    { name: 'source', type: 'text', required: true, max: 200 },
    { name: 'amount_sek', type: 'number', required: true, min: 0 },
    { name: 'received_at', type: 'date', required: true },
    { name: 'notes', type: 'editor', required: false }
  ],
  indexes: [
    'CREATE INDEX idx_capital_tenant ON capital_rounds (tenant)',
    'CREATE INDEX idx_capital_startup ON capital_rounds (startup)',
    'CREATE INDEX idx_capital_received ON capital_rounds (received_at)',
    'CREATE INDEX idx_capital_type ON capital_rounds (type)'
  ],
  listRule: READ_OWN_STARTUP_DIRECT,
  viewRule: READ_OWN_STARTUP_DIRECT,
  createRule: `${ANY_AUTH} && ${STAFF_ROLES}`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_ROLES}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`
});

// Migration 1700000075: intellectual_property — IPR per bolag.
await ensureCollection({
  id: 'intellectual_property_collection',
  name: 'intellectual_property',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'type', type: 'select', required: true, maxSelect: 1, values: ['patent', 'utility_model', 'trademark', 'design', 'copyright', 'trade_secret', 'domain', 'other'] },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['idea', 'filed', 'pending', 'granted', 'rejected', 'abandoned', 'expired'] },
    { name: 'external_reference', type: 'text', required: false, max: 200 },
    { name: 'filed_at', type: 'date', required: false },
    { name: 'response_at', type: 'date', required: false },
    { name: 'notes', type: 'editor', required: false }
  ],
  indexes: [
    'CREATE INDEX idx_ipr_tenant ON intellectual_property (tenant)',
    'CREATE INDEX idx_ipr_startup ON intellectual_property (startup)',
    'CREATE INDEX idx_ipr_status ON intellectual_property (status)',
    'CREATE INDEX idx_ipr_type ON intellectual_property (type)'
  ],
  listRule: READ_OWN_STARTUP_DIRECT,
  viewRule: READ_OWN_STARTUP_DIRECT,
  createRule: `${ANY_AUTH} && ${STAFF_ROLES}`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_ROLES}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`
});

// Migration 1700000078: startup_kpis — flexibla nyckeltal per bolag.
await ensureCollection({
  id: 'startup_kpis_collection',
  name: 'startup_kpis',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'kpi_name', type: 'text', required: true, max: 100 },
    { name: 'value_text', type: 'text', required: true, max: 200 },
    { name: 'value_numeric', type: 'number', required: false },
    { name: 'unit', type: 'text', required: false, max: 30 },
    { name: 'measured_at', type: 'date', required: true },
    { name: 'is_current', type: 'bool', required: false }
  ],
  indexes: [
    'CREATE INDEX idx_kpis_tenant ON startup_kpis (tenant)',
    'CREATE INDEX idx_kpis_startup ON startup_kpis (startup)',
    'CREATE INDEX idx_kpis_name ON startup_kpis (kpi_name)',
    'CREATE INDEX idx_kpis_current ON startup_kpis (startup, kpi_name, is_current)',
    'CREATE INDEX idx_kpis_measured ON startup_kpis (measured_at)'
  ],
  listRule: READ_OWN_STARTUP_DIRECT,
  viewRule: READ_OWN_STARTUP_DIRECT,
  createRule: `${ANY_AUTH} && (@request.auth.roles:each ?= "admin" || @request.auth.roles:each ?= "incubator_lead" || @request.auth.roles:each ?= "coach" || @request.auth.roles:each ?= "startup_member")`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (@request.auth.roles:each ?= "admin" || @request.auth.roles:each ?= "incubator_lead" || @request.auth.roles:each ?= "coach" || @request.auth.roles:each ?= "startup_member")`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`
});

// Migration 1700000086: workshop_media — uppladdad workshop-media (video/bild).
await ensureCollection({
  id: 'workshop_media_collection',
  name: 'workshop_media',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'uploaded_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'kind', type: 'select', required: true, maxSelect: 1, values: ['video', 'image'] },
    {
      name: 'file',
      type: 'file',
      required: true,
      maxSelect: 1,
      maxSize: 262144000,
      mimeTypes: [
        'video/mp4',
        'video/webm',
        'video/ogg',
        'video/quicktime',
        'video/x-msvideo',
        'video/x-matroska',
        'video/mpeg',
        'image/png',
        'image/jpeg',
        'image/webp',
        'image/gif'
      ],
      thumbs: []
    },
    { name: 'mime', type: 'text', required: false, max: 150 },
    { name: 'size_bytes', type: 'number', required: false }
  ],
  indexes: ['CREATE INDEX idx_workshop_media_tenant ON workshop_media (tenant)'],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`
});

// Migration 1700000088: education_documents — uppladdade utbildningsresurser.
await ensureCollection({
  id: 'education_documents_collection',
  name: 'education_documents',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'title', type: 'text', required: true, max: 200 },
    { name: 'description', type: 'text', required: false, max: 2000 },
    {
      name: 'file',
      type: 'file',
      required: true,
      maxSelect: 1,
      maxSize: 52428800,
      mimeTypes: [
        'application/pdf',
        'application/vnd.ms-excel',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.ms-powerpoint',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      ],
      thumbs: []
    },
    { name: 'doc_kind', type: 'select', required: true, maxSelect: 1, values: ['pdf', 'excel', 'powerpoint', 'word', 'other'] },
    { name: 'mime', type: 'text', required: false, max: 150 },
    { name: 'size_bytes', type: 'number', required: false },
    // Migration 1700000116: valfri koppling till ett område (workshop_areas).
    { name: 'area', type: 'relation', required: false, collectionId: 'workshop_areas_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'uploaded_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_education_documents_tenant ON education_documents (tenant)',
    'CREATE INDEX idx_education_documents_tenant_area ON education_documents (tenant, area)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  createRule: `${ANY_AUTH} && ${STAFF_INCL_MENTOR}`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`
});

// Migration 1700000089: education_document_assignments — dokument per bolag.
await ensureCollection({
  id: 'education_document_assignments_collection',
  name: 'education_document_assignments',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'document', type: 'relation', required: true, collectionId: 'education_documents_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'instructions', type: 'text', required: false, max: 2000 },
    { name: 'due_date', type: 'date', required: false },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['assigned', 'completed'] },
    { name: 'assigned_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'completed_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'completed_at', type: 'date', required: false },
    { name: 'activity', type: 'relation', required: false, collectionId: 'activities_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_edu_doc_assign_unique ON education_document_assignments (tenant, document, startup)',
    'CREATE INDEX idx_edu_doc_assign_startup ON education_document_assignments (startup)',
    'CREATE INDEX idx_edu_doc_assign_document ON education_document_assignments (document)'
  ],
  listRule: READ_OWN_STARTUP_DIRECT,
  viewRule: READ_OWN_STARTUP_DIRECT,
  createRule: `${ANY_AUTH} && ${STAFF_INCL_MENTOR}`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`
});

// Migration 1700000030: investors — investerarprofiler.
await ensureCollection({
  id: 'investors_collection',
  name: 'investors',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'name', type: 'text', required: true, min: 1, max: 200 },
    { name: 'focus', type: 'json', required: false, maxSize: 4000 },
    { name: 'ticket_min', type: 'number', required: false, min: 0 },
    { name: 'ticket_max', type: 'number', required: false, min: 0 },
    { name: 'warmth', type: 'select', required: true, maxSelect: 1, values: ['hot', 'active', 'tracking', 'later'] },
    { name: 'stage_focus', type: 'json', required: false, maxSize: 4000 },
    { name: 'contact_user', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'website', type: 'url', required: false },
    { name: 'notes', type: 'editor', required: false },
    { name: 'accent', type: 'text', required: false, max: 50 }
  ],
  indexes: ['CREATE INDEX idx_investors_tenant ON investors (tenant)'],
  listRule: READ_STAFF_OR_OBSERVER,
  viewRule: READ_STAFF_OR_OBSERVER,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && @request.auth.roles:each ?= "admin"`
});

// Migration 1700000031: deals — investerar-bolag-matchning.
await ensureCollection({
  id: 'deals_collection',
  name: 'deals',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'investor', type: 'relation', required: true, collectionId: 'investors_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'stage', type: 'select', required: true, maxSelect: 1, values: ['intro', 'meeting', 'dd', 'term_sheet', 'close'] },
    { name: 'amount', type: 'number', required: false, min: 0 },
    { name: 'notes', type: 'editor', required: false },
    { name: 'last_activity', type: 'date', required: false }
  ],
  indexes: [
    'CREATE INDEX idx_deals_tenant ON deals (tenant)',
    'CREATE INDEX idx_deals_stage ON deals (stage)'
  ],
  listRule: READ_STAFF_OR_OBSERVER,
  viewRule: READ_STAFF_OR_OBSERVER,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT}`
});

// Migration 1700000032: incubator_events — pitch-event, konferenser etc.
// Inkluderar counter-fält från 1700000067 + CRM-fält (1700000073) +
// activity_id/source_created/source_updated (1700000134, § 15.2).
await ensureCollection({
  id: 'incubator_events_collection',
  name: 'incubator_events',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'name', type: 'text', required: true, min: 1, max: 200 },
    { name: 'type', type: 'select', required: true, maxSelect: 1, values: ['pitch', 'conference', 'matching', 'hack', 'mingle', 'workshop', 'other'] },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['planned', 'live', 'completed', 'cancelled'] },
    { name: 'starts_at', type: 'date', required: true },
    { name: 'ends_at', type: 'date', required: false },
    { name: 'location', type: 'text', required: false, max: 200 },
    { name: 'description', type: 'editor', required: false },
    { name: 'accent', type: 'text', required: false, max: 50 },
    { name: 'signups_count', type: 'number', required: false, min: 0 },
    { name: 'attended_count', type: 'number', required: false, min: 0 },
    { name: 'leads_count', type: 'number', required: false, min: 0 },
    { name: 'admitted_count', type: 'number', required: false, min: 0 },
    // CRM-fält (migration 1700000073) — Excel-arket "Aktiviteter".
    { name: 'organizer', type: 'text', required: false, max: 200 },
    { name: 'target_audience', type: 'text', required: false, max: 200 },
    { name: 'event_url', type: 'url', required: false },
    { name: 'internal_comment', type: 'editor', required: false },
    { name: 'outcome', type: 'editor', required: false },
    { name: 'owner', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'participant_count', type: 'number', required: false, min: 0 },
    // Externt Excel-id + källtidsstämplar (migration 1700000134).
    { name: 'activity_id', type: 'text', required: false, max: 100 },
    { name: 'source_created', type: 'date', required: false },
    { name: 'source_updated', type: 'date', required: false }
  ],
  indexes: [
    'CREATE INDEX idx_events_tenant ON incubator_events (tenant)',
    'CREATE INDEX idx_events_starts ON incubator_events (starts_at)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT}`
});

// Befintliga instanser: ensureCollection synkar bara regler, inte fält. Lägg
// till CRM-/import-fälten explicit (idempotent — patchCollection hoppar över
// de som redan finns). Annars droppar PB dem vid import → "Ej importerade
// kolumner" (§ 15.2).
await patchCollection('incubator_events', [
  { name: 'organizer', type: 'text', required: false, max: 200 },
  { name: 'target_audience', type: 'text', required: false, max: 200 },
  { name: 'event_url', type: 'url', required: false },
  { name: 'internal_comment', type: 'editor', required: false },
  { name: 'outcome', type: 'editor', required: false },
  { name: 'owner', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
  { name: 'participant_count', type: 'number', required: false, min: 0 },
  { name: 'activity_id', type: 'text', required: false, max: 100 },
  { name: 'source_created', type: 'date', required: false },
  { name: 'source_updated', type: 'date', required: false }
]);

// Migration 1700000033: event_signups — registreringar för events.
await ensureCollection({
  id: 'event_signups_collection',
  name: 'event_signups',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'event', type: 'relation', required: true, collectionId: 'incubator_events_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'name', type: 'text', required: true, min: 1, max: 200 },
    { name: 'email', type: 'email', required: false },
    { name: 'organization', type: 'text', required: false, max: 200 },
    { name: 'stage', type: 'select', required: true, maxSelect: 1, values: ['signup', 'attended', 'meeting', 'application', 'admitted'] },
    { name: 'startup', type: 'relation', required: false, collectionId: 'startups_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'user', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'notes', type: 'text', required: false, max: 1000 }
  ],
  indexes: [
    'CREATE INDEX idx_signups_tenant ON event_signups (tenant)',
    'CREATE INDEX idx_signups_event ON event_signups (event)'
  ],
  // H6 (migration 1700000112): deltagar-PII → medlem ser sitt-bolags + där
  // hen är inbjuden (user); staff/observer ser alla.
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_READ} || @request.auth.id = user || ${MEMBER_OF_STARTUP_REL})`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_READ} || @request.auth.id = user || ${MEMBER_OF_STARTUP_REL})`,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT}`
});

// Migration 1700000077: tasks — polymorf todo-modell för CRM-arbetsflöden.
await ensureCollection({
  id: 'tasks_collection',
  name: 'tasks',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'kind', type: 'select', required: true, maxSelect: 1, values: ['call', 'meeting', 'email', 'prep', 'followup', 'admin', 'other'] },
    { name: 'description', type: 'text', required: true, max: 500 },
    { name: 'details', type: 'editor', required: false },
    { name: 'starts_at', type: 'date', required: false },
    { name: 'due_at', type: 'date', required: false },
    { name: 'completed_at', type: 'date', required: false },
    // Migration 1700000129: + backlog/review (bolagskanbanens 6 kolumner).
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['open', 'in_progress', 'blocked', 'done', 'cancelled', 'backlog', 'review'] },
    { name: 'owner', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    // Migration 1700000129: Movexum-kollegor på kanban-kortet.
    { name: 'assignees', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 20 },
    // Migration 1700000131: + 'mission' (tvärfunktionella team, § 29).
    { name: 'link_kind', type: 'select', required: true, maxSelect: 1, values: ['none', 'startup', 'contact', 'event', 'mission', 'procurement'] },
    { name: 'startup', type: 'relation', required: false, collectionId: 'startups_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'contact', type: 'relation', required: false, collectionId: 'contacts_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'event', type: 'relation', required: false, collectionId: 'incubator_events_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'mission', type: 'relation', required: false, collectionId: 'missions_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    // Migration 1700000152: idempotensnyckeln måste finnas när indexet nedan
    // skapas — annars fäller en tom instans hela bootstrapen ("no such column").
    { name: 'rule_key', type: 'text', required: false, max: 120 }
  ],
  indexes: [
    'CREATE INDEX idx_tasks_tenant ON tasks (tenant)',
    'CREATE INDEX idx_tasks_owner ON tasks (owner)',
    'CREATE INDEX idx_tasks_status ON tasks (status)',
    'CREATE INDEX idx_tasks_due ON tasks (due_at)',
    'CREATE INDEX idx_tasks_startup ON tasks (startup)',
    'CREATE INDEX idx_tasks_contact ON tasks (contact)',
    'CREATE INDEX idx_tasks_event ON tasks (event)',
    // Migration 1700000152 (§ 39): idempotensnyckel för regelgenererade kort.
    "CREATE UNIQUE INDEX idx_tasks_tenant_rule_key ON tasks (tenant, rule_key) WHERE rule_key != ''"
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_READ} || @request.auth.id = owner || ${MEMBER_OF_STARTUP_REL})`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_READ} || @request.auth.id = owner || ${MEMBER_OF_STARTUP_REL})`,
  createRule: `${ANY_AUTH} && ${STAFF_INCL_MENTOR}`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_INCL_MENTOR} || @request.auth.id = owner)`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_LEAD} || @request.auth.id = owner)`
});

// Migration 1700000034: incubator_reports — rapporter till Vinnova m.fl.
await ensureCollection({
  id: 'incubator_reports_collection',
  name: 'incubator_reports',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'title', type: 'text', required: true, min: 1, max: 200 },
    { name: 'recipient', type: 'select', required: true, maxSelect: 1, values: ['vinnova', 'tillvaxtverket', 'region', 'kommun', 'other'] },
    { name: 'recipient_label', type: 'text', required: false, max: 200 },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['draft_ai', 'review', 'sent', 'archived'] },
    { name: 'period_label', type: 'text', required: false, max: 100 },
    { name: 'period_start', type: 'date', required: false },
    { name: 'period_end', type: 'date', required: false },
    { name: 'due_date', type: 'date', required: false },
    { name: 'completion', type: 'number', required: false, min: 0, max: 100 },
    { name: 'sections_json', type: 'json', required: false, maxSize: 1000000 },
    { name: 'preview_md', type: 'editor', required: false },
    { name: 'accent', type: 'text', required: false, max: 50 },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: ['CREATE INDEX idx_reports_tenant ON incubator_reports (tenant)'],
  // OBS: `:each ?=` (inte `?=`) mot multi-select `roles` — PB v0.23.4-buggen,
  // se migration 1700000107. `?=` nekar tyst alla, även admin.
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && @request.auth.roles:each ?= "admin"`
});

// Migration 1700000035: alumni — exit-företag och tidigare grundare.
await ensureCollection({
  id: 'alumni_collection',
  name: 'alumni',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'name', type: 'text', required: true, min: 1, max: 200 },
    { name: 'company', type: 'text', required: false, max: 300 },
    { name: 'exit_year', type: 'number', required: false, min: 1980, max: 2100 },
    { name: 'tag', type: 'select', required: true, maxSelect: 1, values: ['exit', 'scale', 'active', 'mentor', 'paused'] },
    { name: 'bio', type: 'editor', required: false },
    { name: 'contact_email', type: 'email', required: false },
    { name: 'contact_user', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'active_mentor', type: 'bool', required: false },
    { name: 'accent', type: 'text', required: false, max: 50 }
  ],
  indexes: ['CREATE INDEX idx_alumni_tenant ON alumni (tenant)'],
  listRule: READ_STAFF_OR_OBSERVER,
  viewRule: READ_STAFF_OR_OBSERVER,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && @request.auth.roles:each ?= "admin"`
});

// Migration 1700000041: integration_providers — global katalog över leverantörer.
// Inkluderar utökade kategorier från 1700000053 (marketing, learning) och
// 1700000060/1700000173 (company_registry — bolagsregister, § 11.8).
const INTEGRATION_PROVIDER_CATEGORIES = ['microsoft365', 'ai', 'collaboration', 'communication', 'productivity', 'marketing', 'learning', 'company_registry'];
await ensureCollection({
  id: 'integration_providers_col',
  name: 'integration_providers',
  type: 'base',
  fields: [
    { name: 'slug', type: 'text', required: true, min: 1, max: 60 },
    { name: 'name', type: 'text', required: true, min: 1, max: 100 },
    { name: 'category', type: 'select', required: true, maxSelect: 1, values: INTEGRATION_PROVIDER_CATEGORIES },
    { name: 'placeholder', type: 'text', required: false, max: 8 },
    { name: 'tagline', type: 'text', required: false, max: 200 },
    { name: 'description', type: 'text', required: false, max: 2000 },
    { name: 'features', type: 'json', required: false, maxSize: 4000 },
    { name: 'availability', type: 'select', required: true, maxSelect: 1, values: ['planned', 'beta', 'available'] },
    { name: 'sort_order', type: 'number', required: false, min: 0 },
    { name: 'active', type: 'bool', required: false }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_integration_providers_slug ON integration_providers (slug)',
    'CREATE INDEX idx_integration_providers_category ON integration_providers (category, sort_order)'
  ],
  listRule: ANY_AUTH,
  viewRule: ANY_AUTH,
  createRule: `${ANY_AUTH} && @request.auth.roles:each ?= "admin"`,
  updateRule: `${ANY_AUTH} && @request.auth.roles:each ?= "admin"`,
  deleteRule: `${ANY_AUTH} && @request.auth.roles:each ?= "admin"`
});

// Migration 1700000060/1700000173: category-enumet på BEFINTLIGA installs
// (ensureCollection rör inte select-values) + katalograderna för
// bolagsregister-providrarna. Speglar migration 1700000173 och
// apps/web/src/lib/integrations/company-registry/catalog-seed.ts — ändra alla
// tre samtidigt. Utan raden syns Roaring/Bolagsverket inte under Inställningar
// → Integrationer och `connectIntegrationAction` svarar "finns inte i katalogen".
await patchCollection('integration_providers', [], {
  category: { values: INTEGRATION_PROVIDER_CATEGORIES, maxSelect: 1 }
});
for (const provider of [
  {
    slug: 'roaring',
    name: 'Roaring',
    category: 'company_registry',
    placeholder: 'RO',
    tagline: 'Bolagsdata, ägarbild & årsredovisningar (SE)',
    description:
      'Hämtar grunddata (bolagsform, säte, SNI, status, registreringsdatum), årsredovisningsposter (omsättning, anställda, balansomslutning, eget kapital), koncernstruktur och verklig huvudman för bolag med organisationsnummer. Skriver till bolagskortet, den finansiella historiken och ägarbilden — underlag för screening mot art. 22 GBER / de minimis och Vinnovas målgruppskriterier. Fysiska personer lagras utan namn och personnummer.',
    features: [
      'Grunddata + registreringsdatum till bolagskortet',
      'Årsvis omsättning, anställda, balansomslutning och eget kapital',
      'Ägarbild: bolagsägare med org-nr och andel, fysiska personer bara som andel',
      'Idempotent — ägarbilden ersätts per synk, årsrader upsertas per (bolag, år)',
      'Svensk leverantör, EU-hostat'
    ],
    availability: 'available',
    sort_order: 11,
    active: true
  },
  {
    slug: 'bolagsverket',
    name: 'Bolagsverket',
    category: 'company_registry',
    placeholder: 'BV',
    tagline: 'Värdefulla datamängder — primärkälla (SE)',
    description:
      'Bolagsverkets kostnadsfria API för värdefulla datamängder: officiellt namn, bolagsform, registreringsdatum, SNI-kod, status och säte för alla registrerade företag. Primärkälla för grunddata på bolagskortet. Ägarbild och bokslutssiffror ingår inte (årsredovisningar levereras som dokument, inte som poster).',
    features: [
      'Officiell grunddata direkt från registret',
      'Registreringsdatum för 5-årsregeln (art. 22 GBER)',
      'SNI-kod och bolagsstatus',
      'Kostnadsfritt, OAuth2 client credentials',
      'Svensk myndighet — ingen tredjelandsöverföring'
    ],
    availability: 'available',
    sort_order: 12,
    active: true
  }
]) {
  try {
    let existing = null;
    try {
      existing = await pb.collection('integration_providers').getFirstListItem(`slug = "${provider.slug}"`);
    } catch {
      existing = null;
    }
    if (existing) {
      await pb.collection('integration_providers').update(existing.id, provider);
      ok(`integration_providers: ${provider.slug} uppdaterad`);
    } else {
      await pb.collection('integration_providers').create(provider);
      ok(`integration_providers: ${provider.slug} skapad`);
    }
  } catch (err) {
    warn(`integration_providers: kunde inte seeda ${provider.slug}: ${err?.message || err}`);
  }
}

// Migration 1700000041: tenant_integrations — per-tenant kopplingsstatus.
// Inkluderar utökade sync-fält från 1700000053.
await ensureCollection({
  id: 'tenant_integrations_col',
  name: 'tenant_integrations',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'provider', type: 'relation', required: true, collectionId: 'integration_providers_col', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['available', 'pilot_requested', 'connected', 'disabled'] },
    { name: 'requested_message', type: 'text', required: false, max: 2000 },
    { name: 'requested_at', type: 'date', required: false },
    { name: 'requested_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'connected_at', type: 'date', required: false },
    { name: 'config', type: 'json', required: false, maxSize: 50000 },
    { name: 'last_sync_at', type: 'date', required: false },
    { name: 'last_sync_status', type: 'select', required: false, maxSelect: 1, values: ['success', 'failed', 'partial'] },
    { name: 'last_sync_summary', type: 'text', required: false, max: 500 },
    // Migration 1700000188: kostnad per API-anrop (credits + kr/credit), § 11.8.
    { name: 'pricing', type: 'json', required: false, maxSize: 4000 }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_tenant_integration_unique ON tenant_integrations (tenant, provider)',
    'CREATE INDEX idx_tenant_integrations_tenant ON tenant_integrations (tenant)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && @request.auth.roles:each ?= "admin"`
});

// Migration 1700000188: `pricing` på befintliga installationer (ensureCollection
// lägger bara till fält vid skapande av kollektionen).
await patchCollection('tenant_integrations', [
  { name: 'pricing', type: 'json', required: false, maxSize: 4000 }
]);

// Migration 1700000054: integration_records — normaliserad data från syncs.
await ensureCollection({
  id: 'integration_records_col',
  name: 'integration_records',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'tenant_integration', type: 'relation', required: true, collectionId: 'tenant_integrations_col', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'provider_slug', type: 'text', required: true, max: 60 },
    { name: 'external_id', type: 'text', required: true, max: 200 },
    { name: 'record_type', type: 'text', required: true, max: 60 },
    { name: 'title', type: 'text', required: false, max: 300 },
    { name: 'summary', type: 'text', required: false, max: 1000 },
    { name: 'url', type: 'text', required: false, max: 1000 },
    { name: 'startup', type: 'relation', required: false, collectionId: 'startups_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'occurred_at', type: 'date', required: false },
    { name: 'payload', type: 'json', required: false, maxSize: 20000 },
    { name: 'synced_at', type: 'date', required: true }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_integration_records_unique ON integration_records (tenant_integration, record_type, external_id)',
    'CREATE INDEX idx_integration_records_tenant ON integration_records (tenant)',
    'CREATE INDEX idx_integration_records_provider ON integration_records (provider_slug, record_type)'
  ],
  listRule: READ_STAFF_OR_OBSERVER,
  viewRule: READ_STAFF_OR_OBSERVER,
  createRule: null,
  updateRule: null,
  deleteRule: null
});

// Migration 1700000054: integration_sync_runs — audit-trail per sync.
await ensureCollection({
  id: 'integration_sync_runs_col',
  name: 'integration_sync_runs',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'tenant_integration', type: 'relation', required: true, collectionId: 'tenant_integrations_col', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'provider_slug', type: 'text', required: true, max: 60 },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['started', 'success', 'failed', 'partial'] },
    { name: 'triggered_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'started_at', type: 'date', required: true },
    { name: 'finished_at', type: 'date', required: false },
    { name: 'duration_ms', type: 'number', required: false, min: 0 },
    { name: 'records_created', type: 'number', required: false, min: 0 },
    { name: 'records_updated', type: 'number', required: false, min: 0 },
    { name: 'records_skipped', type: 'number', required: false, min: 0 },
    { name: 'error_message', type: 'text', required: false, max: 1000 }
  ],
  indexes: [
    'CREATE INDEX idx_integration_sync_runs_tenant ON integration_sync_runs (tenant, started_at)',
    'CREATE INDEX idx_integration_sync_runs_ti ON integration_sync_runs (tenant_integration, started_at)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`,
  createRule: null,
  updateRule: null,
  deleteRule: null
});

// Migration 1700000053: web_cache — sanerad text-cache för web-fetch.
await ensureCollection({
  id: 'web_cache_collection',
  name: 'web_cache',
  type: 'base',
  fields: [
    { name: 'source', type: 'text', required: true, min: 1, max: 60 },
    { name: 'body', type: 'text', required: false, max: 16000 },
    { name: 'fetched_at', type: 'date', required: true }
  ],
  indexes: ['CREATE INDEX idx_web_cache_source ON web_cache (source, fetched_at)'],
  listRule: ANY_AUTH,
  viewRule: ANY_AUTH,
  createRule: ANY_AUTH,
  updateRule: ANY_AUTH,
  deleteRule: ANY_AUTH
});

// Migration 1700000058: ai_usage_events — central audit-logg för Mistral-anrop.
await ensureCollection({
  id: 'ai_usage_events_collection',
  name: 'ai_usage_events',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    // Migration 1700000185: valfritt — anonyma publika flöden loggas via superuser.
    { name: 'user', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'surface', type: 'select', required: true, maxSelect: 1, values: ['toolbox', 'tool_chat', 'dashboard_chat', 'startup_chat', 'intl', 'suggestions', 'workshop_run', 'connector_chat'] },
    { name: 'model', type: 'text', required: true, max: 100 },
    // Migration 1700000145: talfälten är VALFRIA — PB tolkar 0 som "tomt" för
    // ett required nummerfält, vilket tyst tappade alla events med tokens_out
    // = 0 (embeddings, tomma Voxtral-svar) eller cost = 0 (§ 9.6, § 28).
    { name: 'tokens_in', type: 'number', required: false, min: 0 },
    { name: 'tokens_out', type: 'number', required: false, min: 0 },
    { name: 'cost_estimate_usd', type: 'number', required: false, min: 0 },
    { name: 'tool_run', type: 'relation', required: false, collectionId: 'tool_runs_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'error', type: 'text', required: false, max: 500 }
  ],
  indexes: [
    'CREATE INDEX idx_ai_usage_events_tenant ON ai_usage_events (tenant)',
    'CREATE INDEX idx_ai_usage_events_user ON ai_usage_events (user)',
    'CREATE INDEX idx_ai_usage_events_tokens_out ON ai_usage_events (tokens_out)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`,
  createRule: `${ANY_AUTH} && @request.auth.id = user`,
  updateRule: null,
  deleteRule: null
});

// Migration 1700000145 (befintliga installs): släpp required på talfälten så
// att 0-värden (embeddings, tomma Voxtral-svar, okänd prismodell) kan lagras.
await patchCollection('ai_usage_events', [], {
  tokens_in: { required: false },
  tokens_out: { required: false },
  cost_estimate_usd: { required: false },
  // Migration 1700000185: `user` valfritt — publika flöden (publik
  // kompass-chatt, AI-sammanställning av formulär/quiz) saknar inloggad
  // användare och loggas anonymt via superuser. createRule oförändrad.
  user: { required: false, minSelect: 0 }
});

// Migration 1700000185: ai_usage_monthly — månadsrollup per tenant (§ 9.6).
// Hålls aktuell atomiskt av hooks/ai_usage_rollup.pb.js; backfillen görs av
// migrationen (här skapas bara kollektionen om den saknas). Bara superuser
// skriver; staff/observer i samma tenant läser.
await ensureCollection({
  id: 'ai_usage_monthly_collection',
  name: 'ai_usage_monthly',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'month', type: 'text', required: true, min: 7, max: 7, pattern: '^\\d{4}-\\d{2}$' },
    // Talfälten VALFRIA — PB tolkar 0 som "tomt" för required (§ 9.6).
    { name: 'cost_usd', type: 'number', required: false, min: 0 },
    { name: 'tokens_in', type: 'number', required: false, min: 0 },
    { name: 'tokens_out', type: 'number', required: false, min: 0 },
    { name: 'events', type: 'number', required: false, min: 0 }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_ai_usage_monthly_tenant_month ON ai_usage_monthly (tenant, month)',
    'CREATE INDEX idx_ai_usage_monthly_month ON ai_usage_monthly (month)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_READ}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_READ}`,
  createRule: null,
  updateRule: null,
  deleteRule: null
});

// Migration 1700000059: startup_financials — årsmetrics per bolag.
await ensureCollection({
  id: 'startup_financials_col',
  name: 'startup_financials',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'year', type: 'number', required: true, min: 1980, max: 2100 },
    { name: 'employees', type: 'number', required: false, min: 0, max: 100000 },
    { name: 'revenue_sek', type: 'number', required: false },
    { name: 'personnel_cost_sek', type: 'number', required: false },
    { name: 'corporate_tax_sek', type: 'number', required: false },
    { name: 'source', type: 'select', required: true, maxSelect: 1, values: ['manual', 'import_excel', 'allabolag', 'other'] },
    { name: 'synced_at', type: 'date', required: false }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_financials_startup_year ON startup_financials (startup, year)',
    'CREATE INDEX idx_financials_tenant ON startup_financials (tenant)'
  ],
  listRule: READ_OWN_STARTUP_DIRECT,
  viewRule: READ_OWN_STARTUP_DIRECT,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && @request.auth.roles:each ?= "admin"`
});

// Migration 1700000171 (§ 11.8): balansomslutning/eget kapital/resultat +
// källvärdena roaring/bolagsverket på startup_financials. Migration
// 1700000189 (§ 51): beslutad utdelning per år (dividend_sek +
// dividend_reported). patchCollection ERSÄTTER values → hela listan anges.
await patchCollection(
  'startup_financials',
  [
    { name: 'balance_sheet_sek', type: 'number', required: false },
    { name: 'equity_sek', type: 'number', required: false },
    { name: 'net_result_sek', type: 'number', required: false },
    { name: 'dividend_sek', type: 'number', required: false, min: 0 },
    { name: 'dividend_reported', type: 'bool', required: false }
  ],
  { source: { values: ['manual', 'import_excel', 'allabolag', 'other', 'roaring', 'bolagsverket'] } }
);

// Migration 1700000172 (§ 11.8): startup_ownership — ägarbild från
// bolagsregister (Roaring) eller manuell. Fysiska personer utan namn/org-nr.
// Tenant-bred STAFF/OBSERVER-data (§ 21.3); createRule bara auth-fält.
await ensureCollection({
  id: 'startup_ownership_col',
  name: 'startup_ownership',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'direction', type: 'select', required: true, maxSelect: 1, values: ['owner', 'holding'] },
    { name: 'owner_kind', type: 'select', required: true, maxSelect: 1, values: ['company', 'person', 'public_body', 'investor', 'other'] },
    { name: 'name', type: 'text', required: false, max: 200 },
    { name: 'org_nr', type: 'text', required: false, max: 20 },
    { name: 'capital_pct', type: 'number', required: false, min: 0, max: 100 },
    { name: 'voting_pct', type: 'number', required: false, min: 0, max: 100 },
    { name: 'pct_min', type: 'number', required: false, min: 0, max: 100 },
    { name: 'pct_max', type: 'number', required: false, min: 0, max: 100 },
    { name: 'control_basis', type: 'text', required: false, max: 200 },
    { name: 'indirect', type: 'bool', required: false },
    { name: 'relation', type: 'select', required: false, maxSelect: 1, values: ['independent', 'partner', 'linked', 'unknown'] },
    { name: 'source', type: 'select', required: true, maxSelect: 1, values: ['manual', 'roaring', 'bolagsverket', 'allabolag'] },
    { name: 'synced_at', type: 'date', required: false },
    { name: 'note', type: 'text', required: false, max: 500 },
    // Migration 1700000182: vilken datadel raden kom från (valbar hämtning).
    { name: 'source_part', type: 'text', required: false, max: 40, pattern: '^[a-z_]*$' },
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true }
  ],
  indexes: [
    'CREATE INDEX idx_startup_ownership_tenant ON startup_ownership (tenant)',
    'CREATE INDEX idx_startup_ownership_startup ON startup_ownership (startup, direction)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_READ}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_READ}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`
});

// Migration 1700000061: agent_actions — audit-logg för dataändringar via skrivlager.
await ensureCollection({
  id: 'agent_actions_collection',
  name: 'agent_actions',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'actor', type: 'relation', required: true, collectionId: usersId, cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'actor_kind', type: 'select', required: true, maxSelect: 1, values: ['user', 'agent'] },
    { name: 'agent', type: 'relation', required: false, collectionId: 'tools_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'tool_run', type: 'relation', required: false, collectionId: 'tool_runs_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'action_type', type: 'select', required: true, maxSelect: 1, values: ['update', 'create', 'revert'] },
    { name: 'collection', type: 'text', required: true, max: 64 },
    { name: 'record_id', type: 'text', required: true, max: 32 },
    { name: 'field', type: 'text', required: false, max: 64 },
    { name: 'before_value', type: 'json', required: false },
    { name: 'after_value', type: 'json', required: false }
  ],
  indexes: [
    'CREATE INDEX idx_agent_actions_tenant ON agent_actions (tenant)',
    'CREATE INDEX idx_agent_actions_record ON agent_actions (collection, record_id)',
    'CREATE INDEX idx_agent_actions_actor ON agent_actions (actor)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_LEAD} || @request.auth.id = actor)`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_LEAD} || @request.auth.id = actor)`,
  createRule: `${ANY_AUTH} && @request.auth.id = actor`,
  updateRule: null,
  deleteRule: null
});

// Migration 1700000061: tool_schedules — CRON-schemaläggning för AI-agenter.
await ensureCollection({
  id: 'tool_schedules_col',
  name: 'tool_schedules',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'tool', type: 'relation', required: true, collectionId: 'tools_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'enabled', type: 'bool', required: false },
    { name: 'cron_expression', type: 'text', required: true, max: 120 },
    { name: 'timezone', type: 'text', required: false, max: 60 },
    { name: 'next_run_at', type: 'date', required: false },
    { name: 'last_run_at', type: 'date', required: false },
    { name: 'last_run', type: 'relation', required: false, collectionId: 'tool_runs_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_tool_schedules_unique ON tool_schedules (tenant, tool)',
    'CREATE INDEX idx_tool_schedules_due ON tool_schedules (enabled, next_run_at)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`
});

// Startupkompassen/inflöde (migrationer 1700000039, 1700000049,
// 1700000108, 1700000109, 1700000110, 1700000112).
// Viktigt: dessa collectioner skapades historiskt bara via migrationer.
// Vid API-bootstrapad instans saknas de helt, vilket fäller baseline.
await ensureCollection({
  id: 'compass_lead_sources_collection',
  name: 'compass_lead_sources',
  type: 'base',
  fields: [
    { name: 'key', type: 'text', required: true, min: 1, max: 50 },
    { name: 'label', type: 'text', required: true, max: 100 },
    { name: 'icon', type: 'text', required: false, max: 50 },
    { name: 'color', type: 'text', required: false, max: 20 },
    { name: 'sort_order', type: 'number', required: false }
  ],
  indexes: ['CREATE UNIQUE INDEX idx_compass_lead_sources_key ON compass_lead_sources (key)'],
  listRule: ANY_AUTH,
  viewRule: ANY_AUTH,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${COMPASS_STAFF_EACH}`,
  deleteRule: `${ANY_AUTH} && ${COMPASS_STAFF_EACH}`
});

await ensureCollection({
  id: 'compass_leads_collection',
  name: 'compass_leads',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'name', type: 'text', required: true, min: 1, max: 200 },
    { name: 'email', type: 'email', required: false },
    { name: 'phone', type: 'text', required: false, max: 50 },
    { name: 'organization', type: 'text', required: false, max: 200 },
    { name: 'idea_summary', type: 'text', required: false, max: 4000 },
    { name: 'idea_category', type: 'text', required: false, max: 100 },
    { name: 'source_key', type: 'text', required: true, max: 50 },
    { name: 'source_detail', type: 'text', required: false, max: 200 },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['new', 'contacted', 'meeting-booked', 'evaluating', 'accepted', 'declined'] },
    { name: 'score', type: 'number', required: false, min: 0, max: 100 },
    { name: 'score_reasoning', type: 'text', required: false, max: 4000 },
    { name: 'assigned_to', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'notes', type: 'text', required: false, max: 8000 },
    { name: 'tags', type: 'select', required: false, maxSelect: 12, values: ['sustainable', 'tech', 'service', 'product', 'local', 'international', 'student', 'researcher', 'female-led', 'social-impact', 'b2b', 'b2c'] },
    { name: 'consent_at', type: 'date', required: false },
    { name: 'last_contact_at', type: 'date', required: false },
    { name: 'utm_source', type: 'text', required: false, max: 100 },
    { name: 'utm_medium', type: 'text', required: false, max: 100 },
    { name: 'utm_campaign', type: 'text', required: false, max: 100 },
    { name: 'utm_term', type: 'text', required: false, max: 100 },
    { name: 'utm_content', type: 'text', required: false, max: 200 },
    { name: 'referrer_url', type: 'text', required: false, max: 500 },
    { name: 'landing_module', type: 'text', required: false, max: 100 },
    { name: 'market_scan', type: 'json', required: false, maxSize: 200000 },
    { name: 'ai_review', type: 'json', required: false, maxSize: 200000 },
    { name: 'converted_startup', type: 'relation', required: false, collectionId: 'startups_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'converted_at', type: 'date', required: false },
    { name: 'quiz_result_bucket', type: 'text', required: false, max: 60 },
    { name: 'quiz_score', type: 'number', required: false, min: 0 },
    // Genomförandestatus (migration 1700000192, § 23.10). Saknat = slutförd.
    { name: 'completion', type: 'select', required: false, maxSelect: 1, values: ['in_progress', 'completed', 'abandoned'] },
    // Avsnittet "Dina uppgifter" (migration 1700000208, § 23.11). founder_gender
    // = art. 9-klass (fältmaskas för AI); kommun/referral_channel = nycklar ur
    // packages/shared/src/compass-contact.ts (text, validerade i koden).
    { name: 'founder_gender', type: 'select', required: false, maxSelect: 1, values: ['kvinna', 'man', 'mixat_team', 'vill_inte_ange'] },
    { name: 'team_members', type: 'text', required: false, max: 2000 },
    { name: 'kommun', type: 'text', required: false, max: 80 },
    { name: 'referral_channel', type: 'text', required: false, max: 60 },
    // Hemsida + övrig information (migration 1700000215, § 23.12).
    { name: 'website', type: 'text', required: false, max: 300 },
    { name: 'other_info', type: 'text', required: false, max: 3000 }
  ],
  indexes: [
    'CREATE INDEX idx_compass_leads_tenant_status ON compass_leads (tenant, status)',
    'CREATE INDEX idx_compass_leads_tenant_completion ON compass_leads (tenant, completion)',
    'CREATE INDEX idx_compass_leads_tenant_name ON compass_leads (tenant, name)',
    'CREATE INDEX idx_compass_leads_tenant_source ON compass_leads (tenant, source_key)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${COMPASS_STAFF_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${COMPASS_STAFF_EACH}`,
  createRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${COMPASS_STAFF_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${COMPASS_STAFF_EACH}`
});

await ensureCollection({
  id: 'compass_conversations_collection',
  name: 'compass_conversations',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'lead', type: 'relation', required: false, collectionId: 'compass_leads_collection', cascadeDelete: true, minSelect: 0, maxSelect: 1 },
    { name: 'module_slug', type: 'text', required: false, max: 100 },
    { name: 'session_token', type: 'text', required: false, max: 100 },
    { name: 'visitor_ip_hash', type: 'text', required: false, max: 100 },
    { name: 'extracted_data', type: 'json', required: false, maxSize: 200000 },
    { name: 'status', type: 'select', required: false, maxSelect: 1, values: ['active', 'completed', 'abandoned'] }
  ],
  indexes: [
    'CREATE INDEX idx_compass_conv_tenant_status ON compass_conversations (tenant, status)',
    'CREATE INDEX idx_compass_conv_lead ON compass_conversations (lead)',
    'CREATE INDEX idx_compass_conv_session ON compass_conversations (session_token)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${COMPASS_STAFF_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${COMPASS_STAFF_EACH}`,
  createRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${COMPASS_STAFF_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${COMPASS_STAFF_EACH}`
});

// Bilagor från en publik intag-modul (migration 1700000215, § 23.12). Bara
// servern skapar (createRule null); filen är protected och serveras via den
// tenant-scopade proxyn /api/inflode/leads/[id]/attachments/[aid].
await ensureCollection({
  id: 'compass_lead_attachments_collection',
  name: 'compass_lead_attachments',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'lead', type: 'relation', required: false, collectionId: 'compass_leads_collection', cascadeDelete: true, minSelect: 0, maxSelect: 1 },
    { name: 'module_slug', type: 'text', required: false, max: 100 },
    { name: 'session_hash', type: 'text', required: false, max: 64 },
    {
      name: 'file', type: 'file', required: true, maxSelect: 1, maxSize: 26214400, protected: true,
      mimeTypes: [
        'application/pdf',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'application/vnd.ms-powerpoint',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.ms-excel',
        'image/png',
        'image/jpeg',
        'image/webp'
      ]
    },
    { name: 'filename', type: 'text', required: false, max: 200 },
    { name: 'mime', type: 'text', required: false, max: 120 },
    { name: 'size_bytes', type: 'number', required: false, min: 0 }
  ],
  indexes: [
    'CREATE INDEX idx_compass_lead_att_lead ON compass_lead_attachments (lead)',
    'CREATE INDEX idx_compass_lead_att_session ON compass_lead_attachments (tenant, module_slug, session_hash)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${COMPASS_STAFF_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${COMPASS_STAFF_EACH}`,
  createRule: null,
  updateRule: null,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${COMPASS_STAFF_EACH}`
});

await ensureCollection({
  id: 'compass_messages_collection',
  name: 'compass_messages',
  type: 'base',
  fields: [
    { name: 'conversation', type: 'relation', required: true, collectionId: 'compass_conversations_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'role', type: 'select', required: true, maxSelect: 1, values: ['user', 'assistant', 'system'] },
    { name: 'content', type: 'text', required: true, max: 20000 },
    { name: 'tokens_in', type: 'number', required: false, min: 0 },
    { name: 'tokens_out', type: 'number', required: false, min: 0 },
    { name: 'model', type: 'text', required: false, max: 100 }
  ],
  indexes: ['CREATE INDEX idx_compass_msg_conv ON compass_messages (conversation)'],
  listRule: `${ANY_AUTH} && @request.auth.tenant = conversation.tenant && ${COMPASS_STAFF_EACH}`,
  viewRule: `${ANY_AUTH} && @request.auth.tenant = conversation.tenant && ${COMPASS_STAFF_EACH}`,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && @request.auth.tenant = conversation.tenant && ${COMPASS_STAFF_EACH}`,
  deleteRule: `${ANY_AUTH} && @request.auth.tenant = conversation.tenant && ${COMPASS_STAFF_EACH}`
});

await ensureCollection({
  id: 'compass_modules_collection',
  name: 'compass_modules',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'slug', type: 'text', required: true, min: 1, max: 100 },
    { name: 'name', type: 'text', required: true, max: 200 },
    { name: 'description', type: 'text', required: false, max: 1000 },
    { name: 'flow_type', type: 'select', required: true, maxSelect: 1, values: ['chat', 'wizard', 'quiz'] },
    { name: 'system_prompt', type: 'editor', required: false },
    { name: 'consent_note', type: 'text', required: false, max: 2000 },
    { name: 'is_active', type: 'bool', required: false },
    { name: 'model', type: 'select', required: false, maxSelect: 1, values: ['mistral-large-latest', 'mistral-medium-latest', 'mistral-small-latest'] },
    { name: 'sort_order', type: 'number', required: false },
    { name: 'public_url_enabled', type: 'bool', required: false },
    { name: 'target_audience', type: 'text', required: false, max: 500 },
    { name: 'success_message', type: 'text', required: false, max: 2000 },
    { name: 'redirect_url', type: 'text', required: false, max: 500 },
    { name: 'theme_color', type: 'text', required: false, max: 20 },
    { name: 'intro_message', type: 'text', required: false, max: 2000 },
    { name: 'public_slug', type: 'text', required: false, max: 100 },
    { name: 'result_buckets', type: 'json', required: false, maxSize: 100000 },
    { name: 'welcome_title', type: 'text', required: false, max: 200 },
    { name: 'welcome_body', type: 'text', required: false, max: 4000 },
    { name: 'hero_eyebrow', type: 'text', required: false, max: 120 },
    { name: 'chat_persona', type: 'text', required: false, max: 4000 },
    { name: 'max_exchanges', type: 'number', required: false, min: 0 },
    { name: 'require_email', type: 'bool', required: false },
    { name: 'require_phone', type: 'bool', required: false },
    { name: 'require_organization', type: 'bool', required: false },
    { name: 'notify_emails', type: 'text', required: false, max: 1000 },
    // Fält som lagts till av senare migrationer (1700000122/124/125/138/141/
    // 154). ensureCollection lägger BARA till saknade fält, aldrig tar bort —
    // så en instans som reconcile:as via detta skript (i stället för PB:s
    // auto-migrate) får samma schema som appen förväntar sig. Utan dem
    // släpper PB fälten tyst vid skrivning (omslagsbild, kedja, mall …).
    {
      name: 'hero_image',
      type: 'file',
      required: false,
      maxSelect: 1,
      maxSize: 15728640,
      mimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml'],
      thumbs: []
    },
    {
      name: 'hero_video',
      type: 'file',
      required: false,
      maxSelect: 1,
      maxSize: 209715200,
      mimeTypes: [
        'video/mp4',
        'video/webm',
        'video/ogg',
        'video/quicktime',
        'video/x-msvideo',
        'video/x-matroska',
        'video/mpeg'
      ],
      thumbs: []
    },
    { name: 'next_module', type: 'relation', required: false, collectionId: 'compass_modules_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'linked_event', type: 'relation', required: false, collectionId: 'incubator_events_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'create_lead', type: 'bool', required: false },
    // Mall för den publika sidan (CLAUDE.md § 23.7) — MÅSTE spegla
    // COMPASS_LAYOUTS i packages/shared/src/compass-layout.ts.
    { name: 'layout', type: 'select', required: false, maxSelect: 1, values: ['classic', 'split_left', 'split_right', 'cover', 'panel', 'minimal'] },
    // Migration 1700000160 (§ 43): Startupkompassen som enkätmotor. MÅSTE
    // spegla COMPASS_PURPOSES / SURVEY_SUBJECT_KINDS i compass-survey.ts.
    { name: 'purpose', type: 'select', required: false, maxSelect: 1, values: ['intake', 'survey'] },
    { name: 'subject_kind', type: 'select', required: false, maxSelect: 1, values: ['none', 'startup', 'event', 'partner', 'staff'] },
    { name: 'anonymous', type: 'bool', required: false },
    // Avsnittet "Dina uppgifter" (migration 1700000208, § 23.11): läge per
    // kontaktfält (hidden/optional/required). Saknat ⇒ legacy-booleanerna.
    { name: 'contact_fields', type: 'json', required: false, maxSize: 4000 },
    // Engelsk version (migration 1700000216, § 23.13): granskade översättningar
    // av besökartexterna. Format i packages/shared/src/compass-i18n.ts.
    { name: 'translations', type: 'json', required: false, maxSize: 1000000 }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_compass_modules_tenant_slug ON compass_modules (tenant, slug)',
    'CREATE INDEX idx_compass_modules_tenant_active ON compass_modules (tenant, is_active)',
    "CREATE UNIQUE INDEX idx_compass_modules_public_slug ON compass_modules (public_slug) WHERE public_slug != ''"
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  createRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${COMPASS_STAFF_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${COMPASS_STAFF_EACH}`
});

await ensureCollection({
  id: 'compass_questions_collection',
  name: 'compass_questions',
  type: 'base',
  fields: [
    { name: 'module', type: 'relation', required: true, collectionId: 'compass_modules_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'key', type: 'text', required: true, max: 100 },
    { name: 'prompt', type: 'text', required: true, max: 2000 },
    { name: 'help_text', type: 'text', required: false, max: 1000 },
    { name: 'topic', type: 'text', required: false, max: 80 },
    { name: 'input_type', type: 'select', required: true, maxSelect: 1, values: ['short_text', 'long_text', 'choice', 'multi_choice', 'scale', 'email', 'phone'] },
    { name: 'choices', type: 'json', required: false, maxSize: 50000 },
    { name: 'required', type: 'bool', required: false },
    { name: 'sort_order', type: 'number', required: false }
  ],
  indexes: [
    'CREATE INDEX idx_compass_questions_module_sort ON compass_questions (module, sort_order)',
    'CREATE UNIQUE INDEX idx_compass_questions_module_key ON compass_questions (module, key)'
  ],
  listRule: `${ANY_AUTH} && @request.auth.tenant = module.tenant`,
  viewRule: `${ANY_AUTH} && @request.auth.tenant = module.tenant`,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && @request.auth.tenant = module.tenant && ${COMPASS_STAFF_EACH}`,
  deleteRule: `${ANY_AUTH} && @request.auth.tenant = module.tenant && ${COMPASS_STAFF_EACH}`
});

await ensureCollection({
  id: 'compass_responses_collection',
  name: 'compass_responses',
  type: 'base',
  fields: [
    { name: 'conversation', type: 'relation', required: true, collectionId: 'compass_conversations_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'question', type: 'relation', required: true, collectionId: 'compass_questions_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'value', type: 'text', required: false, max: 8000 },
    { name: 'value_json', type: 'json', required: false, maxSize: 200000 }
  ],
  indexes: [
    'CREATE INDEX idx_compass_responses_conv ON compass_responses (conversation)',
    'CREATE INDEX idx_compass_responses_q ON compass_responses (question)'
  ],
  listRule: `${ANY_AUTH} && @request.auth.tenant = conversation.tenant && ${COMPASS_STAFF_EACH}`,
  viewRule: `${ANY_AUTH} && @request.auth.tenant = conversation.tenant && ${COMPASS_STAFF_EACH}`,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && @request.auth.tenant = conversation.tenant && ${COMPASS_STAFF_EACH}`,
  deleteRule: `${ANY_AUTH} && @request.auth.tenant = conversation.tenant && ${COMPASS_STAFF_EACH}`
});

await ensureCollection({
  id: 'compass_security_events_collection',
  name: 'compass_security_events',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'actor', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'kind', type: 'select', required: true, maxSelect: 1, values: ['login', 'logout', 'invite_sent', 'invite_accepted', 'role_change', 'lead_delete', 'lead_export', 'lead_erase', 'module_publish', 'module_unpublish', 'brand_update', 'failed_login', 'rate_limit'] },
    { name: 'subject', type: 'text', required: false, max: 200 },
    { name: 'meta', type: 'json', required: false, maxSize: 50000 },
    { name: 'ip_hash', type: 'text', required: false, max: 100 }
  ],
  indexes: [
    'CREATE INDEX idx_compass_sec_tenant_kind ON compass_security_events (tenant, kind)',
    'CREATE INDEX idx_compass_sec_kind ON compass_security_events (kind)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${COMPASS_STAFF_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${COMPASS_STAFF_EACH}`,
  createRule: null,
  updateRule: null,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${ADMIN_EACH}`
});

await ensureCollection({
  id: 'compass_brand_collection',
  name: 'compass_brand',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'key', type: 'text', required: true, max: 100 },
    { name: 'value', type: 'text', required: false, max: 4000 },
    { name: 'value_json', type: 'json', required: false, maxSize: 200000 }
  ],
  indexes: ['CREATE UNIQUE INDEX idx_compass_brand_tenant_key ON compass_brand (tenant, key)'],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  createRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${COMPASS_STAFF_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${COMPASS_STAFF_EACH}`
});

// Seeda standardkällor om de saknas (idempotent på key).
for (const source of [
  { key: 'event', label: 'Event', icon: 'calendar', color: '#f0d22e', sort_order: 0 },
  { key: 'web', label: 'Webbformulär', icon: 'globe', color: '#00a8de', sort_order: 1 },
  { key: 'social', label: 'Sociala medier', icon: 'share', color: '#8e6fd6', sort_order: 2 },
  { key: 'referral', label: 'Rekommendation', icon: 'users', color: '#4a7d4a', sort_order: 3 },
  { key: 'call', label: 'Samtal', icon: 'phone', color: '#d67e47', sort_order: 4 },
  { key: 'ai-chat', label: 'AI-intag', icon: 'sparkles', color: '#002c40', sort_order: 5 }
]) {
  await ensureRecord('compass_lead_sources', `key = "${source.key}"`, source);
}

// Migration 1700000079: agent_memory.
await ensureCollection({
  id: 'agent_memory_col',
  name: 'agent_memory',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: false, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 0, maxSelect: 1 },
    { name: 'key', type: 'text', required: true, max: 200 },
    { name: 'content', type: 'text', required: true, max: 8000 },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'updated_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_agent_memory_unique ON agent_memory (tenant, startup, key)',
    'CREATE INDEX idx_agent_memory_tenant ON agent_memory (tenant)',
    'CREATE INDEX idx_agent_memory_startup ON agent_memory (startup)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`,
  createRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`
});

// Migration 1700000155: agent_memory.category (kategori för överblick på
// /installningar/ai-minne). Värdena speglar AGENT_MEMORY_CATEGORIES i
// packages/shared/src/agent-memory.ts.
await patchCollection('agent_memory', [
  {
    name: 'category',
    type: 'select',
    required: false,
    maxSelect: 1,
    values: ['terminologi', 'datatolkning', 'arbetssatt', 'bolag', 'portfolj', 'processer', 'ovrigt']
  }
]);

// Migration 1700000080: tool_knowledge.
await ensureCollection({
  id: 'tool_knowledge_col',
  name: 'tool_knowledge',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'tool', type: 'relation', required: true, collectionId: 'tools_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'title', type: 'text', required: false, max: 200 },
    { name: 'filename', type: 'text', required: true, min: 1, max: 300 },
    { name: 'mime', type: 'text', required: false, max: 120 },
    { name: 'size_bytes', type: 'number', required: false, min: 0, onlyInt: true },
    {
      name: 'file',
      type: 'file',
      required: false,
      maxSelect: 1,
      maxSize: 10485760,
      mimeTypes: [
        'application/pdf',
        'text/plain',
        'text/markdown',
        'text/csv',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      ]
    },
    { name: 'extracted_text', type: 'text', required: false, max: 80000 },
    { name: 'char_count', type: 'number', required: false, min: 0, onlyInt: true },
    { name: 'redacted', type: 'bool', required: false },
    { name: 'sort_order', type: 'number', required: false, onlyInt: true },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_tool_knowledge_tenant ON tool_knowledge (tenant)',
    'CREATE INDEX idx_tool_knowledge_tool ON tool_knowledge (tool)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`
});

// Migration 1700000081: tool_versions.
await ensureCollection({
  id: 'tool_versions_col',
  name: 'tool_versions',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'tool', type: 'relation', required: true, collectionId: 'tools_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'version', type: 'number', required: true, min: 1, onlyInt: true },
    { name: 'snapshot', type: 'json', required: true, maxSize: 200000 },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_tool_versions_unique ON tool_versions (tool, version)',
    'CREATE INDEX idx_tool_versions_tenant ON tool_versions (tenant)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: null,
  deleteRule: null
});

// Migration 1700000082: tool_triggers.
await ensureCollection({
  id: 'tool_triggers_col',
  name: 'tool_triggers',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'tool', type: 'relation', required: true, collectionId: 'tools_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'event', type: 'select', required: true, maxSelect: 1, values: ['startup_created'] },
    { name: 'enabled', type: 'bool', required: false },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_tool_triggers_unique ON tool_triggers (tenant, tool, event)',
    'CREATE INDEX idx_tool_triggers_event ON tool_triggers (event)',
    'CREATE INDEX idx_tool_triggers_tenant ON tool_triggers (tenant)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD}`
});

// Migration 1700000093/94/95: de minimis.
await ensureCollection({
  id: 'de_minimis_regelverk_collection',
  name: 'de_minimis_regelverk',
  type: 'base',
  fields: [
    { name: 'kod', type: 'select', required: true, maxSelect: 1, values: ['ALLMAN', 'SGEI', 'JORDBRUK', 'FISKE'] },
    { name: 'forordning_text', type: 'text', required: true, max: 300 },
    { name: 'tillampning', type: 'text', required: true, max: 300 },
    { name: 'tak_eur', type: 'number', required: true, min: 0 },
    { name: 'period', type: 'select', required: true, maxSelect: 1, values: ['RULLANDE_3AR', 'BESKATTNINGSAR_3'] },
    { name: 'giltig_t_o_m', type: 'date', required: false },
    { name: 'sort_order', type: 'number', required: false }
  ],
  indexes: ['CREATE UNIQUE INDEX idx_de_minimis_regelverk_kod ON de_minimis_regelverk (kod)'],
  listRule: ANY_AUTH,
  viewRule: ANY_AUTH,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && @request.auth.roles:each ?= "admin"`,
  deleteRule: `${ANY_AUTH} && @request.auth.roles:each ?= "admin"`
});

for (const regel of [
  { kod: 'ALLMAN', forordning_text: '(EU) 2023/2831', tillampning: 'Allmänt stöd av mindre betydelse', tak_eur: 300000, period: 'RULLANDE_3AR', giltig_t_o_m: '2030-12-31', sort_order: 10 },
  { kod: 'SGEI', forordning_text: '(EU) 2023/2832', tillampning: 'Tjänster av allmänt ekonomiskt intresse (SGEI)', tak_eur: 750000, period: 'RULLANDE_3AR', giltig_t_o_m: '2030-12-31', sort_order: 20 },
  { kod: 'JORDBRUK', forordning_text: '(EU) 1408/2013, senast ändrad (EU) 2024/3118', tillampning: 'Primärproduktion av jordbruksprodukter', tak_eur: 50000, period: 'BESKATTNINGSAR_3', giltig_t_o_m: '2030-12-31', sort_order: 30 },
  { kod: 'FISKE', forordning_text: '(EU) 717/2014', tillampning: 'Fiskeri- och vattenbrukssektorn', tak_eur: 30000, period: 'BESKATTNINGSAR_3', giltig_t_o_m: '2030-12-31', sort_order: 40 }
]) {
  await ensureRecord('de_minimis_regelverk', `kod = "${regel.kod}"`, regel);
}

await ensureCollection({
  id: 'de_minimis_units_collection',
  name: 'de_minimis_units',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'namn', type: 'text', required: true, max: 200 },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_de_minimis_units_tenant ON de_minimis_units (tenant)',
    'CREATE INDEX idx_de_minimis_units_startup ON de_minimis_units (startup)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`
});

await ensureCollection({
  id: 'de_minimis_unit_orgnr_collection',
  name: 'de_minimis_unit_orgnr',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'unit', type: 'relation', required: true, collectionId: 'de_minimis_units_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'organisationsnummer', type: 'text', required: true, max: 32 }
  ],
  indexes: [
    'CREATE INDEX idx_de_minimis_orgnr_tenant ON de_minimis_unit_orgnr (tenant)',
    'CREATE INDEX idx_de_minimis_orgnr_unit ON de_minimis_unit_orgnr (unit)',
    'CREATE UNIQUE INDEX idx_de_minimis_orgnr_unique ON de_minimis_unit_orgnr (unit, organisationsnummer)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`
});

await ensureCollection({
  id: 'de_minimis_stod_collection',
  name: 'de_minimis_stod',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'unit', type: 'relation', required: true, collectionId: 'de_minimis_units_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'forordning', type: 'select', required: true, maxSelect: 1, values: ['ALLMAN', 'SGEI', 'JORDBRUK', 'FISKE'] },
    { name: 'stodgivare', type: 'text', required: true, max: 200 },
    { name: 'beslutsdatum', type: 'date', required: true },
    { name: 'belopp_eur', type: 'number', required: true, min: 0 },
    { name: 'belopp_sek', type: 'number', required: false, min: 0 },
    { name: 'valutakurs', type: 'number', required: false, min: 0 },
    { name: 'syfte', type: 'text', required: false, max: 500 },
    { name: 'beslut_referens', type: 'text', required: false, max: 200 },
    {
      name: 'dokument',
      type: 'file',
      required: false,
      maxSelect: 1,
      maxSize: 15728640,
      mimeTypes: [
        'application/pdf',
        'image/png',
        'image/jpeg',
        'image/webp',
        'application/vnd.ms-excel',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      ]
    },
    { name: 'registrerad_i_eair', type: 'bool', required: false },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_de_minimis_stod_tenant ON de_minimis_stod (tenant)',
    'CREATE INDEX idx_de_minimis_stod_startup ON de_minimis_stod (startup)',
    'CREATE INDEX idx_de_minimis_stod_unit ON de_minimis_stod (unit)',
    'CREATE INDEX idx_de_minimis_stod_lookup ON de_minimis_stod (unit, forordning, beslutsdatum)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`
});

// Migration 1700000113/114: onboarding.
const STAFF_OR_OBSERVER_EACH =
  '(@request.auth.roles:each ?= "admin" || @request.auth.roles:each ?= "incubator_lead" || @request.auth.roles:each ?= "coach" || @request.auth.roles:each ?= "mentor" || @request.auth.roles:each ?= "observer")';
const STAFF_EACH =
  '(@request.auth.roles:each ?= "admin" || @request.auth.roles:each ?= "incubator_lead" || @request.auth.roles:each ?= "coach" || @request.auth.roles:each ?= "mentor")';

await ensureCollection({
  id: 'onboarding_flows_collection',
  name: 'onboarding_flows',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'title', type: 'text', required: true, min: 1, max: 200 },
    { name: 'intro', type: 'editor', required: false },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['draft', 'active', 'archived'] },
    { name: 'is_default', type: 'bool', required: false },
    { name: 'active', type: 'bool', required: false },
    { name: 'modules', type: 'json', required: false },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_onboarding_flows_tenant ON onboarding_flows (tenant)',
    'CREATE INDEX idx_onboarding_flows_tenant_default ON onboarding_flows (tenant, is_default)',
    'CREATE INDEX idx_onboarding_flows_tenant_active ON onboarding_flows (tenant, active)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`
});

await ensureCollection({
  id: 'onboarding_progress_collection',
  name: 'onboarding_progress',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'flow', type: 'relation', required: true, collectionId: 'onboarding_flows_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['in_progress', 'completed'] },
    { name: 'answers_json', type: 'json', required: false },
    { name: 'progress_json', type: 'json', required: false },
    { name: 'activity', type: 'relation', required: false, collectionId: 'activities_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'started_at', type: 'date', required: false },
    { name: 'completed_at', type: 'date', required: false },
    { name: 'completed_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_onboarding_progress_unique ON onboarding_progress (tenant, flow, startup)',
    'CREATE INDEX idx_onboarding_progress_startup ON onboarding_progress (startup)',
    'CREATE INDEX idx_onboarding_progress_flow ON onboarding_progress (flow)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_EACH} || @request.auth.linked_startups:each ?= startup)`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_EACH} || @request.auth.linked_startups:each ?= startup)`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_EACH} || @request.auth.linked_startups:each ?= startup)`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`
});

// Migration 1700000062: startup_phase_history — historik över faskiften.
await ensureCollection({
  id: 'startup_phase_history_collection',
  name: 'startup_phase_history',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'phase', type: 'select', required: true, maxSelect: 1, values: ['paus', 'inflode', 'lead', 'boost_chamber', 'incubation', 'prescale', 'acceleration', 'alumni'] },
    { name: 'entered_at', type: 'date', required: true },
    { name: 'exited_at', type: 'date', required: false },
    { name: 'note', type: 'text', required: false, max: 500 },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_sph_tenant_startup ON startup_phase_history (tenant, startup, entered_at)',
    'CREATE INDEX idx_sph_startup_phase ON startup_phase_history (startup, phase)'
  ],
  listRule: READ_OWN_STARTUP_DIRECT,
  viewRule: READ_OWN_STARTUP_DIRECT,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && @request.auth.roles:each ?= "admin"`
});

// Migration 1700000102: service_time_entries — loggad tid per bolag (Vinnova).
await ensureCollection({
  id: 'service_time_entries_col',
  name: 'service_time_entries',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'user', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'activity_kind', type: 'select', required: true, maxSelect: 1, values: ['incubation', 'verification', 'admin'] },
    { name: 'hours', type: 'number', required: true, min: 0, max: 100000 },
    { name: 'hourly_rate_sek', type: 'number', required: false, min: 0, max: 100000 },
    { name: 'occurred_on', type: 'date', required: true },
    { name: 'note', type: 'text', required: false, max: 500 },
    { name: 'source', type: 'select', required: true, maxSelect: 1, values: ['manual', 'import_excel', 'task_rollup', 'other'] }
  ],
  indexes: [
    'CREATE INDEX idx_time_entries_tenant ON service_time_entries (tenant)',
    'CREATE INDEX idx_time_entries_startup ON service_time_entries (startup)',
    'CREATE INDEX idx_time_entries_occurred ON service_time_entries (occurred_on)'
  ],
  // H6 (migration 1700000112): intern tid/kostnad → staff/observer-only.
  listRule: READ_STAFF_OR_OBSERVER,
  viewRule: READ_STAFF_OR_OBSERVER,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT}`
});

// Migration 1700000103: startup_service_costs — externa kostnader per bolag.
await ensureCollection({
  id: 'startup_service_costs_col',
  name: 'startup_service_costs',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'cost_type', type: 'select', required: true, maxSelect: 1, values: ['verification', 'external_service', 'other'] },
    { name: 'supplier', type: 'text', required: false, max: 200 },
    { name: 'invoice_ref', type: 'text', required: false, max: 120 },
    { name: 'amount_sek', type: 'number', required: true, min: 0 },
    { name: 'incurred_on', type: 'date', required: true },
    { name: 'allocation_note', type: 'text', required: false, max: 500 },
    { name: 'notes', type: 'text', required: false, max: 1000 },
    { name: 'source', type: 'select', required: true, maxSelect: 1, values: ['manual', 'import_excel', 'accounting', 'other'] }
  ],
  indexes: [
    'CREATE INDEX idx_service_costs_tenant ON startup_service_costs (tenant)',
    'CREATE INDEX idx_service_costs_startup ON startup_service_costs (startup)',
    'CREATE INDEX idx_service_costs_incurred ON startup_service_costs (incurred_on)'
  ],
  // H6 (migration 1700000112): intern kostnad → staff/observer-only.
  listRule: READ_STAFF_OR_OBSERVER,
  viewRule: READ_STAFF_OR_OBSERVER,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT}`
});

// Migration 1700000104: startup_readiness_assessments — CRL/TMRL/BRL/SRL.
await ensureCollection({
  id: 'startup_readiness_assess_col',
  name: 'startup_readiness_assessments',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'assessed_at', type: 'date', required: true },
    { name: 'crl', type: 'number', required: false, min: 1, max: 9 },
    { name: 'tmrl', type: 'number', required: false, min: 1, max: 9 },
    { name: 'brl', type: 'number', required: false, min: 1, max: 9 },
    { name: 'srl', type: 'number', required: false, min: 1, max: 9 },
    // KTH IRL (migration 1700000193): teknik, IPR, finansiering + motivering per axel.
    { name: 'trl', type: 'number', required: false, min: 1, max: 9, onlyInt: true },
    { name: 'iprl', type: 'number', required: false, min: 1, max: 9, onlyInt: true },
    { name: 'frl', type: 'number', required: false, min: 1, max: 9, onlyInt: true },
    { name: 'axis_notes', type: 'json', required: false, maxSize: 20000 },
    { name: 'criteria_checked_at', type: 'date', required: false },
    { name: 'assessed_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'note', type: 'text', required: false, max: 1000 }
  ],
  indexes: [
    'CREATE INDEX idx_readiness_tenant ON startup_readiness_assessments (tenant)',
    'CREATE INDEX idx_readiness_startup ON startup_readiness_assessments (startup)',
    'CREATE INDEX idx_readiness_assessed ON startup_readiness_assessments (assessed_at)'
  ],
  // H6 (migration 1700000112): intern bedömning → staff/observer-only.
  listRule: READ_STAFF_OR_OBSERVER,
  viewRule: READ_STAFF_OR_OBSERVER,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT}`
});

// Migration 1700000193: KTH IRL-axlarna på en befintlig install (ensureCollection
// lägger bara till saknade fält vid create — patchCollection täcker reconcile).
await patchCollection('startup_readiness_assessments', [
  { name: 'trl', type: 'number', required: false, min: 1, max: 9, onlyInt: true },
  { name: 'iprl', type: 'number', required: false, min: 1, max: 9, onlyInt: true },
  { name: 'frl', type: 'number', required: false, min: 1, max: 9, onlyInt: true },
  { name: 'axis_notes', type: 'json', required: false, maxSize: 20000 }
]);

// Migration 1700000105: startup_state_aid_periods — statsstödsgrund (tidsserie).
await ensureCollection({
  id: 'startup_state_aid_periods_col',
  name: 'startup_state_aid_periods',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'basis', type: 'select', required: true, maxSelect: 1, values: ['art22', 'de_minimis'] },
    { name: 'sni_code', type: 'text', required: false, max: 20 },
    { name: 'valid_from', type: 'date', required: true },
    { name: 'valid_to', type: 'date', required: false },
    { name: 'note', type: 'text', required: false, max: 500 }
  ],
  indexes: [
    'CREATE INDEX idx_state_aid_tenant ON startup_state_aid_periods (tenant)',
    'CREATE INDEX idx_state_aid_startup ON startup_state_aid_periods (startup)',
    'CREATE INDEX idx_state_aid_from ON startup_state_aid_periods (valid_from)'
  ],
  // H6 (migration 1700000112): statsstödsperioder → staff/observer-only.
  listRule: READ_STAFF_OR_OBSERVER,
  viewRule: READ_STAFF_OR_OBSERVER,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT}`
});

// Migration 1700000083: chat_threads — persistenta dashboard-trådar (/chatt).
// STRIKT ägaren-bara på alla operationer (ingen staff-läsning). Måste skapas
// före deep_jobs/user_files som relaterar till den.
const OWNER_DIRECT = '@request.auth.id = owner';
await ensureCollection({
  id: 'chat_threads_collection',
  name: 'chat_threads',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'owner', type: 'relation', required: true, collectionId: usersId, cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'title', type: 'text', required: false, max: 200 },
    { name: 'status', type: 'select', required: false, maxSelect: 1, values: ['active', 'archived'] },
    { name: 'pinned', type: 'bool', required: false },
    { name: 'agent', type: 'relation', required: false, collectionId: 'tools_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'messages', type: 'json', required: false, maxSize: 2000000 },
    { name: 'summary', type: 'text', required: false, max: 4000 },
    { name: 'last_message_at', type: 'date', required: false },
    { name: 'model', type: 'text', required: false, max: 100 },
    { name: 'tokens_in', type: 'number', required: false },
    { name: 'tokens_out', type: 'number', required: false },
    { name: 'cost_estimate_usd', type: 'number', required: false },
    { name: 'deleted_at', type: 'date', required: false },
    // REST API:t lägger (till skillnad från JSVM-migrationen) inte till
    // created/updated automatiskt — deklarera dem explicit (appen läser dem).
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true }
  ],
  indexes: [
    'CREATE INDEX idx_ct_owner ON chat_threads (owner)',
    'CREATE INDEX idx_ct_tenant ON chat_threads (tenant)',
    'CREATE INDEX idx_ct_owner_status ON chat_threads (owner, status, pinned)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${OWNER_DIRECT}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${OWNER_DIRECT}`,
  createRule: `${ANY_AUTH} && ${OWNER_DIRECT}`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${OWNER_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${OWNER_DIRECT}`
});

// Migration 1700000084: deep_jobs — bakgrundsjobb (planera → fan-out → utkast).
// STRIKT ägaren-bara. Relaterar till chat_threads (måste finnas ovan).
await ensureCollection({
  id: 'deep_jobs_collection',
  name: 'deep_jobs',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'owner', type: 'relation', required: true, collectionId: usersId, cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'thread', type: 'relation', required: true, collectionId: 'chat_threads_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'instruction', type: 'text', required: true, max: 4000 },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['queued', 'planning', 'running', 'aggregating', 'succeeded', 'failed', 'cancelled'] },
    { name: 'plan', type: 'json', required: false, maxSize: 100000 },
    { name: 'progress', type: 'number', required: false },
    { name: 'subtask_runs', type: 'json', required: false, maxSize: 50000 },
    { name: 'tokens_in', type: 'number', required: false },
    { name: 'tokens_out', type: 'number', required: false },
    { name: 'cost_estimate_usd', type: 'number', required: false },
    { name: 'error', type: 'text', required: false, max: 1000 },
    { name: 'started_at', type: 'date', required: false },
    { name: 'completed_at', type: 'date', required: false },
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true }
  ],
  indexes: [
    'CREATE INDEX idx_dj_owner ON deep_jobs (owner)',
    'CREATE INDEX idx_dj_tenant ON deep_jobs (tenant)',
    'CREATE INDEX idx_dj_thread ON deep_jobs (thread)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${OWNER_DIRECT}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${OWNER_DIRECT}`,
  createRule: `${ANY_AUTH} && ${OWNER_DIRECT}`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${OWNER_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${OWNER_DIRECT}`
});

// Migration 1700000234: chat_feedback — tumme upp/ned på svar i chatten
// (CLAUDE.md § 9.10). Bär bara betyg, frivillig kommentar, modell och agent —
// aldrig samtalets innehåll (chat_threads är ägaren-bara). Ägaren läser och
// skriver sina rader; ledningen läser tenantens för sammanställning.
// createRule jämför bara auth mot ägare/body (§ 21.3); flyttlåset på tenant
// läggs av ensureCollection (withMoveLocks).
await ensureCollection({
  id: 'chat_feedback_collection',
  name: 'chat_feedback',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'user', type: 'relation', required: true, collectionId: usersId, cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'thread', type: 'relation', required: true, collectionId: 'chat_threads_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'message_at', type: 'text', required: true, min: 1, max: 40 },
    { name: 'rating', type: 'select', required: true, maxSelect: 1, values: ['up', 'down'] },
    { name: 'reason', type: 'text', required: false, max: 1000 },
    { name: 'model', type: 'text', required: false, max: 120 },
    { name: 'agent', type: 'relation', required: false, collectionId: 'tools_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_chat_feedback_unique ON chat_feedback (user, thread, message_at)',
    'CREATE INDEX idx_chat_feedback_tenant_created ON chat_feedback (tenant, created)',
    'CREATE INDEX idx_chat_feedback_thread ON chat_feedback (thread)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (@request.auth.id = user || ${STAFF_OR_LEAD})`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (@request.auth.id = user || ${STAFF_OR_LEAD})`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != "" && @request.auth.id = user && @request.body.tenant = @request.auth.tenant`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && @request.auth.id = user && @request.body.user:isset = false && @request.body.thread:isset = false && @request.body.message_at:isset = false`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && @request.auth.id = user`
});

// Migration 1700000142 + 1700000148: meeting_transcripts — owner-only
// mötesarbetsdata i chatten. Speglas här så en PB-instans utan körda migrationer
// kan självläka i deploy-jobbet innan verify-baseline asserterar existens.
await ensureCollection({
  id: 'meeting_transcripts_col',
  name: 'meeting_transcripts',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'owner', type: 'relation', required: true, collectionId: usersId, cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: false, collectionId: 'startups_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['recording', 'ended', 'saved', 'discarded'] },
    { name: 'kind', type: 'select', required: false, maxSelect: 1, values: ['startup', 'internal', 'external'] },
    { name: 'counterpart', type: 'text', required: false, max: 200 },
    { name: 'title', type: 'text', required: false, max: 200 },
    { name: 'segments', type: 'json', required: false, maxSize: 2000000 },
    { name: 'consent_confirmed_at', type: 'date', required: false },
    { name: 'started_at', type: 'date', required: false },
    { name: 'ended_at', type: 'date', required: false },
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true }
  ],
  indexes: [
    'CREATE INDEX idx_mt_owner ON meeting_transcripts (owner)',
    'CREATE INDEX idx_mt_tenant ON meeting_transcripts (tenant)',
    'CREATE INDEX idx_mt_owner_status ON meeting_transcripts (owner, status)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${OWNER_DIRECT}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${OWNER_DIRECT}`,
  createRule: `${ANY_AUTH} && ${OWNER_DIRECT}`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${OWNER_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${OWNER_DIRECT}`
});

// Migration 1700000085: user_files — personligt filarkiv (/filer).
// STRIKT ägaren-bara. file-fält: mime-whitelist + 25 MB tak (A.8.9).
await ensureCollection({
  id: 'user_files_collection',
  name: 'user_files',
  type: 'base',
  fields: [
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'owner', type: 'relation', required: true, collectionId: usersId, cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    {
      name: 'file', type: 'file', required: false, maxSelect: 1, maxSize: 26214400,
      mimeTypes: [
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/pdf',
        'application/vnd.ms-excel',
        'text/plain',
        'text/markdown',
        'text/csv',
        'image/png',
        'image/jpeg',
        'image/webp'
      ]
    },
    { name: 'filename', type: 'text', required: true, max: 255 },
    { name: 'mime', type: 'text', required: false, max: 120 },
    { name: 'size_bytes', type: 'number', required: false },
    { name: 'source', type: 'select', required: true, maxSelect: 1, values: ['agent_generated', 'upload'] },
    { name: 'doc_kind', type: 'select', required: false, maxSelect: 1, values: ['pptx', 'xlsx', 'docx', 'pdf', 'other'] },
    { name: 'chat_thread', type: 'relation', required: false, collectionId: 'chat_threads_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'tool_run', type: 'relation', required: false, collectionId: 'tool_runs_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    // created krävs av (owner, created)-indexet nedan + appen sorterar på det.
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true }
  ],
  indexes: [
    'CREATE INDEX idx_uf_owner ON user_files (owner)',
    'CREATE INDEX idx_uf_tenant ON user_files (tenant)',
    'CREATE INDEX idx_uf_owner_created ON user_files (owner, created)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${OWNER_DIRECT}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${OWNER_DIRECT}`,
  createRule: `${ANY_AUTH} && ${OWNER_DIRECT}`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${OWNER_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${OWNER_DIRECT}`
});

// Migration 1700000110: user_files AI-kategorisering (ämnes-/bolagsmappar, § 24).
// Utan dessa fält no-op:ar "Var hör filen hemma?"-dialogen tyst (PB släpper
// okända fält vid update) → filer går inte att sortera in i ämne/bolag.
await patchCollection('user_files', [
  {
    name: 'topic',
    type: 'select',
    required: false,
    maxSelect: 1,
    values: [
      'affarsplan_strategi',
      'finansiering_kapital',
      'hallbarhet_esg',
      'internationalisering',
      'pitch_material',
      'juridik_avtal',
      'rapporter_uppfoljning',
      'osorterat'
    ]
  },
  {
    name: 'topic_status',
    type: 'select',
    required: false,
    maxSelect: 1,
    values: ['pending', 'auto', 'needs_review', 'confirmed']
  },
  { name: 'topic_confidence', type: 'number', required: false, min: 0, max: 1 },
  {
    name: 'startup',
    type: 'relation',
    required: false,
    collectionId: 'startups_collection',
    cascadeDelete: false,
    minSelect: 0,
    maxSelect: 1
  },
  { name: 'categorized_at', type: 'date', required: false }
]);

// Migration 1700000120: user_files RAG-fält (personlig fil-QA).
await patchCollection('user_files', [
  { name: 'extracted_text', type: 'text', required: false, max: 320000 },
  { name: 'indexed', type: 'bool', required: false },
  { name: 'chunk_count', type: 'number', required: false, min: 0, onlyInt: true }
]);

// Migration 1700000230: dokument i chatten (§ 64) — dokumentets struktur och
// versioner sparas med filen. Utan fälten släpper PB dem tyst och dokumenten
// kan varken öppnas eller redigeras i chatten (bara laddas ned).
await patchCollection('user_files', [
  { name: 'spec', type: 'json', required: false, maxSize: 2000000 },
  { name: 'spec_rev', type: 'number', required: false, min: 0, onlyInt: true },
  { name: 'spec_history', type: 'json', required: false, maxSize: 5000000 }
]);

// Migration 1700000226: Mina möten (§ 34.6). Fälten saknades här, så en
// instans vars schema kommer från det här skriptet (§ 63) kunde inte lägga ett
// sparat möte i Mina möten: PB släppte fälten tyst, appen såg att `saved_at`
// inte fastnade och raderade mötesraden. Ligger efter `user_files` och `notes`
// eftersom länkfälten pekar dit.
await patchCollection('meeting_transcripts', [
  { name: 'participants', type: 'json', required: false, maxSize: 8000 },
  { name: 'summary', type: 'text', required: false, max: 20000 },
  { name: 'saved_at', type: 'date', required: false },
  { name: 'duration_seconds', type: 'number', required: false, min: 0 },
  { name: 'saved_note', type: 'relation', required: false, collectionId: 'notes_collection', cascadeDelete: true, maxSelect: 1 },
  { name: 'saved_file', type: 'relation', required: false, collectionId: 'user_files_collection', cascadeDelete: true, maxSelect: 1 }
]);

// Migration 1700000235: `notes.transcript` rymmer ett möte på tre timmar
// (§ 34.7). ensureCollection lägger bara till saknade fält, så taket på ett
// fält som redan finns höjs här.
await patchCollection('notes', [], { transcript: { max: 300000 } });


// Migration 1700000118: org_knowledge — tenant-bred kunskapsbas.
await ensureCollection({
  id: 'org_knowledge_col',
  name: 'org_knowledge',
  type: 'base',
  fields: [
    // PB v0.23 auto-lägger INTE created/updated — deklarera explicit (appen
    // sorterar på -created; migration 1700000125 backfillar befintliga installs).
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'title', type: 'text', required: false, max: 300 },
    { name: 'filename', type: 'text', required: true, min: 1, max: 300 },
    { name: 'mime', type: 'text', required: false, max: 120 },
    { name: 'size_bytes', type: 'number', required: false, min: 0, onlyInt: true },
    {
      name: 'file',
      type: 'file',
      required: false,
      maxSelect: 1,
      maxSize: 26214400,
      // Migration 1700000122: även Word (DOCX) + PowerPoint (PPTX) —
      // OOXML-text extraheras dependency-fritt (CLAUDE.md § 26.5).
      // Migration 1700000130: även bilder (PNG/JPG/WebP) — text via Pixtral-
      // bildigenkänning (CLAUDE.md § 26 / § 28).
      mimeTypes: [
        'application/pdf',
        'text/plain',
        'text/markdown',
        'text/csv',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'image/png',
        'image/jpeg',
        'image/webp'
      ]
    },
    { name: 'extracted_text', type: 'text', required: false, max: 320000 },
    { name: 'char_count', type: 'number', required: false, min: 0, onlyInt: true },
    { name: 'redacted', type: 'bool', required: false },
    {
      name: 'topic',
      type: 'select',
      required: false,
      maxSelect: 1,
      values: [
        'affarsplan_strategi',
        'finansiering_kapital',
        'hallbarhet_esg',
        'internationalisering',
        'pitch_material',
        'juridik_avtal',
        'rapporter_uppfoljning',
        'osorterat'
      ]
    },
    { name: 'indexed', type: 'bool', required: false },
    { name: 'chunk_count', type: 'number', required: false, min: 0, onlyInt: true },
    { name: 'source_ref', type: 'text', required: false, max: 300 },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_org_knowledge_tenant ON org_knowledge (tenant)',
    'CREATE INDEX idx_org_knowledge_topic ON org_knowledge (topic)'
  ],
  listRule: READ_STAFF_OR_OBSERVER,
  viewRule: READ_STAFF_OR_OBSERVER,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`
});

// Migration 1700000119: org_knowledge_chunks — RAG-index för tenant-kunskapsbas.
await ensureCollection({
  id: 'org_knowledge_chunks_col',
  name: 'org_knowledge_chunks',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'source', type: 'relation', required: true, collectionId: 'org_knowledge_col', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'chunk_index', type: 'number', required: false, min: 0, onlyInt: true },
    { name: 'text', type: 'text', required: false, max: 8000 },
    { name: 'embedding', type: 'json', required: false, maxSize: 200000 },
    { name: 'token_count', type: 'number', required: false, min: 0, onlyInt: true }
  ],
  indexes: [
    'CREATE INDEX idx_org_knowledge_chunks_tenant ON org_knowledge_chunks (tenant)',
    'CREATE INDEX idx_org_knowledge_chunks_source ON org_knowledge_chunks (source)'
  ],
  listRule: READ_STAFF_OR_OBSERVER,
  viewRule: READ_STAFF_OR_OBSERVER,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`
});

// Migration 1700000121: user_file_chunks — RAG-index för personligt filarkiv.
await ensureCollection({
  id: 'user_file_chunks_col',
  name: 'user_file_chunks',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'owner', type: 'relation', required: true, collectionId: usersId, cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'source', type: 'relation', required: true, collectionId: 'user_files_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'chunk_index', type: 'number', required: false, min: 0, onlyInt: true },
    { name: 'text', type: 'text', required: false, max: 8000 },
    { name: 'embedding', type: 'json', required: false, maxSize: 200000 },
    { name: 'token_count', type: 'number', required: false, min: 0, onlyInt: true }
  ],
  indexes: [
    'CREATE INDEX idx_user_file_chunks_owner ON user_file_chunks (owner)',
    'CREATE INDEX idx_user_file_chunks_source ON user_file_chunks (source)',
    'CREATE INDEX idx_user_file_chunks_tenant ON user_file_chunks (tenant)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${OWNER_DIRECT}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${OWNER_DIRECT}`,
  createRule: `${ANY_AUTH} && ${OWNER_DIRECT}`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${OWNER_DIRECT}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${OWNER_DIRECT}`
});

// Migration 1700000133: annual_wheel_items — Movexums verksamhetsårshjul (§ 30).
// Tenant-bred STAFF/OBSERVER-data (intern styrelse-/ledningsplanering) — en ren
// startup_member ska inte se den (§ 21). createRule refererar bara auth-fält
// (§ 21.3); roll-enforcement i server-action + delat skrivlager. Ingen PII.
await ensureCollection({
  id: 'annual_wheel_items_collection',
  name: 'annual_wheel_items',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'year', type: 'number', required: true, onlyInt: true, min: 2000, max: 2100 },
    { name: 'title', type: 'text', required: true, min: 1, max: 200 },
    { name: 'month', type: 'number', required: false, onlyInt: true, min: 1, max: 12 },
    { name: 'day', type: 'number', required: false, onlyInt: true, min: 1, max: 31 },
    // Migration 1700000139: taggar (valfria, flera) ersätter obligatoriskt spår;
    // `track` är deprecerat men behålls valfritt så data inte tappas.
    {
      name: 'track', type: 'select', required: false, maxSelect: 1,
      values: ['kampanjer', 'verksamhetsrapporter', 'projekt', 'team', 'ledningsgrupp', 'projektstyrgrupper', 'ovrigt']
    },
    {
      name: 'tags', type: 'select', required: false, maxSelect: 13,
      values: ['kampanjer', 'verksamhetsrapporter', 'projekt', 'team', 'ledningsgrupp', 'projektstyrgrupper', 'ovrigt', 'linkedin', 'nyhetsbrev', 'event', 'pr', 'webinar', 'annonsering']
    },
    { name: 'end_month', type: 'number', required: false, onlyInt: true, min: 1, max: 12 },
    { name: 'end_day', type: 'number', required: false, onlyInt: true, min: 1, max: 31 },
    { name: 'category', type: 'text', required: true, min: 1, max: 40 },
    { name: 'responsible', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'notes', type: 'text', required: false, max: 2000 },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_annual_wheel_items_tenant ON annual_wheel_items (tenant)',
    'CREATE INDEX idx_annual_wheel_items_tenant_year ON annual_wheel_items (tenant, year)'
  ],
  listRule: READ_STAFF_OR_OBSERVER,
  viewRule: READ_STAFF_OR_OBSERVER,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_INCL_MENTOR}`
});

// Migration 1700000138: valfritt specifikt datum (`day`) på årshjuls-poster.
// patchCollection lägger fältet på en redan bootstrappad instans (idempotent).
await patchCollection('annual_wheel_items', [
  { name: 'day', type: 'number', required: false, onlyInt: true, min: 1, max: 31 }
]);

// ── Hjälpare för årshjulets dynamiska kategorier (§ 30) ─────────────────────

/**
 * Byter en select-kolumn till text UTAN att tappa data: fältets id behålls, så
 * PocketBase gör en fält-UPPDATERING i stället för drop+create (båda är TEXT i
 * SQLite). Idempotent — hoppar över om fältet redan är text.
 */
async function convertSelectFieldToText(collectionName, fieldName, opts = {}) {
  let collection;
  try {
    collection = await pb.collections.getOne(collectionName);
  } catch (err) {
    if (err?.status === 404) {
      warn(`${collectionName}: finns inte — hoppar fälttyp-konvertering`);
      return;
    }
    throw err;
  }
  const fields = [...(collection.fields || [])];
  const idx = fields.findIndex((f) => f.name === fieldName);
  if (idx === -1) {
    warn(`${collectionName}.${fieldName}: fältet saknas — hoppar konvertering`);
    return;
  }
  if (fields[idx].type === 'text') {
    warn(`${collectionName}.${fieldName} är redan text — hoppar`);
    return;
  }
  fields[idx] = {
    id: fields[idx].id,
    name: fieldName,
    type: 'text',
    required: !!fields[idx].required,
    min: opts.min ?? 0,
    max: opts.max ?? 0
  };
  try {
    await pb.collections.update(collectionName, { fields });
  } catch (err) {
    if (!containsErrorCode(err, 'validation_field_type_change')) throw err;

    warn(
      `${collectionName}.${fieldName}: PocketBase REST kan inte ändra fälttyp från select till text — ` +
        `hoppar över; migration ${opts.migrationId ?? '1700000140'} måste köras av PocketBase-containern`
    );
    return;
  }
  ok(`${collectionName}.${fieldName} konverterad till text`);
}

/** Seedar default-kategorierna per tenant (idempotent). */
async function seedAnnualWheelCategories() {
  const defaults = [
    { key: 'styrelse', label: 'Styrelse', token: 'gron', sort_order: 0, show_on_home: true },
    { key: 'ledning', label: 'Ledning', token: 'gul', sort_order: 1, show_on_home: true },
    { key: 'gemensamt', label: 'Gemensamt', token: 'lila', sort_order: 2, show_on_home: true }
  ];
  let tenants;
  try {
    tenants = await pb.collection('tenants').getFullList();
  } catch (err) {
    warn(`kunde inte lista tenants för kategori-seed: ${describeError(err)}`);
    return;
  }
  for (const tenant of tenants) {
    for (const def of defaults) {
      const existing = await pb
        .collection('annual_wheel_categories')
        .getFirstListItem(pb.filter('tenant = {:t} && key = {:k}', { t: tenant.id, k: def.key }))
        .catch(() => null);
      if (existing) continue;
      try {
        await pb.collection('annual_wheel_categories').create({ tenant: tenant.id, ...def });
        ok(`årshjuls-kategori "${def.key}" seedad för tenant ${tenant.id}`);
      } catch (err) {
        warn(`kategori-seed "${def.key}" misslyckades: ${describeError(err)}`);
      }
    }
  }
}

// Migration 1700000139: annual_wheel_categories — DYNAMISKA kategorier per
// tenant (§ 30). Bara superadmin (`admin`) får skapa/ändra/radera dem →
// update/delete-reglerna kräver admin; createRule refererar bara auth-fält
// (§ 21.3) och rollen enforce:as i server-actionen. Läsning staff/observer-only.
await ensureCollection({
  id: 'annual_wheel_categories_collection',
  name: 'annual_wheel_categories',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'key', type: 'text', required: true, min: 1, max: 40 },
    { name: 'label', type: 'text', required: true, min: 1, max: 60 },
    {
      name: 'token', type: 'select', required: true, maxSelect: 1,
      // MÅSTE spegla AnnualWheelColorToken i packages/shared/src/annual-wheel.ts.
      values: ['morkbla', 'djupbla', 'bla', 'morklila', 'lila', 'ljuslila', 'morkgron', 'gron', 'ljusgron', 'morkgul', 'gul', 'morkorange', 'orange']
    },
    { name: 'sort_order', type: 'number', required: false, onlyInt: true, min: 0, max: 999 },
    // Migration 1700000146: visas kategorin i kalendern på Översikt (§ 37)?
    { name: 'show_on_home', type: 'bool', required: false },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_annual_wheel_categories_tenant_key ON annual_wheel_categories (tenant, key)',
    'CREATE INDEX idx_annual_wheel_categories_tenant ON annual_wheel_categories (tenant)'
  ],
  listRule: READ_STAFF_OR_OBSERVER,
  viewRule: READ_STAFF_OR_OBSERVER,
  createRule: ANY_AUTH,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${ADMIN_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${ADMIN_EACH}`
});

// Migration 1700000146: `show_on_home` på befintliga installationer (bool,
// valfritt; appen tolkar saknat/true som "visas").
await patchCollection('annual_wheel_categories', [{ name: 'show_on_home', type: 'bool', required: false }]);

// Migration 1700000140: `annual_wheel_items.category` blir TEXT (dynamiska
// kategorier). ensureCollection/patchCollection byter inte fälttyp, så gör det
// explicit — fältets id BEHÅLLS så PB gör en uppdatering (värdena följer med).
await convertSelectFieldToText('annual_wheel_items', 'category', { min: 1, max: 40 });

// Seed default-kategorierna per tenant (idempotent) — speglar migration
// 1700000139 så en bootstrappad instans också får dem redigerbara.
await seedAnnualWheelCategories();

// Migration 1700000144: org_posts — dashboardens anslagstavla (§ 37). Nyheter,
// info, instruktioner och firanden till organisationen. Läsning: staff/observer
// ELLER audience="all"/"startups" (då även bolagsmedlemmar, på "Mitt bolag";
// 'startups' = bara bolagen, migration 1700000171).
// createRule roll-lös (§ 21.3 — rollen enforce:as i server-actionen);
// update/delete: författaren själv eller admin/incubator_lead.
await ensureCollection({
  id: 'org_posts_collection',
  name: 'org_posts',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'author', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'title', type: 'text', required: true, min: 1, max: 160 },
    { name: 'body', type: 'text', required: false, max: 20000 },
    // MÅSTE spegla ORG_POST_KINDS / ORG_POST_AUDIENCES i packages/shared/src/org-posts.ts.
    { name: 'kind', type: 'select', required: true, maxSelect: 1, values: ['news', 'notice', 'instruction', 'celebration', 'training'] },
    { name: 'audience', type: 'select', required: true, maxSelect: 1, values: ['staff', 'all', 'startups'] },
    { name: 'pinned', type: 'bool', required: false },
    { name: 'published_at', type: 'date', required: false },
    { name: 'expires_at', type: 'date', required: false },
    { name: 'link_url', type: 'text', required: false, max: 500 }
  ],
  indexes: [
    'CREATE INDEX idx_org_posts_tenant ON org_posts (tenant)',
    'CREATE INDEX idx_org_posts_tenant_pinned ON org_posts (tenant, pinned)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_EACH} || audience = "all" || audience = "startups")`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_EACH} || audience = "all" || audience = "startups")`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (@request.auth.id = author || ${STAFF_OR_LEAD_EACH})`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (@request.auth.id = author || ${STAFF_OR_LEAD_EACH})`
});
// Migration 1700000145: org_posts.kind += 'training' (Internutbildningar-fliken,
// § 37). Migration 1700000171: org_posts.audience += 'startups' (bara bolagen).
// Union — ensureCollection synkar inte fält på en befintlig collection.
await patchCollection('org_posts', [], {
  kind: { values: ['news', 'notice', 'instruction', 'celebration', 'training'] },
  audience: { values: ['staff', 'all', 'startups'] }
});
// Migration 1700000147: org_post_media (bilder/film/dokument på anslagstavlan,
// § 37.6) + org_posts.media (json-lista med fil-referenser). Samma mönster som
// workshop_media: riktiga PB-filer, tokenlös publik URL, roll-lös createRule.
await ensureCollection({
  id: 'org_post_media_collection',
  name: 'org_post_media',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'uploaded_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    // MÅSTE spegla ORG_POST_MEDIA_KINDS / ORG_POST_MEDIA_MIMES i packages/shared/src/org-posts.ts.
    { name: 'kind', type: 'select', required: true, maxSelect: 1, values: ['image', 'video', 'file'] },
    {
      name: 'file',
      type: 'file',
      required: true,
      maxSelect: 1,
      maxSize: 209715200,
      mimeTypes: [
        'image/png', 'image/jpeg', 'image/webp', 'image/gif',
        'video/mp4', 'video/webm', 'video/quicktime',
        'application/pdf',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      ],
      thumbs: ['600x0', '1200x0']
    },
    { name: 'name', type: 'text', required: false, max: 200 },
    { name: 'mime', type: 'text', required: false, max: 150 },
    { name: 'size_bytes', type: 'number', required: false, min: 0 }
  ],
  indexes: ['CREATE INDEX idx_org_post_media_tenant ON org_post_media (tenant)'],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`
});
await patchCollection('org_posts', [{ name: 'media', type: 'json', required: false, maxSize: 20000 }]);

// Migrationer 1700000149_create_surveys/1700000150/1700000151: Marknadsverktyg
// → Utvärdering (§ 47). Digitala enkäter (`surveys`) + anonyma svar
// (`survey_responses`). Speglas här sedan 2026-09: kollektionerna var
// migration-only, så en instans som synkas via "Sync PocketBase" i stället
// för PB:s auto-migrate saknade dem → `createSurveyAction` fick 404 och
// /inflode/utvardering/new svarade 500. `ensureCollection` LÄGGER bara till
// saknade fält (aldrig tar bort), så fälten från 1700000150 (koppling till
// källa) och 1700000151 (utskick) ingår. Select-värdena MÅSTE spegla
// packages/shared/src/survey.ts. list/view staff/observer-only (§ 21.3),
// createRule roll-lös på `surveys` (rollen enforce:as i server-actionen) och
// NULL på `survey_responses` (inskick sker bara via den publika route-
// handlern med superuser, § 23.2-mönstret).
await ensureCollection({
  id: 'surveys_col',
  name: 'surveys',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'name', type: 'text', required: true, min: 1, max: 160 },
    { name: 'kind', type: 'select', required: false, maxSelect: 1, values: ['course', 'event', 'program', 'followup', 'staff', 'custom'] },
    // 1700000239 — målgrupp (§ 72): `staff` = intern enkät till personalen.
    { name: 'audience', type: 'select', required: false, maxSelect: 1, values: ['external', 'staff'] },
    { name: 'description', type: 'text', required: false, max: 500 },
    { name: 'welcome_title', type: 'text', required: false, max: 160 },
    { name: 'welcome_body', type: 'text', required: false, max: 2000 },
    { name: 'thank_you_message', type: 'text', required: false, max: 500 },
    { name: 'questions', type: 'json', required: false, maxSize: 200000 },
    { name: 'is_active', type: 'bool', required: false },
    { name: 'public_slug', type: 'text', required: false, max: 60 },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    // 1700000150 — uppföljning av en källa (§ 47.4). Polymorf, ingen relation.
    { name: 'link_kind', type: 'select', required: false, maxSelect: 1, values: ['annual_wheel', 'event', 'workshop', 'mission', 'startup', 'compass_module'] },
    { name: 'link_id', type: 'text', required: false, max: 64 },
    { name: 'link_label', type: 'text', required: false, max: 200 },
    // 1700000151 — utskick till deltagare (§ 47.5). Aldrig e-postadresser.
    { name: 'send_at', type: 'date', required: false },
    { name: 'sent_at', type: 'date', required: false },
    { name: 'sent_count', type: 'number', required: false, min: 0 },
    { name: 'send_base_url', type: 'text', required: false, max: 300 },
    // 1700000195 — egna mallar (§ 53.3). Mallar publiceras/skickas aldrig.
    { name: 'is_template', type: 'bool', required: false },
    { name: 'template_for', type: 'select', required: false, maxSelect: 7, values: ['pitch', 'conference', 'matching', 'hack', 'mingle', 'workshop', 'other'] }
  ],
  indexes: [
    'CREATE INDEX idx_surveys_tenant ON surveys (tenant)',
    "CREATE UNIQUE INDEX idx_surveys_public_slug ON surveys (public_slug) WHERE public_slug != ''"
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_READ}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_READ}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_ROLES}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_ROLES}`
});
await ensureCollection({
  id: 'survey_responses_col',
  name: 'survey_responses',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'survey', type: 'relation', required: true, collectionId: 'surveys_col', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'answers', type: 'json', required: true, maxSize: 200000 },
    { name: 'channel', type: 'text', required: false, max: 80 }
  ],
  indexes: [
    'CREATE INDEX idx_survey_responses_survey ON survey_responses (survey)',
    'CREATE INDEX idx_survey_responses_tenant ON survey_responses (tenant)'
  ],
  // 1700000239 (§ 72): svaren på en INTERN enkät (surveys.audience = "staff")
  // läses bara av ledningen — fritext från kollegor kan peka ut en person.
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_READ} && (survey.audience != "staff" || ${STAFF_OR_LEAD_EACH})`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_READ} && (survey.audience != "staff" || ${STAFF_OR_LEAD_EACH})`,
  createRule: null,
  updateRule: null,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_ROLES}`
});
// Migration 1700000239 (§ 72): `ensureCollection` lägger till fältet `audience`
// men ändrar inte select-värdena på ett fält som redan finns — `kind` får
// värdet `staff` här (patchCollection ERSÄTTER values, därför hela listan).
await patchCollection('surveys', [], { kind: { values: ['course', 'event', 'program', 'followup', 'staff', 'custom'] } });


// Migrationer 1700000149–152: upphandlingar & excellens-insatser (§ 39).
// procurements → procurement_calloffs (avrop per bolag) → procurement_rules
// (regelstyrd uppföljning som expanderas till `tasks`). Select-värdena MÅSTE
// spegla packages/shared/src/procurement.ts. list/view staff/observer-only,
// createRule roll-lös (§ 21.3), regler ändras bara av admin/incubator_lead.
await ensureCollection({
  id: 'procurements_collection',
  name: 'procurements',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'title', type: 'text', required: true, min: 1, max: 200 },
    { name: 'supplier', type: 'text', required: false, max: 200 },
    { name: 'procedure', type: 'select', required: false, maxSelect: 1, values: ['ramavtal', 'direktupphandling', 'forenklat_forfarande', 'oppet_forfarande', 'annat'] },
    { name: 'diarienummer', type: 'text', required: false, max: 80 },
    { name: 'description', type: 'text', required: false, max: 5000 },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['planning', 'tender_open', 'evaluation', 'awarded', 'active', 'ended', 'cancelled'] },
    { name: 'tender_deadline', type: 'date', required: false },
    { name: 'contract_start', type: 'date', required: false },
    { name: 'contract_end', type: 'date', required: false },
    { name: 'extension_option_months', type: 'number', required: false, onlyInt: true, min: 0, max: 60 },
    { name: 'estimated_value_sek', type: 'number', required: false, min: 0 },
    { name: 'estimated_calloffs', type: 'number', required: false, onlyInt: true, min: 0, max: 1000 },
    { name: 'is_excellence_activity', type: 'bool', required: false },
    { name: 'evaluation_criteria', type: 'json', required: false, maxSize: 20000 },
    { name: 'calloff_template', type: 'json', required: false, maxSize: 4000 },
    { name: 'agreement', type: 'relation', required: false, collectionId: 'agreements_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'responsible', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'notes', type: 'text', required: false, max: 5000 },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_procurements_tenant ON procurements (tenant)',
    'CREATE INDEX idx_procurements_tenant_status ON procurements (tenant, status)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`
});
await ensureCollection({
  id: 'procurement_calloffs_collection',
  name: 'procurement_calloffs',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'procurement', type: 'relation', required: true, collectionId: 'procurements_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: false, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 0, maxSelect: 1 },
    { name: 'title', type: 'text', required: false, max: 200 },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['planned', 'active', 'completed', 'cancelled'] },
    { name: 'started_at', type: 'date', required: false },
    { name: 'ends_at', type: 'date', required: false },
    { name: 'milestone_1_due', type: 'date', required: false },
    { name: 'milestone_1_approved_at', type: 'date', required: false },
    { name: 'milestone_2_due', type: 'date', required: false },
    { name: 'milestone_2_approved_at', type: 'date', required: false },
    { name: 'final_report_received_at', type: 'date', required: false },
    { name: 'amount_sek', type: 'number', required: false, min: 0 },
    { name: 'movexum_share_pct', type: 'number', required: false, min: 0, max: 100 },
    { name: 'state_aid_relevant', type: 'bool', required: false },
    { name: 'is_excellence_activity', type: 'bool', required: false },
    { name: 'evaluation_scores', type: 'json', required: false, maxSize: 20000 },
    { name: 'evaluation_score', type: 'number', required: false, min: 0, max: 5 },
    { name: 'evaluation_summary', type: 'text', required: false, max: 5000 },
    { name: 'evaluated_at', type: 'date', required: false },
    { name: 'evaluated_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'notes', type: 'text', required: false, max: 5000 },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_procurement_calloffs_tenant ON procurement_calloffs (tenant)',
    'CREATE INDEX idx_procurement_calloffs_procurement ON procurement_calloffs (procurement)',
    'CREATE INDEX idx_procurement_calloffs_startup ON procurement_calloffs (startup)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`
});
await ensureCollection({
  id: 'procurement_rules_collection',
  name: 'procurement_rules',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'name', type: 'text', required: true, min: 1, max: 120 },
    { name: 'procurement', type: 'relation', required: false, collectionId: 'procurements_collection', cascadeDelete: true, minSelect: 0, maxSelect: 1 },
    { name: 'scope', type: 'select', required: true, maxSelect: 1, values: ['procurement', 'calloff'] },
    { name: 'anchor', type: 'select', required: true, maxSelect: 1, values: ['tender_deadline', 'contract_start', 'contract_end', 'calloff_start', 'calloff_end', 'milestone_1_due', 'milestone_2_due', 'milestone_1_approved', 'milestone_2_approved'] },
    { name: 'offset_days', type: 'number', required: false, onlyInt: true, min: -730, max: 730 },
    { name: 'repeat', type: 'select', required: true, maxSelect: 1, values: ['once', 'monthly', 'quarterly'] },
    { name: 'condition', type: 'select', required: true, maxSelect: 1, values: ['always', 'milestone_1_pending', 'milestone_2_pending', 'final_report_missing', 'not_evaluated', 'tender_not_awarded'] },
    { name: 'applies_to', type: 'select', required: true, maxSelect: 1, values: ['all', 'excellence'] },
    { name: 'task_title', type: 'text', required: true, min: 1, max: 300 },
    { name: 'task_kind', type: 'select', required: true, maxSelect: 1, values: ['followup', 'meeting', 'admin', 'email', 'call', 'prep', 'other'] },
    { name: 'active', type: 'bool', required: false },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_procurement_rules_tenant ON procurement_rules (tenant)',
    'CREATE INDEX idx_procurement_rules_procurement ON procurement_rules (procurement)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`
});
// Migration 1700000153: uppladdat upphandlingsunderlag (fil + extraherad,
// sanerad text + AI-utkast). Samma mönster som mission_documents.
await ensureCollection({
  id: 'procurement_documents_collection',
  name: 'procurement_documents',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'procurement', type: 'relation', required: false, collectionId: 'procurements_collection', cascadeDelete: true, minSelect: 0, maxSelect: 1 },
    { name: 'title', type: 'text', required: false, max: 200 },
    {
      name: 'file', type: 'file', required: true, maxSelect: 1, maxSize: 26214400, protected: true,
      mimeTypes: [
        'application/pdf',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'text/plain',
        'text/markdown'
      ],
      thumbs: []
    },
    { name: 'filename', type: 'text', required: false, max: 300 },
    { name: 'mime', type: 'text', required: false, max: 150 },
    { name: 'size_bytes', type: 'number', required: false },
    { name: 'extracted_text', type: 'text', required: false, max: 250000 },
    { name: 'char_count', type: 'number', required: false, min: 0 },
    { name: 'redacted', type: 'bool', required: false },
    { name: 'analysis', type: 'json', required: false, maxSize: 60000 },
    { name: 'analysis_model', type: 'text', required: false, max: 80 },
    { name: 'analyzed_at', type: 'date', required: false },
    { name: 'uploaded_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_procurement_documents_tenant ON procurement_documents (tenant)',
    'CREATE INDEX idx_procurement_documents_procurement ON procurement_documents (procurement)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`
});
// Migration 1700000235 (§ 71): maskning av anbud och andra
// upphandlingshandlingar. ALLA skrivregler null — bara servern skriver
// (superuser efter åtkomstkontroll i lib/redaction/store.server.ts), så
// varken original, mellanlagrade sidor eller den maskade filen kan bytas ut
// via API:t. Läsning: ledningen, den som lade upp handlingen och de kollegor
// som uttryckligen fått åtkomst — snävare än övriga upphandlingskollektioner.
{
  const READ = `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_LEAD_EACH} || @request.auth.id = created_by || shared_with:each ?= @request.auth.id)`;
  const user = (name) => ({ name, type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 });
  await ensureCollection({
    id: 'procurement_redactions_collection',
    name: 'procurement_redactions',
    type: 'base',
    fields: [
      { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
      { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
      { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
      { name: 'procurement', type: 'relation', required: false, collectionId: 'procurements_collection', cascadeDelete: true, minSelect: 0, maxSelect: 1 },
      { name: 'title', type: 'text', required: true, min: 1, max: 200 },
      { name: 'supplier', type: 'text', required: false, max: 200 },
      { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['draft', 'processing', 'done'] },
      { name: 'original', type: 'file', required: true, protected: true, maxSelect: 1, maxSize: 31457280, mimeTypes: ['application/pdf'], thumbs: [] },
      { name: 'original_name', type: 'text', required: false, max: 300 },
      { name: 'original_size', type: 'number', required: false, min: 0 },
      { name: 'original_sha256', type: 'text', required: false, max: 80 },
      { name: 'page_count', type: 'number', required: true, min: 1, max: 400, onlyInt: true },
      { name: 'masks', type: 'json', required: false, maxSize: 1500000 },
      { name: 'export_rev', type: 'text', required: false, max: 40 },
      { name: 'export_dpi', type: 'number', required: false, min: 0, max: 600, onlyInt: true },
      { name: 'parts', type: 'file', required: false, protected: true, maxSelect: 400, maxSize: 41943040, mimeTypes: [], thumbs: [] },
      { name: 'output', type: 'file', required: false, protected: true, maxSelect: 1, maxSize: 262144000, mimeTypes: ['application/pdf'], thumbs: [] },
      { name: 'output_name', type: 'text', required: false, max: 300 },
      { name: 'output_size', type: 'number', required: false, min: 0 },
      { name: 'output_sha256', type: 'text', required: false, max: 80 },
      { name: 'output_masks', type: 'json', required: false, maxSize: 1500000 },
      { name: 'report', type: 'json', required: false, maxSize: 20000 },
      { name: 'finalized_at', type: 'date', required: false },
      user('finalized_by'),
      user('created_by'),
      { name: 'keep', type: 'bool', required: false },
      { name: 'disclosed_at', type: 'date', required: false },
      { name: 'disclosure_count', type: 'number', required: false, min: 0, onlyInt: true },
      { name: 'shared_with', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 20 },
      // Migration 1700000236 (§ 71.7): AI-förslag som väntar eller avvisats
      // (maskas aldrig), och när/av vem texten skickades till AI-tjänsten.
      { name: 'suggestions', type: 'json', required: false, maxSize: 2000000 },
      { name: 'ai_suggested_at', type: 'date', required: false },
      user('ai_suggested_by'),
      // § 71.8–71.9 (migration 1700000237): sekretessbegäran + assistenten.
      { name: 'claims', type: 'json', required: false, maxSize: 1000000 },
      { name: 'ai_assistant_at', type: 'date', required: false },
      // § 71.11 (migration 1700000238): handläggarens instruktioner till AI:n.
      { name: 'instructions', type: 'text', required: false, max: 5000 }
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
}
// Migration 1700000239 (§ 72): Personal — personalregister, ledighet,
// friskvård, policyer, introduktion/avslut, personaldokument, arbetsmiljö
// och medarbetarsamtal. ALLA regler null, även läsning: ingen användartoken
// kan läsa eller skriva personaldata via API:t. Lagret i
// apps/web/src/lib/hr/*.server.ts prövar åtkomsten (personen själv, närmaste
// chef, utpekad HR-ansvarig) och skriver med superusern. Select-värdena
// MÅSTE spegla packages/shared/src/hr.ts, hr-flows.ts och hr-reviews.ts.
{
  const created = { name: 'created', type: 'autodate', onCreate: true, onUpdate: false };
  const updated = { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true };
  const tenant = { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 };
  const person = (name) => ({ name, type: 'relation', required: true, collectionId: usersId, cascadeDelete: true, minSelect: 1, maxSelect: 1 });
  const user = (name, max) => ({ name, type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: max || 1 });
  const text = (name, max, required) => ({ name, type: 'text', required: !!required, max });
  const number = (name) => ({ name, type: 'number', required: false });
  const date = (name, required) => ({ name, type: 'date', required: !!required });
  const bool = (name) => ({ name, type: 'bool', required: false });
  const json = (name, maxSize) => ({ name, type: 'json', required: false, maxSize });
  const select = (name, values) => ({ name, type: 'select', required: true, maxSelect: 1, values });
  const file = (name, maxSize, mimeTypes) => ({ name, type: 'file', required: false, protected: true, maxSelect: 1, maxSize, mimeTypes, thumbs: [] });
  const locked = { listRule: null, viewRule: null, createRule: null, updateRule: null, deleteRule: null };
  const IMAGES_PDF = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
  const hr = (def) => ensureCollection({ type: 'base', ...def, ...locked });

  await hr({
    id: 'hr_settings_collection',
    name: 'hr_settings',
    fields: [
      created, updated, tenant,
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
  await hr({
    id: 'employee_records_collection',
    name: 'employee_records',
    fields: [
      created, updated, tenant,
      person('user'),
      select('employment_type', ['tillsvidare', 'provanstallning', 'visstid', 'timanstalld', 'konsult']),
      date('start_date'),
      date('end_date'),
      number('employment_pct'),
      user('manager'),
      number('vacation_days_per_year'),
      json('vacation_years', 20000),
      user('created_by')
    ],
    indexes: [
      'CREATE UNIQUE INDEX idx_employee_records_user ON employee_records (user)',
      'CREATE INDEX idx_employee_records_tenant ON employee_records (tenant)',
      'CREATE INDEX idx_employee_records_manager ON employee_records (manager)'
    ]
  });
  await hr({
    id: 'absence_requests_collection',
    name: 'absence_requests',
    fields: [
      created, updated, tenant,
      person('user'),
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
  await hr({
    id: 'wellness_claims_collection',
    name: 'wellness_claims',
    fields: [
      created, updated, tenant,
      person('user'),
      number('year'),
      number('amount_sek'),
      date('receipt_date', true),
      text('description', 200),
      file('receipt', 10485760, IMAGES_PDF),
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
  await hr({
    id: 'hr_policies_collection',
    name: 'hr_policies',
    fields: [
      created, updated, tenant,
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
  await hr({
    id: 'hr_policy_acks_collection',
    name: 'hr_policy_acks',
    fields: [
      created, updated, tenant,
      { name: 'policy', type: 'relation', required: true, collectionId: 'hr_policies_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
      person('user'),
      number('version'),
      date('acked_at', true)
    ],
    indexes: [
      'CREATE UNIQUE INDEX idx_hr_policy_acks_unique ON hr_policy_acks (policy, user, version)',
      'CREATE INDEX idx_hr_policy_acks_user ON hr_policy_acks (tenant, user)'
    ]
  });
  await hr({
    id: 'hr_checklists_collection',
    name: 'hr_checklists',
    fields: [
      created, updated, tenant,
      select('kind', ['onboarding', 'offboarding']),
      text('title', 160, true),
      text('description', 500),
      json('items', 100000),
      bool('active'),
      user('created_by')
    ],
    indexes: ['CREATE INDEX idx_hr_checklists_tenant ON hr_checklists (tenant, kind)']
  });
  await hr({
    id: 'hr_checklist_runs_collection',
    name: 'hr_checklist_runs',
    fields: [
      created, updated, tenant,
      person('user'),
      { name: 'template', type: 'relation', required: false, collectionId: 'hr_checklists_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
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
  await hr({
    id: 'hr_documents_collection',
    name: 'hr_documents',
    fields: [
      created, updated, tenant,
      person('user'),
      text('title', 200, true),
      select('kind', ['anstallningsavtal', 'tillagg', 'intyg', 'policy', 'ovrigt']),
      file('file', 26214400, [
        'application/pdf', 'image/jpeg', 'image/png', 'image/webp',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      ]),
      text('filename', 300),
      number('size_bytes'),
      text('document_hash', 80),
      bool('requires_employee_signature'),
      bool('requires_employer_signature'),
      json('employee_signature', 5000),
      json('employer_signature', 5000),
      user('uploaded_by')
    ],
    indexes: ['CREATE INDEX idx_hr_documents_user ON hr_documents (tenant, user)']
  });
  await hr({
    id: 'work_env_reports_collection',
    name: 'work_env_reports',
    fields: [
      created, updated, tenant,
      user('reporter'),
      bool('anonymous'),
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
  await hr({
    id: 'hr_reviews_collection',
    name: 'hr_reviews',
    fields: [
      created, updated, tenant,
      person('user'),
      user('manager'),
      text('title', 160, true),
      date('scheduled_on'),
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
}
// Migration 1700000159: Målstyrning & verksamhetsplan (§ 42) —
// goal_periods → goals → goal_indicators → goal_status_entries. Select-värdena
// MÅSTE spegla packages/shared/src/goals.ts. list/view staff/observer-only,
// createRule roll-lös (§ 21.3); år/mål/indikatorer ändras av
// admin/incubator_lead, kvartalsstatus av hela staben.
await ensureCollection({
  id: 'goal_periods_collection',
  name: 'goal_periods',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'year', type: 'number', required: true, onlyInt: true, min: 2000, max: 2100 },
    { name: 'title', type: 'text', required: false, max: 120 },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['draft', 'active', 'closed'] },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: ['CREATE UNIQUE INDEX idx_goal_periods_tenant_year ON goal_periods (tenant, year)'],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`
});
await ensureCollection({
  id: 'goals_collection',
  name: 'goals',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'period', type: 'relation', required: true, collectionId: 'goal_periods_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'focus_area', type: 'select', required: true, maxSelect: 1, values: ['partner_finansiering', 'inflode_varumarke', 'kundvarde_kvalitet', 'organisation_digitalisering', 'tematisk_accelerator', 'projekt'] },
    { name: 'title', type: 'text', required: true, min: 1, max: 200 },
    { name: 'description', type: 'text', required: false, max: 2000 },
    { name: 'owner_team', type: 'select', required: true, maxSelect: 1, values: ['ledning', 'marknad', 'projekt', 'coach', 'gemensamt'] },
    // Migration 1700000161: övergripande vs personligt mål + ägare.
    { name: 'kind', type: 'select', required: false, maxSelect: 1, values: ['overall', 'personal'] },
    { name: 'owner_user', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    // Migration 1700000198: OKR-struktur (parent_goal läggs av patchCollection nedan — self-relation).
    { name: 'level', type: 'select', required: false, maxSelect: 1, values: ['organisation', 'team', 'project', 'project_indicator', 'personal'] },
    { name: 'responsible', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'subteam', type: 'text', required: false, max: 80 },
    { name: 'sort_order', type: 'number', required: false, onlyInt: true, min: 0, max: 100000 },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_goals_tenant ON goals (tenant)',
    'CREATE INDEX idx_goals_period ON goals (period)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  // Ledningen ELLER ägaren av ett personligt mål (skalär `=` mot single-relation, § 21.3).
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_LEAD_EACH} || @request.auth.id = owner_user)`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_LEAD_EACH} || @request.auth.id = owner_user)`
});
await ensureCollection({
  id: 'goal_indicators_collection',
  name: 'goal_indicators',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'goal', type: 'relation', required: true, collectionId: 'goals_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'label', type: 'text', required: true, min: 1, max: 200 },
    { name: 'source', type: 'select', required: true, maxSelect: 1, values: ['computed', 'manual', 'survey', 'activities'] },
    { name: 'metric_key', type: 'text', required: false, max: 60 },
    // Migration 1700000160: enkätkälla (§ 43) + känt-flagga för måltalet (PB lagrar null som 0).
    { name: 'survey_module', type: 'relation', required: false, collectionId: 'compass_modules_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'target', type: 'number', required: false },
    { name: 'has_target', type: 'bool', required: false },
    // Migration 1700000198: målvärdet i ord.
    { name: 'target_text', type: 'text', required: false, max: 200 },
    { name: 'unit', type: 'select', required: true, maxSelect: 1, values: ['count', 'pct', 'days', 'bool'] },
    { name: 'direction', type: 'select', required: true, maxSelect: 1, values: ['higher', 'lower'] },
    { name: 'sort_order', type: 'number', required: false, onlyInt: true, min: 0, max: 100000 },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_goal_indicators_tenant ON goal_indicators (tenant)',
    'CREATE INDEX idx_goal_indicators_goal ON goal_indicators (goal)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`
});
await ensureCollection({
  id: 'goal_status_entries_collection',
  name: 'goal_status_entries',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'indicator', type: 'relation', required: true, collectionId: 'goal_indicators_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'quarter', type: 'number', required: true, onlyInt: true, min: 1, max: 4 },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['on_track', 'risk', 'delayed', 'not_started', 'done'] },
    { name: 'value', type: 'number', required: false },
    // Migration 1700000160: känt-flagga för värdet (PB lagrar null som 0).
    { name: 'has_value', type: 'bool', required: false },
    { name: 'comment', type: 'text', required: false, max: 2000 },
    { name: 'recorded_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_goal_status_entries_tenant ON goal_status_entries (tenant)',
    'CREATE UNIQUE INDEX idx_goal_status_entries_unique ON goal_status_entries (tenant, indicator, quarter)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`
});
const AUTODATE_FIELDS = [
  { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
  { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true }
];

// Migration 1700000156: contacts → kontaktboken (§ 45). Interna ägare,
// organisation, kategori, skapare + autodate; last_name görs valfritt.
// patchCollection lägger BARA till saknade fält/uppdaterar angivna props.
await patchCollection(
  'contacts',
  [
    { name: 'owners', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 20 },
    { name: 'organization', type: 'text', required: false, max: 200 },
    // MÅSTE spegla CONTACT_CATEGORIES i packages/shared/src/contacts.ts.
    { name: 'category', type: 'select', required: false, maxSelect: 1, values: ['investerare', 'radgivare', 'myndighet', 'partner', 'akademi', 'media', 'leverantor', 'alumn', 'annan'] },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    ...AUTODATE_FIELDS
  ],
  { last_name: { required: false, min: 0 } }
);

// Migration 1700000157: contact_requests — förfrågan om att använda en kontakt
// för ett specifikt syfte (§ 45.3). list/view staff/observer-only; createRule
// roll-lös (§ 21.3); update: frågaren (återkalla) eller staff (avgöra —
// ägarkontrollen ligger i skrivlagret).
await ensureCollection({
  id: 'contact_requests_collection',
  name: 'contact_requests',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'contact', type: 'relation', required: true, collectionId: 'contacts_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'requester', type: 'relation', required: true, collectionId: usersId, cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'owners', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 20 },
    { name: 'purpose', type: 'text', required: true, min: 1, max: 2000 },
    { name: 'startup', type: 'relation', required: false, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 0, maxSelect: 1 },
    { name: 'startup_role', type: 'text', required: false, max: 100 },
    // MÅSTE spegla CONTACT_REQUEST_STATUSES i packages/shared/src/contacts.ts.
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['pending', 'approved', 'declined', 'withdrawn'] },
    { name: 'decision_note', type: 'text', required: false, max: 2000 },
    { name: 'decided_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'decided_at', type: 'date', required: false }
  ],
  indexes: [
    'CREATE INDEX idx_contact_requests_tenant ON contact_requests (tenant)',
    'CREATE INDEX idx_contact_requests_contact ON contact_requests (contact)',
    'CREATE INDEX idx_contact_requests_tenant_status ON contact_requests (tenant, status)',
    'CREATE INDEX idx_contact_requests_requester ON contact_requests (requester)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (@request.auth.id = requester || ${STAFF_EACH})`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`
});

// Migration 1700000199: contact_groups — egna grupper i kontaktboken (§ 45.8)
// + contacts.groups (multi-relation). list/view staff/observer-only; create
// pinnar tenant + skapare (§ 21.8); update/delete Movexum-personal.
await ensureCollection({
  id: 'contact_groups_collection',
  name: 'contact_groups',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'name', type: 'text', required: true, min: 1, max: 80 },
    { name: 'description', type: 'text', required: false, max: 300 },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_contact_groups_tenant ON contact_groups (tenant)',
    'CREATE UNIQUE INDEX idx_contact_groups_tenant_name ON contact_groups (tenant, name)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  createRule: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`
});
{
  const contactGroupsCol = await pb.collections.getOne('contact_groups');
  await patchCollection('contacts', [
    { name: 'groups', type: 'relation', required: false, collectionId: contactGroupsCol.id, cascadeDelete: false, minSelect: 0, maxSelect: 50 }
  ]);
}

// Migration 1700000239: bilagor på korten (§ 49). Skyddat filfält — serveras
// bara genom appens egen väg. MÅSTE spegla FEEDBACK_ATTACHMENT_MIMES i
// packages/shared/src/feedback.ts.
const FEEDBACK_ATTACHMENTS_FIELD = {
  name: 'attachments',
  type: 'file',
  required: false,
  maxSelect: 6,
  maxSize: 26214400,
  protected: true,
  mimeTypes: [
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/gif',
    'application/pdf',
    'text/plain',
    'text/markdown',
    'text/csv',
    'application/json',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'video/mp4',
    'video/webm',
    'video/quicktime'
  ],
  thumbs: ['480x0']
};

// Migration 1700000176: feedback_items — Önskemål & buggar (§ 49). Intern
// backlog med kort (bugg/ny funktion/ändring/fråga) per del av plattformen.
// list/view staff/observer-only; createRule roll-lös (§ 21.3); update/delete:
// författaren eller ledningen (fältgränsen svar/status ligger i koden).
// `area` är TEXT (validerad mot FEEDBACK_AREAS i koden, ingen migration per
// ny sida); `kind`/`status` MÅSTE spegla packages/shared/src/feedback.ts.
await ensureCollection({
  id: 'feedback_items_collection',
  name: 'feedback_items',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'author', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'title', type: 'text', required: true, min: 1, max: 160 },
    { name: 'description', type: 'text', required: true, min: 1, max: 5000 },
    { name: 'kind', type: 'select', required: true, maxSelect: 1, values: ['bug', 'feature', 'change', 'question'] },
    { name: 'area', type: 'text', required: true, min: 1, max: 40 },
    // Migration 1700000208: fyrstegsflöde (answered kvar för befintliga rader).
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['open', 'answered', 'in_progress', 'awaiting_feedback', 'done'] },
    { name: 'answer', type: 'text', required: false, max: 5000 },
    { name: 'answered_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'answered_at', type: 'date', required: false },
    { name: 'done_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'done_at', type: 'date', required: false },
    // Migration 1700000208: testare + återkoppling.
    { name: 'tester', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'test_note', type: 'text', required: false, max: 2000 },
    { name: 'tested_at', type: 'date', required: false },
    // Migration 1700000239: bilagor.
    FEEDBACK_ATTACHMENTS_FIELD
  ],
  indexes: [
    'CREATE INDEX idx_feedback_items_tenant ON feedback_items (tenant)',
    'CREATE INDEX idx_feedback_items_tenant_status ON feedback_items (tenant, status)',
    'CREATE INDEX idx_feedback_items_author ON feedback_items (author)',
    'CREATE INDEX idx_feedback_items_tester ON feedback_items (tester)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  // Migration 1700000208: även testaren (fältgränsen ligger i server-actionen).
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (@request.auth.id = author || @request.auth.id = tester || ${STAFF_OR_LEAD_EACH})`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (@request.auth.id = author || ${STAFF_OR_LEAD_EACH})`
});
// Migration 1700000208 för en instans som redan har kollektionen:
// status-värdena unionas (patchCollection ERSÄTTER values → hela listan) och
// testarfälten läggs till. Backfill answered → in_progress görs av
// migrationen (läsvägen tolkar ändå ett kvarvarande answered som in_progress).
await patchCollection(
  'feedback_items',
  [
    { name: 'tester', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'test_note', type: 'text', required: false, max: 2000 },
    { name: 'tested_at', type: 'date', required: false },
    // Migration 1700000239: bilagor.
    FEEDBACK_ATTACHMENTS_FIELD
  ],
  { status: { values: ['open', 'answered', 'in_progress', 'awaiting_feedback', 'done'] } }
);

// Migration 1700000178: competence_tags — tenant-gemensam hashtag-vokabulär
// för kompetenser (§ 29.7). Seedade taggar (status approved) + taggar kollegor
// lagt till i Min profil (status suggested). list/view staff/observer;
// createRule roll-lös (§ 21.3); update/delete ledning. `area` är TEXT
// (CompetenceId, valideras i koden). Seeden skrivs av migrationen (ingen seed
// här — bootstrap:en skapar bara schemat; profilen fungerar ändå mot den
// inbyggda seed-listan i @platform/shared).
await ensureCollection({
  id: 'competence_tags_collection',
  name: 'competence_tags',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'slug', type: 'text', required: true, min: 1, max: 40 },
    { name: 'label', type: 'text', required: true, min: 1, max: 60 },
    { name: 'area', type: 'text', required: true, min: 1, max: 40 },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['suggested', 'approved'] },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_competence_tags_tenant_slug ON competence_tags (tenant, slug)',
    'CREATE INDEX idx_competence_tags_tenant_area ON competence_tags (tenant, area)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  // Body-låst (§ 46.8-mönstret): bara `suggested`, eget created_by, egen tenant.
  createRule: `${ANY_AUTH} && @request.auth.tenant != "" && @request.body.created_by = @request.auth.id && @request.body.status = "suggested" && @request.body.tenant = @request.auth.tenant`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`
});

// Migration 1700000191 (§ 51.6): Bedömning excellens på bolagskortet +
// begäran om komplettering. `startup_screenings` = en rad per körning
// (utfall + PII-fri sammanfattning + PDF, protected fil via proxy) —
// list/view staff/observer; create pinnad (tenant + assessed_by); update/
// delete ledning. `screening_requests` = controllerns begäran till coachen
// eller bolaget; bolagsmedlem ser/svarar bara när förfrågan är ställd till
// bolaget (recipient_kind = "startup") och får inte röra identitets-/
// avsändarfälten (body-låst). Båda denylistade för AI (lib/ai/redaction.ts).
await ensureCollection({
  id: 'startup_screenings_collection',
  name: 'startup_screenings',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'org_nr', type: 'text', required: false, max: 20 },
    { name: 'subject_name', type: 'text', required: false, max: 200 },
    { name: 'mode', type: 'select', required: true, maxSelect: 1, values: ['register', 'saved'] },
    { name: 'provider', type: 'text', required: false, max: 60 },
    { name: 'state_aid_outcome', type: 'select', required: true, maxSelect: 1, values: ['art22_possible', 'de_minimis', 'not_eligible', 'undetermined'] },
    { name: 'vinnova_outcome', type: 'select', required: true, maxSelect: 1, values: ['in_target_possible', 'not_in_target', 'undetermined'] },
    { name: 'excellence_verdict', type: 'select', required: true, maxSelect: 1, values: ['yes', 'no', 'unknown'] },
    { name: 'summary', type: 'json', required: false, maxSize: 200000 },
    { name: 'assessed_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'assessed_at', type: 'date', required: false },
    { name: 'file', type: 'file', required: false, maxSelect: 1, maxSize: 15000000, mimeTypes: ['application/pdf'], protected: true },
    { name: 'filename', type: 'text', required: false, max: 200 },
    // Från 1700000192 — underlaget för omräkning utan nya anrop (§ 51.8)
    { name: 'context', type: 'json', required: false, maxSize: 2000000 }
  ],
  indexes: [
    'CREATE INDEX idx_startup_screenings_tenant ON startup_screenings (tenant)',
    'CREATE INDEX idx_startup_screenings_startup_at ON startup_screenings (startup, assessed_at)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  createRule: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.assessed_by = @request.auth.id`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`
});

const SCREENING_REQUEST_MEMBER = '(@request.auth.roles:each ?= "startup_member" && @request.auth.linked_startups:each ?= startup)';
const SCREENING_REQUEST_MEMBER_LOCKED = ['tenant', 'startup', 'screening', 'requested_by', 'recipient_kind', 'recipient', 'message', 'due_at', 'closed_by', 'closed_at']
  .map((f) => `@request.body.${f}:isset = false`)
  .join(' && ');
await ensureCollection({
  id: 'screening_requests_collection',
  name: 'screening_requests',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'screening', type: 'relation', required: false, collectionId: 'startup_screenings_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'requested_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'recipient_kind', type: 'select', required: true, maxSelect: 1, values: ['coach', 'startup'] },
    { name: 'recipient', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'message', type: 'text', required: false, max: 2000 },
    { name: 'items', type: 'json', required: false, maxSize: 100000 },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['open', 'partially_answered', 'answered', 'closed'] },
    { name: 'due_at', type: 'date', required: false },
    { name: 'answered_at', type: 'date', required: false },
    { name: 'closed_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'closed_at', type: 'date', required: false }
  ],
  indexes: [
    'CREATE INDEX idx_screening_requests_tenant_status ON screening_requests (tenant, status)',
    'CREATE INDEX idx_screening_requests_startup ON screening_requests (startup)',
    'CREATE INDEX idx_screening_requests_recipient ON screening_requests (recipient)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_EACH} || (${SCREENING_REQUEST_MEMBER} && recipient_kind = "startup"))`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_EACH} || (${SCREENING_REQUEST_MEMBER} && recipient_kind = "startup"))`,
  createRule: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.requested_by = @request.auth.id`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_EACH} || (${SCREENING_REQUEST_MEMBER} && recipient_kind = "startup" && ${SCREENING_REQUEST_MEMBER_LOCKED}))`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_LEAD_EACH} || @request.auth.id = requested_by)`
});

// Migration 1700000200 (§ 51.10): ärenden i Bedömning excellens — senaste
// underlaget + manuella svar per bolag så ett påbörjat ärende fortsätts utan
// nya registeranrop; klarmarkerade ärenden lämnar listan över aktuella.
// list/view staff/observer; create pinnad (tenant + created_by); update
// Movexum-personal; delete ledning eller skaparen. Denylistad för AI.
await ensureCollection({
  id: 'screening_cases_collection',
  name: 'screening_cases',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: false, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 0, maxSelect: 1 },
    { name: 'org_nr', type: 'text', required: true, min: 10, max: 20 },
    { name: 'subject_name', type: 'text', required: false, max: 200 },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['open', 'done'] },
    { name: 'mode', type: 'select', required: false, maxSelect: 1, values: ['register', 'saved'] },
    { name: 'provider', type: 'text', required: false, max: 60 },
    { name: 'context', type: 'json', required: false, maxSize: 2000000 },
    { name: 'facts', type: 'json', required: false, maxSize: 200000 },
    { name: 'state_aid_outcome', type: 'select', required: false, maxSelect: 1, values: ['art22_possible', 'de_minimis', 'not_eligible', 'undetermined'] },
    { name: 'vinnova_outcome', type: 'select', required: false, maxSelect: 1, values: ['in_target_possible', 'not_in_target', 'undetermined'] },
    { name: 'excellence_verdict', type: 'select', required: false, maxSelect: 1, values: ['yes', 'no', 'unknown'] },
    { name: 'unknown_count', type: 'number', required: false, min: 0, onlyInt: true },
    { name: 'last_assessed_at', type: 'date', required: false },
    { name: 'last_assessed_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'file_id', type: 'text', required: false, max: 30 },
    { name: 'file_name', type: 'text', required: false, max: 200 },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'completed_at', type: 'date', required: false },
    { name: 'completed_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_screening_cases_tenant_status ON screening_cases (tenant, status)',
    'CREATE INDEX idx_screening_cases_tenant_org ON screening_cases (tenant, org_nr)',
    'CREATE INDEX idx_screening_cases_startup ON screening_cases (startup)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  createRule: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_LEAD_EACH} || @request.auth.id = created_by)`
});

// Migration 1700000219 (§ 60): diarium, informationshanteringsplan och
// arkivförteckning. ALLA skrivregler null — bara servern skriver (superuser
// efter rollkontroll i lib/core/write/register.ts). Läsning staff/observer.
{
  const READ = `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`;
  const rules = { listRule: READ, viewRule: READ, createRule: null, updateRule: null, deleteRule: null };
  const created = { name: 'created', type: 'autodate', onCreate: true, onUpdate: false };
  const updated = { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true };
  const tenant = { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 };
  const user = (name) => ({ name, type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 });
  const text = (name, max, required) => ({ name, type: 'text', required: Boolean(required), max });

  await ensureCollection({
    id: 'record_types_collection',
    name: 'record_types',
    type: 'base',
    fields: [
      created,
      updated,
      tenant,
      text('key', 40, true),
      text('label', 120, true),
      text('process', 80, true),
      { name: 'direction', type: 'select', required: true, maxSelect: 1, values: ['incoming', 'outgoing', 'created'] },
      text('trigger', 300),
      { name: 'handling', type: 'select', required: true, maxSelect: 1, values: ['register', 'ordered', 'minor'] },
      { name: 'secrecy_possible', type: 'bool', required: false },
      text('secrecy_basis', 300),
      { name: 'retention', type: 'select', required: true, maxSelect: 1, values: ['preserve', 'dispose'] },
      { name: 'retention_months', type: 'number', required: false, min: 0, max: 1200, onlyInt: true },
      text('legal_basis', 400),
      text('storage', 200),
      text('source_collection', 60),
      { name: 'sort_order', type: 'number', required: false, onlyInt: true },
      { name: 'active', type: 'bool', required: false },
      { name: 'confirmed', type: 'bool', required: false },
      { name: 'confirmed_at', type: 'date', required: false },
      user('confirmed_by'),
      user('updated_by')
    ],
    indexes: ['CREATE UNIQUE INDEX idx_record_types_tenant_key ON record_types (tenant, key)'],
    ...rules
  });

  await ensureCollection({
    id: 'register_cases_collection',
    name: 'register_cases',
    type: 'base',
    fields: [
      created,
      updated,
      tenant,
      { name: 'year', type: 'number', required: true, min: 2000, max: 2200, onlyInt: true },
      { name: 'seq', type: 'number', required: true, min: 1, onlyInt: true },
      text('number', 20, true),
      text('title', 200, true),
      text('type_key', 40),
      text('process', 80),
      text('counterpart', 160),
      text('source_collection', 60),
      text('source_id', 40),
      { name: 'startup', type: 'relation', required: false, collectionId: 'startups_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
      { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['open', 'closed'] },
      { name: 'opened_at', type: 'date', required: false },
      { name: 'closed_at', type: 'date', required: false },
      user('closed_by'),
      user('created_by')
    ],
    indexes: [
      'CREATE UNIQUE INDEX idx_register_cases_number ON register_cases (tenant, year, seq)',
      "CREATE UNIQUE INDEX idx_register_cases_source ON register_cases (tenant, source_collection, source_id) WHERE source_id != ''",
      'CREATE INDEX idx_register_cases_startup ON register_cases (startup)'
    ],
    ...rules
  });
  // Relationer mellan de nya kollektionerna pekar på målets FAKTISKA id
  // (slås upp på namnet, § 30.4 p. 1).
  const registerCasesId = (await pb.collections.getOne('register_cases')).id;

  await ensureCollection({
    id: 'register_entries_collection',
    name: 'register_entries',
    type: 'base',
    fields: [
      created,
      updated,
      tenant,
      { name: 'register_case', type: 'relation', required: true, collectionId: registerCasesId, cascadeDelete: true, minSelect: 1, maxSelect: 1 },
      { name: 'seq', type: 'number', required: true, min: 1, onlyInt: true },
      text('designation', 30, true),
      text('type_key', 40, true),
      text('type_label', 120),
      { name: 'direction', type: 'select', required: true, maxSelect: 1, values: ['incoming', 'outgoing', 'created'] },
      text('title', 200, true),
      text('counterpart', 160),
      { name: 'document_date', type: 'date', required: false },
      { name: 'registered_at', type: 'date', required: true },
      text('source_collection', 60),
      text('source_id', 40),
      text('source_event', 60),
      text('document_hash', 80),
      text('content_hash', 80, true),
      { name: 'snapshot', type: 'json', required: false, maxSize: 100000 },
      { name: 'secrecy', type: 'bool', required: false },
      text('secrecy_basis', 300),
      { name: 'retention', type: 'select', required: false, maxSelect: 1, values: ['preserve', 'dispose'] },
      { name: 'retention_months', type: 'number', required: false, min: 0, max: 1200, onlyInt: true },
      { name: 'via', type: 'select', required: true, maxSelect: 1, values: ['auto', 'manual', 'backfill'] },
      user('registered_by'),
      text('note', 500),
      { name: 'voided_at', type: 'date', required: false },
      user('voided_by'),
      text('void_reason', 300)
    ],
    indexes: [
      'CREATE UNIQUE INDEX idx_register_entries_seq ON register_entries (tenant, register_case, seq)',
      "CREATE UNIQUE INDEX idx_register_entries_source ON register_entries (tenant, source_collection, source_id, source_event) WHERE source_id != ''",
      'CREATE INDEX idx_register_entries_registered ON register_entries (tenant, registered_at)',
      'CREATE INDEX idx_register_entries_type ON register_entries (tenant, type_key)'
    ],
    ...rules
  });
  const registerEntriesId = (await pb.collections.getOne('register_entries')).id;

  await ensureCollection({
    id: 'register_disclosures_collection',
    name: 'register_disclosures',
    type: 'base',
    fields: [
      created,
      updated,
      tenant,
      { name: 'register_case', type: 'relation', required: false, collectionId: registerCasesId, cascadeDelete: true, minSelect: 0, maxSelect: 1 },
      { name: 'entry', type: 'relation', required: false, collectionId: registerEntriesId, cascadeDelete: true, minSelect: 0, maxSelect: 1 },
      { name: 'requested_at', type: 'date', required: true },
      text('request_summary', 400, true),
      { name: 'outcome', type: 'select', required: true, maxSelect: 1, values: ['released', 'partial', 'denied'] },
      text('secrecy_basis', 300),
      text('note', 600),
      user('handled_by')
    ],
    indexes: ['CREATE INDEX idx_register_disclosures_tenant ON register_disclosures (tenant, requested_at)'],
    ...rules
  });

  await ensureCollection({
    id: 'archive_profiles_collection',
    name: 'archive_profiles',
    type: 'base',
    fields: [created, updated, tenant, { name: 'sections', type: 'json', required: false, maxSize: 100000 }, user('updated_by')],
    indexes: ['CREATE UNIQUE INDEX idx_archive_profiles_tenant ON archive_profiles (tenant)'],
    ...rules
  });

  await ensureCollection({
    id: 'archive_versions_collection',
    name: 'archive_versions',
    type: 'base',
    fields: [
      created,
      updated,
      tenant,
      { name: 'version', type: 'number', required: true, min: 1, onlyInt: true },
      { name: 'established_at', type: 'date', required: true },
      user('established_by'),
      text('note', 400),
      { name: 'plan', type: 'json', required: false, maxSize: 500000 },
      { name: 'inventory', type: 'json', required: false, maxSize: 500000 },
      { name: 'description', type: 'json', required: false, maxSize: 100000 },
      text('content_hash', 80, true)
    ],
    indexes: ['CREATE UNIQUE INDEX idx_archive_versions_tenant_version ON archive_versions (tenant, version)'],
    ...rules
  });
}

// Migration 1700000206 (§ 56): Impact Navigator — hållbarhetsanalysen per
// bolag (ersätter den fristående appen). Company → startups
// (patch ovan), Note → notes, resten sex nya kollektioner. list/view
// staff/observer; create pinnad (tenant + skapare, eller bara tenant där
// källan saknar skapare); update Movexum-personal; delete ledning.
// `sustainability_documents` + `sustainability_ai_jobs` är denylistade för AI.
// Enum-värden MÅSTE spegla scripts/lib/sustainability-import.mjs.
// Migration 1700000213 (2026-11-09): bolagsmedlemmar får läsa och arbeta med
// det EGNA bolagets analys (§ 21.3: `:each ?=`; `scope` = `startup` eller
// `assessment.startup` där kollektionen saknar eget startup-fält). Dokument får
// dessutom tas bort av den länkade medlem som laddade upp dem. Koden
// (`canWorkOnImpactCompany`/`canWorkOnExportCompany`) är primär gräns.
const SUST_MEMBER = (scope) => `(@request.auth.roles:each ?= "startup_member" && @request.auth.linked_startups:each ?= ${scope})`;
const SUST_RULES = (createRule, scope = 'startup', memberDeletesOwn = null) => ({
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_EACH} || ${SUST_MEMBER(scope)})`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_EACH} || ${SUST_MEMBER(scope)})`,
  createRule,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_EACH} || ${SUST_MEMBER(scope)})`,
  deleteRule: memberDeletesOwn
    ? `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_LEAD_EACH} || (${SUST_MEMBER(scope)} && ${memberDeletesOwn} = @request.auth.id))`
    : `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`
});
const SUST_CREATE_PINNED = (field) => `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.${field} = @request.auth.id`;
const SUST_CREATE_TENANT = `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant`;
const SUST_AUTODATE = [
  { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
  { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true }
];
const SUST_TAIL = [
  { name: 'external_id', type: 'text', required: false, max: 40 },
  { name: 'source_created_at', type: 'date', required: false }
];
const SUST_USER = (name) => ({ name, type: 'relation', required: false, collectionId: 'users', cascadeDelete: false, minSelect: 0, maxSelect: 1 });
const SUST_REL = (name, collectionId, required = false, cascade = false) => ({ name, type: 'relation', required, collectionId, cascadeDelete: cascade, minSelect: required ? 1 : 0, maxSelect: 1 });

await ensureCollection({
  id: 'sustainability_assessments_collection',
  name: 'sustainability_assessments',
  type: 'base',
  fields: [
    ...SUST_AUTODATE,
    SUST_REL('tenant', 'tenants', true, true),
    SUST_REL('startup', 'startups', true, true),
    { name: 'version', type: 'number', required: true, min: 1, onlyInt: true },
    { name: 'type', type: 'select', required: true, maxSelect: 1, values: ['initial', 'update'] },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['materiality_pending', 'materiality_review', 'info_pending', 'needs_more_info', 'final_pending', 'complete', 'failed'] },
    { name: 'framework_version', type: 'text', required: true, min: 1, max: 60 },
    { name: 'materiality', type: 'json', required: false, maxSize: 200000 },
    { name: 'sufficiency', type: 'json', required: false, maxSize: 200000 },
    { name: 'dashboard', type: 'json', required: false, maxSize: 400000 },
    { name: 'update_delta', type: 'json', required: false, maxSize: 200000 },
    { name: 'information_quality_score', type: 'number', required: false, min: 0, max: 100, onlyInt: true },
    { name: 'model_name', type: 'text', required: false, max: 80 },
    { name: 'prompt_version', type: 'text', required: false, max: 60 },
    { name: 'input_hash', type: 'text', required: false, max: 128 },
    SUST_USER('created_by'),
    { name: 'completed_at', type: 'date', required: false },
    ...SUST_TAIL
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_sustainability_assessments_startup_version ON sustainability_assessments (startup, version)',
    'CREATE INDEX idx_sustainability_assessments_tenant_startup ON sustainability_assessments (tenant, startup)',
    "CREATE UNIQUE INDEX idx_sustainability_assessments_external ON sustainability_assessments (tenant, external_id) WHERE external_id != ''"
  ],
  ...SUST_RULES(SUST_CREATE_PINNED('created_by'))
});
// Self-relationen läggs EFTER att kollektionen finns (relation-target resolvas på namn).
await patchCollection('sustainability_assessments', [SUST_REL('previous_assessment', 'sustainability_assessments')]);

await ensureCollection({
  id: 'sustainability_gap_questions_collection',
  name: 'sustainability_gap_questions',
  type: 'base',
  fields: [
    ...SUST_AUTODATE,
    SUST_REL('tenant', 'tenants', true, true),
    SUST_REL('assessment', 'sustainability_assessments', true, true),
    { name: 'aspect_code', type: 'text', required: true, min: 1, max: 40 },
    { name: 'question', type: 'text', required: true, min: 1, max: 2000 },
    { name: 'missing_information', type: 'text', required: false, max: 2000 },
    { name: 'severity', type: 'select', required: true, maxSelect: 1, values: ['required', 'recommended'] },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['open', 'answered', 'not_available'] },
    { name: 'answer_text', type: 'text', required: false, max: 10000 },
    ...SUST_TAIL
  ],
  indexes: [
    'CREATE INDEX idx_sustainability_gap_questions_assessment ON sustainability_gap_questions (assessment)',
    "CREATE UNIQUE INDEX idx_sustainability_gap_questions_external ON sustainability_gap_questions (tenant, external_id) WHERE external_id != ''"
  ],
  ...SUST_RULES(SUST_CREATE_TENANT, 'assessment.startup')
});

await ensureCollection({
  id: 'sustainability_materiality_overrides_collection',
  name: 'sustainability_materiality_overrides',
  type: 'base',
  fields: [
    ...SUST_AUTODATE,
    SUST_REL('tenant', 'tenants', true, true),
    SUST_REL('assessment', 'sustainability_assessments', true, true),
    { name: 'aspect_code', type: 'text', required: true, min: 1, max: 40 },
    { name: 'original_status', type: 'text', required: true, min: 1, max: 40 },
    { name: 'new_status', type: 'text', required: true, min: 1, max: 40 },
    { name: 'comment', type: 'text', required: false, max: 5000 },
    SUST_USER('created_by'),
    ...SUST_TAIL
  ],
  indexes: [
    'CREATE INDEX idx_sustainability_overrides_assessment ON sustainability_materiality_overrides (assessment)',
    "CREATE UNIQUE INDEX idx_sustainability_overrides_external ON sustainability_materiality_overrides (tenant, external_id) WHERE external_id != ''"
  ],
  ...SUST_RULES(SUST_CREATE_PINNED('created_by'), 'assessment.startup')
});

await ensureCollection({
  id: 'sustainability_update_events_collection',
  name: 'sustainability_update_events',
  type: 'base',
  fields: [
    ...SUST_AUTODATE,
    SUST_REL('tenant', 'tenants', true, true),
    SUST_REL('startup', 'startups', true, true),
    SUST_REL('assessment', 'sustainability_assessments'),
    SUST_USER('created_by'),
    { name: 'narrative', type: 'text', required: false, max: 20000 },
    ...SUST_TAIL
  ],
  indexes: [
    'CREATE INDEX idx_sustainability_update_events_startup ON sustainability_update_events (startup)',
    "CREATE UNIQUE INDEX idx_sustainability_update_events_external ON sustainability_update_events (tenant, external_id) WHERE external_id != ''"
  ],
  ...SUST_RULES(SUST_CREATE_PINNED('created_by'))
});

await ensureCollection({
  id: 'sustainability_documents_collection',
  name: 'sustainability_documents',
  type: 'base',
  fields: [
    ...SUST_AUTODATE,
    SUST_REL('tenant', 'tenants', true, true),
    SUST_REL('startup', 'startups', true, true),
    SUST_REL('assessment', 'sustainability_assessments'),
    SUST_REL('update_event', 'sustainability_update_events'),
    SUST_REL('gap_question', 'sustainability_gap_questions'),
    SUST_USER('uploaded_by'),
    { name: 'upload_stage', type: 'select', required: true, maxSelect: 1, values: ['idea_description', 'full_information', 'gap_response', 'update'] },
    { name: 'original_name', type: 'text', required: true, min: 1, max: 300 },
    { name: 'mime', type: 'text', required: false, max: 150 },
    { name: 'size_bytes', type: 'number', required: false, min: 0, onlyInt: true },
    {
      name: 'file',
      type: 'file',
      required: false,
      maxSelect: 1,
      maxSize: 26214400,
      mimeTypes: [
        'application/pdf',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'text/plain',
        'text/markdown',
        'text/csv'
      ],
      protected: true
    },
    { name: 'storage_path', type: 'text', required: false, max: 500 },
    { name: 'extracted_text', type: 'text', required: false, max: 300000 },
    { name: 'extraction_status', type: 'select', required: false, maxSelect: 1, values: ['pending', 'complete', 'failed'] },
    { name: 'extraction_warning', type: 'text', required: false, max: 500 },
    ...SUST_TAIL
  ],
  indexes: [
    'CREATE INDEX idx_sustainability_documents_startup ON sustainability_documents (startup)',
    'CREATE INDEX idx_sustainability_documents_assessment ON sustainability_documents (assessment)',
    "CREATE UNIQUE INDEX idx_sustainability_documents_external ON sustainability_documents (tenant, external_id) WHERE external_id != ''"
  ],
  ...SUST_RULES(SUST_CREATE_PINNED('uploaded_by'), 'startup', 'uploaded_by')
});

await ensureCollection({
  id: 'sustainability_ai_jobs_collection',
  name: 'sustainability_ai_jobs',
  type: 'base',
  fields: [
    ...SUST_AUTODATE,
    SUST_REL('tenant', 'tenants', true, true),
    SUST_REL('startup', 'startups', true, true),
    SUST_REL('assessment', 'sustainability_assessments'),
    { name: 'job_type', type: 'select', required: true, maxSelect: 1, values: ['materiality', 'sufficiency', 'final_analysis', 'update_analysis'] },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['pending', 'running', 'complete', 'failed'] },
    { name: 'input_hash', type: 'text', required: false, max: 128 },
    { name: 'model_name', type: 'text', required: false, max: 80 },
    { name: 'prompt_version', type: 'text', required: false, max: 60 },
    { name: 'output', type: 'json', required: false, maxSize: 400000 },
    { name: 'error', type: 'text', required: false, max: 2000 },
    { name: 'completed_at', type: 'date', required: false },
    ...SUST_TAIL
  ],
  indexes: [
    'CREATE INDEX idx_sustainability_ai_jobs_startup ON sustainability_ai_jobs (startup)',
    'CREATE INDEX idx_sustainability_ai_jobs_assessment ON sustainability_ai_jobs (assessment)',
    "CREATE UNIQUE INDEX idx_sustainability_ai_jobs_external ON sustainability_ai_jobs (tenant, external_id) WHERE external_id != ''"
  ],
  ...SUST_RULES(SUST_CREATE_TENANT)
});

// Migration 1700000210 (§ 58): Export Lab — internationaliseringsanalysen per
// bolag. Samma mönster som Impact Navigator: list/view staff/observer;
// create pinnad (tenant + skapare, eller bara tenant); update Movexum-
// personal; delete ledning. `export_documents` + `export_ai_jobs` är
// denylistade för AI. Enum-värden MÅSTE spegla packages/shared/src/export-lab.ts.
await ensureCollection({
  id: 'export_assessments_collection',
  name: 'export_assessments',
  type: 'base',
  fields: [
    ...SUST_AUTODATE,
    SUST_REL('tenant', 'tenants', true, true),
    SUST_REL('startup', 'startups', true, true),
    { name: 'version', type: 'number', required: true, min: 1, onlyInt: true },
    { name: 'type', type: 'select', required: true, maxSelect: 1, values: ['initial', 'update'] },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['profile_pending', 'market_review', 'info_pending', 'needs_more_info', 'plan_pending', 'complete', 'failed'] },
    { name: 'framework_version', type: 'text', required: true, min: 1, max: 60 },
    { name: 'profile', type: 'json', required: false, maxSize: 300000 },
    { name: 'sufficiency', type: 'json', required: false, maxSize: 200000 },
    { name: 'plan', type: 'json', required: false, maxSize: 500000 },
    { name: 'update_delta', type: 'json', required: false, maxSize: 200000 },
    { name: 'irl_snapshot', type: 'json', required: false, maxSize: 20000 },
    { name: 'information_quality_score', type: 'number', required: false, min: 0, max: 100, onlyInt: true },
    { name: 'model_name', type: 'text', required: false, max: 80 },
    { name: 'prompt_version', type: 'text', required: false, max: 60 },
    { name: 'input_hash', type: 'text', required: false, max: 128 },
    SUST_USER('created_by'),
    { name: 'completed_at', type: 'date', required: false }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_export_assessments_startup_version ON export_assessments (startup, version)',
    'CREATE INDEX idx_export_assessments_tenant_startup ON export_assessments (tenant, startup)'
  ],
  ...SUST_RULES(SUST_CREATE_PINNED('created_by'))
});
await patchCollection('export_assessments', [SUST_REL('previous_assessment', 'export_assessments')]);

await ensureCollection({
  id: 'export_gap_questions_collection',
  name: 'export_gap_questions',
  type: 'base',
  fields: [
    ...SUST_AUTODATE,
    SUST_REL('tenant', 'tenants', true, true),
    SUST_REL('assessment', 'export_assessments', true, true),
    { name: 'target_code', type: 'text', required: true, min: 1, max: 40 },
    { name: 'question', type: 'text', required: true, min: 1, max: 2000 },
    { name: 'missing_information', type: 'text', required: false, max: 2000 },
    { name: 'severity', type: 'select', required: true, maxSelect: 1, values: ['required', 'recommended'] },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['open', 'answered', 'not_available'] },
    { name: 'answer_text', type: 'text', required: false, max: 10000 }
  ],
  indexes: ['CREATE INDEX idx_export_gap_questions_assessment ON export_gap_questions (assessment)'],
  ...SUST_RULES(SUST_CREATE_TENANT, 'assessment.startup')
});

await ensureCollection({
  id: 'export_market_reviews_collection',
  name: 'export_market_reviews',
  type: 'base',
  fields: [
    ...SUST_AUTODATE,
    SUST_REL('tenant', 'tenants', true, true),
    SUST_REL('assessment', 'export_assessments', true, true),
    { name: 'market_code', type: 'text', required: true, min: 1, max: 40 },
    { name: 'country', type: 'text', required: false, max: 120 },
    { name: 'original_priority', type: 'text', required: true, min: 1, max: 40 },
    { name: 'new_priority', type: 'text', required: true, min: 1, max: 40 },
    { name: 'comment', type: 'text', required: false, max: 5000 },
    SUST_USER('created_by')
  ],
  indexes: ['CREATE INDEX idx_export_market_reviews_assessment ON export_market_reviews (assessment)'],
  ...SUST_RULES(SUST_CREATE_PINNED('created_by'), 'assessment.startup')
});

await ensureCollection({
  id: 'export_update_events_collection',
  name: 'export_update_events',
  type: 'base',
  fields: [
    ...SUST_AUTODATE,
    SUST_REL('tenant', 'tenants', true, true),
    SUST_REL('startup', 'startups', true, true),
    SUST_REL('assessment', 'export_assessments'),
    SUST_USER('created_by'),
    { name: 'narrative', type: 'text', required: false, max: 20000 }
  ],
  indexes: ['CREATE INDEX idx_export_update_events_startup ON export_update_events (startup)'],
  ...SUST_RULES(SUST_CREATE_PINNED('created_by'))
});

await ensureCollection({
  id: 'export_documents_collection',
  name: 'export_documents',
  type: 'base',
  fields: [
    ...SUST_AUTODATE,
    SUST_REL('tenant', 'tenants', true, true),
    SUST_REL('startup', 'startups', true, true),
    SUST_REL('assessment', 'export_assessments'),
    SUST_REL('update_event', 'export_update_events'),
    SUST_REL('gap_question', 'export_gap_questions'),
    SUST_USER('uploaded_by'),
    { name: 'upload_stage', type: 'select', required: true, maxSelect: 1, values: ['innovation_description', 'full_information', 'gap_response', 'update'] },
    { name: 'original_name', type: 'text', required: true, min: 1, max: 300 },
    { name: 'mime', type: 'text', required: false, max: 150 },
    { name: 'size_bytes', type: 'number', required: false, min: 0, onlyInt: true },
    {
      name: 'file',
      type: 'file',
      required: false,
      maxSelect: 1,
      maxSize: 26214400,
      mimeTypes: [
        'application/pdf',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'text/plain',
        'text/markdown',
        'text/csv'
      ],
      protected: true
    },
    { name: 'extracted_text', type: 'text', required: false, max: 300000 },
    { name: 'extraction_status', type: 'select', required: false, maxSelect: 1, values: ['pending', 'complete', 'failed'] },
    { name: 'extraction_warning', type: 'text', required: false, max: 500 }
  ],
  indexes: ['CREATE INDEX idx_export_documents_startup ON export_documents (startup)', 'CREATE INDEX idx_export_documents_assessment ON export_documents (assessment)'],
  ...SUST_RULES(SUST_CREATE_PINNED('uploaded_by'), 'startup', 'uploaded_by')
});

await ensureCollection({
  id: 'export_ai_jobs_collection',
  name: 'export_ai_jobs',
  type: 'base',
  fields: [
    ...SUST_AUTODATE,
    SUST_REL('tenant', 'tenants', true, true),
    SUST_REL('startup', 'startups', true, true),
    SUST_REL('assessment', 'export_assessments'),
    { name: 'job_type', type: 'select', required: true, maxSelect: 1, values: ['profile', 'sufficiency', 'plan', 'update_plan'] },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['pending', 'running', 'complete', 'failed'] },
    { name: 'input_hash', type: 'text', required: false, max: 128 },
    { name: 'model_name', type: 'text', required: false, max: 80 },
    { name: 'prompt_version', type: 'text', required: false, max: 60 },
    { name: 'output', type: 'json', required: false, maxSize: 500000 },
    { name: 'error', type: 'text', required: false, max: 2000 },
    { name: 'completed_at', type: 'date', required: false }
  ],
  indexes: ['CREATE INDEX idx_export_ai_jobs_startup ON export_ai_jobs (startup)', 'CREATE INDEX idx_export_ai_jobs_assessment ON export_ai_jobs (assessment)'],
  ...SUST_RULES(SUST_CREATE_TENANT)
});

// Migration 1700000201 (§ 54): Studenter & talang — behov (talent_needs),
// studentprofiler (student_profiles) och intressen (talent_interests).
// Behov + intressen medlem-scopade på startup; studentprofiler staff/observer-
// only (bolaget ser dem bara anonymiserat via kod). student_profiles och
// talent_interests skapas BARA av servern (createRule null). Båda denylistade
// för AI. Fältlistorna MÅSTE spegla packages/shared/src/talent.ts.
{
  const MEMBER_SCOPED = `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_EACH} || @request.auth.linked_startups:each ?= startup)`;
  const LINKED_MEMBER = '(@request.auth.roles:each ?= "startup_member" && @request.auth.linked_startups:each ?= startup)';
  const unset = (fields) => fields.map((f) => `@request.body.${f}:isset = false`).join(' && ');
  const user = (name) => ({ name, type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 });
  await ensureCollection({
    id: 'talent_needs_collection',
    name: 'talent_needs',
    type: 'base',
    fields: [
      { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
      { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
      { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
      { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
      { name: 'title', type: 'text', required: true, min: 3, max: 120 },
      { name: 'kind', type: 'select', required: true, maxSelect: 1, values: ['exjobb', 'praktik', 'coop', 'deltid', 'anstallning', 'projekt'] },
      { name: 'description', type: 'text', required: false, max: 5000 },
      { name: 'tags', type: 'json', required: false, maxSize: 4000 },
      { name: 'scope', type: 'text', required: false, max: 160 },
      { name: 'starts_at', type: 'date', required: false },
      { name: 'ends_at', type: 'date', required: false },
      { name: 'compensation', type: 'select', required: false, maxSelect: 1, values: ['unpaid', 'paid', 'negotiable'] },
      { name: 'compensation_note', type: 'text', required: false, max: 200 },
      { name: 'location', type: 'text', required: false, max: 120 },
      { name: 'work_mode', type: 'select', required: false, maxSelect: 1, values: ['onsite', 'hybrid', 'remote'] },
      { name: 'supervisor', type: 'bool', required: false },
      { name: 'deadline', type: 'date', required: false },
      { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['draft', 'pending_review', 'published', 'paused', 'closed'] },
      { name: 'anonymous', type: 'bool', required: false },
      user('contact_user'),
      { name: 'review_note', type: 'text', required: false, max: 1000 },
      { name: 'published_at', type: 'date', required: false },
      user('reviewed_by'),
      user('created_by')
    ],
    indexes: [
      'CREATE INDEX idx_talent_needs_tenant_status ON talent_needs (tenant, status)',
      'CREATE INDEX idx_talent_needs_startup ON talent_needs (startup)'
    ],
    listRule: MEMBER_SCOPED,
    viewRule: MEMBER_SCOPED,
    createRule:
      `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id` +
      ` && (@request.body.status:isset = false || @request.body.status = "draft" || @request.body.status = "pending_review")` +
      ` && ${unset(['published_at', 'reviewed_by', 'review_note'])}`,
    updateRule:
      `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_EACH} || (${LINKED_MEMBER} && @request.body.status != "published"` +
      ` && ${unset(['published_at', 'reviewed_by', 'review_note', 'startup', 'tenant'])}))`,
    deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_EACH} || (${LINKED_MEMBER} && status = "draft"))`
  });
  // Migration 1700000232 (§ 54.6): uppdragstypen `coop`. ensureCollection lägger
  // bara till saknade fält — en befintlig instans behöver select-värdet patchat.
  await patchCollection('talent_needs', [], {
    kind: { values: ['exjobb', 'praktik', 'coop', 'deltid', 'anstallning', 'projekt'] }
  });
  await ensureCollection({
    id: 'student_profiles_collection',
    name: 'student_profiles',
    type: 'base',
    fields: [
      { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
      { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
      { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
      { name: 'first_name', type: 'text', required: true, min: 1, max: 80 },
      { name: 'last_name', type: 'text', required: false, max: 80 },
      { name: 'email', type: 'email', required: true },
      { name: 'university', type: 'text', required: false, max: 120 },
      { name: 'program', type: 'text', required: false, max: 160 },
      { name: 'level', type: 'select', required: false, maxSelect: 1, values: ['kandidat', 'master', 'yrkeshogskola', 'doktorand', 'annan'] },
      { name: 'graduation_year', type: 'number', required: false, min: 2000, max: 2100, onlyInt: true },
      { name: 'tags', type: 'json', required: false, maxSize: 6000 },
      { name: 'seeking', type: 'json', required: false, maxSize: 500 },
      { name: 'available_from', type: 'date', required: false },
      { name: 'location', type: 'text', required: false, max: 120 },
      { name: 'remote_ok', type: 'bool', required: false },
      { name: 'summary', type: 'text', required: false, max: 1500 },
      { name: 'linkedin_url', type: 'url', required: false },
      { name: 'searchable', type: 'bool', required: false },
      { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['pending', 'active', 'paused', 'withdrawn'] },
      { name: 'consent_at', type: 'date', required: true },
      { name: 'verified_at', type: 'date', required: false },
      { name: 'last_active_at', type: 'date', required: false },
      { name: 'expires_at', type: 'date', required: true },
      { name: 'access_token_hash', type: 'text', required: false, max: 64 },
      { name: 'token_expires_at', type: 'date', required: false }
    ],
    indexes: [
      'CREATE UNIQUE INDEX idx_student_profiles_tenant_email ON student_profiles (tenant, email)',
      'CREATE INDEX idx_student_profiles_tenant_status ON student_profiles (tenant, status)',
      'CREATE INDEX idx_student_profiles_token ON student_profiles (access_token_hash)'
    ],
    listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
    viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
    createRule: null,
    updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`,
    deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`
  });
  const needsCol = await pb.collections.getOne('talent_needs');
  const studentsCol = await pb.collections.getOne('student_profiles');
  await ensureCollection({
    id: 'talent_interests_collection',
    name: 'talent_interests',
    type: 'base',
    fields: [
      { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
      { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
      { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
      { name: 'need', type: 'relation', required: true, collectionId: needsCol.id, cascadeDelete: true, minSelect: 1, maxSelect: 1 },
      { name: 'student', type: 'relation', required: true, collectionId: studentsCol.id, cascadeDelete: true, minSelect: 1, maxSelect: 1 },
      { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
      { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['proposed', 'new', 'dialogue', 'matched', 'declined', 'withdrawn'] },
      { name: 'initiated_by', type: 'select', required: true, maxSelect: 1, values: ['student', 'company', 'staff'] },
      { name: 'message', type: 'text', required: false, max: 1000 },
      { name: 'company_note', type: 'text', required: false, max: 1000 },
      { name: 'outcome', type: 'select', required: false, maxSelect: 1, values: ['thesis_completed', 'internship_completed', 'hired', 'not_completed'] },
      { name: 'outcome_note', type: 'text', required: false, max: 500 },
      { name: 'outcome_at', type: 'date', required: false },
      { name: 'responded_at', type: 'date', required: false },
      { name: 'status_changed_at', type: 'date', required: false },
      user('changed_by'),
      user('created_by')
    ],
    indexes: [
      'CREATE UNIQUE INDEX idx_talent_interests_need_student ON talent_interests (need, student)',
      'CREATE INDEX idx_talent_interests_tenant_status ON talent_interests (tenant, status)',
      'CREATE INDEX idx_talent_interests_startup ON talent_interests (startup)',
      'CREATE INDEX idx_talent_interests_student ON talent_interests (student)'
    ],
    listRule: MEMBER_SCOPED,
    viewRule: MEMBER_SCOPED,
    createRule: null,
    updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_EACH} || (${LINKED_MEMBER} && ${unset(['need', 'student', 'startup', 'tenant', 'initiated_by', 'message'])}))`,
    deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`
  });
}

// Migration 1700000221 (§ 61): SPARK – energimatchning. Aktörsregister,
// intervjuer (det adaptiva formuläret), behov, lösningar (med TRL och
// acceleratorkategori), testmiljöer och matchningar. Registret läses av
// Movexum-personal + observer; intervjuer dessutom av den som skapade dem
// (partnern). Kategorier är text/json (validerade i packages/shared/src/
// spark.ts); statusfälten MÅSTE spegla konstanterna där. Flyttlåset på
// tenant läggs av ensureCollection (withMoveLocks).
{
  const READ = `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`;
  const OWN = 'created_by = @request.auth.id';
  const PINNED_CREATE = `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`;
  const unset = (fields) => fields.map((f) => `@request.body.${f}:isset = false`).join(' && ');
  const REGISTRY_RULES = {
    listRule: READ,
    viewRule: READ,
    createRule: PINNED_CREATE,
    updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`,
    deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`
  };
  const autodate = [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true }
  ];
  const tenant = { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 };
  const user = (name) => ({ name, type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 });
  const rel = (name, collectionId, opts = {}) => ({ name, type: 'relation', required: Boolean(opts.required), collectionId, cascadeDelete: Boolean(opts.cascade), minSelect: opts.required ? 1 : 0, maxSelect: 1 });
  const text = (name, max, required = false) => ({ name, type: 'text', required, max });
  const json = (name, maxSize = 4000) => ({ name, type: 'json', required: false, maxSize });
  const select = (name, values, required = false) => ({ name, type: 'select', required, maxSelect: 1, values });
  const bool = (name) => ({ name, type: 'bool', required: false });
  const date = (name) => ({ name, type: 'date', required: false });

  await ensureCollection({
    id: 'spark_actors_collection',
    name: 'spark_actors',
    type: 'base',
    fields: [
      ...autodate, tenant,
      text('name', 200, true), text('org_nr', 20), text('actor_type', 40), text('sector', 40), text('business', 500),
      text('kommun', 40), text('size', 20), json('roles', 500), text('energy_importance', 20), text('energy_work', 20),
      text('development_areas', 3000), text('pilot_interest', 20), text('academia_interest', 20), text('need_matching', 20),
      text('solution_matching', 20), json('support_needs', 2000), text('program_interest', 20), bool('info_ok'), bool('events_ok'),
      bool('contact_ok'), text('sharing', 20), text('contact_name', 120), text('contact_role', 120), text('contact_email', 200),
      text('contact_phone', 40), text('website', 300), text('notes', 3000), rel('startup', 'startups_collection'),
      select('status', ['active', 'archived'], true), user('created_by')
    ],
    indexes: [
      "CREATE UNIQUE INDEX idx_spark_actors_tenant_orgnr ON spark_actors (tenant, org_nr) WHERE org_nr != ''",
      'CREATE INDEX idx_spark_actors_tenant_status ON spark_actors (tenant, status)'
    ],
    ...REGISTRY_RULES
  });
  const sparkActorsId = (await pb.collections.getOne('spark_actors')).id;
  const READ_OWN = `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_EACH} || ${OWN})`;
  await ensureCollection({
    id: 'spark_interviews_collection',
    name: 'spark_interviews',
    type: 'base',
    fields: [
      ...autodate, tenant,
      text('company_name', 200, true), text('org_nr', 20), json('roles', 500), json('answers', 300000),
      select('status', ['draft', 'submitted', 'applied'], true), select('source', ['staff', 'partner', 'import', 'self'], true),
      text('interviewer_org', 160), date('interviewed_at'), rel('actor', sparkActorsId), user('referred_by'), date('consent_at'),
      date('submitted_at'), date('applied_at'), user('applied_by'), user('created_by')
    ],
    indexes: [
      'CREATE INDEX idx_spark_interviews_tenant_status ON spark_interviews (tenant, status)',
      'CREATE INDEX idx_spark_interviews_created_by ON spark_interviews (created_by)',
      'CREATE INDEX idx_spark_interviews_referred_by ON spark_interviews (referred_by)'
    ],
    listRule: READ_OWN,
    viewRule: READ_OWN,
    createRule:
      `${PINNED_CREATE} && (@request.body.status:isset = false || @request.body.status = "draft" || @request.body.status = "submitted")` +
      ` && ${unset(['applied_at', 'applied_by', 'actor', 'referred_by'])}`,
    updateRule:
      `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_EACH} || (${OWN} && status != "applied" && @request.body.status != "applied"` +
      ` && ${unset(['applied_at', 'applied_by', 'actor', 'referred_by', 'created_by', 'source'])}))`,
    deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_LEAD_EACH} || (${OWN} && status = "draft"))`
  });
  const sparkInterviewsId = (await pb.collections.getOne('spark_interviews')).id;
  const child = () => [...autodate, tenant, rel('actor', sparkActorsId, { required: true, cascade: true }), rel('interview', sparkInterviewsId), text('source_key', 40)];
  const childIndexes = (name) => [
    `CREATE INDEX idx_${name}_tenant_status ON ${name} (tenant, status)`,
    `CREATE INDEX idx_${name}_actor ON ${name} (actor)`,
    `CREATE UNIQUE INDEX idx_${name}_source ON ${name} (interview, source_key) WHERE interview != '' AND source_key != ''`
  ];
  await ensureCollection({
    id: 'spark_needs_collection',
    name: 'spark_needs',
    type: 'base',
    fields: [
      ...child(), text('title', 160, true), text('description', 4000), json('areas'), text('process_note', 1000), text('unmet', 20),
      json('consequences'), text('priority', 20), text('horizon', 20), text('tried', 2000),
      select('status', ['open', 'matched', 'solved', 'closed'], true), user('created_by')
    ],
    indexes: childIndexes('spark_needs'),
    ...REGISTRY_RULES
  });
  await ensureCollection({
    id: 'spark_solutions_collection',
    name: 'spark_solutions',
    type: 'base',
    fields: [
      ...child(), text('name', 160, true), text('description', 4000), text('problem', 2000), json('areas'), json('target_sectors'),
      json('contributions'),
      { name: 'maturity', type: 'number', required: false, min: 0, max: 6, onlyInt: true },
      { name: 'trl', type: 'number', required: false, min: 0, max: 9, onlyInt: true },
      { name: 'trl_assessed', type: 'number', required: false, min: 0, max: 9, onlyInt: true },
      text('accelerator_category', 30), text('accelerator_note', 1000), user('assessed_by'), date('assessed_at'), text('verified', 20),
      // Migration 1700000224 (§ 61.7): AI:ns förslag — skilt från Movexums bedömning.
      { name: 'ai_trl', type: 'number', required: false, min: 0, max: 9, onlyInt: true }, text('ai_category', 30), text('ai_rationale', 1000),
      { name: 'ai_confidence', type: 'number', required: false, min: 0, max: 1 }, text('ai_model', 60), date('ai_suggested_at'),
      json('needs'), text('barriers', 2000), text('expansion', 1000), select('status', ['active', 'paused', 'closed'], true), user('created_by')
    ],
    indexes: childIndexes('spark_solutions'),
    ...REGISTRY_RULES
  });
  await ensureCollection({
    id: 'spark_testbeds_collection',
    name: 'spark_testbeds',
    type: 'base',
    fields: [
      ...child(), select('kind', ['test_environment', 'pilot_customer'], true), text('description', 3000), json('areas'),
      text('conditions', 2000), select('status', ['available', 'paused', 'closed'], true), user('created_by')
    ],
    indexes: childIndexes('spark_testbeds'),
    ...REGISTRY_RULES
  });
  const needsId = (await pb.collections.getOne('spark_needs')).id;
  const solutionsId = (await pb.collections.getOne('spark_solutions')).id;
  const testbedsId = (await pb.collections.getOne('spark_testbeds')).id;
  await ensureCollection({
    id: 'spark_matches_collection',
    name: 'spark_matches',
    type: 'base',
    fields: [
      ...autodate, tenant, rel('need', needsId, { cascade: true }), rel('solution', solutionsId, { cascade: true }), rel('testbed', testbedsId, { cascade: true }),
      select('status', ['suggested', 'introduced', 'dialogue', 'pilot_planned', 'pilot_running', 'completed', 'declined'], true),
      select('need_consent', ['pending', 'yes', 'no']), select('solution_consent', ['pending', 'yes', 'no']), user('owner'),
      text('next_step', 300), date('next_step_due'), text('notes', 3000), text('outcome', 2000),
      { name: 'score', type: 'number', required: false }, json('reasons', 4000), select('support_kind', ['none', 'de_minimis']),
      bool('support_confirmed'), text('support_note', 500), text('work_package', 20), date('status_changed_at'), user('created_by')
    ],
    indexes: [
      'CREATE INDEX idx_spark_matches_tenant_status ON spark_matches (tenant, status)',
      'CREATE INDEX idx_spark_matches_need ON spark_matches (need)',
      'CREATE INDEX idx_spark_matches_solution ON spark_matches (solution)',
      'CREATE UNIQUE INDEX idx_spark_matches_pair ON spark_matches (need, solution, testbed)'
    ],
    ...REGISTRY_RULES
  });
  // Migration 1700000224 (§ 61.7): embeddings för innehållslikhet i matchningen.
  await ensureCollection({
    id: 'spark_embeddings_collection',
    name: 'spark_embeddings',
    type: 'base',
    fields: [
      ...autodate, tenant, select('kind', ['need', 'solution'], true), text('record_id', 15, true), text('text_hash', 16), text('model', 60),
      json('embedding', 80000), user('created_by')
    ],
    indexes: ['CREATE UNIQUE INDEX idx_spark_embeddings_record ON spark_embeddings (tenant, kind, record_id)'],
    listRule: READ,
    viewRule: READ,
    createRule: PINNED_CREATE,
    updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`,
    deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`
  });
}

// Migration 1700000226 (§ 62): comm_resources — Kommunikationsportalens
// material (manualer, logotyper, presskit, Office-mallar, länkar). Fil är
// protected och serveras bara via den tenant-scopade proxyn. Läses av
// staff/observer; skrivs av admin/incubator_lead/coach (rollen i koden,
// createRule pinnar tenant + skapare). Sektion/märkning/mime MÅSTE spegla
// packages/shared/src/comm-portal.ts.
{
  const MANAGE_EACH =
    '(@request.auth.roles:each ?= "admin" || @request.auth.roles:each ?= "incubator_lead" || @request.auth.roles:each ?= "coach")';
  await ensureCollection({
    id: 'comm_resources_collection',
    name: 'comm_resources',
    type: 'base',
    fields: [
      { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
      { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
      { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
      { name: 'section', type: 'select', required: true, maxSelect: 1, values: ['varumarke', 'logotyper', 'bildbank', 'mallar', 'kanaler', 'riktlinjer'] },
      { name: 'title', type: 'text', required: true, max: 120 },
      { name: 'description', type: 'text', required: false, max: 400 },
      { name: 'badge', type: 'select', required: false, maxSelect: 1, values: ['extern', 'intern'] },
      { name: 'backdrop', type: 'select', required: false, maxSelect: 1, values: ['light', 'dark'] },
      { name: 'album', type: 'text', required: false, max: 60 },
      { name: 'link_url', type: 'text', required: false, max: 500 },
      {
        name: 'file',
        type: 'file',
        required: false,
        maxSelect: 1,
        maxSize: 52428800,
        protected: true,
        thumbs: ['640x0'],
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
      // Migration 1700000231 (§ 66): logotypens PNG-version för dokumenten.
      { name: 'raster', type: 'file', required: false, maxSelect: 1, maxSize: 2000000, protected: true, mimeTypes: ['image/png'] },
      { name: 'filename', type: 'text', required: false, max: 200 },
      { name: 'mime', type: 'text', required: false, max: 150 },
      { name: 'size_bytes', type: 'number', required: false, min: 0 },
      { name: 'sort_order', type: 'number', required: false, min: 0 },
      { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
      { name: 'updated_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
    ],
    indexes: ['CREATE INDEX idx_comm_resources_tenant_section ON comm_resources (tenant, section)'],
    listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
    viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
    createRule: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
    updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${MANAGE_EACH}`,
    deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${MANAGE_EACH}`
  });
  // Migration 1700000228: bildbanken (§ 62). ensureCollection lägger bara till
  // saknade fält — en befintlig instans behöver select-värdet patchat (union).
  // Migration 1700000229 (§ 62): logotyper (sektionsvärdet + `backdrop`, ytan
  // logotypen förhandsvisas på), album i bildbanken och miniatyrer till galleriet.
  // Migration 1700000231 (§ 66): `raster` — logotypens PNG-version för dokumenten.
  await patchCollection(
    'comm_resources',
    [
      { name: 'backdrop', type: 'select', required: false, maxSelect: 1, values: ['light', 'dark'] },
      { name: 'album', type: 'text', required: false, max: 60 },
      { name: 'raster', type: 'file', required: false, maxSelect: 1, maxSize: 2000000, protected: true, mimeTypes: ['image/png'] }
    ],
    {
      section: { values: ['varumarke', 'logotyper', 'bildbank', 'mallar', 'kanaler', 'riktlinjer'] },
      file: { thumbs: ['640x0'] }
    }
  );
}

// Migration 1700000186 (§ 50): notifications.kind blir TEXT — ersätter de
// tidigare select-unionerna (1700000158/1700000169). Kan REST inte byta typ
// (validation_field_type_change) unionas select-värdena i stället, så nya
// notistyper inte avvisas innan PB-migrationen körts; servern faller dessutom
// tillbaka på `assigned` mot ett select-schema.
await convertSelectFieldToText('notifications', 'kind', {
  min: 1,
  max: 60,
  migrationId: '1700000186'
});
{
  const NOTIFICATION_KINDS = [
    'comment', 'mention', 'assigned', 'status_change', 'stage_advance', 'collaborator_invited',
    'task_assigned', 'due_soon', 'workshop_assigned', 'document_assigned', 'event_invited',
    'agreement_to_sign', 'agreement_signed', 'contact_request', 'contact_decision',
    'support_check_submitted', 'support_check_changes', 'support_check_decision', 'support_check_comment',
    'feedback_answered', 'feedback_done', 'feedback_started', 'feedback_test', 'feedback_tested',
    'screening_request', 'screening_answered',
    'talent_interest', 'talent_need_review', 'talent_need_published', 'talent_student_response'
  ];
  const col = await pb.collections.getOne('notifications');
  const kindField = (col.fields || []).find((f) => f.name === 'kind');
  if (kindField && kindField.type === 'select') {
    const current = Array.isArray(kindField.values) ? kindField.values : [];
    await patchCollection('notifications', [], {
      kind: { values: [...current, ...NOTIFICATION_KINDS.filter((k) => !current.includes(k))] }
    });
  }
}

// Migration 1700000184: delat processöverskridande tillstånd för horisontell
// skalning (§ 21.8). `rate_limits` = rate-limiterns räknare (key = HMAC/
// SHA-256 av den logiska nyckeln, aldrig e-post/IP i klartext); `app_locks` =
// distribuerade lås (unikt index på key avgör vem som håller låset).
// ALLA regler null — bara superuser (appens cachade superuser-klient).
await ensureCollection({
  id: 'rate_limits_collection',
  name: 'rate_limits',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'key', type: 'text', required: true, min: 1, max: 200 },
    { name: 'count', type: 'number', required: false, min: 0, onlyInt: true },
    { name: 'reset_at', type: 'date', required: true }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_rate_limits_key ON rate_limits (key)',
    'CREATE INDEX idx_rate_limits_reset_at ON rate_limits (reset_at)'
  ],
  listRule: null,
  viewRule: null,
  createRule: null,
  updateRule: null,
  deleteRule: null
});
await ensureCollection({
  id: 'app_locks_collection',
  name: 'app_locks',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'key', type: 'text', required: true, min: 1, max: 200 },
    { name: 'owner', type: 'text', required: true, min: 1, max: 200 },
    { name: 'expires_at', type: 'date', required: true }
  ],
  indexes: [
    'CREATE UNIQUE INDEX idx_app_locks_key ON app_locks (key)',
    'CREATE INDEX idx_app_locks_expires_at ON app_locks (expires_at)'
  ],
  listRule: null,
  viewRule: null,
  createRule: null,
  updateRule: null,
  deleteRule: null
});

{
  // ensureCollection synkar inte ändrade fältinställningar eller index på en
  // befintlig collection — tenant-kaskad (art. 17) och dedupe-index explicit.
  await patchCollection('notifications', [], { tenant: { cascadeDelete: true } });
  const wantedIndexes = [
    'CREATE INDEX idx_notifications_user_group ON notifications (user, group_key)',
    "CREATE UNIQUE INDEX idx_notifications_user_dedupe ON notifications (user, dedupe_key) WHERE dedupe_key != ''"
  ];
  const fresh = await pb.collections.getOne('notifications');
  const indexes = Array.isArray(fresh.indexes) ? [...fresh.indexes] : [];
  const missingIdx = wantedIndexes.filter((sql) => !indexes.some((i) => i.includes(sql.split(' ON ')[0].split(' ').pop())));
  if (missingIdx.length > 0) {
    await pb.collections.update('notifications', { indexes: [...indexes, ...missingIdx] });
    ok(`notifications: index tillagda (${missingIdx.length})`);
  }
}
// Migrationer 1700000161–170: stödcheckar & finansieringsprojekt (§ 46).
// funding_projects → funding_work_packages (kassa + redovisningsenhet),
// support_check_types (konfiguration) → support_check_applications (ENDA
// SANNINGEN för ett ärende) → revisions (oföränderliga signeringsbevis),
// comments (kompletteringspunkter), documents (bilagor), rules (uppföljning).
// Select-värdena MÅSTE spegla packages/shared/src/{funding,support-checks}.ts.
await ensureCollection({
  id: 'funding_projects_collection',
  name: 'funding_projects',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'title', type: 'text', required: true, min: 1, max: 200 },
    { name: 'kind', type: 'select', required: true, maxSelect: 1, values: ['vinnova', 'tillvaxtverket', 'region', 'eu', 'own', 'other'] },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['planned', 'active', 'ended', 'cancelled'] },
    { name: 'funder', type: 'text', required: false, max: 200 },
    { name: 'diarienummer', type: 'text', required: false, max: 80 },
    { name: 'description', type: 'text', required: false, max: 5000 },
    { name: 'budget_sek', type: 'number', required: false, min: 0 },
    { name: 'starts_at', type: 'date', required: false },
    { name: 'ends_at', type: 'date', required: false },
    { name: 'default_state_aid_basis', type: 'select', required: false, maxSelect: 1, values: ['de_minimis', 'art22', 'none'] },
    { name: 'default_stodgivare', type: 'text', required: false, max: 200 },
    { name: 'responsible', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_funding_projects_tenant ON funding_projects (tenant)',
    'CREATE INDEX idx_funding_projects_tenant_status ON funding_projects (tenant, status)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`
});
await ensureCollection({
  id: 'funding_work_packages_collection',
  name: 'funding_work_packages',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'project', type: 'relation', required: true, collectionId: 'funding_projects_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'code', type: 'text', required: false, max: 20 },
    { name: 'title', type: 'text', required: true, min: 1, max: 200 },
    { name: 'description', type: 'text', required: false, max: 2000 },
    { name: 'budget_sek', type: 'number', required: false, min: 0 },
    { name: 'starts_at', type: 'date', required: false },
    { name: 'ends_at', type: 'date', required: false },
    { name: 'sort_order', type: 'number', required: false, onlyInt: true },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_funding_work_packages_tenant ON funding_work_packages (tenant)',
    'CREATE INDEX idx_funding_work_packages_project ON funding_work_packages (project)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`
});
await ensureCollection({
  id: 'support_check_types_collection',
  name: 'support_check_types',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'title', type: 'text', required: true, min: 1, max: 200 },
    { name: 'kind', type: 'select', required: true, maxSelect: 1, values: ['excellence', 'travel', 'internationalization', 'ai_tools', 'other'] },
    { name: 'description', type: 'text', required: false, max: 5000 },
    { name: 'active', type: 'bool', required: false },
    { name: 'max_amount_sek', type: 'number', required: false, min: 0 },
    { name: 'funding_project', type: 'relation', required: false, collectionId: 'funding_projects_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'default_work_package', type: 'relation', required: false, collectionId: 'funding_work_packages_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'default_state_aid_basis', type: 'select', required: false, maxSelect: 1, values: ['de_minimis', 'art22', 'none'] },
    { name: 'requires_workshop', type: 'relation', required: false, collectionId: 'workshops_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'min_irl_level', type: 'number', required: false, onlyInt: true, min: 0, max: 9 },
    { name: 'requires_final_report', type: 'bool', required: false },
    { name: 'report_due_days', type: 'number', required: false, onlyInt: true, min: 0, max: 365 },
    { name: 'changes_due_days', type: 'number', required: false, onlyInt: true, min: 1, max: 180 },
    { name: 'is_excellence_activity', type: 'bool', required: false },
    { name: 'criteria', type: 'json', required: false, maxSize: 20000 },
    { name: 'opens_at', type: 'date', required: false },
    { name: 'closes_at', type: 'date', required: false },
    { name: 'sort_order', type: 'number', required: false, onlyInt: true },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_support_check_types_tenant ON support_check_types (tenant)',
    'CREATE INDEX idx_support_check_types_tenant_active ON support_check_types (tenant, active)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`
});
const SC_USER_REL = (name) => ({ name, type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 });
// Fältlåsta regler (spegel av migration 1700000163): ledningsfält,
// identitetsfält, granskningsfält och innehållsfält låses per roll via
// `@request.body.<fält>:isset`; medlemmens statusbyten är kopplade till
// nuvarande status.
const SC_LEAD_ONLY_FIELDS = ['funding_project', 'funding_work_package', 'state_aid_basis', 'funding_note', 'funding_set_by', 'funding_set_at', 'approved_amount_sek', 'decision_note', 'decided_by', 'decided_at', 'paid_at', 'paid_amount_sek', 'paid_note', 'de_minimis_stod', 'capital_round'];
const SC_IDENTITY_FIELDS = ['tenant', 'startup', 'check_type', 'created_by'];
const SC_REVIEW_FIELDS = ['changes_request_note', 'changes_requested_by', 'coach_statement', 'coach_statement_by', 'coach_statement_at', 'controller_statement', 'controller_statement_by', 'controller_statement_at', 'assessment_scores', 'assessment_score', 'assessed_by', 'assessed_at', 'is_excellence_activity', 'report_due_at'];
const SC_CONTENT_FIELDS = ['title', 'activities', 'requested_amount_sek', 'activity_end_date', 'applicant_note'];
const SC_SUBMIT_FIELDS = ['revision', 'submitted_at', 'submitted_by'];
const scUnset = (fields) => `(${fields.map((f) => `@request.body.${f}:isset = false`).join(' && ')})`;
const scStatusIn = (values) => `(@request.body.status:isset = false || ${values.map((v) => `@request.body.status = "${v}"`).join(' || ')})`;
const SC_LEAD_FIELDS_UNSET = scUnset(SC_LEAD_ONLY_FIELDS);
const SC_IDENTITY_UNSET = scUnset(SC_IDENTITY_FIELDS);
const SC_REVIEW_FIELDS_UNSET = scUnset(SC_REVIEW_FIELDS);
const SC_STAFF_UPDATE = `(${STAFF_EACH} && ${SC_LEAD_FIELDS_UNSET} && ${SC_IDENTITY_UNSET} && ${scStatusIn(['draft', 'submitted', 'changes_requested', 'under_review', 'closed', 'withdrawn'])})`;
const SC_MEMBER_EDIT = `(@request.body.status:isset = false && ${scUnset([...SC_SUBMIT_FIELDS, 'closed_at', 'final_report_received_at'])})`;
const SC_MEMBER_SUBMIT = `(@request.body.status = "submitted" && ${scUnset(['closed_at', 'final_report_received_at'])})`;
const SC_MEMBER_WITHDRAW = `(@request.body.status = "withdrawn" && ${scUnset([...SC_CONTENT_FIELDS, ...SC_SUBMIT_FIELDS, 'final_report_received_at'])})`;
const SC_MEMBER_REPORT = `(@request.body.status:isset = false && ${scUnset([...SC_CONTENT_FIELDS, ...SC_SUBMIT_FIELDS, 'closed_at'])})`;
const SC_MEMBER_UPDATE =
  `(${MEMBER_OF_STARTUP_REL} && ${SC_LEAD_FIELDS_UNSET} && ${SC_IDENTITY_UNSET} && ${SC_REVIEW_FIELDS_UNSET} && (` +
  `((status = "draft" || status = "changes_requested") && (${SC_MEMBER_EDIT} || ${SC_MEMBER_SUBMIT} || ${SC_MEMBER_WITHDRAW})) || ` +
  `((status = "submitted" || status = "under_review") && ${SC_MEMBER_WITHDRAW}) || ` +
  `(status = "paid" && ${SC_MEMBER_REPORT})))`;
const SC_APPLICATION_CREATE =
  `${ANY_AUTH} && @request.auth.tenant != "" && @request.body.created_by = @request.auth.id && ` +
  `(@request.body.status:isset = false || @request.body.status = "draft") && ${SC_LEAD_FIELDS_UNSET} && ${SC_REVIEW_FIELDS_UNSET}`;
const SC_REVISION_CREATE = `${ANY_AUTH} && @request.auth.tenant != "" && @request.body.signer = @request.auth.id`;
const SC_COMMENT_CREATE = `${ANY_AUTH} && @request.auth.tenant != "" && @request.body.author = @request.auth.id`;
const SC_DOCUMENT_CREATE = `${ANY_AUTH} && @request.auth.tenant != "" && @request.body.uploaded_by = @request.auth.id`;
await ensureCollection({
  id: 'support_check_applications_collection',
  name: 'support_check_applications',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'check_type', type: 'relation', required: false, collectionId: 'support_check_types_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'title', type: 'text', required: false, max: 200 },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['draft', 'submitted', 'changes_requested', 'under_review', 'approved', 'rejected', 'paid', 'closed', 'withdrawn'] },
    { name: 'activities', type: 'json', required: false, maxSize: 60000 },
    { name: 'requested_amount_sek', type: 'number', required: false, min: 0 },
    { name: 'approved_amount_sek', type: 'number', required: false, min: 0 },
    { name: 'activity_end_date', type: 'date', required: false },
    { name: 'applicant_note', type: 'text', required: false, max: 5000 },
    { name: 'revision', type: 'number', required: false, onlyInt: true, min: 0 },
    { name: 'submitted_at', type: 'date', required: false },
    SC_USER_REL('submitted_by'),
    { name: 'changes_requested_at', type: 'date', required: false },
    { name: 'changes_due_at', type: 'date', required: false },
    { name: 'changes_request_note', type: 'text', required: false, max: 4000 },
    SC_USER_REL('changes_requested_by'),
    { name: 'coach_statement', type: 'text', required: false, max: 8000 },
    SC_USER_REL('coach_statement_by'),
    { name: 'coach_statement_at', type: 'date', required: false },
    { name: 'controller_statement', type: 'text', required: false, max: 8000 },
    SC_USER_REL('controller_statement_by'),
    { name: 'controller_statement_at', type: 'date', required: false },
    { name: 'assessment_scores', type: 'json', required: false, maxSize: 20000 },
    { name: 'assessment_score', type: 'number', required: false, min: 0, max: 5 },
    SC_USER_REL('assessed_by'),
    { name: 'assessed_at', type: 'date', required: false },
    { name: 'funding_project', type: 'relation', required: false, collectionId: 'funding_projects_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'funding_work_package', type: 'relation', required: false, collectionId: 'funding_work_packages_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'state_aid_basis', type: 'select', required: false, maxSelect: 1, values: ['de_minimis', 'art22', 'none'] },
    { name: 'funding_note', type: 'text', required: false, max: 2000 },
    SC_USER_REL('funding_set_by'),
    { name: 'funding_set_at', type: 'date', required: false },
    { name: 'decision_note', type: 'text', required: false, max: 4000 },
    SC_USER_REL('decided_by'),
    { name: 'decided_at', type: 'date', required: false },
    { name: 'paid_at', type: 'date', required: false },
    { name: 'paid_amount_sek', type: 'number', required: false, min: 0 },
    { name: 'paid_note', type: 'text', required: false, max: 1000 },
    { name: 'final_report_received_at', type: 'date', required: false },
    { name: 'report_due_at', type: 'date', required: false },
    { name: 'closed_at', type: 'date', required: false },
    { name: 'de_minimis_stod', type: 'relation', required: false, collectionId: 'de_minimis_stod_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'capital_round', type: 'relation', required: false, collectionId: 'capital_rounds_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'is_excellence_activity', type: 'bool', required: false },
    SC_USER_REL('created_by')
  ],
  indexes: [
    'CREATE INDEX idx_support_check_applications_tenant ON support_check_applications (tenant)',
    'CREATE INDEX idx_support_check_applications_startup ON support_check_applications (startup)',
    'CREATE INDEX idx_support_check_applications_type ON support_check_applications (check_type)',
    'CREATE INDEX idx_support_check_applications_tenant_status ON support_check_applications (tenant, status)',
    'CREATE INDEX idx_support_check_applications_project ON support_check_applications (funding_project)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_EACH} || ${MEMBER_OF_STARTUP_REL})`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_EACH} || ${MEMBER_OF_STARTUP_REL})`,
  createRule: SC_APPLICATION_CREATE,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_LEAD_EACH} || ${SC_STAFF_UPDATE} || ${SC_MEMBER_UPDATE})`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`
});
await ensureCollection({
  id: 'support_check_revisions_collection',
  name: 'support_check_revisions',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'application', type: 'relation', required: true, collectionId: 'support_check_applications_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'revision', type: 'number', required: true, onlyInt: true, min: 1 },
    { name: 'snapshot', type: 'json', required: true, maxSize: 80000 },
    { name: 'document_hash', type: 'text', required: true, min: 64, max: 64 },
    { name: 'signer', type: 'relation', required: true, collectionId: usersId, cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'signer_name', type: 'text', required: true, min: 1, max: 200 },
    { name: 'signer_email', type: 'text', required: false, max: 200 },
    { name: 'signed_at', type: 'date', required: true },
    { name: 'ip_hash', type: 'text', required: false, max: 64 },
    { name: 'user_agent', type: 'text', required: false, max: 300 },
    { name: 'intent_text', type: 'text', required: true, max: 1000 },
    { name: 'method', type: 'select', required: true, maxSelect: 1, values: ['aes', 'bankid'] }
  ],
  indexes: [
    'CREATE INDEX idx_support_check_revisions_tenant ON support_check_revisions (tenant)',
    'CREATE INDEX idx_support_check_revisions_startup ON support_check_revisions (startup)',
    'CREATE UNIQUE INDEX idx_support_check_revisions_unique ON support_check_revisions (application, revision)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_EACH} || ${MEMBER_OF_STARTUP_REL})`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_EACH} || ${MEMBER_OF_STARTUP_REL})`,
  createRule: SC_REVISION_CREATE,
  updateRule: null,
  deleteRule: null
});
await ensureCollection({
  id: 'support_check_comments_collection',
  name: 'support_check_comments',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'application', type: 'relation', required: true, collectionId: 'support_check_applications_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'author', type: 'relation', required: true, collectionId: usersId, cascadeDelete: false, minSelect: 1, maxSelect: 1 },
    { name: 'section', type: 'select', required: true, maxSelect: 1, values: ['general', 'activities', 'budget', 'participants', 'attachments', 'funding'] },
    { name: 'body', type: 'text', required: true, min: 1, max: 4000 },
    { name: 'visible_to_applicant', type: 'bool', required: false },
    { name: 'revision', type: 'number', required: false, onlyInt: true, min: 0 },
    { name: 'resolved_at', type: 'date', required: false },
    { name: 'resolved_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_support_check_comments_tenant ON support_check_comments (tenant)',
    'CREATE INDEX idx_support_check_comments_application ON support_check_comments (application)',
    'CREATE INDEX idx_support_check_comments_startup ON support_check_comments (startup)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_EACH} || (${MEMBER_OF_STARTUP_REL} && visible_to_applicant = true))`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_EACH} || (${MEMBER_OF_STARTUP_REL} && visible_to_applicant = true))`,
  createRule: SC_COMMENT_CREATE,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (@request.auth.id = author || ${STAFF_EACH})`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`
});
await ensureCollection({
  id: 'support_check_documents_collection',
  name: 'support_check_documents',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'application', type: 'relation', required: true, collectionId: 'support_check_applications_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'startup', type: 'relation', required: true, collectionId: 'startups_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'title', type: 'text', required: false, max: 200 },
    { name: 'kind', type: 'select', required: true, maxSelect: 1, values: ['attachment', 'final_report', 'receipt', 'signed_application', 'other'] },
    {
      name: 'file',
      type: 'file',
      required: true,
      protected: true,
      maxSelect: 1,
      maxSize: 26214400,
      mimeTypes: [
        'application/pdf',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'text/plain',
        'text/markdown',
        'image/png',
        'image/jpeg'
      ],
      thumbs: []
    },
    { name: 'filename', type: 'text', required: false, max: 300 },
    { name: 'mime', type: 'text', required: false, max: 150 },
    { name: 'size_bytes', type: 'number', required: false },
    { name: 'revision', type: 'number', required: false, onlyInt: true, min: 0 },
    { name: 'uploaded_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_support_check_documents_tenant ON support_check_documents (tenant)',
    'CREATE INDEX idx_support_check_documents_application ON support_check_documents (application)',
    'CREATE INDEX idx_support_check_documents_startup ON support_check_documents (startup)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_EACH} || ${MEMBER_OF_STARTUP_REL})`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_OR_OBSERVER_EACH} || ${MEMBER_OF_STARTUP_REL})`,
  createRule: SC_DOCUMENT_CREATE,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && (${STAFF_EACH} || @request.auth.id = uploaded_by)`
});
await ensureCollection({
  id: 'support_check_rules_collection',
  name: 'support_check_rules',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'name', type: 'text', required: true, min: 1, max: 120 },
    { name: 'check_type', type: 'relation', required: false, collectionId: 'support_check_types_collection', cascadeDelete: true, minSelect: 0, maxSelect: 1 },
    { name: 'anchor', type: 'select', required: true, maxSelect: 1, values: ['submitted_at', 'changes_requested_at', 'decided_at', 'paid_at', 'activity_end'] },
    { name: 'offset_days', type: 'number', required: false, onlyInt: true, min: -730, max: 730 },
    { name: 'repeat', type: 'select', required: true, maxSelect: 1, values: ['once', 'monthly', 'quarterly'] },
    { name: 'condition', type: 'select', required: true, maxSelect: 1, values: ['always', 'awaiting_review', 'awaiting_controller', 'awaiting_decision', 'changes_pending', 'not_paid', 'report_missing'] },
    { name: 'applies_to', type: 'select', required: true, maxSelect: 1, values: ['all', 'excellence'] },
    { name: 'task_title', type: 'text', required: true, min: 1, max: 300 },
    { name: 'task_kind', type: 'select', required: true, maxSelect: 1, values: ['followup', 'meeting', 'admin', 'email', 'call', 'prep', 'other'] },
    { name: 'active', type: 'bool', required: false },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_support_check_rules_tenant ON support_check_rules (tenant)',
    'CREATE INDEX idx_support_check_rules_type ON support_check_rules (check_type)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != ""`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`
});
// Migration 1700000243 (§ 73): eventchecklistans regler — tredje adaptern till
// uppföljningsmotorn. Själva korten är `tasks` med link_kind = 'event' (fanns
// redan i enumet) och rule_key-prefix `ev:`.
await ensureCollection({
  id: 'event_rules_collection',
  name: 'event_rules',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'name', type: 'text', required: true, min: 1, max: 120 },
    { name: 'event_type', type: 'select', required: false, maxSelect: 1, values: ['pitch', 'conference', 'matching', 'hack', 'mingle', 'workshop', 'other'] },
    { name: 'anchor', type: 'select', required: true, maxSelect: 1, values: ['event_start', 'event_end', 'invite_sent'] },
    { name: 'offset_days', type: 'number', required: false, onlyInt: true, min: -730, max: 730 },
    { name: 'repeat', type: 'select', required: true, maxSelect: 1, values: ['once', 'monthly', 'quarterly'] },
    { name: 'condition', type: 'select', required: true, maxSelect: 1, values: ['always', 'save_the_date_not_sent', 'invite_not_sent', 'reminder_not_sent', 'no_evaluation', 'thank_you_not_sent', 'not_completed'] },
    { name: 'action', type: 'select', required: true, maxSelect: 1, values: ['none', 'save_the_date', 'invite', 'reminder', 'confirmed_reminder', 'program', 'evaluation', 'checkin', 'thank_you', 'post', 'outcome'] },
    { name: 'task_title', type: 'text', required: true, min: 1, max: 300 },
    { name: 'task_kind', type: 'select', required: true, maxSelect: 1, values: ['followup', 'meeting', 'admin', 'email', 'call', 'prep', 'other'] },
    { name: 'active', type: 'bool', required: false },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: ['CREATE INDEX idx_event_rules_tenant ON event_rules (tenant)'],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  createRule: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`
});
// Migration 1700000168: tasks.link_kind += 'support_check' + relation (union
// över hela values-listan, patchCollection ERSÄTTER values).
await patchCollection(
  'tasks',
  [
    { name: 'support_check_application', type: 'relation', required: false, collectionId: 'support_check_applications_collection', cascadeDelete: true, minSelect: 0, maxSelect: 1 }
  ],
  { link_kind: { values: ['none', 'startup', 'contact', 'event', 'mission', 'procurement', 'support_check'], maxSelect: 1 } }
);
// Migration 1700000169: activities.kind += support_check; notifications.kind += support_check_*.
await patchActivitiesKindValues(['support_check']);
// notifications.kind är TEXT sedan migration 1700000186 — se notis-blocket ovan.
// Migration 1700000170: bakåtlänk från kapitalrad/de minimis-post till ansökan.
for (const name of ['capital_rounds', 'de_minimis_stod']) {
  await patchCollection(name, [
    { name: 'support_check_application', type: 'relation', required: false, collectionId: 'support_check_applications_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ]);
}

// Migration 1700000160: goal_indicators.source += 'survey' (§ 43) — inline-
// defen ovan bär redan fälten, men ensureCollection synkar inte select-värden
// på en befintlig collection. Hela listan (patchCollection ERSÄTTER values).
await patchCollection('goal_indicators', [], { source: { values: ['computed', 'manual', 'survey', 'activities'] } });
// Migration 1700000196: mål som drivs av aktiviteter (§ 53.4) — måttet på
// indikatorn + koppling/plan/utfall på årshjulsposter och event.
await patchCollection('goal_indicators', [
  { name: 'activity_measure', type: 'select', required: false, maxSelect: 1, values: ['completed', 'completed_on_plan', 'participants', 'eval_score', 'eval_nps'] }
]);
{
  const goalIndicatorsCol = await pb.collections.getOne('goal_indicators');
  for (const name of ['annual_wheel_items', 'incubator_events']) {
    await patchCollection(name, [
      { name: 'goal_indicators', type: 'relation', required: false, collectionId: goalIndicatorsCol.id, cascadeDelete: false, minSelect: 0, maxSelect: 20 },
      { name: 'planned_participants', type: 'number', required: false, onlyInt: true, min: 0, max: 100000 },
      { name: 'completed_at', type: 'date', required: false },
      { name: 'outcome_verdict', type: 'select', required: false, maxSelect: 1, values: ['on_plan', 'below_plan', 'cancelled'] }
    ]);
  }
}
// Migration 1700000212 (§ 29.8): team → aktiviteter — årshjulsposter och event
// teamet arbetar med (målen härleds ur aktiviteterna, § 53.4). Mål-
// kollektionernas id slås upp på NAMN (§ 30.4 p. 1) — ligger därför här,
// efter att annual_wheel_items och incubator_events skapats ovan.
{
  const wheelCol = await pb.collections.getOne('annual_wheel_items');
  const eventsCol = await pb.collections.getOne('incubator_events');
  await patchCollection('missions', [
    { name: 'wheel_items', type: 'relation', required: false, collectionId: wheelCol.id, cascadeDelete: false, minSelect: 0, maxSelect: 50 },
    { name: 'events', type: 'relation', required: false, collectionId: eventsCol.id, cascadeDelete: false, minSelect: 0, maxSelect: 50 }
  ]);
}
// Migration 1700000161: goals.kind (övergripande/personligt) + owner_user —
// ensureCollection lägger bara till fält på en NY collection.
await patchCollection('goals', [
  { name: 'kind', type: 'select', required: false, maxSelect: 1, values: ['overall', 'personal'] },
  { name: 'owner_user', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
]);
// Migration 1700000198: OKR-struktur — nivå, överliggande mål (self-relation,
// id slås upp på namnet), ansvarig, delteam; focus_area += 'projekt',
// status += 'risk', målvärde i text. patchCollection ERSÄTTER values → hela listorna.
{
  const goalsCol = await pb.collections.getOne('goals');
  await patchCollection(
    'goals',
    [
      { name: 'level', type: 'select', required: false, maxSelect: 1, values: ['organisation', 'team', 'project', 'project_indicator', 'personal'] },
      { name: 'parent_goal', type: 'relation', required: false, collectionId: goalsCol.id, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
      { name: 'responsible', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
      { name: 'subteam', type: 'text', required: false, max: 80 }
    ],
    { focus_area: { values: ['partner_finansiering', 'inflode_varumarke', 'kundvarde_kvalitet', 'organisation_digitalisering', 'tematisk_accelerator', 'projekt'] } }
  );
  await patchCollection('goal_indicators', [{ name: 'target_text', type: 'text', required: false, max: 200 }]);
  await patchCollection('goal_status_entries', [], { status: { values: ['on_track', 'risk', 'delayed', 'not_started', 'done'] } });
}
// Migration 1700000152: tasks.link_kind += 'procurement' + relationer +
// rule_key (idempotensnyckel för regelgenererade uppföljningar). Union över
// hela values-listan (patchCollection ERSÄTTER values) — därför bär listan
// även 'support_check' (1700000168), som patchas OVAN och annars skulle
// skrivas bort här.
await patchCollection(
  'tasks',
  [
    { name: 'procurement', type: 'relation', required: false, collectionId: 'procurements_collection', cascadeDelete: true, minSelect: 0, maxSelect: 1 },
    { name: 'procurement_calloff', type: 'relation', required: false, collectionId: 'procurement_calloffs_collection', cascadeDelete: true, minSelect: 0, maxSelect: 1 },
    { name: 'rule_key', type: 'text', required: false, max: 120 }
  ],
  { link_kind: { values: ['none', 'startup', 'contact', 'event', 'mission', 'procurement', 'support_check'], maxSelect: 1 } }
);

// Backfill: en tidigare körning hann skapa chat_threads/deep_jobs UTAN
// created/updated (REST API:t auto-lägger dem inte). ensureCollection
// synkar bara regler på en befintlig collection, så lägg till de saknade
// autodate-fälten explicit. Idempotent (hoppar över om de redan finns).
await patchCollection('chat_threads', AUTODATE_FIELDS);
await patchCollection('deep_jobs', AUTODATE_FIELDS);
await patchCollection('user_files', AUTODATE_FIELDS);
// Migration 1700000125: RAG-kollektionerna skapades utan created/updated —
// /kunskapsbas-listan sorterar på -created och nyckelords-fallbacken på
// -updated, så utan fälten 400:ar PB och listan/sökningen blir tyst tom.
await patchCollection('org_knowledge', AUTODATE_FIELDS);
await patchCollection('org_knowledge_chunks', AUTODATE_FIELDS);
await patchCollection('user_file_chunks', AUTODATE_FIELDS);
// Årshjul (§ 30): säkerställ autodate även om en tidigare körning skapade
// collectionen innan fälten lades till (idempotent).
await patchCollection('annual_wheel_items', AUTODATE_FIELDS);

// Migration 1700000128: generellt autodate-svep — PB v0.23 auto-lägger inte
// created/updated, och flera äldre kollektioner (tool_runs, ai_usage_events
// m.fl.) skapades utan dem → HTTP 400 på varje created-filter/-sortering
// (/insights, /admin/ai-miljo, månadsbudget-spärren). Sveper ALLA
// bas-kollektioner så bootstrap-vägen aldrig återinför buggen.
{
  const allForAutodate = await pb.collections.getFullList();
  for (const c of allForAutodate) {
    if (c.system || c.type !== 'base' || c.name.startsWith('_')) continue;
    const fieldNames = new Set((c.fields || []).map((f) => f.name));
    if (!fieldNames.has('created') || !fieldNames.has('updated')) {
      await patchCollection(c.name, AUTODATE_FIELDS);
    }
  }
}

// Migration 1700000122/1700000130: org_knowledge.file accepterar även Word/
// PowerPoint (OOXML-text, § 26.5) och bilder (PNG/JPG/WebP — text via Pixtral-
// bildigenkänning, § 26 / § 28). ensureCollection uppdaterar inte befintliga
// fält-options — patcha mime-whitelisten explicit.
await patchCollection('org_knowledge', [], {
  file: {
    mimeTypes: [
      'application/pdf',
      'text/plain',
      'text/markdown',
      'text/csv',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'image/png',
      'image/jpeg',
      'image/webp'
    ]
  }
});

// Migration 1700000087/1700000088: cover-image `image` field på workshops +
// workshop_areas. ensureCollection ovan lägger till fältet på NYA installs;
// patchCollection lägger till det på BEFINTLIGA collections (idempotent på
// fältnamn). Utan detta sväljer PB den uppladdade bilden tyst och
// area/workshop-omslag kan aldrig sparas via API-bootstrap-vägen.
await patchCollection('workshops', [{ ...EDUCATION_IMAGE_FIELD }]);
await patchCollection('workshop_areas', [{ ...EDUCATION_IMAGE_FIELD }]);

// Migration 1700000116: education_documents.area (valfri koppling till ett
// område). patchCollection lägger till fältet på BEFINTLIGA installs.
await patchCollection('education_documents', [
  { name: 'area', type: 'relation', required: false, collectionId: 'workshop_areas_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 }
]);

// Migration 1700000129: bolagskanban (fliken "Aktiviteter" på bolagskortet) —
// tasks.status += backlog/review (6 kolumner) + tasks.assignees (Movexum-
// kollegor på kortet). Inline-defen ovan täcker NYA installs; patchen täcker
// BEFINTLIGA (idempotent på fältnamn/values).
await patchCollection('tasks', [
  { name: 'assignees', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 20 }
], {
  status: { values: ['open', 'in_progress', 'blocked', 'done', 'cancelled', 'backlog', 'review'], maxSelect: 1 }
});

// Migration 1700000139 (§ 30): årshjulets `track` (obligatoriskt spår) ersätts
// av valfria `tags` (flera) + valfri `responsible`. Inline-defen ovan täcker
// NYA installs; patchen täcker BEFINTLIGA — utan `required: false` på track
// skulle en bootstrappad instans avvisa nya aktiviteter (400) eftersom appen
// inte längre skriver fältet. Idempotent.
// Migration 1700000141 utökar taggarna med marknadskanaler och lägger till
// periodfälten (end_month/end_day) för kampanjer som löper över tid.
const ANNUAL_WHEEL_TAG_VALUES = [
  'kampanjer', 'verksamhetsrapporter', 'projekt', 'team', 'ledningsgrupp', 'projektstyrgrupper', 'ovrigt',
  'linkedin', 'nyhetsbrev', 'event', 'pr', 'webinar', 'annonsering'
];
await patchCollection('annual_wheel_items', [
  { name: 'tags', type: 'select', required: false, maxSelect: ANNUAL_WHEEL_TAG_VALUES.length, values: ANNUAL_WHEEL_TAG_VALUES },
  { name: 'responsible', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
  { name: 'end_month', type: 'number', required: false, onlyInt: true, min: 1, max: 12 },
  { name: 'end_day', type: 'number', required: false, onlyInt: true, min: 1, max: 31 }
], {
  track: { required: false },
  tags: { values: ANNUAL_WHEEL_TAG_VALUES, maxSelect: ANNUAL_WHEEL_TAG_VALUES.length }
});

// Migration 1700000197: inbjudningar (§ 53.5) — inbjudans steg, hashad
// svarstoken och tidsstämplar på event_signups (+ kontaktrelationen från
// 1700000073, som saknades här) och avregistrering på contacts.
// patchCollection ERSÄTTER select-värdena — hela listan.
{
  const contactsCol = await pb.collections.getOne('contacts');
  await patchCollection('event_signups', [
    { name: 'contact', type: 'relation', required: false, collectionId: contactsCol.id, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'rsvp_token_hash', type: 'text', required: false, max: 64 },
    { name: 'invited_at', type: 'date', required: false },
    { name: 'invite_sent_at', type: 'date', required: false },
    { name: 'responded_at', type: 'date', required: false }
  ], {
    stage: { values: ['invited', 'declined', 'signup', 'attended', 'meeting', 'application', 'admitted'] }
  });
  await patchCollection('contacts', [
    { name: 'invite_opt_out', type: 'bool', required: false },
    { name: 'invite_opt_out_at', type: 'date', required: false }
  ]);
}

// Migration 1700000198: när mottagaren öppnade sin svarslänk (§ 53.5).
await patchCollection('event_signups', [{ name: 'invite_opened_at', type: 'date', required: false }]);

// Migration 1700000203: e-postkampanjer (§ 55) — kampanjer, mottagarrader,
// spärrlista och webhook-händelser + fält på contacts/event_signups/
// incubator_events. list/view staff/observer; kampanjer och spärrar pinnar
// tenant + skapare vid create (§ 21.8); mottagarrader och händelser skrivs
// bara av servern (createRule null). Select-värdena MÅSTE spegla
// packages/shared/src/email-campaigns.ts.
// Kopplad utvärdering (§ 47): relationen pekar på `surveys` (skapad ovan i detta skript).
const surveysColId = (await pb.collections.getOne('surveys')).id;
await ensureCollection({
  id: 'email_campaigns_collection',
  name: 'email_campaigns',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'title', type: 'text', required: true, min: 1, max: 120 },
    { name: 'subject', type: 'text', required: false, max: 150 },
    { name: 'preheader', type: 'text', required: false, max: 200 },
    { name: 'category', type: 'select', required: true, maxSelect: 1, values: ['events', 'newsletter', 'program', 'other'] },
    { name: 'consent_mode', type: 'select', required: true, maxSelect: 1, values: ['legitimate_interest', 'consent_only'] },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['draft', 'scheduled', 'sending', 'sent', 'cancelled'] },
    { name: 'template_key', type: 'text', required: false, max: 40 },
    { name: 'blocks', type: 'json', required: false, maxSize: 400000 },
    { name: 'design', type: 'json', required: false, maxSize: 2000 },
    { name: 'audience', type: 'json', required: false, maxSize: 600000 },
    { name: 'sender_name', type: 'text', required: false, max: 80 },
    { name: 'sender_user', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'event', type: 'relation', required: false, collectionId: 'incubator_events_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'survey', type: 'relation', required: false, collectionId: surveysColId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'send_at', type: 'date', required: false },
    { name: 'sent_at', type: 'date', required: false },
    { name: 'send_base_url', type: 'text', required: false, max: 300 },
    { name: 'recipients_count', type: 'number', required: false, min: 0, onlyInt: true },
    { name: 'sent_count', type: 'number', required: false, min: 0, onlyInt: true },
    { name: 'failed_count', type: 'number', required: false, min: 0, onlyInt: true },
    { name: 'suppressed_count', type: 'number', required: false, min: 0, onlyInt: true },
    { name: 'bounced_count', type: 'number', required: false, min: 0, onlyInt: true },
    { name: 'complained_count', type: 'number', required: false, min: 0, onlyInt: true },
    { name: 'unsubscribed_count', type: 'number', required: false, min: 0, onlyInt: true },
    { name: 'clicked_count', type: 'number', required: false, min: 0, onlyInt: true },
    { name: 'link_clicks', type: 'json', required: false, maxSize: 60000 },
    { name: 'is_template', type: 'bool', required: false },
    { name: 'last_test_at', type: 'date', required: false },
    { name: 'last_error', type: 'text', required: false, max: 300 },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_email_campaigns_tenant ON email_campaigns (tenant)',
    'CREATE INDEX idx_email_campaigns_tenant_status ON email_campaigns (tenant, status)',
    'CREATE INDEX idx_email_campaigns_send_at ON email_campaigns (send_at)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  createRule: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`
});
// Migration 1700000244 (§ 74): nyhetsbrevsinkorgen — tips och valda poster
// till nästa nummer. `campaign` pekar på numret (email_campaigns ovan).
// Select-värdena MÅSTE spegla CONTENT_ITEM_* i packages/shared/src/content-items.ts.
await ensureCollection({
  id: 'content_items_collection',
  name: 'content_items',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'kind', type: 'select', required: true, maxSelect: 1, values: ['tips', 'watch', 'event', 'bolagsnytt', 'manual'] },
    { name: 'source', type: 'select', required: true, maxSelect: 1, values: ['staff', 'startup', 'public', 'platform'] },
    { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['new', 'picked', 'used', 'dismissed'] },
    { name: 'title', type: 'text', required: true, min: 1, max: 160 },
    { name: 'text', type: 'text', required: false, max: 3000 },
    { name: 'url', type: 'url', required: false },
    { name: 'source_ref', type: 'text', required: false, max: 120 },
    { name: 'startup', type: 'relation', required: false, collectionId: 'startups_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'submitted_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'submitter_name', type: 'text', required: false, max: 120 },
    { name: 'submitter_email', type: 'email', required: false },
    { name: 'campaign', type: 'relation', required: false, collectionId: 'email_campaigns_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'picked_at', type: 'date', required: false },
    { name: 'used_at', type: 'date', required: false },
    { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ],
  indexes: [
    'CREATE INDEX idx_content_items_tenant_status ON content_items (tenant, status)',
    'CREATE INDEX idx_content_items_campaign ON content_items (campaign)'
  ],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  createRule: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`
});
{
  const campaignsCol = await pb.collections.getOne('email_campaigns');
  const contactsCol = await pb.collections.getOne('contacts');
  const signupsCol = await pb.collections.getOne('event_signups');
  await ensureCollection({
    id: 'email_campaign_recipients_collection',
    name: 'email_campaign_recipients',
    type: 'base',
    fields: [
      { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
      { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
      { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
      { name: 'campaign', type: 'relation', required: true, collectionId: campaignsCol.id, cascadeDelete: true, minSelect: 1, maxSelect: 1 },
      { name: 'contact', type: 'relation', required: false, collectionId: contactsCol.id, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
      { name: 'user', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
      { name: 'startup', type: 'relation', required: false, collectionId: 'startups_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
      { name: 'signup', type: 'relation', required: false, collectionId: signupsCol.id, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
      { name: 'name', type: 'text', required: false, max: 200 },
      { name: 'organization', type: 'text', required: false, max: 200 },
      { name: 'email_hash', type: 'text', required: false, max: 64 },
      { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['pending', 'sent', 'failed', 'bounced', 'complained', 'unsubscribed', 'suppressed'] },
      { name: 'sent_at', type: 'date', required: false },
      { name: 'provider_message_id', type: 'text', required: false, max: 100 },
      { name: 'click_count', type: 'number', required: false, min: 0, onlyInt: true },
      { name: 'first_clicked_at', type: 'date', required: false },
      { name: 'fail_reason', type: 'text', required: false, max: 300 },
      // Leveransstatus från Resend (§ 55.4, migration 1700000205).
      { name: 'delivery_status', type: 'text', required: false, max: 40 },
      { name: 'delivery_checked_at', type: 'date', required: false }
    ],
    indexes: [
      'CREATE INDEX idx_email_recipients_campaign ON email_campaign_recipients (campaign)',
      'CREATE INDEX idx_email_recipients_tenant_hash ON email_campaign_recipients (tenant, email_hash)',
      'CREATE INDEX idx_email_recipients_message ON email_campaign_recipients (provider_message_id)'
    ],
    listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
    viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
    createRule: null,
    updateRule: null,
    deleteRule: null
  });
  await ensureCollection({
    id: 'email_suppressions_collection',
    name: 'email_suppressions',
    type: 'base',
    fields: [
      { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
      { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
      { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
      { name: 'email_hash', type: 'text', required: true, min: 64, max: 64 },
      { name: 'email_masked', type: 'text', required: false, max: 254 },
      { name: 'reason', type: 'select', required: true, maxSelect: 1, values: ['bounce', 'complaint', 'unsubscribe', 'import', 'manual'] },
      { name: 'source', type: 'text', required: false, max: 60 },
      { name: 'note', type: 'text', required: false, max: 200 },
      { name: 'created_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
    ],
    indexes: [
      'CREATE UNIQUE INDEX idx_email_suppressions_tenant_hash ON email_suppressions (tenant, email_hash)',
      'CREATE INDEX idx_email_suppressions_tenant_reason ON email_suppressions (tenant, reason)'
    ],
    listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
    viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
    createRule: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
    updateRule: null,
    deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_LEAD_EACH}`
  });
  const recipientsCol = await pb.collections.getOne('email_campaign_recipients');
  // Befintlig installation (migration 1700000205): leveransstatus per mottagare.
  await patchCollection('email_campaign_recipients', [
    { name: 'delivery_status', type: 'text', required: false, max: 40 },
    { name: 'delivery_checked_at', type: 'date', required: false }
  ]);
  await ensureCollection({
    id: 'email_events_collection',
    name: 'email_events',
    type: 'base',
    fields: [
      { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
      { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
      { name: 'tenant', type: 'relation', required: false, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 0, maxSelect: 1 },
      { name: 'type', type: 'select', required: true, maxSelect: 1, values: ['delivered', 'bounced', 'complained', 'delivery_delayed', 'opened', 'clicked', 'unsubscribed'] },
      { name: 'campaign', type: 'relation', required: false, collectionId: campaignsCol.id, cascadeDelete: true, minSelect: 0, maxSelect: 1 },
      { name: 'recipient', type: 'relation', required: false, collectionId: recipientsCol.id, cascadeDelete: true, minSelect: 0, maxSelect: 1 },
      { name: 'provider_message_id', type: 'text', required: false, max: 100 },
      { name: 'detail', type: 'text', required: false, max: 200 },
      { name: 'at', type: 'date', required: false }
    ],
    indexes: [
      'CREATE INDEX idx_email_events_tenant_created ON email_events (tenant, created)',
      'CREATE INDEX idx_email_events_campaign ON email_events (campaign)'
    ],
    listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
    viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
    createRule: null,
    updateRule: null,
    deleteRule: null
  });
  await patchCollection('contacts', [
    { name: 'email_status', type: 'select', required: false, maxSelect: 1, values: ['bounced', 'complained', 'unsubscribed'] },
    { name: 'email_status_at', type: 'date', required: false },
    { name: 'email_opt_out', type: 'json', required: false, maxSize: 2000 },
    { name: 'newsletter_consent', type: 'bool', required: false },
    { name: 'newsletter_consent_at', type: 'date', required: false },
    { name: 'newsletter_consent_source', type: 'text', required: false, max: 40 }
  ]);
  // patchCollection ERSÄTTER select-värdena — hela listan (+ waitlist, § 55.11).
  await patchCollection('event_signups', [
    { name: 'plus_ones', type: 'number', required: false, min: 0, max: 10, onlyInt: true },
    { name: 'diet', type: 'text', required: false, max: 300 },
    { name: 'custom_answer', type: 'text', required: false, max: 300 },
    { name: 'checked_in_at', type: 'date', required: false },
    { name: 'campaign', type: 'relation', required: false, collectionId: campaignsCol.id, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
  ], {
    stage: { values: ['invited', 'declined', 'waitlist', 'signup', 'attended', 'meeting', 'application', 'admitted'] }
  });
  await patchCollection('incubator_events', [
    { name: 'rsvp_settings', type: 'json', required: false, maxSize: 4000 },
    { name: 'reminder_unanswered_sent_at', type: 'date', required: false },
    { name: 'reminder_confirmed_sent_at', type: 'date', required: false }
  ]);
}

// Migration 1700000194: incubator_events.wheel_item — eventet genomför en
// årshjulsaktivitet (§ 53). Målkollektionens id slås upp på namnet (§ 30.4 p. 1).
const annualWheelItemsCol = await pb.collections.getOne('annual_wheel_items');
await patchCollection('incubator_events', [
  { name: 'wheel_item', type: 'relation', required: false, collectionId: annualWheelItemsCol.id, cascadeDelete: false, minSelect: 0, maxSelect: 1 }
]);

// =========================================================================
// 18d. Field-patches på befintliga collections (porterade från migrations
// 43, 49, 54, 56, 57, 58, 61, 67)
// =========================================================================

// Migration 1700000043: startups.phase använder nya enum-värden.
// Använder union av gamla + nya values så befintliga rader inte bryts.
await patchCollection('startups', [], {
  phase: {
    values: [
      'paus', 'inflode', 'lead', 'boost_chamber', 'incubation', 'prescale', 'acceleration', 'alumni',
      'idea', 'pre_revenue', 'early_revenue', 'growth', 'scale', 'exit'
    ],
    maxSelect: 1
  }
});

// Migration 1700000204: email_media — uppladdade bilder till kampanjernas
// bildblock (§ 55.9). Riktiga PB-filer, serverade via appens egen origin-
// proxy (/api/public/e/bild/<id>/<fil>); list/view staff/observer, createRule
// roll-lös med tenant-pin (rollen enforce:as i upload-routen).
await ensureCollection({
  id: 'email_media_collection',
  name: 'email_media',
  type: 'base',
  fields: [
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    { name: 'tenant', type: 'relation', required: true, collectionId: 'tenants_collection', cascadeDelete: true, minSelect: 1, maxSelect: 1 },
    { name: 'uploaded_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    {
      name: 'file',
      type: 'file',
      required: true,
      maxSelect: 1,
      maxSize: 8388608,
      // MÅSTE spegla EMAIL_IMAGE_MIMES i packages/shared/src/email-media.ts.
      mimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
      thumbs: ['600x0', '1200x0']
    },
    { name: 'name', type: 'text', required: false, max: 200 },
    { name: 'mime', type: 'text', required: false, max: 150 },
    { name: 'size_bytes', type: 'number', required: false, min: 0 },
    { name: 'width', type: 'number', required: false, min: 0 },
    { name: 'height', type: 'number', required: false, min: 0 }
  ],
  indexes: ['CREATE INDEX idx_email_media_tenant ON email_media (tenant)'],
  listRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  viewRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_OR_OBSERVER_EACH}`,
  createRule: `${ANY_AUTH} && @request.auth.tenant != "" && @request.body.tenant = @request.auth.tenant`,
  updateRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`,
  deleteRule: `${ANY_AUTH} && ${TENANT_DIRECT} && ${STAFF_EACH}`
});

// Migration 1700000049: tool_runs assignment-flow fields + status enum-utökning.
await patchToolRunsCollection(
  [
    { name: 'assigned_to', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'assigned_by', type: 'relation', required: false, collectionId: usersId, cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'deadline', type: 'date', required: false },
    { name: 'instruction', type: 'editor', required: false },
    { name: 'knowledge_sources', type: 'json', required: false },
    { name: 'thread', type: 'json', required: false },
    { name: 'parent_run', type: 'relation', required: false, collectionId: 'tool_runs_collection', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
    { name: 'version', type: 'number', required: false, min: 1 }
  ],
  {
    status: { values: ['queued', 'running', 'succeeded', 'failed', 'assigned', 'in_progress', 'ready_for_review', 'approved', 'rejected'], maxSelect: 1 }
  }
);

// Migration 1700000054: tools.web_sources — JSON-array av källnycklar.
await patchCollection('tools', [
  { name: 'web_sources', type: 'json', required: false, maxSize: 2000 }
]);

// Migration 1700000056: activities.kind utökas med integration_sync m.m.
// Union av alla tidigare värden för att inte bryta historik.
await patchActivitiesKindValues([
  'manual', 'tool_run', 'assignment', 'approval', 'meeting', 'milestone',
  'irl', 'phase', 'kompass', 'note', 'onboarding', 'chat', 'integration_sync',
  'workshop_assignment', 'workshop_run'
]);

// Migration 1700000155: activities.kind += 'mission' (tvärfunktionellt team
// slutfört → rad på varje kopplat bolagskort, CLAUDE.md § 29.4).
await patchActivitiesKindValues(['mission']);

// Migration 1700000057: tool_runs chat-mode (messages, attachments) + output_md optional.
await patchToolRunsCollection(
  [
    { name: 'messages', type: 'json', required: false, maxSize: 2000000 },
    { name: 'attachments', type: 'file', required: false, maxSelect: 50, maxSize: 10485760, mimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'application/pdf', 'text/plain', 'text/markdown', 'text/csv'] }
  ],
  {
    output_md: { required: false }
  }
);

// Migration 1700000058 + 1700000061: startups bolagsregister-fält.
await patchCollection('startups', [
  // Från 1700000190 (§ 51.4): controllerns manuella svar i Bedömning excellens.
  { name: 'screening_facts', type: 'json', required: false, maxSize: 60000 },
  // Från 1700000206 (§ 56): Hållbarhetsanalysens Company-fält som saknades.
  { name: 'sustainability_journey_text', type: 'text', required: false, max: 20000 },
  { name: 'sustainability_status', type: 'select', required: false, maxSelect: 1, values: ['draft', 'materiality_review', 'info_collection', 'needs_more_info', 'analyzed'] },
  { name: 'sustainability_assigned_to', type: 'relation', required: false, collectionId: 'users', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
  // Från 1700000210 (§ 58): Export Lab-fälten på bolaget.
  { name: 'export_ambition_text', type: 'text', required: false, max: 20000 },
  { name: 'export_desired_markets', type: 'text', required: false, max: 1000 },
  { name: 'export_status', type: 'select', required: false, maxSelect: 1, values: ['draft', 'market_review', 'info_collection', 'needs_more_info', 'planned'] },
  { name: 'export_assigned_to', type: 'relation', required: false, collectionId: 'users', cascadeDelete: false, minSelect: 0, maxSelect: 1 },
  // Från 1700000070 (CRM-kontaktfält). Speglades inte här förut: en instans
  // vars schema kommer från synken saknade då adressfälten, och adressen ur
  // bolagsregistret "sparades" tyst bort när ett bolag skapades (§ 72).
  { name: 'email', type: 'email', required: false },
  { name: 'website', type: 'url', required: false },
  { name: 'city', type: 'text', required: false, max: 100 },
  { name: 'street_address', type: 'text', required: false, max: 200 },
  { name: 'postal_code', type: 'text', required: false, max: 20 },
  // Från 1700000058
  { name: 'org_nr', type: 'text', required: false, max: 12 },
  { name: 'kommun', type: 'text', required: false, max: 100 },
  { name: 'bolagsform', type: 'select', required: false, maxSelect: 1, values: ['aktiebolag', 'handelsbolag', 'kommanditbolag', 'enskild_firma', 'ekonomisk_forening', 'ideell_forening', 'annat'] },
  { name: 'industri', type: 'text', required: false, max: 200 },
  { name: 'intagsdatum', type: 'date', required: false },
  { name: 'avslutsdatum', type: 'date', required: false },
  { name: 'bolag_status', type: 'select', required: false, maxSelect: 1, values: ['aktiv', 'vilande', 'konkurs', 'likvidering', 'avregistrerat'] },
  // Från 1700000061
  { name: 'idea_name', type: 'text', required: false, max: 200 },
  { name: 'case_type', type: 'text', required: false, max: 100 },
  { name: 'status_completion_pct', type: 'number', required: false, min: 0, max: 100 },
  { name: 'company_registered_at', type: 'date', required: false },
  { name: 'contacted_at', type: 'date', required: false },
  { name: 'phone', type: 'text', required: false, max: 30 },
  { name: 'signed_incubator_agreement', type: 'bool', required: false },
  { name: 'signed_incubator_agreement_at', type: 'date', required: false },
  { name: 'signed_nda', type: 'bool', required: false },
  { name: 'signed_nda_at', type: 'date', required: false },
  { name: 'founder_gender', type: 'select', required: false, maxSelect: 1, values: ['kvinna', 'man', 'icke_binar', 'uppger_ej'] },
  { name: 'potential_bc_case', type: 'bool', required: false },
  { name: 'founder_identifies_as', type: 'text', required: false, max: 200 },
  { name: 'signed_bc_agreement', type: 'bool', required: false },
  { name: 'signed_bc_agreement_at', type: 'date', required: false },
  { name: 'preliminary_exit', type: 'text', required: false, max: 200 },
  { name: 'is_deeptech', type: 'bool', required: false },
  { name: 'meets_excellence_criteria', type: 'bool', required: false },
  { name: 'inflow_source', type: 'text', required: false, max: 200 },
  { name: 'approved_state_aid_art22', type: 'bool', required: false },
  { name: 'area', type: 'text', required: false, max: 200 },
  { name: 'signed_vinnova_incubation_approval', type: 'bool', required: false },
  { name: 'signed_vinnova_incubation_approval_at', type: 'date', required: false },
  { name: 'approved_de_minimis', type: 'bool', required: false },
  { name: 'sent_to', type: 'text', required: false, max: 200 },
  { name: 'register_notes', type: 'editor', required: false },
  { name: 'is_regional', type: 'bool', required: false },
  { name: 'signed_partner_agreement', type: 'bool', required: false },
  { name: 'signed_partner_agreement_at', type: 'date', required: false },
  // Från 1700000101 — Vinnova lägesredovisning
  { name: 'sni_code', type: 'text', required: false, max: 20 },
  { name: 'sni_description', type: 'text', required: false, max: 300 },
  { name: 'vinnova_focus', type: 'select', required: false, maxSelect: 1, values: ['agro', 'industriell_teknik', 'life_science', 'miljo_energi', 'mjukvara_ict', 'upplevelseindustri', 'ovrigt'] },
  { name: 'state_aid_start_at', type: 'date', required: false },
  { name: 'vinnova_funding_end_at', type: 'date', required: false }
]);

// Migration 1700000101: tenants default-timpris (Vinnova-rapportering).
await patchTenantsCollection([
  { name: 'default_hourly_rate_sek', type: 'number', required: false, min: 0, max: 100000 }
]);

// Per-tenant AI-kostnadstak (USD/månad). 0/tomt = ärver env-default
// MOVEXUM_MONTHLY_AI_BUDGET_USD (CLAUDE.md § 9.6). Migration 1700000122.
await patchTenantsCollection([
  { name: 'monthly_ai_budget_usd', type: 'number', required: false, min: 0, max: 1000000 }
]);

// Teamtak per tenant (CLAUDE.md § 29.7, migration 1700000181): max antal
// pågående team per person. Tomt/0 ⇒ default 3.
await patchTenantsCollection([
  { name: 'max_active_teams_per_person', type: 'number', required: false, min: 0, max: 20, onlyInt: true }
]);

// Inloggningssidans utseende (CLAUDE.md § 48, migration 1700000172): mall,
// accentfärg (brand-token), rubrik/underrubrik, bild + video för /login.
// `login_caption` (bildtexten över bilden, för sig) = migration 1700000175.
await patchTenantsCollection([
  { name: 'login_layout', type: 'select', required: false, maxSelect: 1, values: ['centered', 'split_left', 'split_right', 'cover', 'panel'] },
  { name: 'login_accent', type: 'select', required: false, maxSelect: 1, values: ['svart', 'morkbla', 'djupbla', 'morklila', 'lila', 'morkgron', 'gron', 'morkorange', 'orange'] },
  { name: 'login_headline', type: 'text', required: false, max: 120 },
  { name: 'login_tagline', type: 'text', required: false, max: 300 },
  { name: 'login_caption', type: 'text', required: false, max: 200 },
  {
    name: 'login_image',
    type: 'file',
    required: false,
    maxSelect: 1,
    maxSize: 15728640,
    mimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml'],
    thumbs: []
  },
  {
    name: 'login_video',
    type: 'file',
    required: false,
    maxSelect: 1,
    maxSize: 209715200,
    mimeTypes: ['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime'],
    thumbs: []
  }
]);
// Migration 1700000241: accenten "svart" (standard sedan 2026-12). patchTenants
// lägger bara till saknade fält — select-värdet patchas på befintliga instanser.
await patchCollection('tenants', [], {
  login_accent: { values: ['svart', 'morkbla', 'djupbla', 'morklila', 'lila', 'morkgron', 'gron', 'morkorange', 'orange'] }
});

// 18b. andra passet: kollektioner som väntade på sina relationsmål ----------
for (let pass = 0; deferredCollections.length > 0; pass++) {
  const batch = deferredCollections.splice(0, deferredCollections.length);
  for (const definition of batch) {
    await ensureCollection(definition, { allowDefer: pass < batch.length });
  }
  if (deferredCollections.length === batch.length) {
    throw new Error(`kunde inte skapa kollektioner (cirkulära/okända relationer): ${deferredCollections.map((d) => d.name).join(', ')}`);
  }
}
for (const replay of deferredPatches.splice(0, deferredPatches.length)) await replay();

// 19. seed Movexum tenant ---------------------------------------------------
const tenant = await ensureRecord('tenants', 'slug = "movexum"', {
  name: 'Movexum',
  slug: 'movexum',
  type: 'incubator'
});

// 20. seed Hampus app-user --------------------------------------------------
await ensureAppUser(tenant.id);

// 22. forcera robusta createRules (synkat med migration 0049) ---------------
// PB v0.23 ?= -operatorn mot multi-select fields (auth.roles) failar
// intermittent med "Failed to create record." (400, tomt data) eller
// "sql: no rows in result set". Vi tar bort ALLA roll-checks från
// createRules och låter applikationen göra `hasRole(...)` innan create.
// Tenant-isolering på write säkerställs av server actions som alltid
// sätter tenant=user.tenant i payloaden.
const FORCE_CREATE_RULES = {
  startups: `${ANY_AUTH} && @request.auth.tenant != ""`,
  partners: `${ANY_AUTH} && @request.auth.tenant != ""`,
  startup_team_members: ANY_AUTH,
  partner_engagements: ANY_AUTH,
  activities: ANY_AUTH,
  notes: `${ANY_AUTH} && @request.auth.id = author`,
  agreements: `${ANY_AUTH} && @request.auth.tenant != ""`,
  milestones: `${ANY_AUTH} && @request.auth.tenant != ""`,
  tools: `${ANY_AUTH} && @request.auth.tenant != ""`,
  tool_runs: `${ANY_AUTH} && @request.auth.id = triggered_by`,
  workshops: `${ANY_AUTH} && @request.auth.tenant != ""`,
  workshop_areas: `${ANY_AUTH} && @request.auth.tenant != ""`,
  workshop_assignments: `${ANY_AUTH} && @request.auth.id = assigned_by`,
  workshop_runs: `${ANY_AUTH} && @request.auth.id = triggered_by`,
  strategies: `${ANY_AUTH} && @request.auth.tenant != ""`,
  strategy_revisions: `${ANY_AUTH} && @request.auth.tenant != ""`,
  missions: `${ANY_AUTH} && @request.auth.tenant != ""`,
  sprint_x_checkins: ANY_AUTH,
  investors: `${ANY_AUTH} && @request.auth.tenant != ""`,
  deals: `${ANY_AUTH} && @request.auth.tenant != ""`,
  incubator_events: `${ANY_AUTH} && @request.auth.tenant != ""`,
  event_signups: ANY_AUTH,
  incubator_reports: `${ANY_AUTH} && @request.auth.tenant != ""`,
  alumni: `${ANY_AUTH} && @request.auth.tenant != ""`,
  tenant_integrations: `${ANY_AUTH} && @request.auth.tenant != ""`,
  user_mistral_connectors: `${ANY_AUTH} && @request.auth.id = user`,
  // --- Kollektioner skapade efter migration 0049 (synkat med 1700000111) ----
  // Deras create-migrationer återinförde `?=`-roll-checks/tenant-joins i
  // createRule (PB v0.23.4-buggarna). Roll-enforcement görs i server-actions.
  startup_financials: `${ANY_AUTH} && @request.auth.tenant != ""`,
  startup_ownership: `${ANY_AUTH} && @request.auth.tenant != ""`,
  tool_schedules: `${ANY_AUTH} && @request.auth.tenant != ""`,
  startup_phase_history: `${ANY_AUTH} && @request.auth.tenant != ""`,
  contacts: `${ANY_AUTH} && @request.auth.tenant != ""`,
  // Målstyrning (migration 1700000159, § 42) — roll-lösa createRules, roll i skrivlagret.
  goal_periods: `${ANY_AUTH} && @request.auth.tenant != ""`,
  goals: `${ANY_AUTH} && @request.auth.tenant != ""`,
  goal_indicators: `${ANY_AUTH} && @request.auth.tenant != ""`,
  goal_status_entries: `${ANY_AUTH} && @request.auth.tenant != ""`,
  startup_contacts: `${ANY_AUTH} && @request.auth.tenant != ""`,
  capital_rounds: `${ANY_AUTH} && @request.auth.tenant != ""`,
  intellectual_property: `${ANY_AUTH} && @request.auth.tenant != ""`,
  tasks: `${ANY_AUTH} && @request.auth.tenant != ""`,
  agent_memory: `${ANY_AUTH} && @request.auth.tenant != ""`,
  tool_knowledge: `${ANY_AUTH} && @request.auth.tenant != ""`,
  tool_versions: `${ANY_AUTH} && @request.auth.tenant != ""`,
  tool_triggers: `${ANY_AUTH} && @request.auth.tenant != ""`,
  service_time_entries: `${ANY_AUTH} && @request.auth.tenant != ""`,
  startup_service_costs: `${ANY_AUTH} && @request.auth.tenant != ""`,
  startup_readiness_assessments: `${ANY_AUTH} && @request.auth.tenant != ""`,
  startup_state_aid_periods: `${ANY_AUTH} && @request.auth.tenant != ""`,
  startup_kpis: `${ANY_AUTH} && @request.auth.tenant != ""`,
  workshop_media: ANY_AUTH,
  education_documents: `${ANY_AUTH} && @request.auth.tenant != ""`,
  education_document_assignments: `${ANY_AUTH} && @request.auth.tenant != ""`,
  agreement_signatures: `${ANY_AUTH} && @request.auth.tenant != ""`,
  de_minimis_units: `${ANY_AUTH} && @request.auth.tenant != ""`,
  de_minimis_unit_orgnr: `${ANY_AUTH} && @request.auth.tenant != ""`,
  de_minimis_stod: `${ANY_AUTH} && @request.auth.tenant != ""`,
  de_minimis_regelverk: ANY_AUTH,
  chat_threads: `${ANY_AUTH} && @request.auth.id = owner`,
  deep_jobs: `${ANY_AUTH} && @request.auth.id = owner`,
  user_files: `${ANY_AUTH} && @request.auth.id = owner`,
  // Mötesläge (§ 34, migration 1700000142) — STRIKT ägaren-bara, samma
  // mönster som chat_threads/user_files ovan.
  meeting_transcripts: `${ANY_AUTH} && @request.auth.id = owner`,
  org_knowledge: `${ANY_AUTH} && @request.auth.tenant != ""`,
  org_knowledge_chunks: `${ANY_AUTH} && @request.auth.tenant != ""`,
  user_file_chunks: `${ANY_AUTH} && @request.auth.id = owner`,
  ai_usage_events: `${ANY_AUTH} && @request.auth.id = user`,
  tool_run_feedback: `${ANY_AUTH} && @request.auth.id = user`,
  // Feedback i chatten (§ 9.10, migration 1700000234) — ägaren + pinnad tenant.
  chat_feedback: `${ANY_AUTH} && @request.auth.tenant != "" && @request.auth.id = user && @request.body.tenant = @request.auth.tenant`,
  agent_actions: `${ANY_AUTH} && @request.auth.id = actor`,
  // Startupkompassen/inflöde + integrationskatalog (synkat med 1700000111).
  // Publika inflödesflöden skriver via superuser → loosning här rör dem ej.
  compass_leads: `${ANY_AUTH} && @request.auth.tenant != ""`,
  compass_conversations: `${ANY_AUTH} && @request.auth.tenant != ""`,
  compass_modules: `${ANY_AUTH} && @request.auth.tenant != ""`,
  compass_brand: `${ANY_AUTH} && @request.auth.tenant != ""`,
  compass_lead_sources: ANY_AUTH,
  integration_providers: ANY_AUTH,
  // Årshjul (§ 30) — roll-enforcement i server-action + delat skrivlager.
  annual_wheel_items: `${ANY_AUTH} && @request.auth.tenant != ""`,
  // Årshjuls-kategorier (§ 30, migration 1700000139) — create är roll-lös per
  // § 21.3; superadmin-kravet ligger i server-actionen + update/delete-reglerna.
  annual_wheel_categories: `${ANY_AUTH} && @request.auth.tenant != ""`,
  // dashboardens anslagstavla (§ 37, migration 1700000144) — roll-enforcement i
  // server-actionen.
  org_posts: `${ANY_AUTH} && @request.auth.tenant != ""`,
  org_post_media: `${ANY_AUTH} && @request.auth.tenant != ""`,
  // Upphandlingar (§ 39, migrationer 1700000149–151) — roll-enforcement i
  // server-action + skrivlager.
  procurements: `${ANY_AUTH} && @request.auth.tenant != ""`,
  procurement_calloffs: `${ANY_AUTH} && @request.auth.tenant != ""`,
  procurement_rules: `${ANY_AUTH} && @request.auth.tenant != ""`,
  procurement_documents: `${ANY_AUTH} && @request.auth.tenant != ""`,
  // Utvärdering/enkäter (§ 47, migration 1700000149_create_surveys) — rollen
  // enforce:as i server-actionen. `survey_responses` ska INTE hit: dess
  // createRule är medvetet NULL (bara superuser via den publika routen).
  surveys: `${ANY_AUTH} && @request.auth.tenant != ""`,
  // Kontaktboken (§ 45, migration 1700000157) — roll-enforcement i skrivlagret.
  contact_requests: `${ANY_AUTH} && @request.auth.tenant != ""`,
  // Egna grupper i kontaktboken (§ 45.8, migration 1700000199) — pinnad skapare.
  contact_groups: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  email_campaigns: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  email_suppressions: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  email_media: `${ANY_AUTH} && @request.auth.tenant != "" && @request.body.tenant = @request.auth.tenant`,
  // Kommunikationsportalens material (§ 62, migration 1700000226) — pinnad skapare.
  comm_resources: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  // Önskemål & buggar (§ 49, migration 1700000176) — roll-enforcement i server-actionen.
  feedback_items: `${ANY_AUTH} && @request.auth.tenant != ""`,
  competence_tags: `${ANY_AUTH} && @request.auth.tenant != "" && @request.body.created_by = @request.auth.id && @request.body.status = "suggested" && @request.body.tenant = @request.auth.tenant`,
  // Bedömning excellens (§ 51.6, migration 1700000191) — pinnade skapare.
  startup_screenings: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.assessed_by = @request.auth.id`,
  screening_requests: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.requested_by = @request.auth.id`,
  // Studenter & talang (§ 54, migration 1700000201) — bolagets behov: pinnad
  // skapare + låsta publiceringsfält. student_profiles/talent_interests: null
  // (bara servern) — sätts i inline-defs, aldrig här.
  talent_needs:
    `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id` +
    ' && (@request.body.status:isset = false || @request.body.status = "draft" || @request.body.status = "pending_review")' +
    ' && @request.body.published_at:isset = false && @request.body.reviewed_by:isset = false && @request.body.review_note:isset = false',
  // SPARK – energimatchning (§ 61, migration 1700000221) — pinnad tenant + skapare;
  // intervjuer kan bara skapas som utkast/inskickade utan registerfält.
  spark_actors: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  spark_needs: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  spark_solutions: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  spark_testbeds: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  spark_matches: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  spark_embeddings: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  spark_interviews:
    `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id` +
    ' && (@request.body.status:isset = false || @request.body.status = "draft" || @request.body.status = "submitted")' +
    ' && @request.body.applied_at:isset = false && @request.body.applied_by:isset = false && @request.body.actor:isset = false && @request.body.referred_by:isset = false',
  // Ärenden i Bedömning excellens (§ 51.10, migration 1700000200).
  screening_cases: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  // Hållbarhetsanalysen (§ 56, migration 1700000206).
  sustainability_assessments: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  sustainability_gap_questions: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant`,
  sustainability_materiality_overrides: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  sustainability_update_events: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  sustainability_documents: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.uploaded_by = @request.auth.id`,
  sustainability_ai_jobs: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant`,
  // Export Lab (§ 58, migration 1700000210).
  export_assessments: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  export_gap_questions: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant`,
  export_market_reviews: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  export_update_events: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  export_documents: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.uploaded_by = @request.auth.id`,
  export_ai_jobs: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant`,
  // Stödcheckar & finansieringsprojekt (§ 46, migrationer 1700000161–167) —
  // roll-/medlemskontroll i skrivlagret och route-handlers.
  funding_projects: `${ANY_AUTH} && @request.auth.tenant != ""`,
  funding_work_packages: `${ANY_AUTH} && @request.auth.tenant != ""`,
  support_check_types: `${ANY_AUTH} && @request.auth.tenant != ""`,
  support_check_applications: SC_APPLICATION_CREATE,
  support_check_revisions: SC_REVISION_CREATE,
  support_check_comments: SC_COMMENT_CREATE,
  support_check_documents: SC_DOCUMENT_CREATE,
  support_check_rules: `${ANY_AUTH} && @request.auth.tenant != ""`,
  // Eventchecklistans regler (§ 73, migration 1700000243) — pinnad skapare.
  event_rules: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`,
  // Nyhetsbrevsinkorgen (§ 74, migration 1700000244) — pinnad skapare.
  content_items: `${ANY_AUTH} && @request.body.tenant = @request.auth.tenant && @request.body.created_by = @request.auth.id`
};

// § 21.8: de härdade createRules (skapare/tenant pinnade, globala = null) vinner
// över de roll-lösa defaults ovan — annars skulle varje sync återinföra dem.
for (const [collectionName, rules] of Object.entries(SECURITY_RULES)) {
  if (Object.prototype.hasOwnProperty.call(rules, 'createRule')) {
    FORCE_CREATE_RULES[collectionName] = rules.createRule;
  }
}

async function enforceCreateRules(passLabel) {
  log(`Forcerar robusta createRules${passLabel ? ` (${passLabel})` : ''}...`);
  for (const [collectionName, desiredRule] of Object.entries(FORCE_CREATE_RULES)) {
    let collection;
    try {
      collection = await pb.collections.getOne(collectionName);
    } catch (err) {
      if (err?.status === 404) {
        warn(`createRule-sync: collection "${collectionName}" finns inte — hoppar`);
        continue;
      }
      throw err;
    }

    if (collection.createRule === desiredRule) continue;

    await pb.collections.update(collectionName, { createRule: desiredRule });
    const refreshed = await pb.collections.getOne(collectionName);
    if (refreshed.createRule !== desiredRule) {
      throw new Error(
        `createRule-sync misslyckades för "${collectionName}". Förväntat: ${desiredRule}. Fick: ${refreshed.createRule}`
      );
    }
    ok(`createRule synkad: ${collectionName}`);
  }
}

await enforceCreateRules('pass 1');

// 23. svep alla list/view/update/delete-regler: `?=` → `:each ?=` -----------
// PB v0.23.4 matchar inte `?=` mot multi-värde-fält (auth.roles,
// auth.linked_startups, recipients) → tyst falskt även för matchande
// användare (404 på view/list). Speglar migration 1700000108. createRule
// rörs ALDRIG (roll-checks hanteras av FORCE_CREATE_RULES ovan, § 21.3).
function fixRuleOperator(rule) {
  if (typeof rule !== 'string' || rule === '') return rule;
  let out = rule;
  out = out.replace(/@request\.auth\.id\s*\?=\s*recipients/g, 'recipients:each ?= @request.auth.id');
  out = out.replace(/@request\.auth\.roles\s*\?=/g, '@request.auth.roles:each ?=');
  out = out.replace(/@request\.auth\.linked_startups\s*\?=/g, '@request.auth.linked_startups:each ?=');
  return out;
}

log('Sveper list/view/update/delete-regler (?= → :each ?=)...');
{
  const allCollections = await pb.collections.getFullList();
  for (const collection of allCollections) {
    const patch = {};
    for (const key of ['listRule', 'viewRule', 'updateRule', 'deleteRule']) {
      const fixed = fixRuleOperator(collection[key]);
      if (fixed !== collection[key]) patch[key] = fixed;
    }
    if (Object.keys(patch).length === 0) continue;
    await pb.collections.update(collection.name, patch);
    ok(`regel-operator fixad: ${collection.name} (${Object.keys(patch).join(', ')})`);
  }
}

// Kör en extra createRule-pass EFTER operator-svepet så att createRules
// alltid är sista sanningen i scriptet (self-healing-jobbet verifierar just
// detta direkt efter setup-via-api-körningen).
await enforceCreateRules('pass 2');

// 24. säkerhetshärdning (§ 21.8) — SIST, så ingen tidigare collection-def
// kan lämna en lösare list/view/update/delete-regel kvar. Speglar migration
// 1700000182; verify-baseline.mjs asserterar exakt samma regler.
log('Tvingar fram härdade API-regler (§ 21.8)...');
for (const [collectionName, rules] of Object.entries(SECURITY_RULES)) {
  let collection;
  try {
    collection = await pb.collections.getOne(collectionName);
  } catch (err) {
    if (err?.status === 404) {
      warn(`säkerhetsregler: collection "${collectionName}" finns inte — hoppar`);
      continue;
    }
    throw err;
  }
  const patch = {};
  const fieldNames = (collection.fields || []).map((f) => f.name);
  for (const [key, raw] of Object.entries(rules)) {
    // Flyttlåsen ingår i den önskade update-regeln (annars skulle låssvepet
    // nedan och det här steget skriva om regeln fram och tillbaka).
    const value = key === 'updateRule' && collection.type === 'base' ? withMoveLocks(raw, fieldNames) : raw;
    if ((collection[key] ?? null) !== value) patch[key] = value;
  }
  const protectedNames = PROTECTED_FILE_FIELDS[collectionName] || [];
  if (protectedNames.length > 0) {
    let changed = false;
    const fields = (collection.fields || []).map((f) => {
      if (protectedNames.includes(f.name) && f.type === 'file' && !f.protected) {
        changed = true;
        return { ...f, protected: true };
      }
      return f;
    });
    if (changed) patch.fields = fields;
  }
  if (Object.keys(patch).length === 0) continue;
  try {
    await pb.collections.update(collectionName, patch);
  } catch (err) {
    throw new Error(`säkerhetsregler för "${collectionName}" kunde inte sättas: ${describeError(err)}`);
  }
  ok(`säkerhetsregler synkade: ${collectionName} (${Object.keys(patch).join(', ')})`);
}

// 24b. Sidmenyn: nya moduler i redan sparade listor (§ 36.3). En sparad
// `users.enabled_modules` får aldrig en ny modul av sig själv, och repots
// datamigrationer körs inte i drift (§ 63) — utan det här steget finns sidan
// men saknas i menyn. Körs EN gång per modul: markören ligger i `app_locks`
// (nyckel `once:…`, utgång år 2099), så att en modul som ledningen senare
// bockar ur för en person inte kommer tillbaka vid nästa synk.
// Rolltabellen MÅSTE spegla DEFAULT_MODULES_BY_ROLE (module-access.ts) och
// migration 1700000240.
{
  const MODULE_BACKFILLS = {
    personal: ['admin', 'incubator_lead', 'coach', 'mentor']
  };
  for (const [moduleId, roles] of Object.entries(MODULE_BACKFILLS)) {
    const key = `once:enabled_modules:${moduleId}`;
    let done = false;
    try {
      await pb.collection('app_locks').getFirstListItem(pb.filter('key = {:key}', { key }));
      done = true;
    } catch (e) {
      if (e?.status !== 404) {
        warn(`sidmenyn: kunde inte läsa markören för "${moduleId}" (${describeError(e)}) — hoppar över`);
        continue;
      }
    }
    if (done) continue;
    let added = 0;
    const users = await pb.collection('users').getFullList({ fields: 'id,roles,enabled_modules', batch: 200 });
    for (const u of users) {
      if (!Array.isArray(u.enabled_modules)) continue; // null = följer rollen
      if (u.enabled_modules.includes(moduleId)) continue;
      if (!(u.roles || []).some((r) => roles.includes(r))) continue;
      await pb.collection('users').update(u.id, { enabled_modules: [...u.enabled_modules, moduleId] });
      added += 1;
    }
    await pb.collection('app_locks').create({ key, owner: 'setup-via-api', expires_at: '2099-01-01 00:00:00.000Z' });
    ok(`sidmenyn: "${moduleId}" tillagd i ${added} sparade listor`);
  }
}

// 25. flyttlås (säkerhetsgranskning 2026-11-15) — SIST av reglerna. Varje
// updateRule på en bas-kollektion med `tenant` (och `startup` där bolags-
// medlemmar kan skriva) får låset mot att flytta posten till en annan
// tenant/ett annat bolag. Speglar migration 1700000217; verify-baseline.mjs
// fäller deployen om ett lås saknas.
log('Lägger flyttlås på update-reglerna...');
{
  const allCollections = await pb.collections.getFullList();
  for (const collection of allCollections) {
    if (collection.system || collection.type !== 'base') continue;
    const fieldNames = (collection.fields || []).map((f) => f.name);
    const locked = withMoveLocks(collection.updateRule, fieldNames);
    if (locked === collection.updateRule) continue;
    try {
      await pb.collections.update(collection.name, { updateRule: locked });
    } catch (err) {
      throw new Error(`flyttlås för "${collection.name}" kunde inte sättas: ${describeError(err)}`);
    }
    ok(`flyttlås satt: ${collection.name}`);
  }
}

// 25b. radering av användare (§ 36.2; migration 1700000242). PocketBase vägrar
// radera ett konto som refereras av ett obligatoriskt relationsfält utan
// kaskad. Varje relation mot `users` görs därför valfri (kaskaden rörs inte);
// PB nollar referensen när kontot raderas. Körs sist så att alla kollektioner
// finns — collection-defs nedan skapar en del av fälten som obligatoriska.
log('Gör relationer till users valfria så att konton kan raderas...');
{
  const usersCol = await pb.collections.getOne('users');
  const all = await pb.collections.getFullList();
  const blockers = userDeletionBlockers(all, usersCol.id);
  const byCollection = new Map();
  for (const b of blockers) {
    if (!byCollection.has(b.collection)) byCollection.set(b.collection, []);
    byCollection.get(b.collection).push(b.field);
  }
  for (const [name, fieldNames] of byCollection) {
    const updates = Object.fromEntries(fieldNames.map((f) => [f, { required: false }]));
    await patchCollection(name, [], updates);
  }
  const after = userDeletionBlockers(await pb.collections.getFullList(), usersCol.id);
  if (after.length > 0) {
    throw new Error(
      `relationer till users är fortfarande obligatoriska: ${after.map((b) => `${b.collection}.${b.field}`).join(', ')}`
    );
  }
  ok(blockers.length ? `${blockers.length} relationer till users gjorda valfria` : 'relationer till users redan valfria');
}

// 26. inloggningsgräns för superuser direkt mot PocketBase (§ 21.8). PB:s
// standardregler tas bort — de stryper web-containerns delade IP. Användar-
// inloggningen skyddas av auth-gaten (hooks/auth_gate.pb.js).
log('Sätter PocketBase-rate-limit för superuser-inloggning...');
{
  const settings = await pb.settings.getAll();
  if (!hasSuperuserRateLimit(settings.rateLimits)) {
    await pb.settings.update({ rateLimits: desiredRateLimits(settings.rateLimits) });
    const refreshed = await pb.settings.getAll();
    if (!hasSuperuserRateLimit(refreshed.rateLimits)) {
      throw new Error('rate-limit för _superusers:auth kunde inte sättas');
    }
    ok('rate-limit satt: _superusers:auth (10 per minut och IP)');
  }
}

// 27. användartokenens livslängd (§ 68, "Kom ihåg mig"; migration 1700000233).
// Bara `duration` skickas — tokenhemligheten rörs inte, så ingen loggas ut.
log('Sätter tokenlivslängd för users (kom ihåg mig)...');
{
  const usersNow = await pb.collections.getOne('users');
  if (!hasUserAuthTokenDuration(usersNow)) {
    await pb.collections.update('users', { authToken: { duration: USER_AUTH_TOKEN_DURATION_S } });
    const refreshed = await pb.collections.getOne('users');
    if (!hasUserAuthTokenDuration(refreshed)) {
      throw new Error('tokenlivslängden för users kunde inte sättas');
    }
    ok(`tokenlivslängd satt: users (${USER_AUTH_TOKEN_DURATION_S / 86400} dagar)`);
  }
}

console.log('\n✓ Klart. Logga in på <din-web-url>/login med:');
console.log(`  E-post:   ${APP_USER_EMAIL}`);
if (APP_USER_PASSWORD) {
  console.log('  Lösen:    [värdet i APP_USER_PASSWORD]');
} else {
  console.log('  Lösen:    [oförändrat - kontot fanns redan]');
}
