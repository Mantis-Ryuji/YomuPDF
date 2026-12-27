import { REFS } from './classify.mjs';
import { singularOf } from './terms.mjs';
import { polish } from './quality.mjs';

// Scan all of a typical paper. On long documents keep the abstract and
// introduction, then sample the rest independently of the current page.
export function termPages(pages) {
  const limit = 32,
    front = 6;
  if (pages.length <= limit) return pages;
  const selected = pages.slice(0, front);
  for (let n = 1; n <= limit - front; n++)
    selected.push(pages[front - 1 + Math.round((n * (pages.length - front)) / (limit - front))]);
  return selected;
}

const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });
const boundary = new Set(
  (
    'a an the and or but nor of to by per with for from about into as at in on via out over than through under ' +
    'between within across among during after before without against that this these those which where whose what ' +
    'who when while if how why whether such both all two three other one each any many some most more less few ' +
    'our ours your their its they them we it he she i us not no only also thus here there however first second ' +
    'new novel present same large small great greater greatest number many total given following order important ' +
    'is are was were be been being do did does has have had may can could should would will might must ' +
    'using used uses based shows show showed found compared measured evaluated performed obtained observed ' +
    'estimated calculated provide provides presented proposed previous different several higher lower high low ' +
    'significant significantly respectively well see fig figure table et al results discussion conclusion ' +
    'study studies paper methods method abstract introduction research section supplementary available'
  ).split(' '),
);
const word = /[A-Za-z]+(?:-[A-Za-z]+)*/g;
const initials = /^[A-Z][A-Z0-9]{1,9}s?$/;
const keywordLine = /^(?:key\s*words?|index terms)\b\s*(?:[:：—–-]\s*|$|(?=[^.!?]{1,90}[,;•]))/i;
const technical =
  /(?:ology|metry|omics|tion|sion|sis|ity|ness|ase|ance|ence|graphy|phyll|ism|ture|morphy|-[a-z]{3,})$/;
const general =
  /^(?:analysis|application|approach|classification|comparison|conclusion|condition|difference|discussion|example|experiment|identification|information|investigation|measurement|observation|performance|publication|reference|result|variation)$/;

// Match a definition only if its initials actually spell the abbreviation.
// A preceding clause or a parenthetical citation must not become a term.
function expansion(text, short, reverse) {
  if (!/[A-Z].*[A-Z]/.test(short)) return;
  const words = text.trim().split(/\s+/).slice(-10);
  const acronym = short.replace(/s$/, '').toUpperCase();
  for (let i = words.length - 1; i >= 0; i--) {
    if (!/^[A-Za-z]+(?:-[A-Za-z]+)*$/.test(words[i])) break;
    if (reverse && i > 0) continue;
    const term = words.slice(i).join(' ');
    const parts = term.split(/[- ]/);
    const letters = (items) =>
      items
        .map((s) => s[0])
        .join('')
        .toUpperCase();
    if (
      letters(parts) === acronym ||
      letters(parts.filter((s) => !/^(?:of|and|the|for|in|to|at|by|on|with|from)$/i.test(s))) === acronym
    )
      return term;
  }
}

function definitions(text, add) {
  for (const m of text.matchAll(/\(([a-zA-Z][a-zA-Z0-9]{1,9})\)/g)) {
    const full = expansion(text.slice(0, m.index), m[1], false);
    if (full) add(full, m[1]);
  }
  for (const m of text.matchAll(/\b([a-zA-Z][a-zA-Z0-9]{1,9})\s*\(([A-Za-z -]{4,100})\)/g)) {
    const full = expansion(m[2], m[1], true);
    if (full) add(full, m[1]);
  }
}

function formOf(text) {
  return text.replace(/[A-Za-z]+/g, (s) => (/[A-Z].*[A-Z]|[a-z][A-Z]/.test(s) ? s : s.toLowerCase()));
}

// Input is already layout-filtered. Count contiguous word groups, never
// crossing punctuation, a formula or a sentence/paragraph boundary.
export function termCandidates(blocks, manual) {
  const entries = new Map(),
    definitionsByName = new Map();
  const contexts = [],
    passages = [];
  const record = (text) => {
    const form = formOf(text.trim().replace(/\s+/g, ' '));
    if (
      form.length < 4 ||
      form.length > 90 ||
      initials.test(form) ||
      !/^[a-zA-Z]+(?:[ -][a-zA-Z]+)*$/.test(form)
    )
      return;
    const key = form
      .toLowerCase()
      .replace(/-/g, ' ')
      .replace(/[a-z]+$/, singularOf);
    if (!entries.has(key)) entries.set(key, { key, source: form, forms: new Set(), count: 0 });
    const entry = entries.get(key);
    entry.forms.add(form);
    if (form === key) entry.source = form;
    return entry;
  };
  const define = (text, short) => {
    const entry = record(text);
    if (!entry) return;
    const name = short.replace(/s$/, '');
    if (!definitionsByName.has(name)) definitionsByName.set(name, entry.key);
    else if (definitionsByName.get(name) !== entry.key) definitionsByName.set(name, null);
    entry.abbreviation = name;
  };
  let nextKeywords = false;
  for (const { template, kind, before, after } of blocks) {
    if (!['body', 'title', 'heading', 'caption', 'small'].includes(kind)) continue;
    // Count an actual sentence spanning columns or pages once, on the
    // side where it starts, without modifying either source rectangle.
    let text = template.slice(before?.right.length || 0, after ? -after.left.length : undefined);
    text = (text + (after?.text || '')).trim();
    if (REFS.test(text)) break;
    if (!text || /^(?:https?:\/\/|doi:)/i.test(text)) continue;
    const header = text.match(keywordLine);
    const keywords = header || (nextKeywords && /[,;•]/.test(text) && text.length < 300);
    nextKeywords = !!header && header[0].length === text.length;
    if (keywords) {
      // PDF layout can merge the keyword list and the next paragraph.
      const tail = text.slice(header?.[0].length || 0);
      const list = tail.split(/[.。]/, 1)[0];
      definitions(list, define);
      for (const part of list.split(/[,;•·]/)) {
        const term = part.replace(/\s*\([A-Z0-9]+s?\)$/, '').trim();
        if (term.split(/\s+/).length > 6) continue;
        const entry = record(term);
        if (entry) entry.keyword = true;
      }
      text = tail.slice(list.length + 1).trim();
      if (!text) continue;
    }
    for (const { segment } of sentences.segment(text)) {
      const original = segment.trim();
      if (
        kind === 'body' &&
        original.length <= 360 &&
        !/["“”「」\uE000\uE001]|https?:\/\/|@\w+\./.test(original)
      )
        contexts.push(original);
      // A manually translated phrase is a boundary. Its internal word
      // groups should not be rediscovered as independent automatic terms.
      const s = manual.count
        ? original.replace(manual.regex, (m) => (manual.lookup(m) ? ';' : m))
        : original;
      passages.push(s);
      definitions(s, define);
      const run = [];
      let end = 0;
      for (const m of s.matchAll(word)) {
        const token = m[0];
        if (/\S/.test(s.slice(end, m.index))) run.length = 0;
        end = m.index + token.length;
        if (
          token.length < 2 ||
          boundary.has(token.toLowerCase()) ||
          /^\d/.test(s.slice(end)) ||
          /\d/.test(s[m.index - 1] || '') ||
          /ly$/i.test(token) ||
          (/ed$/i.test(token) &&
            !/-|supervised|controlled|randomized|mixed|fixed|weighted/i.test(token)) ||
          (!run.length && /^use$/i.test(token))
        ) {
          run.length = 0;
          continue;
        }
        run.push(m.index);
        if (run.length > 4) run.shift();
        for (const start of run) {
          if (start === m.index && !technical.test(singularOf(token.toLowerCase()))) continue;
          const entry = record(s.slice(start, end));
          if (!entry) continue;
          entry.count++;
          if (kind === 'title' || kind === 'heading') entry.heading = true;
        }
      }
    }
  }

  const ranked = [];
  for (const e of entries.values()) {
    if (e.abbreviation && definitionsByName.get(e.abbreviation) !== e.key) delete e.abbreviation;
    const explicit = e.abbreviation || e.keyword;
    const size = e.key.split(' ').length;
    if (!explicit && (e.count < (size === 1 ? 3 : 2) || general.test(e.key))) continue;
    const forms = [...e.forms];
    if (
      manual.count &&
      forms.some((form) => [...form.matchAll(manual.regex)].some(([s]) => manual.lookup(s)))
    )
      continue;
    const score =
      (e.abbreviation ? 200 : e.keyword ? 100 : 0) +
      (e.heading ? 4 : 0) +
      Math.min(e.count, 30) * 2 +
      size;
    ranked.push({ ...e, forms, score });
  }
  const selected = [],
    corpus = passages.join('\n');
  for (const entry of ranked.sort((a, b) => b.score - a.score)) {
    // Do not turn "leaf area index" into three competing entries.
    if (
      !entry.keyword &&
      !entry.abbreviation &&
      selected.some(
        (other) => other.count >= entry.count && (' ' + other.key + ' ').includes(' ' + entry.key + ' '),
      )
    )
      continue;
    // A definition can include words that would normally break a run, e.g.
    // "at" in "diameter at breast height". Count the full expression so
    // its parts do not compete with it. Only keep spellings in the paper.
    if (entry.abbreviation || entry.keyword) {
      const pattern = entry.forms.map((s) => s.replace(/[ -]/g, '[ -]')).join('|');
      const mentions = corpus.match(new RegExp('\\b(?:' + pattern + ')s?\\b', 'gi')) || [];
      entry.count = Math.max(entry.count, mentions.length);
      entry.forms = [...new Set([...entry.forms, ...mentions.map(formOf)])];
    }
    // All forms were restricted to letters, spaces and hyphens above.
    const term = new RegExp('\\b(?:' + entry.forms.join('|') + ')\\b', 'i');
    const examples = contexts.filter((s) => s.length > entry.source.length + 6 && term.test(s));
    const definition = entry.abbreviation && new RegExp('\\b' + entry.abbreviation + 's?\\b');
    const example = (definition && examples.find((s) => definition.test(s))) || examples[0];
    if (example) {
      entry.context = example.replace(term, '"$&"');
      entry.other = examples.find((s) => s !== example);
    }
    selected.push(entry);
    if (selected.length === 24) break;
  }
  return selected;
}

// Ask Chrome to keep the term in its actual sentence first. Accept exactly
// one quoted span. A failed lookup must never stop a paper's translation.
export async function resolveTerm(candidate, translate, signal, override) {
  const { source, abbreviation, forms, context, keyword } = candidate;
  const entry = (target) => ({ source, forms, target, abbreviation, keyword: !!keyword });
  signal.throwIfAborted();
  if (override !== undefined) return entry(override);
  async function request(input) {
    signal.throwIfAborted();
    try {
      return (await translate(input)).trim();
    } catch {
      return '';
    } finally {
      signal.throwIfAborted();
    }
  }
  function read(result, quoted = false) {
    if (quoted) {
      const spans = [...result.matchAll(/「([^「」]+)」|“([^“”]+)”|"([^"]+)"/g)];
      if (spans.length !== 1) return;
      result = spans[0][1] || spans[0][2] || spans[0][3];
    } else result = result.replace(/^キーワード\s*[：:]\s*/, '');
    if (abbreviation) result = result.replace(new RegExp('[（(]' + abbreviation + '[）)]$', 'i'), '');
    const value = result.trim().replace(/[。.]$/, '');
    if (
      !/[ぁ-んァ-ヶ一-龠]/.test(value) ||
      /[。、「」！？⟦⟧()（）：:\d\uE000\uE001\r\n]|(?:ました|ます|です|でした|ません|である|であった|した|された|される|している)$/.test(
        value,
      )
    )
      return;
    const target = polish(value);
    if (target.length <= 60 && target.length <= source.length * 2) return target;
  }
  const phrase = abbreviation ? source + ' (' + abbreviation + ')' : 'Keywords: ' + source;
  const target = context && read(await request(context), true);
  if (!target) {
    const fallback = read(await request(phrase));
    return fallback ? entry(fallback) : undefined;
  }

  // Quoting a compound can make it overly literal. Only shorten it or
  // switch to a different sense if an unquoted sentence supports the edit.
  if (/^[一-龠ァ-ヶー]+の[一-龠ァ-ヶー]+$/.test(target)) {
    const evidence = polish(await request(candidate.other || context.replaceAll('"', '')));
    const compact = target.replace('の', '');
    if (evidence.includes(compact)) return entry(compact);
    if (evidence && !evidence.includes(target)) {
      const alternate = read(await request(phrase));
      if (alternate && alternate !== evidence.replace(/[。.]$/, '') && evidence.includes(alternate))
        return entry(alternate);
    }
  }
  return entry(target);
}
