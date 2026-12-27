import { newLayer, scaleLayer, paintBlock } from './typeset.mjs';

const $ = (id) => document.getElementById(id);
const scroller = $('scroller'),
  pages = $('pages'),
  thumbs = $('thumbs');
const element = (tag) => document.createElement(tag);
const pt = 96 / 72;
function div(cls) {
  const el = element('div');
  el.className = cls;
  return el;
}
function release(canvas) {
  if (canvas) {
    canvas.width = canvas.height = 0;
    canvas.remove();
  }
}
function dimensions(p, scale) {
  const width = p.width * scale + 'px';
  p.original.style.width = p.sheet.style.width = width;
  p.spread.style.height = p.height * scale + 'px';
  p.mini.style.aspectRatio = p.width + '/' + p.height;
  if (p.layer) scaleLayer(p.layer, scale);
}
async function raster(p, scale, thumbnail = false) {
  const pv = p.source.getViewport({ scale });
  const canvas = element('canvas');
  canvas.className = 'source';
  canvas.width = Math.ceil(pv.width);
  canvas.height = Math.ceil(pv.height);
  const task = p.source.render({
    canvas,
    viewport: pv,
    annotationMode: 0,
    transform: [canvas.width / pv.width, 0, 0, canvas.height / pv.height, 0, 0],
  });
  if (!thumbnail) p.task = task;
  try {
    await task.promise;
    return canvas;
  } catch (e) {
    release(canvas);
    throw e;
  } finally {
    if (p.task === task) p.task = null;
  }
}

export class Reader {
  constructor(doc, onCurrent, notify) {
    this.doc = doc;
    this.notify = notify;
    this.onCurrent = onCurrent;
    this.scale = pt;
    this.zoom = 'auto';
    this.mode = 'en';
    this.printing = false;
    this.thumbsObserver = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            this.thumbsObserver.unobserve(e.target);
            this.thumb(doc.pages[Number(e.target.dataset.page) - 1]);
          }
        }
      },
      { root: thumbs, rootMargin: '150px' },
    );
    const panels = document.createDocumentFragment(),
      rail = document.createDocumentFragment();
    for (const p of doc.pages) {
      const spread = (p.spread = div('spread'));
      spread.dataset.page = p.number;
      p.original = div('paper original');
      p.sheet = div('paper');
      p.sheet.dataset.number = p.original.dataset.number = p.number;
      spread.append(p.original, p.sheet);
      panels.append(spread);
      const thumb = (p.thumb = element('button'));
      thumb.className = 'thumb';
      thumb.dataset.page = p.number;
      thumb.setAttribute('aria-label', p.number + ' ページ');
      p.mini = div('mini');
      const n = element('span');
      n.textContent = p.number;
      thumb.append(p.mini, n);
      rail.append(thumb);
      this.thumbsObserver.observe(thumb);
    }
    pages.replaceChildren(panels);
    thumbs.replaceChildren(rail);
    pages.dataset.mode = 'en';
    pages.classList.remove('peek');
    thumbs.scrollTop = 0;
    scroller.scrollTop = 0;
    $('total').textContent = doc.pages.length;
    this.select(1);
    this.reflow(false);
    this.watcher = new ResizeObserver(() => {
      if (!this.printing && !doc.stopped) this.reflow();
    });
    this.watcher.observe(scroller);
  }
  async thumb(p) {
    if (this.doc.stopped || !p) return;
    try {
      await this.doc.source(p);
      if (this.doc.stopped) return;
      const scale = Math.min(198 / p.width, 300 / p.height);
      const canvas = await raster(p, scale, true);
      if (!this.doc.stopped) p.mini.replaceChildren(canvas);
    } catch {
      /* The full-size render reports errors to the reader. */
    }
  }
  select(number) {
    if (this.selected === number) return;
    this.selected = number;
    this.doc.current = number;
    $('pageNumber').value = number;
    $('prev').disabled = number === 1;
    $('next').disabled = number === this.doc.pages.length;
    this.currentThumb?.removeAttribute('aria-current');
    this.currentThumb = this.doc.pages[number - 1].thumb;
    this.currentThumb.setAttribute('aria-current', 'true');
    this.revealThumb();
    this.onCurrent();
  }
  revealThumb() {
    if (!thumbs.hidden && this.currentThumb) {
      const t = this.currentThumb.getBoundingClientRect(),
        r = thumbs.getBoundingClientRect();
      if (t.top < r.top + 8) thumbs.scrollTop += t.top - r.top - 14;
      else if (t.bottom > r.bottom) thumbs.scrollTop += t.bottom - r.bottom + 6;
    }
  }
  jump(n) {
    if (this.printing) return;
    const num = Math.max(1, Math.min(this.doc.pages.length, Math.round(n) || this.doc.current));
    const p = this.doc.pages[num - 1];
    this.select(num);
    $('pageNumber').value = num;
    scroller.scrollTop = Math.max(0, p.spread.offsetTop - 20);
    this.visible();
  }
  anchor() {
    const p = this.doc.pages[this.doc.current - 1];
    const delta = scroller.scrollTop - p.spread.offsetTop;
    return { number: p.number, fraction: delta / (p.height * this.scale), left: scroller.scrollLeft };
  }
  restore(a) {
    const p = this.doc.pages[a.number - 1];
    scroller.scrollTop = p.spread.offsetTop + a.fraction * p.height * this.scale;
    scroller.scrollLeft = a.left;
  }
  setMode(mode) {
    if (this.printing || this.mode === mode) return;
    const changeWidth = mode === 'dual' || this.mode === 'dual';
    const a = this.anchor();
    this.mode = mode;
    pages.dataset.mode = mode;
    if (changeWidth) this.zoom = 'auto';
    this.reflow(false);
    this.restore(a);
    this.visible();
  }
  zoomTo(value) {
    if (this.printing) return;
    this.zoom = typeof value === 'string' ? value : Math.max(0.25 * pt, Math.min(4 * pt, value));
    this.reflow();
  }
  reflow(keep = true) {
    if (this.printing || this.doc.stopped) return;
    const a = keep ? this.anchor() : null;
    const dual = this.mode === 'dual',
      width = this.doc.pages[0].width;
    const fit = Math.max(0.1, (scroller.clientWidth - 44 - (dual ? 16 : 0)) / (width * (dual ? 2 : 1)));
    this.scale = this.zoom === 'auto' ? Math.min(1.54, fit) : this.zoom === 'fit' ? fit : this.zoom;
    $('zoom').textContent = Math.round((100 * this.scale) / pt) + '%';
    $('fit').setAttribute('aria-pressed', this.zoom === 'fit');
    $('minus').disabled = this.scale <= 0.25 * pt;
    $('plus').disabled = this.scale >= 4 * pt;
    for (const p of this.doc.pages) dimensions(p, this.scale);
    if (a) this.restore(a);
    this.visible();
    this.revealThumb();
  }
  schedule() {
    if (this.raf || this.printing) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.visible();
    });
  }
  visible() {
    if (this.doc.stopped || this.printing) return;
    const top = scroller.scrollTop,
      bottom = top + scroller.clientHeight;
    const pivot = top + Math.min(240, scroller.clientHeight * 0.38);
    let target = 1;
    const wanted = [];
    for (const p of this.doc.pages) {
      const y = p.spread.offsetTop,
        h = p.height * this.scale;
      if (y <= pivot) target = p.number;
      if (y + h >= top - 250 && y <= bottom + 250) wanted.push(p);
    }
    this.select(target);
    for (const p of this.doc.pages) {
      if (!wanted.includes(p) && Math.abs(p.number - target) > 2) this.drop(p);
    }
    wanted.sort((a, b) => Math.abs(a.number - target) - Math.abs(b.number - target));
    for (const p of wanted)
      this.render(p).catch((e) => {
        if (!this.doc.stopped && e.name !== 'RenderingCancelledException' && !p.renderError) {
          p.renderError = true;
          this.notify(p.number + ' ページを描画できませんでした。');
        }
      });
  }
  drop(p) {
    p.wanted = false;
    p.task?.cancel();
    if (!p.canvas) return;
    release(p.canvas);
    release(p.copy);
    p.copy = p.canvas = null;
    p.sheet.replaceChildren();
    p.layer = null;
    if (p.done && !p.preparing) p.source?.cleanup();
  }
  syncOriginal(p) {
    if (this.mode !== 'dual') {
      release(p.copy);
      p.copy = null;
      return;
    }
    if (p.copy || !p.canvas) return;
    const c = (p.copy = element('canvas'));
    c.className = 'source';
    c.width = p.canvas.width;
    c.height = p.canvas.height;
    c.getContext('2d').drawImage(p.canvas, 0, 0);
    p.original.replaceChildren(c);
  }
  paint(p, i) {
    if (p.layer) paintBlock(p, i, p.canvas, p.layer);
  }
  async render(p) {
    p.wanted = true;
    if (p.rendering) {
      try {
        await p.rendering;
      } catch (e) {
        if (e.name !== 'RenderingCancelledException') throw e;
      }
    }
    if (this.doc.stopped || !p.wanted) return;
    if (p.rendering) return p.rendering;
    const ready = (async () => {
      await this.doc.source(p);
      if (this.doc.stopped || !p.wanted) return;
      const res = Math.min(
        this.printing ? 2.45 : Math.max(2.5, this.scale * devicePixelRatio * 1.18),
        Math.sqrt(14e6 / (p.width * p.height)),
        8192 / Math.max(p.width, p.height),
      );
      if (!p.canvas || p.canvas.width < res * p.width * 0.87) {
        const c = await raster(p, res);
        if (this.doc.stopped || !p.wanted) {
          release(c);
          return;
        }
        release(p.copy);
        p.copy = null;
        release(p.canvas);
        p.canvas = c;
        p.layer = newLayer(p, this.scale);
        p.sheet.replaceChildren(c, p.layer);
        if (this.doc.stats.renderTime == null) this.doc.stats.renderTime = performance.now() - this.doc.t0;
        for (let i = 0; i < p.pos; i++) this.paint(p, i);
      }
      this.syncOriginal(p);
    })();
    p.rendering = ready;
    try {
      await ready;
    } finally {
      if (p.rendering === ready) p.rendering = null;
    }
  }
  async print(action) {
    if (this.printing || this.doc.stopped) return;
    const a = this.anchor(),
      scale = this.scale;
    const rule = element('style'),
      adjusted = [];
    this.printing = true;
    this.cancelled = false;
    $('printing').hidden = false;
    pages.classList.remove('peek');
    try {
      // Named pages keep the original sheet size when orientation changes.
      const formats = new Map();
      for (const p of this.doc.pages) {
        await this.doc.source(p);
        if (this.cancelled || this.doc.stopped) return;
        const size =
          (p.width * (this.mode === 'dual' ? 2 : 1)).toFixed(3) + 'pt ' + p.height.toFixed(3) + 'pt';
        if (!formats.has(size)) formats.set(size, 'sheet' + formats.size);
        p.spread.style.page = formats.get(size);
      }
      rule.textContent =
        '@page{margin:0}' +
        Array.from(formats, ([size, name]) => '@page ' + name + '{size:' + size + ';margin:0}').join('\n');
      document.head.append(rule);
      for (const p of this.doc.pages) {
        if (this.cancelled || this.doc.stopped) return;
        $('printStatus').textContent = '印刷の準備中　' + p.number + ' / ' + this.doc.pages.length;
        await this.render(p);
        dimensions(p, Math.min(pt - 0.7 / p.width, pt - 0.9 / p.height));
        if (p.number % 3 === 0) await new Promise((r) => setTimeout(r, 0));
      }
      // CSS zoom rounds line metrics differently from normal screen transforms.
      // Inspect the actual print layout and adjust only the affected runs.
      pages.classList.add('printing-layout');
      await document.fonts.ready;
      let pending = Array.from(pages.querySelectorAll('.translation'));
      for (let pass = 0; pass < 8 && pending.length; pass++) {
        const outside = pending.filter(
          (box) =>
            box.scrollHeight > box.clientHeight ||
            box.scrollWidth > box.clientWidth ||
            box.firstElementChild.getBoundingClientRect().height >
              box.getBoundingClientRect().height + 0.01,
        );
        for (const box of outside) {
          const t = box.firstElementChild;
          if (!pass) adjusted.push([t, t.style.cssText]);
          t.style.removeProperty('line-height');
          t.style.fontSize = parseFloat(t.style.fontSize) - 0.5 + 'px';
        }
        pending = outside;
      }
      if (this.cancelled || this.doc.stopped) return;
      await action();
    } finally {
      pages.classList.remove('printing-layout');
      for (const [el, css] of adjusted) el.style.cssText = css;
      rule.remove();
      this.printing = false;
      $('printing').hidden = true;
      if (!this.doc.stopped) {
        for (const p of this.doc.pages) {
          p.spread.style.removeProperty('page');
          dimensions(p, scale);
        }
        this.restore(a);
        this.visible();
      }
    }
  }
  close() {
    cancelAnimationFrame(this.raf);
    this.thumbsObserver.disconnect();
    this.watcher.disconnect();
    for (const p of this.doc.pages) this.drop(p);
    pages.replaceChildren();
    thumbs.replaceChildren();
  }
}
