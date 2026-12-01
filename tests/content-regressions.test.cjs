const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('js/content.js', 'utf8');

function section(start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first);
  assert.ok(first >= 0 && last > first, `Missing source section: ${start}`);
  return source.slice(first, last);
}

const matcher = section('  function targetWordPattern(', '  async function processSpecificWords(');

test('container discovery combines split and nested text into each owning paragraph', () => {
  const first = { contains: () => false }, second = { contains: () => false };
  const text = [
    { owner: first, data: 'Nested inline text in a paragraph.' },
    { owner: second, data: 'Short ' },
    { owner: second, data: 'text nodes ' },
    { owner: second, data: 'combine.' },
    { owner: { contains: () => false }, data: 'Too short' }
  ];
  const context = {
    walkPageContent(root, onText) { text.forEach(onText); },
    getMutationContainer: node => node.owner,
    minimumTextLength: () => 20
  };
  const discovery = section('  function findTextContainers(', '  function queryPageElements(');
  vm.runInNewContext(discovery + '\nthis.find = findTextContainers;', context);
  const found = Array.from(context.find({}));
  assert.deepEqual(found, [first, second]);
});

test('word matching escapes metacharacters and respects Unicode boundaries', () => {
  const context = {};
  vm.runInNewContext(matcher + '\nthis.match = (text, word) => targetWordPattern(word).test(text);', context);
  assert.equal(context.match('a cat sits', 'cat'), true);
  assert.equal(context.match('concatenate', 'cat'), false);
  assert.equal(context.match('écat', 'cat'), false);
  assert.equal(context.match('cat\u0301', 'cat'), false);
  assert.equal(context.match('use cc++ today', 'cc++'), true);
  assert.equal(context.match('这是中文词汇', '中文词'), true);
});

test('stacked replacement content treats translation text as plain text', () => {
  const context = {
    document: {
      createElement: () => ({ className: '', textContent: '' })
    }
  };
  const renderer = section('  function renderReplacementContent(', '  function applyReplacements(');
  vm.runInNewContext(renderer + '\nthis.render = renderReplacementContent;', context);
  const wrapper = {
    children: [],
    replaceChildren() { this.children = []; },
    appendChild(child) { this.children.push(child); }
  };
  context.render(wrapper, '<img src=x onerror=alert(1)>', '<svg onload=alert(1)>', 'translation-stacked');
  assert.deepEqual(wrapper.children.map(child => [child.className, child.textContent]), [
    ['vocabmeld-word', '<svg onload=alert(1)>'],
    ['vocabmeld-original', '<img src=x onerror=alert(1)>']
  ]);
});

test('tooltip placement stays within the viewport and moves above a lower-edge anchor', () => {
  const positioner = section('  function getTooltipPosition(', '  function showTooltip(');
  const context = {};
  vm.runInNewContext(positioner + '\nthis.position = getTooltipPosition;', context);
  const position = context.position(
    { left: 290, top: 170, bottom: 190 },
    { width: 180, height: 100 },
    320,
    200
  );
  assert.equal(position.left, 132);
  assert.equal(position.top, 62);
});

test('replacement skips partial words and applies repeated matches from right to left', () => {
  const node = { data: 'concatenate cat cat', getRootNode: () => ({}) };
  const inserted = [];
  const element = { getRootNode: () => ({}), setAttribute() {} };
  const context = {
    walkContainerText: (_, onText) => onText(node),
    withPageDomWrites: (_, fn) => fn(), trackSplit() {},
    document: {
      createRange() {
        let start, end;
        return {
          setStart(n, i) { start = i; },
          setEnd(n, i) { end = i; },
          deleteContents() { node.data = node.data.slice(0, start) + node.data.slice(end); },
          insertNode() { inserted.push(start); node.data = node.data.slice(0, start); }
        };
      }
    },
    createReplacementElement: () => ({})
  };
  const replacement = section('  function applyReplacements(', '  // The framework');
  vm.runInNewContext(matcher + replacement + '\nthis.apply = applyReplacements;', context);
  assert.equal(context.apply(element, [{ original: 'cat', translation: '猫' }], true), 2);
  assert.deepEqual(inserted, [16, 12]);
  assert.equal(node.data, 'concatenate ');
});

test('specific-word processing includes short and repeated identical containers', async () => {
  const calls = [];
  const first = { isConnected: true }, second = { isConnected: true };
  const nodes = [
    { parentElement: first, data: 'cat' }, { parentElement: first, data: 'cat' },
    { parentElement: second, data: 'cat' }, { parentElement: {}, data: 'caterpillar' }
  ];
  const context = {
    config: { enabled: true }, pageGeneration: 1, shouldProcessSite: () => true,
    document: { body: {} }, walkPageContent: (root, onText) => nodes.forEach(onText),
    getMutationContainer: node => node.parentElement, isCodeText: () => false, getTextContent: () => 'cat',
    translateSpecificWords: async () => [{ original: 'cat', translation: '猫' }],
    applyReplacements: (element, replacements, all) => { calls.push({ element, all }); return 1; }
  };
  const process = section('  async function processSpecificWords(', '  // ============ 页面处理 ============');
  vm.runInNewContext(matcher + process + '\nthis.process = processSpecificWords;', context);
  assert.equal(await context.process(['cat']), 2);
  assert.deepEqual(calls.map(call => call.element), [first, second]);
  assert.equal(calls.every(call => call.all), true);
});

test('memorized words use the learning language and selected words avoid duplicate requests', async () => {
  const processed = [];
  let added = true;
  const context = {
    config: { nativeLanguage: 'zh-CN' }, showToast() {}, console,
    translateSpecificWords: async words => [{
      original: words[0], translation: words[0] === 'apple' ? '苹果' : 'apple'
    }],
    addToMemorizeList: async word => { if (added) processed.push(word); return added; },
    processSpecificWords: async words => { processed.push(words[0]); }
  };
  const language = section('  function detectLanguage(', '  function isCodeText(');
  const selection = section('  async function translateAndAddToMemorize(', '  async function removeFromMemorizeList(');
  vm.runInNewContext(language + selection + '\nthis.add = translateAndAddToMemorize;', context);
  await context.add('apple');
  assert.deepEqual(processed, ['apple']);
  processed.length = 0;
  added = false;
  await context.add('apple');
  assert.deepEqual(processed, ['apple']);
  processed.length = 0;
  added = true;
  await context.add('苹果');
  assert.deepEqual(processed, ['apple', '苹果']);
});

test('memorized words can be removed regardless of letter case', async () => {
  const context = {
    config: { memorizeList: [{ word: 'Apple' }], enabled: false },
    chrome: { storage: { local: { set: (value, callback) => callback?.() } } },
    showToast() {}
  };
  const add = section('  async function addToMemorizeList(', '  // 翻译后添加到记忆列表');
  const remove = section('  async function removeFromMemorizeList(', '  // ============ DOM 处理 ============');
  vm.runInNewContext(add + remove + '\nthis.add = addToMemorizeList; this.remove = removeFromMemorizeList;', context);
  assert.equal(await context.add('apple'), false);
  await context.remove('apple');
  assert.equal(context.config.memorizeList.length, 0);
});
