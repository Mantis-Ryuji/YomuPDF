// Keep identifiers, references and formula tokens intact. Explicit glossary
// entries always take priority. No subject-specific replacements are used.
const literal =
  /\uE000\d+\uE001|https?:\/\/[^\s]+|\[\s*\d+[\d,\s.pP–-]*\]|\b(?:[A-Za-z]*[a-z][A-Z][A-Za-z0-9]*|[A-Z]{2,}[a-z][A-Za-z0-9]*\d+[A-Za-z0-9]*|[A-Z]{1,6}\d{1,8}[A-Z0-9]*)\b|\b(?:Dr|Prof|Mr|Mrs|Ms)\.\s+[A-Z][a-z]+(?:[- ][A-Z][a-z]+){1,3}|\b[A-Z][a-z]+(?:[- ][A-Z][a-z]+){1,3}(?=: (?:[A-Z][a-z]+,|[A-Z][a-z]+ curation)| (?:reports|declares|declared|reported) )|\b[a-z]{3,}\b(?= (?:Python |R |JavaScript )?(?:package|module)\b)/g;
export function glossary(input = '') {
  const pairs = new Map();
  for (const row of input.split(/\r?\n/)) {
    const pos = row.indexOf('=');
    if (pos < 1) continue;
    const from = row.slice(0, pos).trim(),
      to = row.slice(pos + 1).trim();
    if (!from || !to || /[\uE000\uE001⟦⟧]/.test(from + to) || from.length > 100 || to.length > 160)
      continue;
    pairs.set(from, to);
    if (pairs.size >= 150) break;
  }
  if (!pairs.size) return { regex: literal, replacement: (t) => t, version: '' };
  const alternatives = [...pairs.keys()]
    .sort((a, b) => b.length - a.length)
    .map((s) => s.replace(/[.*+?^$()|[\]\\]/g, '\\$&'))
    .join('|');
  return {
    regex: new RegExp('(?<![A-Za-z0-9])(?:' + alternatives + ')(?![A-Za-z0-9])|' + literal.source, 'g'),
    replacement: (t) => pairs.get(t) || t,
    version: JSON.stringify([...pairs]),
  };
}
