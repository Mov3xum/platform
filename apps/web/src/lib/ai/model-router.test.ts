import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyComplexity,
  modelChainForTier,
  routeChatModels
} from './model-router';
import {
  describeModel,
  isAllowedModel,
  modelSupportsVision,
  resetModelCatalog,
  setModelCatalog,
  type ModelCatalog
} from './models';

// Routern läser modellerna ur katalogen. Testerna kör mot två lägen:
// alla tre nivåer finns, respektive dagens utbud där Medium är avvecklad.
function catalog(families: Array<[string, boolean]>): ModelCatalog {
  return {
    models: families.map(([family, vision]) =>
      describeModel({ id: `mistral-${family}-latest`, family, supportsVision: vision })
    ),
    replacements: {},
    source: 'mistral'
  };
}
const THREE_TIERS = catalog([
  ['large', false],
  ['medium', true],
  ['small', false]
]);
const NO_MEDIUM = catalog([
  ['large', true],
  ['small', true]
]);
function withCatalog(c: ModelCatalog, fn: () => void): void {
  setModelCatalog(c);
  try {
    fn();
  } finally {
    resetModelCatalog();
  }
}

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

test('modelChainForTier: rätt startmodell per nivå, small som sista utväg', () => {
  withCatalog(THREE_TIERS, () => {
    assert.equal(modelChainForTier('low')[0], 'mistral-small-latest');
    assert.equal(modelChainForTier('medium')[0], 'mistral-medium-latest');
    assert.equal(modelChainForTier('high')[0], 'mistral-large-latest');
    for (const t of ['low', 'medium', 'high'] as const) {
      assert.ok(modelChainForTier(t).includes('mistral-small-latest'));
    }
  });
});

test('modelChainForTier: avvecklad Medium ersätts av Large — aldrig ett id utanför katalogen', () => {
  withCatalog(NO_MEDIUM, () => {
    assert.deepEqual(modelChainForTier('medium'), ['mistral-large-latest', 'mistral-small-latest']);
    assert.deepEqual(modelChainForTier('high'), ['mistral-large-latest', 'mistral-small-latest']);
    assert.deepEqual(modelChainForTier('low'), ['mistral-small-latest', 'mistral-large-latest']);
  });
});

test('routeChatModels: bilder → bara katalogens modeller med bildstöd', () => {
  withCatalog(THREE_TIERS, () => {
    assert.deepEqual(routeChatModels({ hasImages: true, message: 'analysera allt' }), [
      'mistral-medium-latest'
    ]);
  });
  withCatalog(NO_MEDIUM, () => {
    const chain = routeChatModels({ hasImages: true });
    assert.deepEqual(chain, ['mistral-large-latest', 'mistral-small-latest']);
    for (const m of chain) {
      assert.ok(isAllowedModel(m), `${m} saknas i katalogen`);
      assert.ok(modelSupportsVision(m), `${m} saknar bildstöd`);
    }
  });
});

test('routeChatModels: bifogade filer → minst mellannivån även för en kort fråga', () => {
  withCatalog(THREE_TIERS, () => {
    assert.equal(
      routeChatModels({ message: 'hej', hasAttachments: true })[0],
      'mistral-medium-latest'
    );
  });
});

test('routeChatModels: textfråga route:ar på komplexitet', () => {
  withCatalog(THREE_TIERS, () => {
    assert.equal(routeChatModels({ message: 'hej' })[0], 'mistral-small-latest');
    assert.equal(routeChatModels({ message: 'analysera portföljen' })[0], 'mistral-large-latest');
  });
});

test('routeChatModels: uttryckligt modellval blir startpunkt med kedjan som fallback', () => {
  withCatalog(THREE_TIERS, () => {
    const chain = routeChatModels({
      message: 'analysera portföljens risker',
      preferredModel: 'mistral-small-latest'
    });
    // Nivåkedjan (large → medium → small) behålls som fallback utan dubbletter.
    assert.deepEqual(chain, ['mistral-small-latest', 'mistral-large-latest', 'mistral-medium-latest']);
  });
});

test('routeChatModels: okänt modell-id ignoreras → automatiskt val', () => {
  assert.deepEqual(
    routeChatModels({ message: 'hej', preferredModel: 'gpt-4' }),
    routeChatModels({ message: 'hej' })
  );
});

test('routeChatModels: ett avvecklat val byts mot sin ersättare', () => {
  withCatalog(NO_MEDIUM, () => {
    // Sparat val från före avvecklingen: Medium → Large, Pixtral Large → Large.
    assert.equal(
      routeChatModels({ message: 'hej', preferredModel: 'mistral-medium-latest' })[0],
      'mistral-large-latest'
    );
    assert.equal(
      routeChatModels({ hasImages: true, preferredModel: 'pixtral-large-latest' })[0],
      'mistral-large-latest'
    );
  });
});

test('routeChatModels: bilder + vald modell utan bildstöd → standardkedjan för bilder', () => {
  withCatalog(THREE_TIERS, () => {
    // Avvisas uppströms med tydligt fel (§ 9.9); routern väljer ändå säkert.
    assert.deepEqual(routeChatModels({ hasImages: true, preferredModel: 'mistral-large-latest' }), [
      'mistral-medium-latest'
    ]);
  });
});
