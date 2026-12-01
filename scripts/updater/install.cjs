// Run once from this checkout with Node.js on Windows. Installs for the current user.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

function install() {
  if (process.platform !== 'win32') throw new Error('此更新助手用于 Windows 版 Edge。');
  const repo = fs.realpathSync(path.resolve(__dirname, '../..'));
  const git = execFileSync('where.exe', ['git.exe'], { encoding: 'utf8' }).trim().split(/\r?\n/)[0];
  const root = execFileSync(git, ['rev-parse', '--show-toplevel'], { cwd: repo, encoding: 'utf8' }).trim();
  if (path.resolve(root).toLowerCase() !== repo.toLowerCase()) throw new Error('请从 VocabMeld 的 Git 工作目录运行。');
  const branch = execFileSync(git, ['symbolic-ref', '--short', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  const id = [...crypto.createHash('sha256').update(repo, 'utf16le').digest('hex').slice(0, 32)]
    .map(digit => String.fromCharCode(97 + parseInt(digit, 16))).join('');
  const origin = 'chrome-extension://' + id + '/';
  const home = path.join(process.env.LOCALAPPDATA, 'VocabMeld', 'Updater', id);
  const emptyHooks = path.join(home, 'empty-hooks');
  fs.mkdirSync(emptyHooks, { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'host.cjs'), path.join(home, 'host.cjs'));
  const save = (file, value) => fs.writeFileSync(path.join(home, file), JSON.stringify(value, null, 2));
  save('config.json', { repo, branch, git, emptyHooks, origin });
  // cmd launchers are supported by Chromium native messaging on Windows.
  const launcher = path.join(home, 'launch.cmd');
  fs.writeFileSync(launcher, '@echo off\r\nsetlocal DisableDelayedExpansion\r\n"' +
    process.execPath.replaceAll('%', '%%') + '" "%~dp0host.cjs" "%~1"\r\n');
  const name = 'org.vocabmeld.github_updater';
  const manifest = path.join(home, 'native-host.json');
  save('native-host.json', {
    name, description: 'VocabMeld GitHub updater', path: launcher,
    type: 'stdio', allowed_origins: [origin]
  });
  execFileSync('reg.exe', ['ADD', 'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\' + name,
    '/ve', '/t', 'REG_SZ', '/d', manifest, '/f'], { windowsHide: true });
  console.log('已为当前用户的 Edge 安装更新助手。扩展 ID ' + id);
}

try { install(); } catch (error) { console.error(error.message); process.exitCode = 1; }
