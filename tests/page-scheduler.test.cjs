const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('js/content.js', 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const scheduler = section('  // Each live element owns one revision.', '  // ============ UI 组件');
const matcher = section('  function targetWordPattern(', '  async function processSpecificWords(');

function block(text) {
  const attributes = new Set();
  return {
    text, attributes, isConnected: true, nodeType: 1,
    setAttribute(key) { attributes.add(key); },
    removeAttribute(key) { attributes.delete(key); },
    closest() { return this.streaming ? this : null; },
    querySelectorAll() { return []; }
  };
}

function fixture(paragraphs, translate, learnedWords = []) {
  let now = 1000;
  let nextTimer = 0;
  const timers = new Map();
  const scanned = [];
  const observers = [];
  const intersections = [];
  const replacements = [];
  const doc = { isConnected: true, body: block('') };
  class IntersectionObserver {
    targets = new Set();
    constructor(callback) { this.callback = callback; intersections.push(this); }
    observe(el) { this.targets.add(el); }
    unobserve(el) { this.targets.delete(el); }
    disconnect() { this.targets.clear(); }
    show(el) { this.callback([{ target: el, isIntersecting: true }], this); }
  }
  class MutationObserver {
    records = [];
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe(root) { this.root = root; }
    takeRecords() { return this.records.splice(0); }
    disconnect() { this.root = null; }
  }
  const context = {
    Date: { now: () => now }, Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
    document: doc, location: { href: 'https://example.com/chat' },
    chrome: { runtime: { getURL: () => 'chrome-extension://id/pdf.html' } },
    window: { location: { hostname: 'example.com' } },
    IntersectionObserver, MutationObserver, console: { error() {} },
    config: { enabled: true, autoProcess: true, siteMode: 'all', learnedWords },
    setTimeout(fn, delay) { timers.set(++nextTimer, { fn, at: now + delay }); return nextTimer; },
    clearTimeout(id) { timers.delete(id); },
    findTextContainers(root, shadowRoot, pendingHost) {
      scanned.push(root);
      if (root.pendingHost) pendingHost(root.pendingHost);
      if (root.shadowRoot) shadowRoot(root.shadowRoot);
      if (root === doc.body) return paragraphs;
      return root.elements ?? [root];
    },
    isExcludedTextTree: node => !!node.owned, getMutationContainer: node => node.owner || null,
    getTextContent: el => el.text, minimumTextLength: el => el.chat ? 2 : 20,
    isCodeText: () => false, pageSourceLanguage: text => /[\u4e00-\u9fff]/.test(text) ? 'zh' : 'en',
    translateText: translate, applyReplacements: (el, words) => replacements.push({ el, words }),
    repairRewrittenText() {}
  };
  vm.runInNewContext(matcher + '\nlet intersectionObserver = null, isProcessing = false;\n' + scheduler +
    '\nthis.api = {processPage, stopPageProcessing, processPendingContainers, handlePageMutations, ' +
    'flushDiscovery, withPageDomWrites, get processed() {return processedCount}};', context);
  const api = context.api;
  async function begin() {
    await api.processPage();
    for (const el of paragraphs) intersections[0].show(el);
  }
  function change(el) {
    api.handlePageMutations([{ type: 'characterData', target: { nodeType: 3, isConnected: true, owner: el } }]);
  }
  function advance(ms) { now += ms; }
  return { api, begin, advance, change, timers, intersections, observers, scanned, doc, replacements, config: context.config };
}

test('batches filter learned words literally, exclude short prose and clear marks after a failed request', async () => {
  const normal = block('The cc++ language and 中文词 appear in this sufficiently long paragraph about programming.');
  const second = block('This paragraph is short, but should still be processed.');
  const short = block('short text');
  const inputs = [];
  let fail = false;
  const f = fixture([normal, second, short], async text => {
    inputs.push(text);
    if (fail) throw new Error('network error');
    return { immediate: [] };
  }, [{ original: 'cc++' }, { original: '中文词' }]);
  await f.begin();
  await f.api.processPendingContainers();
  assert.equal(inputs.length, 1);
  assert.doesNotMatch(inputs[0], /cc\+\+|中文词/);
  assert.ok(inputs[0].includes(second.text));
  assert.ok(!inputs[0].includes(short.text));
  assert.equal(f.api.processed, 2);
  assert.equal(f.intersections[0].targets.size, 0);

  fail = true;
  f.change(normal);
  f.intersections[0].show(normal);
  f.advance(651);
  await f.api.processPendingContainers();
  assert.equal(inputs.length, 2);
  assert.equal(normal.attributes.size, 0);
  await f.api.processPage();
  assert.equal(f.intersections[0].targets.has(normal), true, 'manual retry watches failed containers');
});

test('streaming settles independently per element and a recycled element discards its stale response', async () => {
  const first = block('A repeated message whose content is long enough to translate.');
  const second = block(first.text);
  const inputs = [];
  let resolveRequest;
  const f = fixture([first, second], async text => {
    inputs.push(text);
    return { immediate: [], async: new Promise(resolve => { resolveRequest = resolve; }) };
  });
  await f.begin();
  const processing = f.api.processPendingContainers();
  await Promise.resolve();
  assert.equal(inputs.length, 1);
  for (let i = 0; i < 100; i++) {
    first.text = 'A repeated message with new streamed content ' + i;
    f.change(first);
    f.advance(10);
  }
  resolveRequest([{ original: 'repeated', translation: '重复' }]);
  await processing;
  assert.deepEqual(f.replacements.map(x => x.el), [second]);
  await f.api.processPendingContainers();
  assert.equal(inputs.length, 1, 'last edit has not settled');
  f.advance(651);
  const latest = f.api.processPendingContainers();
  await Promise.resolve();
  assert.equal(inputs[1], first.text);
  f.api.stopPageProcessing();
  resolveRequest([{ original: 'streamed', translation: '流式' }]);
  await latest;
  assert.equal(f.replacements.length, 1);
  assert.equal(f.observers[0].root, null);
  assert.equal(first.attributes.size, 0);
});

test('incremental discovery limits scans to added trees and releases detached observer targets', async () => {
  const f = fixture([], async () => ({ immediate: [] }));
  await f.begin();
  const mutations = (addedNodes, removedNodes) => [{
    type: 'childList', target: f.doc.body, addedNodes, removedNodes
  }];
  for (let i = 0; i < 300; i++) {
    const article = block('A recycled article or a comment in a scrolling list.');
    article.shadowRoot = { querySelectorAll() { return []; } };
    f.api.handlePageMutations(mutations([article], []));
    f.api.flushDiscovery();
    assert.equal(f.intersections[0].targets.has(article), true);
    article.isConnected = false;
    f.api.handlePageMutations(mutations([], [article]));
    f.api.flushDiscovery();
  }
  assert.equal(f.scanned.filter(el => el === f.doc.body).length, 1);
  assert.equal(f.scanned.length, 301);
  assert.equal(f.intersections[0].targets.size, 0);
  assert.equal(f.observers.filter(obs => obs.root).length, 1);
});

test('a visible chat message marked streaming waits through a pause between tokens', async () => {
  const message = block('Why?');
  message.chat = true;
  message.streaming = true;
  const inputs = [];
  const f = fixture([message], async (text, short) => {
    inputs.push([text, short]);
    return { immediate: [] };
  });
  await f.begin();
  await f.api.processPendingContainers();
  f.advance(5000);
  await f.api.processPendingContainers();
  assert.equal(inputs.length, 0);
  message.streaming = false;
  f.advance(651);
  await f.api.processPendingContainers();
  assert.deepEqual(inputs, [['Why?', true]]);
});

test('extension edits drop only their own records and preserve queued host edits', async () => {
  const el = block('A short paragraph with enough words to translate.');
  const f = fixture([el], async () => ({ immediate: [] }));
  await f.begin();
  const target = { nodeType: 3, owner: el, isConnected: true };
  const record = { type: 'characterData', target };
  const observer = f.observers[0];
  observer.records.push(record);
  const ownedNode = { getRootNode: () => f.doc };
  f.api.withPageDomWrites(ownedNode, () => observer.records.push(record));
  assert.equal(observer.records.length, 0);
  await f.api.processPendingContainers();
  assert.equal(f.api.processed, 0, 'host record was delivered before own edits');
  f.advance(651);
  await f.api.processPendingContainers();
  assert.equal(f.api.processed, 1);
});

test('a PDF page turn in manual mode requires another click, including when a previous request is in flight', async () => {
  const previous = block('First page has interesting vocabulary in it.');
  const current = block('The second page contains entirely different vocabulary.');
  const paragraphs = [previous];
  const inputs = [];
  let resolveFirst;
  const f = fixture(paragraphs, async text => {
    inputs.push(text);
    return inputs.length === 1
      ? { async: new Promise(resolve => { resolveFirst = resolve; }) }
      : { immediate: [{ original: 'vocabulary', translation: '词汇' }] };
  });
  f.config.autoProcess = false;
  await f.begin();
  const processing = f.api.processPendingContainers();
  await Promise.resolve();
  previous.isConnected = false;
  paragraphs[0] = current;
  const turn = { type: 'childList', target: f.doc.body, addedNodes: [current], removedNodes: [previous] };
  f.api.handlePageMutations([turn]);
  f.api.flushDiscovery();
  resolveFirst([{ original: 'vocabulary', translation: '词汇' }]);
  await processing;
  f.advance(1000);
  await f.api.processPendingContainers();
  assert.deepEqual(inputs, [previous.text]);
  assert.equal(f.replacements.length, 0);
  assert.equal(f.intersections[0].targets.has(current), false);
  await f.api.processPage();
  f.intersections[0].show(current);
  await f.api.processPendingContainers();
  assert.deepEqual(inputs, [previous.text, current.text]);
  assert.equal(f.replacements[0].el, current);
  current.text += ' More text.';
  f.change(current);
  f.advance(1000);
  await f.api.processPendingContainers();
  assert.equal(inputs.length, 2, 'edits to an existing element also require a click');
});
