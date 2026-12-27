// Lay out all text in a fixed coordinate system. Zoom only changes the outer
// transform, avoiding a different line break at every browser zoom level.
const K = 4;
const measure = document.querySelector('#measure');
const format = (v) => v * K + 'px';
export function newLayer(page, scale) {
  const el = document.createElement('div');
  el.className = 'ink';
  el.lang = 'ja';
  el.style.width = format(page.width);
  el.style.height = format(page.height);
  scaleLayer(el, scale);
  return el;
}
export function scaleLayer(el, scale) {
  el.style.transform = 'scale(' + scale / K + ')';
  el.style.setProperty('--z', scale / K);
}
function place(node, rect) {
  Object.assign(node.style, {
    left: format(rect.x),
    top: format(rect.y),
    width: format(rect.r - rect.x),
    height: format(rect.b - rect.y),
  });
}
function formula(f, canvas, page) {
  const crop = document.createElement('canvas');
  const sx = canvas.width / page.width,
    sy = canvas.height / page.height;
  const w = f.r - f.x,
    h = f.b - f.y;
  crop.className = 'formula';
  crop.setAttribute('role', 'img');
  crop.setAttribute('aria-label', f.label);
  crop.width = Math.ceil(w * sx);
  crop.height = Math.ceil(h * sy);
  crop.style.width = w / f.em + 'em';
  crop.style.height = h / f.em + 'em';
  crop
    .getContext('2d')
    .drawImage(canvas, f.x * sx, f.y * sy, w * sx, h * sy, 0, 0, crop.width, crop.height);
  return crop;
}
function textRun(block, canvas, page) {
  const node = document.createElement('div');
  node.className = 'text ' + block.kind;
  const text = block.translated;
  let start = 0;
  for (const match of text.matchAll(/\uE000(\d+)\uE001/g)) {
    const f = block.formulas[Number(match[1])];
    node.append(text.slice(start, match.index));
    if (f) node.append(formula(f, canvas, page));
    start = match.index + match[0].length;
  }
  node.append(text.slice(start));
  return node;
}
function fit(node, b) {
  const w = (b.r - b.x) * K,
    h = (b.b - b.y) * K;
  measure.style.width = w + 'px';
  measure.replaceChildren(node);
  const fits = (n) => {
    node.style.fontSize = n + 'px';
    const height = node.getBoundingClientRect().height;
    // Account for the font's descenders as well as the nominal line box.
    const edge = Math.max(0, node.scrollHeight - height);
    return height + 2 * edge <= h - 0.6 && node.scrollWidth <= Math.ceil(w);
  };
  let max = Math.floor(b.size * K * (b.kind === 'title' ? 1.08 : 1.01) * 4);
  let lo = 1,
    hi = max;
  while (lo < hi) {
    const m = Math.ceil((lo + hi) / 2);
    if (fits(m / 4)) lo = m;
    else hi = m - 1;
  }
  node.style.fontSize = lo / 4 + 'px';
  if (lo === max && !b.formulas.length && node.getBoundingClientRect().height < h * 0.91) {
    const line = parseFloat(getComputedStyle(node).lineHeight);
    const n = Math.round(node.getBoundingClientRect().height / line);
    if (n >= 2) {
      node.style.lineHeight = Math.min(line * 1.17, (h - 1.5) / n) + 'px';
      if (!fits(lo / 4)) node.style.removeProperty('line-height');
    }
  }
  node.remove();
  return lo / (4 * K);
}
export function paintBlock(page, index, canvas, layer) {
  const b = page.blocks[index];
  if (!b.translated || !layer || !canvas?.width || layer.querySelector('[data-block="' + index + '"]'))
    return;
  const box = document.createElement('div');
  box.className = 'translation';
  box.dataset.block = index;
  box.classList.toggle('keep', !!b.keep);
  if (b.issues) {
    box.classList.add('review');
    box.title = '要確認　クリックして原文を確認';
    box.setAttribute('aria-description', '要確認　原文を残した文があります');
  }
  if (b.keep) box.setAttribute('aria-label', b.text);
  box.setAttribute('role', 'button');
  box.tabIndex = 0;
  place(box, b);
  const text = textRun(b, canvas, page);
  b.fit = fit(text, b);
  box.append(text);
  if (b.tail) {
    const mask = document.createElement('div');
    mask.className = 'mask';
    place(mask, b.tail);
    mask.dataset.tail = index;
    mask.hidden = !!b.keep;
    layer.append(mask);
  }
  layer.append(box);
}
