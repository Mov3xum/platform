import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  changedRegisterFields,
  mapBolagsform,
  parseStartupRegisterInput,
  registryPrefillFromCompany,
  STARTUP_BOLAGSFORM_VALUES,
  type StartupRegisterField
} from './startup-register';
import type { RegistryCompany } from './types';

function company(over: Partial<RegistryCompany> = {}): RegistryCompany {
  return {
    org_nr: '5595728790',
    isPersonal: false,
    name: 'Exempelbolaget AB',
    startup: {
      bolagsform: 'Privat aktiebolag',
      kommun: 'GÄVLE',
      industri: 'Dataprogrammering',
      sni_code: '62010',
      sni_description: 'Dataprogrammering',
      bolag_status: 'aktiv',
      company_registered_at: '2023-04-12'
    },
    financials: [],
    ownership: [],
    sni: [{ code: '62010', text: 'Dataprogrammering', primary: true }],
    address: { co: 'Kontorshotellet AB', street: 'Storgatan 1', postalCode: '803 20', city: 'Gävle' },
    notes: [],
    ...over
  };
}

test('mapBolagsform: leverantörens text blir ett värde i valfältet', () => {
  assert.equal(mapBolagsform('Aktiebolag'), 'aktiebolag');
  assert.equal(mapBolagsform('Privat aktiebolag'), 'aktiebolag');
  assert.equal(mapBolagsform('Publikt aktiebolag'), 'aktiebolag');
  assert.equal(mapBolagsform('AB'), 'aktiebolag');
  assert.equal(mapBolagsform('Handelsbolag'), 'handelsbolag');
  assert.equal(mapBolagsform('KB'), 'kommanditbolag');
  assert.equal(mapBolagsform('Kommanditbolag'), 'kommanditbolag');
  assert.equal(mapBolagsform('Enskild näringsidkare'), 'enskild_firma');
  assert.equal(mapBolagsform('Ekonomisk förening'), 'ekonomisk_forening');
  assert.equal(mapBolagsform('Bostadsrättsförening'), 'ekonomisk_forening');
  assert.equal(mapBolagsform('Ideell förening'), 'ideell_forening');
});

test('mapBolagsform: okänd form blir "annat", tomt blir inget', () => {
  assert.equal(mapBolagsform('Stiftelse'), 'annat');
  assert.equal(mapBolagsform('  '), undefined);
  assert.equal(mapBolagsform(undefined), undefined);
  assert.equal(mapBolagsform(42), undefined);
});

test('mapBolagsform: ett värde som redan är giltigt lämnas orört', () => {
  for (const v of STARTUP_BOLAGSFORM_VALUES) assert.equal(mapBolagsform(v), v);
});

test('registryPrefillFromCompany: fyller formulärets fält', () => {
  const { values, missing } = registryPrefillFromCompany(company());
  assert.deepEqual(values, {
    name: 'Exempelbolaget AB',
    org_nr: '559572-8790',
    bolagsform: 'aktiebolag',
    company_registered_at: '2023-04-12',
    bolag_status: 'aktiv',
    sni_code: '62010',
    sni_description: 'Dataprogrammering',
    industri: 'Dataprogrammering',
    street_address: 'c/o Kontorshotellet AB, Storgatan 1',
    postal_code: '803 20',
    city: 'Gävle',
    kommun: 'Gävle'
  });
  assert.deepEqual(missing, []);
});

test('registryPrefillFromCompany: det registret inte gav listas och gissas inte', () => {
  const { values, missing } = registryPrefillFromCompany(
    company({ name: undefined, startup: {}, sni: undefined, address: undefined })
  );
  assert.deepEqual(values, { org_nr: '559572-8790' });
  assert.deepEqual(missing, [
    'Bolagsnamn',
    'Bolagsform',
    'Registreringsdatum',
    'Bolagets status',
    'SNI-kod',
    'Bransch',
    'Adress',
    'Kommun'
  ]);
});

test('registryPrefillFromCompany: besöksadressen används när postadress saknas, och orten blir kommun', () => {
  const { values } = registryPrefillFromCompany(
    company({
      startup: { bolagsform: 'Aktiebolag' },
      address: undefined,
      visitingAddress: { street: 'Hamngatan 2', postalCode: '111 47', city: 'Stockholm' }
    })
  );
  assert.equal(values.street_address, 'Hamngatan 2');
  assert.equal(values.city, 'Stockholm');
  assert.equal(values.kommun, 'Stockholm');
});

test('registryPrefillFromCompany: enskild firma får aldrig adress', () => {
  const { values, missing } = registryPrefillFromCompany(
    company({ org_nr: '8001011234', isPersonal: true, startup: { bolagsform: 'Enskild näringsidkare', kommun: 'Gävle' } })
  );
  assert.equal(values.street_address, undefined);
  assert.equal(values.postal_code, undefined);
  assert.equal(values.city, undefined);
  assert.equal(values.bolagsform, 'enskild_firma');
  assert.ok(!missing.includes('Adress'));
});

test('registryPrefillFromCompany: SNI-listans huvudkod går före fältet i grunddata', () => {
  const { values } = registryPrefillFromCompany(
    company({
      startup: { sni_code: '99999', sni_description: 'Gammal' },
      sni: [
        { code: '70220', text: 'Konsultverksamhet avseende företags organisation' },
        { code: '62010', text: 'Dataprogrammering', primary: true }
      ]
    })
  );
  assert.equal(values.sni_code, '62010');
  assert.equal(values.sni_description, 'Dataprogrammering');
  assert.equal(values.industri, 'Dataprogrammering');
});

function reader(fields: Partial<Record<StartupRegisterField, string>>) {
  return (f: StartupRegisterField) => fields[f] ?? '';
}

test('parseStartupRegisterInput: org-nr normaliseras till XXXXXX-XXXX', () => {
  for (const raw of ['5595728790', '559572-8790', ' 559572 8790 ', 'SE559572879001']) {
    const r = parseStartupRegisterInput(reader({ org_nr: raw }));
    assert.ok(r.ok);
    assert.equal(r.values.org_nr, '559572-8790');
  }
});

test('parseStartupRegisterInput: fel längd och fel kontrollsiffra avvisas', () => {
  const short = parseStartupRegisterInput(reader({ org_nr: '55957' }));
  assert.ok(!short.ok);
  assert.match(short.fieldErrors.org_nr ?? '', /10 siffror/);
  const luhn = parseStartupRegisterInput(reader({ org_nr: '559572-8791' }));
  assert.ok(!luhn.ok);
  assert.match(luhn.fieldErrors.org_nr ?? '', /kontrollsiffra/);
});

test('parseStartupRegisterInput: ett orört nummer på bolagskortet godtas som det står', () => {
  const r = parseStartupRegisterInput(reader({ org_nr: '559572-8791' }), { keepOrgNr: '559572-8791' });
  assert.ok(r.ok);
  assert.equal(r.values.org_nr, '559572-8791');
});

test('parseStartupRegisterInput: valfält måste vara värden ur listan', () => {
  const bad = parseStartupRegisterInput(reader({ bolagsform: 'Aktiebolag', bolag_status: 'active' }));
  assert.ok(!bad.ok);
  assert.ok(bad.fieldErrors.bolagsform);
  assert.ok(bad.fieldErrors.bolag_status);
  const good = parseStartupRegisterInput(reader({ bolagsform: 'aktiebolag', bolag_status: 'aktiv' }));
  assert.ok(good.ok);
  assert.equal(good.values.bolagsform, 'aktiebolag');
  assert.equal(good.values.bolag_status, 'aktiv');
});

test('parseStartupRegisterInput: datum tolkas på dagen och ogiltiga avvisas', () => {
  const ok = parseStartupRegisterInput(reader({ company_registered_at: '2024-01-15 00:00:00.000Z', intagsdatum: '2025-03-01' }));
  assert.ok(ok.ok);
  assert.equal(ok.values.company_registered_at, '2024-01-15');
  assert.equal(ok.values.intagsdatum, '2025-03-01');
  assert.equal(ok.values.avslutsdatum, '');
  const bad = parseStartupRegisterInput(reader({ avslutsdatum: '2025-02-30' }));
  assert.ok(!bad.ok);
  assert.ok(bad.fieldErrors.avslutsdatum);
});

test('parseStartupRegisterInput: text plattas och kapas, kryssrutan tolkas', () => {
  const r = parseStartupRegisterInput(
    reader({ street_address: '  Storgatan 1\n vån 2 ', kommun: 'x'.repeat(150), is_regional: '1' })
  );
  assert.ok(r.ok);
  assert.equal(r.values.street_address, 'Storgatan 1 vån 2');
  assert.equal(r.values.kommun.length, 100);
  assert.equal(r.values.is_regional, true);
  const off = parseStartupRegisterInput(reader({}));
  assert.ok(off.ok);
  assert.equal(off.values.is_regional, false);
});

test('changedRegisterFields: bara det som faktiskt ändrats', () => {
  const parsed = parseStartupRegisterInput(
    reader({ org_nr: '559572-8790', kommun: 'Gävle', company_registered_at: '2024-01-15', is_regional: '1' })
  );
  assert.ok(parsed.ok);
  const stored = {
    org_nr: '559572-8790',
    kommun: 'Sandviken',
    company_registered_at: '2024-01-15 00:00:00.000Z',
    is_regional: true
  };
  assert.deepEqual(changedRegisterFields(stored, parsed.values), ['kommun']);
});
