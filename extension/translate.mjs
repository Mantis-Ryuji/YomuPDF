import { CAPTION } from './classify.mjs';
import { alignTerms, glossary } from './terms.mjs';
import { checkTranslation, numericCounts, polish, quantity, unitName } from './quality.mjs';

// Chrome's on-device translation specialist. No API key or remote fallback.
const PAIR = { sourceLanguage: 'en', targetLanguage: 'ja' };
export const availability = async () =>
  typeof self.Translator === 'undefined'
    ? 'unavailable'
    : Translator.availability(PAIR).catch(() => 'unavailable');
export const createEngine = (progress, signal) =>
  Translator.create({
    ...PAIR,
    signal,
    monitor: (m) => m.addEventListener('downloadprogress', (e) => progress(e.loaded)),
  });
const headings = new Map([
  ['abstract', '要旨'],
  ['introduction', 'はじめに'],
  ['background', '背景'],
  ['results', '結果'],
  ['discussion', '考察'],
  ['related work', '関連研究'],
  ['conclusion', '結論'],
  ['conclusions', '結論'],
  ['acknowledgments', '謝辞'],
  ['acknowledgements', '謝辞'],
  ['funding', '研究資金'],
  ['methods', '方法'],
  ['materials and methods', '材料と方法'],
  ['references', '参考文献'],
  ['data availability', 'データの利用可能性'],
  ['results and discussion', '結果と考察'],
  ['supplementary information', '補足情報'],
  ['overview', '概要'],
  ['appendix', '付録'],
]);
export function plainText(block, translated) {
  return translated.replace(/\uE000(\d+)\uE001/g, (_, n) => block.formulas[n]?.label || '');
}
const defaults = glossary();
const termTranslations = new WeakMap();
const placeholder = /⟦\s*(\d{1,5})\s*⟧/g;
const sentence = new Intl.Segmenter('en', { granularity: 'sentence' });
const marker = (i) => '⟦' + String(i).padStart(3, '0') + '⟧';

function sentences(text) {
  const result = [];
  for (const { segment } of sentence.segment(text)) {
    const prev = result.at(-1);
    if (prev && /\b(?:Fig|Figs|Eq|Eqs|Dr|Prof|Ref|Refs|No|e\.g|i\.e|et al)\.\s*$/i.test(prev))
      result[result.length - 1] += segment;
    else result.push(segment);
  }
  return result;
}

function chunks(text, limit, termsMap) {
  if (text.length <= limit) return [text];
  const arr = [];
  let chunk = '';
  for (const segment of sentences(text)) {
    if (chunk && chunk.length + segment.length > limit) {
      arr.push(chunk);
      chunk = '';
    }
    chunk += segment;
    while (chunk.length > limit) {
      let cut = chunk.lastIndexOf(' ', limit);
      if (cut < 0.4 * limit) cut = limit;
      // Never bisect a glossary phrase, citation, URL or formula token.
      for (const m of chunk.matchAll(termsMap.regex)) {
        if (m.index >= cut) break;
        const end = m.index + m[0].length;
        if (end > cut) {
          cut = m.index || end;
          break;
        }
      }
      arr.push(chunk.slice(0, cut));
      chunk = chunk.slice(cut).trimStart();
    }
  }
  if (chunk) arr.push(chunk);
  return arr.map((s) => s.trim()).filter(Boolean);
}

function prepare(source, termsMap, { hideTerms, numbers, quote }) {
  const values = [],
    visible = new Map();
  const protect = (s) => marker(values.push(s) - 1);
  let input = source.replace(termsMap.regex, (term) => {
    const to = termsMap.lookup(term);
    // Mixed case alone does not make mL or kPa an identifier. The checker
    // needs to see the complete measurement, including a denominator.
    if (!to && unitName.test(term)) return term;
    if (!to || to === term || hideTerms || term.length < 2 || !/^[a-zA-Z]+(?:[ -][a-zA-Z]+)*$/.test(term))
      return protect(to ?? term);
    if (!visible.has(to)) visible.set(to, { sources: new Set(), count: 0, quoted: to === quote });
    const group = visible.get(to);
    group.sources.add(term);
    group.count++;
    return group.quoted ? '"' + term + '"' : term;
  });
  // Keep quantities visible to the checker even on a masked retry.
  // Identifiers, citations, formulas and user terms are verified separately.
  const firstNumber = numbers ? values.length : Infinity;
  const checked = (s) =>
    s.replace(placeholder, (_, i) => (Number(i) >= firstNumber ? values[Number(i)] : ' '));
  if (numbers) {
    const tokens = new RegExp(placeholder.source + '|' + quantity.source, 'g');
    input = numericCounts(input).replace(tokens, (s) => (s.startsWith('⟦') ? s : protect(s)));
  }
  return { input, visible, values, protect, checked };
}

function restore(text, values) {
  const seen = new Set();
  const result = text.replace(placeholder, (_, i) => {
    const n = Number(i);
    if (n >= values.length || seen.has(n)) return '⟦';
    seen.add(n);
    return values[n];
  });
  return seen.size === values.length && !/[⟦⟧]/.test(result) ? result : null;
}

async function part(engine, source, signal, stats, termsMap, report) {
  const units = sentences(source)
    .map((s) => s.trim())
    .filter(Boolean);
  const call = async (s) => {
    signal.throwIfAborted();
    stats.requests++;
    const res = await engine.translate(s, { signal });
    signal.throwIfAborted();
    if (typeof res !== 'string') throw new Error('翻訳結果を取得できませんでした。');
    return res.trim();
  };
  const translateTerm = async (s) => {
    // This memo lives only as long as the document's translator.
    if (!termTranslations.has(engine)) termTranslations.set(engine, new Map());
    const memo = termTranslations.get(engine);
    if (!memo.has(s)) memo.set(s, await call(s));
    return memo.get(s);
  };
  const attempt = async ({ hideTerms, quote, reasons = [] } = {}) => {
    const { input, visible, values, protect, checked } = prepare(source, termsMap, {
      hideTerms,
      quote,
      numbers: reasons.includes('numbers'),
    });
    if (!/[a-zA-Z]{2}/.test(input)) {
      const text = restore(input, values);
      return text ? { text, issues: [] } : { issues: ['tokens'] };
    }
    const alternate = reasons.includes('tokens');
    const request = alternate ? input.replace(placeholder, 'ZXQ$1XZ') : input;
    const omitStop =
      (reasons.includes('english') || reasons.includes('negation')) && /[.?!]$/.test(request);
    let result = await call(omitStop ? request.slice(0, -1) : request);
    if (!result) return { issues: ['english'] };
    if (omitStop && !/[.?!。！？]$/.test(result))
      result += { '.': '。', '!': '！', '?': '？' }[request.at(-1)];
    if (alternate) result = result.replace(/ZXQ\s*(\d{1,5})\s*XZ/gi, '⟦$1⟧');
    if (visible.size) {
      const aligned = await alignTerms(result, visible, translateTerm, protect);
      if (!aligned.text) return { issues: ['terms'], ambiguous: aligned.ambiguous };
      result = aligned.text;
    }
    const text = restore(polish(result), values);
    if (!text) return { issues: ['tokens'] };
    const en = checked(input);
    const ja = checked(result);
    const issues = checkTranslation(en, ja);
    // A correct number or a negative in another sentence can otherwise
    // conceal a local error. Only align sentences when the counts agree.
    if (!issues.length && units.length > 1) {
      const from = sentences(en);
      const to = sentences(ja);
      if (from.length === to.length)
        for (let i = 0; i < from.length; i++) issues.push(...checkTranslation(from[i], to[i]));
    }
    return { text, issues };
  };
  const smaller = async (parts) => {
    stats.retries++;
    const out = [];
    for (const s of parts) out.push(await part(engine, s, signal, stats, termsMap, report));
    return out
      .map((text, i) => (i && text === parts[i] && out[i - 1] === parts[i - 1] ? ' ' + text : text))
      .join('');
  };
  try {
    let candidate = await attempt();
    if (candidate.ambiguous && !/["“”「」]/.test(source)) {
      stats.retries++;
      candidate = await attempt({ quote: candidate.ambiguous });
    }
    if (candidate.issues.includes('terms')) {
      if (units.length > 1) return smaller(units);
      stats.retries++;
      candidate = await attempt({ hideTerms: true });
    }
    // Retry whole sentences instead of translating disconnected fragments
    // either side of a dropped term. Do not discard a negation in the process.
    if (
      units.length > 1 &&
      (candidate.issues.length ||
        (candidate.text.match(/[。！？!?]/g)?.length || 0) < units.filter((s) => /[.?!]$/.test(s)).length)
    )
      return smaller(units);
    if (
      candidate.issues.length &&
      (/[.?!]$/.test(source) || candidate.issues.some((i) => i === 'tokens' || i === 'numbers'))
    ) {
      stats.retries++;
      const retried = await attempt({ hideTerms: true, reasons: candidate.issues });
      if (!retried.issues.length) return retried.text;
      if (!retried.issues.includes('tokens')) candidate = retried;
    }
    if (!candidate.issues.length) return candidate.text;
    for (const issue of candidate.issues) report(issue);
    return source;
  } catch (e) {
    if (e.name !== 'QuotaExceededError') throw e;
    if (units.length > 1) return smaller(units);
    if (source.length < 130) throw e;
    const parts = chunks(source, Math.floor(source.length / 2), termsMap);
    if (parts.length < 2) throw e;
    return smaller(parts);
  }
}
export async function translateBlock(
  engine,
  block,
  signal,
  stats,
  termsMap = defaults,
  report = () => {},
) {
  signal.throwIfAborted();
  const base = block.template.trim();
  let src = base,
    prefix = '';
  const section = block.kind === 'heading' && src.match(/^((?:\d+\.)+\d*\.?\s+)(.+)$/);
  if (section) {
    src = section[2];
    prefix = section[1];
  }
  const exact =
    termsMap.lookup(src) ??
    (block.kind === 'heading' && headings.has(src.toLowerCase())
      ? termsMap.lookup(src.toLowerCase())
      : null);
  if (exact) return prefix + exact;
  if (block.kind === 'heading' && headings.has(src.toLowerCase()))
    return prefix + headings.get(src.toLowerCase());
  const cap = src.match(CAPTION);
  if (cap) {
    prefix = (/^table/i.test(cap[1]) ? '表' : '図') + cap[2] + '　';
    src = src.slice(cap[0].length);
  }
  if (/^Keywords:\s/i.test(src)) {
    prefix = 'キーワード　';
    src = src.replace(/^Keywords:\s+/i, '');
  }
  const outputs = [];
  for (const s of chunks(src, 900, termsMap))
    outputs.push(await part(engine, s, signal, stats, termsMap, report));
  const text = prefix + outputs.join('');
  if (!text.trim()) throw new Error('翻訳文が空です。');
  return text;
}
