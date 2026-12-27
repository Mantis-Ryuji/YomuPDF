import { overlap, crosses } from './geometry.mjs';

// Use the alignment of whole runs, not keywords in individual prose lines.
export const CAPTION = /^(Fig(?:ure)?\.?|Table)\s*([A-Z]?\d+(?:\.\d+)*|[IVXLCDM]+)\s*(?:[:.—–-]\s*|$)/i;
export const REFS =
  /^(?:(?:\d+|[IVX]+)\.?\s+)?(?:references|bibliography|literature cited|works cited)\s*:?\s*$/i;
const citation = /^\[\d{1,4}\]\s*(?:[A-ZÀ-Ý]|[0-9]|https?:|$)/;
export const EMAIL = /@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+\b/;
const institute =
  /\b(?:univ(?:ersit\w*)?|università|department|school of|institut\w*|laborator\w*|faculty|college|centre|center|group of|research center)\b/i;
const numericAddress = /^[\d]{1,3}\s*[A-ZÀ-Ý][a-zA-ZÀ-ÿ]/;
const initials = /(?:^|[\s,])(?:[A-ZÀ-Ý]\.\s*){1,3}[A-ZÀ-Ý][a-zà-ÿ]{2,}/g;
const affiliation =
  /^(?:\(?received |accepted |revised |published (?:online|by) |corresponding author|[†*∗‡]|\(?copyright\b)/i;

// Some publishers give two adjacent tables exactly the same rule width.
// A table caption in the middle of such a group separates them.
export function separateTables(zones, rules, lines) {
  for (const z of [...zones]) {
    if (z.type !== 'table') continue;
    const matching = rules
      .filter(
        (r) =>
          r.y >= z.y - 0.1 &&
          r.b <= z.b + 0.1 &&
          Math.abs(r.x - z.x - 1) < 2.5 &&
          Math.abs(r.r - z.r + 1) < 2.5,
      )
      .sort((a, b) => a.y - b.y);
    const cuts = lines.filter(
      (l) =>
        l.y > z.y &&
        l.b < z.b &&
        overlap(l, z) > 0.3 * l.width &&
        /^table/i.test(l.text) &&
        CAPTION.test(l.text),
    );
    let start = 0;
    for (const l of cuts) {
      const next = matching.findIndex((r) => r.y >= l.b - 0.3);
      if (next < start + 2 || matching.length - next < 2) continue;
      if (matching[next].y - matching[next - 1].y < l.size * 1.6) continue;
      zones.push({ ...z, b: matching[next - 1].b });
      z.y = matching[next].y;
      start = next;
    }
  }
}

function references(lines, v, body) {
  const head = lines.find((l) => REFS.test(l.text));
  const starts = lines.filter((l) => citation.test(l.text) && !l.text.startsWith('[0]'));
  const dates = lines.filter((l) => /\b(?:19|20)\d\d[a-d]?\b|arxiv:|doi\.org|https?:\/\//i.test(l.text));
  if (!head && (starts.length < 3 || dates.length < 2)) return () => false;
  const column = (l) => (l.x > v.width * 0.46 ? 1 : 0);
  const first = [0, 1].map(
    (col) => starts.filter((l) => column(l) === col).sort((a, b) => a.base - b.base)[0],
  );
  return (l) => {
    if (l === head) return false;
    if (
      head &&
      ((l.base > head.base && (head.x < v.width * 0.46 || column(l) === 1)) ||
        (column(head) === 0 && column(l) === 1 && first[1]))
    )
      return true;
    const begin = first[column(l)];
    if (!begin) return false;
    const continuation = begin.base < v.height * 0.22 && !/^\[1\]/.test(begin.text) && !head;
    return (continuation || l.base >= begin.base - 0.4) && l.x >= begin.x - body * 1.4;
  };
}

function authorInfo(lines, v, body) {
  const names = lines.filter((l) => (l.text.match(initials) || []).length >= 3);
  const addresses = lines.filter((l) => numericAddress.test(l.text) && institute.test(l.text));
  const directory =
    (names.length >= 5 && names.length >= lines.length * 0.25) ||
    addresses.length >= Math.max(3, lines.length * 0.12);
  const mainTitle = lines.find(
    (l) => l.size >= body * 1.16 && l.base < v.height * 0.34 && l.text.length > 6,
  );
  const mail = lines.filter((l) => EMAIL.test(l.text) && l.base < v.height * 0.55);
  let from = Infinity,
    to = -Infinity;
  if (
    mainTitle &&
    mainTitle.x + mainTitle.r > v.width * 0.75 &&
    mainTitle.x + mainTitle.r < v.width * 1.25
  ) {
    const rest = lines.filter((l) => l.base > mainTitle.base && l.base < v.height * 0.6);
    const textStart = rest.find(
      (l) =>
        /^(?:abstract\b|introduction\b|summary\b|\d+[.]?\s+introduction\b)/i.test(l.text) ||
        (l.size <= body * 1.1 &&
          l.text.length > 58 &&
          !institute.test(l.text) &&
          !EMAIL.test(l.text) &&
          !affiliation.test(l.text) &&
          !/^(?:[a-z]?\d+)?[A-Z][a-z]+ (?:[A-Z][a-z]+|[A-Z]\.)/.test(l.text)),
    );
    const after = rest.filter((l) => l.size < mainTitle.size * 0.95);
    const begin = after.find((l) => l.base < (textStart?.base ?? Infinity));
    const stop = textStart?.base ?? (mail.at(-1)?.base || 0) + body;
    if (
      begin &&
      stop > begin.base &&
      (mail.length ||
        /^abstract\b/i.test(textStart?.text || '') ||
        after.some((l) => institute.test(l.text) || affiliation.test(l.text)))
    ) {
      from = begin.base;
      to = stop;
    }
  }
  return (l) => {
    if (
      directory &&
      (names.includes(l) ||
        numericAddress.test(l.text) ||
        institute.test(l.text) ||
        names.length > lines.length * 0.45 ||
        addresses.length > lines.length * 0.18)
    )
      return true;
    if (
      l.base >= from &&
      l.base < to &&
      l.size <= body * 1.25 &&
      l.text.length < 145 &&
      !CAPTION.test(l.text)
    )
      return true;
    return (
      l.base < v.height * 0.32 &&
      l.text.length < 100 &&
      (affiliation.test(l.text) ||
        EMAIL.test(l.text) ||
        (numericAddress.test(l.text) && institute.test(l.text)))
    );
  };
}

// Identify compact rows with repeated left, center or right positions.
// A single justified paragraph or an isolated multi-part equation is not a table.
function borderlessRows(lines, body) {
  const bands = [];
  for (const l of lines) {
    let row = bands.at(-1);
    if (!row || Math.abs(row[0].base - l.base) > body * 0.23) bands.push((row = []));
    row.push(l);
  }
  const accepted = new Set();
  const compact = (l) => l.text.length < 34 && l.size < body * 1.25;
  const aligned = (p, q) =>
    Math.min(Math.abs(p.x - q.x), Math.abs(p.r - q.r), Math.abs((p.r + p.x - q.r - q.x) / 2)) < body * 0.46;
  const similar = (r, q) =>
    Math.abs(r[0].base - q[0].base) < body * 2.9 &&
    r.filter((l) => q.some((t) => aligned(l, t))).length >= 3;
  let run = [];
  function finish() {
    if (run.length >= 3 && run.filter((r) => r.some((c) => /\d/.test(c.text))).length >= 2)
      for (const row of run) for (const l of row) accepted.add(l);
    run = [];
  }
  for (const row of bands) {
    const cells = row.filter(compact);
    if (cells.length < 3) {
      finish();
      continue;
    }
    if (run.length && !similar(cells, run.at(-1))) finish();
    run.push(cells);
  }
  finish();
  return accepted;
}
export function classifiers(lines, view, body, zones) {
  const grid = borderlessRows(
    lines.filter((l) => !zones.some((z) => crosses(z, l))),
    body,
  );
  const isRef = references(lines, view, body);
  const isAuthor = authorInfo(lines, view, body);
  return (l) => {
    if (
      (l.base < view.height * 0.055 || l.base > view.height * 0.965) &&
      l.size <= body * 1.1 &&
      l.text.length < 68
    )
      return 'margin';
    if (grid.has(l)) return 'grid';
    if (isRef(l)) return 'reference';
    if (isAuthor(l)) return 'metadata';
    return '';
  };
}
