const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { integrate } = require('../scripts/updater/host.cjs');

function fixture(t, conflict = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocabmeld-update-test-'));
  t.after(() => {
    if (path.dirname(dir) === os.tmpdir() && path.basename(dir).startsWith('vocabmeld-update-test-'))
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const repo = path.join(dir, 'repo'), emptyHooks = path.join(dir, 'hooks');
  fs.mkdirSync(repo); fs.mkdirSync(emptyHooks);
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=' + emptyHooks, ...args],
    { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  const write = (file, data) => fs.writeFileSync(path.join(repo, file), data);
  const manifest = { manifest_version: 3, name: 'VocabMeld', version: '1.0.0', permissions: ['storage'],
    background: { service_worker: 'service.js' }, options_ui: { page: 'options.html' },
    action: { default_popup: 'popup.html' }, content_scripts: [{ js: ['content.js'] }] };
  function setVersions(version) {
    write('manifest.json', JSON.stringify({ ...manifest, version }, null, 2) + '\n');
    write('package.json', JSON.stringify({ name: 'vocabmeld', version }, null, 2) + '\n');
  }
  const commit = message => { git('add', '.'); git('commit', '--quiet', '-m', message); };
  git('init', '--quiet', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
  git('config', 'user.name', 'Updater Test'); git('config', 'user.email', 'test@localhost');
  git('config', 'commit.gpgSign', 'false');
  setVersions('1.0.0');
  for (const file of ['service.js', 'popup.html', 'options.html', 'content.js']) write(file, 'base\n');
  commit('base');
  git('branch', 'custom');
  setVersions('1.1.0'); write('feature.js', 'upstream feature\n');
  if (conflict) write('content.js', 'upstream edit\n');
  commit('upstream');
  const incoming = git('rev-parse', 'HEAD');
  git('switch', '--quiet', 'custom');
  manifest.permissions.push('nativeMessaging');
  setVersions('1.4.0'); write('content.js', 'local Gemini translation\n'); commit('custom');
  return { config: { repo, branch: 'custom', git: 'git', emptyHooks }, git, write, incoming };
}

test('upstream changes and independent version bumps merge into the existing custom installation', t => {
  const { config, git, incoming } = fixture(t);
  const oldHead = git('rev-parse', 'HEAD');
  assert.equal(integrate(config, incoming).status, 'updated');
  const head = git('rev-parse', 'HEAD');
  assert.deepEqual(git('show', '-s', '--format=%P', head).split(' '), [oldHead, incoming]);
  assert.equal(git('show', 'HEAD:content.js'), 'local Gemini translation');
  assert.equal(git('show', 'HEAD:feature.js'), 'upstream feature');
  assert.equal(JSON.parse(git('show', 'HEAD:manifest.json')).version, '1.4.0');
  assert.equal(integrate(config, incoming).status, 'current');
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('status', '--porcelain'), '');
});

test('a conflicting upstream edit leaves the active checkout and branch untouched', t => {
  const { config, git, incoming } = fixture(t, true);
  const head = git('rev-parse', 'HEAD');
  assert.throws(() => integrate(config, incoming), /content\.js.*冲突/);
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('status', '--porcelain'), '');
  assert.equal((git('worktree', 'list', '--porcelain').match(/^worktree /gm) || []).length, 1);
});

test('a new version published on the fork installs the exact published commit', t => {
  const { config, git, write } = fixture(t);
  git('switch', '--quiet', '-c', 'next-release');
  write('feature.js', 'published update\n');
  git('add', 'feature.js'); git('commit', '-q', '-m', 'personal release');
  const published = git('rev-parse', 'HEAD');
  git('switch', '--quiet', 'custom');
  assert.equal(integrate(config, published).status, 'updated');
  assert.equal(git('rev-parse', 'HEAD'), published);
  assert.equal(git('status', '--porcelain'), '');
});

test('an uncommitted edit is preserved when an upstream update exists', t => {
  const { config, git, write, incoming } = fixture(t);
  const head = git('rev-parse', 'HEAD');
  write('new-notes.txt', 'still editing');
  assert.throws(() => integrate(config, incoming), /尚未提交/);
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(fs.readFileSync(path.join(config.repo, 'new-notes.txt'), 'utf8'), 'still editing');
});
