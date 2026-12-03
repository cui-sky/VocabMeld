const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const browser = [
  process.env.CHROME_BIN,
  ...['PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA'].flatMap(variable => {
    const dir = process.env[variable];
    return dir ? [path.join(dir, 'Google/Chrome/Application/chrome.exe'), path.join(dir, 'Microsoft/Edge/Application/msedge.exe')] : [];
  }),
  '/usr/bin/chromium', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].find(executable => executable && fs.existsSync(executable));

test('Chromium discovers and restores Gemini messages and nested Bilibili comments', {
  skip: browser ? false : 'Set CHROME_BIN to run the browser DOM regression.'
}, t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vocabmeld-dom-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }));
  const source = fs.readFileSync(path.resolve(__dirname, '../js/content.js'), 'utf8').replaceAll('\r\n', '\n');
  const startup = source.indexOf('  // 启动\n');
  assert.ok(startup > 0);
  const checks = () => {
    config = { enabled: true, translationStyle: 'translation-original' };
    Object.assign(config, { nativeLanguage: 'zh-CN', targetLanguage: 'en', targetToNativeStyle: 'original-only' });
    const learning = createReplacementElement('lens', '透镜', '', '', 'en');
    const native = createReplacementElement('透镜', 'lens', '', '', 'zh-CN');
    if (learning.textContent !== 'lens' || learning.dataset.translation !== '透镜' || learning.tabIndex !== 0 ||
        native.textContent !== 'lens(透镜)') throw new Error('direction-specific inline rendering failed');
    config.targetToNativeStyle = 'inherit';
    refreshReplacementDisplay(learning);
    if (learning.textContent !== '透镜(lens)' || learning.hasAttribute('tabindex')) throw new Error('style change failed');
    function makeShadow(parent, tag) {
      const el = document.createElement(tag);
      parent.append(el);
      return el.attachShadow({ mode: 'open' });
    }
    const top = makeShadow(document.body, 'bili-comments');
    const thread = makeShadow(top, 'bili-comment-thread-renderer');
    const content = makeShadow(makeShadow(thread, 'bili-comment-renderer'), 'bili-rich-text');
    const reply = makeShadow(makeShadow(thread, 'bili-comment-reply-renderer'), 'bili-rich-text');
    content.innerHTML = '<span id="contents">学习<b>光学</b></span>';
    reply.append('光学');
    const roots = [];
    const found = findTextContainers(document.body, root => roots.push(root));
    const before = found.map(getTextContent);
    const word = { original: '光学', translation: 'optics' };
    const queryAnchor = found[0].firstChild;
    const counts = found.map(element => applyReplacements(element, [word], true));
    const snapshots = found.map(getTextContent);
    const wrappers = queryPageElements('.vocabmeld-translated');
    const protectedWords = document.querySelectorAll('rich-textarea .vocabmeld-translated, code .vocabmeld-translated, button .vocabmeld-translated, .hidden .vocabmeld-translated');
    restoreAllSameWord('光学');
    const retainedReference = found[0].firstChild === queryAnchor && found[0].childNodes.length === 1;
    const updated = '新版本的光学说明。';
    applyReplacements(found[0], [word], true);
    const changes = new MutationObserver(() => {});
    changes.observe(found[0], { characterData: true, subtree: true });
    queryAnchor.data = updated;
    changes.takeRecords().forEach(repairRewrittenText);
    changes.disconnect();
    const afterUpdate = getTextContent(found[0]);
    queryAnchor.data = before[0];
    applyReplacements(found[0], [word], true);
    changes.observe(found[0], { characterData: true, subtree: true });
    queryAnchor.appendData(' more');
    changes.takeRecords().forEach(repairRewrittenText);
    changes.disconnect();
    const afterAppend = getTextContent(found[0]);
    queryAnchor.data = before[0];
    return { retainedReference, afterUpdate, afterAppend, before, counts, snapshots, wrapperCount: wrappers.length, rootCount: roots.length,
      protectedCount: protectedWords.length, after: found.map(getTextContent),
      remaining: queryPageElements('.vocabmeld-translated').length };
  };
  const run = 'try { document.querySelector("output").textContent = JSON.stringify((' + checks.toString() +
    ')()); } catch (e) { document.querySelector("output").textContent = String(e.stack || e); }';
  const script = source.slice(0, startup) + run + '\n})();';
  const html = '<!doctype html><meta charset="utf-8"><title>DOM regression</title><style>.hidden { display: none } strong { display: contents }</style>' +
    '<user-query><user-query-content><span class="query-text-line">什么是光学？</span></user-query-content></user-query>' +
    '<model-response><message-content><div class="markdown markdown-main-panel"><p>学习<strong>光学</strong>。' +
    '<code><span>光学</span></code><span class="hidden">光学</span></p></div></message-content></model-response>' +
    '<rich-textarea><div contenteditable="true"><p>光学</p></div></rich-textarea><button><span>光学</span></button>' +
    '<output data-vocabmeld-ui></output><script>' + script.replace(/<\/script/gi, '<\\/script') + '</script>';
  const page = path.join(temp, 'test.html');
  fs.writeFileSync(page, html);
  const result = spawnSync(browser, [
    '--headless', '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--no-first-run',
    '--user-data-dir=' + path.join(temp, 'profile'), '--dump-dom', pathToFileURL(page).href
  ], { encoding: 'utf8', maxBuffer: 4_000_000, timeout: 30000, windowsHide: true });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const output = result.stdout.match(/<output data-vocabmeld-ui="">([^<]*)<\/output>/)?.[1];
  assert.ok(output && output.startsWith('{'), output || result.stderr);
  const data = JSON.parse(output);
  assert.deepEqual(data.before, ['什么是光学？', '学习光学。', '学习光学', '光学']);
  assert.deepEqual(data.counts, [1, 1, 1, 1]);
  assert.equal(data.retainedReference, true);
  assert.equal(data.afterUpdate, '新版本的光学说明。');
  assert.equal(data.afterAppend, '什么是光学？ more');
  assert.deepEqual(data.snapshots, data.before);
  assert.equal(data.wrapperCount, 4);
  assert.equal(data.rootCount, 6);
  assert.equal(data.protectedCount, 0);
  assert.deepEqual(data.after, data.before);
  assert.equal(data.remaining, 0);
});
