import { overlap } from './geometry.mjs';
import { appendText } from './layout.mjs';

// Only link prose at genuine column/page boundaries. Captions and graphs
// can intervene, while a heading or displayed equation ends a candidate.
const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });
const words = new Intl.Segmenter('ja', { granularity: 'word' });
const leading = (b) => b?.kind === 'body' && /^(?:[a-z]|\d+[.,\s]|[A-Z]{2,6}\b)/.test(b.template);
const trailing = (b) =>
  b?.kind === 'body' &&
  !/[.:;?!][\])"”]?$/.test(b.template) &&
  !/^(?:keywords|key words)\b/i.test(b.template);
export function edges(data) {
  const { width, height, blocks, protectedLines } = data;
  const prose = blocks.filter((b) => ['body', 'heading', 'title'].includes(b.kind));
  const left = prose.filter((b) => b.r < width * 0.53 && b.x < width * 0.32);
  const right = prose.filter((b) => b.x > width * 0.47 && b.r > width * 0.68);
  const split = left.some((b) => b.kind === 'body') && right.some((b) => b.kind === 'body');
  const hasEquation = (b, before) =>
    protectedLines.some(
      (l) =>
        l.reason === 'math' &&
        overlap(l, b) > 0 &&
        (before ? l.b <= b.y : l.y >= b.b) &&
        !(/^\d+$/.test(l.text) && (l.y > height * 0.89 || l.y < height * 0.09)),
    );
  const top = (col) => {
    const first = col.reduce((p, q) => (!p || q.y < p.y ? q : p), null);
    return leading(first) && !hasEquation(first, true) ? blocks.indexOf(first) : -1;
  };
  const bottom = (col) => {
    const last = col.reduce((p, q) => (!p || q.b > p.b ? q : p), null);
    return trailing(last) && last.b > height * 0.58 && !hasEquation(last, false)
      ? blocks.indexOf(last)
      : -1;
  };
  if (split) {
    connect(blocks[bottom(left)], blocks[top(right)]);
    return { lead: top(left), end: bottom(right) };
  }
  return { lead: top(prose), end: bottom(prose) };
}

export function connect(a, b) {
  if (!a || !b || a === b || a.after || b.before || Math.abs(a.size / b.size - 1) > 0.085) return;
  const left = Array.from(sentences.segment(a.template)).at(-1)?.segment || '';
  const right = Array.from(sentences.segment(b.template))[0]?.segment || '';
  if (!left || !right || left.length + right.length > 900 || /[\uE000\uE001]/.test(left + right)) return;
  if (
    a.template.length - left.length < (a.before?.right.length || 0) ||
    b.template.length - right.length < (b.after?.left.length || 0)
  )
    return;
  const pair = { left, right, text: appendText(left.trim(), right.trim()) };
  // Split a continuous translation back into its two original rectangles.
  a.after = pair;
  b.before = pair;
}

function splitText(text, pair) {
  const chars = Array.from(words.segment(text));
  const goal = (text.length * pair.left.length) / (pair.left.length + pair.right.length);
  const weight = Math.min(goal, text.length - goal);
  let point = -1,
    score = Infinity;
  for (const { index: i } of chars) {
    if (!i || /^[、。．，）」』】！？:：]/.test(text.slice(i))) continue;
    if (/[A-Za-z0-9]/.test(text[i - 1]) && /[A-Za-z0-9]/.test(text[i])) continue;
    const delta = Math.abs(i - goal);
    const cost =
      delta +
      (/[。！？、]/.test(text[i - 1]) ? 0 : /[らでにはがとをもへ]/.test(text[i - 1]) ? 0.075 : 0.15) *
        weight;
    if (cost < score) {
      point = i;
      score = cost;
    }
  }
  if (point <= 0 || Math.abs(goal - point) > Math.max(2, weight * 0.4)) return null;
  return [text.slice(0, point).trimEnd(), text.slice(point).trimStart()];
}
export async function inContext(b, translate) {
  const joined = async (pair) => {
    if (!pair) return null;
    if (!('parts' in pair)) pair.parts = splitText(await translate(pair.text), pair);
    return pair.parts;
  };
  if (!b.before && !b.after) return translate(b.template);
  const before = await joined(b.before);
  const after = await joined(b.after);
  const core = b.template
    .slice(before ? b.before.right.length : 0, after ? -b.after.left.length : undefined)
    .trim();
  const middle = core ? await translate(core) : '';
  return ((before?.[1] || '') + middle + (after?.[0] || '')).trim() || translate(b.template);
}
