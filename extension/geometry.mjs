// All coordinates in this module refer to the PDF.js viewport at scale 1.
// Text is never allowed to displace any part of the source PDF.
export const overlap = (a, b) => Math.min(a.r, b.r) - Math.max(a.x, b.x);
export const crosses = (a, b, eps = 0) =>
  overlap(a, b) > eps && Math.min(a.b, b.b) - Math.max(a.y, b.y) > eps;
export function union(a, b) {
  if (!a) return { ...b };
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), r: Math.max(a.r, b.r), b: Math.max(a.b, b.b) };
}
export function matrix(m, t) {
  return [
    m[0] * t[0] + m[2] * t[1],
    m[1] * t[0] + m[3] * t[1],
    m[0] * t[2] + m[2] * t[3],
    m[1] * t[2] + m[3] * t[3],
    m[0] * t[4] + m[2] * t[5] + m[4],
    m[1] * t[4] + m[3] * t[5] + m[5],
  ];
}
function bounds(m, q) {
  const x = m[0] * q[0] + m[2] * q[1] + m[4],
    y = m[1] * q[0] + m[3] * q[1] + m[5];
  const ax = m[0] * (q[2] - q[0]),
    bx = m[2] * (q[3] - q[1]),
    ay = m[1] * (q[2] - q[0]),
    by = m[3] * (q[3] - q[1]);
  return {
    x: x + Math.min(0, ax) + Math.min(0, bx),
    r: x + Math.max(0, ax) + Math.max(0, bx),
    y: y + Math.min(0, ay) + Math.min(0, by),
    b: y + Math.max(0, ay) + Math.max(0, by),
  };
}
export function zonesFor(v, operations) {
  let m = v.transform;
  const stack = [],
    forms = [],
    rules = [],
    zones = [];
  const formFonts = new Set(),
    normalFonts = new Set(),
    uprights = [],
    fills = [];
  const add = (box, type) => {
    if (!box || !(box.r - box.x > 6 && box.b - box.y > 4)) return false;
    // A Form XObject may also contain the entire paper.
    if ((box.r - box.x) * (box.b - box.y) > 0.84 * v.width * v.height) return false;
    if (
      zones.some(
        (z) =>
          z.type === type &&
          Math.abs(z.x - box.x) < 0.4 &&
          Math.abs(z.y - box.y) < 0.4 &&
          Math.abs(z.r - box.r) < 0.4 &&
          Math.abs(z.b - box.b) < 0.4,
      )
    )
      return true;
    zones.push({ ...box, type });
    return true;
  };
  for (const [op, a] of operations) {
    if (op === 'setFont') {
      if (a?.[0]) (forms.length ? forms[0].fonts : normalFonts).add(a[0]);
      continue;
    }
    if (op === 'save') {
      stack.push(m);
      continue;
    }
    if (op === 'restore') {
      m = stack.pop() || m;
      continue;
    }
    if (op === 'transform') {
      m = matrix(m, a);
      continue;
    }
    if (op === 'paintFormXObjectBegin') {
      const frame = { m, level: stack.length, outer: null, paint: null, fonts: new Set() };
      if (a[0]) m = matrix(m, a[0]);
      if (a[1]) frame.outer = bounds(m, a[1]);
      forms.push(frame);
      continue;
    }
    if (op === 'paintFormXObjectEnd') {
      const frame = forms.pop();
      if (!frame) continue;
      m = frame.m;
      stack.length = frame.level;
      const q = frame.outer || frame.paint;
      if (forms.length) {
        if (q) forms.at(-1).paint = union(forms.at(-1).paint, q);
      } else {
        const inFigure = add(q, 'figure');
        for (const name of frame.fonts) (inFigure ? formFonts : normalFonts).add(name);
      }
      continue;
    }
    const image =
      op === 'paintImageXObject' || op === 'paintInlineImageXObject' || op === 'paintImageMaskXObject';
    if (!image && (op !== 'constructPath' || a[2]?.[2] == null)) continue;
    const q = bounds(m, image ? [0, 0, 1, 1] : a[2]);
    if (!Number.isFinite(q.x + q.r + q.y + q.b)) continue;
    if (forms.length) {
      const f = forms.at(-1);
      // Use a Form's initial clip when its embedded images extend beyond the edges.
      if (
        !f.paint &&
        !f.outer &&
        op === 'constructPath' &&
        a[0] === 28 &&
        q.r - q.x > v.width * 0.2 &&
        q.b - q.y > v.height * 0.05
      )
        f.outer = q;
      f.paint = union(f.paint, q);
      continue;
    }
    if (image) {
      add(q, 'image');
      continue;
    }
    const w = q.r - q.x,
      h = q.b - q.y;
    if (h < 1.5 && w > v.width * 0.13) rules.push(q);
    if (w < 1.5 && h > v.height * 0.06) uprights.push(q);
    const commands = typeof a[1] === 'number' ? a[1] : a[1]?.[0]?.length;
    if (a[0] >= 22 && a[0] <= 26 && commands === 13 && w > v.width * 0.03 && h > v.height * 0.022)
      fills.push(q);
  }
  // Protect text on filled panels. For bar charts use intersecting axes
  // plus multiple bars, so a paragraph rule is not mistaken for a plot.
  for (const rect of fills) if (rect.r - rect.x > v.width * 0.23) add(rect, 'panel');
  for (const h of rules)
    for (const up of uprights) {
      if (
        Math.min(Math.abs(h.x - up.x), Math.abs(h.r - up.x)) > 2 ||
        Math.min(Math.abs(h.y - up.y), Math.abs(h.y - up.b)) > 2
      )
        continue;
      const area = union(h, up);
      if (fills.filter((f) => crosses(f, area, 1)).length >= 3) add(area, 'plot');
    }
  // Groups of matching horizontal rules delineate tables, even across columns.
  const groups = [];
  for (const r of rules) {
    const hit = groups.find((g) => Math.abs(g[0].x - r.x) < 2 && Math.abs(g[0].r - r.r) < 2);
    if (hit) hit.push(r);
    else groups.push([r]);
  }
  for (const group of groups) {
    group.sort((a, b) => a.y - b.y);
    let start = 0;
    for (let i = 1; i <= group.length; i++) {
      if (i < group.length && group[i].y - group[i - 1].y < v.height * 0.29) continue;
      if (i - start >= 3 && group[i - 1].y - group[start].y >= 16) {
        const box = union(group[start], group[i - 1]);
        add({ ...box, x: box.x - 1, r: box.r + 1 }, 'table');
      }
      start = i;
    }
  }
  for (const name of normalFonts) formFonts.delete(name);
  return { zones, rules, formFonts };
}

export function* pdfOps(list, OPS) {
  const wanted = new Map(
    [
      'setFont',
      'save',
      'restore',
      'transform',
      'paintFormXObjectBegin',
      'paintFormXObjectEnd',
      'paintImageXObject',
      'paintInlineImageXObject',
      'paintImageMaskXObject',
      'constructPath',
    ].map((name) => [OPS[name], name]),
  );
  for (let i = 0; i < list.fnArray.length; i++) {
    const name = wanted.get(list.fnArray[i]);
    if (name) yield [name, list.argsArray[i]];
  }
}
