// Pass the clicked tab's URL once, in memory. Never store signed URLs in
// viewer history, localStorage, or the translation cache.
const pending = new Map();
const viewer = chrome.runtime.getURL('viewer.html');
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.kind !== 'takeSource' || sender.id !== chrome.runtime.id || !sender.url?.startsWith(viewer))
    return;
  const item = pending.get(msg.nonce);
  pending.delete(msg.nonce);
  reply(item && Date.now() - item.when < 60000 ? item.url : null);
});
function openReader(tab) {
  const dest = new URL(viewer);
  if (tab?.id && tab.url && /^(?:https?|file):/i.test(tab.url)) {
    const u = new URL(tab.url);
    if (/\.pdf(?:$|[?#&])/i.test(tab.url) || /\/(?:pdf|fulltext)(?:\/|$)/i.test(u.pathname)) {
      const nonce = crypto.randomUUID();
      pending.set(nonce, { url: tab.url, when: Date.now() });
      setTimeout(() => pending.delete(nonce), 60000);
      dest.searchParams.set('source', nonce);
    }
  }
  return chrome.tabs.create({ url: dest.href });
}
chrome.action.onClicked.addListener(openReader);
