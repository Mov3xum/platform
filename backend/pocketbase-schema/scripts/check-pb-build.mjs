#!/usr/bin/env node
/**
 * Vilken PocketBase-image kör containern? (CLAUDE.md § 63)
 *
 * Läser GET /api/movexum/build (hooks/build_info.pb.js, kräver superuser) och
 * admin-UI:ts PocketBase-version, och skriver ut läget i CI-loggen:
 *   • current   — repots image från förväntad commit kör
 *   • older     — repots image, men en äldre commit (restarten har inte slagit igenom)
 *   • unmarked  — repots image utan byggmarkör
 *   • stock     — Coolifys standard-image: repots migrationer/hooks når inte PB
 *
 * Med PB_BUILD_WAIT_MS > 0 pollar skriptet tills förväntad commit kör (efter
 * en omstart av PB-tjänsten). Med PB_BUILD_REQUIRE=true är allt annat än
 * `current` ett fel (exit 1); annars en varning (exit 0).
 *
 * Skriver `repo_image=true|false`, `pb_version=<x.y.z>` och
 * `pb_migrations=on|off|unknown` till $GITHUB_OUTPUT så workflowen kan hoppa
 * över väntan på migrationsskapade kollektioner när PB inte kör repots
 * migrationer (standard-imagen, eller repots image i hooks-läge) — den väntan
 * kan då aldrig lyckas.
 *
 * Env: PB_URL, PB_SU_EMAIL, PB_SU_PASSWORD, PB_BUILD_EXPECTED (commit-sha),
 *      PB_BUILD_WAIT_MS (default 0), PB_BUILD_REQUIRE (default false).
 */

import PocketBase from 'pocketbase';
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { authenticateSuperuserWithRetry, sleep } from './lib/pb-auth-retry.mjs';
import {
  classifyPbBuild,
  compareVersions,
  describePbBuild,
  findAdminScriptPath,
  parsePbVersionFromAdminJs
} from './lib/pb-build.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const PB_URL = String(process.env.PB_URL || '').replace(/\/+$/, '');
const EMAIL = process.env.PB_SU_EMAIL || '';
const PASSWORD = process.env.PB_SU_PASSWORD || '';
const EXPECTED = String(process.env.PB_BUILD_EXPECTED || '').trim();
const WAIT_MS = Math.max(0, Number(process.env.PB_BUILD_WAIT_MS || 0) || 0);
const REQUIRE = /^(1|true|yes)$/i.test(String(process.env.PB_BUILD_REQUIRE || ''));
const POLL_MS = 10_000;

function output(key, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
}

function repoPbVersion() {
  try {
    const dockerfile = readFileSync(join(here, '..', 'Dockerfile'), 'utf8');
    return /ARG PB_VERSION=(\S+)/.exec(dockerfile)?.[1] || null;
  } catch {
    return null;
  }
}

async function fetchJson(url, token) {
  try {
    const res = await fetch(url, { headers: token ? { Authorization: token } : {} });
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { status: res.status, body };
  } catch {
    return { status: 0, body: null };
  }
}

/** PocketBase-versionen ur admin-UI:t (fungerar för alla images). */
async function liveAdminVersion() {
  try {
    const html = await (await fetch(`${PB_URL}/_/`)).text();
    const path = findAdminScriptPath(html);
    if (!path) return null;
    const js = await (await fetch(`${PB_URL}/_/${path}`)).text();
    return parsePbVersionFromAdminJs(js);
  } catch {
    return null;
  }
}

async function main() {
  if (!PB_URL || !EMAIL || !PASSWORD) {
    console.log('::warning::check-pb-build: PB_URL/PB_SU_EMAIL/PB_SU_PASSWORD saknas — hoppar över kontrollen.');
    output('repo_image', 'unknown');
    return 0;
  }

  const pb = new PocketBase(PB_URL);
  pb.autoCancellation(false);
  const authError = await authenticateSuperuserWithRetry(pb, EMAIL, PASSWORD);
  if (authError) {
    console.log(`::warning::check-pb-build: superuser-inloggningen misslyckades (HTTP ${authError?.status ?? '?'}).`);
    output('repo_image', 'unknown');
    return REQUIRE ? 1 : 0;
  }

  const deadline = Date.now() + WAIT_MS;
  let result;
  for (;;) {
    const response = await fetchJson(`${PB_URL}/api/movexum/build`, pb.authStore.token);
    if (response.status === 401) {
      // Containern startades om under väntan — logga in igen.
      await authenticateSuperuserWithRetry(pb, EMAIL, PASSWORD);
    }
    result = classifyPbBuild(response, EXPECTED);
    if (result.state === 'current' || Date.now() >= deadline) break;
    console.log(`Väntar på ny PocketBase-image: ${describePbBuild(result, EXPECTED)} (nytt försök om ${POLL_MS / 1000}s)`);
    await sleep(POLL_MS);
  }

  const live = result.pocketbase || (await liveAdminVersion());
  const wanted = repoPbVersion();
  const repoImage = result.state === 'current' || result.state === 'older' || result.state === 'unmarked';

  console.log(describePbBuild(result, EXPECTED));
  console.log(`PocketBase-version live: ${live || 'okänd'} · repots Dockerfile: ${wanted || 'okänd'}`);
  output('repo_image', repoImage ? 'true' : 'false');
  output('pb_version', live || '');
  // Repots image utan fältet = före hooks-läget, då kördes migrationerna alltid.
  const migrations = repoImage ? result.migrations || 'on' : 'unknown';
  output('pb_migrations', migrations);

  if (!repoImage && live && wanted && compareVersions(live, wanted) > 0) {
    console.log(
      `::warning::Live-PocketBase är NYARE (${live}) än repots image (${wanted}). Byt INTE till repots image ` +
        'förrän versionen är avstämd — en nedgradering kan göra pb_data oläsbar. Ta backup och se § 63.'
    );
  }

  if (result.state === 'current') return 0;
  const message = describePbBuild(result, EXPECTED);
  if (REQUIRE) {
    console.log(`::error::${message}`);
    return 1;
  }
  console.log(`::warning::${message}`);
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.log(`::warning::check-pb-build: oväntat fel (${err?.message || err}).`);
    process.exit(REQUIRE ? 1 : 0);
  });
