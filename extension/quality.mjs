// Compare quantities independently of their order. The English and Japanese
// versions of a comparison often put the two groups in a different order.
const number =
  /(?:(?:[<>]=?|[≤≥≦≧])\s*)?(?:(?<![\d.])[−+-])?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:[eE][+−-]?\d+)?/;
const unit =
  /(?:%|pp|°\s*[CF]|[℃℉]|(?:[kcmµμnuM]?m|[kcmµμnu]?g|[mµμn]?[Ll]|[kMG]?Hz|[kM]?Pa|ms|s|min|h)(?:\/(?:[mµμ]?[Ll]|kg|s))?)(?![a-zA-Z])/;
export const unitName = new RegExp('^' + unit.source + '$');
export const quantity = new RegExp(number.source + '(?:\\s*' + unit.source + ')?', 'g');

const counts = 'two three four five six seven eight nine ten eleven twelve'.split(' ');
const kanji = [/二|両|双|どちら/, /三/, /四/, /五/, /六/, /七/, /八/, /九/, /十/, /十一/, /十二/];
const spelled = new RegExp(
  '(?<![-\\w])(' + counts.join('|') + ')(?=\\s+(?!(?:hundred|thousand|million|billion)\\b))',
  'gi',
);
export function numericCounts(text, result = '') {
  return text.replace(spelled, (word) => {
    const i = counts.indexOf(word.toLowerCase());
    return kanji[i].test(result) ? word : String(i + 2);
  });
}

const relations = { 未満: '<', 以下: '≤', 以上: '≥', 超: '>', を超え: '>', より大き: '>', より小さ: '<' };
function quantities(s) {
  const values = new Map();
  const changes = [];
  const text = s
    .normalize('NFKC')
    .replace(/−/g, '-')
    .replace(/<=|≦/g, '≤')
    .replace(/>=|≧/g, '≥')
    .replace(/(?:\b(?:no more than|at most)|多くとも|最大で(?:も)?)\s*(?=\d)/gi, '≤')
    .replace(/(?:\b(?:no (?:less|fewer) than|at least)|少なくとも|最低で(?:も)?)\s*(?=\d)/gi, '≥')
    .replace(/\b(?:less|fewer|lower|smaller) than\s+(?=\d)/gi, '<')
    .replace(/\b(?:(?:more|greater|higher|larger) than|exceed(?:ed|s)?)\s+(?=\d)/gi, '>')
    .replace(/\bpercentage points?\b|パーセント\s*(?:ポイント|点)/gi, 'pp')
    .replace(/\bpercent\b|パーセント/gi, '%')
    .replace(/(\d)\s*(?:milliseconds?\b|ミリ秒)/gi, '$1ms')
    .replace(/(\d)\s*(?:seconds?\b|秒)/gi, '$1s')
    .replace(/(\d)\s*(?:minutes?\b|分(?!の))/gi, '$1min')
    .replace(/(\d)\s*(?:hours?\b|時間)/gi, '$1h');
  let previous;
  for (const m of text.matchAll(quantity)) {
    const rest = text.slice(m.index + m[0].length);
    const rel = rest.match(
      /^\s*(?:[個つ人名例件本回歳年日倍]\s*)?(未満|以下|以上|超|を超え|より大き|より小さ)/,
    )?.[1];
    const key =
      (relations[rel] || '') +
      m[0]
        .replace(/[,\s]/g, '')
        .replace(/l$/, 'L')
        .replace(/^([<>≤≥+-]*)\./, (_, sign) => sign + '0.')
        .replace(/(\.\d*?)0+(?=\D|$)/, '$1')
        .replace(/\.(?=\D|$)/, '');
    values.set(key, (values.get(key) || 0) + 1);
    const between = text.slice(previous?.end ?? 0, m.index).trim();
    if (previous && ((previous.from && /^to$/i.test(between)) || /^(?:から|→)$/.test(between)))
      changes.push([previous.key, key]);
    previous = { key, end: m.index + m[0].length, from: /\bfrom$/i.test(between) };
  }
  return { values, changes };
}

const negative =
  /\b(?:not(?!\s+(?:only|just)\b)|never|cannot|neither|without|no(?![.\d]|\s+(?:more|less|fewer)\s+than\b))\b|n['’]t\b/i;
const negativeJa =
  /ない|なく|なかっ|なさ|なし|ません|(?<!必|は)ず(?!れ|か)|ぬ|不可能|不明|不十分|不要|無(?!作為)|否定|未確認|認め難|欠如|以外|除[いく]|困難/;

// These are review signals, not an attempt to infer the correct number or
// reverse a claim automatically. Exclude verified placeholders on both sides.
export function checkTranslation(source, result) {
  const issues = [];
  const got = quantities(result);
  const expected = quantities(numericCounts(source, result));
  const missing = [...expected.values].some(([key, count]) => (got.values.get(key) || 0) < count);
  // A literal "from X to Y" / "YからX" reversal is different from reordering
  // unrelated groups. Only compare a single unambiguous change on each side.
  const reversed =
    expected.changes.length === 1 &&
    got.changes.length === 1 &&
    expected.changes[0][0] !== expected.changes[0][1] &&
    expected.changes[0][0] === got.changes[0][1] &&
    expected.changes[0][1] === got.changes[0][0];
  if (missing || reversed) issues.push('numbers');
  if (negative.test(source) && !negativeJa.test(result)) issues.push('negation');
  const copied = result.match(/\b[A-Za-z][A-Za-z'-]*(?:[ ,]+[A-Za-z][A-Za-z'-]*){4,}\b/g) || [];
  const unchanged =
    !/[ぁ-んァ-ヶ一-龠]/.test(result) &&
    /\b[a-z]{2,}\b/.test(source) &&
    source.trim().replace(/[.!?]$/, '') === result.trim().replace(/[.!?。！？]$/, '');
  const missingProse =
    !/[a-zぁ-んァ-ヶ一-龠]/i.test(result) &&
    /\b(?:is|are|was|were|has|have|had|can|will)\b/i.test(source);
  if (
    missingProse ||
    unchanged ||
    copied.some((s) => source.includes(s) && (s.match(/\b[a-z]{2,}/g) || []).length >= 2)
  )
    issues.push('english');
  return issues;
}

// Only convert endings with a known plain form. For example, a blanket
// "ます" -> "る" would turn "示します" into "示しる".
const endings = new Map([
  ['ありませんでした', 'なかった'],
  ['ありません', 'ない'],
  ['あります', 'ある'],
  ['ありました', 'あった'],
  ['ていませんでした', 'ていなかった'],
  ['でいませんでした', 'でいなかった'],
  ['ていません', 'ていない'],
  ['でいません', 'でいない'],
  ['ています', 'ている'],
  ['でいます', 'でいる'],
  ['ていました', 'ていた'],
  ['でいました', 'でいた'],
  ['行いました', '行った'],
  ['用いました', '用いた'],
  ['しました', 'した'],
  ['できませんでした', 'できなかった'],
  ['できません', 'できない'],
  ['できます', 'できる'],
  ['れませんでした', 'れなかった'],
  ['れません', 'れない'],
  ['れました', 'れた'],
  ['れます', 'れる'],
  ['なりました', 'なった'],
  ['なります', 'なる'],
  ['ものです', 'ものである'],
  ['ことです', 'ことである'],
  ['超えました', '超えた'],
  ['超えます', '超える'],
  ['考えます', '考える'],
  ['用います', '用いる'],
  ['行います', '行う'],
]);
const boundary = '(?=(?:\\s*(?:\\([^()]{1,80}\\)|⟦\\d+⟧))*\\s*(?:が、|[。！？]|$))';
const ending = new RegExp('(' + [...endings.keys()].join('|') + ')' + boundary, 'g');
const verb = new RegExp(
  '((?<![一-龠])[示表指]|増や|減ら|及ぼ|満た|目指|見直|見出)し(ます|ませんでした|ません)' + boundary,
  'g',
);
// 見直します and 見出します are not forms of する.
const actions =
  '使用|利用|適用|紹介|報告|実施|検討|調査|解析|分析|評価|検証|比較|測定|観測|観察|実験|収集|' +
  '推定|算出|計算|確認|示唆|説明|提案|提示|表示|発表|明示|公表|指示|達成|増加|減少|上昇|低下|' +
  '変化|改善|向上|依存|存在|関連|支持|仮定|意味|必要と|目的と';
const suru = new RegExp('(' + actions + ')し(ます|ませんでした|ません)' + boundary, 'g');
const noun = new RegExp('(?<=[一-龠々ァ-ヶーa-zA-Z\\d%℃℉)）⟧])\\s*(でした|です)' + boundary, 'g');
const afterUnit = new RegExp('(\\d\\s*' + unit.source + ')\\s+(?=[一-龠々ぁ-んァ-ヶー])', 'g');

export function polish(text) {
  return text
    .replace(/\s+([。、！？])/g, '$1')
    .replace(/([。、！？])\s+/g, '$1')
    .replace(/\b([pP])\s+値/g, '$1値')
    .replace(/(?<=[一-龠々ぁ-んァ-ヶー])\s+(?=[一-龠々ぁ-んァ-ヶー\d⟦])/g, '')
    .replace(/(?<=[\d%⟧])\s+(?=[一-龠々ぁ-んァ-ヶー])/g, '')
    .replace(afterUnit, '$1')
    .replace(
      verb,
      (_, stem, form) => stem + { ます: 'す', ません: 'さない', ませんでした: 'さなかった' }[form],
    )
    .replace(ending, (m) => endings.get(m))
    .replace(
      suru,
      (_, stem, form) => stem + { ます: 'する', ません: 'しない', ませんでした: 'しなかった' }[form],
    )
    .replace(noun, (_, m) => (m === 'でした' ? 'であった' : 'である'));
}
