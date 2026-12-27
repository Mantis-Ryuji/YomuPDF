// Keep identifiers, references and formula tokens intact. Explicit glossary
// entries always take priority. No subject-specific replacements are used.
const literal = new RegExp(
  [
    /\uE000\d+\uE001|https?:\/\/[^\s]+|\[\s*\d+[\d,\s.pP–-]*\]/,
    /\b(?:[A-Za-z]*[a-z][A-Z][A-Za-z0-9]*|[A-Z]{2,}[a-z][A-Za-z0-9]*\d+[A-Za-z0-9]*|[A-Z]{1,6}\d{1,8}[A-Z0-9]*)\b/,
    // "NO levels" uses a chemical symbol. "NO CHANGE" can be a heading.
    /\bNO(?=\s+(?:levels?|concentrations?|emissions?|production|release|synthesis)\b)/,
    /\b(?:Dr|Prof|Mr|Mrs|Ms)\.\s+[A-Z][a-z]+(?:[- ][A-Z][a-z]+){1,3}/,
    /\b[A-Z][a-z]+(?:[- ][A-Z][a-z]+){1,3}(?=: (?:[A-Z][a-z]+,|[A-Z][a-z]+ curation)| (?:reports|declares|declared|reported) )/,
    /\b[a-z]{3,}\b(?= (?:Python |R |JavaScript )?(?:package|module)\b)/,
  ]
    .map((pattern) => pattern.source)
    .join('|'),
  'g',
);
const irregular = new Map([
  ['analysis', 'analyses'],
  ['axis', 'axes'],
  ['basis', 'bases'],
  ['class', 'classes'],
  ['criterion', 'criteria'],
  ['hypothesis', 'hypotheses'],
  ['index', 'indices'],
  ['matrix', 'matrices'],
  ['phenomenon', 'phenomena'],
  ['thesis', 'theses'],
]);
const escape = (s) => s.replace(/[.*+?^$()|[\]\\]/g, '\\$&');

function pluralOf(word) {
  if (irregular.has(word)) return irregular.get(word);
  if (word.length < 3 || /s$/.test(word)) return word;
  if (/[^aeiou]y$/.test(word)) return word.slice(0, -1) + 'ies';
  return word + (/(?:[xz]|ch|sh)$/.test(word) ? 'es' : 's');
}

export function glossary(input = '') {
  const pairs = new Map();
  for (const row of input.split(/\r?\n/)) {
    const pos = row.indexOf('=');
    if (pos < 1) continue;
    const from = row.slice(0, pos).trim().replace(/\s+/g, ' ').replace(/[‐‑]/g, '-'),
      to = row.slice(pos + 1).trim();
    if (!from || !to || /[\uE000\uE001⟦⟧]/.test(from + to) || from.length > 100 || to.length > 160)
      continue;
    pairs.set(from, to);
    if (pairs.size >= 150) break;
  }
  // Resolve explicit plurals before generating capitalized variants, so
  // "Sites" follows a "sites" override regardless of the order of the rows.
  const spellings = new Map(pairs);
  const add = (key, value) => {
    if (!spellings.has(key)) spellings.set(key, value);
  };
  const ordinary = (s) => s.length >= 2 && /^[a-z]+(?:[ -][a-z]+)*$/.test(s);
  for (const [from, to] of pairs) {
    if (ordinary(from)) add(from.replace(/[a-z]+$/, pluralOf), to);
  }
  for (const [from, to] of [...spellings]) {
    if (!ordinary(from)) continue;
    add(from[0].toUpperCase() + from.slice(1), to);
    add(
      from.replace(/\b[a-z]/g, (c) => c.toUpperCase()),
      to,
    );
  }
  const words = new Set([...spellings.keys()].flatMap((s) => s.split(' ')));
  const alternatives = [...spellings.keys()]
    .sort((a, b) => b.length - a.length)
    .map(escape)
    .join('|');
  return {
    regex: alternatives
      ? new RegExp('(?<![A-Za-z0-9])(?:' + alternatives + ')(?![A-Za-z0-9])|' + literal.source, 'g')
      : literal,
    lookup: (s) => spellings.get(s),
    hasWord: (s) => words.has(s),
    replacement: (s) => spellings.get(s) ?? s,
    version: pairs.size ? JSON.stringify([...pairs]) : '',
    count: pairs.size,
  };
}

// The model may insert spaces inside a Japanese compound. Avoid matching
// "サイト" inside "ウェブサイト" or an identifier inside a longer name.
function occurrences(text, phrase) {
  const compact = phrase.replace(/\s/g, '');
  if (compact.length < 2 || !/[ぁ-んァ-ヶ一-龠]/.test(compact)) return [];
  const left = /^[ァ-ヶー]/.test(compact) ? '(?<![ァ-ヶー])' : '(?<![A-Za-z0-9])';
  const right = /[ァ-ヶー]$/.test(compact) ? '(?![ァ-ヶー])' : '(?![A-Za-z0-9])';
  const pattern = [...compact].map(escape).join('\\s*');
  return [...text.matchAll(new RegExp(left + pattern + right, 'g'))];
}

// Keep the English words in context when possible. Accept a substitution
// only when every occurrence can be accounted for without overlapping.
export async function alignTerms(text, visible, translate, protect) {
  const edits = [];
  for (const [target, { sources, count, quoted }] of visible) {
    // A single ambiguous term can be quoted for another pass. Its Japanese
    // translation may be different in context than it is in isolation.
    let matches = quoted
      ? [...text.matchAll(/「[^「」⟦⟧\d。、！？]{1,80}」/g)]
      : occurrences(text, target);
    if (quoted && text.match(/[「」]/g)?.length !== 2 * count) return {};
    if (!quoted && !matches.length) {
      for (const source of sources) {
        const translated = await translate(source);
        matches = occurrences(text, translated);
        if (!matches.length && /^[一-龠ァ-ヶー]+の[一-龠ァ-ヶー]+$/.test(translated))
          matches = occurrences(text, translated.replace('の', ''));
        if (matches.length) break;
      }
    }
    if (matches.length !== count) return { ambiguous: target };
    for (const m of matches) edits.push({ start: m.index, end: m.index + m[0].length, target });
  }
  let start = text.length;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    if (edit.end > start) return {};
    text = text.slice(0, edit.start) + protect(edit.target) + text.slice(edit.end);
    start = edit.start;
  }
  return { text };
}
