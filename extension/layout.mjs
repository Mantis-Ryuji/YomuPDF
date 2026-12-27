import { CAPTION, REFS, EMAIL, classifiers, separateTables } from './classify.mjs';
import { matrix, overlap, crosses, union, zonesFor } from './geometry.mjs';

const MATH = /\b(?:CM(?:SY|EX|MI|BX|SS|R)|MS[AB]M|STIX\w*Math|CMSL)\d*|math|symbol|dingbat/i;
const EMPH = /bold|black|medi|demi|cmbx|heavy|(?:[-+,]bd\b)/i;
const ITALIC = /ital|obliq|[-,]it\b|\.I\b|cmti/i;
const PROSE = /[A-Za-z]{3}/;
const EQUATION = /[=∥∈∑∏→⇒∫∗⊤√≃≈≥≤±⊕⊗]/;
const clean = (s) =>
  s
    .normalize('NFKC')
    .replace(/\u00ad/g, '')
    .replace(/‐/g, '-')
    .replace(/[\s\u0000-\u001f]+/g, ' ')
    .trim();

function tokens(v, items, fonts, formFonts) {
  const out = [];
  for (const item of items) {
    if (!item.str?.trim() || item.dir === 'ttb' || formFonts.has(item.fontName)) continue;
    const t = matrix(v.transform, item.transform);
    if (t[0] <= 0 || Math.abs(t[1]) > 0.04 * t[0] || t[3] >= 0) continue;
    const f = fonts[item.fontName] || {},
      size = Math.abs(t[3]),
      face = f.name || f.fontFamily || '';
    const ascent = f.ascent > 0 ? Math.min(1.1, Math.max(0.79, f.ascent + 0.06)) : 0.85;
    const descent = f.descent < 0 ? Math.min(0.37, Math.max(0.21, -f.descent + 0.025)) : 0.25;
    let text = clean(item.str);
    const softEnd = /\u00ad\s*$/.test(item.str);
    // A discretionary hyphen may be a separate, zero-width glyph.
    if (!text && softEnd && Math.abs(out.at(-1)?.base - t[5]) < size * 0.25) out.at(-1).softEnd = true;
    if (!text || !item.width || size < 1 || size > v.height * 0.14) continue;
    const bigOperator = /CMEX\d+/i.test(face) && /^[SP]$/.test(text);
    if (bigOperator) text = text === 'P' ? '∑' : '⋃';
    const base = t[5] + size * (bigOperator ? 0.74 : text === '√' ? 0.8 : 0);
    const accent = /^[_^ˆ~˜]$/.test(text);
    const symbol = accent || (ITALIC.test(face) && /^[A-Za-zα-ωΑ-Ω]$/.test(text));
    out.push({
      x: t[4],
      r: t[4] + item.width,
      y: t[5] - size * ascent,
      b: t[5] + size * descent,
      base,
      size,
      text,
      softEnd,
      accent,
      formulaFace: symbol || MATH.test(face),
      math: symbol || (MATH.test(face) && (!PROSE.test(text) || /math|symbol/i.test(face))),
      bold: EMPH.test(face),
      italic: ITALIC.test(face),
      face: item.fontName,
      leading: /^\s/.test(item.str),
      trailing: /\s$/.test(item.str),
    });
  }
  return out;
}
function mergedLine(items, base) {
  const box = items.reduce((q, it) => union(q, it), null);
  let total = 0,
    math = 0,
    bold = 0,
    italic = 0,
    size = 0,
    text = '',
    prev;
  for (const it of items) {
    const width = it.r - it.x;
    total += width;
    if (it.bold) bold += width;
    if (it.math) math += width;
    if (it.italic) italic += width;
    size = Math.max(size, it.size);
    if (prev) {
      const sep = it.x - prev.r,
        gap = Math.min(prev.size, it.size) * 0.13;
      if (
        (sep > gap || it.leading || prev.trailing) &&
        !prev.softEnd &&
        !/^([.,;:?!%)\]}])/.test(it.text) &&
        !/[({[]$/.test(prev.text)
      )
        text += ' ';
    }
    it.start = text.length;
    text += it.text;
    it.end = text.length;
    prev = it;
  }
  text = clean(text).replace(/◦(?=[CF])/g, '°');
  return {
    ...box,
    text,
    softEnd: prev.softEnd,
    size,
    base,
    width: box.r - box.x,
    bold: bold > total * 0.62,
    italic: italic > total * 0.79,
    math: math / total,
    items,
  };
}
function linesFor(all, body) {
  const bands = [];
  // Place large glyphs first; small subscripts and citation markers join the closest baseline.
  for (const t of [...all].sort(
    (a, b) => Number(a.accent) - Number(b.accent) || b.size - a.size || a.base - b.base,
  )) {
    let hit = null,
      min = Infinity;
    for (const b of bands) {
      const dy = Math.abs(t.base - b.base);
      const lim = b.size * (t.accent ? 0.38 : t.size < b.size * 0.84 ? 0.59 : 0.23);
      if (dy > lim) continue;
      const nearby = b.parts.some((l) => overlap(l, t) > -b.size * 1.3);
      const score = dy + (nearby ? 0 : b.size * 0.65);
      if (score < min) {
        hit = b;
        min = score;
      }
    }
    if (!hit) {
      hit = { base: t.base, size: t.size, parts: [] };
      bands.push(hit);
    }
    hit.parts.push(t);
  }
  const rows = [];
  // A narrow blank strip may separate whole columns. Look for recurrent
  // starts after a gap across several baselines before splitting on it.
  const starts = new Map();
  const at = (x) => Math.round(x * 2);
  for (const row of bands) {
    row.parts.sort((a, b) => a.x - b.x);
    let right = -Infinity;
    for (const t of row.parts) {
      if (t.x - right > body * 0.69) starts.set(at(t.x), 1 + (starts.get(at(t.x)) || 0));
      right = Math.max(right, t.r);
    }
  }
  for (const b of bands.sort((a, b) => a.base - b.base)) {
    let items = [],
      right = -Infinity;
    for (const t of b.parts) {
      const aligned = starts.get(at(t.x)) >= 3;
      const wordBreak = /^[A-Za-z]{1,5}-$/.test(t.text);
      const gap = aligned ? 0.74 : wordBreak ? 1.68 : 1.3;
      if (items.length && t.x - right > Math.max(4, gap * Math.max(t.size, items.at(-1).size))) {
        rows.push(mergedLine(items, b.base));
        items = [];
      }
      if (items.some((a) => Math.abs(a.x - t.x) < 0.2 && a.text === t.text)) continue;
      items.push(t);
      right = Math.max(t.r, right);
    }
    if (items.length) rows.push(mergedLine(items, b.base));
  }
  return rows;
}
function looksMath(l, lines) {
  const words = l.text.match(/[A-Za-z]{3,}/g)?.length || 0;
  const prose = l.items
    .filter((t) => !t.math && t.size >= l.size * 0.85)
    .map((t) => t.text)
    .join(' ');
  if (EQUATION.test(l.text)) {
    if (l.math > 0.17 && l.items.every((t) => t.formulaFace)) return true;
    const displayed = lines.some(
      (q) => q.x > l.r && Math.abs(q.base - l.base) < l.size * 0.45 && /^\(\d+\w?\)$/.test(q.text),
    );
    if (displayed) return true;
    // A centered display separated from both margins can be typeset with a
    // regular font. Keep equations that occur in running prose inline.
    if (l.text.includes('=') && words <= 6) {
      const surrounding = lines.filter(
        (q) =>
          Math.abs(q.base - l.base) < l.size * 12 &&
          q.x < l.x - 1.3 * l.size &&
          q.r > l.r + 1.3 * l.size &&
          q.size >= l.size * 0.93 &&
          q.text.length > 28,
      );
      if (surrounding.length >= 2) return true;
    }
  }
  if (/^[A-Za-z-]{1,20}\s*:/.test(l.text) && l.math > 0.24 && EQUATION.test(l.text) && words <= 3)
    return true;
  if (/^(?:is|as|to|in|by|of|at|on|or|if|and|for)[.,:]?$/i.test(l.text)) return false;
  return (!PROSE.test(prose) && (l.math > 0.28 || words < 1)) || (l.math > 0.82 && words < 3);
}
function style(l, body) {
  if (l.size > body * 1.165) return 'title';
  if (l.bold || (l.italic && /^\d+(?:\.\d+)*[.)]?\s/.test(l.text))) return 'heading';
  return l.size < body * 0.9 ? 'small' : 'body';
}
function joinable(b, l) {
  const p = b.lines.at(-1),
    s = l.size,
    dy = (l.base - p.base) / s;
  if (dy < 0.76 || dy > 1.64 || Math.abs(p.size / s - 1) > 0.14) return false;
  const continued = p.softEnd || p.text.endsWith('-');
  if (l.style !== p.style && !continued) return false;
  if (l.style === 'title') return Math.abs(l.x + l.r - p.x - p.r) < 4 * s || Math.abs(l.x - p.x) < s;
  if (overlap(b, l) < -s) return false;
  if (Math.abs(l.x - b.x) > s * 1.6) return false;
  if (l.x > b.x + 0.6 * s && !continued && p.style !== 'heading') return false;
  if (p.style === 'heading' && !continued && /[.:]$/.test(p.text)) return false;
  if (CAPTION.test(l.text) && /[.!?:]$/.test(p.text)) return false;
  if (/^\[\d+\]\s/.test(l.text)) return false;
  if (b.lines.length > 1 && p.r < b.r - 1.65 * s && /[.!?:]$/.test(p.text)) return false;
  return true;
}
export function appendText(text, part, { softEnd, terms, words } = {}) {
  if (!text) return part;
  if (softEnd || text.endsWith('\u00ad')) return text.replace(/\u00ad$/, '') + part;
  if (/[-‐]$/.test(text) && /^[a-zA-Z0-9]/.test(part)) {
    const stem = text.slice(0, -1);
    const last = stem.match(/[A-Za-z0-9]+$/)?.[0] || '';
    const next = part.match(/^[A-Za-z0-9]+/)[0];
    const compound = last + '-' + next;
    const joined = last + next;
    // Prefer the glossary, then unbroken spellings on the same page.
    if (terms?.hasWord(compound)) return stem + '-' + part;
    if (terms?.hasWord(joined)) return stem + part;
    if (words?.has(compound.toLowerCase())) return stem + '-' + part;
    if (words?.has(joined.toLowerCase())) return stem + part;
    if (
      !last ||
      last.length === 1 ||
      /^[A-Z0-9]+$/.test(last) ||
      /^\d/.test(next) ||
      /^(?:dose-response|case-control|cost-effective|peer-reviewed|machine-learning|meta-analysis|follow-up|double-blind)$/i.test(
        compound,
      ) ||
      /^(?:self|near|high|low|cross|data|full|fine|well|two|three|single|long|short|real|leave|k|end|time|zero|state|one|within|point|large|small|between|first|second|post|out|semi|off|line|of|held|fixed|early|late|per|year|few)$/i.test(
        last,
      )
    )
      return stem + '-' + part;
    return stem + part;
  }
  return text + ' ' + part;
}
// Inline math is a small crop of the original typesetting. Store only a
// local index in the text that will be translated and cached.
function formulaSpans(l, spans) {
  let result = '',
    offset = 0;
  const parts = l.items;
  const variable = (t) => t.formulaFace && (t.math || t.text.length < 7);
  for (let k = 0; k < parts.length; k++) {
    if (!variable(parts[k])) continue;
    let end = k;
    while (
      end + 1 < parts.length &&
      variable(parts[end + 1]) &&
      parts[end + 1].x - parts[end].r < l.size * 0.75
    )
      end++;
    const a = parts[k],
      b = parts[end],
      label = l.text.slice(a.start, b.end);
    if (!label || /^[∆°◦%.,;:()∗]$/.test(label)) {
      k = end;
      continue;
    }
    const span = parts.slice(k, end + 1);
    const x = Math.max(l.x - 0.2, Math.min(...span.map((t) => t.x)) - 0.2);
    const r = Math.min(l.r + 0.2, Math.max(...span.map((t) => t.r)) + 0.2);
    const y = Math.max(
      l.base - l.size * 1.02,
      Math.min(l.base - l.size * 0.78, ...parts.slice(k, end + 1).map((t) => t.y)),
    );
    const bottom = Math.min(
      l.base + l.size * 0.45,
      Math.max(l.base + l.size * 0.22, ...parts.slice(k, end + 1).map((t) => t.b)),
    );
    const id = spans.push({ x, r, y, b: bottom, label, em: l.size }) - 1;
    result += l.text.slice(offset, a.start) + '\uE000' + id + '\uE001';
    offset = b.end;
    k = end;
  }
  return result + l.text.slice(offset);
}
function paragraph(lines, terms, words) {
  const box = lines.reduce((b, l) => union(b, l), null);
  const join = (get) =>
    lines.reduce(
      (s, l, i) => appendText(s, get(l), { softEnd: lines[i - 1]?.softEnd, terms, words }),
      '',
    );
  const text = join((l) => l.text);
  const first = lines[0],
    size = Math.max(...lines.map((l) => l.size));
  let kind = first.style;
  if (CAPTION.test(text)) kind = 'caption';
  if (REFS.test(text)) kind = 'heading';
  const formulas = [];
  const template = join((l) => formulaSpans(l, formulas));
  return { ...box, lines, text, size, kind, formulas, template, softEnd: lines.at(-1).softEnd };
}
export function layout(view, items, fonts, operations, terms) {
  const { zones, rules, formFonts } = zonesFor(view, operations);
  const glyphs = tokens(view, items, fonts, formFonts);
  const sizes = new Map();
  for (const t of glyphs)
    if (PROSE.test(t.text) && !t.math) {
      const k = Math.round(t.size * 2) / 2;
      sizes.set(k, (sizes.get(k) || 0) + t.text.length);
    }
  const body = [...sizes].sort((a, b) => b[1] - a[1])[0]?.[0] || 10;
  const lines = linesFor(glyphs, body),
    groups = [],
    protectedLines = [];
  separateTables(zones, rules, lines);
  const classify = classifiers(lines, view, body, zones);
  const blocked = (l, reason) => {
    l.reason = reason;
    protectedLines.push(l);
  };
  for (const l of lines) {
    l.style = style(l, body);
    // Captions can start in the lower padding of a graphic's bounding box.
    // Keep the translation mask on the text side of the boundary.
    if (CAPTION.test(l.text))
      for (const a of zones) {
        if (overlap(a, l) > 0 && l.y < a.b + 0.62 && l.base - a.b >= l.size * 0.64) l.y = a.b + 0.62;
      }
    const z = zones.find((a) => crosses(a, l, 0.1));
    if (z) {
      blocked(l, z.type);
      continue;
    }
    const reason = classify(l);
    if (reason) {
      blocked(l, reason);
      continue;
    }
    if (l.size < body * 0.61 && !PROSE.test(l.text)) {
      blocked(l, 'marker');
      continue;
    }
    if (looksMath(l, lines)) {
      blocked(l, 'math');
      continue;
    }
    let g;
    for (let k = groups.length - 1; k >= 0; k--) {
      const x = groups[k];
      if (joinable(x, l)) {
        g = x;
        break;
      }
    }
    if (g) {
      g.lines.push(l);
      Object.assign(g, union(g, l));
    } else groups.push({ ...union(null, { x: l.x, y: l.y, r: l.r, b: l.b }), lines: [l] });
  }
  const words = new Set(
    lines.flatMap((l) => l.text.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) || []),
  );
  const blocks = [];
  for (const group of groups) {
    const b = paragraph(group.lines, terms, words),
      txt = b.text;
    let reason = '';
    if (!PROSE.test(txt) || txt.match(/[a-zA-Z]/g)?.length < 4) reason = 'marker';
    else if (/^(?:https?:|doi:|www\.)/i.test(txt) || EMAIL.test(txt)) reason = 'link';
    else if (
      b.y < view.height * 0.24 &&
      b.lines.length === 1 &&
      b.size <= body * 1.1 &&
      b.x > view.width * 0.23 &&
      b.r < view.width * 0.77 &&
      /(?:\*|∗|†)/.test(txt)
    )
      reason = 'metadata';
    else if (
      b.kind === 'small' &&
      b.y > view.height * 0.865 &&
      /author|address|copyright|journal/i.test(txt)
    )
      reason = 'metadata';
    else if (zones.some((q) => crosses(q, b, 0.5))) reason = 'graphic';
    if (reason) {
      for (const l of group.lines) blocked(l, reason);
      continue;
    }
    blocks.push(b);
  }
  // Never cover a neighbouring line (including equations in the same column).
  const safe = [];
  const candidates = blocks.slice();
  for (const b of candidates) {
    // A final 'as' or 'is' can sit beside a tall fraction. Keep its
    // whiteout separate so the typeset expression remains entirely visible.
    const last = b.lines.at(-1);
    if (b.lines.length > 1 && last.width < b.size * 3 && last.width < (b.r - b.x) * 0.2) {
      b.tail = { x: last.x - 0.25, y: last.y, r: last.r + 0.25, b: last.b };
      b.b = b.lines.at(-2).b;
    }
    const neighbours = lines.filter((l) => !b.lines.includes(l) && overlap(l, b) > 0.5);
    const above = Math.max(0, ...neighbours.filter((l) => l.base < b.lines[0].base).map((l) => l.b));
    const below = Math.min(
      view.height,
      ...neighbours.filter((l) => l.base > b.lines.at(-1).base).map((l) => l.y),
    );
    const obstructed = neighbours.some(
      (l) => l.base >= b.lines[0].base && l.base <= b.lines.at(-1).base && crosses(l, b, 0.5),
    );
    if (obstructed || above > b.y + b.size * 0.25 || below < b.b - b.size * 0.25) {
      // A tall symbol or annotation should not suppress a whole paragraph.
      // Leave its row untouched and fit the unobstructed parts separately.
      const blockedRows = b.lines.filter((l) => neighbours.some((q) => crosses(l, q, b.size * 0.08)));
      if (blockedRows.length && blockedRows.length < b.lines.length) {
        let part = [];
        for (const l of b.lines) {
          if (blockedRows.includes(l)) {
            blocked(l, 'crowded');
            if (part.length) candidates.push(paragraph(part, terms, words));
            part = [];
          } else part.push(l);
        }
        if (part.length) candidates.push(paragraph(part, terms, words));
      } else for (const l of b.lines) blocked(l, 'crowded');
      continue;
    }
    const y = Math.max(b.y - 0.3, (b.y + above) / 2),
      bot = Math.min(b.b + 0.25, (b.b + below) / 2);
    b.y = Math.max(y, 0);
    b.b = Math.min(bot, view.height);
    // Allow a little leading on isolated headings without moving neighbours.
    if ((b.kind === 'heading' || b.kind === 'title' || b.kind === 'caption') && !b.tail) {
      const limit = b.size * (b.kind === 'caption' ? 0.08 : 0.17);
      const guards = [...zones, ...rules].filter((q) => overlap(q, b) > 0);
      const top = Math.max(above, ...guards.filter((q) => q.b <= b.y).map((q) => q.b));
      const bottom = Math.min(below, ...guards.filter((q) => q.y >= b.b).map((q) => q.y));
      b.y -= Math.min(limit, Math.max(0, (b.y - top) * 0.5 - 0.6));
      b.b += Math.min(limit, Math.max(0, (bottom - b.b) * 0.5 - 0.6));
    }
    b.x = Math.max(0, b.x - 0.36);
    b.r = Math.min(view.width, b.r + 0.36);
    if (b.tail) b.tail.y = Math.max(b.tail.y, b.b + 0.02);
    for (const z of zones) {
      if (overlap(z, b) <= 0) continue;
      if (z.b <= b.y + 0.5) b.y = Math.max(b.y, z.b + 0.46);
      if (z.y >= b.b - 0.5) b.b = Math.min(b.b, z.y - 0.46);
    }
    if (
      b.r - b.x < 5 ||
      b.b - b.y < 3 ||
      zones.some((z) => crosses(z, b, 0.01)) ||
      safe.some((q) => crosses(b, q, 0.02))
    ) {
      for (const l of b.lines) blocked(l, 'crowded');
      continue;
    }
    safe.push(b);
  }
  return {
    width: view.width,
    height: view.height,
    body,
    zones,
    rules,
    lines,
    protectedLines,
    blocks: safe.sort((a, b) => a.y - b.y || a.x - b.x),
  };
}
