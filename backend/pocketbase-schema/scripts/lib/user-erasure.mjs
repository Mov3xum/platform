// CLAUDE.md § 36.2 — radering av användare (GDPR art. 17).
//
// PocketBase vägrar radera en post som refereras av ett OBLIGATORISKT
// relationsfält utan kaskad ("Make sure that the record is not part of a
// required relation reference"). Ett icke-obligatoriskt fält nollas i stället
// automatiskt när användaren raderas, och posten som pekade dit ligger kvar
// (anteckningen, uppdraget, audit-raden, signeringsbeviset …) utan koppling
// till kontot.
//
// Regeln: varje relation till `users` ska vara antingen `cascadeDelete`
// (personlig data som ska bort med kontot) eller valfri. Appen sätter
// fortfarande fältet vid varje skrivning — kravet ligger i koden och i
// createRules, inte i schemat.
//
// Delas av setup-via-api.mjs (rättar), verify-baseline.mjs (fäller deployen)
// och speglas i migration 1700000242.

/**
 * Relationsfält mot `users` som skulle stoppa en radering av ett konto.
 * @param {Array<{ name: string, fields?: any[], schema?: any[] }>} collections
 * @param {string} usersId — `users`-kollektionens id
 * @returns {Array<{ collection: string, field: string }>}
 */
export function userDeletionBlockers(collections, usersId) {
  const out = [];
  for (const col of collections || []) {
    for (const f of col.fields || col.schema || []) {
      if (!f || f.type !== 'relation') continue;
      const target = f.collectionId ?? f.options?.collectionId;
      if (target !== usersId) continue;
      const cascade = f.cascadeDelete ?? f.options?.cascadeDelete;
      if (f.required && !cascade) out.push({ collection: col.name, field: f.name });
    }
  }
  return out.sort((a, b) =>
    a.collection === b.collection ? a.field.localeCompare(b.field) : a.collection.localeCompare(b.collection)
  );
}
