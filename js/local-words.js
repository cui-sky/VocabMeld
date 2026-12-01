// Browser Translator supplies translations, not phonetics or CEFR ratings.
(() => {
  'use strict';
  if (globalThis.VocabMeldLocalWords) return;
  const functionWords = {
    en: 'a an the to of in on at as is are was were be been being am for from that this those these with and or but by so we it its he she they you your their his her our have has had do does did there here not will would can could should i my me us them also which what when how than then into about through',
    zh: '这些 那些 这个 那个 这里 那里 这样 那样 我们 你们 他们 她们 它们 大家 一个 一些 已经 以及 但是 还是 就是 可以 如果 因为 所以 而且 不是 没有 什么 怎么 然后 這些 這個 那個 這裡 那裡 我們 你們 他們 已經 還是 因為 沒有 什麼 怎麼 然後 的 了 和 是 也 在 就 与 并 你 我 他 吗 嗎 呢 很',
    ja: 'これ それ あれ この その あの から まで ます です する いる ある なる ので こと もの ため よう そして しかし',
    ko: '이 그 저 및 또는 에서 으로 하는 있는 없는 있습니다 그리고 하지만 것이 수 을 를 은 는 과 와',
    fr: 'le la les un une des de du ce cet cette ces il elle ils elles je tu nous vous est sont que qui et en sur pour par ou avec dans pas au aux se ses son',
    de: 'der die das des dem den ein eine einen ist sind war und oder mit für von zu im in als aus sich sie wir du es auf bei dass nicht',
    es: 'el la los las un una unos unas del de por para con que quien es son este esta estos estas y o en al como no se su sus'
  };
  const stop = new Map(Object.entries(functionWords).map(([lang, list]) => [lang, new Set(list.split(' '))]));
  const segmenters = new Map();
  const cache = new Map();
  let generation = 0;
  const base = language => (language || '').toLowerCase().split('-')[0];
  const latin = ['en', 'fr', 'de', 'es'];

  function direction(text, config, hint = '') {
    const native = base(config.nativeLanguage);
    const target = base(config.targetLanguage);
    const languages = [native, target];
    const locale = base(hint);
    let source;
    const eastAsianLetters = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)?.length || 0;
    const latinLetters = text.match(/\p{Script=Latin}/gu)?.length || 0;
    const eastAsianText = eastAsianLetters > 0 && eastAsianLetters * 4 >= latinLetters;
    if (eastAsianText && /\p{Script=Hangul}/u.test(text)) source = 'ko';
    else if (eastAsianText && /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) source = 'ja';
    else if (eastAsianText) {
      source = (locale === 'ja' && languages.includes('ja')) ||
        (!languages.includes('zh') && languages.includes('ja')) ? 'ja' : 'zh';
    } else {
      const choices = languages.filter(lang => latin.includes(lang));
      if (!choices.length || !latinLetters) return null;
      const words = text.toLowerCase().match(/\p{L}+/gu) || [];
      const score = lang => words.reduce((n, word) => n + Number(stop.get(lang).has(word)), 0);
      const [first, second] = choices;
      if (!second) source = first;
      else {
        const difference = score(first) - score(second);
        source = difference ? (difference > 0 ? first : second) : (choices.includes(locale) ? locale : first);
      }
    }
    if (native === target || !languages.includes(source)) return null;
    const fromNative = source === native;
    return {
      sourceLanguage: fromNative ? config.nativeLanguage : config.targetLanguage,
      targetLanguage: fromNative ? config.targetLanguage : config.nativeLanguage,
      fromNative
    };
  }

  function select(text, sourceLanguage, max, learned, short) {
    const language = base(sourceLanguage);
    if (!segmenters.has(language)) segmenters.set(language, new Intl.Segmenter(language, { granularity: 'word' }));
    const selected = [];
    const seen = new Set(learned);
    // Exclude addresses/URLs before segmenting, so their components aren't picked as words.
    const prose = text.replace(/(?:\b(?:https?:\/\/|www\.)\S+|\S+@\S+\.\S+)/giu, ' ');
    for (const token of segmenters.get(language).segment(prose)) {
      if (!token.isWordLike) continue;
      const word = token.segment;
      const key = word.toLowerCase();
      if (word.length > 64 || !/^\p{L}[\p{L}\p{M}'’\-]*$/u.test(word) || seen.has(key) || stop.get(language)?.has(key)) continue;
      if (latin.includes(language)) {
        if (!/\p{Script=Latin}/u.test(word) || word.length < (short ? 2 : 3)) continue;
      } else if (!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(word) || (!short && word.length < 2)) continue;
      seen.add(key);
      selected.push(word);
      if (selected.length >= max) break;
    }
    return selected;
  }

  async function translate(words, pair, maxCacheSize, refresh = false) {
    if (!words.length || !pair) return [];
    const current = generation;
    const limit = Math.max(1, Math.min(10000, Number(maxCacheSize) || 2000));
    const entries = new Map();
    const missing = [];
    const hits = new Set();
    const key = word => [pair.sourceLanguage, pair.targetLanguage, word].join('\u0000');
    for (const word of new Set(words)) {
      const id = key(word);
      if (!refresh && cache.has(id)) {
        const value = cache.get(id);
        cache.delete(id);
        cache.set(id, value);
        entries.set(word, value);
        hits.add(word);
      } else missing.push(word);
    }
    for (let i = 0; i < missing.length; i += 100) {
      const batch = missing.slice(i, i + 100);
      const reply = await chrome.runtime.sendMessage({
        action: 'browserTranslateWords', words: batch, sourceLanguage: pair.sourceLanguage, targetLanguage: pair.targetLanguage
      });
      if (current !== generation) throw new DOMException('Translation settings changed', 'AbortError');
      if (!reply?.success) throw new Error(reply?.error || '浏览器本地翻译暂时不可用，请打开扩展设置检查语言包。');
      if (!Array.isArray(reply.translations) || reply.translations.length !== batch.length) throw new Error('浏览器返回的译词不完整。');
      batch.forEach((word, index) => {
        const translation = reply.translations[index]?.trim();
        if (!translation) return;
        entries.set(word, translation);
        cache.set(key(word), translation);
        while (cache.size > limit) cache.delete(cache.keys().next().value);
      });
    }
    return [...entries].filter(([word, value]) => word.toLowerCase() !== value.toLowerCase())
      .map(([original, translation]) => ({
        original, translation, sourceLanguage: pair.sourceLanguage, phonetic: '', difficulty: '', fromCache: hits.has(original)
      }));
  }

  globalThis.VocabMeldLocalWords = Object.freeze({
    direction, select, translate,
    reset() { generation++; cache.clear(); }
  });
})();
