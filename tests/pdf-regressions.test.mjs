import test from 'node:test';
import assert from 'node:assert/strict';
import { localPdfUrl, openPdfReader, processTabPage } from '../js/pdf-tabs.mjs';
import { pageParagraphs } from '../js/pdf-text.mjs';
import { readFileSync } from 'node:fs';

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

test('an already-open Gemini tab gets the manifest scripts and retries the original command in the same document', async t => {
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  const tab = { id: 5, url: 'https://gemini.google.com/app/test' };
  const events = [];
  globalThis.chrome = {
    runtime: { getManifest: () => manifest, getURL: () => 'chrome-extension://test/pdf.html' },
    tabs: { async sendMessage(id, message, options) {
      events.push(['message', id, message.action, options]);
      if (!options) throw new Error('Could not establish connection. Receiving end does not exist.');
      return { lazy: true };
    } },
    scripting: {
      async executeScript(args) { events.push(['inject', args]); return [{ documentId: 'old-tab' }]; },
      async insertCSS(args) { events.push(['style', args]); }
    }
  };
  t.after(() => delete globalThis.chrome);
  assert.deepEqual(await processTabPage(tab), { lazy: true });
  assert.deepEqual(events, [
    ['message', 5, 'processPage', undefined],
    ['inject', { target: { tabId: 5 }, files: manifest.content_scripts[0].js }],
    ['style', { target: { tabId: 5, documentIds: ['old-tab'] }, files: manifest.content_scripts[0].css }],
    ['message', 5, 'processPage', { documentId: 'old-tab' }]
  ]);
  events.length = 0;
  await assert.rejects(processTabPage({ id: 6, url: 'edge://settings/' }), /普通网页/);
  assert.equal(events.length, 1);
  chrome.tabs.sendMessage = async () => { throw new Error('Tab was closed'); };
  await assert.rejects(processTabPage(tab), /Tab was closed/);
  assert.equal(events.length, 1);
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
