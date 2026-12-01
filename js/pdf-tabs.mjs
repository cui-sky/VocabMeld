export function localPdfUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'file:' && /\.pdf$/i.test(url.pathname) ? url : null;
  } catch {
    return null;
  }
}

export function openPdfReader(tab) {
  const url = new URL(chrome.runtime.getURL('pdf.html'));
  if (localPdfUrl(tab?.url)) url.searchParams.set('tab', tab.id);
  return chrome.tabs.create({ url: url.href });
}

export async function sendPageCommand(tab, message) {
  try {
    return await chrome.tabs.sendMessage(tab.id, message);
  } catch (error) {
    // Browser pages and tabs with a broken live receiver are different from
    // ordinary documents which were already open when the extension loaded.
    if (!/Receiving end does not exist/i.test(error.message)) throw error;
    if (!/^(https?|file):/i.test(tab.url || '')) {
      throw new Error('请在普通网页或 VocabMeld 的 PDF 阅读器中处理词汇。');
    }
  }
  const { js, css } = chrome.runtime.getManifest().content_scripts[0];
  const [frame] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: js });
  const documentId = frame.documentId;
  await chrome.scripting.insertCSS({ target: { tabId: tab.id, documentIds: [documentId] }, files: css });
  return chrome.tabs.sendMessage(tab.id, message, { documentId });
}

export function processTabPage(tab) {
  if (localPdfUrl(tab.url)) return openPdfReader(tab);
  if (tab.url?.split(/[?#]/, 1)[0] === chrome.runtime.getURL('pdf.html')) {
    return chrome.runtime.sendMessage({ action: 'processPdfTab', tabId: tab.id });
  }
  return sendPageCommand(tab, { action: 'processPage' });
}
