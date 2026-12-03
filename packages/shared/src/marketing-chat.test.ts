import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EmailBlock } from './email-campaigns.ts';
import type { SurveyQuestion } from './survey.ts';
import {
  applyEmailBlockOps,
  chatWorkItemBlock,
  chatWorkItemFromHref,
  chatWorkItemHref,
  cleanRecordIds,
  emailBlocksForModel,
  mergeSurveyQuestions,
  parseChatWorkItem,
  summarizeEmailAudience
} from './marketing-chat.ts';

const BLOCKS: EmailBlock[] = [
  { id: 'img', type: 'image', url: '/api/public/e/bild/abc123def456ghi/foto.jpg', alt: 'Frukost', href: '' },
  { id: 'h1', type: 'heading', text: 'Frukostmöte' },
  { id: 'ev', type: 'event_details' },
  { id: 'p1', type: 'paragraph', text: 'Hej {{förnamn|du}}!' },
  { id: 'rs', type: 'rsvp' }
];

test('replace behåller blockets id och byter bara innehållet', () => {
  const res = applyEmailBlockOps(BLOCKS, [{ op: 'replace', position: 4, block: { type: 'paragraph', text: 'Varmt välkommen!' } }]);
  assert.ok(res.ok);
  assert.equal(res.blocks.length, 5);
  assert.deepEqual(res.blocks[3], { id: 'p1', type: 'paragraph', text: 'Varmt välkommen!' });
  assert.match(res.changes[0]!, /block 4 \(text\)/);
});

test('en bild utan angiven adress behåller den uppladdade bilden', () => {
  const res = applyEmailBlockOps(BLOCKS, [{ op: 'replace', position: 1, block: { type: 'image', alt: 'Ny bildtext' } }]);
  assert.ok(res.ok);
  const img = res.blocks[0] as Extract<EmailBlock, { type: 'image' }>;
  assert.equal(img.url, '/api/public/e/bild/abc123def456ghi/foto.jpg');
  assert.equal(img.alt, 'Ny bildtext');
});

test('insert, append, move och remove räknar positioner på aktuell lista', () => {
  const res = applyEmailBlockOps(BLOCKS, [
    { op: 'insert', position: 2, block: { type: 'paragraph', text: 'Ingress' } },
    { op: 'append', block: { type: 'signature', name: '{{avsändare}}', title: 'Movexum' } },
    { op: 'move', position: 7, to: 1 },
    { op: 'remove', position: 2 }
  ]);
  assert.ok(res.ok);
  assert.deepEqual(
    res.blocks.map((b) => b.type),
    ['signature', 'paragraph', 'heading', 'event_details', 'paragraph', 'rsvp']
  );
});

test('första felet avbryter allt', () => {
  const res = applyEmailBlockOps(BLOCKS, [
    { op: 'remove', position: 2 },
    { op: 'replace', position: 9, block: { type: 'paragraph', text: 'x' } }
  ]);
  assert.equal(res.ok, false);
  assert.match((res as { error: string }).error, /Operation 2: block 9 finns inte/);
});

test('okänd blocktyp, ogiltig knapplänk och tom text avvisas med orsak', () => {
  const unknown = applyEmailBlockOps(BLOCKS, [{ op: 'append', block: { type: 'video', url: 'https://x.se' } }]);
  assert.equal(unknown.ok, false);
  assert.match((unknown as { error: string }).error, /okänd blocktyp "video"/);
  const badUrl = applyEmailBlockOps(BLOCKS, [{ op: 'append', block: { type: 'button', label: 'Läs mer', url: 'javascript:alert(1)' } }]);
  assert.equal(badUrl.ok, false);
  assert.match((badUrl as { error: string }).error, /länk är ogiltig/);
  const empty = applyEmailBlockOps(BLOCKS, [{ op: 'replace', position: 2, block: { type: 'heading', text: '  ' } }]);
  assert.equal(empty.ok, false);
  const placeholder = applyEmailBlockOps(BLOCKS, [{ op: 'append', block: { type: 'button', label: 'Svara', url: '{{utvärdering.länk}}' } }]);
  assert.ok(placeholder.ok);
});

test('replace_all för över en uppladdad bild till första bildblocket utan adress', () => {
  const res = applyEmailBlockOps(BLOCKS, [
    {
      op: 'replace_all',
      blocks: [
        { type: 'heading', text: 'Nytt upplägg' },
        { type: 'image', alt: '' },
        { type: 'paragraph', text: 'Text' }
      ]
    }
  ]);
  assert.ok(res.ok);
  assert.equal(res.blocks.length, 3);
  assert.equal((res.blocks[1] as { url: string }).url, '/api/public/e/bild/abc123def456ghi/foto.jpg');
  assert.equal(new Set(res.blocks.map((b) => b.id)).size, 3);
});

test('modellen ser numrerade block utan id och utan bildens adress', () => {
  const view = emailBlocksForModel(BLOCKS);
  assert.equal(view[0]!.position, 1);
  assert.equal('id' in view[0]!, false);
  assert.equal(view[0]!.has_image, true);
  assert.doesNotMatch(String(view[0]!.url), /api\/public/);
  assert.equal(view[3]!.text, 'Hej {{förnamn|du}}!');
});

test('mottagarsammanfattningen bär bara antal', () => {
  const s = summarizeEmailAudience({ list: 'everyone', keys: ['c:a', 'c:b', 'u:x', 's:y'], event_group: 'unanswered' });
  assert.deepEqual(s, { contacts: 2, users: 1, startups: 1, event_group: 'unanswered', total_selected: 4 });
});

test('cleanRecordIds släpper skräp och dubbletter', () => {
  assert.deepEqual(cleanRecordIds(['abc', 'c:abc', ' def ', 'a b', 42, 'x'.repeat(70)]), ['abc', 'def']);
  assert.deepEqual(cleanRecordIds('abc'), []);
});

const QUESTIONS: SurveyQuestion[] = [
  { id: 'helhet', type: 'rating', prompt: 'Helhetsbetyg', required: true },
  { id: 'rekommendera', type: 'nps', prompt: 'Skulle du rekommendera oss?', required: false }
];

test('enkätfrågor behåller sitt id via id eller oförändrad frågetext', () => {
  const merged = mergeSurveyQuestions(QUESTIONS, [
    { id: 'helhet', type: 'rating', prompt: 'Vad tyckte du som helhet?' },
    { type: 'nps', prompt: 'skulle du rekommendera oss?' },
    { id: 'pahittat', type: 'short_text', prompt: 'Vad saknade du?' },
    { id: 'helhet', type: 'rating', prompt: 'Dubblett' }
  ]) as Array<Record<string, unknown>>;
  assert.equal(merged[0]!.id, 'helhet');
  assert.equal(merged[1]!.id, 'rekommendera');
  assert.equal('id' in merged[2]!, false);
  assert.equal('id' in merged[3]!, false);
});

test('bara kampanjer och enkäter öppnas i panelen', () => {
  assert.deepEqual(chatWorkItemFromHref('/inflode/kampanjer/abc123'), { kind: 'campaign', id: 'abc123' });
  assert.deepEqual(chatWorkItemFromHref('/inflode/utvardering/xyz789?vy=resultat'), { kind: 'survey', id: 'xyz789' });
  assert.equal(chatWorkItemFromHref('/inflode/kampanjer/ny'), null);
  assert.equal(chatWorkItemFromHref('/inflode/utvardering/new'), null);
  assert.equal(chatWorkItemFromHref('/inflode/kampanjer'), null);
  assert.equal(chatWorkItemFromHref('/inflode/events/abc'), null);
  assert.equal(chatWorkItemFromHref('https://evil.example/inflode/kampanjer/abc'), null);
  assert.equal(chatWorkItemFromHref(null), null);
  assert.equal(chatWorkItemHref({ kind: 'survey', id: 'xyz' }), '/inflode/utvardering/xyz');
});

test('öppet-i-panelen från klienten godtas bara i rätt form', () => {
  assert.deepEqual(parseChatWorkItem({ kind: 'campaign', id: 'abc_1' }), { kind: 'campaign', id: 'abc_1' });
  assert.equal(parseChatWorkItem({ kind: 'event', id: 'abc' }), null);
  assert.equal(parseChatWorkItem({ kind: 'campaign', id: 'a b"; drop' }), null);
  assert.equal(parseChatWorkItem('campaign'), null);
  assert.match(chatWorkItemBlock({ kind: 'campaign', id: 'abc' }), /campaign_id=abc/);
  assert.equal(chatWorkItemBlock(null), '');
});
