import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildModelCatalog, extractModelCards, pickerFamily, type MistralModelCard } from './model-catalog';
import {
  BUILTIN_CATALOG,
  defaultModelId,
  getModelCatalog,
  getModelMeta,
  isAllowedModel,
  modelForTier,
  modelLabel,
  modelPrice,
  resetModelCatalog,
  resolveModelId,
  setModelCatalog,
  visionModelChain
} from './models';
import { contentToText, contentToThinking } from './mistral-content';

const CHAT = { completion_chat: true, function_calling: true };

function card(over: Partial<MistralModelCard> & { id: string }): MistralModelCard {
  return { owned_by: 'mistralai', type: 'base', aliases: [], capabilities: CHAT, ...over };
}

/**
 * Mistrals utbud 2026-12-03 (docs.mistral.ai): Large 4 och Small 4 är
 * aktuella, Medium 3.5 är under avveckling med Large 4 som ersättare, och
 * tredjepartsmodeller + specialister ligger i samma lista.
 */
const LINEUP: MistralModelCard[] = [
  card({
    id: 'mistral-large-4-0',
    aliases: ['mistral-large-4', 'mistral-large-latest'],
    capabilities: { ...CHAT, vision: true }
  }),
  card({
    id: 'mistral-large-latest',
    aliases: ['mistral-large-4', 'mistral-large-4-0'],
    capabilities: { ...CHAT, vision: true }
  }),
  card({
    id: 'mistral-large-2512',
    deprecation: '2027-04-30T12:00:00Z',
    deprecation_replacement_model: 'mistral-large-4-0'
  }),
  card({
    id: 'mistral-medium-3-5',
    aliases: ['mistral-medium-latest'],
    capabilities: { ...CHAT, vision: true },
    deprecation: '2027-04-30T12:00:00Z',
    deprecation_replacement_model: 'mistral-large-4-0'
  }),
  card({
    id: 'mistral-small-2603',
    aliases: ['mistral-small-latest'],
    capabilities: { ...CHAT, vision: true }
  }),
  card({ id: 'ministral-8b-2512', aliases: ['ministral-8b-latest'] }),
  card({ id: 'codestral-2508', aliases: ['codestral-latest'] }),
  card({ id: 'zai-glm-5-3', aliases: ['zai-glm-latest'], owned_by: 'zai-org' }),
  card({ id: 'mistral-ocr-4-1', aliases: ['mistral-ocr-latest'], capabilities: { completion_chat: false } }),
  card({ id: 'mistral-embed', capabilities: { completion_chat: false } }),
  card({ id: 'ft:mistral-small-latest:abc', type: 'fine-tuned', aliases: [] })
];

test('pickerFamily: bara huvudmodellernas alias räknas', () => {
  assert.equal(pickerFamily('mistral-large-latest'), 'large');
  assert.equal(pickerFamily('mistral-ultra-latest'), 'ultra');
  assert.equal(pickerFamily('mistral-ocr-latest'), null);
  assert.equal(pickerFamily('mistral-large-2512'), null);
  assert.equal(pickerFamily('codestral-latest'), null);
  assert.equal(pickerFamily('zai-glm-latest'), null);
});

test('buildModelCatalog: visar aktuella huvudmodeller — inga avvecklade, inga specialister', () => {
  const catalog = buildModelCatalog(LINEUP, '2026-12-03T10:00:00Z');
  assert.ok(catalog);
  assert.deepEqual(
    catalog.models.map((m) => m.id),
    ['mistral-large-latest', 'mistral-small-latest']
  );
  assert.equal(catalog.source, 'mistral');
  const large = catalog.models[0];
  assert.equal(large.label, 'Mistral Large');
  assert.equal(large.version, 'mistral-large-4-0');
  assert.equal(large.supportsVision, true);
  assert.equal(large.priceKnown, true);
});

test('buildModelCatalog: avvecklade modeller pekar på Mistrals angivna ersättare', () => {
  const catalog = buildModelCatalog(LINEUP);
  assert.ok(catalog);
  assert.equal(catalog.replacements['mistral-medium-latest'], 'mistral-large-latest');
  assert.equal(catalog.replacements['mistral-medium-3-5'], 'mistral-large-latest');
  assert.equal(catalog.replacements['mistral-large-2512'], 'mistral-large-latest');
});

test('buildModelCatalog: en ny huvudmodell dyker upp utan kodändring', () => {
  const catalog = buildModelCatalog([
    ...LINEUP,
    card({ id: 'mistral-ultra-2701', aliases: ['mistral-ultra-latest'] })
  ]);
  assert.ok(catalog);
  const ultra = catalog.models.find((m) => m.id === 'mistral-ultra-latest');
  assert.ok(ultra, 'den nya modellen saknas i väljaren');
  assert.equal(ultra.label, 'Mistral Ultra');
  assert.equal(ultra.priceKnown, false);
  // Kända nivåer står först, nya familjer efter.
  assert.equal(catalog.models[0].id, 'mistral-large-latest');
});

test('buildModelCatalog: modell utan verktygsanrop visas inte (chatten kräver verktyg)', () => {
  const catalog = buildModelCatalog([
    ...LINEUP,
    card({ id: 'mistral-nano-latest', capabilities: { completion_chat: true, function_calling: false } })
  ]);
  assert.ok(catalog);
  assert.equal(catalog.models.some((m) => m.id === 'mistral-nano-latest'), false);
});

test('buildModelCatalog: en lista utan aktuella huvudmodeller ger null', () => {
  assert.equal(buildModelCatalog([]), null);
  assert.equal(buildModelCatalog([card({ id: 'mistral-embed', capabilities: {} })]), null);
});

test('extractModelCards: tål både { data: [...] } och en ren lista', () => {
  assert.equal(extractModelCards({ object: 'list', data: LINEUP }).length, LINEUP.length);
  assert.equal(extractModelCards(LINEUP).length, LINEUP.length);
  assert.deepEqual(extractModelCards({ data: [null, 'x', { name: 'utan id' }] }), []);
  assert.deepEqual(extractModelCards(null), []);
});

test('reserven: speglar dagens utbud och innehåller ingen avvecklad modell', () => {
  resetModelCatalog();
  assert.deepEqual(
    BUILTIN_CATALOG.models.map((m) => m.id),
    ['mistral-large-latest', 'mistral-small-latest']
  );
  assert.equal(isAllowedModel('pixtral-large-latest'), false);
  assert.equal(isAllowedModel('mistral-medium-latest'), false);
});

test('setModelCatalog: en tom lista ersätter aldrig det som fanns', () => {
  resetModelCatalog();
  setModelCatalog({ models: [], replacements: {}, source: 'mistral' });
  assert.equal(getModelCatalog(), BUILTIN_CATALOG);
});

test('resolveModelId: aktuellt id behålls, avvecklat byts, okänt avvisas', () => {
  resetModelCatalog();
  assert.equal(resolveModelId('mistral-small-latest'), 'mistral-small-latest');
  assert.equal(resolveModelId('mistral-medium-latest'), 'mistral-large-latest');
  // Finns inte ens i Mistrals lista längre: samma nivå i dagens utbud.
  assert.equal(resolveModelId('pixtral-large-latest'), 'mistral-large-latest');
  assert.equal(resolveModelId('mistral-small-2506'), 'mistral-small-latest');
  assert.equal(resolveModelId('gpt-4'), undefined);
  assert.equal(resolveModelId(''), undefined);
  assert.equal(resolveModelId(null), undefined);
});

test('modelForTier / standardmodell / bildkedja följer katalogen', () => {
  resetModelCatalog();
  assert.equal(modelForTier('small'), 'mistral-small-latest');
  assert.equal(modelForTier('medium'), 'mistral-large-latest');
  assert.equal(defaultModelId(), 'mistral-large-latest');
  assert.deepEqual(visionModelChain(), ['mistral-large-latest', 'mistral-small-latest']);
  assert.equal(getModelMeta('pixtral-large-latest').id, 'mistral-large-latest');
});

test('modelLabel: aktuell etikett, läsbart namn för äldre alias, annars id', () => {
  const models = BUILTIN_CATALOG.models;
  assert.equal(modelLabel('mistral-large-latest', models), 'Mistral Large');
  assert.equal(modelLabel('pixtral-large-latest', models), 'Pixtral Large');
  assert.equal(modelLabel('mistral-medium-latest', models), 'Mistral Medium');
  assert.equal(modelLabel('mistral-small-2506', models), 'mistral-small-2506');
  assert.equal(modelLabel(undefined, models), '');
});

test('modelPrice: en pristabell — okänd modell blir aldrig gratis', () => {
  assert.deepEqual(modelPrice('mistral-large-latest'), { price: [0.7, 2.1], known: true });
  assert.deepEqual(modelPrice('mistral-small-latest'), { price: [0.15, 0.6], known: true });
  assert.deepEqual(modelPrice('mistral-embed'), { price: [0.1, 0], known: true });
  const unknown = modelPrice('mistral-ultra-latest');
  assert.equal(unknown.known, false);
  assert.ok(unknown.price[0] > 0 && unknown.price[1] > 0);
  // Röstmodeller utan egen rad prissätts som den minsta, inte som en huvudmodell.
  assert.deepEqual(modelPrice('voxtral-mini-transcribe-3').price, [0.04, 0.04]);
});

test('contentToText: sträng, lista av delar och resonemang som aldrig visas', () => {
  assert.equal(contentToText('hej'), 'hej');
  assert.equal(contentToText(null), '');
  assert.equal(
    contentToText([
      { type: 'thinking', thinking: [{ type: 'text', text: 'hemligt resonemang' }] },
      { type: 'text', text: 'Svaret ' },
      { type: 'text', text: 'är 42.' }
    ]),
    'Svaret är 42.'
  );
});

test('contentToThinking: bara resonemangsdelarna, som sträng eller lista', () => {
  assert.equal(contentToThinking('hej'), '');
  assert.equal(
    contentToThinking([
      { type: 'thinking', thinking: [{ type: 'text', text: 'Jag hämtar ' }, { type: 'text', text: 'bolagen.' }] },
      { type: 'text', text: 'Svar' }
    ]),
    'Jag hämtar bolagen.'
  );
  assert.equal(contentToThinking([{ type: 'thinking', thinking: 'direkt' }]), 'direkt');
});
