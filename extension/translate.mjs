import { CAPTION } from './classify.mjs';
import { glossary } from './terms.mjs';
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
const placeholder = /⟦\s*(\d{1,5})\s*⟧/g;
const sentence = new Intl.Segmenter('en', { granularity: 'sentence' });

function chunks(text, limit = 900) {
  if (text.length <= limit) return [text];
  const arr = [];
  let chunk = '';
  for (const { segment } of sentence.segment(text)) {
    if (chunk && chunk.length + segment.length > limit) {
      arr.push(chunk);
      chunk = '';
    }
    chunk += segment;
    while (chunk.length > limit) {
      let cut = chunk.lastIndexOf(' ', limit);
      if (cut < 0.4 * limit) cut = limit;
      if (chunk.lastIndexOf('\uE000', cut - 1) > chunk.lastIndexOf('\uE001', cut - 1))
        cut = chunk.lastIndexOf('\uE000', cut - 1);
      arr.push(chunk.slice(0, cut));
      chunk = chunk.slice(cut);
    }
  }
  if (chunk) arr.push(chunk);
  return arr.map((s) => s.trim()).filter(Boolean);
}

async function part(engine, source, signal, stats, termsMap) {
  const special = termsMap.regex;
  signal.throwIfAborted();
  const terms = [];
  const masked = source.replace(
    special,
    (term) => '⟦' + String(terms.push(termsMap.replacement(term)) - 1).padStart(3, '0') + '⟧',
  );
  if (!/[a-zA-Z]{2}/.test(masked)) return source.replace(special, (t) => termsMap.replacement(t));
  const call = async (s) => {
    stats.requests++;
    const res = await engine.translate(s, { signal });
    if (!res?.trim()) throw new Error('空の翻訳結果が返りました。');
    return res.trim();
  };
  let result;
  try {
    result = await call(masked);
  } catch (e) {
    if (e.name !== 'QuotaExceededError' || source.length < 130) throw e;
    const parts = [];
    for (const piece of chunks(source, Math.floor(source.length / 2)))
      parts.push(await part(engine, piece, signal, stats, termsMap));
    return parts.join('');
  }
  // Long inputs occasionally come back with one whole sentence left in
  // English. Retry just that sentence, keeping protected names untouched.
  for (const m of result.matchAll(/\b[A-Z][A-Za-z'-]+(?:[ ,]+[A-Za-z'-]+){5,}[.!?]/g)) {
    const fragment = m[0];
    if (!masked.includes(fragment) || (fragment.match(/\b[a-z]{3,}/g) || []).length < 3) continue;
    stats.retries++;
    // Avoid sending an identical segment twice. Supply punctuation after
    // decoding, and retain the source if a second pass still has no Japanese.
    const again = await call(fragment.slice(0, -1));
    if (/[ぁ-んァ-ヶ一-龯]/.test(again)) {
      const mark = { '.': '。', '!': '！', '?': '？' }[fragment.at(-1)];
      result = result.replace(fragment, () => (/[。！？.!?]$/.test(again) ? again : again + mark));
    }
  }
  if (!terms.length) return result;
  const seen = new Set();
  const unmasked = result.replace(placeholder, (_, i) => {
    const n = Number(i);
    if (n >= terms.length || seen.has(n)) return '⟦';
    seen.add(n);
    return terms[n];
  });
  if (seen.size === terms.length && !/[⟦⟧]/.test(unmasked)) return unmasked;
  // Some models drop or alter placeholders. Prefer another sentence-sized
  // translation, then fall back to literal math with the surrounding text translated.
  stats.retries++;
  const sentences = Array.from(sentence.segment(source), (s) => s.segment.trim()).filter(Boolean);
  if (sentences.length > 1 && sentences.every((s) => s.length < source.length)) {
    const out = [];
    for (const s of sentences) out.push(await part(engine, s, signal, stats, termsMap));
    return out.join('');
  }
  const pieces = [];
  let at = 0;
  for (const match of source.matchAll(special)) {
    const left = source.slice(at, match.index).trim();
    if (left) pieces.push(/[A-Za-z]{2}/.test(left) ? await call(left) : left);
    pieces.push(termsMap.replacement(match[0]));
    at = match.index + match[0].length;
  }
  const tail = source.slice(at).trim();
  if (tail) pieces.push(/[A-Za-z]{2}/.test(tail) ? await call(tail) : tail);
  return pieces.join(' ');
}
export async function translateBlock(engine, block, signal, stats, termsMap = defaults) {
  const base = block.template.trim();
  let src = base,
    prefix = '';
  const section = block.kind === 'heading' && src.match(/^((?:\d+\.)+\d*\.?\s+)(.+)$/);
  if (section) {
    src = section[2];
    prefix = section[1];
  }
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
  for (const s of chunks(src)) outputs.push(await part(engine, s, signal, stats, termsMap));
  const text =
    prefix +
    outputs
      .join('')
      .replace(/([。、！？])\s+/g, '$1')
      .replace(/\s+([。、])/g, '$1');
  if (!text.trim()) throw new Error('翻訳文が空です。');
  return text;
}

const CACHE_VERSION = 'en-ja-v6';
const dbPromise = new Promise((resolve) => {
  try {
    const r = indexedDB.open('yomu.translations', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('blocks');
    r.onerror = r.onblocked = () => resolve(null);
    r.onsuccess = () => {
      r.result.onversionchange = () => r.result.close();
      resolve(r.result);
    };
  } catch {
    resolve(null);
  }
});
const digest = async (s) => {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, '0')).join('');
};
const access = async (type, cb) => {
  const db = await dbPromise;
  if (!db) throw new Error('キャッシュを開けません。');
  return new Promise((resolve, reject) => {
    const tx = db.transaction('blocks', type),
      r = cb(tx.objectStore('blocks'));
    tx.oncomplete = () => resolve(r.result);
    tx.onabort = tx.onerror = () => reject(tx.error || new Error('キャッシュを更新できません。'));
  });
};
export const clearCache = () => access('readwrite', (s) => s.clear());
export const cacheCount = () => access('readonly', (s) => s.count());
export const keyFor = (b, terms = '') =>
  digest(JSON.stringify([CACHE_VERSION, terms, b.kind, b.text, b.template, b.before?.text, b.after?.text]));
export async function findCached(blocks, terms) {
  const keys = await Promise.all(blocks.map((b) => keyFor(b, terms)));
  const db = await dbPromise;
  if (!db) throw new Error('キャッシュが無効です。');
  return new Promise((resolve, reject) => {
    const tx = db.transaction('blocks'),
      s = tx.objectStore('blocks');
    const reqs = keys.map((k) => s.get(k));
    tx.oncomplete = () => resolve(reqs.map((r, i) => ({ key: keys[i], value: r.result })));
    tx.onabort = tx.onerror = () => reject(tx.error);
  });
}
export const storeBlock = (k, v) => access('readwrite', (s) => s.put(v, k));
