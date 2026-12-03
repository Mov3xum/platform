import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSignatureHtml,
  buildSignatureText,
  cleanSignatureInput,
  displayUrl,
  signatureDocument
} from './email-signature';

const RAW = {
  name: ' Kim  Kommunikatör ',
  title: 'Kommunikatör',
  organization: 'Movexum',
  phone: '070-123 45 67',
  email: 'kim@exempel.se',
  website: 'movexum.se',
  linkedin: 'linkedin.com/in/kim',
  booking: ''
};

test('uppgifterna tvättas: blanksteg, länkar och telefon', () => {
  const { fields, errors } = cleanSignatureInput(RAW);
  assert.deepEqual(errors, {});
  assert.equal(fields.name, 'Kim Kommunikatör');
  assert.equal(fields.phoneHref, 'tel:0701234567');
  assert.equal(fields.websiteHref, 'https://movexum.se/');
  assert.equal(fields.website, 'movexum.se');
  assert.equal(fields.linkedin, 'https://linkedin.com/in/kim');
  assert.equal(cleanSignatureInput({ ...RAW, phone: '+46 70 123 45 67' }).fields.phoneHref, 'tel:+46701234567');
  assert.equal(displayUrl('https://www.movexum.se/om/'), 'movexum.se/om');
});

test('ogiltiga fält ger fel och hamnar aldrig i signaturen', () => {
  const { fields, errors } = cleanSignatureInput({
    name: '',
    phone: 'ring mig <b>',
    email: 'inte en adress',
    website: 'javascript:alert(1)',
    linkedin: 'bara text'
  });
  assert.ok(errors.name && errors.phone && errors.email && errors.website && errors.linkedin);
  assert.equal(fields.phone, '');
  assert.equal(fields.email, '');
  assert.equal(fields.websiteHref, '');
  assert.equal(fields.linkedin, '');
});

test('fullständig signatur: alla rader, länkar och logotyp', () => {
  const { fields } = cleanSignatureInput(RAW);
  const html = buildSignatureHtml(fields, { variant: 'full', logoSrc: 'data:image/png;base64,AAAA' });
  assert.match(html, /^<table /);
  assert.match(html, />Kim Kommunikatör</);
  assert.match(html, /href="tel:0701234567"/);
  assert.match(html, /href="mailto:kim@exempel\.se"/);
  assert.match(html, /href="https:\/\/movexum\.se\/"[^>]*>movexum\.se</);
  assert.match(html, />LinkedIn</);
  assert.match(html, /<img src="data:image\/png;base64,AAAA" width="112"/);
  // Alt-texten är organisationens namn — logotypen är en bild, aldrig ordbilden i text (§ 66).
  assert.match(html, /alt="Movexum"/);
  // Måtten följer logotypens proportioner när de skickas med.
  const sized = buildSignatureHtml(fields, { variant: 'full', logoSrc: 'data:image/png;base64,AAAA', logoWidth: 44, logoHeight: 44 });
  assert.match(sized, /width="44" height="44"/);
  // Nunito Sans först, systemtypsnitt som reserv; färgerna ur paletten.
  assert.match(html, /font-family:'Nunito Sans',Arial/);
  assert.match(html, /color:#121212/);
});

test('kort signatur: namn, titel och organisation, telefon — inga länkar eller logotyp', () => {
  const { fields } = cleanSignatureInput(RAW);
  const html = buildSignatureHtml(fields, { variant: 'short', logoSrc: 'data:image/png;base64,AAAA' });
  assert.match(html, />Kommunikatör, Movexum</);
  assert.match(html, /tel:0701234567/);
  assert.doesNotMatch(html, /mailto:|<img|LinkedIn/);
  assert.equal(buildSignatureText(fields, { variant: 'short' }), 'Kim Kommunikatör\nKommunikatör, Movexum\n070-123 45 67');
});

test('all text escapas och bara säkra bildkällor släpps igenom', () => {
  const { fields } = cleanSignatureInput({ ...RAW, name: '<script>alert(1)</script>', title: '"VD" & grundare' });
  const html = buildSignatureHtml(fields, { variant: 'full', logoSrc: 'javascript:alert(1)' });
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /&quot;VD&quot; &amp; grundare/);
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(buildSignatureHtml(fields, { variant: 'full', logoSrc: 'data:image/svg+xml;base64,AAAA' }), /<img/);
});

test('ren text och engelska etiketter', () => {
  const { fields } = cleanSignatureInput({ ...RAW, booking: 'https://exempel.se/boka' });
  const text = buildSignatureText(fields, { variant: 'full', lang: 'en' });
  assert.deepEqual(text.split('\n'), [
    'Kim Kommunikatör',
    'Kommunikatör',
    'Movexum',
    '070-123 45 67',
    'kim@exempel.se',
    'movexum.se',
    'LinkedIn: https://linkedin.com/in/kim',
    'Book a meeting: https://exempel.se/boka'
  ]);
  assert.match(buildSignatureHtml(fields, { variant: 'full', lang: 'en' }), />Book a meeting</);
  assert.match(signatureDocument('<table></table>', 'en'), /^<!DOCTYPE html><html lang="en">/);
});
