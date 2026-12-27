// Document data stays in the viewer unless the user explicitly opts in.
// The opt-in keys are intentionally different from 1.0's default-on settings.
const CACHE = 'yomu.keepTranslations.v1';
const TERMS = 'yomu.savedTerms.v1';
const DB = 'yomu.translations';
const STORE = 'blocks';
const read = (key) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
export const cacheId = () => {
  const id = read(CACHE);
  return id && /^[a-f0-9-]{36}$/.test(id) ? id : null;
};
export const savedTerms = () => read(TERMS);
export const legacyTerms = () => read('glossary');
export const forgetLegacy = () => localStorage.removeItem('glossary');
export function rememberTerms(text) {
  if (text === null) localStorage.removeItem(TERMS);
  else localStorage.setItem(TERMS, text);
}
export function watchStorage(onCache, onTerms) {
  window.addEventListener('storage', (event) => {
    if (event.key === CACHE || event.key === null) onCache(cacheId());
    if (event.key === TERMS || event.key === 'glossary' || event.key === null) onTerms(savedTerms());
  });
}

// Serialize opt-in changes against reads/writes in other windows. A new
// generation invalidates lookups and writes still in flight after "clear".
const lock = (fn, mode = 'exclusive') => navigator.locks.request(DB, { mode }, fn);
const exists = async () => (await indexedDB.databases()).some((db) => db.name === DB);
function dropDatabase() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('別のウィンドウが使用中です。'));
  });
}
export async function initializeStorage() {
  // Old translation caches were automatic. They are disposable. A legacy
  // hand-written glossary instead needs an explicit import or discard.
  if (read('cache') !== null) localStorage.removeItem('cache');
  if (legacyTerms() === '') forgetLegacy();
  if (!cacheId() && (await exists())) {
    await lock(async () => {
      if (!cacheId() && (await exists())) await dropDatabase();
    });
  }
}
export function setCaching(enable, clear = false) {
  return lock(async () => {
    const current = cacheId();
    if (enable && current && !clear) return current;
    if (current) localStorage.removeItem(CACHE);
    if (await exists()) await dropDatabase();
    if (!enable) return null;
    const id = crypto.randomUUID();
    localStorage.setItem(CACHE, id);
    return id;
  });
}

// No database is opened by default, including when viewing settings.
// Connections live for a single transaction so another tab can delete the DB.
function access(id, mode, operation) {
  if (!id || id !== cacheId()) return Promise.resolve(null);
  return lock(async () => {
    if (id !== cacheId()) return null;
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      if (id !== cacheId()) return null;
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        tx.onabort = () => reject(tx.error || new Error('保存処理が中断されました。'));
        const result = operation(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(result?.());
      });
    } finally {
      db.close();
    }
  }, 'shared');
}
export async function cacheCount() {
  const id = cacheId();
  if (!id || !(await exists())) return 0;
  return (
    (await access(id, 'readonly', (store) => {
      const request = store.count();
      return () => request.result;
    })) ?? 0
  );
}
async function keyFor(b, terms) {
  const text = JSON.stringify([
    'en-ja-v7',
    terms,
    b.kind,
    b.text,
    b.template,
    b.before?.text,
    b.after?.text,
  ]);
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, '0')).join('');
}
export async function findCached(id, blocks, terms) {
  if (!id || !blocks.length || id !== cacheId()) return [];
  const keys = await Promise.all(blocks.map((b) => keyFor(b, terms)));
  return (
    (await access(id, 'readonly', (store) => {
      const requests = keys.map((key) => store.get(key));
      return () => requests.map((r, i) => ({ key: keys[i], value: r.result, id }));
    })) ?? []
  );
}
export async function saveBlocks(id, blocks, terms) {
  // Switching on storage after a translation must not save rejected text.
  blocks = blocks.filter((b) => !b.issues?.length);
  for (let i = 0; i < blocks.length; i += 128) {
    if (!id || id !== cacheId()) return;
    const batch = blocks.slice(i, i + 128);
    const keys = await Promise.all(batch.map((b) => b.key ?? keyFor(b, terms)));
    await access(id, 'readwrite', (store) => {
      batch.forEach((b, j) => store.put(b.translated, keys[j]));
    });
  }
}
