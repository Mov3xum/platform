import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CONTENT_ITEM_HUMAN_STATUSES,
  CONTENT_ITEM_KINDS,
  CONTENT_ITEM_KIND_LABELS,
  CONTENT_ITEM_SOURCES,
  CONTENT_ITEM_SOURCE_LABELS,
  CONTENT_ITEM_STATUSES,
  CONTENT_ITEM_STATUS_LABELS,
  buildContentSuggestions,
  canTransitionContentItem,
  cleanContentText,
  contentItemForModel,
  contentItemFromSuggestion,
  groupContentInbox,
  newsletterChatPrompt,
  parseContentSourceRef,
  summarizeContentInbox,
  validateContentTipInput,
  type ContentItem
} from './content-items.ts';

const NOW = new Date('2026-12-18T10:00:00Z');

function item(over: Partial<ContentItem> = {}): ContentItem {
  return {
    id: 'c1',
    kind: 'tips',
    source: 'staff',
    status: 'new',
    title: 'Ny coach',
    text: '',
    url: '',
    source_ref: '',
    startup: null,
    submitted_by: 'u1',
    submitter_name: '',
    submitter_email: '',
    campaign: null,
    picked_at: null,
    used_at: null,
    created: '2026-12-10 08:00:00.000Z',
    ...over
  };
}

test('vokabulären har etiketter för varje värde', () => {
  for (const k of CONTENT_ITEM_KINDS) assert.ok(CONTENT_ITEM_KIND_LABELS[k]);
  for (const s of CONTENT_ITEM_STATUSES) assert.ok(CONTENT_ITEM_STATUS_LABELS[s]);
  for (const s of CONTENT_ITEM_SOURCES) assert.ok(CONTENT_ITEM_SOURCE_LABELS[s]);
  assert.ok(!CONTENT_ITEM_HUMAN_STATUSES.includes('used'), '`used` sätts bara av kampanjmotorn');
});

test('ett tips kräver rubrik eller text, rubriken görs av första raden', () => {
  assert.equal(validateContentTipInput({}).ok, false);
  const r = validateContentTipInput({ text: 'Bolaget X har tagit in kapital\nMer om det senare.' });
  assert.ok(r.ok);
  assert.equal(r.value.title, 'Bolaget X har tagit in kapital');
  assert.equal(r.value.text, 'Bolaget X har tagit in kapital\nMer om det senare.');
});

test('länkar: https läggs till, annat protokoll och skräp avvisas', () => {
  const ok = validateContentTipInput({ title: 'Artikel', url: 'breakit.se/artikel/123' });
  assert.ok(ok.ok);
  assert.equal(ok.value.url, 'https://breakit.se/artikel/123');
  const bad = validateContentTipInput({ title: 'Artikel', url: 'javascript:alert(1)' });
  assert.equal(bad.ok, false);
  const empty = validateContentTipInput({ title: 'Artikel', url: '   ' });
  assert.ok(empty.ok && empty.value.url === '');
});

test('personnummer maskas och styrtecken tas bort i text och rubrik', () => {
  const r = validateContentTipInput({ title: 'Kalle 19800101-1234\u0007', text: 'ring 800101-1234\r\n\r\n\r\nhej' });
  assert.ok(r.ok);
  assert.equal(r.value.title, 'Kalle [REDACTED]');
  assert.equal(r.value.text, 'ring [REDACTED]\n\nhej');
  assert.equal(cleanContentText('a'.repeat(5000), 10).length, 10);
});

test('avsändare bara när formuläret tillåter det, e-post formatvalideras', () => {
  const internal = validateContentTipInput({ title: 'T', submitter_name: 'Anna', submitter_email: 'anna@exempel.se' });
  assert.ok(internal.ok && internal.value.submitter_name === '' && internal.value.submitter_email === '');
  const pub = validateContentTipInput({ title: 'T', submitter_name: 'Anna', submitter_email: 'Anna@Exempel.se' }, { allowSubmitter: true });
  assert.ok(pub.ok && pub.value.submitter_email === 'anna@exempel.se' && pub.value.submitter_name === 'Anna');
  const badMail = validateContentTipInput({ title: 'T', submitter_email: 'inte en adress' }, { allowSubmitter: true });
  assert.equal(badMail.ok, false);
});

test('statusövergångar: människan väljer, avfärdar och tar tillbaka — aldrig till eller från använt', () => {
  assert.ok(canTransitionContentItem('new', 'picked'));
  assert.ok(canTransitionContentItem('picked', 'new'));
  assert.ok(canTransitionContentItem('dismissed', 'new'));
  assert.ok(!canTransitionContentItem('new', 'used'));
  assert.ok(!canTransitionContentItem('used', 'new'));
  assert.ok(!canTransitionContentItem('new', 'new'));
});

test('förslag: kommande event inom fönstret och bolagsnytt, aldrig det som redan plockats', () => {
  const s = buildContentSuggestions({
    now: NOW,
    events: [
      { id: 'e1', name: 'Frukostträff', starts_at: '2026-12-22 07:00:00.000Z', location: 'Gävle', description: 'Mingel 19800101-1234' },
      { id: 'e2', name: 'Inställt', starts_at: '2026-12-23 07:00:00.000Z', status: 'cancelled' },
      { id: 'e3', name: 'För långt fram', starts_at: '2027-03-01 07:00:00.000Z' },
      { id: 'e4', name: 'Passerat', starts_at: '2026-12-01 07:00:00.000Z' },
      { id: 'e5', name: 'Redan valt', starts_at: '2026-12-28 07:00:00.000Z' }
    ],
    news: [{ id: 'a1', title: 'Bolaget X tog in kapital', created: '2026-12-15 08:00:00.000Z', startup: 's1', startup_name: 'Bolaget X' }],
    existing: [item({ source_ref: 'event:e5' })]
  });
  assert.deepEqual(
    s.map((x) => x.key),
    ['activity:a1', 'event:e1']
  );
  assert.equal(s[1]!.text, 'Plats: Gävle\nMingel [REDACTED]');
  assert.equal(s[1]!.path, '/inflode/events/e1');
  assert.equal(s[0]!.path, '/startups/s1');
  const row = contentItemFromSuggestion(s[0]!);
  assert.equal(row.kind, 'bolagsnytt');
  assert.equal(row.source_ref, 'activity:a1');
  assert.equal(row.startup, 's1');
});

test('source_ref tolkas strikt', () => {
  assert.deepEqual(parseContentSourceRef('event:abc123'), { kind: 'event', id: 'abc123' });
  assert.equal(parseContentSourceRef('startup:abc'), null);
  assert.equal(parseContentSourceRef('event:../x'), null);
});

test('inkorgen grupperas: nya nyast först, valda i vald ordning, använda bara inom fönstret', () => {
  const g = groupContentInbox(
    [
      item({ id: 'n1', created: '2026-12-10 08:00:00.000Z' }),
      item({ id: 'n2', created: '2026-12-12 08:00:00.000Z' }),
      item({ id: 'p1', status: 'picked', picked_at: '2026-12-13 08:00:00.000Z', created: '2026-12-01 08:00:00.000Z' }),
      item({ id: 'p2', status: 'picked', picked_at: '2026-12-11 08:00:00.000Z', created: '2026-12-09 08:00:00.000Z' }),
      item({ id: 'u1', status: 'used', used_at: '2026-11-01 08:00:00.000Z' }),
      item({ id: 'u2', status: 'used', used_at: '2026-06-01 08:00:00.000Z' }),
      item({ id: 'd1', status: 'dismissed' })
    ],
    NOW
  );
  assert.deepEqual(g.fresh.map((x) => x.id), ['n2', 'n1']);
  assert.deepEqual(g.picked.map((x) => x.id), ['p2', 'p1']);
  assert.deepEqual(g.used.map((x) => x.id), ['u1']);
  assert.deepEqual(g.dismissed.map((x) => x.id), ['d1']);
  assert.deepEqual(summarizeContentInbox([item(), item({ status: 'picked' }), item({ status: 'used' })]), { fresh: 1, picked: 1 });
});

test('modellen får aldrig e-postadressen, men namnet på den som tipsade', () => {
  const m = contentItemForModel(item({ source: 'public', submitted_by: null, submitter_name: 'Anna', submitter_email: 'anna@exempel.se', url: 'https://x.se' }));
  assert.equal(JSON.stringify(m).includes('anna@exempel.se'), false);
  assert.equal(m.submitted_by, 'Anna');
  assert.equal(m.url, 'https://x.se');
  assert.equal(m.source, 'Från tipssidan');
  const staff = contentItemForModel(item({ submitted_by_name: 'Kalle' }));
  assert.equal(staff.submitted_by, 'Kalle');
});

test('chattprompten nämner verktygen och att människan skickar', () => {
  const p = newsletterChatPrompt(3);
  assert.match(p, /read_content_items/);
  assert.match(p, /content_item_ids/);
  assert.match(p, /skickar själv/);
  assert.match(newsletterChatPrompt(1), /den valda posten/);
});
