const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../js/content.js'), 'utf8');
const translation = source.slice(source.indexOf('  const STOP_WORDS'), source.indexOf('  // ============ 特定单词处理'));

test('a short chat word reaches the configured model with its punctuation and can be reused from cache', async () => {
  const requests = [];
  const context = {
    config: { apiEndpoint: 'test', nativeLanguage: 'zh-CN', targetLanguage: 'en', learnedWords: [] },
    wordCache: new Map(), DEFAULT_CACHE_MAX_SIZE: 10, INTENSITY_CONFIG: {},
    detectLanguage: () => 'en', isNativeLanguage: () => false, isDifficultyCompatible: () => true,
    updateStats() {}, saveWordCache() {}, console,
    chrome: { runtime: { sendMessage(message, reply) {
      requests.push(message.body.messages.at(-1).content);
      reply({ success: true, data: { choices: [{ message: { content: JSON.stringify([
        { original: 'lens', translation: '透镜', difficulty: 'B1' }
      ]) } }] } });
    } } }
  };
  vm.runInNewContext(translation + '\nthis.translate = translateText;', context);

  const article = await context.translate('lens?');
  assert.equal(article.async, null);
  assert.equal(requests.length, 0);
  const chat = await context.translate('lens?', true);
  const [fresh] = await chat.async;
  assert.equal(fresh.translation, '透镜');
  assert.equal(fresh.sourceLanguage, 'en');
  assert.equal(requests.length, 1);
  assert.match(requests[0], /## 文本：\nlens\?\n/);
  const repeat = await context.translate('lens?', true);
  assert.equal(repeat.async, null);
  assert.equal(repeat.immediate[0].translation, '透镜');
  assert.equal(repeat.immediate[0].sourceLanguage, 'en');
  assert.equal(requests.length, 1);
});
