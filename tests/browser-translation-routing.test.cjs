const test = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

const background = pathToFileURL(path.resolve(__dirname, '../js/background.js'));
const apiEndpoint = 'https://translation.example.test/completions';
const directEndpoint = 'https://direct.example.test/completions';
const dictionaryUrl = 'https://dictionary.example.test/word/paper';
const remoteRequests = [
  { action: 'apiRequest', body: { messages: [{ role: 'user', content: 'paper' }] } },
  { action: 'apiRequestDirect', endpoint: directEndpoint, body: { messages: [{ role: 'user', content: 'paper' }] } },
  { action: 'fetchProxy', url: dictionaryUrl }
];

function storageArea(values) {
  return {
    async get(keys, callback) {
      const requested = Array.isArray(keys) ? keys : [keys];
      const result = Object.fromEntries(requested.filter(key => key in values).map(key => [key, values[key]]));
      callback?.(result);
      return result;
    },
    async set(updates, callback) {
      Object.assign(values, updates);
      callback?.();
    }
  };
}

let instance = 0;
async function worker(t, mode) {
  const settings = { apiEndpoint, modelName: 'fixture', translationEngine: mode };
  const requests = [], words = [];
  const event = { addListener() {} };
  let listener;
  const local = storageArea({});
  const chrome = {
    storage: { sync: storageArea(settings), local, onChanged: event },
    runtime: {
      onInstalled: event,
      onMessage: { addListener(handler) { listener = handler; } }
    },
    action: { onClicked: event }, contextMenus: { onClicked: event },
    tabs: { onUpdated: event }, commands: { onCommand: event }
  };
  const native = {
    availability: async () => 'available',
    create: async pair => ({
      translate(word) {
        words.push([word, pair.sourceLanguage, pair.targetLanguage]);
        return { paper: '论文', polymer: '聚合物' }[word];
      },
      destroy() {}
    })
  };
  async function fetchFixture(url, options = {}) {
    requests.push({ url, options });
    const data = url === dictionaryUrl ? { definitions: ['document'] } : { choices: [{ message: { content: 'translated' } }] };
    return { ok: true, json: async () => data };
  }

  // Load the production worker and its imports with only the browser APIs replaced.
  // Refresh the worker module per test so each listener uses fresh storage.
  const originalChrome = globalThis.chrome, originalNative = globalThis.Translator, originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.VocabMeldBrowserTranslator?.dispose();
    if (originalChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = originalChrome;
    if (originalNative === undefined) delete globalThis.Translator;
    else globalThis.Translator = originalNative;
    globalThis.fetch = originalFetch;
  });
  Object.assign(globalThis, { chrome, Translator: native, fetch: fetchFixture });
  await import(background.href + '?routing-test=' + ++instance);
  assert.equal(typeof listener, 'function');

  function send(message) {
    return new Promise((resolve, reject) => {
      const open = listener(message, { id: 'vocabmeld', tab: { id: 3 } }, resolve);
      if (open !== true) reject(new Error('Message channel was not kept open for ' + message.action));
    });
  }
  return { send, requests, words, settings, native, local };
}

test('memorize writes preserve distinct additions and replace an untranslated fallback', async t => {
  const { send, local } = await worker(t, 'browser');
  await Promise.all([
    send({ action: 'saveMemorizeWord', entry: { word: '论文' }, original: '论文' }),
    send({ action: 'saveMemorizeWord', entry: { word: 'Polymer', translation: '聚合物' }, original: 'Polymer' })
  ]);
  const first = (await local.get('memorizeList')).memorizeList[0];
  await send({ action: 'saveMemorizeWord', entry: { word: 'paper', translation: '论文' }, original: '论文' });
  await send({ action: 'saveMemorizeWord', entry: { word: 'paper' }, original: 'paper' });
  const { memorizeList } = await local.get('memorizeList');
  assert.deepEqual(memorizeList.map(item => [item.word, item.translation]), [['Polymer', '聚合物'], ['paper', '论文']]);
  assert.equal(memorizeList[1].addedAt, first.addedAt);
  await send({ action: 'removeMemorizeWord', word: 'polymer' });
  assert.deepEqual((await local.get('memorizeList')).memorizeList.map(item => item.word), ['paper']);
});

test('the real message listener translates a browser word batch in order without fetching', async t => {
  const { send, requests, words } = await worker(t, 'browser');
  const reply = await send({ action: 'browserTranslateWords', words: ['paper', 'polymer'], sourceLanguage: 'en', targetLanguage: 'zh-CN' });
  assert.deepEqual(reply, { success: true, translations: ['论文', '聚合物'] });
  assert.deepEqual(words, [['paper', 'en', 'zh'], ['polymer', 'en', 'zh']]);
  assert.equal(requests.length, 0);
});

test('the listener rejects invalid or unprepared local batches without falling back to the network', async t => {
  const { send, requests, words, native } = await worker(t, 'browser');
  const base = { action: 'browserTranslateWords', sourceLanguage: 'en', targetLanguage: 'fr' };
  for (const invalid of [['paper', ''], new Array(101).fill('paper'), ['x'.repeat(257)]]) {
    const reply = await send({ ...base, words: invalid });
    assert.equal(reply.success, false);
    assert.ok(reply.error);
  }
  native.availability = async () => 'downloadable';
  const reply = await send({ ...base, words: ['paper'] });
  assert.equal(reply.success, false);
  assert.equal(reply.code, 'MODEL_NOT_READY');
  assert.equal(words.length, 0);
  assert.equal(requests.length, 0);
});

test('changing to local mode blocks earlier tabs’ remote AI and dictionary messages; switching back permits them', async t => {
  const { send, requests, settings } = await worker(t, undefined);
  const legacyResult = await send(remoteRequests[0]);
  assert.equal(legacyResult.success, true); // Existing installations have no mode key.
  assert.deepEqual(requests.map(r => r.url), [apiEndpoint]);
  settings.translationEngine = 'browser';
  for (const message of remoteRequests) {
    const reply = await send(message);
    assert.equal(reply.success, false, message.action);
    assert.match(reply.error, /本地翻译/, message.action);
  }
  assert.equal(requests.length, 1);

  settings.translationEngine = 'api';
  for (const message of remoteRequests) {
    const reply = await send(message);
    assert.equal(reply.success, true, message.action);
    if (message.action === 'fetchProxy') assert.equal(reply.data.definitions[0], 'document');
    else assert.equal(reply.data.choices[0].message.content, 'translated');
  }
  assert.deepEqual(requests.slice(1).map(r => r.url), [apiEndpoint, directEndpoint, dictionaryUrl]);
  assert.deepEqual(requests.slice(1).map(r => r.options.method || 'GET'), ['POST', 'POST', 'GET']);
});
