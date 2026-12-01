// Shared by extension documents. Only prepare() may start a language-pack download.
(() => {
  'use strict';

  const sessions = new Map();
  const maxIdleSessions = 2;
  let lifetime = new AbortController();

  function problem(code, message, cause) {
    const error = new Error(message, { cause });
    error.name = code === 'ABORTED' ? 'AbortError' : 'BrowserTranslatorError';
    error.code = code;
    return error;
  }

  function normalizeLanguage(value) {
    try {
      if (typeof value !== 'string' || !value.trim()) throw new RangeError();
      const locale = new Intl.Locale(value.trim().replaceAll('_', '-'));
      if (locale.language === 'und') throw new RangeError();
      if (locale.language === 'zh') {
        const script = locale.maximize().script;
        if (script === 'Hans') return 'zh';
        if (script === 'Hant') return 'zh-Hant';
      }
      return locale.script ? locale.language + '-' + locale.script : locale.language;
    } catch (error) {
      throw problem('INVALID_LANGUAGE', '请选择有效的源语言和目标语言。', error);
    }
  }

  function isSupported() {
    return typeof globalThis.Translator?.availability === 'function' &&
      typeof globalThis.Translator?.create === 'function';
  }

  function asError(error, fallback) {
    if (error?.name === 'BrowserTranslatorError') return error;
    if (error?.name === 'AbortError') return problem('ABORTED', '已取消本机翻译。', error);
    if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') {
      return problem('NOT_ALLOWED', '浏览器未允许使用本机翻译，请打开扩展设置，点击准备语言包。', error);
    }
    if (error?.name === 'NotSupportedError') return problem('UNSUPPORTED_PAIR', '浏览器不支持这组翻译语言。', error);
    if (error?.name === 'QuotaExceededError') return problem('QUOTA', '本次翻译超过浏览器的资源限制，请稍后重试。', error);
    return problem('MODEL_FAILED', fallback + (error?.message ? '（' + error.message + '）' : ''), error);
  }

  function pairFor(source, target) {
    const sourceLanguage = normalizeLanguage(source);
    const targetLanguage = normalizeLanguage(target);
    if (sourceLanguage === targetLanguage) throw problem('SAME_LANGUAGE', '请选择两种不同的翻译语言。');
    return { sourceLanguage, targetLanguage };
  }

  function keyFor(pair) {
    return pair.sourceLanguage + ':' + pair.targetLanguage;
  }

  async function availability(source, target) {
    if (!isSupported()) return 'unavailable';
    let pair;
    try {
      pair = pairFor(source, target);
    } catch {
      return 'unavailable';
    }
    if (sessions.get(keyFor(pair))?.model) return 'available';
    try {
      return await globalThis.Translator.availability(pair);
    } catch (error) {
      throw asError(error, '未能检查本机翻译语言包。');
    }
  }

  function release(entry) {
    if (sessions.get(entry.key) === entry) sessions.delete(entry.key);
    if (entry.controller.signal.aborted) return;
    if (entry.model) entry.model.destroy();
    else entry.controller.abort();
    entry.listeners.clear();
  }

  function trimIdleSessions() {
    const idle = [...sessions.values()].filter(entry => entry.model && !entry.users);
    for (const entry of idle.slice(0, Math.max(0, idle.length - maxIdleSessions))) release(entry);
  }

  function startSession(pair) {
    const key = keyFor(pair);
    const entry = {
      key, controller: new AbortController(), listeners: new Set(), users: 0,
      progress: 0, model: null, tail: Promise.resolve()
    };
    // Keep create() on the click stack for model downloads that require a user gesture.
    const pending = globalThis.Translator.create({
      ...pair,
      signal: entry.controller.signal,
      monitor(monitor) {
        monitor.addEventListener('downloadprogress', event => {
          const fraction = event.total > 0 ? event.loaded / event.total : event.loaded;
          if (!Number.isFinite(fraction)) return;
          entry.progress = Math.max(0, Math.min(1, fraction));
          for (const notify of entry.listeners) notify(entry.progress);
        });
      }
    });
    sessions.set(key, entry);
    entry.ready = Promise.resolve(pending).then(model => {
      if (entry.controller.signal.aborted) {
        model.destroy();
        throw problem('ABORTED', '已取消本机翻译。');
      }
      entry.model = model;
      return model;
    }).catch(error => {
      if (sessions.get(key) === entry) sessions.delete(key);
      throw error;
    });
    return entry;
  }

  // Cancel one waiter without canceling another caller's shared model download.
  function waitFor(promise, signal) {
    return new Promise((resolve, reject) => {
      const abort = () => reject(problem('ABORTED', '已取消本机翻译。'));
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
      Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
  }

  async function useSession(source, target, options, text) {
    const signal = options.signal ? AbortSignal.any([lifetime.signal, options.signal]) : lifetime.signal;
    let entry;
    try {
      signal.throwIfAborted();
      if (!isSupported()) throw problem('API_UNAVAILABLE', '当前浏览器无法使用内置翻译，请使用支持此功能的桌面版 Chrome 或 Edge。');
      const pair = pairFor(source, target);
      const key = keyFor(pair);
      const preparing = text === undefined;
      if (!preparing && !sessions.has(key)) {
        const state = await waitFor(availability(source, target), signal);
        signal.throwIfAborted();
        if (!sessions.has(key) && state !== 'available') {
          if (state === 'unavailable') throw problem('UNSUPPORTED_PAIR', '浏览器不支持这组翻译语言。');
          throw problem('MODEL_NOT_READY', '请先到扩展设置中准备这组语言包。');
        }
      }
      entry = sessions.get(key) || startSession(pair);
      sessions.delete(key);
      sessions.set(key, entry);
      entry.users++;
      if (options.onProgress) {
        entry.listeners.add(options.onProgress);
        options.onProgress(entry.progress);
      }
      const model = await waitFor(entry.ready, signal);
      signal.throwIfAborted();
      if (preparing) {
        options.onProgress?.(1);
        return;
      }
      const work = entry.tail.then(() => {
        signal.throwIfAborted();
        return model.translate(text, { signal });
      });
      entry.tail = work.catch(() => {});
      const result = await waitFor(work, signal);
      if (typeof result !== 'string' || !result.trim()) throw problem('EMPTY_RESULT', '本机翻译返回了空结果。');
      return result.trim();
    } catch (error) {
      if (signal.aborted) throw problem('ABORTED', '已取消本机翻译。', error);
      if (entry?.model && error?.name === 'InvalidStateError' && sessions.get(entry.key) === entry) release(entry);
      throw asError(error, text === undefined ? '准备语言包失败，请检查网络和可用空间后重试。' : '本机翻译失败，请重试。');
    } finally {
      if (entry) {
        entry.listeners.delete(options.onProgress);
        entry.users--;
        if (!entry.model && entry.users === 0) release(entry);
        trimIdleSessions();
      }
    }
  }

  function prepare(source, target, options = {}) {
    return useSession(source, target, options);
  }

  async function translate(text, source, target, options = {}) {
    if (typeof text !== 'string' || !text.trim()) return '';
    return useSession(source, target, options, text);
  }

  function dispose() {
    lifetime.abort();
    lifetime = new AbortController();
    for (const entry of sessions.values()) release(entry);
  }

  globalThis.addEventListener?.('pagehide', dispose);
  globalThis.VocabMeldBrowserTranslator = Object.freeze({ isSupported, normalizeLanguage, availability, prepare, translate, dispose });
})();
