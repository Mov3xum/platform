/**
 * Ren logik för att avgöra VILKEN PocketBase-image en container kör
 * (CLAUDE.md § 63). Ingen IO — enhetstestad i ../pb-build.test.mjs.
 *
 * Repots image (backend/pocketbase-schema/Dockerfile) svarar på
 * GET /api/movexum/build (hooks/build_info.pb.js) med commit-sha:n den byggdes
 * från. Coolifys standard-image (ghcr.io/coollabsio/pocketbase) har inte
 * hooken och svarar 404 — då når repots migrationer och hooks aldrig PB.
 */

/** @typedef {'current'|'older'|'unmarked'|'stock'|'unreachable'} PbBuildState */

/**
 * @param {{ status: number, body?: unknown }} response svaret från /api/movexum/build
 * @param {string} [expected] commit-sha som deployen förväntar sig ('' = vilken som helst)
 * @returns {{ state: PbBuildState, build: string|null, pocketbase: string|null, migrations: 'on'|'off'|null }}
 */
export function classifyPbBuild(response, expected = '') {
  const status = Number(response?.status || 0);
  const body = response?.body && typeof response.body === 'object' ? response.body : {};
  const build = typeof body.build === 'string' && body.build.trim() ? body.build.trim() : null;
  const pocketbase =
    typeof body.pocketbase === 'string' && body.pocketbase.trim() ? body.pocketbase.trim() : null;
  // Migrationsläget (docker-entrypoint.sh). Saknas fältet är det en image
  // från före hooks-läget: den körde alltid migrationerna.
  const migrations = body.migrations === 'on' || body.migrations === 'off' ? body.migrations : null;

  if (status === 404) return { state: 'stock', build: null, pocketbase: null, migrations: null };
  if (status !== 200 || body.image !== 'movexum') return { state: 'unreachable', build, pocketbase, migrations };
  if (!build || build === 'local') return { state: 'unmarked', build, pocketbase, migrations };
  const want = String(expected || '').trim();
  if (!want || sameCommit(build, want)) return { state: 'current', build, pocketbase, migrations };
  return { state: 'older', build, pocketbase, migrations };
}

/** Två commit-referenser är samma om den kortare är prefix till den längre (minst 7 tecken). */
export function sameCommit(a, b) {
  const x = String(a || '').trim().toLowerCase();
  const y = String(b || '').trim().toLowerCase();
  if (x.length < 7 || y.length < 7) return false;
  return x.length <= y.length ? y.startsWith(x) : x.startsWith(y);
}

/** Sökvägen till admin-UI:ts huvudskript i /_/-sidans HTML (null om den saknas). */
export function findAdminScriptPath(html) {
  const match = /(?:src|href)="(?:\.\/|\/_\/)?(assets\/[^"]+\.js)"/.exec(String(html || ''));
  return match ? match[1] : null;
}

/** PocketBase-versionen ur admin-UI:ts JS ("PocketBase v0.23.4"), annars null. */
export function parsePbVersionFromAdminJs(js) {
  const match = /PocketBase v(\d+\.\d+\.\d+)/.exec(String(js || ''));
  return match ? match[1] : null;
}

/** Jämför två versionssträngar "x.y.z". Negativ = a äldre, 0 = lika, positiv = a nyare. */
export function compareVersions(a, b) {
  const pa = String(a || '').split('.').map((n) => Number(n) || 0);
  const pb = String(b || '').split('.').map((n) => Number(n) || 0);
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Svensk förklaring av läget, för CI-loggen. */
export function describePbBuild(result, expected = '') {
  switch (result.state) {
    case 'current':
      return `PocketBase kör repots image (commit ${short(result.build)}, PocketBase ${result.pocketbase || '?'}, ${migrationsLabel(result.migrations)}).`;
    case 'older':
      return `PocketBase kör repots image men en äldre commit (${short(result.build)}, väntade ${short(expected)}).`;
    case 'unmarked':
      return 'PocketBase kör repots image men utan byggmarkör (byggd lokalt eller före CLAUDE.md § 63).';
    case 'stock':
      return (
        'PocketBase kör INTE repots image (GET /api/movexum/build svarar 404): repots migrationer och hooks ' +
        'når inte PocketBase. Byt imagen i Coolify enligt docs/incidents/2026-11-25-staging-deploy-blocked.md (§ 63).'
      );
    default:
      return 'Kunde inte läsa PocketBase-imagens byggmarkör.';
  }
}

function short(sha) {
  const s = String(sha || '');
  return s ? s.slice(0, 7) : '?';
}

/** Läsbar etikett för migrationsläget. */
export function migrationsLabel(migrations) {
  if (migrations === 'off') return 'migrationer av — bara hooks';
  if (migrations === 'on') return 'migrationer på';
  return 'migrationsläge okänt';
}
