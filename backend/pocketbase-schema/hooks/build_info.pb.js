/// <reference path="../pb_data/types.d.ts" />
// CLAUDE.md § 63 — vilken PocketBase-image kör containern?
//
// Incident 2026-11-25/29: staging- och produktions-PB körde Coolifys
// standard-image (ghcr.io/coollabsio/pocketbase:latest) i stället för repots
// image, så migrationer och hooks nådde aldrig PocketBase — trots "lyckade"
// deployer. CI kunde inte se skillnaden.
//
// Repots image (backend/pocketbase-schema/Dockerfile) bakar in commit-sha:n
// (MOVEXUM_PB_BUILD) och PocketBase-versionen (MOVEXUM_PB_VERSION).
// GET /api/movexum/build returnerar dem, så CI kan vänta tills den NYA imagen
// faktiskt kör (scripts/check-pb-build.mjs). `migrations` säger om
// imagen startades med repots migrationer (MOVEXUM_PB_MIGRATIONS, satt av
// docker-entrypoint.sh: on | off). Svarar endpointen 404 kör
// containern INTE repots image.
//
// Kräver superuser-inloggning: commit och version är intern driftsinformation.
// OBS: PB:s JSVM kör varje hanterare i en isolerad kontext — allt deklareras
// INNE i hanteraren (§ 55.8).

routerAdd(
  'GET',
  '/api/movexum/build',
  (e) => {
    const build = String($os.getenv('MOVEXUM_PB_BUILD') || '').trim();
    const version = String($os.getenv('MOVEXUM_PB_VERSION') || '').trim();
    const migrations = String($os.getenv('MOVEXUM_PB_MIGRATIONS') || '').trim();
    return e.json(200, {
      image: 'movexum',
      build: build || null,
      pocketbase: version || null,
      migrations: migrations === 'on' || migrations === 'off' ? migrations : null
    });
  },
  $apis.requireSuperuserAuth()
);
