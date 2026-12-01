const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.resolve(__dirname, '../js', file), 'utf8');
const content = read('content.js');
const section = (a, b) => content.slice(content.indexOf(a), content.indexOf(b, content.indexOf(a)));
function fixture() {
  const messages = [];
  const context = {
    console, Intl, DOMException, document: { documentElement: { lang: 'en' } },
    config: { translationEngine: 'browser', nativeLanguage: 'zh-CN', targetLanguage: 'en',
      processMode: 'both', intensity: 'low', learnedWords: [{ original: 'lenses' }] },
    INTENSITY_CONFIG: { low: { maxPerParagraph: 4 } },
    updateStats() {}, chrome: { runtime: { async sendMessage(message) {
      messages.push(message);
      assert.equal(message.action, 'browserTranslateWords');
      return { success: true, translations: message.words.map(word => '译' + word) };
    } } }
  };
  vm.runInNewContext(read('local-words.js'), context);
  vm.runInNewContext(section('  let lastBrowserError', '  // ============ 特定单词处理') +
    section('  async function translateSpecificWords(', '  function updateWordOnPage(') +
    '\nthis.text = translateText; this.specific = translateSpecificWords;', context);
  return { context, local: context.VocabMeldLocalWords, messages };
}

test('offline vocabulary uses only the local bridge with bounded terms, intensity and a separate cache', async () => {
  const { context, messages } = fixture();
  const sample = 'The lenses reveal beautiful diffraction and coherent luminous patterns near https://private.example/secret.';
  const first = (await context.text(sample)).immediate;
  assert.deepEqual(Array.from(messages[0].words), ['reveal', 'beautiful', 'diffraction', 'coherent']);
  assert.deepEqual([messages[0].sourceLanguage, messages[0].targetLanguage], ['en', 'zh-CN']);
  assert.deepEqual(Object.keys(messages[0]).sort(), ['action', 'sourceLanguage', 'targetLanguage', 'words']);
  assert.ok(first.every(word => word.difficulty === '' && word.phonetic === '' && !word.fromCache));
  const again = (await context.text(sample)).immediate;
  assert.equal(messages.length, 1);
  assert.ok(again.every(word => word.fromCache));
  context.config.processMode = 'native-only';
  assert.equal((await context.text('What is a lens?', true)).immediate.length, 0);
  assert.equal(messages.length, 1);
  const chinese = (await context.text('我们学习光学透镜和偏振。', true)).immediate;
  assert.ok(chinese.length > 0);
  assert.deepEqual([messages[1].sourceLanguage, messages[1].targetLanguage], ['zh-CN', 'en']);
  assert.ok(!messages[1].words.includes('我们'));
});

test('mixed manually chosen languages route separately and local retranslation bypasses cached values', async () => {
  const { context, messages } = fixture();
  const words = await context.specific(['lens', '光学']);
  assert.deepEqual(Array.from(words, value => value.sourceLanguage), ['en', 'zh-CN']);
  assert.equal(messages.length, 2);
  await context.specific(['lens']);
  assert.equal(messages.length, 2);
  await context.specific(['lens'], 'en', true);
  assert.equal(messages.length, 3);
});

test('configured Latin languages use message language and function words to pick direction', () => {
  const { local } = fixture();
  const pair = { nativeLanguage: 'en', targetLanguage: 'fr' };
  assert.equal(local.direction('une belle expérience avec les élèves', pair, 'en').sourceLanguage, 'fr');
  assert.equal(local.direction('expérience', pair, 'fr').sourceLanguage, 'fr');
  assert.equal(local.direction('an interesting experiment', pair, 'fr').sourceLanguage, 'en');
  assert.equal(local.direction('这是一个中文例子', pair, 'fr'), null);
});

test('local engine failures are shown without a network fallback and invalidated requests cannot refill its cache', async () => {
  const { context, local, messages } = fixture();
  context.chrome.runtime.sendMessage = async message => {
    messages.push(message);
    return { success: false, error: '请先在设置中下载语言包。' };
  };
  await assert.rejects(context.text('brilliant lens', true), /下载语言包/);
  assert.deepEqual(messages.map(m => m.action), ['browserTranslateWords']);
  let finish;
  context.chrome.runtime.sendMessage = () => new Promise(resolve => { finish = resolve; });
  const pending = context.specific(['光学']);
  local.reset();
  finish({ success: true, translations: ['optics'] });
  await assert.rejects(pending, { name: 'AbortError' });
  context.chrome.runtime.sendMessage = async () => ({ success: true, translations: ['optical science'] });
  assert.equal((await context.specific(['光学']))[0].translation, 'optical science');
});

test('offline dictionary and speech paths cannot issue a cloud request', async () => {
  const { context, messages } = fixture();
  const spoken = [];
  const voices = [
    { name: 'remote', localService: false, lang: 'en-US' },
    { name: 'local', localService: true, lang: 'en-GB' }
  ];
  context.chrome.runtime.sendMessage = () => { throw Error('Unexpected network or online TTS action'); };
  context.config.ttsVoice = 'remote';
  context.SpeechSynthesisUtterance = class {};
  context.window = { speechSynthesis: { getVoices: () => voices, cancel() {}, speak(value) { spoken.push(value); } } };
  vm.runInNewContext(section('  function getSpeechSynthesisVoice(', '  // ============ 存储操作') +
    section('  async function fetchDictionaryData(', '  function updateTooltipDictionary(') +
    '\nthis.speak = speakWithFallback; this.dictionary = fetchDictionaryData;', context);
  assert.equal(await context.dictionary('光学'), null);
  assert.equal(await context.speak('lens', 'en-US'), true);
  assert.equal(spoken[0].voice.name, 'local');
  assert.equal(await context.speak('光学', 'zh-CN'), false);
  assert.equal(spoken.length, 1);
  assert.equal(messages.length, 0);
});
