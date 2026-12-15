import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanRegistryAddress,
  formatPostalCode,
  formatRegistryAddress,
  registryAddressLines,
  sameRegistryAddress,
  tidyCity
} from './address';

test('formatPostalCode: svenskt postnummer får mellanslag', () => {
  assert.equal(formatPostalCode('80320'), '803 20');
  assert.equal(formatPostalCode('803 20'), '803 20');
  assert.equal(formatPostalCode('SE-80320'), '803 20');
  assert.equal(formatPostalCode(80320), '803 20');
  // Utländskt/okänt format lämnas som det är.
  assert.equal(formatPostalCode('EC1A 1BB'), 'EC1A 1BB');
  assert.equal(formatPostalCode(''), undefined);
  assert.equal(formatPostalCode({}), undefined);
});

test('tidyCity: versaler görs om, blandad skrivning rörs inte', () => {
  assert.equal(tidyCity('GÄVLE'), 'Gävle');
  assert.equal(tidyCity('UPPLANDS VÄSBY'), 'Upplands Väsby');
  assert.equal(tidyCity('HOK-BY'), 'Hok-By');
  assert.equal(tidyCity('Gävle'), 'Gävle');
  assert.equal(tidyCity('  '), undefined);
});

test('cleanRegistryAddress: kräver gatuadress eller postnummer', () => {
  assert.deepEqual(cleanRegistryAddress({ street: ' Storgatan  1 ', postalCode: '80320', city: 'GÄVLE' }), {
    street: 'Storgatan 1',
    postalCode: '803 20',
    city: 'Gävle'
  });
  // En ensam postort är ingen adress.
  assert.equal(cleanRegistryAddress({ city: 'GÄVLE' }), undefined);
  assert.equal(cleanRegistryAddress(null), undefined);
  assert.equal(cleanRegistryAddress('Storgatan 1'), undefined);
  assert.equal(cleanRegistryAddress([]), undefined);
});

test('cleanRegistryAddress: c/o-prefix tas bort, okända fält släpps, text kapas', () => {
  const a = cleanRegistryAddress({
    co: 'c/o Exempel AB',
    street: 'Box 12\nrad två',
    postalCode: '80320',
    city: 'Gävle',
    personalNumber: '191212121212'
  });
  assert.deepEqual(a, { co: 'Exempel AB', street: 'Box 12 rad två', postalCode: '803 20', city: 'Gävle' });
  const long = cleanRegistryAddress({ street: 'x'.repeat(500) });
  assert.equal(long?.street?.length, 120);
});

test('formatRegistryAddress: en rad', () => {
  assert.equal(
    formatRegistryAddress({ co: 'Exempel AB', street: 'Storgatan 1', postalCode: '803 20', city: 'Gävle' }),
    'c/o Exempel AB, Storgatan 1, 803 20 Gävle'
  );
  assert.equal(formatRegistryAddress({ postalCode: '803 20', city: 'Gävle' }), '803 20 Gävle');
  assert.equal(formatRegistryAddress(undefined), '');
});

test('registryAddressLines: besöksadressen visas bara när den skiljer sig', () => {
  const postal = { street: 'Box 12', postalCode: '801 02', city: 'Gävle' };
  const visiting = { street: 'Storgatan 1', postalCode: '803 20', city: 'Gävle' };
  assert.deepEqual(registryAddressLines(postal, visiting), [
    { label: 'Postadress', text: 'Box 12, 801 02 Gävle' },
    { label: 'Besöksadress', text: 'Storgatan 1, 803 20 Gävle' }
  ]);
  assert.deepEqual(registryAddressLines(visiting, { street: 'STORGATAN 1', postalCode: '80320', city: 'gävle' }), [
    { label: 'Adress', text: 'Storgatan 1, 803 20 Gävle' }
  ]);
  assert.deepEqual(registryAddressLines(undefined, visiting), [{ label: 'Besöksadress', text: 'Storgatan 1, 803 20 Gävle' }]);
  assert.deepEqual(registryAddressLines(undefined, undefined), []);
  assert.equal(sameRegistryAddress(postal, visiting), false);
});
