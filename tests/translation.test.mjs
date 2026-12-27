import test from 'node:test';
import assert from 'node:assert/strict';
import { layout, appendText } from '../extension/layout.mjs';
import { connect, edges, inContext } from '../extension/flow.mjs';
import { glossary } from '../extension/terms.mjs';
import { translateBlock } from '../extension/translate.mjs';
import { checkTranslation, polish } from '../extension/quality.mjs';

const view = { width: 550, height: 790, transform: [1, 0, 0, -1, 0, 790] };
function extract(lines, terms) {
  const items = lines.map((str, i) => ({
    str,
    width: str.length * 5.9,
    fontName: 'f',
    transform: [12, 0, 0, 12, 50, 700 - i * 15],
  }));
  const { blocks } = layout(view, items, { f: { name: 'Arial' } }, [], terms);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].text, blocks[0].template);
  return blocks[0].text;
}

function translator(respond, terms = '') {
  const calls = [],
    issues = [];
  const engine = {
    async translate(s) {
      calls.push(s);
      return respond(s);
    },
  };
  const stats = { requests: 0, retries: 0 };
  const run = (template, kind = 'body', signal = new AbortController().signal) =>
    translateBlock(engine, { template, kind }, signal, stats, glossary(terms), (issue) =>
      issues.push(issue),
    );
  return { run, calls, issues, stats };
}

test('soft breaks, discretionary hyphens and real compounds stay distinct', () => {
  assert.equal(extract(['We used classi\u00ad', 'fication methods.']), 'We used classification methods.');
  assert.equal(extract(['A useful classi-', 'fication method.']), 'A useful classification method.');
  assert.equal(extract(['The p-', 'value was 0.03.']), 'The p-value was 0.03.');
  assert.equal(extract(['The dose‐', 'response curve.']), 'The dose-response curve.');
  assert.equal(appendText('The COVID-', '19 cohort'), 'The COVID-19 cohort');
  assert.equal(appendText('The cross-', 'validation error'), 'The cross-validation error');
});

test('a separate zero-width soft hyphen still joins the two lines', () => {
  const item = (str, x, y, width) => ({ str, width, fontName: 'f', transform: [12, 0, 0, 12, x, y] });
  const data = layout(
    view,
    [
      item('We study classi', 50, 700, 83),
      item('\u00ad', 133, 700, 0),
      item('fication accuracy.', 50, 685, 96),
    ],
    { f: { name: 'Arial' } },
    [],
  );
  assert.deepEqual(
    data.blocks.map((b) => b.template),
    ['We study classification accuracy.'],
  );
});

test('join adjacent columns once, without crossing a heading or a displayed equation', () => {
  const left = { kind: 'body', x: 50, r: 260, y: 590, b: 615, size: 12, template: 'We report the p-' };
  const right = { kind: 'body', x: 295, r: 510, y: 95, b: 123, size: 12, template: 'value of the test.' };
  const heading = { ...right, kind: 'heading', template: 'Discussion', y: 60, b: 80 };
  const equation = { ...left, reason: 'math', text: 'y = 2x', y: 625, b: 650 };
  for (const [blocks, protectedLines] of [
    [[left, heading, right], []],
    [[left, right], [equation]],
  ]) {
    edges({ ...view, blocks, protectedLines });
    assert.equal(left.after, undefined);
  }
  edges({ ...view, blocks: [left, right], protectedLines: [] });
  assert.equal(left.after, right.before);
  assert.equal(left.after.text, 'We report the p-value of the test.');
});

test('unbroken page spellings and the glossary guide line joins', () => {
  assert.equal(
    extract(['A leaf-area index and leaf-', 'area data.']),
    'A leaf-area index and leaf-area data.',
  );
  assert.equal(
    extract(['The leaf-', 'area index.'], glossary('leaf-area=葉面積')),
    'The leaf-area index.',
  );
  assert.equal(
    extract(['The leaf-', 'area index.'], glossary('leaf-area index=葉面積指数')),
    'The leaf-area index.',
  );
  assert.equal(
    extract(['An off-', 'set correction.'], glossary('offset=補正値')),
    'An offset correction.',
  );
});

test('a proper name can continue a sentence across pages, but cannot start an unrelated one', async () => {
  const a = { kind: 'body', size: 11, template: 'Samples were taken in', y: 600, b: 680 };
  const b = { kind: 'body', size: 11, template: 'Japan in 2020.', y: 60, b: 78 };
  const page = (block) => edges({ ...view, blocks: [block], protectedLines: [] });
  assert.equal(page(a).end, 0);
  assert.equal(page(b).lead, 0);
  const other = { ...a, template: 'The experiment ended' };
  connect(other, b);
  assert.equal(other.after, undefined);
  connect(a, b);
  const calls = [];
  const translate = async (s) => {
    calls.push(s);
    return '試料は2020年に日本で採取された。';
  };
  const second = await inContext(b, translate);
  const first = await inContext(a, translate);
  assert.deepEqual(calls, ['Samples were taken in Japan in 2020.']);
  assert.equal(first + second, '試料は2020年に日本で採取された。');
});

test('a page break must not split a p-value label, a quantity or a term into separate pieces', async () => {
  for (const [left, right, translated, keep] of [
    [
      'The reported p-',
      'value was 0.03 for the overall test.',
      '報告された p値は、テスト全体で0.03であった。',
      'p値',
    ],
    [
      'We recorded a length of',
      '15 mm for the overall sample.',
      '試料全体の長さは15 mmと記録された。',
      '15 mm',
    ],
    ['We measured the leaf', 'area index at each plot.', '各区画の葉面積指数を測定した。', '葉面積指数'],
  ]) {
    const a = { size: 12, template: left };
    const b = { size: 12, template: right };
    connect(a, b, glossary('leaf area index=葉面積指数'));
    const translate = async (s) => {
      assert.equal(s, a.after.text);
      return translated;
    };
    const first = await inContext(a, translate);
    const second = await inContext(b, translate);
    assert.equal(first + second, translated);
    assert.ok(first.includes(keep) || second.includes(keep), keep);
  }
});

test('when a shared sentence fails, both parts stay in place and both are flagged', async () => {
  const a = { template: 'We evaluated the classi', size: 12, softEnd: true };
  const b = { template: 'fication accuracy.', size: 12 };
  connect(a, b);
  const flags = [];
  const translate = async (s, flag) => {
    flag('numbers');
    return s;
  };
  for (const block of [a, b])
    assert.equal(await inContext(block, translate, (r) => flags.push(r)), block.template);
  assert.deepEqual(flags, ['numbers', 'numbers']);
  assert.equal(a.after.text, 'We evaluated the classification accuracy.');
});

test('prefer explicit entries, then the longest inflected form; preserve acronyms', () => {
  const g = glossary(
    'size=大きさ\nsample size=標本数\nsite=観測地点\nsites=調査地点\nUS=米国\npH=酸性度\nanalysis=分析',
  );
  const apply = (s) => s.replace(g.regex, g.replacement);
  assert.equal(apply('Sample Sizes, sample size and sites'), '標本数, 標本数 and 調査地点');
  assert.equal(g.lookup('Sites'), '調査地点');
  assert.equal(glossary('sites=調査地点\nsite=観測地点').lookup('Sites'), '調査地点');
  assert.equal(apply('Analyses US us pH PH website size'), '分析 米国 us 酸性度 PH website 大きさ');
  assert.equal(g.count, 7);
  assert.equal(JSON.parse(g.version).length, 7);
  assert.equal(glossary('p-value=p値').lookup('P-values'), 'p値');
  assert.equal(glossary('study=研究').lookup('Studies'), '研究');
  assert.equal(glossary('species=種').lookup('speciess'), undefined);
});

test('numbered headings respect the glossary before the built-in heading dictionary', async () => {
  const tr = translator(() => assert.fail('unnecessary translation'), 'results=実験結果');
  assert.equal(await tr.run('3.1 Results', 'heading'), '3.1 実験結果');
  assert.equal(await tr.run('RESULTS', 'heading'), '実験結果');
  assert.equal(await tr.run('Discussion', 'heading'), '考察');
});

test('a matching Japanese term is edited in context, with a single lookup per translator', async () => {
  const input = 'We sampled three sites in Japan.';
  const tr = translator(
    (s) => (s === 'sites' ? 'サイト' : '日本の 3 つのサイトで採取しました。'),
    'site=調査地点',
  );
  for (let i = 0; i < 2; i++) assert.equal(await tr.run(input), '日本の3つの調査地点で採取した。');
  assert.deepEqual(tr.calls, [input, 'sites', input]);
  assert.deepEqual(tr.issues, []);
});

test('ambiguous occurrences trigger a full-sentence retry without rewriting a different word', async () => {
  const tr = translator((s) => {
    if (s === 'sites') return 'サイト';
    if (s.includes('⟦000⟧')) return 'ウェブサイトで⟦000⟧を紹介します。';
    return 'ウェブサイトで紹介します。';
  }, 'site=調査地点');
  assert.equal(await tr.run('We present sites on the website.'), 'ウェブサイトで調査地点を紹介する。');
  assert.equal(tr.calls.at(-1), 'We present ⟦000⟧ on the website.');
  assert.deepEqual(tr.issues, []);
});

test('a quoted term can be located even when its translation changes with context', async () => {
  const tr = translator((s) => {
    if (s === 'Daylight hours') return '日中の時間';
    if (s === '"Daylight hours" at two latitudes.') return '2 つの緯度での「日照時間」。';
    return '2 つの緯度での日照時間。';
  }, 'daylight hours=日長');
  assert.equal(await tr.run('Figure 1. Daylight hours at two latitudes.'), '図1　2つの緯度での日長。');
  assert.equal(tr.stats.retries, 1);
  assert.deepEqual(tr.issues, []);
});

test('quotation marks in the source cannot be consumed by glossary alignment', async () => {
  const tr = translator((s) => {
    if (s === 'sites') return 'サイト';
    return s.includes('⟦') ? '「東」の⟦000⟧を調べました。' : '「東」の場所を調べました。';
  }, 'site=調査地点');
  assert.equal(await tr.run('We studied the "east" sites.'), '「東」の調査地点を調べました。');
  assert.equal(
    tr.calls.some((s) => s.includes('"sites"')),
    false,
  );
});

test('quantities preserve precision, units, signs, counts and inequality direction', () => {
  const check = (src, out) => checkTranslation(src, out);
  assert.deepEqual(check('−20 °C and 1,200.0 mg/L', '1200mg/Lと-20°C'), []);
  assert.deepEqual(check('p < .05', 'pは0.05未満'), []);
  assert.deepEqual(check('95% of 60', '60の95パーセント'), []);
  assert.deepEqual(check('2 s, 3 min, and 4 hours', '2秒、3分、4時間'), []);
  assert.deepEqual(check('two groups', '両群'), []);
  assert.deepEqual(check('three sites', '三つの地点'), []);
  for (const [src, bad] of [
    ['−20 °C', '20 °C'],
    ['10 mg', '10 kg'],
    ['5%', '5'],
    ['0.03', '0.3'],
    ['2, 2', '2'],
    ['p < 0.05', 'p > 0.05'],
    ['eight sites', '同一の採取地点'],
  ])
    assert.deepEqual(check(src, bad), ['numbers'], src);
});

test('comparisons distinguish strict bounds, inclusive bounds and word order', () => {
  for (const [src, good, bad] of [
    ['less than 5 mg', '5 mg未満', '5 mg以下'],
    ['at least 20 people', '少なくとも20人', '20人以下'],
    ['at most two methods', '最大で2つの方法', '2つを超える方法'],
    ['more than three groups', '3つを超えるグループ', '3つ以上のグループ'],
    ['≤ 0.1 mm', '0.1 mm以下', '0.1 mm'],
    ['> −.5 °C', '−0.5°Cより大きい', '−0.5°Cより小さい'],
    ['increased from 40 to 60', '40から60に増加した', '60から40に増加した'],
    ['changed from 8% to 12%', '8% → 12%', '12% → 8%'],
  ]) {
    assert.deepEqual(checkTranslation(src, good), [], src);
    assert.deepEqual(checkTranslation(src, bad), ['numbers'], src);
  }
});

test('a protected number still needs its comparator and sign after a retry', async () => {
  const tr = translator((s) => (s.includes('⟦') ? '長さは⟦000⟧以上でした。' : '長さは5 mm以上でした。'));
  const input = 'The length was less than 5 mm.';
  assert.equal(await tr.run(input), input);
  assert.equal(tr.calls[1], 'The length was less than ⟦000⟧.');
  assert.deepEqual(tr.issues, ['numbers']);
});

test('mixed-case units are checked together with the value and denominator', async () => {
  const input = 'The concentration exceeded 3 μg/mL.';
  const tr = translator(() => '濃度が 3 μg/ml を超えました。');
  assert.equal(await tr.run(input), '濃度が3 μg/mlを超えた。');
  assert.deepEqual(tr.calls, [input]);
  assert.deepEqual(checkTranslation(input, '濃度が3 μg/Lを超えた。'), ['numbers']);
  assert.deepEqual(checkTranslation('The pressure was 8 kPa.', '気圧は8 Paであった。'), ['numbers']);
});

test('retain NO as a symbol in prose but recognize all-caps negative sentences', async () => {
  const tr = translator((s) =>
    s.includes('⟦') ? '⟦000⟧レベルは20ミリ秒ごとに測定されました。' : '変化が検出された。',
  );
  assert.equal(
    await tr.run('NO levels were measured every 20 ms.'),
    'NOレベルは20ミリ秒ごとに測定された。',
  );
  assert.equal(await tr.run('NO CHANGES WERE DETECTED.'), 'NO CHANGES WERE DETECTED.');
  assert.deepEqual(tr.issues, ['negation']);
});

test('retry changed quantities with the values protected, without guessing a replacement', async () => {
  const tr = translator((s) => (s.includes('⟦') ? '長さは⟦000⟧でした。' : '長さは8 cmでした。'));
  assert.equal(await tr.run('The length was 8 mm.'), '長さは8 mmであった。');
  assert.equal(tr.calls.length, 2);
  assert.equal(tr.calls[1], 'The length was ⟦000⟧.');
  assert.deepEqual(tr.issues, []);
});

test('never reassemble a mistranslation from disconnected sentence fragments', async () => {
  const tr = translator(() => '数式が消えた。');
  const input = 'The change in \uE0000\uE001 was small [14].';
  assert.equal(await tr.run(input), input);
  assert.deepEqual(tr.issues, ['tokens']);
  assert.equal(tr.calls.length, 2);
  for (const s of tr.calls) assert.match(s, /^The change in .+ was small .+\.$/);
});

test('reordered formulas and citations survive, duplicate placeholders do not', async () => {
  const tr = translator(() => '⟦002⟧によると、⟦001⟧は⟦000⟧よりも高い。');
  const input = 'We compared \uE0000\uE001 and \uE0001\uE001 [14].';
  assert.equal(await tr.run(input), '[14]によると、\uE0001\uE001は\uE0000\uE001よりも高い。');
  const bad = translator(() => '⟦000⟧と⟦000⟧を比較した。');
  assert.equal(await bad.run(input), input);
  assert.deepEqual(bad.issues, ['tokens']);
});

test('only the sentence with a lost negative stays in English', async () => {
  const tr = translator((s) => (s === 'We ran a test.' ? '試験を行いました。' : '精度が向上しました。'));
  const input = 'We ran a test. Accuracy did not improve.';
  assert.equal(await tr.run(input), '試験を行った。Accuracy did not improve.');
  assert.deepEqual(tr.issues, ['negation']);
  assert.deepEqual(checkTranslation('There was no change.', '変化はなかった。'), []);
  assert.deepEqual(checkTranslation('Not only participants but also staff.', '参加者と職員。'), []);
  assert.deepEqual(checkTranslation('This is not necessarily true.', 'これは必ず正しい。'), ['negation']);
  assert.deepEqual(checkTranslation('No effect was found.', 'いずれも効果があった。'), ['negation']);
});

test('a negation in another sentence cannot hide a missing negative', async () => {
  const first = 'The values did not increase.';
  const second = 'The temperature did not change.';
  const tr = translator((s) => {
    if (s === first) return '値は増加しませんでした。';
    if (s === second) return '温度は変化しませんでした。';
    return '値は増加しました。温度は変化しませんでした。';
  });
  assert.equal(await tr.run(first + ' ' + second), '値は増加しなかった。温度は変化しなかった。');
  assert.deepEqual(tr.calls.slice(1), [first, second]);
  assert.deepEqual(tr.issues, []);
});

test('two consecutive rejected sentences retain the original word boundary', async () => {
  const input = 'No measurements changed. No samples were lost.';
  const tr = translator(() => '値が変化しました。');
  assert.equal(await tr.run(input), input);
  assert.deepEqual(tr.issues, ['negation', 'negation']);
});

test('retry a missing sentence, avoiding breaks at references to figures', async () => {
  const tr = translator((s) => (s.startsWith('See') ? '図2を参照。' : '結果は変わらなかった。'));
  assert.equal(
    await tr.run('See Fig. 2. The result was unchanged.'),
    '図2を参照。結果は変わらなかった。',
  );
  assert.deepEqual(tr.calls.slice(1), ['See Fig. 2.', 'The result was unchanged.']);
});

test('retry short copied text with its final punctuation restored, and flag unchanged output', async () => {
  const tr = translator((s) => (s === 'Did trees grow' ? '木は成長しましたか' : s));
  assert.equal(await tr.run('Did trees grow?'), '木は成長しましたか？');
  assert.deepEqual(tr.issues, []);
  assert.equal(await tr.run('Trees grow.'), 'Trees grow.');
  assert.deepEqual(tr.issues, ['english']);
});

test('a blank or citation-only translation does not replace the entire sentence or stop the document', async () => {
  for (const reply of ['', '⟦000⟧。']) {
    const tr = translator(() => reply);
    const original = 'This was confirmed in a separate study [8].';
    assert.equal(await tr.run(original), original);
    assert.deepEqual(tr.issues, ['english']);
    assert.equal(tr.calls.length, 2);
  }
});

test('a size limit retries on sentence boundaries and preserves protected tokens', async () => {
  const first = 'Our measurements were collected in the northern part of the study area [8].';
  const second = 'The results were compared with the observations from the southern part of the area.';
  const tr = translator((s) => {
    if (s.length > 95) throw new DOMException('Too long', 'QuotaExceededError');
    return s.startsWith('Our') ? '調査地北部で測定しました⟦000⟧。' : '南部の観測値と比較しました。';
  });
  assert.equal(await tr.run(first + ' ' + second), '調査地北部で測定した[8]。南部の観測値と比較した。');
  assert.deepEqual(tr.calls.slice(1), [first.replace('[8]', '⟦000⟧'), second]);
  assert.equal(tr.stats.retries, 1);
});

test('a long sentence is never cut in the middle of a glossary entry', async () => {
  const prefix = 'measurement '.repeat(74);
  const tr = translator(
    (s) => (s.includes('specific leaf area') ? '比葉面積を測定しました。' : '測定しました。'),
    'specific leaf area=比葉面積',
  );
  const output = await tr.run(prefix + 'specific leaf area was measured in June.');
  assert.match(output, /比葉面積/);
  assert.equal(tr.calls[1], 'specific leaf area was measured in June.');
  assert.deepEqual(tr.issues, []);
});

test('academic endings preserve tense, negation and Japanese verb forms', () => {
  assert.equal(
    polish('8 例を解析しました。効果は観察されませんでした (p > 0.05)。'),
    '8例を解析した。効果は観察されなかった (p > 0.05)。',
  );
  assert.equal(
    polish('精度は改善しませんでした。標本数を増やしませんでした。'),
    '精度は改善しなかった。標本数を増やさなかった。',
  );
  assert.equal(polish('図 2 は結果を示します。'), '図2は結果を示す。');
  assert.equal(polish('p 値は 0.03 でした。'), 'p値は0.03であった。');
  assert.equal(polish('解析を行いました。'), '解析を行った。');
  assert.equal(polish('合計は 1,200 kg でした。'), '合計は1,200 kgであった。');
  assert.equal(polish('濃度が 3 μg/mL を超えました。'), '濃度が3 μg/mLを超えた。');
  assert.equal(polish('この影響を調査します。'), 'この影響を調査する。');
  assert.equal(polish('モデルを見直します。'), 'モデルを見直す。');
  assert.equal(polish('結果を提示します。数値を発表しません。'), '結果を提示する。数値を発表しない。');
});

test('aborted translations do not start a request or retry a cancelled one', async () => {
  const ctrl = new AbortController();
  const tr = translator(() => {
    ctrl.abort();
    return '停止';
  });
  await assert.rejects(tr.run('We tested a model.', 'body', ctrl.signal), { name: 'AbortError' });
  await assert.rejects(tr.run('Another model.', 'body', ctrl.signal), { name: 'AbortError' });
  assert.equal(tr.calls.length, 1);
});
