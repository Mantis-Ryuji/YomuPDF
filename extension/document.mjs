import { getDocument, GlobalWorkerOptions, OPS } from './vendor/pdfjs/pdf.min.mjs';
import { glossary } from './terms.mjs';
import { layout } from './layout.mjs';
import { edges, connect, inContext } from './flow.mjs';
import { pdfOps } from './geometry.mjs';
import { createEngine, translateBlock } from './translate.mjs';
import { cacheId, findCached, saveBlocks } from './storage.mjs';

const asset = (path) => new URL('./vendor/pdfjs/' + path, import.meta.url).href;
GlobalWorkerOptions.workerSrc = asset('pdf.worker.min.mjs');
const now = () => performance.now();
const nextFrame = () => new Promise((resolve) => setTimeout(resolve, 0));
async function analyze(page, terms) {
  const view = page.getViewport({ scale: 1 });
  const [content, ops] = await Promise.all([page.getTextContent(), page.getOperatorList()]);
  const fonts = {};
  for (const [name, info] of Object.entries(content.styles)) {
    const font = page.commonObjs.has(name) ? page.commonObjs.get(name) : null;
    fonts[name] = { ...info, name: font?.name };
  }
  const data = layout(view, content.items, fonts, pdfOps(ops, OPS), terms);
  const { blocks, zones, lines, rules, protectedLines } = data;
  const skipped = {};
  for (const l of protectedLines) skipped[l.reason] = (skipped[l.reason] || 0) + 1;
  const chars = blocks.reduce((sum, b) => sum + b.text.length, 0);
  const flow = edges(data, terms);
  const plain = blocks.map((b) => ({
    before: b.before,
    after: b.after,
    softEnd: b.softEnd,
    x: b.x,
    y: b.y,
    r: b.r,
    b: b.b,
    text: b.text,
    size: b.size,
    kind: b.kind,
    tail: b.tail,
    formulas: b.formulas,
    template: b.template,
    lines: b.lines.length,
  }));
  return {
    blocks: plain,
    flow,
    skipped,
    chars,
    zones,
    rules,
    rawLines: lines.length,
    hasText: content.items.some((t) => t.str?.trim()),
  };
}

export class Paper {
  constructor(data, events, cache, t0, terms) {
    this.terms = glossary(terms);
    this.t0 = t0;
    this.events = events;
    this.cache = cache;
    this.current = 1;
    this.pages = [];
    this.reviews = [];
    this.abort = new AbortController();
    this.task = getDocument({
      data,
      fontExtraProperties: true,
      enableXfa: false,
      standardFontDataUrl: asset('standard_fonts/'),
      cMapUrl: asset('cmaps/'),
      cMapPacked: true,
      wasmUrl: asset('wasm/'),
      iccUrl: asset('iccs/'),
    });
    this.state = 'loading';
    this.stats = {
      requests: 0,
      hits: 0,
      retries: 0,
      translated: 0,
      chars: 0,
      firstText: null,
      firstPage: null,
      loadTime: null,
      modelTime: null,
      total: null,
      renderTime: null,
      done: 0,
      failed: 0,
    };
  }
  get stopped() {
    return this.abort.signal.aborted;
  }
  async init() {
    this.pdf = await this.task.promise;
    const first = await this.pdf.getPage(1);
    const { width, height } = first.getViewport({ scale: 1 });
    if (this.stopped) return;
    this.pages = Array.from({ length: this.pdf.numPages }, (_, i) => ({
      number: i + 1,
      width,
      height,
      pos: 0,
      blocks: null,
    }));
    this.pages[0].source = first;
    this.stats.loadTime = now() - this.t0;
    this.state = 'ready';
  }
  async source(p) {
    p.source ??= await this.pdf.getPage(p.number);
    const { width, height } = p.source.getViewport({ scale: 1 });
    if (Math.abs(p.width - width) > 0.1 || Math.abs(p.height - height) > 0.1) {
      p.width = width;
      p.height = height;
      if (!this.stopped) this.events.resize(p);
    }
    return p.source;
  }
  async read(p) {
    if (p.blocks) return p;
    if (!p.reading) p.reading = analyze(await this.source(p), this.terms);
    try {
      Object.assign(p, await p.reading);
      return p;
    } finally {
      p.reading = null;
    }
  }
  async prepare(p) {
    if (p.prepared) return;
    if (!p.preparing)
      p.preparing = (async () => {
        const data = await this.read(p);
        const link = async (a, b) => {
          if (!a || !b || this.stopped) return;
          try {
            await this.read(a);
            await this.read(b);
            connect(a.blocks[a.flow.end], b.blocks[b.flow.lead], this.terms);
          } catch {
            /* Leave an unreadable neighbouring page out of this sentence. */
          }
        };
        if (p.flow.lead >= 0) await link(this.pages[p.number - 2], p);
        if (p.flow.end >= 0) await link(p, this.pages[p.number]);
        let cached = [];
        const id = this.cache;
        if (id && !this.stopped) {
          try {
            cached = await findCached(id, data.blocks, this.terms.version);
          } catch {
            this.disableCache(id);
          }
        }
        data.blocks.forEach((b, i) => {
          b.key = cached[i]?.key;
          b.cached = cached[i]?.value;
          b.cacheId = cached[i]?.id;
        });
        p.prepared = true;
      })();
    try {
      await p.preparing;
    } finally {
      p.preparing = null;
    }
  }
  async setCache(id, includeCurrent = false) {
    this.cache = id;
    if (!id || !includeCurrent || this.stopped) return;
    const completed = this.pages.flatMap((p) => p.blocks?.slice(0, p.pos) || []);
    await saveBlocks(id, completed, this.terms.version);
  }
  disableCache(id) {
    if (this.cache !== id) return;
    if (!this.stopped && this.cache)
      this.events.message('キャッシュを利用できないため、保存せずに翻訳します。');
    this.cache = null;
  }
  async start() {
    if (this.stopped || !['ready', 'error'].includes(this.state)) return;
    this.state = 'model';
    this.progress = 0;
    this.tStart = now();
    this.events.update();
    const { signal } = this.abort;
    try {
      if (!self.Translator) throw new DOMException('Translator API unavailable', 'NotSupportedError');
      this.engine ??= await createEngine((n) => {
        if (!this.stopped) {
          this.progress = n;
          this.events.update();
        }
      }, signal);
      if (this.stopped) {
        this.engine.destroy();
        return;
      }
      this.stats.modelTime = now() - this.tStart;
      this.state = 'working';
      this.events.update();
      await this.run();
    } catch (e) {
      if (this.stopped) return;
      this.state = 'error';
      this.events.update();
      this.events.error(e);
    }
  }
  nextPage() {
    const i = this.current - 1;
    for (let d = 0; d < this.pages.length; d++) {
      const a = this.pages[i + d],
        b = this.pages[i - d];
      if (a && !a.done) return a;
      if (b && !b.done) return b;
    }
    return null;
  }
  async run() {
    const { signal } = this.abort;
    let yielded = now();
    while (!this.stopped) {
      if (this.state === 'paused')
        await new Promise((r) => {
          this.unpause = r;
        });
      if (this.stopped) return;
      const p = this.nextPage();
      if (!p) break;
      try {
        if (!p.prepared) {
          await this.prepare(p);
          if (this.stopped) return;
          this.events.update();
          if (p !== this.nextPage() || this.state === 'paused') continue;
        }
        const block = p.blocks[p.pos];
        if (block) {
          if (block.cached && this.cache && block.cacheId === this.cache && this.cache === cacheId()) {
            block.translated = block.cached;
            this.stats.hits++;
          } else {
            const issues = new Set();
            block.translated = await inContext(
              block,
              (template, report) =>
                translateBlock(
                  this.engine,
                  { ...block, template },
                  signal,
                  this.stats,
                  this.terms,
                  report,
                ),
              (issue) => issues.add(issue),
            );
            if (this.stopped) return;
            if (issues.size) {
              block.issues = [...issues];
              block.keep = block.translated === block.template;
              this.reviews.push({ page: p.number, index: p.pos });
            }
            const id = this.cache;
            if (id && !issues.size) {
              try {
                await saveBlocks(id, [block], this.terms.version);
              } catch {
                this.disableCache(id);
              }
              if (this.stopped) return;
            }
          }
          this.stats.translated++;
          this.stats.chars += block.text.length;
          this.events.paint(p, p.pos);
          if (this.stats.firstText == null) this.stats.firstText = now() - this.tStart;
          p.pos++;
        }
        if (p.pos === p.blocks.length) {
          p.done = true;
          p.time = now() - this.tStart;
          if (this.stats.firstPage == null) this.stats.firstPage = p.time;
          this.stats.done++;
          this.events.done(p);
        }
      } catch (e) {
        if (this.stopped) return;
        if (!p.prepared) {
          p.failed = true;
          p.done = true;
          this.stats.failed++;
          this.events.done(p);
        } else {
          this.engine?.destroy();
          this.engine = null;
          throw e;
        }
      }
      this.events.update();
      if (now() - yielded > 26) {
        await nextFrame();
        yielded = now();
      }
    }
    if (this.stopped) return;
    this.stats.total = now() - this.tStart;
    this.state = 'complete';
    this.engine?.destroy();
    this.engine = null;
    this.events.update();
  }
  pause() {
    if (this.state === 'working') this.state = 'paused';
    else if (this.state === 'paused') {
      this.state = 'working';
      this.unpause?.();
      this.unpause = null;
    }
    this.events.update();
  }
  close() {
    this.abort.abort();
    this.unpause?.();
    this.engine?.destroy();
    this.engine = null;
    this.task.destroy().catch(() => {});
  }
}
