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

export function processTabPage(tab) {
  if (localPdfUrl(tab.url)) return openPdfReader(tab);
  if (tab.url?.split(/[?#]/, 1)[0] === chrome.runtime.getURL('pdf.html')) {
    return chrome.runtime.sendMessage({ action: 'processPdfTab', tabId: tab.id });
  }
  return chrome.tabs.sendMessage(tab.id, { action: 'processPage' });
}
