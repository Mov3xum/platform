import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyComplexity,
  modelChainForTier,
  routeChatModels
} from './model-router';
import {
  AVAILABLE_MODELS,
  RETIRED_MODELS,
  isAllowedModel,
  isModelUnavailableError,
  isRetiredModel,
  modelSupportsVision,
  resolveModelChain,
  resolveModelId
} from './models';

test('classifyComplexity: enkel hälsning/uppslag → low', () => {
  assert.equal(classifyComplexity('hej'), 'low');
  assert.equal(classifyComplexity('visa bolaget Enava'), 'low');
});

test('classifyComplexity: aggregat-ord → medium', () => {
  assert.equal(classifyComplexity('hur många bolag finns det'), 'medium');
  assert.equal(classifyComplexity('lista vilka som gjort kapitalrundor'), 'medium');
});

test('classifyComplexity: analys/rapport/dokument → high', () => {
  assert.equal(classifyComplexity('analysera portföljens risker'), 'high');
  assert.equal(classifyComplexity('gör en powerpoint om Q2'), 'high');
  assert.equal(classifyComplexity('jämför bolagens omsättning och förklara varför'), 'high');
});

test('classifyComplexity: lång fråga lyfts till minst medium', () => {
  const long = 'kan du gå igenom '.repeat(25);
  assert.notEqual(classifyComplexity(long), 'low');
});

test('classifyComplexity: vald agent eller djup tråd → minst medium', () => {
  assert.equal(classifyComplexity('hej', { hasAgent: true }), 'medium');
  assert.equal(classifyComplexity('hej', { historyTurns: 10 }), 'medium');
});

test('modelChainForTier: rätt startmodell per tier, faller uppåt + small sist', () => {
  assert.equal(modelChainForTier('low')[0], 'mistral-small-latest');
  assert.equal(modelChainForTier('medium')[0], 'mistral-medium-latest');
  assert.equal(modelChainForTier('high')[0], 'mistral-large-latest');
  // Alla kedjor innehåller small som sista utväg (resiliens vid 429).
  for (const t of ['low', 'medium', 'high'] as const) {
    assert.ok(modelChainForTier(t).includes('mistral-small-latest'));
  }
});

test('routeChatModels: bilder → vision-kedja oavsett text', () => {
  assert.deepEqual(routeChatModels({ hasImages: true, message: 'analysera allt' }), [
    'mistral-medium-latest',
    'mistral-large-latest',
    'mistral-small-latest'
  ]);
});

test('routeChatModels: vision-kedjan består bara av registrerade vision-modeller', () => {
  for (const m of routeChatModels({ hasImages: true })) {
    assert.ok(isAllowedModel(m), `${m} saknas i modellregistret`);
    assert.ok(modelSupportsVision(m), `${m} saknar vision`);
  }
});

test('routeChatModels: bifogade filer → minst Medium även för en kort fråga', () => {
  assert.equal(routeChatModels({ message: 'hej', hasAttachments: true })[0], 'mistral-medium-latest');
});

test('routeChatModels: textfråga route:ar på komplexitet', () => {
  assert.equal(routeChatModels({ message: 'hej' })[0], 'mistral-small-latest');
  assert.equal(routeChatModels({ message: 'analysera portföljen' })[0], 'mistral-large-latest');
});

test('routeChatModels: uttryckligt modellval blir startpunkt med kedjan som fallback', () => {
  const chain = routeChatModels({
    message: 'analysera portföljens risker',
    preferredModel: 'mistral-small-latest'
  });
  assert.equal(chain[0], 'mistral-small-latest');
  // Tier-kedjan (large → medium → small) behålls som fallback utan dubbletter.
  assert.deepEqual(chain, ['mistral-small-latest', 'mistral-large-latest', 'mistral-medium-latest']);
});

test('routeChatModels: okänt modell-id ignoreras → automatiskt val', () => {
  assert.deepEqual(
    routeChatModels({ message: 'hej', preferredModel: 'gpt-4' }),
    routeChatModels({ message: 'hej' })
  );
});

test('routeChatModels: bilder + vald vision-modell → den valda först', () => {
  // Alla registrerade modeller läser bilder → den valda går först, resten av
  // vision-kedjan behålls som reserv utan dubbletter.
  assert.deepEqual(routeChatModels({ hasImages: true, preferredModel: 'mistral-large-latest' }), [
    'mistral-large-latest',
    'mistral-medium-latest',
    'mistral-small-latest'
  ]);
  assert.deepEqual(routeChatModels({ hasImages: true, preferredModel: 'mistral-small-latest' }), [
    'mistral-small-latest',
    'mistral-medium-latest',
    'mistral-large-latest'
  ]);
});

test('modellregistret: alla valbara modeller läser bilder (Pixtral behövs inte)', () => {
  for (const m of AVAILABLE_MODELS) {
    assert.ok(m.supportsVision, `${m.id} saknar bildstöd`);
    assert.ok(!/pixtral/i.test(m.id), `${m.id} är pensionerad hos Mistral`);
  }
});

test('pensionerade modeller: inte valbara, men byts mot en registrerad ersättare', () => {
  for (const [retired, replacement] of Object.entries(RETIRED_MODELS)) {
    assert.equal(isAllowedModel(retired), false, `${retired} får inte vara valbar`);
    assert.ok(isRetiredModel(retired));
    assert.ok(isAllowedModel(replacement), `${replacement} saknas i registret`);
    assert.ok(modelSupportsVision(replacement), `${replacement} måste läsa bilder`);
    assert.equal(resolveModelId(retired), replacement);
  }
  // Registrerade och okända id:n lämnas orörda.
  assert.equal(resolveModelId('mistral-large-latest'), 'mistral-large-latest');
  assert.equal(resolveModelId('gpt-4'), 'gpt-4');
  assert.equal(resolveModelId(''), '');
  assert.equal(isRetiredModel('toString'), false);
});

test('resolveModelChain: ersätter pensionerade id:n och tar bort dubbletter', () => {
  assert.deepEqual(resolveModelChain(['pixtral-large-latest', 'mistral-medium-latest']), [
    'mistral-medium-latest'
  ]);
  assert.deepEqual(
    resolveModelChain(['pixtral-large-latest', 'mistral-large-latest', 'mistral-medium-latest']),
    ['mistral-medium-latest', 'mistral-large-latest']
  );
  assert.deepEqual(resolveModelChain([]), []);
});

test('routeChatModels: sparat Pixtral-val → ersättaren först (med och utan bilder)', () => {
  assert.equal(
    routeChatModels({ message: 'hej', preferredModel: 'pixtral-large-latest' })[0],
    'mistral-medium-latest'
  );
  const withImages = routeChatModels({ hasImages: true, preferredModel: 'pixtral-large-latest' });
  assert.equal(withImages[0], 'mistral-medium-latest');
  for (const m of withImages) assert.ok(isAllowedModel(m));
});

test('isModelUnavailableError: Mistrals svar för ett pensionerat/okänt modell-id', () => {
  // Mistrals faktiska form: 400 + type invalid_model (Model lifecycle policy).
  assert.ok(
    isModelUnavailableError({
      status: 400,
      code: '1500',
      rawBody:
        '{"object":"error","message":"Invalid model: pixtral-large-latest","type":"invalid_model","param":null,"code":"1500"}'
    })
  );
  assert.ok(isModelUnavailableError({ status: 404, rawBody: '{"message":"Model not found"}' }));
  assert.ok(isModelUnavailableError({ status: 400, code: 'invalid_model' }));
  assert.ok(
    isModelUnavailableError({ status: 400, rawBody: 'The model `x` does not exist or has been retired' })
  );
});

test('isModelUnavailableError: andra fel byter INTE modell', () => {
  // Fel i begäran (t.ex. för lång prompt, ogiltigt verktygsschema).
  assert.equal(
    isModelUnavailableError({ status: 400, rawBody: '{"message":"Invalid request: tools[3] schema"}' }),
    false
  );
  assert.equal(isModelUnavailableError({ status: 422, rawBody: 'invalid_model' }), false);
  // Auth och kapacitet hanteras på annat håll.
  assert.equal(isModelUnavailableError({ status: 401, rawBody: 'Unauthorized' }), false);
  assert.equal(isModelUnavailableError({ status: 429, rawBody: 'rate limit' }), false);
  assert.equal(isModelUnavailableError({ status: 500, rawBody: 'invalid_model' }), false);
  assert.equal(isModelUnavailableError({}), false);
});
