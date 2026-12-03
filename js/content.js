/**
 * VocabMeld 内容脚本
 * 注入到网页中，处理词汇替换和用户交互
 */

// 由于 content script 不支持 ES modules，我们需要将所有代码整合

(async function() {
  'use strict';
  // Declarative loading and a manual reconnect can reach the same document.
  if (globalThis.vocabMeldContentReady) return globalThis.vocabMeldContentReady;

  // ============ 配置常量 ============
  const CEFR_LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];
  const INTENSITY_CONFIG = {
    low: { maxPerParagraph: 4 },
    medium: { maxPerParagraph: 8 },
    high: { maxPerParagraph: 14 }
  };
  const DEFAULT_CACHE_MAX_SIZE = 2000;

  // 内置主题配置（可被用户自定义覆盖）
  let BUILT_IN_THEMES = {
    default: {
      primary: '#6366f1',
      underline: 'rgba(99,102,241,0.6)',
      hoverBg: 'rgba(99,102,241,0.15)',
      tooltipWord: '#818cf8',
      underlineWidth: '1.5px',
      underlineStyle: 'solid',
      wordColor: '',  // 保持原样式
      originalColor: ''
    },
    ocean: {
      primary: '#0ea5e9',
      underline: 'rgba(14,165,233,0.7)',
      hoverBg: 'rgba(14,165,233,0.12)',
      tooltipWord: '#38bdf8',
      underlineWidth: '2px',
      underlineStyle: 'dashed',
      wordColor: '#0ea5e9',
      originalColor: '#64748b'
    },
    forest: {
      primary: '#10b981',
      underline: 'rgba(16,185,129,0.6)',
      hoverBg: 'rgba(16,185,129,0.1)',
      tooltipWord: '#34d399',
      underlineWidth: '1.5px',
      underlineStyle: 'dotted',
      wordColor: '#059669',
      originalColor: '#6b7280'
    },
    sunset: {
      primary: '#f59e0b',
      underline: 'rgba(245,158,11,0.7)',
      hoverBg: 'rgba(245,158,11,0.12)',
      tooltipWord: '#fbbf24',
      underlineWidth: '2px',
      underlineStyle: 'wavy',
      wordColor: '#d97706',
      originalColor: '#78716c'
    }
  };

  // ============ 状态管理 ============
  let config = null;
  let isProcessing = false;
  let wordCache = new Map();
  let tooltip = null;
  let selectionPopup = null;
  let intersectionObserver = null;
  let tooltipHideTimeout = null; // tooltip 延迟隐藏计时器
  let currentTooltipElement = null; // 当前显示 tooltip 的元素

  // ============ 工具函数 ============
  function isDifficultyCompatible(wordDifficulty, difficultySetting) {
    const levelToIndex = (level, fallbackIndex) => {
      const idx = CEFR_LEVELS.indexOf(level);
      return idx >= 0 ? idx : fallbackIndex;
    };
    const wordIdx = levelToIndex(wordDifficulty, CEFR_LEVELS.length - 1);
    if (!difficultySetting) {
      return true;
    }
    if (typeof difficultySetting === 'string') {
      const userIdx = levelToIndex(difficultySetting, 0);
      return wordIdx >= userIdx;
    }
    const minIdx = levelToIndex(difficultySetting.min || 'A1', 0);
    const maxIdx = levelToIndex(difficultySetting.max || 'C2', CEFR_LEVELS.length - 1);
    const start = Math.min(minIdx, maxIdx);
    const end = Math.max(minIdx, maxIdx);
    return wordIdx >= start && wordIdx <= end;
  }

  function normalizeDifficultyRange(storedRange, fallbackMin = 'B1') {
    const ensureLevel = (level, defaultLevel) => CEFR_LEVELS.includes(level) ? level : defaultLevel;
    const range = typeof storedRange === 'object' && storedRange !== null ? storedRange : {};
    const minLevel = ensureLevel(range.min, ensureLevel(fallbackMin, 'B1'));
    const maxLevel = ensureLevel(range.max, 'C2');
    const minIdx = CEFR_LEVELS.indexOf(minLevel);
    const maxIdx = CEFR_LEVELS.indexOf(maxLevel);
    if (maxIdx >= minIdx) {
      return { min: minLevel, max: maxLevel };
    }
    return { min: minLevel, max: minLevel };
  }

  function detectLanguage(text) {
    const chineseRegex = /[\u4e00-\u9fff]/g;
    const japaneseRegex = /[\u3040-\u309f\u30a0-\u30ff]/g;
    const koreanRegex = /[\uac00-\ud7af]/g;
    const latinRegex = /[a-zA-Z]/g;

    const chineseCount = (text.match(chineseRegex) || []).length;
    const japaneseCount = (text.match(japaneseRegex) || []).length;
    const koreanCount = (text.match(koreanRegex) || []).length;
    const latinCount = (text.match(latinRegex) || []).length;
    const total = chineseCount + japaneseCount + koreanCount + latinCount || 1;

    if (japaneseCount / total > 0.1) return 'ja';
    if (koreanCount / total > 0.1) return 'ko';
    if (chineseCount / total > 0.3) return 'zh'; // 返回通用中文标识
    return 'en';
  }

  // 判断检测到的语言是否与用户设置的母语匹配
  function isNativeLanguage(detectedLang, nativeLang) {
    // 中文简繁体视为同一语系
    if (detectedLang === 'zh' && (nativeLang === 'zh-CN' || nativeLang === 'zh-TW')) {
      return true;
    }
    return detectedLang === nativeLang;
  }

  function getMemorizeWord(original, translation, sourceLanguage) {
    const source = sourceLanguage || (config.translationEngine === 'browser'
      ? VocabMeldLocalWords.direction(original, config, document.documentElement.lang)?.sourceLanguage
      : detectLanguage(original));
    return isNativeLanguage(source, config.nativeLanguage)
      ? (translation || original)
      : original;
  }

  function isCodeText(text) {
    return /^(?:(?:const|let|var|import|export)\s+\S+.*(?:[=;]|from\s)|(?:function|class)\s+\w+.*[{(]|(?:if|for|while)\s*\(|console\.\w+\(|https?:\/\/\S+$|\/\/|\/\*)/.test(text.trim());
  }

  // ============ 发音能力 ============
  function getSpeechSynthesisVoice(preferredVoice, lang) {
    if (!window.speechSynthesis?.getVoices) return null;
    let voices = window.speechSynthesis.getVoices() || [];
    if (config?.translationEngine === 'browser') {
      const language = lang.split('-')[0];
      voices = voices.filter(voice => voice.localService && voice.lang.split('-')[0] === language);
    }
    if (voices.length === 0) return null;

    if (preferredVoice) {
      const exactMatch = voices.find(voice => voice.name === preferredVoice);
      if (exactMatch) return exactMatch;
    }

    const langPrefix = (lang || '').split('-')[0].toLowerCase();
    if (langPrefix) {
      const langMatch = voices.find(voice => (voice.lang || '').toLowerCase().startsWith(langPrefix));
      if (langMatch) return langMatch;
    }

    return voices[0] || null;
  }

  function speakWithWebSpeech(text, lang) {
    if (!text || !window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
      return false;
    }

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = lang || 'en-US';

    const configuredRate = Number(config?.ttsRate);
    utterance.rate = Number.isFinite(configuredRate) ? configuredRate : 1.0;

    const voice = getSpeechSynthesisVoice(config?.ttsVoice || '', utterance.lang);
    if (config?.translationEngine === 'browser' && !voice) return false;
    if (voice) {
      utterance.voice = voice;
    }

    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
    return true;
  }

  async function speakWithFallback(text, lang) {
    if (config?.translationEngine === 'browser') return speakWithWebSpeech(text, lang);
    const usedExtensionTts = await new Promise((resolve) => {
      if (!chrome?.runtime?.sendMessage) {
        resolve(false);
        return;
      }

      try {
        chrome.runtime.sendMessage({ action: 'speak', text, lang }, (response) => {
          if (chrome.runtime.lastError || !response?.success) {
            resolve(false);
            return;
          }
          resolve(true);
        });
      } catch (error) {
        resolve(false);
      }
    });

    if (usedExtensionTts) return true;
    return speakWithWebSpeech(text, lang);
  }

  // ============ 存储操作 ============
  async function loadConfig() {
    return new Promise((resolve) => {
      chrome.storage.sync.get(null, (syncResult) => {
        // 从 local 获取词汇列表（避免 sync 的 8KB 限制）
        chrome.storage.local.get(['learnedWords', 'memorizeList'], (localResult) => {
          const parsedTtsRate = parseFloat(syncResult.ttsRate);
          const normalizedDifficultyRange = normalizeDifficultyRange(
            syncResult.difficultyRange,
            syncResult.difficultyLevel || 'B1'
          );

          config = {
            translationEngine: syncResult.translationEngine === 'browser' ? 'browser' : 'api',
            apiEndpoint: syncResult.apiEndpoint || 'https://api.deepseek.com/chat/completions',
            apiKey: syncResult.apiKey || '',
            modelName: syncResult.modelName || 'deepseek-chat',
            nativeLanguage: syncResult.nativeLanguage || 'zh-CN',
            targetLanguage: syncResult.targetLanguage || 'en',
            difficultyLevel: normalizedDifficultyRange.min,
            difficultyRange: normalizedDifficultyRange,
            intensity: syncResult.intensity || 'medium',
            processMode: syncResult.processMode || 'both',
            autoProcess: syncResult.autoProcess ?? false,
            showPhonetic: syncResult.showPhonetic ?? true,
            dictionaryType: syncResult.dictionaryType || 'zh-en',
            showAddMemorize: syncResult.showAddMemorize ?? true,
            cacheMaxSize: syncResult.cacheMaxSize || DEFAULT_CACHE_MAX_SIZE,
            translationStyle: syncResult.translationStyle || 'translation-original',
            targetToNativeStyle: syncResult.targetToNativeStyle || 'inherit',
            ttsVoice: syncResult.ttsVoice || '',
            ttsRate: Number.isFinite(parsedTtsRate) ? parsedTtsRate : 1.0,
            theme: syncResult.theme || 'dark',
            enabled: syncResult.enabled ?? true,
            siteMode: syncResult.siteMode || 'all',
            excludedSites: syncResult.excludedSites || syncResult.blacklist || [],
            allowedSites: syncResult.allowedSites || [],
            learnedWords: localResult.learnedWords || [],
            memorizeList: localResult.memorizeList || [],
            colorTheme: syncResult.colorTheme || 'default',
            customTheme: syncResult.customTheme || null,
            customizedThemes: syncResult.customizedThemes || null
          };
          
          // 加载保存的自定义主题配置
          if (config.customizedThemes) {
            ['ocean', 'forest', 'sunset'].forEach(themeId => {
              if (config.customizedThemes[themeId]) {
                BUILT_IN_THEMES[themeId] = config.customizedThemes[themeId];
              }
            });
          }
          
          // 应用主题
          applyColorTheme(config.colorTheme, config.customTheme);
          
          resolve(config);
        });
      });
    });
  }

  // 页面和评论组件共用样式表，切换配色时只更新一次。
  const wordStyles = new CSSStyleSheet();
  const styledShadowRoots = new WeakSet();

  function ensureShadowWordStyles(element) {
    const root = element.getRootNode();
    if (!(root instanceof ShadowRoot) || styledShadowRoots.has(root)) return;
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, wordStyles];
    setupWordHover(root);
    styledShadowRoots.add(root);
  }

  // 应用颜色主题
  function applyColorTheme(themeId, customTheme) {
    const theme = themeId === 'custom' && customTheme ? customTheme : BUILT_IN_THEMES[themeId] || BUILT_IN_THEMES.default;
    
    // 创建或更新样式元素
    let styleEl = document.getElementById('vocabmeld-theme-style');
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'vocabmeld-theme-style';
      document.head.appendChild(styleEl);
    }
    
    // 计算渐变的第二个颜色（稍微偏紫/深一点）
    const gradientEnd = theme.primary.replace('#', '');
    const r = Math.max(0, parseInt(gradientEnd.substr(0, 2), 16) - 20);
    const g = Math.max(0, parseInt(gradientEnd.substr(2, 2), 16) - 30);
    const b = Math.min(255, parseInt(gradientEnd.substr(4, 2), 16) + 20);
    const secondColor = `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
    
    // 卡片背景色（自定义主题可以设置）
    const cardBgDark = theme.cardBg || '#1e293b';
    const cardBgLight = theme.cardBgLight || '#ffffff';
    const cardBorderDark = theme.cardBorder || '#334155';
    const cardBorderLight = theme.cardBorderLight || '#e2e8f0';
    
    // 下划线样式
    const underlineWidth = theme.underlineWidth || '2px';
    const underlineStyle = theme.underlineStyle || 'solid';
    
    // 暗色主题使用 tooltipWord（浅色版本），亮色主题使用 primary
    // 文本颜色（空值表示保持原样式）
    const wordColorStyle = theme.wordColor ? `color: ${theme.wordColor} !important;` : '';
    const originalColorStyle = theme.originalColor ? `color: ${theme.originalColor} !important;` : '';
    
    wordStyles.replaceSync(`
      .vocabmeld-translated {
        position: relative !important;
        display: inline !important;
        cursor: pointer !important;
        border-radius: 3px !important;
        font-family: inherit !important;
        line-height: inherit !important;
        vertical-align: baseline !important;
        text-decoration: none !important;
        border-bottom: 1.5px solid rgba(99, 102, 241, 0.6);
        margin-left: 0.15em !important;
        margin-right: 0.15em !important;
        pointer-events: auto !important;
      }

      .vocabmeld-translated .vocabmeld-word {
        display: inline !important;
        color: inherit !important;
        font-weight: inherit !important;
        font-size: inherit !important;
        pointer-events: auto !important;
        visibility: visible !important;
        opacity: 1 !important;
      }

      .vocabmeld-translated .vocabmeld-original {
        display: inline !important;
        color: inherit !important;
        font-size: inherit !important;
        margin-left: 2px !important;
        pointer-events: auto !important;
        visibility: visible !important;
        opacity: 1 !important;
      }

      .vocabmeld-translated-stacked {
        display: inline-flex !important;
        flex-direction: column !important;
        align-items: flex-start !important;
        vertical-align: middle !important;
        line-height: 1.2 !important;
      }

      .vocabmeld-translated-stacked .vocabmeld-word,
      .vocabmeld-translated-stacked .vocabmeld-original {
        display: block !important;
        margin-left: 0 !important;
      }

      .vocabmeld-translated-stacked .vocabmeld-original {
        font-size: 0.8em !important;
      }
      .vocabmeld-translated {
        border-bottom: ${underlineWidth} ${underlineStyle} ${theme.underline} !important;
        text-decoration: none !important;
      }
      .vocabmeld-translated:hover {
        background: ${theme.hoverBg} !important;
      }
      ${wordColorStyle ? `.vocabmeld-translated .vocabmeld-word { ${wordColorStyle} }` : ''}
      ${originalColorStyle ? `.vocabmeld-translated .vocabmeld-original { ${originalColorStyle} }` : ''}
    `);
    if (!document.adoptedStyleSheets.includes(wordStyles)) {
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, wordStyles];
    }
    styleEl.textContent = `
      .vocabmeld-tooltip .vocabmeld-tooltip-word {
        color: ${theme.tooltipWord} !important;
      }
      .vocabmeld-tooltip[data-theme="light"] .vocabmeld-tooltip-word {
        color: ${theme.primary} !important;
      }
      .vocabmeld-tooltip {
        background: ${cardBgDark} !important;
        border-color: ${cardBorderDark} !important;
      }
      .vocabmeld-tooltip[data-theme="light"] {
        background: ${cardBgLight} !important;
        border-color: ${cardBorderLight} !important;
      }
    `;
  }

  // 更新 UI 元素的主题
  function updateUITheme() {
    const theme = config?.theme || 'dark';
    if (tooltip) {
      tooltip.setAttribute('data-theme', theme);
    }
    if (selectionPopup) {
      selectionPopup.setAttribute('data-theme', theme);
    }
  }

  async function loadWordCache() {
    return new Promise((resolve) => {
      chrome.storage.local.get('vocabmeld_word_cache', (result) => {
        const cached = result.vocabmeld_word_cache;
        if (cached && Array.isArray(cached)) {
          cached.forEach(item => {
            wordCache.set(item.key, {
              translation: item.translation,
              phonetic: item.phonetic,
              difficulty: item.difficulty
            });
          });
        }
        resolve(wordCache);
      });
    });
  }

  async function saveWordCache() {
    const data = Array.from(wordCache, ([key, value]) => ({ key, ...value }));
    return new Promise((resolve, reject) => {
      chrome.storage.local.set({ vocabmeld_word_cache: data }, () => {
        if (chrome.runtime.lastError) {
          console.error('[VocabMeld] Failed to save cache:', chrome.runtime.lastError);
          reject(chrome.runtime.lastError);
        } else {
          resolve();
        }
      });
    });
  }

  async function updateStats(stats) {
    return new Promise((resolve) => {
      chrome.storage.sync.get(['totalWords', 'todayWords', 'lastResetDate', 'cacheHits', 'cacheMisses'], (current) => {
        const today = new Date().toISOString().split('T')[0];
        if (current.lastResetDate !== today) {
          current.todayWords = 0;
          current.lastResetDate = today;
        }
        const updated = {
          totalWords: (current.totalWords || 0) + (stats.newWords || 0),
          todayWords: (current.todayWords || 0) + (stats.newWords || 0),
          lastResetDate: today,
          cacheHits: (current.cacheHits || 0) + (stats.cacheHits || 0),
          cacheMisses: (current.cacheMisses || 0) + (stats.cacheMisses || 0)
        };
        chrome.storage.sync.set(updated, () => resolve(updated));
      });
    });
  }

  async function addToWhitelist(original, translation, difficulty) {
    const whitelist = config.learnedWords || [];
    const exists = whitelist.some(w => w.original === original || w.word === translation);
    if (!exists) {
      whitelist.push({ 
        original, 
        word: translation, 
        addedAt: Date.now(),
        difficulty: difficulty || (config.translationEngine === 'browser' ? '' : 'B1')
      });
      config.learnedWords = whitelist;
      await new Promise(resolve => chrome.storage.local.set({ learnedWords: whitelist }, resolve));
    }
  }

  const pendingMemorizeWords = new Set();

  function savedMemorizeTranslation(word, reverse = false) {
    const key = word.toLowerCase();
    const entry = (config.memorizeList || []).find(item => typeof item.translation === 'string' && item.translation &&
      item.nativeLanguage === config.nativeLanguage && item.learningLanguage === config.targetLanguage &&
      (item.word.toLowerCase() === key || (reverse && item.translation.toLowerCase() === key)));
    if (!entry) return null;
    const fromLearningWord = entry.word.toLowerCase() === key;
    return {
      original: word, translation: fromLearningWord ? entry.translation : entry.word,
      sourceLanguage: fromLearningWord ? entry.sourceLanguage : config.nativeLanguage,
      phonetic: entry.phonetic, difficulty: entry.difficulty
    };
  }

  async function translateAndAddToMemorize(word, knownTranslation = null, languageHint = '') {
    const original = word?.trim();
    if (!original) return;
    const key = original.toLowerCase();
    if (pendingMemorizeWords.has(key)) return;
    pendingMemorizeWords.add(key);
    const { translationEngine, nativeLanguage, targetLanguage } = config;
    try {
      let result = knownTranslation || savedMemorizeTranslation(original, true);
      let translationError;
      if (!result) {
        showToast(`正在翻译 “${original}”`);
        try {
          [result] = await translateSpecificWords([original], languageHint);
        } catch (error) {
          translationError = error;
        }
      }
      if (translationEngine !== config.translationEngine || nativeLanguage !== config.nativeLanguage ||
          targetLanguage !== config.targetLanguage) result = null;
      const translation = result?.translation?.trim();
      const entry = { word: getMemorizeWord(original, translation, result?.sourceLanguage) };
      if (translation) {
        const reversed = entry.word !== original;
        Object.assign(entry, {
          translation: reversed ? original : translation,
          sourceLanguage: reversed ? targetLanguage : (result.sourceLanguage || pageSourceLanguage(original, languageHint)),
          nativeLanguage, learningLanguage: targetLanguage,
          phonetic: result.phonetic || '', difficulty: result.difficulty || ''
        });
      }
      const response = await chrome.runtime.sendMessage({ action: 'saveMemorizeWord', entry, original });
      if (!response?.success) throw new Error(response?.error || '无法保存记忆词');
      if (!translation) {
        showToast(`已保存 “${original}”，${translationError?.message || '暂未取得译文，可重新添加重试'}`);
        return;
      }
      showToast(`已加入需记忆：${entry.word} · ${entry.translation}`);
      if (!knownTranslation) await processSpecificWords([original], [result]);
    } catch (error) {
      console.error('[VocabMeld] Failed to save or show memorized word:', error);
      showToast(error.message);
    } finally {
      pendingMemorizeWords.delete(key);
    }
  }

  async function removeFromMemorizeList(word) {
    const response = await chrome.runtime.sendMessage({ action: 'removeMemorizeWord', word });
    if (!response?.success) throw new Error(response?.error || '无法移除记忆词');
    showToast(`“${word}” 已从记忆列表移除`);
  }

  // ============ DOM 处理 ============
  // These selectors identify editable controls, code and our own UI at any depth.
  // In particular, offsetParent is null for many visible shadow/positioned elements.
  const EXCLUDED_TEXT = [
    'script', 'style', 'noscript', 'iframe', 'template', 'pre', 'code', 'kbd',
    'svg', 'math', 'rich-textarea', 'textarea', 'input', 'select', 'button', '[role="button"]',
    '[role="textbox"]', '[contenteditable]:not([contenteditable="false"])',
    '[hidden]', '[inert]', '[aria-hidden="true"]', '[data-vocabmeld-ui]',
    '.cdk-visually-hidden', '.hljs', '.code', '.syntax', '.katex', 'mjx-container', '.monaco-editor', '.cm-editor',
    '.vocabmeld-translated', '.vocabmeld-tooltip', '.vocabmeld-selection-popup', '.vocabmeld-toast'
  ].join(',');
  const TEXT_BLOCK = 'p,div,article,section,li,td,th,h1,h2,h3,h4,h5,h6,blockquote,figcaption,dt,dd,#contents,.reply-content,.query-text-line,user-query-content';
  const MESSAGE_CONTENT = [
    '[data-message-author-role]', '[data-testid="user-message"]', '[data-is-streaming]',
    'message-content', 'user-query', 'user-query-content', '.query-text-line',
    '.markdown-main-panel', '.conversation-item', '.ds-markdown', '.font-claude-response',
    '[data-message-id]', '.chat-message', '.message-content', 'model-response',
    '[role="log"]', '.ds-message', 'bili-rich-text', '.reply-content', '.sub-reply-content',
    '.root-reply .reply-text', '.reply-item .reply-text'
  ].join(',');

  function isExcludedTextTree(node) {
    let element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement || node.getRootNode().host;
    while (element) {
      if (element.closest(EXCLUDED_TEXT)) return true;
      element = element.getRootNode().host;
    }
    return false;
  }

  function minimumTextLength(element) {
    while (element) {
      if (element.closest(MESSAGE_CONTENT)) return 2;
      element = element.getRootNode().host;
    }
    return 20;
  }

  // Inline Markdown, links and emphasis belong to the surrounding block. At a
  // shadow boundary there may only be inline elements, without a block at all.
  function getMutationContainer(node) {
    const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    if (!element) return node.getRootNode().host || null;
    if (element === document.body || element === document.documentElement) return null;
    return element.closest(TEXT_BLOCK) || element;
  }

  function walkPageContent(root, onText, onShadowRoot, onPendingHost) {
    if (isExcludedTextTree(root)) return;
    function walkTree(treeRoot) {
      function visitHost(element) {
        if (element.shadowRoot) {
          onShadowRoot?.(element.shadowRoot);
          walkTree(element.shadowRoot);
        } else if (element.localName.startsWith('bili-')) {
          onPendingHost?.(element);
        }
      }
      if (treeRoot.nodeType === Node.ELEMENT_NODE) visitHost(treeRoot);
      const walker = document.createTreeWalker(treeRoot, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (node.nodeType === Node.ELEMENT_NODE && node.matches(EXCLUDED_TEXT)) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        }
      });
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.nodeType === Node.ELEMENT_NODE) visitHost(node);
        else if (node.data.trim()) onText(node);
      }
    }
    walkTree(root);
  }

  function findTextContainers(root, onShadowRoot, onPendingHost) {
    const lengths = new Map();
    walkPageContent(root, node => {
      const container = getMutationContainer(node);
      if (container) lengths.set(container, (lengths.get(container) || 0) + node.data.length);
    }, onShadowRoot, onPendingHost);
    const containers = [];
    for (const [element, length] of lengths) {
      const belongsToChangedAncestor = element !== root && element.contains(root);
      if (belongsToChangedAncestor || length >= 20 || length >= minimumTextLength(element)) containers.push(element);
    }
    return containers;
  }

  // Manual actions (restore, retranslate) must also reach previously translated
  // words inside otherwise hidden or no longer eligible components.
  function queryPageElements(selector) {
    const result = [];
    function visit(root) {
      for (const el of root.querySelectorAll(selector)) result.push(el);
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) visit(el.shadowRoot);
      }
    }
    visit(document);
    return result;
  }

  function hasTextLayout(element) {
    if (!element.checkVisibility || element.checkVisibility({ visibilityProperty: true })) return true;
    // display:contents has no box of its own, but its children can be visible.
    return getComputedStyle(element).display === 'contents';
  }

  function walkContainerText(element, onText, onOriginal = null) {
    if (isExcludedTextTree(element) || !hasTextLayout(element)) return;
    // Text can also sit directly in a shadow root, without a containing tag.
    // Its host supplies the layout box observed by IntersectionObserver.
    if (element.shadowRoot) {
      for (const child of element.shadowRoot.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) onText(child);
        else if (child.classList?.contains('vocabmeld-translated')) onOriginal?.(child.dataset.original || '');
      }
    }
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
        if (node.classList.contains('vocabmeld-translated')) {
          onOriginal?.(node.dataset.original || '');
          return NodeFilter.FILTER_REJECT;
        }
        if (node.matches(EXCLUDED_TEXT) || node.matches(TEXT_BLOCK) || !hasTextLayout(node)) return NodeFilter.FILTER_REJECT;
        if (node.tagName === 'BR') onOriginal?.(' ');
        return NodeFilter.FILTER_SKIP;
      }
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) onText(node);
  }

  function getTextContent(element) {
    const parts = [];
    walkContainerText(element, node => parts.push(node.data), original => parts.push(original));
    return parts.join('').replace(/\s+/g, ' ').trim();
  }

  // ============ 文本替换 ============
  function refreshReplacementDisplay(wrapper) {
    const { original, translation, sourceLanguage } = wrapper.dataset;
    const override = config.targetToNativeStyle;
    let style = config.translationStyle || 'translation-original';
    if (override && override !== 'inherit' && config.targetLanguage !== config.nativeLanguage) {
      // Labels surviving an extension reload may predate source-language metadata.
      const source = sourceLanguage || pageSourceLanguage(original, wrapper.closest('[lang]')?.lang);
      if (isNativeLanguage(source, config.targetLanguage)) style = override;
    }
    wrapper.classList.toggle('vocabmeld-translated-stacked', style === 'translation-stacked');
    if (style === 'original-only') wrapper.tabIndex = 0;
    else wrapper.removeAttribute('tabindex');
    renderReplacementContent(wrapper, original, translation, style);
  }

  function createReplacementElement(original, translation, phonetic, difficulty, sourceLanguage) {
    const wrapper = document.createElement('span');
    wrapper.className = 'vocabmeld-translated';
    wrapper.setAttribute('data-original', original);
    wrapper.setAttribute('data-translation', translation);
    wrapper.setAttribute('data-phonetic', phonetic || '');
    wrapper.setAttribute('data-difficulty', difficulty || (config.translationEngine === 'browser' ? '' : 'B1'));
    if (sourceLanguage) wrapper.dataset.sourceLanguage = sourceLanguage;
    
    // 根据配置的样式生成不同的HTML
    refreshReplacementDisplay(wrapper);
    return wrapper;
  }

  function renderReplacementContent(wrapper, original, translation, style) {
    wrapper.replaceChildren();
    const appendText = (className, text) => {
      const span = document.createElement('span');
      span.className = className;
      span.textContent = text;
      wrapper.appendChild(span);
    };

    switch (style) {
      case 'original-only':
        wrapper.appendChild(document.createTextNode(original));
        break;
      case 'translation-only':
        appendText('vocabmeld-word', translation);
        break;
      case 'original-translation':
        appendText('vocabmeld-original', original);
        appendText('vocabmeld-word', `(${translation})`);
        break;
      case 'translation-stacked':
        appendText('vocabmeld-word', translation);
        appendText('vocabmeld-original', original);
        break;
      default:
        appendText('vocabmeld-word', translation);
        appendText('vocabmeld-original', `(${original})`);
    }
  }

  function applyReplacements(element, replacements, allOccurrences = false) {
    if (!element || !replacements?.length) return 0;

    // Collect once. Replacing right to left preserves offsets in the original
    // text node, even if another match splits the node.
    const textNodes = [];
    walkContainerText(element, node => { if (node.data.trim()) textNodes.push(node); });
    const byNode = new Map();
    const sorted = [...replacements].sort((a, b) => (b.position || 0) - (a.position || 0));
    for (const replacement of sorted) {
      if (!replacement.original) continue;
      const pattern = targetWordPattern(replacement.original, 'giu');
      let found = false;
      for (const node of textNodes) {
        for (const match of node.data.matchAll(pattern)) {
          const start = match.index + (match[1]?.length || 0);
          const end = start + replacement.original.length;
          const matches = byNode.get(node) || [];
          if (matches.some(other => other.start < end && start < other.end)) continue;
          matches.push({ start, end, replacement });
          byNode.set(node, matches);
          found = true;
          if (!allOccurrences) break;
        }
        if (found && !allOccurrences) break;
      }
    }
    if (!byNode.size) return 0;
    let count = 0;
    for (const [node, matches] of byNode) {
      withPageDomWrites(node, () => {
        if (node.getRootNode().host) ensureShadowWordStyles(node);
        for (const { start, end, replacement } of matches.sort((a, b) => b.start - a.start)) {
          const original = node.data.slice(start, end);
          const wrapper = createReplacementElement(original, replacement.translation, replacement.phonetic, replacement.difficulty, replacement.sourceLanguage);
          const before = node.data;
          const range = document.createRange();
          range.setStart(node, start);
          range.setEnd(node, end);
          range.deleteContents();
          range.insertNode(wrapper);
          trackSplit(node, wrapper, before);
          count++;
        }
      });
    }
    if (count) element.setAttribute('data-vocabmeld-processed', 'true');
    return count;
  }

  // The framework may retain the original Text node after a Range split. If
  // Gemini writes a new answer to that node, remove our old suffix and labels.
  const splitTextGroups = new WeakMap();

  function trackSplit(node, wrapper, source) {
    const group = splitTextGroups.get(node) || { anchor: node, parent: node.parentNode, pieces: new Set(), source };
    splitTextGroups.set(node, group);
    for (const piece of [wrapper, wrapper.nextSibling]) {
      group.pieces.add(piece);
      splitTextGroups.set(piece, group);
    }
    group.prefix = group.anchor.data;
  }

  function forgetPiece(group, piece) {
    group.pieces.delete(piece);
    splitTextGroups.delete(piece);
  }

  function repairRewrittenText(record) {
    const nodes = record.type === 'characterData' ? [record.target] : record.removedNodes;
    for (const node of nodes) {
      const group = splitTextGroups.get(node);
      if (!group) continue;
      if (node !== group.anchor) {
        if (node.parentNode !== group.parent) forgetPiece(group, node);
        continue;
      }
      if (record.type === 'childList' && node.parentNode === group.parent) continue;
      splitTextGroups.delete(node);
      withPageDomWrites(group.parent, () => {
        // A data assignment and appendData produce the same mutation record.
        // Recognize a complete rewrite first. A short token appended after our
        // retained prefix belongs at the end of a streaming message. For an
        // ambiguous prefix edit, preserve the site's supplied value verbatim.
        const value = node.data;
        if (record.type === 'characterData' && value.startsWith(group.prefix) &&
            !value.startsWith(group.source) && !group.source.startsWith(value)) {
          const token = value.slice(group.prefix.length);
          const owner = group.parent.nodeType === Node.ELEMENT_NODE ? group.parent : group.parent.host;
          if (/^[\s，。！？、]/u.test(token) && owner && minimumTextLength(owner) === 2) {
            node.data = group.source + token;
          }
        }
        for (const piece of group.pieces) {
          if (piece.parentNode === group.parent) piece.remove();
          forgetPiece(group, piece);
        }
      });
    }
  }

  function restoreOriginal(element) {
    if (!element.classList?.contains('vocabmeld-translated') || !element.parentNode) return;
    withPageDomWrites(element, () => {
      if (!element.parentNode) return;
      const text = document.createTextNode(element.getAttribute('data-original'));
      const group = splitTextGroups.get(element);
      element.replaceWith(text);
      if (!group) return;
      forgetPiece(group, element);
      group.pieces.add(text);
      splitTextGroups.set(text, group);

      // Restore adjacent fragments to the original Text object, preserving the
      // host's reference when a word is learned or the extension is disabled.
      const previous = text.previousSibling;
      const left = previous?.nodeType === Node.TEXT_NODE && splitTextGroups.get(previous) === group ? previous : text;
      while (left.nextSibling?.nodeType === Node.TEXT_NODE && splitTextGroups.get(left.nextSibling) === group) {
        const right = left.nextSibling;
        left.appendData(right.data);
        right.remove();
        forgetPiece(group, right);
      }
      group.prefix = group.anchor.data;
      if (!group.pieces.size) splitTextGroups.delete(group.anchor);
    });
  }

  // 恢复页面上所有相同单词的原文
  function restoreAllSameWord(originalWord) {
    queryPageElements('.vocabmeld-translated').forEach(el => {
      if (el.getAttribute('data-original')?.toLowerCase() === originalWord.toLowerCase()) {
        restoreOriginal(el);
      }
    });
  }

  function restoreAll() {
    queryPageElements('.vocabmeld-translated').forEach(restoreOriginal);
    stopPageProcessing();
    const marks = ['data-vocabmeld-processed', 'data-vocabmeld-observing', 'data-vocabmeld-loading', 'data-vocabmeld-processing'];
    for (const el of queryPageElements(marks.map(mark => '[' + mark + ']').join(','))) {
      for (const mark of marks) el.removeAttribute(mark);
    }
  }

  // ============ API 调用 ============
  const STOP_WORDS = new Set(['the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could', 'should', 'may', 'might', 'must', 'shall', 'can', 'need', 'dare', 'ought', 'used', 'to', 'of', 'in', 'for', 'on', 'with', 'at', 'by', 'from', 'as', 'into', 'through', 'during', 'before', 'after', 'above', 'below', 'between', 'under', 'again', 'further', 'then', 'once', 'here', 'there', 'when', 'where', 'why', 'how', 'all', 'each', 'few', 'more', 'most', 'other', 'some', 'such', 'no', 'nor', 'not', 'only', 'own', 'same', 'so', 'than', 'too', 'very', 'just', 'and', 'but', 'if', 'or', 'because', 'until', 'while', 'this', 'that', 'these', 'those', 'what', 'which', 'who', 'whom', 'i', 'you', 'he', 'she', 'it', 'we', 'they', 'me', 'him', 'her', 'us', 'them', 'my', 'your', 'his', 'its', 'our', 'their']);

  function pageSourceLanguage(text, languageHint = '') {
    const detected = detectLanguage(text);
    if (detected !== 'en' || ![config.targetLanguage, config.nativeLanguage].some(lang => ['fr', 'de', 'es'].includes(lang))) {
      return detected;
    }
    // Distinguish Latin-script learning languages when the script alone is ambiguous.
    const hint = (languageHint || '').toLowerCase().split('-')[0];
    if (['en', 'fr', 'de', 'es'].includes(hint) && ![config.targetLanguage, config.nativeLanguage].includes(hint)) return hint;
    return VocabMeldLocalWords.direction(text, config, hint)?.sourceLanguage || detected;
  }

  let lastBrowserError = '';
  let lastBrowserErrorAt = 0;
  function reportBrowserTranslationError(error) {
    if (error.name === 'AbortError' || config.translationEngine !== 'browser') return;
    const message = error.message || '请在扩展设置里检查本地翻译语言包。';
    lastBrowserError = message;
    if (Date.now() - lastBrowserErrorAt >= 30000) {
      lastBrowserErrorAt = Date.now();
      showToast(message);
    }
  }

  async function translateText(text, includeShortWords = false, languageHint = '') {
    if (config.translationEngine === 'browser') {
      const pair = VocabMeldLocalWords.direction(text, config, languageHint);
      if (!pair || (config.processMode === 'native-only' && !pair.fromNative) ||
          (config.processMode === 'target-only' && pair.fromNative)) return { immediate: [], async: null };
      const learned = (config.learnedWords || []).map(item => item.original?.toLowerCase());
      const limit = INTENSITY_CONFIG[config.intensity]?.maxPerParagraph || 8;
      const words = VocabMeldLocalWords.select(text, pair.sourceLanguage, limit, learned, includeShortWords);
      const immediate = await VocabMeldLocalWords.translate(words, pair, config.cacheMaxSize);
      if (immediate.length) {
        const hits = immediate.filter(item => item.fromCache).length;
        updateStats({ newWords: immediate.length - hits, cacheHits: hits, cacheMisses: immediate.length - hits });
      }
      return { immediate, async: null };
    }
    if (!config.apiEndpoint) {
      throw new Error('API 未配置');
    }

    const detectedLang = pageSourceLanguage(text, languageHint);
    const isNative = isNativeLanguage(detectedLang, config.nativeLanguage);
    
    // 根据处理模式检查是否需要处理该文本
    // native-only: 只处理母语网页（将母语翻译为目标语言）
    // target-only: 只处理目标语言网页（将目标语言翻译为母语）
    // both: 两者均处理
    if (config.processMode === 'native-only' && !isNative) {
      return { immediate: [], async: null };
    }
    if (config.processMode === 'target-only' && isNative) {
      return { immediate: [], async: null };
    }
    
    const sourceLang = isNative ? config.nativeLanguage : detectedLang;
    const targetLang = isNative ? config.targetLanguage : config.nativeLanguage;
    const maxReplacements = INTENSITY_CONFIG[config.intensity]?.maxPerParagraph || 8;

    const minimumWordLength = includeShortWords ? 2 : 5;
    const words = (text.match(/\b[a-zA-Z]+\b/g) || []).filter(word =>
      word.length >= minimumWordLength && (includeShortWords || !STOP_WORDS.has(word.toLowerCase()))
    );
    
    const lowerText = text.toLowerCase();
    const cached = [];
    let needsTranslation = false;
    for (const word of new Set(words.map(w => w.toLowerCase()))) {
      const hit = wordCache.get(`${word}:${sourceLang}:${targetLang}`);
      if (hit) cached.push({ word, ...hit });
      else needsTranslation = true;
    }

    // 汉字不靠空格分词，直接查已缓存的词，不展开整段文本的所有二至四字组合。
    const hanRuns = text.match(/[\p{Script=Han}]+/gu) || [];
    if (hanRuns.length) {
      const suffix = `:${sourceLang}:${targetLang}`;
      const matches = new Set();
      for (const [key, value] of wordCache) {
        if (!key.endsWith(suffix)) continue;
        const word = key.slice(0, -suffix.length);
        if (word.length >= 2 && /\p{Script=Han}/u.test(word) && lowerText.includes(word)) {
          cached.push({ word, ...value });
          matches.add(word);
        }
      }
      needsTranslation ||= hanRuns.some(run => run.length >= 2 && !matches.has(run));
    }
    // 日文假名、韩文等也可以直接交给模型。
    needsTranslation ||= /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text);

    // 获取已学会单词列表
    const learnedWordsSet = new Set((config.learnedWords || []).map(w => w.original.toLowerCase()));
    
    // 过滤缓存结果（按难度，排除已学会单词）
    const filteredCached = cached
      .filter(c => 
        isDifficultyCompatible(c.difficulty || 'B1', config.difficultyRange) &&
        !learnedWordsSet.has(c.word.toLowerCase())
      )
      .map(c => {
        const idx = text.toLowerCase().indexOf(c.word.toLowerCase());
        return { 
          original: c.word, 
          sourceLanguage: sourceLang,
          translation: c.translation, 
          phonetic: c.phonetic, 
          difficulty: c.difficulty, 
          position: idx >= 0 ? idx : 0, 
          fromCache: true 
        };
      });

    // 立即返回缓存结果（立即显示）
    const immediateResults = filteredCached.slice(0, maxReplacements);
    
    // 更新统计
    if (immediateResults.length > 0) {
      updateStats({ cacheHits: immediateResults.length, cacheMisses: 0 });
    }

    if (!needsTranslation) {
      return { immediate: immediateResults, async: null };
    }

    // 保留短回复、标点及所在段落，让模型按上下文选词。
    const filteredText = text;
    const cacheSatisfied = immediateResults.length >= maxReplacements;

    // 计算还需要翻译的词汇数量
    const remainingSlots = maxReplacements - immediateResults.length;
    
    // 如果缓存已满足配置，异步替换最多1个词；否则按剩余槽位计算
    const maxAsyncReplacements = cacheSatisfied ? 1 : remainingSlots;
    
    // 如果不需要异步替换，直接返回
    if (maxAsyncReplacements <= 0) {
      return { immediate: immediateResults, async: null };
    }
    
    // 动态计算AI应该返回的词汇数量（通常是配置值的1.5-2倍，让AI有选择空间）
    // 但如果缓存已满足或文本极少，限制AI返回数量
    const aiTargetCount = cacheSatisfied 
      ? 1 
      : Math.max(maxAsyncReplacements, Math.ceil(maxReplacements * 1.5));

    // 异步调用 API，处理未缓存的词汇（不阻塞立即返回）
    const asyncPromise = (async () => {
      try {
        const difficultyRangeLabel = config?.difficultyRange
          ? (config.difficultyRange.min === config.difficultyRange.max
            ? config.difficultyRange.min
            : `${config.difficultyRange.min}-${config.difficultyRange.max}`)
          : (config?.difficultyLevel || 'B1');
        const prompt = `你是一个语言学习助手。请分析以下文本，选择适合学习的词汇进行翻译。

## 规则：
1. 选择约 ${aiTargetCount} 个词汇（实际返回数量可以根据文本内容灵活调整，但不要超过 ${maxReplacements * 2} 个）
2. 仅选择 ${difficultyRangeLabel} 难度范围（CEFR）的词汇，跳过更简单或更困难的内容
3. 优先选择：有学习价值且贴合上下文的词汇
4. 翻译方向：从 ${sourceLang} 翻译到 ${targetLang}
5. 翻译倾向：结合上下文只翻译成最合适的词汇，而不是多个含义
6. 不要翻译专有名词、缩写、数字、代码等内容，也不要重复翻译已经是${targetLang}的内容。

## CEFR等级从简单到复杂依次为：A1-C2

## 输出格式：
返回 JSON 数组，每个元素包含：
- original: 原词
- translation: 翻译结果
- phonetic: 学习语言(${config.targetLanguage})的音标/发音
- difficulty: CEFR 难度等级 (A1/A2/B1/B2/C1/C2)，请谨慎评估

## 文本：
${filteredText}

## 输出：
只返回 JSON 数组，不要其他内容。`;

        const apiResponse = await new Promise((resolve, reject) => {
          chrome.runtime.sendMessage({
            action: 'apiRequest',
            _debugText: filteredText.slice(0, 80),  // 用于日志的原始文本
            body: {
              messages: [
                { role: 'system', content: '你是一个专业的语言学习助手。始终返回有效的 JSON 格式。' },
                { role: 'user', content: prompt }
              ],
              temperature: 0.3,
              max_tokens: 8192
            }
          }, response => {
            if (chrome.runtime.lastError) {
              reject(new Error(chrome.runtime.lastError.message));
            } else if (!response?.success) {
              reject(new Error(response?.error || 'API request failed'));
            } else {
              resolve(response.data);
            }
          });
        });

        const data = apiResponse;
        const content = data.choices?.[0]?.message?.content || '[]';
        
        let allResults = [];
        try {
          allResults = JSON.parse(content);
          if (!Array.isArray(allResults)) {
            const jsonMatch = content.match(/\[[\s\S]*\]/);
            if (jsonMatch) allResults = JSON.parse(jsonMatch[0]);
          }
        } catch (e) {
          const jsonMatch = content.match(/\[[\s\S]*\]/);
          if (jsonMatch) allResults = JSON.parse(jsonMatch[0]);
        }

        // 先缓存所有词汇（包括所有难度级别），供不同难度设置的用户使用
        allResults = Array.isArray(allResults) ? allResults.filter(item =>
          typeof item?.original === 'string' && item.original.trim() &&
          typeof item.translation === 'string' && item.translation.trim() &&
          lowerText.includes(item.original.toLowerCase())
        ) : [];
        let cacheChanged = false;
        for (const item of allResults) {
          // 对于中文，不存储1个字的内容（即只存储2个字及以上的词汇）
          const isChinese = /[\u4e00-\u9fff]/.test(item.original);
          if (isChinese && item.original.length < 2) {
            continue; // 跳过1个字的中文词汇（只存储2个字及以上的）
          }
          const isEnglish = /^[a-zA-Z]+$/.test(item.original);
          if (isEnglish && item.original.length < minimumWordLength) {
            continue;
          }
          
          const key = `${item.original.toLowerCase()}:${sourceLang}:${targetLang}`;
          // 如果已存在，先删除（LRU）
          if (wordCache.has(key)) {
            wordCache.delete(key);
          }
          
          // 如果达到上限，删除最早的项
          while (wordCache.size >= (config?.cacheMaxSize || DEFAULT_CACHE_MAX_SIZE)) {
            const firstKey = wordCache.keys().next().value;
            wordCache.delete(firstKey);
          }
          
          cacheChanged = true;
          wordCache.set(key, {
            translation: item.translation,
            phonetic: item.phonetic || '',
            difficulty: item.difficulty || 'B1'
          });
        }
        // 确保缓存保存完成
        if (cacheChanged) await saveWordCache();

        // 记忆词以外的词按难度和当前文本的最小词长过滤
        const memorizeWords = (config.memorizeList || []).map(w => w.word.toLowerCase());
        const filteredResults = allResults.filter(item => {
          const isInMemorizeList = memorizeWords.includes(item.original.toLowerCase()) ||
                                   memorizeWords.includes((item.translation || '').toLowerCase());
          // 过滤难度级别（记忆列表中的词汇除外）
          if (!isInMemorizeList && !isDifficultyCompatible(item.difficulty || 'B1', config.difficultyRange)) {
            return false;
          }
          const isEnglish = /^[a-zA-Z]+$/.test(item.original);
          if (!isInMemorizeList && isEnglish && item.original.length < minimumWordLength) {
            return false;
          }
          return true;
        });

        // 更新统计
        updateStats({ newWords: filteredResults.length, cacheHits: cached.length, cacheMisses: 1 });

        // 修正 AI 返回结果的位置（从过滤文本映射回原始文本）
        const correctedResults = filteredResults.map(result => {
          const originalIndex = text.toLowerCase().indexOf(result.original.toLowerCase());
          return {
            ...result,
            sourceLanguage: sourceLang,
            position: originalIndex >= 0 ? originalIndex : result.position
          };
        });

        // 合并缓存结果（去重，避免与已显示的缓存结果重复，排除已学会单词）
        const immediateWords = new Set(immediateResults.map(r => r.original.toLowerCase()));
        const currentLearnedWords = new Set((config.learnedWords || []).map(w => w.original.toLowerCase()));
        const cachedResults = cached
          .filter(c => 
            !immediateWords.has(c.word.toLowerCase()) && 
            !correctedResults.some(r => r.original.toLowerCase() === c.word.toLowerCase()) &&
            !currentLearnedWords.has(c.word.toLowerCase()) &&
            isDifficultyCompatible(c.difficulty || 'B1', config.difficultyRange)
          )
          .map(c => {
            const idx = text.toLowerCase().indexOf(c.word.toLowerCase());
            return { original: c.word, sourceLanguage: sourceLang, translation: c.translation, phonetic: c.phonetic, difficulty: c.difficulty, position: idx, fromCache: true };
          });
        
        // API 结果也要过滤已学会单词
        const filteredCorrectedResults = correctedResults.filter(r => !currentLearnedWords.has(r.original.toLowerCase()));

        // 合并结果：补充的缓存结果 + API结果
        // 限制异步替换数量（如果缓存已满足配置或文本极少，最多只替换1个词）
        const mergedResults = [...cachedResults, ...filteredCorrectedResults];
        return mergedResults.slice(0, maxAsyncReplacements);

      } catch (error) {
        console.error('[VocabMeld] Async API Error:', error);
        throw error;
      }
    })();

    return { immediate: immediateResults, async: asyncPromise };
  }

  // ============ 特定单词处理 ============
  async function translateSpecificWords(targetWords, languageHint = '', refresh = false) {
    if (config.translationEngine === 'browser') {
      const groups = new Map();
      for (const word of targetWords || []) {
        const pair = VocabMeldLocalWords.direction(word, config, languageHint || document.documentElement.lang);
        if (!pair) continue;
        if (!groups.has(pair.sourceLanguage)) groups.set(pair.sourceLanguage, { pair, words: [] });
        groups.get(pair.sourceLanguage).words.push(word);
      }
      const results = [];
      for (const { pair, words } of groups.values()) {
        results.push(...await VocabMeldLocalWords.translate(words, pair, config.cacheMaxSize, refresh));
      }
      return results;
    }
    if (!config.apiEndpoint || !targetWords?.length) {
      return [];
    }

    const detectedLang = pageSourceLanguage(targetWords.join(' '), languageHint);
    const isNative = isNativeLanguage(detectedLang, config.nativeLanguage);
    const sourceLang = isNative ? config.nativeLanguage : detectedLang;
    const targetLang = isNative ? config.targetLanguage : config.nativeLanguage;

    const uncached = [];
    const cached = [];

    // 检查缓存（复用统一流程）
    for (const word of targetWords) {
      const key = `${word.toLowerCase()}:${sourceLang}:${targetLang}`;
      if (wordCache.has(key)) {
        // LRU: 访问时移到末尾（通过删除再添加实现）
        const cachedItem = wordCache.get(key);
        wordCache.delete(key);
        wordCache.set(key, cachedItem);
        cached.push({ word, ...cachedItem });
      } else {
        uncached.push(word);
      }
    }

    let allResults = cached.map(c => ({
      original: c.word,
      translation: c.translation,
      phonetic: c.phonetic,
      difficulty: c.difficulty
    }));

    // 如果有未缓存的单词，调用API
    if (uncached.length > 0) {
      try {
        const prompt = `你是一个语言学习助手。请翻译以下特定词汇。

## 规则：
1. 必须翻译所有提供的词汇，不要跳过任何词
2. 如果单词是${sourceLang}，则翻译到${targetLang}，反之亦然

## CEFR等级从简单到复杂依次为：A1-C2

## 输出格式：
返回 JSON 数组，每个元素包含：
- original: 原词
- translation: 翻译结果
- phonetic: 学习语言(${config.targetLanguage})的音标/发音
- difficulty: CEFR 难度等级 (A1/A2/B1/B2/C1/C2)

## 要翻译的词汇：
${uncached.join(', ')}

## 输出：
只返回 JSON 数组，不要其他内容。`;

        const apiResponse = await new Promise((resolve, reject) => {
          chrome.runtime.sendMessage({
            action: 'apiRequest',
            body: {
              messages: [
                { role: 'system', content: '你是一个专业的语言学习助手。始终返回有效的 JSON 格式。' },
                { role: 'user', content: prompt }
              ],
              temperature: 0.3,
              max_tokens: 4096
            }
          }, response => {
            if (chrome.runtime.lastError) {
              reject(new Error(chrome.runtime.lastError.message));
            } else if (!response?.success) {
              reject(new Error(response?.error || 'API request failed'));
            } else {
              resolve(response.data);
            }
          });
        });

        const data = apiResponse;
        const content = data.choices?.[0]?.message?.content || '[]';

        let apiResults = [];
        try {
          apiResults = JSON.parse(content);
          if (!Array.isArray(apiResults)) {
            const jsonMatch = content.match(/\[[\s\S]*\]/);
            if (jsonMatch) apiResults = JSON.parse(jsonMatch[0]);
          }
        } catch (e) {
          const jsonMatch = content.match(/\[[\s\S]*\]/);
          if (jsonMatch) apiResults = JSON.parse(jsonMatch[0]);
        }

        // 缓存结果（复用统一流程，实现LRU淘汰）
        // 过滤掉2字以下的中文词汇和小于5个字符的英文单词（避免简单词影响语境）
        for (const item of apiResults) {
          // 对于中文，不存储1个字的内容（即只存储2个字及以上的词汇）
          const isChinese = /[\u4e00-\u9fff]/.test(item.original);
          if (isChinese && item.original.length < 2) {
            continue; // 跳过1个字的中文词汇（只存储2个字及以上的）
          }
          // 对于英文，不存储小于5个字符的单词
          const isEnglish = /^[a-zA-Z]+$/.test(item.original);
          if (isEnglish && item.original.length < 5) {
            continue; // 跳过小于5个字符的英文单词
          }
          
          const key = `${item.original.toLowerCase()}:${sourceLang}:${targetLang}`;
          // 如果已存在，先删除（LRU）
          if (wordCache.has(key)) {
            wordCache.delete(key);
          }
          
          // 如果达到上限，删除最早的项
          while (wordCache.size >= (config?.cacheMaxSize || DEFAULT_CACHE_MAX_SIZE)) {
            const firstKey = wordCache.keys().next().value;
            wordCache.delete(firstKey);
          }
          
          // 添加新项
          wordCache.set(key, {
            translation: item.translation,
            phonetic: item.phonetic || '',
            difficulty: item.difficulty || 'B1'
          });
        }
        // 确保缓存保存完成
        await saveWordCache();

        allResults = [...allResults, ...apiResults];

        // 更新统计
        updateStats({ newWords: apiResults.length, cacheHits: cached.length, cacheMisses: 1 });

      } catch (error) {
        console.error('[VocabMeld] API Error for specific words:', error);
        // 如果API失败，至少返回缓存的结果
      }
    }

    return allResults.filter(item => targetWords.some(w => w.toLowerCase() === item.original.toLowerCase()))
      .map(item => ({ ...item, sourceLanguage: pageSourceLanguage(item.original, sourceLang) }));
  }

  function updateWordOnPage(originalWord, result) {
    for (const el of queryPageElements('.vocabmeld-translated')) {
      if (el.dataset.original?.toLowerCase() !== originalWord.toLowerCase()) continue;
      if (result.sourceLanguage && el.dataset.sourceLanguage !== result.sourceLanguage) continue;
      el.dataset.translation = result.translation;
      el.dataset.phonetic = result.phonetic || '';
      el.dataset.difficulty = result.difficulty || (config.translationEngine === 'browser' ? '' : 'B1');
      refreshReplacementDisplay(el);
    }
  }

  // 本地引擎重新翻译所选词。API 模式可以额外发送上下文。
  async function retranslateWithContext(originalWord) {
    const generation = pageGeneration;
    if (config.translationEngine === 'browser') {
      try {
        const [word] = await translateSpecificWords([originalWord], currentTooltipElement?.dataset.sourceLanguage, true);
        if (generation !== pageGeneration || !word) return;
        updateWordOnPage(originalWord, word);
        hideTooltip(true);
        showToast('本地译词已更新');
      } catch (error) {
        reportBrowserTranslationError(error);
      }
      return;
    }
    if (!config.apiEndpoint) {
      showToast('请先配置 API');
      return;
    }
    
    // 找到包含该单词的元素，获取上下文
    const elements = queryPageElements('.vocabmeld-translated');
    let contextSentence = '';
    let targetElement = null;
    
    for (const el of elements) {
      if (el.getAttribute('data-original')?.toLowerCase() === originalWord.toLowerCase()) {
        targetElement = el;
        // 获取父段落的文本作为上下文
        const parent = el.parentElement?.closest(TEXT_BLOCK) || el.parentElement;
        if (parent) {
          contextSentence = getTextContent(parent).slice(0, 300);
        }
        break;
      }
    }
    
    if (!contextSentence) {
      showToast('无法获取上下文');
      return;
    }
    
    showToast('正在重新翻译...');
    
    const detectedLang = targetElement.dataset.sourceLanguage || pageSourceLanguage(originalWord, targetElement.closest('[lang]')?.lang);
    const isNative = isNativeLanguage(detectedLang, config.nativeLanguage);
    const sourceLang = isNative ? config.nativeLanguage : detectedLang;
    const targetLang = isNative ? config.targetLanguage : config.nativeLanguage;
    
    try {
      const prompt = `你是一个语言学习助手。请根据上下文语境翻译单词。

## 上下文句子：
"${contextSentence}"

## 需要翻译的单词：
${originalWord}

## 规则：
1. 根据上下文确定单词的正确含义和词性
2. 翻译方向：${sourceLang} → ${targetLang}
3. 翻译结果应符合上下文语境

## 输出格式：
返回单个 JSON 对象：
{
  "original": "原词",
  "translation": "根据上下文的正确翻译",
  "phonetic": "学习语言(${config.targetLanguage})的音标",
  "difficulty": "CEFR等级"
}

只返回 JSON，不要其他内容。`;

      const apiResponse = await new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({
          action: 'apiRequest',
          body: {
            messages: [
              { role: 'system', content: '你是一个专业的语言学习助手。始终返回有效的 JSON 格式。' },
              { role: 'user', content: prompt }
            ],
            temperature: 0.3,
            max_tokens: 500
          }
        }, response => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else if (!response?.success) {
            reject(new Error(response?.error || 'API request failed'));
          } else {
            resolve(response.data);
          }
        });
      });

      if (generation !== pageGeneration) return;
      const content = apiResponse.choices?.[0]?.message?.content || '';
      let result = null;
      
      try {
        result = JSON.parse(content);
      } catch {
        const jsonMatch = content.match(/\{[\s\S]*\}/);
        if (jsonMatch) result = JSON.parse(jsonMatch[0]);
      }
      
      if (!result?.translation) {
        showToast('翻译失败');
        return;
      }
      
      // 更新翻译缓存（先删除旧的，再写入新的）
      const key = `${originalWord.toLowerCase()}:${sourceLang}:${targetLang}`;
      if (wordCache.has(key)) {
        wordCache.delete(key);
      }
      wordCache.set(key, {
        translation: result.translation,
        phonetic: result.phonetic || '',
        difficulty: result.difficulty || 'B1'
      });
      await saveWordCache();
      if (generation !== pageGeneration) return;
      
      // 清除旧的词典缓存并重新获取
      const dictionaryType = config.dictionaryType || 'zh-en';
      const dictCacheKey = `${originalWord.toLowerCase()}_${dictionaryType}`;
      // 同时清除持久化缓存
      if (persistentDictCache) {
        persistentDictCache.delete(dictCacheKey);
        scheduleDictCachePersist();
      }
      // 后台重新获取词典数据
      fetchDictionaryData(originalWord).catch(() => {});
      
      updateWordOnPage(originalWord, result);
      hideTooltip();
      showToast(`已更新翻译: ${result.translation}`);
      
    } catch (error) {
      console.error('[VocabMeld] Retranslate error:', error);
      showToast('重新翻译失败');
    }
  }

  function targetWordPattern(word, flags = 'iu') {
    const escapedWord = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/u.test(word)) {
      return new RegExp(escapedWord, flags);
    }
    return new RegExp(
      `(^|[^\\p{L}\\p{M}\\p{N}_])${escapedWord}(?=$|[^\\p{L}\\p{M}\\p{N}_])`,
      flags
    );
  }

  async function processSpecificWords(targetWords, providedTranslations) {
    if (!config?.enabled || !shouldProcessSite() || !targetWords?.length) {
      return 0;
    }

    const generation = pageGeneration;
    const targetPatterns = targetWords.filter(Boolean).map(word => targetWordPattern(word));
    let processed = 0;

    // 查找页面中包含目标单词的文本节点（包括已处理过的容器）
    const textNodes = [];
    walkPageContent(document.body, node => {
      if (!isCodeText(node.data) && targetPatterns.some(pattern => pattern.test(node.data))) textNodes.push(node);
    });

    // 如果没有找到未翻译的文本节点，说明单词可能已经被翻译了
    if (textNodes.length === 0) {
      return 0;
    }

    const containers = new Set(textNodes.map(getMutationContainer).filter(Boolean));
    const originalText = new Map(Array.from(containers, element => [element, getTextContent(element)]));
    let translations;
    try {
      if (providedTranslations) {
        translations = providedTranslations;
      } else {
        const matches = targetWords.map(word => savedMemorizeTranslation(word));
        const missing = targetWords.filter((word, index) => !matches[index]);
        translations = matches.filter(Boolean);
        if (missing.length) translations.push(...await translateSpecificWords(missing, config.targetLanguage));
      }
    } catch (error) {
      if (config.translationEngine === 'browser') reportBrowserTranslationError(error);
      throw error;
    }
    if (!translations.length || generation !== pageGeneration || !config.enabled || !shouldProcessSite()) return 0;

    for (const container of containers) {
      if (container.isConnected && getTextContent(container) === originalText.get(container)) {
        processed += applyReplacements(container, translations, true);
      }
    }
    return processed;
  }

  // ============ 页面处理 ============
  // Each live element owns one revision. Detached nodes and old page revisions
  // cannot receive a result that was requested for an earlier version of the DOM.
  const MAX_SEGMENTS_PER_BATCH = 20;
  const MAX_SEGMENTS_PER_REQUEST = 5;
  const REQUEST_INTERVAL_MS = 1000;
  const MUTATION_QUIET_MS = 650;
  const rootObservers = new Map();
  let containerStates = new WeakMap();
  const pendingContainers = new Map();
  const addedRoots = new Set();
  const removedRoots = new Set();
  const visibleShadowHosts = new Set();
  let waitingShadowHosts = new WeakSet();
  let shadowIntersection = null;
  let shadowTimer = null;
  let discoveryTimer = null;
  let workTimer = null;
  let workDue = Infinity;
  let pageGeneration = 0;
  let processedCount = 0;
  let activeBatch = null;

  function isPdfReader() {
    return location.href.split(/[?#]/, 1)[0] === chrome.runtime.getURL('pdf.html');
  }

  function shouldProcessSite() {
    if (isPdfReader()) return true;
    const hostname = window.location.hostname;
    if (config.siteMode === 'all') {
      return !config.excludedSites?.some(domain => domain && hostname.includes(domain));
    }
    return !!config.allowedSites?.some(domain => domain && hostname.includes(domain));
  }

  // Range edits also split text nodes. Consume those synchronous records only,
  // after delivering any outstanding edits the host page made to the same tree.
  function withPageDomWrites(element, callback) {
    const observer = rootObservers.get(element.getRootNode());
    if (!observer) return callback();
    handlePageMutations(observer.takeRecords());
    try {
      return callback();
    } finally {
      observer.takeRecords();
    }
  }

  function observeRoot(root) {
    if (rootObservers.has(root)) return;
    const observer = new MutationObserver(handlePageMutations);
    observer.observe(root, { childList: true, characterData: true, subtree: true });
    rootObservers.set(root, observer);
  }

  function watchContainer(element, changed = false) {
    if (!element.isConnected) return;
    let state = containerStates.get(element);
    if (!state) {
      state = { revision: 0, visible: false, done: false, readyAt: 0 };
      containerStates.set(element, state);
      intersectionObserver.observe(element);
    } else if (changed || state.failed) {
      state.done = false;
      state.failed = false;
      intersectionObserver.observe(element);
    }
    if (changed) {
      state.revision++;
      state.readyAt = Date.now() + MUTATION_QUIET_MS;
      if (state.visible) queueVisible(element, state);
    }
  }

  function queueVisible(element, state) {
    pendingContainers.set(element, state.readyAt);
    scheduleWork(Math.max(state.readyAt, Date.now() + 60));
  }

  function scheduleWork(due) {
    if (!intersectionObserver || isProcessing || due >= workDue) return;
    clearTimeout(workTimer);
    workDue = due;
    workTimer = setTimeout(() => {
      workDue = Infinity;
      workTimer = null;
      processPendingContainers().catch(error => console.error('[VocabMeld]', error));
    }, Math.max(0, due - Date.now()));
  }

  function watchShadowHost(host) {
    if (config.autoProcess && !waitingShadowHosts.has(host)) {
      waitingShadowHosts.add(host);
      shadowIntersection.observe(host);
    }
  }

  // Attaching a shadow root to an already mounted Bili component does not
  // generate a childList mutation. Only probe unresolved hosts near the viewport.
  function checkShadowHosts() {
    shadowTimer = null;
    if (document.hidden || !config.autoProcess) return;
    for (const host of visibleShadowHosts) {
      if (!host.isConnected || host.shadowRoot) {
        visibleShadowHosts.delete(host);
        shadowIntersection.unobserve(host);
        waitingShadowHosts.delete(host);
        if (host.isConnected) discover(host);
      }
    }
    if (visibleShadowHosts.size) shadowTimer = setTimeout(checkShadowHosts, 1000);
  }

  function discover(root, changed = false) {
    if (!root.isConnected) return;
    for (const element of findTextContainers(root, observeRoot, watchShadowHost)) {
      watchContainer(element, changed);
    }
  }

  function forgetRemovedTree(root) {
    if (root.isConnected) return; // moved, not detached
    function forget(element) {
      if (containerStates.has(element)) {
        intersectionObserver.unobserve(element);
        pendingContainers.delete(element);
        containerStates.delete(element);
      }
      if (waitingShadowHosts.delete(element)) {
        shadowIntersection.unobserve(element);
        visibleShadowHosts.delete(element);
      }
      if (element.shadowRoot) {
        const observer = rootObservers.get(element.shadowRoot);
        observer?.disconnect();
        rootObservers.delete(element.shadowRoot);
        element.shadowRoot.querySelectorAll('*').forEach(forget);
      }
    }
    forget(root);
    root.querySelectorAll('*').forEach(forget);
  }

  function hasQueuedAncestor(node, roots) {
    for (let parent = node.parentNode; parent; parent = parent.parentNode || parent.host) {
      if (roots.has(parent)) return true;
    }
    return false;
  }

  function flushDiscovery() {
    discoveryTimer = null;
    for (const root of removedRoots) {
      if (!hasQueuedAncestor(root, removedRoots)) forgetRemovedTree(root);
    }
    removedRoots.clear();
    if (config.autoProcess) {
      for (const root of addedRoots) {
        if (!hasQueuedAncestor(root, addedRoots)) discover(root, true);
      }
    }
    addedRoots.clear();
  }

  function handlePageMutations(records) {
    const changed = new Set();
    for (const record of records) {
      repairRewrittenText(record);
      if (!record.target.isConnected || isExcludedTextTree(record.target)) continue;
      const owner = getMutationContainer(record.target);
      let affectsParent = record.type === 'characterData';
      if (record.type === 'childList') {
        for (const node of record.removedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE) removedRoots.add(node);
          if (node.nodeType === Node.TEXT_NODE ||
              (owner && containerStates.has(owner) && !isExcludedTextTree(node))) affectsParent = true;
        }
        for (const node of record.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE && !isExcludedTextTree(node)) {
            if (config.autoProcess) addedRoots.add(node);
            if (owner && containerStates.has(owner)) affectsParent = true;
          }
          if (node.nodeType === Node.TEXT_NODE) affectsParent = true;
        }
      }
      if (affectsParent && owner) changed.add(owner);
    }
    for (const element of changed) {
      if (config.autoProcess) {
        watchContainer(element, true);
      } else {
        // Manual processing covers only the text present when clicked. A
        // later edit invalidates that snapshot until the next explicit run.
        const state = containerStates.get(element);
        if (state) {
          state.revision++;
          finishContainer(element, state, true);
        }
      }
    }
    if ((addedRoots.size || removedRoots.size) && discoveryTimer === null) {
      discoveryTimer = setTimeout(flushDiscovery, 40);
    }
  }

  function startPageProcessing() {
    if (intersectionObserver) return;
    intersectionObserver = new IntersectionObserver((entries, observer) => {
      if (observer !== intersectionObserver) return;
      for (const entry of entries) {
        const state = containerStates.get(entry.target);
        if (!state || state.done) continue;
        state.visible = entry.isIntersecting && entry.target.isConnected;
        if (state.visible) queueVisible(entry.target, state);
        else pendingContainers.delete(entry.target);
      }
    }, { rootMargin: '500px 0px' });
    shadowIntersection = new IntersectionObserver((entries, observer) => {
      if (observer !== shadowIntersection) return;
      for (const entry of entries) {
        if (entry.isIntersecting && entry.target.isConnected) visibleShadowHosts.add(entry.target);
        else visibleShadowHosts.delete(entry.target);
      }
      if (visibleShadowHosts.size && shadowTimer === null) checkShadowHosts();
    }, { rootMargin: '500px 0px' });
    observeRoot(document);
  }

  function stopPageProcessing() {
    pageGeneration++;
    if (activeBatch) {
      for (const { element } of activeBatch) {
        element.removeAttribute('data-vocabmeld-loading');
        element.removeAttribute('data-vocabmeld-processing');
      }
      activeBatch = null;
      isProcessing = false;
    }
    for (const observer of rootObservers.values()) observer.disconnect();
    rootObservers.clear();
    intersectionObserver?.disconnect();
    shadowIntersection?.disconnect();
    intersectionObserver = shadowIntersection = null;
    clearTimeout(discoveryTimer);
    clearTimeout(workTimer);
    clearTimeout(shadowTimer);
    discoveryTimer = workTimer = shadowTimer = null;
    workDue = Infinity;
    pendingContainers.clear();
    addedRoots.clear();
    removedRoots.clear();
    visibleShadowHosts.clear();
    containerStates = new WeakMap();
    waitingShadowHosts = new WeakSet();
    processedCount = 0;
  }

  function finishContainer(element, state, failed = false) {
    state.done = true;
    state.failed = failed;
    state.visible = false;
    pendingContainers.delete(element);
    intersectionObserver.unobserve(element);
  }

  async function processPendingContainers() {
    if (!intersectionObserver || isProcessing || !pendingContainers.size) return;
    isProcessing = true;
    const generation = pageGeneration;
    const marked = [];
    activeBatch = marked;
    try {
      const groups = new Map();
      const now = Date.now();
      const learned = new Set((config.learnedWords || []).map(w => w.original?.toLowerCase()).filter(Boolean));
      const patterns = Array.from(learned, word => ({
        regex: targetWordPattern(word, 'giu'),
        separator: /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/u.test(word) ? '' : '$1'
      }));
      for (const [element, readyAt] of pendingContainers) {
        if (readyAt > now) continue;
        pendingContainers.delete(element);
        const state = containerStates.get(element);
        if (!state?.visible || state.done || !element.isConnected) continue;
        const minimum = minimumTextLength(element);
        if (minimum < 20 && element.closest('[data-is-streaming="true"],[aria-busy="true"],.result-streaming,.streaming-animation')) {
          // Some chat clients pause for seconds between tokens. Keep this
          // one visible message pending until its explicit streaming flag clears.
          state.readyAt = now + MUTATION_QUIET_MS;
          pendingContainers.set(element, state.readyAt);
          continue;
        }
        const text = getTextContent(element);
        let filteredText = text;
        for (const { regex, separator } of patterns) filteredText = filteredText.replace(regex, separator);
        if (filteredText.trim().length < minimum || isCodeText(text)) {
          finishContainer(element, state);
          continue;
        }
        const lang = pageSourceLanguage(filteredText, element.closest('[lang]')?.lang);
        if (!groups.has(lang)) groups.set(lang, []);
        const segment = { element, state, revision: state.revision, text, filteredText, lang };
        groups.get(lang).push(segment);
        marked.push(segment);
        element.setAttribute('data-vocabmeld-processing', 'true');
        if (marked.length >= MAX_SEGMENTS_PER_BATCH) break;
      }
      let requests = 0;
      for (const segments of groups.values()) {
        for (let i = 0; i < segments.length; i += MAX_SEGMENTS_PER_REQUEST) {
          if (requests++ && config.translationEngine !== 'browser') await new Promise(resolve => setTimeout(resolve, REQUEST_INTERVAL_MS));
          if (generation !== pageGeneration) return;
          const batch = segments.slice(i, i + MAX_SEGMENTS_PER_REQUEST).filter(isCurrentSegment);
          if (batch.length) await processBatchSegments(batch, learned);
        }
      }
    } finally {
      if (activeBatch === marked) {
        for (const { element } of marked) {
          element.removeAttribute('data-vocabmeld-loading');
          element.removeAttribute('data-vocabmeld-processing');
        }
        activeBatch = null;
        isProcessing = false;
        if (pendingContainers.size) {
          let soonest = Infinity;
          for (const readyAt of pendingContainers.values()) soonest = Math.min(soonest, readyAt);
          scheduleWork(Math.max(Date.now() + 60, soonest));
        }
      }
    }
  }

  function isCurrentSegment({ element, state, revision }) {
    return element.isConnected && containerStates.get(element) === state &&
      state.visible && state.revision === revision && !isExcludedTextTree(element);
  }

  async function processBatchSegments(segments, learned) {
    for (const { element } of segments) element.setAttribute('data-vocabmeld-loading', 'true');
    const applied = new Map();
    function applyResults(results, batch) {
      if (!results?.length) return;
      const learnedNow = new Set((config.learnedWords || []).map(w => w.original?.toLowerCase()));
      for (const segment of batch) {
        if (!isCurrentSegment(segment) || getTextContent(segment.element) !== segment.text) continue;
        const words = applied.get(segment) || new Set();
        const source = segment.text.toLowerCase();
        const matches = [];
        for (const result of results) {
          const word = result.original?.toLowerCase();
          if (!word || learned.has(word) || learnedNow.has(word) || words.has(word) || !source.includes(word)) continue;
          words.add(word);
          matches.push(result);
        }
        if (matches.length) applyReplacements(segment.element, matches);
        applied.set(segment, words);
      }
    }
    let failed = false;
    try {
      const browser = config.translationEngine === 'browser';
      const batches = browser ? segments.map(segment => [segment]) : [segments];
      for (const batch of batches) {
        if (!batch.some(isCurrentSegment)) continue;
        const hint = browser ? batch[0].element.closest('[lang]')?.lang || document.documentElement.lang : batch[0].lang;
        const result = await translateText(batch.map(s => s.filteredText).join('\n\n---\n\n'),
          batch.some(s => minimumTextLength(s.element) < 20), hint);
        applyResults(result.immediate, batch);
        if (result.async) applyResults(await result.async, batch);
      }
      if (browser) lastBrowserError = '';
    } catch (error) {
      failed = true;
      if (config.translationEngine === 'browser') reportBrowserTranslationError(error);
      else console.error('[VocabMeld] Batch processing error:', error);
    } finally {
      for (const segment of segments) {
        if (!isCurrentSegment(segment)) continue;
        finishContainer(segment.element, segment.state, failed);
        if (!failed) processedCount++;
      }
    }
  }

  async function processPage() {
    if (!config?.enabled) return { processed: 0, disabled: true };
    if (!shouldProcessSite()) return { processed: 0, excluded: true };
    startPageProcessing();
    if (!config.autoProcess) {
      // A reader can replace the page and dispatch a manual command in the
      // same task, before the browser delivers that mutation.
      for (const observer of rootObservers.values()) handlePageMutations(observer.takeRecords());
    }
    const memorizeWords = (config.memorizeList || []).map(w => w.word).filter(Boolean);
    if (memorizeWords.length) processSpecificWords(memorizeWords).catch(console.error);
    discover(document.body);
    return { processed: 0, lazy: true };
  }


  // ============ UI 组件 ============
  function createTooltip() {
    if (tooltip) return;
    
    tooltip = document.createElement('div');
    tooltip.className = 'vocabmeld-tooltip';
    tooltip.setAttribute('data-theme', config?.theme || 'dark');
    tooltip.style.display = 'none';
    document.body.appendChild(tooltip);
  }

  // 词典缓存
  const pendingDictionaryRequests = new Map();
  const DICT_CACHE_STORAGE_KEY = 'vocabmeld_dict_cache';
  const DICT_CACHE_MAX_SIZE = 500;
  let persistentDictCache = null;
  let dictCacheInitPromise = null;
  let dictPersistTimer = null;

  // 初始化持久化词典缓存
  async function ensureDictCacheLoaded() {
    if (persistentDictCache) return;
    if (dictCacheInitPromise) return dictCacheInitPromise;
    
    dictCacheInitPromise = new Promise((resolve) => {
      chrome.storage.local.get(DICT_CACHE_STORAGE_KEY, (result) => {
        const raw = result?.[DICT_CACHE_STORAGE_KEY];
        persistentDictCache = new Map();
        
        if (Array.isArray(raw)) {
          for (const item of raw) {
            if (item?.key) {
              persistentDictCache.set(item.key, item.value ?? null);
            }
          }
        }
        
        // 限制大小
        while (persistentDictCache.size > DICT_CACHE_MAX_SIZE) {
          const firstKey = persistentDictCache.keys().next().value;
          persistentDictCache.delete(firstKey);
        }
        
        resolve();
      });
    });
    
    return dictCacheInitPromise;
  }

  // 延迟保存持久化缓存
  function scheduleDictCachePersist() {
    if (dictPersistTimer) clearTimeout(dictPersistTimer);
    dictPersistTimer = setTimeout(() => {
      dictPersistTimer = null;
      if (!persistentDictCache) return;
      
      const data = [];
      for (const [key, value] of persistentDictCache) {
        data.push({ key, value });
      }
      chrome.storage.local.set({ [DICT_CACHE_STORAGE_KEY]: data });
    }, 500);
  }

  // 获取持久化缓存
  async function getDictCacheValue(cacheKey) {
    await ensureDictCacheLoaded();
    if (!persistentDictCache?.has(cacheKey)) return undefined;
    
    const value = persistentDictCache.get(cacheKey);
    // LRU: 移动到末尾
    persistentDictCache.delete(cacheKey);
    persistentDictCache.set(cacheKey, value);
    return value;
  }

  // 设置持久化缓存
  async function setDictCacheValue(cacheKey, value) {
    await ensureDictCacheLoaded();
    if (!persistentDictCache) persistentDictCache = new Map();
    
    if (persistentDictCache.has(cacheKey)) persistentDictCache.delete(cacheKey);
    while (persistentDictCache.size >= DICT_CACHE_MAX_SIZE) {
      const firstKey = persistentDictCache.keys().next().value;
      persistentDictCache.delete(firstKey);
    }
    persistentDictCache.set(cacheKey, value ?? null);
    scheduleDictCachePersist();
  }

  // 从有道词典获取中英释义
  async function fetchYoudaoData(word) {
    try {
      const url = `https://dict.youdao.com/jsonapi?q=${encodeURIComponent(word)}&doctype=json`;
      
      // 通过 background script 代理请求（避免 CORS）
      const response = await new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({ action: 'fetchProxy', url }, (res) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else if (!res?.success) {
            reject(new Error(res?.error || 'Fetch failed'));
          } else {
            resolve(res.data);
          }
        });
      });
      
      const ecData = response.ec?.word?.[0];
      if (!ecData) return null;
      
      // 提取音标
      const phonetic = ecData.usphone ? `/${ecData.usphone}/` : (ecData.ukphone ? `/${ecData.ukphone}/` : '');
      
      // 提取释义
      const meanings = [];
      const trs = ecData.trs || [];
      
      for (const tr of trs.slice(0, 4)) {
        const defText = tr.tr?.[0]?.l?.i?.[0] || '';
        if (defText) {
          // 解析词性和释义（格式如 "n. 度，度数"）
          const match = defText.match(/^([a-z]+\.)\s*(.+)$/i);
          if (match) {
            const pos = match[1];
            const def = match[2];
            // 合并相同词性
            const existing = meanings.find(m => m.partOfSpeech === pos);
            if (existing) {
              if (existing.definitions.length < 4) {
                existing.definitions.push(def);
              }
            } else {
              meanings.push({ partOfSpeech: pos, definitions: [def] });
            }
          } else {
            meanings.push({ partOfSpeech: '', definitions: [defText] });
          }
        }
      }
      
      if (meanings.length === 0) return null;
      
      return { word, phonetic, meanings };
    } catch (e) {
      console.error('[VocabMeld] Youdao fetch error:', e);
      return null;
    }
  }

  // 从 Wiktionary 获取英英释义
  async function fetchWiktionaryData(word) {
    try {
      const url = `https://en.wiktionary.org/w/api.php?action=parse&page=${encodeURIComponent(word)}&format=json&prop=text&origin=*`;
      
      // 通过 background script 代理请求（与中英词典保持一致）
      const data = await new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({ action: 'fetchProxy', url }, (res) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else if (!res?.success) {
            reject(new Error(res?.error || 'Fetch failed'));
          } else {
            resolve(res.data);
          }
        });
      });
      
      if (data.error || !data.parse?.text?.['*']) return null;
      
      const htmlString = data.parse.text['*'];
      const parser = new DOMParser();
      const doc = parser.parseFromString(htmlString, 'text/html');
      const contentRoot = doc.querySelector('.mw-parser-output') || doc.body;
      
      // 找到 English 语言部分的范围（h2 id="English" 到下一个 h2）
      const allH2 = contentRoot.querySelectorAll('h2');
      let englishStart = null;
      let englishEnd = null;
      
      for (let i = 0; i < allH2.length; i++) {
        const h2 = allH2[i];
        if (h2.id === 'English' || h2.textContent.includes('English')) {
          englishStart = h2.parentNode?.classList?.contains('mw-heading') ? h2.parentNode : h2;
          // 下一个 h2 就是 English 部分的结束
          if (i + 1 < allH2.length) {
            const nextH2 = allH2[i + 1];
            englishEnd = nextH2.parentNode?.classList?.contains('mw-heading') ? nextH2.parentNode : nextH2;
          }
          break;
        }
      }
      
      if (!englishStart) return null;
      
      const phoneticEl = contentRoot.querySelector('.IPA');
      const phonetic = phoneticEl?.textContent?.trim() || '';
      
      const validPOS = ['Noun', 'Verb', 'Adjective', 'Adverb', 'Interjection', 'Pronoun', 'Preposition', 'Conjunction'];
      const meaningsMap = new Map();
      const headers = contentRoot.querySelectorAll('h3, h4');
      
      for (const header of headers) {
        // 检查 header 是否在 English 部分内
        const headerNode = header.parentNode?.classList?.contains('mw-heading') ? header.parentNode : header;
        
        // 比较 DOM 位置：header 必须在 englishStart 之后
        if (englishStart.compareDocumentPosition(headerNode) & Node.DOCUMENT_POSITION_PRECEDING) {
          continue; // header 在 englishStart 之前，跳过
        }
        // 如果有 englishEnd，header 必须在 englishEnd 之前
        if (englishEnd && (englishEnd.compareDocumentPosition(headerNode) & Node.DOCUMENT_POSITION_FOLLOWING)) {
          continue; // header 在 englishEnd 之后，跳过
        }
        
        const headerText = header.textContent.replace(/\[.*?\]/g, '').trim();
        const matchedPOS = validPOS.find(pos => headerText.includes(pos));
        if (!matchedPOS) continue;
        
        let currentNode = header.parentNode?.classList?.contains('mw-heading') 
          ? header.parentNode : header;
        let definitionList = null;
        
        while (currentNode?.nextElementSibling) {
          currentNode = currentNode.nextElementSibling;
          if (currentNode.tagName === 'OL') {
            definitionList = currentNode;
            break;
          }
          if (['H2', 'H3', 'H4'].includes(currentNode.tagName)) break;
        }
        
        if (definitionList) {
          const listItems = definitionList.querySelectorAll(':scope > li');
          for (const li of Array.from(listItems).slice(0, 3)) {
            const cloneLi = li.cloneNode(true);
            cloneLi.querySelectorAll('.h-usage-example, .e-example, ul, dl, .reference, .citation').forEach(el => el.remove());
            const defText = cloneLi.textContent.replace(/<[^>]*>/g, '').trim().slice(0, 200);
            if (defText) {
              if (!meaningsMap.has(matchedPOS)) {
                meaningsMap.set(matchedPOS, []);
              }
              const defs = meaningsMap.get(matchedPOS);
              if (defs.length < 4) defs.push(defText);
            }
          }
        }
      }
      
      const meanings = [];
      for (const [pos, defs] of meaningsMap) {
        if (meanings.length >= 4) break;
        if (defs.length > 0) meanings.push({ partOfSpeech: pos, definitions: defs });
      }
      
      if (meanings.length === 0) return null;
      return { word, phonetic, meanings };
    } catch (e) {
      console.error('[VocabMeld] Wiktionary fetch error:', e);
      return null;
    }
  }

  // 获取词典数据（根据配置选择 API）
  async function fetchDictionaryData(word) {
    if (config.translationEngine === 'browser') return null;
    const dictionaryType = config.dictionaryType || 'en-en';
    const cacheKey = `${word.toLowerCase()}_${dictionaryType}`;
    const cached = await getDictCacheValue(cacheKey);
    if (config.translationEngine === 'browser') return null;
    if (cached !== undefined) return cached;
    if (pendingDictionaryRequests.has(cacheKey)) return pendingDictionaryRequests.get(cacheKey);

    const request = (async () => {
      const result = dictionaryType === 'zh-en'
        ? await fetchYoudaoData(word)
        : await fetchWiktionaryData(word);
      await setDictCacheValue(cacheKey, result);
      return result;
    })();
    pendingDictionaryRequests.set(cacheKey, request);
    try {
      return await request;
    } finally {
      pendingDictionaryRequests.delete(cacheKey);
    }
  }

  function updateTooltipDictionary(dictData) {
    const container = tooltip?.querySelector('.vocabmeld-tooltip-dict');
    if (!container) return;
    container.replaceChildren();
    for (const meaning of dictData?.meanings || []) {
      const entry = document.createElement('div');
      entry.className = 'vocabmeld-dict-entry';
      if (meaning.partOfSpeech) {
        const pos = document.createElement('span');
        pos.className = 'vocabmeld-dict-pos';
        pos.textContent = meaning.partOfSpeech;
        entry.append(pos);
      }
      const list = document.createElement('ul');
      list.className = 'vocabmeld-dict-defs';
      for (const definition of meaning.definitions) {
        const item = document.createElement('li');
        item.textContent = definition;
        list.append(item);
      }
      entry.append(list);
      container.append(entry);
    }
    if (!container.childElementCount) {
      const empty = document.createElement('div');
      empty.className = 'vocabmeld-dict-empty';
      empty.textContent = '暂无词典数据';
      container.append(empty);
    }
  }

  function getTooltipPosition(elementRect, tooltipRect, viewportWidth, viewportHeight) {
    const margin = 8;
    const left = Math.min(
      Math.max(elementRect.left, margin),
      Math.max(margin, viewportWidth - tooltipRect.width - margin)
    );
    let top = elementRect.bottom + margin;
    if (top + tooltipRect.height > viewportHeight - margin) {
      top = elementRect.top - tooltipRect.height - margin;
    }
    top = Math.max(margin, Math.min(top, viewportHeight - tooltipRect.height - margin));
    return { left, top };
  }

  function showTooltip(element) {
    if (!tooltip || !element.classList?.contains('vocabmeld-translated')) return;
    
    // 如果是同一个元素且 tooltip 已显示，不重新计算位置
    if (currentTooltipElement === element && tooltip.style.display === 'block') {
      return;
    }
    currentTooltipElement = element;

    const original = element.getAttribute('data-original');
    const translation = element.getAttribute('data-translation');
    const phonetic = element.getAttribute('data-phonetic');
    const difficulty = element.getAttribute('data-difficulty');
    
    // 检查是否已在记忆列表中
    const memorizeWord = getMemorizeWord(original, translation, element.dataset.sourceLanguage);
    const isInMemorizeList = (config.memorizeList || []).some(w =>
      w.word.toLowerCase() === memorizeWord.toLowerCase()
    );
    
    // 判断需要查询词典的单词（目标语言）
    const targetLang = config.targetLanguage || 'en';
    const originalLang = detectLanguage(original);
    const translationLang = detectLanguage(translation);
    
    // 优先查询目标语言的单词
    const isOriginalTargetLang = (originalLang === 'en' && targetLang === 'en') ||
                                  (originalLang === 'zh' && (targetLang === 'zh-CN' || targetLang === 'zh-TW')) ||
                                  (originalLang === 'ja' && targetLang === 'ja') ||
                                  (originalLang === 'ko' && targetLang === 'ko') ||
                                  (originalLang === 'en' && ['fr', 'de', 'es'].includes(targetLang));
    
    const isTranslationTargetLang = (translationLang === 'en' && targetLang === 'en') ||
                                     (translationLang === 'zh' && (targetLang === 'zh-CN' || targetLang === 'zh-TW')) ||
                                     (translationLang === 'ja' && targetLang === 'ja') ||
                                     (translationLang === 'ko' && targetLang === 'ko') ||
                                     (translationLang === 'en' && ['fr', 'de', 'es'].includes(targetLang));
    
    const dictWord = isOriginalTargetLang ? original : (isTranslationTargetLang ? translation : null);

    tooltip.innerHTML = `
      <div class="vocabmeld-tooltip-header">
        <span class="vocabmeld-tooltip-word"></span>
        <span class="vocabmeld-tooltip-badge"></span>
        <button class="vocabmeld-tooltip-btn vocabmeld-btn-memorize">
          <svg viewBox="0 0 24 24" width="16" height="16">
            ${isInMemorizeList 
              ? '<path fill="currentColor" d="M12,21.35L10.55,20.03C5.4,15.36 2,12.27 2,8.5C2,5.41 4.42,3 7.5,3C9.24,3 10.91,3.81 12,5.08C13.09,3.81 14.76,3 16.5,3C19.58,3 22,5.41 22,8.5C22,12.27 18.6,15.36 13.45,20.03L12,21.35Z"/>'
              : '<path fill="currentColor" d="M12.1,18.55L12,18.65L11.89,18.55C7.14,14.24 4,11.39 4,8.5C4,6.5 5.5,5 7.5,5C9.04,5 10.54,6 11.07,7.36H12.93C13.46,6 14.96,5 16.5,5C18.5,5 20,6.5 20,8.5C20,11.39 16.86,14.24 12.1,18.55M16.5,3C14.76,3 13.09,3.81 12,5.08C10.91,3.81 9.24,3 7.5,3C4.42,3 2,5.41 2,8.5C2,12.27 5.4,15.36 10.55,20.03L12,21.35L13.45,20.03C18.6,15.36 22,12.27 22,8.5C22,5.41 19.58,3 16.5,3Z"/>'
            }
          </svg>
        </button>
      </div>
      <div class="vocabmeld-tooltip-phonetic vocabmeld-btn-speak" title="点击发音">
        <svg viewBox="0 0 24 24" width="12" height="12">
          <path fill="currentColor" d="M14,3.23V5.29C16.89,6.15 19,8.83 19,12C19,15.17 16.89,17.84 14,18.7V20.77C18,19.86 21,16.28 21,12C21,7.72 18,4.14 14,3.23M16.5,12C16.5,10.23 15.5,8.71 14,7.97V16C15.5,15.29 16.5,13.76 16.5,12M3,9V15H7L12,20V4L7,9H3Z"/>
        </svg>
        <span></span>
      </div>
      <div class="vocabmeld-tooltip-original"></div>
      <div class="vocabmeld-tooltip-dict"></div>
      <div class="vocabmeld-tooltip-actions">
        <button class="vocabmeld-tooltip-btn vocabmeld-btn-learned" title="标记已学会">
          <svg viewBox="0 0 24 24" width="16" height="16">
            <path fill="currentColor" d="M21,7L9,19L3.5,13.5L4.91,12.09L9,16.17L19.59,5.59L21,7Z"/>
          </svg>
        </button>
        <button class="vocabmeld-tooltip-btn vocabmeld-btn-retranslate" title="根据上下文重新翻译">
          <svg viewBox="0 0 24 24" width="16" height="16">
            <path fill="currentColor" d="M17.65,6.35C16.2,4.9 14.21,4 12,4A8,8 0 0,0 4,12A8,8 0 0,0 12,20C15.73,20 18.84,17.45 19.73,14H17.65C16.83,16.33 14.61,18 12,18A6,6 0 0,1 6,12A6,6 0 0,1 12,6C13.66,6 15.14,6.69 16.22,7.78L13,11H20V4L17.65,6.35Z"/>
          </svg>
        </button>
      </div>
    `;

    tooltip.style.display = 'block';
    const tooltipWord = tooltip.querySelector('.vocabmeld-tooltip-word');
    const tooltipBadge = tooltip.querySelector('.vocabmeld-tooltip-badge');
    const memorizeButton = tooltip.querySelector('.vocabmeld-btn-memorize');
    const phoneticElement = tooltip.querySelector('.vocabmeld-tooltip-phonetic');
    const phoneticText = phoneticElement.querySelector('span');
    const learnedButton = tooltip.querySelector('.vocabmeld-btn-learned');
    const retranslateButton = tooltip.querySelector('.vocabmeld-btn-retranslate');

    tooltipWord.textContent = translation;
    if (!difficulty) tooltipBadge.remove();
    tooltipBadge.textContent = difficulty;
    tooltipBadge.setAttribute('data-difficulty', difficulty);
    memorizeButton.classList.toggle('active', isInMemorizeList);
    memorizeButton.title = isInMemorizeList ? '已在记忆列表' : '添加到记忆列表';
    memorizeButton.setAttribute('data-original', original);
    memorizeButton.setAttribute('data-translation', translation);
    const browserVoice = config.translationEngine === 'browser' && getSpeechSynthesisVoice(config.ttsVoice, targetLang);
    phoneticText.textContent = browserVoice ? '本机朗读' : phonetic;
    phoneticElement.hidden = !browserVoice && (!phonetic || !config.showPhonetic);
    phoneticElement.dataset.sourceLanguage = element.dataset.sourceLanguage || '';
    memorizeButton.dataset.sourceLanguage = element.dataset.sourceLanguage || '';
    phoneticElement.setAttribute('data-original', original);
    phoneticElement.setAttribute('data-translation', translation);
    tooltip.querySelector('.vocabmeld-tooltip-original').textContent = `原文: ${original}`;
    learnedButton.setAttribute('data-original', original);
    learnedButton.setAttribute('data-translation', translation);
    learnedButton.setAttribute('data-difficulty', difficulty);
    retranslateButton.setAttribute('data-original', original);
    if (config.translationEngine === 'browser') retranslateButton.title = '用本地语言包重新翻译此词';

    const position = getTooltipPosition(
      element.getBoundingClientRect(),
      tooltip.getBoundingClientRect(),
      window.innerWidth,
      window.innerHeight
    );
    tooltip.style.left = `${position.left}px`;
    tooltip.style.top = `${position.top}px`;
    
    if (config.translationEngine === 'browser') {
      tooltip.querySelector('.vocabmeld-tooltip-dict').remove();
    } else if (dictWord) {
      const dictContainer = tooltip.querySelector('.vocabmeld-tooltip-dict');
      dictContainer.textContent = '加载词典...';
      fetchDictionaryData(dictWord).then(data => {
        if (currentTooltipElement === element) updateTooltipDictionary(data);
      });
    } else {
      updateTooltipDictionary(null);
    }
  }

  function hideTooltip(immediate = false) {
    clearTimeout(tooltipHideTimeout);
    if (immediate) {
      if (tooltip) tooltip.style.display = 'none';
      currentTooltipElement = null;
    } else {
      // 延迟隐藏，给用户时间移动到 tooltip 上
      tooltipHideTimeout = setTimeout(() => {
        if (tooltip) tooltip.style.display = 'none';
        currentTooltipElement = null;
      }, 200);
    }
  }
  
  function cancelHideTooltip() {
    clearTimeout(tooltipHideTimeout);
  }

  function showToast(message) {
    const toast = document.createElement('div');
    toast.className = 'vocabmeld-toast';
    toast.textContent = message;
    document.body.appendChild(toast);
    setTimeout(() => toast.classList.add('vocabmeld-toast-show'), 10);
    setTimeout(() => {
      toast.classList.remove('vocabmeld-toast-show');
      setTimeout(() => toast.remove(), 300);
    }, 2000);
  }

  function createSelectionPopup() {
    if (selectionPopup) return;
    
    selectionPopup = document.createElement('div');
    selectionPopup.className = 'vocabmeld-selection-popup';
    selectionPopup.setAttribute('data-theme', config?.theme || 'dark');
    selectionPopup.style.display = 'none';
    const addButton = document.createElement('button');
    addButton.className = 'vocabmeld-add-memorize';
    addButton.textContent = '添加到需记忆';
    selectionPopup.appendChild(addButton);
    document.body.appendChild(selectionPopup);

    addButton.addEventListener('mousedown', event => event.preventDefault());
    addButton.addEventListener('click', () => {
      const selection = window.getSelection();
      const text = selection?.toString().trim();
      if (text && text.length < 50) {
        const hint = selection.anchorNode?.parentElement?.closest('[lang]')?.lang;
        translateAndAddToMemorize(text, null, hint);
      }
      selectionPopup.style.display = 'none';
    });
  }

  // ============ 事件处理 ============
  function setupWordHover(root) {
    root.addEventListener('focusin', event => {
      if (event.target.matches?.('.vocabmeld-translated[tabindex]')) {
        cancelHideTooltip();
        showTooltip(event.target);
      }
    });
    root.addEventListener('focusout', event => {
      if (event.target.matches?.('.vocabmeld-translated[tabindex]') && !tooltip?.contains(event.relatedTarget)) hideTooltip();
    });
    root.addEventListener('keydown', event => {
      if (event.key === 'Escape' && currentTooltipElement) hideTooltip(true);
    });
    root.addEventListener('mouseover', (e) => {
      const target = e.target.closest('.vocabmeld-translated');
      const tooltipTarget = e.target.closest('.vocabmeld-tooltip');

      if (target) {
        cancelHideTooltip();
        showTooltip(target);
      } else if (tooltipTarget) {
        // 鼠标移入 tooltip 时取消隐藏
        cancelHideTooltip();
      }
    }, true); // 使用捕获模式

    root.addEventListener('mouseout', (e) => {
      const target = e.target.closest('.vocabmeld-translated');
      const tooltipTarget = e.target.closest('.vocabmeld-tooltip');
      const relatedTarget = e.relatedTarget;

      // 从翻译元素移出时，延迟隐藏
      if (target &&
          !relatedTarget?.closest?.('.vocabmeld-translated') &&
          !relatedTarget?.closest?.('.vocabmeld-tooltip')) {
        hideTooltip();
      }

      // 从 tooltip 移出时，延迟隐藏
      if (tooltipTarget &&
          !relatedTarget?.closest?.('.vocabmeld-tooltip') &&
          !relatedTarget?.closest?.('.vocabmeld-translated')) {
        hideTooltip();
      }
    }, true); // 使用捕获模式

  }

  function setupEventListeners() {
    setupWordHover(document);

    // tooltip 按钮点击事件
    document.addEventListener('click', (e) => {
      // 发音按钮
      const speakBtn = e.target.closest('.vocabmeld-btn-speak');
      if (speakBtn) {
        e.preventDefault();
        e.stopPropagation();
        const original = speakBtn.getAttribute('data-original');
        const translation = speakBtn.getAttribute('data-translation');
        
        if (config.translationEngine === 'browser') {
          const word = speakBtn.dataset.sourceLanguage === config.targetLanguage ? original : translation;
          speakWithFallback(word, config.targetLanguage);
          return;
        }
        // 检测 original 是否是目标语言
        const originalLang = detectLanguage(original);
        const isOriginalTargetLang = (originalLang === 'en' && config.targetLanguage === 'en') ||
                                     (originalLang === 'zh' && (config.targetLanguage === 'zh-CN' || config.targetLanguage === 'zh-TW')) ||
                                     (originalLang === 'ja' && config.targetLanguage === 'ja') ||
                                     (originalLang === 'ko' && config.targetLanguage === 'ko');
        
        const word = isOriginalTargetLang ? original : translation;
        const lang = config.targetLanguage === 'en' ? 'en-US' : 
                     config.targetLanguage === 'zh-CN' ? 'zh-CN' :
                     config.targetLanguage === 'zh-TW' ? 'zh-TW' :
                     config.targetLanguage === 'ja' ? 'ja-JP' :
                     config.targetLanguage === 'ko' ? 'ko-KR' : 'en-US';
        
        speakWithFallback(word, lang);
        return;
      }
      
      // 收藏/记忆按钮
      const memorizeBtn = e.target.closest('.vocabmeld-btn-memorize');
      if (memorizeBtn) {
        e.preventDefault();
        e.stopPropagation();
        const original = memorizeBtn.getAttribute('data-original');
        const translation = memorizeBtn.getAttribute('data-translation');
        const isActive = memorizeBtn.classList.contains('active');
        const wordToAdd = getMemorizeWord(original, translation, memorizeBtn.dataset.sourceLanguage);

        if (!isActive) {
          translateAndAddToMemorize(original, {
            translation, sourceLanguage: memorizeBtn.dataset.sourceLanguage,
            phonetic: currentTooltipElement?.dataset.phonetic,
            difficulty: currentTooltipElement?.dataset.difficulty
          });
          memorizeBtn.classList.add('active');
          memorizeBtn.title = '已在记忆列表';
          // 更新图标为实心
          memorizeBtn.innerHTML = `
            <svg viewBox="0 0 24 24" width="16" height="16">
              <path fill="currentColor" d="M12,21.35L10.55,20.03C5.4,15.36 2,12.27 2,8.5C2,5.41 4.42,3 7.5,3C9.24,3 10.91,3.81 12,5.08C13.09,3.81 14.76,3 16.5,3C19.58,3 22,5.41 22,8.5C22,12.27 18.6,15.36 13.45,20.03L12,21.35Z"/>
            </svg>
          `;
        } else {
          removeFromMemorizeList(wordToAdd).catch(error => showToast(error.message));
          memorizeBtn.classList.remove('active');
          memorizeBtn.title = '添加到记忆';
          // 更新图标为镂空
          memorizeBtn.innerHTML = `
            <svg viewBox="0 0 24 24" width="16" height="16">
              <path fill="currentColor" d="M12.1,18.55L12,18.65L11.89,18.55C7.14,14.24 4,11.39 4,8.5C4,6.5 5.5,5 7.5,5C9.04,5 10.54,6 11.07,7.36H12.93C13.46,6 14.96,5 16.5,5C18.5,5 20,6.5 20,8.5C20,11.39 16.86,14.24 12.1,18.55M16.5,3C14.76,3 13.09,3.81 12,5.08C10.91,3.81 9.24,3 7.5,3C4.42,3 2,5.41 2,8.5C2,12.27 5.4,15.36 10.55,20.03L12,21.35L13.45,20.03C18.6,15.36 22,12.27 22,8.5C22,5.41 19.58,3 16.5,3Z"/>
            </svg>
          `;
        }
        return;
      }
      
      // 已学会按钮
      const learnedBtn = e.target.closest('.vocabmeld-btn-learned');
      if (learnedBtn) {
        e.preventDefault();
        e.stopPropagation();
        const original = learnedBtn.getAttribute('data-original');
        const translation = learnedBtn.getAttribute('data-translation');
        const difficulty = learnedBtn.getAttribute('data-difficulty');
        
        addToWhitelist(original, translation, difficulty);
        restoreAllSameWord(original);
        hideTooltip();
        showToast(`"${original}" 已标记为已学会`);
        return;
      }
      
      // 重新翻译按钮
      const retranslateBtn = e.target.closest('.vocabmeld-btn-retranslate');
      if (retranslateBtn) {
        e.preventDefault();
        e.stopPropagation();
        const original = retranslateBtn.getAttribute('data-original');
        retranslateWithContext(original);
        return;
      }
    });

    // 选择文本显示添加按钮
    document.addEventListener('mouseup', (e) => {
      const target = e.composedPath()[0];
      if (target.closest?.('.vocabmeld-selection-popup')) return;
      
      // 如果关闭了选中添加功能，直接隐藏弹窗
      if (!config?.showAddMemorize) {
        if (selectionPopup) selectionPopup.style.display = 'none';
        return;
      }
      
      setTimeout(() => {
        const selection = window.getSelection();
        const text = selection.toString().trim();
        
        if (text && text.length > 1 && text.length < 50 && !target.closest?.('.vocabmeld-translated')) {
          const range = selection.getRangeAt(0);
          const rect = range.getBoundingClientRect();
          
          selectionPopup.style.left = rect.left + window.scrollX + 'px';
          selectionPopup.style.top = rect.bottom + window.scrollY + 5 + 'px';
          selectionPopup.style.display = 'block';
        } else {
          selectionPopup.style.display = 'none';
        }
      }, 10);
    });

    // Statistics are written on each translation. Reload only for settings
    // the content script consumes, so a counter update never touches the DOM.
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'local' && config) {
        for (const key of ['learnedWords', 'memorizeList']) {
          if (!(key in changes)) continue;
          const field = key === 'learnedWords' ? 'original' : 'word';
          const previous = new Set((config[key] || []).map(item => item[field]?.toLowerCase()));
          config[key] = changes[key].newValue || [];
          // The originating tab has already updated its list synchronously.
          const added = config[key].map(item => item[field]).filter(word => word && !previous.has(word.toLowerCase()));
          if (!added.length || !config.enabled || !shouldProcessSite()) continue;
          if (key === 'learnedWords') {
            const learned = new Set(added.map(word => word.toLowerCase()));
            for (const el of queryPageElements('.vocabmeld-translated')) {
              if (learned.has(el.dataset.original?.toLowerCase())) restoreOriginal(el);
            }
          } else if (config.autoProcess && intersectionObserver) {
            const pending = added.filter(word => !pendingMemorizeWords.has(word.toLowerCase()));
            processSpecificWords(pending).catch(console.error);
          }
        }
        return;
      }
      if (areaName !== 'sync' || !config) return;
      if (!Object.keys(changes).some(key => key in config || key === 'blacklist')) return;
      const wasActive = !!intersectionObserver;
      const engineChanged = !!(changes.translationEngine || changes.nativeLanguage || changes.targetLanguage);
      if (engineChanged) {
        if (changes.translationEngine) config.translationEngine = changes.translationEngine.newValue === 'browser' ? 'browser' : 'api';
        VocabMeldLocalWords.reset();
        lastBrowserError = '';
        lastBrowserErrorAt = 0;
        hideTooltip(true);
        restoreAll();
      }
      loadConfig().then(() => {
        if (changes.theme) updateUITheme();
        if (!config.enabled || !shouldProcessSite()) {
          if (wasActive || changes.enabled || changes.siteMode) restoreAll();
          return;
        }
        const reset = ['difficultyRange', 'difficultyLevel', 'intensity',
          'processMode', 'nativeLanguage', 'targetLanguage', 'translationEngine'].some(key => key in changes);
        if (reset && !engineChanged) restoreAll();
        if (!reset && (changes.translationStyle || changes.targetToNativeStyle)) {
          for (const el of queryPageElements('.vocabmeld-translated')) refreshReplacementDisplay(el);
        }
        const activationChanged = ['autoProcess', 'enabled', 'siteMode', 'allowedSites',
          'excludedSites', 'blacklist'].some(key => key in changes);
        if ((reset && (wasActive || config.autoProcess)) ||
            (config.autoProcess && activationChanged && (changes.autoProcess || !intersectionObserver))) processPage();
      });
    });

    // 监听来自 popup 或 background 的消息
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (message.action === 'processPage') {
        processPage().then(sendResponse, error => sendResponse({ error: error.message }));
        return true;
      }
      if (message.action === 'restorePage') {
        restoreAll();
        sendResponse({ success: true });
      }
      if (message.action === 'processSpecificWords') {
        const words = message.words || [];
        if (words.length > 0) {
          processSpecificWords(words).then(count => {
            sendResponse({ success: true, count });
          }).catch(error => {
            console.error('[VocabMeld] Error processing specific words:', error);
            sendResponse({ success: false, error: error.message });
          });
          return true; // 保持消息通道开放以支持异步响应
        } else {
          sendResponse({ success: false, error: 'No words provided' });
        }
      }
      if (message.action === 'translateAndAddToMemorize') {
        const word = message.word;
        if (word) {
          translateAndAddToMemorize(word, null, document.documentElement.lang);
          sendResponse({ success: true });
        } else {
          sendResponse({ success: false, error: 'No word provided' });
        }
      }
      if (message.action === 'getStatus') {
        sendResponse({
          browserTranslationError: lastBrowserError,
          processed: processedCount,
          isProcessing,
          enabled: config?.enabled
        });
      }
    });
  }

  // ============ 初始化 ============
  async function init() {
    await loadConfig();
    await loadWordCache();

    // The previous extension context may have left its floating controls behind.
    const oldControls = document.querySelectorAll('body > .vocabmeld-tooltip, body > .vocabmeld-selection-popup');
    oldControls.forEach(control => control.remove());
    if (oldControls.length && config.targetToNativeStyle !== 'inherit') {
      for (const el of queryPageElements('.vocabmeld-translated')) {
        ensureShadowWordStyles(el);
        refreshReplacementDisplay(el);
      }
    }
    createTooltip();
    createSelectionPopup();
    
    setupEventListeners();
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && visibleShadowHosts.size && shadowTimer === null) checkShadowHosts();
    });
    if (isPdfReader()) document.addEventListener('vocabmeld-process-pdf', processPage);
    if (config.autoProcess && config.enabled && (config.translationEngine === 'browser' || config.apiEndpoint)) processPage();
  }

  // 启动
  // executeScript waits for this promise, so its next message reaches the listener.
  const domReady = document.readyState === 'loading'
    ? new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true }))
    : Promise.resolve();
  globalThis.vocabMeldContentReady = domReady.then(init).catch(error => {
    delete globalThis.vocabMeldContentReady;
    throw error;
  });
  return globalThis.vocabMeldContentReady;

})();
