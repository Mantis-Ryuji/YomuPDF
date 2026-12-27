import { glossary } from './terms.mjs';
import {
  cacheId,
  cacheCount,
  setCaching,
  initializeStorage,
  savedTerms,
  rememberTerms,
  legacyTerms,
  forgetLegacy,
  watchStorage,
} from './storage.mjs';

const $ = (id) => document.getElementById(id);

export function preferences(getPaper) {
  const cache = $('useCache'),
    keep = $('saveTerms'),
    automatic = $('autoTerms'),
    terms = $('terms');
  let shown = null,
    manualVersion = '';
  const edits = new Map();
  function termEdits() {
    const invalid = $('termPairs').querySelector(':invalid');
    if (!invalid) return edits;
    $('documentTerms').open = true;
    invalid.reportValidity();
    return null;
  }
  function displayTerms() {
    const paper = getPaper();
    const current = paper?.automatic;
    const dict = current?.enabled && !paper.termProgress ? current.entries : null;
    const status = $('termStatus');
    status.textContent =
      paper?.termProgress ||
      (current?.failed
        ? '用語の自動抽出に失敗しました。'
        : dict && !dict.length
          ? 'このPDFでは自動で統一する用語が見つかりませんでした。'
          : '');
    status.hidden = !status.textContent;
    if (shown !== dict) {
      shown = dict;
      edits.clear();
      $('documentTerms').open = false;
      $('documentTerms').hidden = !dict?.length;
      $('termSummary').textContent = dict?.length ? 'このPDFの自動用語集　' + dict.length + ' 件' : '';
      $('termPairs').replaceChildren();
      $('termPairs').scrollTop = 0;
      for (const { source, target, abbreviation } of dict || []) {
        const row = document.createElement('div');
        const en = document.createElement('dt');
        en.lang = 'en';
        en.textContent = source + (abbreviation ? ' (' + abbreviation + ')' : '');
        const ja = document.createElement('dd');
        const input = document.createElement('input');
        input.setAttribute('aria-label', source + ' の訳語');
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.maxLength = 160;
        input.placeholder = '統一しない';
        input.value = target;
        input.oninput = () => {
          const value = input.value.trim();
          input.setCustomValidity(/[\uE000\uE001⟦⟧]/.test(value) ? '訳語に特殊な記号は使えません。' : '');
          if (value === target) edits.delete(source);
          else edits.set(source, value);
          displayTerms();
        };
        ja.append(input);
        row.append(en, ja);
        $('termPairs').append(row);
      }
    }
    const changed =
      current &&
      (current.enabled !== automatic.checked ||
        current.manualVersion !== manualVersion ||
        edits.size > 0);
    $('applyTerms').hidden = !changed || paper.state !== 'complete';
    $('applyNote').hidden = !changed || paper.state === 'complete';
  }
  const warn = (message = '', retry = false) => {
    $('storageWarning').hidden = !message;
    $('storageWarning').querySelector('span').textContent = message;
    $('retryCleanup').hidden = !retry;
  };
  function render() {
    const enabled = cache.checked || keep.checked;
    const summary = cache.checked
      ? keep.checked
        ? '訳文・用語集を保存'
        : '訳文のみ保存'
      : keep.checked
        ? '用語集のみ保存'
        : '保存オフ';
    $('saveState').classList.toggle('active', enabled);
    $('saveState').textContent = summary;
    const caption = '設定と使い方　' + summary + (legacyTerms() ? '　旧版の用語集あり' : '');
    $('openSettings').title = caption;
    $('openSettings').setAttribute('aria-label', caption);
    $('openSettings').classList.toggle('saved', enabled);
    $('openSettings').classList.toggle('legacy', !!legacyTerms());
    $('cacheRow').hidden = !cache.checked;
    $('legacy').hidden = !legacyTerms();
    const g = glossary(terms.value);
    manualVersion = g.version;
    const count = g.count;
    const lines = terms.value.split(/\r?\n/).filter((s) => s.trim()).length;
    $('termsNote').textContent =
      count +
      ' / 150 件　' +
      (keep.checked ? 'この端末に保存' : 'このタブのみ') +
      (count < lines ? '（重複・無効な行は除外）' : '');
    const paper = getPaper();
    if (paper?.state === 'ready') paper.terms = g;
    displayTerms();
  }
  let revision = 0;
  async function countCache() {
    const rev = ++revision;
    $('clear').disabled = true;
    $('cacheSize').textContent = '';
    if (!cacheId()) return;
    try {
      const n = await cacheCount();
      if (rev !== revision) return;
      $('cacheSize').textContent = n.toLocaleString('ja') + ' 件の訳文を保存中';
      $('clear').disabled = !n;
    } catch {
      if (rev === revision) $('cacheSize').textContent = '件数を確認できません。';
    }
  }
  const syncCache = async (id, includeCurrent = false) => {
    cache.checked = Boolean(id);
    render();
    await getPaper()?.setCache(id, includeCurrent);
    if ($('settings').open) await countCache();
  };
  const syncTerms = (text) => {
    keep.checked = text !== null;
    // Turning persistence off never erases text that is still being edited.
    if (keep.checked && terms.value !== text) terms.value = text;
    render();
  };
  const cleanupError = () =>
    warn(
      '保存データを確認または削除できませんでした。ほかの閲覧タブを閉じ、保存設定を確認して再試行してください。',
      true,
    );
  async function changeCache(enable, clear = false) {
    cache.disabled = $('clear').disabled = true;
    warn();
    try {
      const id = await setCaching(enable, clear);
      await syncCache(id, enable && !clear);
    } catch {
      await syncCache(cacheId());
      if (!enable || clear) cleanupError();
      else warn('訳文を保存できませんでした。ブラウザの保存容量と設定を確認してください。');
    } finally {
      cache.disabled = false;
    }
  }
  function changeTerms(text) {
    try {
      rememberTerms(text);
      syncTerms(text);
      return true;
    } catch {
      keep.checked = savedTerms() !== null;
      render();
      warn(text === null ? '用語集を削除できませんでした。' : '用語集を保存できませんでした。');
      return false;
    }
  }
  cache.onchange = () => changeCache(cache.checked);
  automatic.onchange = displayTerms;
  $('clear').onclick = () => changeCache(true, true);
  $('retryCleanup').onclick = () => changeCache(false);
  keep.onchange = () => changeTerms(keep.checked ? terms.value : null);
  terms.oninput = () => {
    if (keep.checked && savedTerms() !== null) changeTerms(terms.value);
    else {
      keep.checked = false;
      render();
    }
  };
  $('discardTerms').onclick = () => {
    try {
      forgetLegacy();
      render();
    } catch {
      warn('旧版の用語集を削除できませんでした。');
    }
  };
  $('importTerms').onclick = () => {
    const combined = [legacyTerms(), terms.value].filter(Boolean).join('\n');
    if (changeTerms(combined)) $('discardTerms').click();
  };
  cache.checked = Boolean(cacheId());
  terms.value = '';
  syncTerms(savedTerms());
  watchStorage(syncCache, syncTerms);
  initializeStorage().catch(cleanupError);
  return { countCache, displayTerms, termEdits };
}
