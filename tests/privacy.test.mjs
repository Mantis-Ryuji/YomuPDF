import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// A PDF constructed in memory. No user documents, local profiles,
// pasted terms or recordings are used by the tests.
function fixture(lines, gap = 16, following = []) {
  const paragraphs = lines ?? [
    'A small experiment compares the weather in several cities.',
    'Our results show clear changes throughout the four seasons.',
  ];
  const streams = [paragraphs, ...following].map(
    (rows) =>
      'BT /F1 12 Tf 60 710 Td ' +
      rows.map((line) => '(' + line + ') Tj').join(' 0 -' + gap + ' Td ') +
      ' ET\n',
  );
  const pages = streams.map((_, i) => 4 + i + ' 0 R');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [' + pages.join(' ') + '] /Count ' + pages.length + ' >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...pages.map(
      (_, i) =>
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 550 790] /Resources << /Font << /F1 3 0 R >> >> /Contents ' +
        (4 + pages.length + i) +
        ' 0 R >>',
    ),
    ...streams.map((text) => '<< /Length ' + text.length + ' >>\nstream\n' + text + 'endstream'),
  ];
  let body = '%PDF-1.4\n',
    offsets = '0000000000 65535 f \n';
  for (const [i, obj] of objects.entries()) {
    offsets += String(body.length).padStart(10, '0') + ' 00000 n \n';
    body += i + 1 + ' 0 obj\n' + obj + '\nendobj\n';
  }
  const count = objects.length + 1;
  return Buffer.from(
    body +
      'xref\n0 ' +
      count +
      '\n' +
      offsets +
      'trailer\n<< /Size ' +
      count +
      ' /Root 1 0 R >>\nstartxref\n' +
      body.length +
      '\n%%EOF\n',
  );
}

const extension = fileURLToPath(new URL('../extension', import.meta.url));
const readState = (page) =>
  page.evaluate(async () => ({
    db: (await indexedDB.databases()).map((db) => db.name),
    local: Object.keys(localStorage).sort(),
    session: sessionStorage.length,
    cache: await caches.keys(),
    checked: ['useCache', 'saveTerms'].map((id) => document.getElementById(id).checked),
    title: document.title,
  }));
const empty = { db: [], local: [], session: 0, cache: [], checked: [false, false], title: 'Yomu PDF' };
const click = (page, id) => page.locator('#' + id).click();
async function toggleCache(page) {
  await click(page, 'useCache');
  await page.waitForFunction(() => !document.getElementById('useCache').disabled);
}
async function begin(page, buffer = fixture(), startAt = 1) {
  await page
    .locator('#file')
    .setInputFiles({ name: 'sample-document.pdf', mimeType: 'application/pdf', buffer });
  await page.waitForFunction(() => viewer.getPaper()?.state === 'ready');
  if (startAt > 1) {
    await page.fill('#pageNumber', String(startAt));
    await page.press('#pageNumber', 'Enter');
    await page.waitForFunction((n) => viewer.getPaper().current === n, startAt);
  }
  await click(page, 'start');
}
async function finish(page) {
  await page.waitForFunction(() => ['complete', 'error'].includes(viewer.getPaper()?.state));
  const st = await page.evaluate(() => ({ state: viewer.getPaper().state, ...viewer.getPaper().stats }));
  assert.equal(st.state, 'complete');
  assert.equal(st.failed, 0);
  assert.ok(st.translated > 0);
  return st;
}

test('Yomu PDF retention controls in an isolated Chrome extension', async (t) => {
  const executablePath = process.env.CHROME_FOR_TESTING;
  assert.ok(executablePath, 'Set CHROME_FOR_TESTING to the Chrome for Testing executable.');
  // An empty userDataDir asks Playwright to create and clean up a temporary directory.
  const ctx = await chromium.launchPersistentContext('', {
    executablePath,
    chromiumSandbox: true,
    headless: true,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
  });
  const errors = [],
    requests = [];
  try {
    ctx.setDefaultTimeout(9000);
    await ctx.setOffline(true);
    ctx.on('request', (r) => {
      if (/^https?:/i.test(r.url())) requests.push(new URL(r.url()).origin);
    });
    const owns = (w) => w.url().endsWith('/bg.js');
    const worker =
      ctx.serviceWorkers().find(owns) || (await ctx.waitForEvent('serviceworker', { predicate: owns }));
    const url = new URL('viewer.html', worker.url()).href;
    // Rendering and storage are real, only the translation model is stubbed.
    await ctx.addInitScript(() => {
      window.openedDatabases = 0;
      const open = IDBFactory.prototype.open;
      IDBFactory.prototype.open = function (...args) {
        window.openedDatabases++;
        return open.apply(this, args);
      };
      Object.defineProperty(window, 'Translator', {
        configurable: true,
        value: {
          availability: async () => 'available',
          create: async () => ({
            async translate(text) {
              if (window.hold) {
                window.hold = false;
                await new Promise((r) => (window.resumeModel = r));
              }
              return window.translateForTest?.(text) ?? '四季の変化を観測しました。';
            },
            destroy() {},
          }),
        },
      });
    });
    const load = async (page) => {
      if (!page) {
        page = await ctx.newPage();
        page.on('pageerror', (e) => errors.push(e.message));
      }
      await page.goto(url);
      await page.evaluate(async () => {
        window.viewer = await import('./viewer.mjs');
        window.store = await import('./storage.mjs');
      });
      return page;
    };
    const p = await load();
    await t.test('no storage on first run or after editing and translating', async () => {
      await click(p, 'openSettings');
      await p.fill('#terms', 'weather=天気');
      assert.deepEqual(await readState(p), empty);
      await p.keyboard.press('Escape');
      await begin(p);
      const st = await finish(p);
      assert.equal(st.hits, 0);
      assert.deepEqual(await readState(p), empty);
      assert.equal(await p.evaluate(() => window.openedDatabases), 0);
      await load(p);
      assert.equal(await p.inputValue('#terms'), '');
      assert.deepEqual(await readState(p), empty);
    });
    await t.test('independent glossary opt-in and erasure', async () => {
      await click(p, 'openSettings');
      await click(p, 'saveTerms');
      await p.fill('#terms', 'weather=気象');
      await load(p);
      assert.equal(await p.inputValue('#terms'), 'weather=気象');
      await begin(p);
      await finish(p);
      assert.deepEqual((await readState(p)).db, []);
      await click(p, 'openSettings');
      await click(p, 'saveTerms');
      await load(p);
      assert.deepEqual(await readState(p), empty);
    });
    await t.test('opt-in after completion, cached read, clear and disable', async () => {
      await begin(p);
      const st = await finish(p);
      await click(p, 'openSettings');
      await toggleCache(p);
      assert.ok(await p.evaluate(() => store.cacheCount()));
      await load(p);
      assert.deepEqual((await readState(p)).checked, [true, false]);
      await begin(p);
      const second = await finish(p);
      assert.equal(second.hits, st.translated);
      assert.equal(second.requests, 0);
      await click(p, 'openSettings');
      await click(p, 'clear');
      await p.waitForFunction(() => !document.getElementById('useCache').disabled);
      assert.equal(await p.evaluate(() => store.cacheCount()), 0);
      assert.equal(await p.isChecked('#useCache'), true);
      await load(p);
      await begin(p);
      assert.equal((await finish(p)).hits, 0);
      assert.ok(await p.evaluate(() => store.cacheCount()));
      await click(p, 'openSettings');
      await toggleCache(p);
      assert.deepEqual(await readState(p), empty);
    });
    await t.test('disabling in another tab prevents an in-flight write and stale replay', async () => {
      await load(p);
      const other = await load();
      await click(other, 'openSettings');
      await toggleCache(other);
      await p.waitForFunction(() => document.getElementById('useCache').checked);
      await p.evaluate(() => {
        window.hold = true;
      });
      await begin(p);
      await p.waitForFunction(() => !!window.resumeModel);
      await p.evaluate(() => {
        window.oldId = store.cacheId();
      });
      await toggleCache(other);
      await p.waitForFunction(() => !document.getElementById('useCache').checked);
      await p.evaluate(() => window.resumeModel());
      await finish(p);
      await p.evaluate(() => store.saveBlocks(window.oldId, [{ text: 'stale', translated: '古い' }], ''));
      assert.deepEqual(await readState(p), empty);
      await other.close();
    });
    await t.test(
      'review unresolved sentences and never cache them, even when opting in later',
      async () => {
        await load(p);
        const sample = fixture(
          [
            'We recorded the weather. We used 35 instruments.',
            'No measurements changed.',
            'We monitored the weather throughout the year.',
          ],
          48,
        );
        await begin(p, sample);
        await finish(p);
        assert.equal(await p.locator('#review').textContent(), '要確認 2 件');
        await p.locator('.translation.review.keep').waitFor();
        assert.equal(await p.locator('.translation.review').count(), 2);
        const marked = p.locator('.translation.review').first();
        assert.equal(await marked.evaluate((box) => getComputedStyle(box).outlineStyle), 'solid');
        await p.emulateMedia({ media: 'print' });
        try {
          const outlines = await p.evaluate(async () => {
            let styles;
            await viewer.printLayout(() => {
              styles = Array.from(
                document.querySelectorAll('.translation.review'),
                (box) => getComputedStyle(box).outlineStyle,
              );
            });
            return styles;
          });
          assert.deepEqual(outlines, ['none', 'none']);
        } finally {
          await p.emulateMedia({ media: 'screen' });
        }
        await click(p, 'review');
        assert.match(await p.locator('#reviewInfo').innerText(), /数値・単位/);
        assert.match(
          await p.locator('#detailJa').innerText(),
          /^四季の変化を観測した。We used 35 instruments\./,
        );
        await click(p, 'nextReview');
        assert.match(await p.locator('#reviewInfo').innerText(), /否定表現/);
        assert.equal(await p.locator('#detailEn').innerText(), 'No measurements changed.');
        assert.equal(await p.locator('#toggleBlock').isVisible(), false);
        await click(p, 'nextReview');
        await click(p, 'toggleBlock');
        assert.equal(await p.locator('.translation.review.keep').count(), 2);
        assert.deepEqual(await readState(p), empty);
        await click(p, 'openSettings');
        await toggleCache(p);
        assert.equal(await p.evaluate(() => store.cacheCount()), 1);
        await load(p);
        await begin(p, sample);
        assert.equal((await finish(p)).hits, 1);
        assert.equal(await p.evaluate(() => store.cacheCount()), 1);
        assert.equal(await p.locator('.translation.review').count(), 2);
        await click(p, 'openSettings');
        await toggleCache(p);
        await p.keyboard.press('Escape');
        await begin(p);
        await finish(p);
        assert.equal(await p.locator('#review').isVisible(), false);
        assert.deepEqual(await readState(p), empty);
      },
    );
    const networks = (first) => fixture([first, 'Social networks were compared.'], 44);
    const cities = networks('We studied the social network in two cities.');
    const setupTerms = async () => {
      await load(p);
      await p.evaluate(() => {
        window.translateForTest = (s) => {
          if (s.includes('"social network"'))
            return s.includes('cities') ? '2都市の「交流網」。' : '「人脈」。';
          if (/^social networks?$/i.test(s)) return '社会ネットワーク';
          if (s.includes('cities')) return '2都市の社会ネットワークを調査しました。';
          return '社会ネットワークを比較しました。';
        };
      });
    };
    const translations = () =>
      p.evaluate(() => viewer.getPaper().pages[0].blocks.map((b) => b.translated));
    await t.test(
      'auto glossary works by default, can be overridden and can be disabled without reloading',
      async () => {
        await setupTerms();
        assert.equal(await p.isChecked('#autoTerms'), true);
        await begin(p, cities);
        await finish(p);
        assert.deepEqual(await translations(), ['2都市の交流網を調査した。', '交流網を比較した。']);
        assert.equal(await p.locator('#showTerms').innerText(), '用語 1 件');
        await p.locator('.translation').last().click();
        await click(p, 'toggleBlock');
        assert.equal(await p.locator('.translation.keep').count(), 1);
        await click(p, 'showTerms');
        assert.equal(await p.locator('#termPairs dt').innerText(), 'social network');
        assert.equal(await p.inputValue('#termPairs input'), '交流網');
        assert.equal(await p.inputValue('#terms'), '');
        assert.deepEqual(await readState(p), empty);
        await p.fill('#terms', 'social network=社会関係網');
        await click(p, 'applyTerms');
        await finish(p);
        assert.deepEqual(await translations(), [
          '2都市の社会関係網を調査した。',
          '社会関係網を比較した。',
        ]);
        assert.equal(await p.locator('#showTerms').isVisible(), false);
        assert.equal(await p.locator('.translation').count(), 2);
        assert.equal(
          await p.locator('.translation.keep').getAttribute('aria-label'),
          'Social networks were compared.',
        );
        await p.locator('.translation.keep').click();
        await click(p, 'toggleBlock');
        await click(p, 'openSettings');
        await p.fill('#terms', '');
        await p.uncheck('#autoTerms');
        await click(p, 'applyTerms');
        assert.equal((await finish(p)).requests, 2);
        assert.equal(await p.locator('.translation.keep').count(), 0);
        assert.deepEqual(await translations(), [
          '2都市の社会ネットワークを調査した。',
          '社会ネットワークを比較した。',
        ]);
        assert.deepEqual(await readState(p), empty);
      },
    );
    await t.test(
      'editing or excluding a term affects this paper alone, even with both saving options on',
      async () => {
        await setupTerms();
        await click(p, 'openSettings');
        await p.fill('#terms', 'example=例');
        await click(p, 'saveTerms');
        await toggleCache(p);
        await p.keyboard.press('Escape');
        await begin(p, cities);
        await finish(p);
        await click(p, 'showTerms');
        await p.fill('#termPairs input', '人のつながり');
        await p.keyboard.press('Escape');
        await click(p, 'showTerms');
        assert.equal(await p.inputValue('#termPairs input'), '人のつながり');
        await click(p, 'applyTerms');
        assert.equal((await finish(p)).hits, 0);
        assert.deepEqual(await translations(), [
          '2都市の人のつながりを調査した。',
          '人のつながりを比較した。',
        ]);
        await click(p, 'showTerms');
        assert.equal(await p.inputValue('#termPairs input'), '人のつながり');
        await p.fill('#termPairs input', '');
        await click(p, 'applyTerms');
        assert.equal((await finish(p)).hits, 0);
        assert.equal((await translations())[1], '社会ネットワークを比較した。');
        assert.equal(await p.evaluate(() => store.savedTerms()), 'example=例');
        await begin(p, cities);
        assert.equal((await finish(p)).hits, 2);
        assert.equal((await translations())[1], '交流網を比較した。');
        await click(p, 'showTerms');
        assert.equal(await p.inputValue('#termPairs input'), '交流網');
        await toggleCache(p);
        await click(p, 'saveTerms');
        await p.keyboard.press('Escape');
        assert.deepEqual(await readState(p), empty);
      },
    );
    await t.test(
      'per-paper terms stay out of saved manual terms and separate cache entries by meaning',
      async () => {
        await setupTerms();
        await click(p, 'openSettings');
        await p.fill('#terms', 'example=例');
        await click(p, 'saveTerms');
        await toggleCache(p);
        await p.keyboard.press('Escape');
        await begin(p, cities);
        await finish(p);
        assert.equal((await translations())[1], '交流網を比較した。');
        await begin(p, networks('We studied the social network in a classroom.'));
        assert.equal((await finish(p)).hits, 0);
        assert.equal((await translations())[1], '人脈を比較した。');
        assert.equal(await p.evaluate(() => store.savedTerms()), 'example=例');
        await begin(p, cities);
        assert.equal((await finish(p)).hits, 2);
        await click(p, 'showTerms');
        assert.equal(await p.inputValue('#termPairs input'), '交流網');
        await toggleCache(p);
        await click(p, 'saveTerms');
        await p.keyboard.press('Escape');
        await begin(p);
        await finish(p);
        assert.equal(await p.locator('#termPairs dt').count(), 0);
        assert.equal(await p.locator('#showTerms').isVisible(), false);
        assert.deepEqual(await readState(p), empty);
      },
    );
    await t.test(
      'an automatic glossary failure leaves manual terms and regular translation usable',
      async () => {
        await setupTerms();
        await click(p, 'openSettings');
        await p.fill('#terms', 'example=例');
        await p.keyboard.press('Escape');
        await p
          .locator('#file')
          .setInputFiles({ name: 'sample.pdf', mimeType: 'application/pdf', buffer: cities });
        await p.waitForFunction(() => viewer.getPaper()?.state === 'ready');
        await p.evaluate(() => {
          viewer.getPaper().terms.withAutomatic = () => {
            throw new Error('test failure');
          };
        });
        await click(p, 'start');
        await finish(p);
        assert.equal(await p.evaluate(() => viewer.getPaper().terms.lookup('example')), '例');
        assert.equal((await translations())[1], '社会ネットワークを比較した。');
        assert.equal(await p.locator('#showTerms').isVisible(), false);
        await click(p, 'openSettings');
        assert.match(await p.locator('#termStatus').innerText(), /自動抽出に失敗/);
        await p.keyboard.press('Escape');
        assert.deepEqual(await readState(p), empty);
      },
    );
    await t.test('a long paper uses the same glossary on a starting page outside the scan', async () => {
      await setupTerms();
      await p.evaluate(() => {
        window.hold = true;
      });
      const rest = Array.from({ length: 51 }, () => ['Social networks were compared.']);
      await begin(p, fixture(['We studied the social network in two cities.'], 16, rest), 16);
      await p.waitForFunction(() => !!window.resumeModel);
      await click(p, 'pause');
      assert.deepEqual(
        await p.evaluate(() => {
          const paper = viewer.getPaper();
          return [
            paper.current,
            paper.pages.filter((page) => page.blocks).length,
            !!paper.pages[15].blocks,
          ];
        }),
        [16, 32, false],
      );
      await p.evaluate(() => window.resumeModel());
      await p.waitForFunction(() => viewer.getPaper().termProgress === '');
      assert.equal(await p.evaluate(() => viewer.getPaper().stats.translated), 0);
      await click(p, 'pause');
      assert.equal((await finish(p)).done, 52);
      const results = await p.evaluate(() =>
        viewer.getPaper().pages.map((page) => page.blocks[0].translated),
      );
      assert.equal(results[0], '2都市の交流網を調査した。');
      assert.ok(results.slice(1).every((text) => text === '交流網を比較した。'));
      assert.deepEqual(await readState(p), empty);
    });
    await t.test('closing a paper mid-extraction cannot insert terms into the next paper', async () => {
      await setupTerms();
      await p.evaluate(() => {
        window.hold = true;
      });
      await begin(p, cities);
      await p.waitForFunction(() => !!window.resumeModel);
      assert.match(await p.locator('#state').innerText(), /訳語/);
      await click(p, 'pause');
      await begin(p);
      await p.evaluate(() => window.resumeModel());
      await finish(p);
      assert.deepEqual(await p.evaluate(() => viewer.getPaper().automatic.entries), []);
      assert.deepEqual(await readState(p), empty);
    });
    await t.test('legacy default-on cache is purged, glossary requires a decision', async () => {
      await load(p);
      await p.evaluate(async () => {
        localStorage.clear();
        localStorage.setItem('cache', 'on');
        localStorage.setItem('glossary', 'rain=雨');
        await new Promise((resolve, reject) => {
          const r = indexedDB.open('yomu.translations', 1);
          r.onupgradeneeded = () => r.result.createObjectStore('blocks').put('legacy', 'key');
          r.onerror = () => reject(r.error);
          r.onsuccess = () => {
            r.result.close();
            resolve();
          };
        });
      });
      await load(p);
      await p.waitForFunction(async () => !(await indexedDB.databases()).length);
      assert.equal(await p.inputValue('#terms'), '');
      assert.deepEqual((await readState(p)).local, ['glossary']);
      await click(p, 'openSettings');
      await click(p, 'importTerms');
      await load(p);
      assert.equal(await p.inputValue('#terms'), 'rain=雨');
      await click(p, 'openSettings');
      await click(p, 'saveTerms');
      await p.evaluate(() => localStorage.setItem('glossary', 'wind=風'));
      await load(p);
      await click(p, 'openSettings');
      await click(p, 'discardTerms');
      assert.deepEqual(await readState(p), empty);
    });
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});
