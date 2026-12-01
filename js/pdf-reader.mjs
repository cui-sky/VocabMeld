import { getDocument, GlobalWorkerOptions, PasswordResponses, PDFDataRangeTransport } from '../vendor/pdfjs/pdf.min.mjs';
import { localPdfUrl } from './pdf-tabs.mjs';
import { pageParagraphs } from './pdf-text.mjs';

GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('vendor/pdfjs/pdf.worker.min.mjs');
const fileInput = document.getElementById('pdfFile');
const title = document.getElementById('documentName');
const tools = document.getElementById('pdfTools');
const pageInput = document.getElementById('pageNumber');
const pageCount = document.getElementById('pageCount');
const prev = document.getElementById('prevPage');
const next = document.getElementById('nextPage');
const translate = document.getElementById('translatePage');
const original = document.getElementById('originalPdf');
const status = document.getElementById('pdfStatus');
const text = document.getElementById('pdfText');
let version = 0;
let loadingTask;
let pdf;
let originalUrl;
let pageNumber = 1;

// Let PDF.js request ranges from the selected File. Opening the first page
// of a book need not copy the entire book into JavaScript memory.
class FileRange extends PDFDataRangeTransport {
  constructor(file, onError) {
    super(file.size, null, true);
    this.file = file;
    this.onError = onError;
  }
  async requestDataRange(begin, end) {
    try {
      const buffer = await this.file.slice(begin, end).arrayBuffer();
      if (!this.stopped) this.onDataRange(begin, new Uint8Array(buffer));
    } catch (error) {
      if (!this.stopped) this.onError(error);
    }
  }
  abort() { this.stopped = true; }
}

async function readPage(number) {
  const current = pdf;
  if (!current || !Number.isInteger(number) || number < 1 || number > current.numPages) {
    pageInput.value = pageNumber;
    return;
  }
  pageNumber = number;
  pageInput.value = number;
  prev.disabled = next.disabled = pageInput.disabled = translate.disabled = true;
  original.href = originalUrl + '#page=' + number;
  status.textContent = '正在读取本页…';
  text.replaceChildren();
  let page;
  try {
    page = await current.getPage(number);
    const content = await page.getTextContent();
    if (current !== pdf || number !== pageNumber) return;
    const paragraphs = pageParagraphs(content.items);
    for (const value of paragraphs) {
      const p = document.createElement('p');
      p.textContent = value;
      text.append(p);
    }
    translate.disabled = !paragraphs.length;
    status.textContent = paragraphs.length ? '' : '本页没有可提取的文字。扫描页请先做 OCR，或点「查看原版」阅读。';
    window.scrollTo(0, 0);
  } catch {
    if (current === pdf && number === pageNumber) status.textContent = '读取本页失败，可以翻到其他页或查看原版。';
  } finally {
    page?.cleanup();
    if (current === pdf && number === pageNumber) {
      prev.disabled = number <= 1;
      next.disabled = number >= current.numPages;
      pageInput.disabled = false;
    }
  }
}

function resetReader() {
  version++;
  pdf = null;
  const previous = loadingTask;
  loadingTask = null;
  previous?.destroy().catch(console.debug);
  if (originalUrl) URL.revokeObjectURL(originalUrl);
  originalUrl = null;
  original.removeAttribute('href');
  text.replaceChildren();
  tools.hidden = true;
}

async function openFile(file, name, firstPage = 1) {
  resetReader();
  const currentVersion = version;
  const fail = () => {
    if (currentVersion !== version) return;
    resetReader();
    status.textContent = '打开失败。请重新选择文件，并确认它是有效的 PDF。';
  };
  try {
    title.textContent = name;
    document.title = name + ' · VocabMeld';
    status.textContent = '正在打开 PDF…';
    if (!file.size) throw new Error('Empty PDF');
    const task = getDocument({
      range: new FileRange(file, fail),
      disableStream: true,
      disableAutoFetch: true,
      cMapUrl: chrome.runtime.getURL('vendor/pdfjs/cmaps/'),
      standardFontDataUrl: chrome.runtime.getURL('vendor/pdfjs/standard_fonts/'),
      useSystemFonts: true,
      useWasm: false
    });
    loadingTask = task;
    task.onPassword = (updatePassword, reason) => {
      if (currentVersion !== version) return;
      const password = window.prompt(reason === PasswordResponses.INCORRECT_PASSWORD ? '密码有误，请重试' : '请输入 PDF 密码');
      if (password !== null) {
        updatePassword(password);
      } else {
        resetReader();
        status.textContent = '已取消打开。';
      }
    };
    const result = await task.promise;
    if (currentVersion !== version) return;
    pdf = result;
    originalUrl = URL.createObjectURL(file.slice(0, file.size, 'application/pdf'));
    pageCount.textContent = result.numPages;
    pageInput.max = result.numPages;
    tools.hidden = false;
    const validPage = Number.isInteger(firstPage) && firstPage >= 1 && firstPage <= result.numPages;
    await readPage(validPage ? firstPage : 1);
  } catch {
    fail();
  }
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files[0];
  fileInput.value = '';
  if (file) openFile(file, file.name);
});
fileInput.disabled = false;
prev.addEventListener('click', () => readPage(pageNumber - 1));
next.addEventListener('click', () => readPage(pageNumber + 1));
pageInput.addEventListener('change', () => readPage(pageInput.valueAsNumber));
pageInput.addEventListener('keydown', event => {
  if (event.key === 'Enter') pageInput.blur();
});
translate.addEventListener('click', async () => {
  const { enabled } = await chrome.storage.sync.get('enabled');
  if (enabled === false) {
    status.textContent = '请先在扩展菜单中开启 VocabMeld。';
    return;
  }
  status.textContent = '';
  document.dispatchEvent(new Event('vocabmeld-process-pdf'));
});
chrome.tabs.getCurrent().then(tab => {
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message.action === 'processPdfTab' && message.tabId === tab?.id) {
      translate.click();
      respond({ success: true });
    }
  });
});

// In browsers with file access enabled, the popup can hand off the current
// local PDF by tab id. Otherwise the file picker works without that permission.
const sourceTab = new URLSearchParams(location.search).get('tab');
if (sourceTab !== null && /^\d+$/.test(sourceTab)) {
  const initialVersion = version;
  try {
    const tab = await chrome.tabs.get(Number(sourceTab));
    const url = localPdfUrl(tab.url);
    if (!url) throw new Error('File URL unavailable');
    const response = await fetch(url);
    if (!response.ok) throw new Error('File unavailable');
    const file = await response.blob();
    const filename = decodeURIComponent(url.pathname.split('/').pop());
    const page = Number(new URLSearchParams(url.hash.slice(1)).get('page'));
    if (initialVersion === version) await openFile(file, filename, page);
  } catch {
    if (initialVersion === version) status.textContent = '点「选择 PDF」，即可打开电脑上的文件。';
  }
}
