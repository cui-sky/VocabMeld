const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('js/browser-translator.js', 'utf8');
function engine(Translator) {
  const context = { Translator, AbortController, AbortSignal, Intl };
  vm.runInNewContext(source, context);
  return context.VocabMeldBrowserTranslator;
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const turn = () => new Promise(resolve => setImmediate(resolve));

test('engine reports missing API and uses browser language tags for simplified and traditional Chinese', async () => {
  const api = engine();
  assert.equal(api.isSupported(), false);
  assert.equal(await api.availability('en', 'zh-CN'), 'unavailable');
  await assert.rejects(api.translate('paper', 'en', 'zh-TW'), { code: 'API_UNAVAILABLE' });
  assert.equal(api.normalizeLanguage('ZH_hant_HK'), 'zh-Hant');
  assert.equal(api.normalizeLanguage('zh-TW'), 'zh-Hant');
  assert.equal(api.normalizeLanguage('zh-Hans-TW'), 'zh');
  assert.equal(api.normalizeLanguage('en-GB'), 'en');
  assert.throws(() => api.normalizeLanguage('not a tag'), { code: 'INVALID_LANGUAGE' });
});

test('normal translation never starts a download and unavailable pairs can be retried', async () => {
  let state = 'downloadable', creates = 0;
  const api = engine({
    availability: () => state,
    create: ({ sourceLanguage, targetLanguage }) => {
      creates++;
      assert.deepEqual([sourceLanguage, targetLanguage], ['en', 'zh']);
      return { translate: async () => '论文', destroy() {} };
    }
  });
  await assert.rejects(api.translate('paper', 'en', 'zh-CN'), { code: 'MODEL_NOT_READY' });
  state = 'unavailable';
  await assert.rejects(api.translate('paper', 'en', 'zh'), { code: 'UNSUPPORTED_PAIR' });
  await assert.rejects(api.prepare('en', 'en-US'), { code: 'SAME_LANGUAGE' });
  assert.equal(creates, 0);
  state = 'available';
  assert.equal(await api.translate('paper', 'en', 'zh'), '论文');
  assert.equal(creates, 1);
});

test('preparation preserves user activation, shares a pending session, reports fractional progress and isolates cancellation', async () => {
  const pending = deferred();
  let creates = 0, downloadSignal, advance, destroyed = 0;
  const api = engine({
    availability: () => 'downloadable',
    create(options) {
      creates++;
      downloadSignal = options.signal;
      options.monitor({ addEventListener(name, listener) { assert.equal(name, 'downloadprogress'); advance = listener; } });
      return pending.promise;
    }
  });
  const controller = new AbortController(), updates = [];
  const canceled = api.prepare('en', 'zh-TW', { signal: controller.signal });
  assert.equal(creates, 1); // No await between the click handler and native create().
  const second = api.prepare('en', 'zh-Hant', { onProgress: value => updates.push(value) });
  advance({ loaded: 4, total: 8 });
  controller.abort();
  await assert.rejects(canceled, { name: 'AbortError', code: 'ABORTED' });
  assert.equal(downloadSignal.aborted, false);
  pending.resolve({ translate: async () => '論文', destroy() { destroyed++; } });
  await second;
  assert.deepEqual(updates, [0, 0.5, 1]);
  assert.equal(await api.translate('paper', 'en', 'zh-TW'), '論文');
  assert.equal(creates, 1);
  api.dispose();
  assert.equal(destroyed, 1);
});

test('canceling the last waiter aborts an unfinished download and cleans up a late native result', async () => {
  const pending = deferred();
  let nativeSignal, destroyed = 0;
  const api = engine({
    availability: () => 'downloadable',
    create: ({ signal }) => { nativeSignal = signal; return pending.promise; }
  });
  const stop = new AbortController();
  const loading = api.prepare('ja', 'en', { signal: stop.signal });
  stop.abort();
  await assert.rejects(loading, { name: 'AbortError' });
  assert.equal(nativeSignal.aborted, true);
  pending.resolve({ destroy() { destroyed++; } });
  await turn();
  assert.equal(destroyed, 1);
  assert.equal(await api.availability('ja', 'en'), 'downloadable');
});

test('same language pair uses one session and runs words in order, skipping a canceled queued word', async () => {
  let creates = 0;
  const words = [], first = deferred();
  const api = engine({
    availability: async () => 'available',
    create() {
      creates++;
      return { translate(word) { words.push(word); return word === 'first' ? first.promise : word; }, destroy() {} };
    }
  });
  const cancel = new AbortController();
  const one = api.translate('first', 'en', 'de');
  const two = api.translate('second', 'en-US', 'de', { signal: cancel.signal });
  const three = api.translate('third', 'en', 'de');
  await turn();
  cancel.abort();
  await assert.rejects(two, { code: 'ABORTED' });
  assert.deepEqual(words, ['first']);
  first.resolve('erste');
  assert.deepEqual(await Promise.all([one, three]), ['erste', 'third']);
  assert.deepEqual(words, ['first', 'third']);
  assert.equal(creates, 1);
});

test('disposal cancels pending availability checks and releases the least recently used idle session', async () => {
  const check = deferred();
  const destroyed = [], created = [];
  const api = engine({
    availability: ({ sourceLanguage }) => sourceLanguage === 'es' ? check.promise : 'available',
    create({ sourceLanguage }) {
      created.push(sourceLanguage);
      return { translate: async () => 'sample', destroy: () => destroyed.push(sourceLanguage) };
    }
  });
  for (const lang of ['en', 'fr', 'en', 'ja']) await api.translate('sample', lang, 'zh');
  assert.deepEqual(destroyed, ['fr']);
  const outdated = api.translate('sample', 'es', 'zh');
  api.dispose();
  await assert.rejects(outdated, { code: 'ABORTED' });
  check.resolve('available');
  await turn();
  assert.deepEqual(created, ['en', 'fr', 'ja']);
  assert.deepEqual(destroyed, ['fr', 'en', 'ja']);
  assert.equal(await api.translate('sample', 'de', 'zh'), 'sample');
});

test('model creation failures do not poison retries and an invalidated native session is replaced', async () => {
  let attempt = 0;
  const api = engine({
    availability: () => 'available',
    create() {
      attempt++;
      if (attempt === 1) throw new DOMException('Activation required', 'NotAllowedError');
      if (attempt === 2) return { translate() { throw new DOMException('Lost model', 'InvalidStateError'); }, destroy() {} };
      return { translate: () => 'résumé', destroy() {} };
    }
  });
  await assert.rejects(api.prepare('en', 'fr'), { code: 'NOT_ALLOWED' });
  await assert.rejects(api.translate('summary', 'en', 'fr'), { code: 'MODEL_FAILED' });
  assert.equal(await api.translate('summary', 'en', 'fr'), 'résumé');
  assert.equal(attempt, 3);
});
