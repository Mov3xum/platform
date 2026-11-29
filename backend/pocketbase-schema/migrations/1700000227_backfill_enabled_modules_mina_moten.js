/// <reference path="../pb_data/types.d.ts" />

// CLAUDE.md § 36.3 / § 34.6 — backfill av `users.enabled_modules` för den nya
// modulen `mina_moten` (Mina möten — sparade möten som kort). Ett konto vars
// allow-lista sparats innan modulen fanns får den aldrig automatiskt; sidan
// skulle annars finnas men saknas i sidmenyn (samma läxa som 1700000174/180).
// `null`-listor rörs INTE. Idempotent, lägger bara till, bara för roller vars
// standard innehåller modulen (håll i synk med module-access.ts).
//
// GDPR: ingen personuppgift (bara modul-id:n). Riskklass n/a. Ren
// databackfill — inget schema ändras, därför ingen spegling i
// setup-via-api.mjs.

const ROLES_WITH_MODULE = {
  mina_moten: ['admin', 'incubator_lead', 'coach', 'mentor']
};

function readEnabledModules(rec) {
  let raw = null;
  try {
    raw = rec.getString('enabled_modules');
  } catch (e) {
    raw = null;
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : null;
    } catch (e) {
      /* fall through */
    }
  }
  try {
    const v = rec.get('enabled_modules');
    if (v == null) return null;
    const parsed = JSON.parse(JSON.stringify(v));
    return Array.isArray(parsed) ? parsed : null;
  } catch (e) {
    return null;
  }
}

function readRoles(rec) {
  try {
    const roles = rec.getStringSlice('roles');
    return Array.isArray(roles) ? roles : Array.from(roles || []);
  } catch (e) {
    return [];
  }
}

migrate(
  (app) => {
    let users;
    try {
      users = app.findAllRecords('users');
    } catch (e) {
      return;
    }
    for (const rec of users) {
      const stored = readEnabledModules(rec);
      if (!stored) continue;
      const roles = readRoles(rec);
      const next = stored.filter((v) => typeof v === 'string');
      let changed = false;
      for (const moduleId of Object.keys(ROLES_WITH_MODULE)) {
        if (next.includes(moduleId)) continue;
        if (!roles.some((r) => ROLES_WITH_MODULE[moduleId].includes(r))) continue;
        next.push(moduleId);
        changed = true;
      }
      if (!changed) continue;
      try {
        rec.set('enabled_modules', next);
        app.save(rec);
      } catch (e) {
        // best-effort per konto — ett fel ska inte stoppa övriga
      }
    }
  },
  (app) => {
    // Ingen rollback: att ta bort modulen igen skulle även träffa konton där
    // en människa medvetet bockat i den efter migrationen.
  }
);
