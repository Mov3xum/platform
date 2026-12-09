/// <reference path="../pb_data/types.d.ts" />

// "Kom ihåg mig" (CLAUDE.md § 68) — användartokenens livslängd.
//
// En inloggning gäller så länge PocketBase-tokenen gäller. Livslängden var
// PocketBase-standard (5–14 dagar beroende på vilken version som skapade
// kollektionen), så den som kryssat i "Kom ihåg mig" loggades ändå ut efter
// några dagar utan besök. Nu är den 30 dagar — samma tid som den sparade
// cookien (REMEMBER_MAX_AGE_S i apps/web/src/lib/session-token.ts).
//
// Webbappen förnyar tokenen medan plattformen används (/api/auth/refresh), så
// 30 dagar är gränsen för hur länge man kan vara BORTA och fortfarande vara
// inloggad. Sessioner utan "Kom ihåg mig" avslutas av webbappen efter 12
// timmar utan aktivitet, oavsett tokenens livslängd.
//
// Bara `duration` ändras. Tokenhemligheten rörs inte, så ingen loggas ut av
// migrationen. Spegel av USER_AUTH_TOKEN_DURATION_S i
// scripts/security-rules.mjs; setup-via-api.mjs sätter och verify-baseline.mjs
// asserterar samma värde.

const DURATION_S = 2592000; // 30 dagar

migrate(
  (app) => {
    const users = app.findCollectionByNameOrId('users');
    if (Number(users.authToken.duration) === DURATION_S) return;
    users.authToken.duration = DURATION_S;
    app.save(users);
  },
  (_app) => {
    // No-op: en kortare livslängd loggar ut ihågkomna användare i förtid.
  }
);
