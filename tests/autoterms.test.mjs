import test from 'node:test';
import assert from 'node:assert/strict';
import { termCandidates, termPages, resolveTerm } from '../extension/autoterms.mjs';
import { glossary } from '../extension/terms.mjs';
import { connect, protectTerms } from '../extension/flow.mjs';
import { translateBlock } from '../extension/translate.mjs';
import { checkTranslation } from '../extension/quality.mjs';

const block = (template, kind = 'body') => ({ template, kind });
const extract = (lines, manual = '') =>
  termCandidates(
    lines.map((line) => (typeof line === 'string' ? block(line) : line)),
    glossary(manual),
  );
const sources = (...args) => extract(...args).map((e) => e.source);
const signal = new AbortController().signal;

test('scan short papers in full and sample longer documents in a stable order', () => {
  const pages = Array.from({ length: 201 }, (_, i) => i + 1);
  assert.deepEqual(termPages(pages.slice(0, 31)), pages.slice(0, 31));
  const selected = termPages(pages);
  assert.equal(selected.length, 32);
  assert.deepEqual(selected.slice(0, 6), [1, 2, 3, 4, 5, 6]);
  assert.equal(selected.at(-1), 201);
  assert.deepEqual(
    selected,
    [...new Set(selected)].sort((a, b) => a - b),
  );
});

test('resolve acronym definitions in either order while rejecting mismatched initials', () => {
  const found = extract([
    'We measured the leaf area index (LAI) in June.',
    'We used PCA (principal component analysis) to reduce dimensionality.',
    'We computed the intersection over union (IoU) on each image.',
    'We compared convolutional neural networks (CNNs) with the baseline.',
    'The resulting data (USA) were excluded.',
  ]);
  assert.deepEqual(Object.fromEntries(found.map((e) => [e.abbreviation, e.source])), {
    LAI: 'leaf area index',
    PCA: 'principal component analysis',
    IoU: 'intersection over union',
    CNN: 'convolutional neural networks',
  });
  assert.equal(
    found.find((e) => e.abbreviation === 'LAI').context,
    'We measured the "leaf area index" (LAI) in June.',
  );
});

test('an acronym with two conflicting definitions never selects one arbitrarily', () => {
  const found = extract(['We used a random forest (RF). The radio frequency (RF) was low.']);
  assert.equal(
    found.some((e) => e.abbreviation === 'RF'),
    false,
  );
});

test('do not extract nested fragments of definitions with prepositions or hyphen variants', () => {
  const found = extract([
    'We measured diameter at breast height (DBH). The mean diameter at breast height was 45 cm.',
    'Retrieval-augmented generation (RAG) reduced the error. Retrieval augmented generation was effective.',
    'We evaluated a large language model (LLM). Large language models were compared.',
  ]);
  assert.deepEqual(found.map((e) => e.abbreviation).sort(), ['DBH', 'LLM', 'RAG']);
  assert.ok(found.every((e) => e.count === 2));
  assert.ok(found.find((e) => e.abbreviation === 'RAG').forms.includes('retrieval augmented generation'));
});

test('use author keywords, including a list separated from its heading', () => {
  const terms = extract([
    'Index Terms—deep learning, wood density; signal processing.',
    block('Key words:', 'heading'),
    'leaf area index • chlorophyll',
  ]);
  assert.deepEqual(terms.map((e) => e.source).sort(), [
    'chlorophyll',
    'deep learning',
    'leaf area index',
    'signal processing',
    'wood density',
  ]);
  assert.ok(terms.every((e) => e.keyword));
});

test('a paragraph merged with author keywords still supplies definitions and context', () => {
  const found = extract([
    'Keywords: tree species; wood density. We used a random forest (RF) to identify tree species.',
    'Key words were recorded in a separate file.',
  ]);
  assert.deepEqual(found.map((e) => e.source).sort(), ['random forest', 'tree species', 'wood density']);
  assert.equal(found[0].abbreviation, 'RF');
  assert.match(found[0].context, /"random forest"/);
  assert.equal(found[1].context, 'We used a random forest (RF) to identify "tree species".');
});

test('a definition split across two columns or pages is counted once and kept together', () => {
  const left = { ...block('We measured the leaf area'), size: 12 };
  const right = { ...block('index (LAI) in June. LAI was stable.'), size: 12 };
  connect(left, right, glossary());
  const [candidate] = extract([left, right]);
  assert.equal(candidate.source, 'leaf area index');
  assert.equal(candidate.abbreviation, 'LAI');
  assert.equal(candidate.count, 1);
  assert.equal(candidate.context, 'We measured the "leaf area index" (LAI) in June.');
  protectTerms(left.after, glossary().withAutomatic([{ ...candidate, target: '葉面積指数' }]));
  assert.deepEqual(left.after.terms, ['葉面積指数', 'LAI']);
  assert.equal(right.template, 'index (LAI) in June. LAI was stable.');
});

test('count repeated technical nouns and phrases, including inflected and hyphenated variants', () => {
  const found = extract([
    'Wood density increased. We also estimated wood densities.',
    'The cross-validation was repeated. We used cross validation.',
    'We measured photosynthesis. Photosynthesis was low. The rate of photosynthesis increased.',
  ]);
  assert.deepEqual(found.map((e) => e.source).sort(), [
    'cross validation',
    'photosynthesis',
    'wood density',
  ]);
  assert.equal(found.find((e) => e.source === 'photosynthesis').count, 3);
  assert.deepEqual(found.find((e) => e.source === 'wood density').forms, [
    'wood density',
    'wood densities',
  ]);
});

test('ignore ordinary academic framing, blocked text, references and nested fragments', () => {
  assert.deepEqual(
    sources([
      block('Repeated table words. Repeated table words.', 'table'),
      'In this study we used a new approach. The results of this study show a new approach.',
      'We measured the leaf area index. Leaf area index was higher in July.',
      block('References', 'heading'),
      'Keywords: irrelevant words; omitted material.',
    ]),
    ['leaf area index'],
  );
});

test('manual phrases and their components take priority before extraction', () => {
  const lines = [
    'We measured leaf area index (LAI). Leaf area index was compared with soil moisture.',
    'Soil moisture increased.',
  ];
  assert.deepEqual(sources(lines, 'leaf area index=葉面積指数'), ['soil moisture']);
  assert.ok(!sources(lines, 'area=面積').includes('leaf area index'));
  assert.deepEqual(sources(lines, 'leaf area index=葉面積指数\nsoil moisture=土壌水分'), []);
});

test('a partial overlap cannot hide a manual phrase that starts later in the sentence', () => {
  const terms = glossary('water quality=水質\nWood=木').withAutomatic([
    { forms: ['surface water'], target: '地表水' },
    { forms: ['wood density'], target: '木材密度' },
  ]);
  const apply = (s) => s.replace(terms.regex, terms.replacement);
  assert.equal(apply('Surface water quality and surface water.'), 'Surface 水質 and 地表水.');
  assert.equal(apply('Surface water qualitywise.'), '地表水 qualitywise.');
  assert.equal(apply('Wood density and wood density.'), '木 density and 木材密度.');
});

test('respect the paper budget without consuming slots in the manual glossary', () => {
  const terms = Array.from(
    { length: 30 },
    (_, i) => 'technical term' + String.fromCharCode(97 + (i % 26)) + (i > 25 ? 'x' : ''),
  );
  const user = glossary(Array.from({ length: 150 }, (_, i) => 'word' + i + '=語' + i).join('\n'));
  const selected = termCandidates([block('Keywords: ' + terms.join('; '))], user);
  assert.equal(selected.length, 24);
  const merged = user.withAutomatic(selected.map((e) => ({ ...e, target: '専門語' })));
  assert.equal(merged.count, 150);
  assert.equal(merged.lookup(terms[0]), '専門語');
  assert.equal(user.lookup(terms[0]), undefined);
});

test('prefer a quoted occurrence in a real sentence over an isolated dictionary sense', async () => {
  const [candidate] = extract(['We trained a random forest (RF) for classification.']);
  const calls = [];
  const entry = await resolveTerm(
    candidate,
    async (s) => {
      calls.push(s);
      return s.includes('"random forest"') ? '「ランダム フォレスト」(RF) を訓練した。' : 'ランダムな森';
    },
    signal,
  );
  assert.equal(entry.target, 'ランダムフォレスト');
  assert.equal(calls.length, 1);
  assert.equal(entry.context, undefined);
  const terms = glossary().withAutomatic([entry]);
  assert.equal(terms.lookup('Random forests'), 'ランダムフォレスト');
  assert.equal(terms.lookup('RF'), 'RF');
  assert.equal(terms.lookup('RFs'), 'RFs');
});

test('prefer the definition and only shorten compounds with evidence from another occurrence', async () => {
  const [candidate] = extract([
    'Leaf area index was recorded.',
    'We studied the leaf area index (LAI) in Japan.',
  ]);
  assert.equal(candidate.context, 'We studied the "leaf area index" (LAI) in Japan.');
  const translate = (other) => async (s) =>
    s === candidate.context ? '「葉の面積指数」を研究した。' : other;
  assert.equal(
    (await resolveTerm(candidate, translate('葉面積指数が記録された。'), signal)).target,
    '葉面積指数',
  );
  assert.equal(
    (await resolveTerm(candidate, translate('葉の面積が記録された。'), signal)).target,
    '葉の面積指数',
  );
  const err = async (s) => {
    if (s === candidate.context) return '「葉の面積指数」を研究した。';
    throw new Error('second lookup failed');
  };
  assert.equal((await resolveTerm(candidate, err, signal)).target, '葉の面積指数');
});

test('ambiguous, invalid or failed translations cannot become glossary entries', async () => {
  const [candidate] = extract(['The soil moisture was recorded. Soil moisture decreased.']);
  const entry = await resolveTerm(
    candidate,
    async (s) => (s.startsWith('Keywords: ') ? 'キーワード: 土壌水分' : '「土壌」と「水分」'),
    signal,
  );
  assert.equal(entry.target, '土壌水分');
  for (const invalid of ['', 'soil moisture', '測定しました。', '値は3', '⟦001⟧測定']) {
    assert.equal(await resolveTerm(candidate, async () => invalid, signal), undefined);
  }
  assert.equal(
    await resolveTerm(
      candidate,
      async () => {
        throw new Error('unavailable');
      },
      signal,
    ),
    undefined,
  );
  const ctrl = new AbortController();
  await assert.rejects(
    resolveTerm(
      candidate,
      async () => {
        ctrl.abort();
        return '土壌水分';
      },
      ctrl.signal,
    ),
    { name: 'AbortError' },
  );
});

test('avoid a literal sense caused by quoting a compound if the original context confirms a better one', async () => {
  const [candidate] = extract(['Keywords: river discharge.', 'We analyzed river discharge records.']);
  const results = new Map([
    ['We analyzed "river discharge" records.', '「川の放電」の記録を分析した。'],
    ['We analyzed river discharge records.', '河川流量の記録を分析した。'],
    ['Keywords: river discharge', 'キーワード: 河川流量'],
  ]);
  assert.equal((await resolveTerm(candidate, async (s) => results.get(s), signal)).target, '河川流量');
  results.set('Keywords: river discharge', 'キーワード: 川流し');
  assert.equal((await resolveTerm(candidate, async (s) => results.get(s), signal)).target, '川の放電');
});

test('the same English term may have a different translation and cache key in another paper', () => {
  const manual = glossary('culture=文化');
  const entry = { forms: ['culture'], target: '培養' };
  assert.equal(manual.withAutomatic([entry]).lookup('culture'), '文化');
  const a = glossary().withAutomatic([entry]);
  const b = glossary().withAutomatic([{ ...entry, target: '文化' }]);
  assert.notEqual(a.version, b.version);
  assert.notEqual(a.version, glossary().version);
  assert.equal(a.lookup('culture'), '培養');
  assert.equal(b.lookup('culture'), '文化');
  assert.equal(glossary().lookup('culture'), undefined);
});

test('unify different spellings of several compounds without masking the surrounding sentence', async () => {
  const entries = [
    { forms: ['soil moisture'], target: '土壌水分' },
    { forms: ['stomatal conductance'], target: '気孔コンダクタンス' },
  ];
  const engine = {
    async translate() {
      return '土壌の水分が低いと、気孔のコンダクタンスが低下します。土壌水分を測定しました。';
    },
  };
  const stats = { requests: 0, retries: 0 };
  const result = await translateBlock(
    engine,
    block('Lower soil moisture reduced stomatal conductance. We measured soil moisture.'),
    signal,
    stats,
    glossary().withAutomatic(entries),
  );
  assert.equal(result, '土壌水分が低いと、気孔コンダクタンスが低下する。土壌水分を測定した。');
  assert.equal(stats.requests, 1);
});

test('retain the distinction between a relative percentage and percentage points', () => {
  assert.deepEqual(checkTranslation('2.5 percentage points', '2.5 パーセント ポイント'), []);
  assert.deepEqual(checkTranslation('2.5 percentage points', '2.5%'), ['numbers']);
  assert.deepEqual(checkTranslation('2.5 percent', '2.5%'), []);
});
