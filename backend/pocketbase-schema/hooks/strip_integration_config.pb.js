/// <reference path="../pb_data/types.d.ts" />

// Defense-in-depth: scrub the encrypted-credentials blob from any
// tenant_integrations API response so it can never leak via the
// public REST surface even if a future RLS rule weakens.
//
// Undantag: superusern. Webbappens server läser nycklarna med den cachade
// superuser-klienten över samma REST-API (lib/integrations/credentials.ts),
// och hooken gäller även de svaren — utan undantaget kom `config` tillbaka
// som null, och varje synk och uppslag föll på "inga sparade nycklar" så
// snart PocketBase körde repots hooks (§ 63). Kan anroparen inte avgöras
// strippas fältet (fail-closed).

onRecordEnrich((e) => {
  let superuser = false;
  try {
    superuser = !!(e.requestInfo && e.requestInfo.hasSuperuserAuth && e.requestInfo.hasSuperuserAuth());
  } catch (_) {
    superuser = false;
  }
  if (!superuser && e.record && typeof e.record.set === 'function') {
    e.record.set('config', null);
  }
  e.next();
}, 'tenant_integrations');
