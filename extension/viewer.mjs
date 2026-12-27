import { preferences } from './preferences.mjs';
import { cacheId } from './storage.mjs';
import { Paper } from './document.mjs';
import { Reader } from './reader.mjs';
import { availability, plainText } from './translate.mjs';

const $ = (id) => document.getElementById(id);
const modes = Array.from(document.querySelectorAll('button[data-mode]'));
const seconds = (n) => (n == null ? '' : (n / 1000).toFixed(n < 10000 ? 2 : 1) + ' 秒');
let paper,
  reader,
  version = 0,
  toastTimer,
  opening = null;
export const getPaper = () => paper;
export const printLayout = (action) => reader?.print(action);
function message(str, duration = 7600) {
  clearTimeout(toastTimer);
  $('message').querySelector('span').textContent = str;
  $('message').hidden = !str;
  if (str && duration)
    toastTimer = setTimeout(() => {
      $('message').hidden = true;
    }, duration);
}
$('message').querySelector('button').onclick = () => message('');
const availableText = {
  available: '英日モデルを利用できます。',
  downloadable: '初回の翻訳時にChromeが英日モデルをダウンロードします。',
  downloading: 'Chromeが英日モデルをダウンロード中です。',
  unavailable:
    'この環境では英日翻訳を利用できません。パソコン版Chromeを更新し、通常のウィンドウでお試しください。',
};
async function updateModel() {
  const state = await availability();
  $('modelStatus').textContent = availableText[state];
  $('welcomeStatus').textContent =
    (state === 'unavailable' ? '' : '翻訳はこのPC内で処理します。') + availableText[state];
}
updateModel();
const { countCache, displayTerms, termEdits } = preferences(getPaper);
$('openSettings').onclick = () => {
  updateModel();
  countCache();
  displayTerms();
  $('settings').showModal();
  $('settings').scrollTop = 0;
};
$('showTerms').onclick = () => {
  $('openSettings').click();
  $('documentTerms').open = true;
  $('termSummary').focus({ preventScroll: true });
  $('glossarySection').scrollIntoView({ block: 'start' });
};
$('applyTerms').onclick = () => {
  if (paper?.state !== 'complete' || reader.printing) return;
  const edits = termEdits();
  if (!edits) return;
  $('settings').close();
  if (reader.mode === 'en') setMode('ja');
  paper.restart($('terms').value, $('autoTerms').checked, edits);
  displayTerms();
};
for (const dialog of [$('settings'), $('detail')]) {
  dialog.querySelector('.close').onclick = () => dialog.close();
  dialog.onclick = (e) => {
    const b = dialog.getBoundingClientRect();
    if (
      e.target === dialog &&
      (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom)
    )
      dialog.close();
  };
}
function showBlock(box) {
  if (!box || !paper || reader.printing || !getSelection().isCollapsed) return;
  const p = paper.pages[Number(box.closest('.spread').dataset.page) - 1];
  compare(p, Number(box.dataset.block));
}
const reviewReasons = {
  numbers: '数値・単位・比較条件',
  negation: '否定表現',
  tokens: '用語・数式・引用',
  english: '訳抜けの可能性',
};
function compare(p, index) {
  const b = p.blocks[index];
  const originalOnly = b.issues && b.translated === b.template;
  $('detailTitle').textContent = p.number + ' ページ　' + (originalOnly ? '原文を確認' : '原文と訳文');
  $('reviewInfo').hidden = !b.issues;
  $('nextReview').hidden = !b.issues || paper.reviews.length < 2;
  if (b.issues) {
    paper.reviewIndex = paper.reviews.findIndex((r) => r.page === p.number && r.index === index);
    const reason = b.issues.map((issue) => reviewReasons[issue]).join('、');
    $('reviewReason').textContent =
      '要確認 ' + (paper.reviewIndex + 1) + ' / ' + paper.reviews.length + '　' + reason;
  }
  $('detailJa').parentElement.hidden = !!originalOnly;
  $('detailJa').textContent = plainText(b, b.translated);
  $('detailEn').textContent = b.text;
  $('detailHint').textContent = b.before || b.after ? '段・ページをまたぐ文を含みます。' : '';
  $('toggleBlock').hidden = !!originalOnly;
  $('toggleBlock').textContent = b.keep ? 'この段落を訳文にする' : 'この段落だけ原文に戻す';
  $('toggleBlock').onclick = () => {
    b.keep = !b.keep;
    p.keptText ??= new Map();
    if (b.keep) p.keptText.set(index, b.text);
    else p.keptText.delete(index);
    const box = p.layer?.querySelector('[data-block="' + index + '"]');
    box?.classList.toggle('keep', b.keep);
    if (b.keep) box?.setAttribute('aria-label', b.text);
    else box?.removeAttribute('aria-label');
    const mask = p.layer?.querySelector('[data-tail="' + index + '"]');
    if (mask) mask.hidden = b.keep;
    $('detail').close();
  };
  if (!$('detail').open) $('detail').showModal();
  $('detail').scrollTop = 0;
}
$('review').onclick = $('nextReview').onclick = () => {
  if (!paper?.reviews.length || reader.printing) return;
  const next = ((paper.reviewIndex ?? -1) + 1) % paper.reviews.length;
  const { page, index } = paper.reviews[next];
  const p = paper.pages[page - 1];
  reader.jump(page);
  $('scroller').scrollTop = p.spread.offsetTop + p.blocks[index].y * reader.scale - 36;
  compare(p, index);
};
$('detail').addEventListener('close', () => {
  $('toggleBlock').onclick = null;
  $('detailEn').textContent = $('detailJa').textContent = '';
});
$('pages').onclick = (e) => showBlock(e.target.closest('.translation'));
$('pages').onkeydown = (e) => {
  if (e.key === 'Enter' && e.target.classList.contains('translation')) {
    e.preventDefault();
    showBlock(e.target);
  }
};
function showReader(open) {
  for (const id of ['fileInfo', 'pick', 'print', 'toolbar', 'reader', 'status']) $(id).hidden = !open;
  $('start').hidden = !open;
  $('welcome').hidden = open;
}
function update() {
  if (!paper) return;
  const { state, stats: s, pages, current } = paper;
  const working = state === 'working',
    paused = state === 'paused',
    ready = state === 'ready',
    error = state === 'error';
  const p = pages[current - 1],
    num = pages.length;
  const count = s.done + s.failed;
  const progress = count / num;
  const n = pages.filter((p) => p.pos > 0).length;
  let label = '';
  switch (state) {
    case 'ready':
      label = '英語 → 日本語　' + current + ' ページから翻訳できます';
      break;
    case 'model':
      label =
        '英日モデルを準備中' + (paper.progress > 0 ? '　' + Math.round(100 * paper.progress) + '%' : '');
      break;
    case 'working':
    case 'paused':
      label = paper.termProgress
        ? (paused ? '一時停止中　' : '') + paper.termProgress
        : (paused ? '一時停止中' : '翻訳中') + '　' + count + ' / ' + num + ' ページ完了';
      break;
    case 'complete':
      if (!n)
        label = pages.some((p) => p.hasText)
          ? '翻訳対象の文章がありません'
          : '文字を取得できません。画像だけのPDFは未対応です';
      else
        label =
          '翻訳完了　' +
          num +
          ' ページ中 ' +
          n +
          ' ページ・' +
          s.translated +
          ' 件' +
          (s.hits ? '　再利用 ' + s.hits + ' 件' : '');
      if (s.failed) label += '　解析失敗 ' + s.failed + ' ページ';
      break;
    case 'error':
      label = '翻訳を中断しました';
      break;
  }
  if (p?.done && !p.pos && n > 0) label += '　このページは原文';
  $('state').textContent = label;
  $('start').hidden = !ready && !error;
  $('start').lastElementChild.textContent = error ? '再試行' : '翻訳を開始';
  $('signal').className =
    error || s.failed
      ? 'error'
      : working || state === 'model'
        ? 'busy'
        : state === 'complete'
          ? 'done'
          : '';
  $('meter').style.width = 100 * progress + '%';
  $('pause').hidden = !paused && !working;
  $('pause').textContent = paused ? '再開' : '一時停止';
  $('review').hidden = !paper.reviews.length;
  $('review').textContent = '要確認 ' + paper.reviews.length + ' 件';
  const termCount = paper.automatic?.entries.length || 0;
  $('showTerms').hidden = !termCount || !!paper.termProgress;
  $('showTerms').textContent = '用語 ' + termCount + ' 件';
  $('print').disabled = state === 'model' || working;
  $('print').title = working
    ? '一時停止または完了後に印刷できます'
    : paused
      ? '現在の翻訳状況で印刷・PDFに保存'
      : '印刷・PDFに保存';
  $('runtime').textContent = seconds(s.total);
  $('runtime').title =
    s.total != null
      ? '最初の訳文 ' +
        seconds(s.firstText) +
        '　処理時間 ' +
        seconds(s.total) +
        '（モデル準備と一時停止を含む）'
      : '';
}
async function translationError(e) {
  const d = paper;
  const state = await availability();
  if (d !== paper) return;
  if (state === 'unavailable') message(availableText.unavailable, 0);
  else if (!paper.engine && d.stats.modelTime == null)
    message('モデルを準備できませんでした。初回はオンラインで、Chromeを更新して再試行してください。', 0);
  else
    message(
      '翻訳が止まりました。「再試行」で続きから翻訳できます。' +
        (e.name === 'QuotaExceededError' ? ' 文章が長すぎます。' : ''),
      0,
    );
}
async function openFile(file) {
  if (!file || reader?.printing) return;
  opening?.abort();
  opening = null;
  const token = ++version;
  const start = performance.now();
  message('');
  const stale = () => token !== version;
  let doc;
  try {
    if (!file.size || !(await file.slice(0, 1024).text()).includes('%PDF-')) throw new Error('not-pdf');
    if (stale()) return;
    const data = await file.arrayBuffer();
    if (stale()) return;
    const events = {
      update: () => {
        if (doc === paper) {
          update();
          if ($('settings').open) {
            displayTerms();
            if (doc.state === 'complete') countCache();
          }
        }
      },
      error: translationError,
      message,
      resize: () => {
        if (doc === paper) reader?.reflow();
      },
      paint: (p, i) => {
        if (doc === paper) reader?.paint(p, i);
      },
      done: (p) => {
        if (doc !== paper) return;
        if (p.pos) p.thumb.classList.add('done');
        p.thumb.title = p.failed
          ? '解析できませんでした'
          : p.pos
            ? p.pos + ' 件を翻訳済み'
            : '原文を保持';
      },
    };
    doc = new Paper(data, events, cacheId(), start, $('terms').value);
    await doc.init();
    if (stale()) {
      doc.close();
      return;
    }
    reader?.close();
    paper?.close();
    paper = doc;
    reader = null;
    displayTerms();
    // File names belong in the viewer only, never in the browser title.
    $('fileName').textContent = $('fileName').title = file.name;
    $('fileSize').textContent =
      file.size > 1048576
        ? (file.size / 1048576).toFixed(1) + ' MB'
        : Math.ceil(file.size / 1024) + ' KB';
    // Another tab may have changed the preference while the PDF was loading.
    doc.cache = cacheId();
    showReader(true);
    $('thumbs').hidden = window.innerWidth < 800;
    $('sidebar').setAttribute('aria-pressed', !$('thumbs').hidden);
    reader = new Reader(doc, update, message);
    updateModes();
    update();
    $('scroller').focus({ preventScroll: true });
  } catch (e) {
    doc?.close();
    if (stale()) return;
    if (doc === paper) {
      paper = reader = null;
      showReader(false);
    }
    message(
      e.name === 'PasswordException'
        ? 'パスワード保護されたPDFには対応していません。'
        : 'PDFを開けませんでした。PDF形式のファイルを選び直してください。',
      0,
    );
  }
}
$('open').onclick = $('pick').onclick = () => $('file').click();
$('file').onchange = () => {
  const f = $('file').files[0];
  $('file').value = '';
  openFile(f);
};
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (!reader?.printing && e.dataTransfer.types.includes('Files')) {
    $('drag').hidden = false;
    e.dataTransfer.dropEffect = 'copy';
  }
});
window.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) $('drag').hidden = true;
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  $('drag').hidden = true;
  if (e.dataTransfer.files.length) openFile(e.dataTransfer.files[0]);
});
function updateModes() {
  for (const el of modes) el.setAttribute('aria-pressed', el.dataset.mode === reader.mode);
}
function setMode(mode) {
  if (!reader || reader.printing) return;
  reader.setMode(mode);
  updateModes();
  if (mode !== 'en' && ['ready', 'error'].includes(paper.state)) {
    message('');
    paper.start($('autoTerms').checked);
  }
  $('scroller').focus({ preventScroll: true });
}
for (const b of modes) b.onclick = () => setMode(b.dataset.mode);
$('start').onclick = () => setMode(reader.mode === 'dual' ? 'dual' : 'ja');
$('pause').onclick = () => paper?.pause();
$('sidebar').onclick = () => {
  $('thumbs').hidden = !$('thumbs').hidden;
  $('sidebar').setAttribute('aria-pressed', !$('thumbs').hidden);
  reader?.reflow();
};
$('prev').onclick = () => reader?.jump(paper.current - 1);
$('next').onclick = () => reader?.jump(paper.current + 1);
$('pageNumber').onfocus = (e) => e.target.select();
$('pageNumber').onchange = (e) => reader?.jump(Number(e.target.value.normalize('NFKC')));
$('pageNumber').onkeydown = (e) => {
  if (e.key === 'Escape') e.target.value = paper.current;
  if (['Escape', 'Enter'].includes(e.key)) e.target.blur();
};
$('thumbs').onclick = (e) => {
  const t = e.target.closest('button');
  if (t) {
    reader?.jump(Number(t.dataset.page));
    $('scroller').focus({ preventScroll: true });
  }
};
$('scroller').onscroll = () => reader?.schedule();
$('plus').onclick = () => reader?.zoomTo(reader.scale * 1.18);
$('minus').onclick = () => reader?.zoomTo(reader.scale / 1.18);
$('zoom').onclick = () => reader?.zoomTo(96 / 72);
$('fit').onclick = () => reader?.zoomTo('fit');
$('print').onclick = async () => {
  if (!reader || reader.printing) return;
  try {
    await printLayout(() => window.print());
  } catch {
    message('印刷を準備できませんでした。ページ数やメモリの空きを確認してください。');
  }
};
$('abortPrint').onclick = () => {
  if (reader) reader.cancelled = true;
};
window.addEventListener('keydown', (e) => {
  if (!reader || e.defaultPrevented || $('settings').open || $('detail').open || reader.printing) return;
  if (e.ctrlKey || e.metaKey) {
    if (e.key.toLowerCase() === 'p') {
      e.preventDefault();
      if ($('print').disabled) message('翻訳を一時停止するか、完了してから印刷してください。');
      else $('print').click();
    }
    return;
  }
  if (e.target.matches('input') || e.altKey || e.shiftKey) return;
  if (e.code === 'Space' && !e.target.closest('button')) {
    e.preventDefault();
    $('pages').classList.add('peek');
  } else if (['PageDown', 'ArrowRight', 'PageUp', 'ArrowLeft'].includes(e.key)) {
    e.preventDefault();
    reader.jump(paper.current + (['PageDown', 'ArrowRight'].includes(e.key) ? 1 : -1));
  }
});
const unpeek = () => $('pages').classList.remove('peek');
window.addEventListener('keyup', (e) => {
  if (e.code === 'Space') unpeek();
});
window.addEventListener('blur', unpeek);

async function fromTab() {
  const raw = new URL(location.href).searchParams.get('source');
  if (!raw || !/^[0-9a-f-]{36}$/.test(raw) || !globalThis.chrome?.runtime) return;
  history.replaceState(null, '', location.pathname);
  const ctrl = (opening = new AbortController());
  const timeout = setTimeout(() => ctrl.abort('timeout'), 30000);
  try {
    const source = await chrome.runtime.sendMessage({ kind: 'takeSource', nonce: raw });
    if (!source) throw new Error('source unavailable');
    const u = new URL(source);
    if (
      !['https:', 'http:', 'file:'].includes(u.protocol) ||
      u.username ||
      u.password ||
      !(/\.pdf(?:$|[?#&])/i.test(u.href) || /\/(?:pdf|fulltext)(?:\/|$)/i.test(u.pathname))
    )
      throw new Error('invalid URL');
    if (opening !== ctrl) return;
    message('元のタブからPDFを読み込んでいます…', 0);
    const r = await fetch(u, {
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: ctrl.signal,
    });
    if (!r.ok) throw new Error('PDF request failed');
    const blob = await r.blob();
    const name = decodeURIComponent(u.pathname.split('/').at(-1) || 'paper');
    if (opening !== ctrl) return;
    opening = null;
    await openFile(
      new File([blob], /\.pdf$/i.test(name) ? name : name + '.pdf', { type: 'application/pdf' }),
    );
  } catch {
    if (opening === ctrl)
      message(
        '元のタブからPDFを開けませんでした。保存したPDFを選択するか、ここにドロップしてください。',
        0,
      );
  } finally {
    clearTimeout(timeout);
    if (opening === ctrl) opening = null;
  }
}
fromTab();
