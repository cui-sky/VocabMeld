import test from 'node:test';
import assert from 'node:assert/strict';
import { localPdfUrl, openPdfReader, processTabPage } from '../js/pdf-tabs.mjs';
import { pageParagraphs } from '../js/pdf-text.mjs';

test('reflow preserves glyph runs, word spacing and Chinese line breaks', () => {
  const items = [
    { str: 'Photo' }, { str: 'polymerization is a', hasEOL: true },
    { str: 'material process.', hasEOL: true },
    { type: 'beginMarkedContent' }, { str: '我们在研究', hasEOL: true },
    { str: '光学材料。' }
  ];
  assert.deepEqual(pageParagraphs(items), ['Photopolymerization is a material process.', '我们在研究光学材料。']);
  assert.deepEqual(pageParagraphs([{ str: '', hasEOL: true }]), []);
});

test('local native PDF and reader tabs use their own routes, ordinary pages keep the content-script route', async t => {
  const reader = 'chrome-extension://example/pdf.html';
  const getURL = t.mock.fn(() => reader);
  const create = t.mock.fn();
  const toPage = t.mock.fn();
  const toExtension = t.mock.fn();
  globalThis.chrome = { tabs: { create, sendMessage: toPage }, runtime: { getURL, sendMessage: toExtension } };
  t.after(() => delete globalThis.chrome);
  await processTabPage({ id: 12, url: 'file:///C:/Docs/My%20Paper.PDF#page=12' });
  assert.deepEqual(create.mock.calls[0].arguments, [{ url: reader + '?tab=12' }]);
  await openPdfReader({ id: 50, url: 'https://example.org/' });
  assert.deepEqual(create.mock.calls[1].arguments, [{ url: reader }]);
  await processTabPage({ id: 42, url: reader + '?tab=12' });
  assert.deepEqual(toExtension.mock.calls[0].arguments, [{ action: 'processPdfTab', tabId: 42 }]);
  await processTabPage({ id: 50, url: 'https://example.org/article' });
  assert.deepEqual(toPage.mock.calls[0].arguments, [50, { action: 'processPage' }]);
  for (const url of ['', 'not a url', 'https://example.org/book.pdf', 'file:///C:/book.pdf.html']) {
    assert.equal(localPdfUrl(url), null);
  }
});
