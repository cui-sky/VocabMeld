const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const upstream = 'https://github.com/cui-sky/VocabMeld.git';
const upstreamBranch = 'refs/heads/main';

function run(config, cwd, args, allowed = [0]) {
  const result = spawnSync(config.git, [
    '-c', 'core.hooksPath=' + config.emptyHooks,
    '-c', 'user.name=VocabMeld Updater', '-c', 'user.email=updater@localhost',
    '-c', 'commit.gpgSign=false', '-c', 'submodule.recurse=false',
    ...args
  ], {
    cwd, encoding: 'utf8', windowsHide: true, timeout: 60000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }
  });
  if (result.error || !allowed.includes(result.status)) {
    // Git diagnostics can contain credentials from a user's proxy configuration.
    if (args.includes('fetch')) throw new Error('无法读取 cui-sky/VocabMeld 的 main 分支，请检查 GitHub 连接和仓库访问权限。');
    throw new Error('Git 未能完成 ' + args[0] + '。请检查工作目录后重试。');
  }
  return { code: result.status, output: result.stdout };
}

function higherVersion(a, b) {
  const parts = v => {
    if (!/^\d+(\.\d+){0,3}$/.test(v)) throw new Error('版本号无效，已保留当前安装。');
    return v.split('.').map(Number);
  };
  const left = parts(a), right = parts(b);
  for (let i = 0; i < 4; i++) {
    const difference = (left[i] || 0) - (right[i] || 0);
    if (difference) return difference > 0 ? a : b;
  }
  return a;
}

// Both branches may bump version while changing different manifest fields.
// Normalize only the root version, then let Git resolve every other line.
function mergeVersionFile(config, stage, scratch, file) {
  if (file !== 'manifest.json' && file !== 'package.json') return false;
  const texts = [1, 2, 3].map(index => run(config, stage, ['show', ':' + index + ':' + file], [0, 128]));
  if (texts.some(t => t.code !== 0)) return false;
  const version = higherVersion(JSON.parse(texts[1].output).version, JSON.parse(texts[2].output).version);
  const files = texts.map(({ output }, index) => {
    const doc = JSON.parse(output);
    doc.version = version;
    const filename = path.join(scratch, String(index) + '.json');
    fs.writeFileSync(filename, JSON.stringify(doc, null, 2) + '\n');
    return filename;
  });
  const merged = run(config, stage, ['merge-file', '-p', files[1], files[0], files[2]], [0, 1]);
  if (merged.code) return false;
  JSON.parse(merged.output);
  fs.writeFileSync(path.join(stage, file), merged.output);
  run(config, stage, ['add', '--', file]);
  return true;
}

function assertInstallReady(config, expected) {
  const { repo, branch } = config;
  const git = args => run(config, repo, args).output.trim();
  if (git(['symbolic-ref', '--short', 'HEAD']) !== branch || git(['rev-parse', 'HEAD']) !== expected)
    throw new Error('当前分支或提交已改变，请回到安装时的分支再试。');
  if (git(['status', '--porcelain=v1', '--untracked-files=normal']))
    throw new Error('本机项目有尚未提交的改动。请先保存并提交，再从 GitHub 更新。');
  for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer', 'BISECT_START']) {
    if (fs.existsSync(path.resolve(repo, git(['rev-parse', '--git-path', name]))))
      throw new Error('本机有尚未结束的 Git 操作，完成后可重试。');
  }
}

function integrate(config, incoming) {
  const repo = config.repo;
  const git = args => run(config, repo, args).output.trim();
  const head = git(['rev-parse', 'HEAD']);
  if (run(config, repo, ['merge-base', '--is-ancestor', incoming, head], [0, 1]).code === 0)
    return { status: 'current', upstream: incoming.slice(0, 7), installed: head.slice(0, 7) };
  assertInstallReady(config, head);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'vocabmeld-update-'));
  const stage = path.join(scratch, 'checkout');
  let attached = false;
  try {
    run(config, repo, ['worktree', 'add', '--quiet', '--detach', stage, head]);
    attached = true;
    const merge = run(config, stage, ['merge', '--no-commit', '--ff', incoming], [0, 1]);
    if (merge.code) {
      const conflicts = run(config, stage, ['diff', '--name-only', '--diff-filter=U', '-z']).output.split('\0').filter(Boolean);
      if (!conflicts.length) throw new Error('Git 合并未完成，当前安装已保留。');
      for (const file of conflicts) {
        if (!mergeVersionFile(config, stage, scratch, file))
          throw new Error('上游改动和本机的 ' + file + ' 有冲突。当前版本已保留，需要手动合并。');
      }
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(stage, 'manifest.json'), 'utf8'));
    if (manifest.manifest_version !== 3 || !manifest.permissions?.includes('nativeMessaging') ||
        !manifest.background?.service_worker || !manifest.options_ui?.page)
      throw new Error('合并后的扩展缺少更新所需配置，已保留当前版本。');
    const files = [manifest.background.service_worker, manifest.options_ui.page, manifest.action.default_popup,
      ...manifest.content_scripts.flatMap(script => [...script.js, ...(script.css || [])])];
    for (const file of files) {
      const resolved = path.resolve(stage, file);
      if (!resolved.startsWith(stage + path.sep) || !fs.statSync(resolved, { throwIfNoEntry: false })?.isFile())
        throw new Error('更新中缺少扩展文件，已保留当前版本。');
    }
    let candidate = run(config, stage, ['rev-parse', 'HEAD']).output.trim();
    if (candidate !== incoming) {
      run(config, stage, ['commit', '--quiet', '-m', 'Merge GitHub update ' + incoming.slice(0, 10)]);
      candidate = run(config, stage, ['rev-parse', 'HEAD']).output.trim();
    }
    assertInstallReady(config, head);
    run(config, repo, ['merge', '--ff-only', '--no-overwrite-ignore', candidate]);
    return { status: 'updated', upstream: incoming.slice(0, 7), installed: candidate.slice(0, 7) };
  } finally {
    // Only this invocation's generated checkout/temp files are removed.
    if (path.dirname(scratch) === os.tmpdir() && path.basename(scratch).startsWith('vocabmeld-update-')) {
      try {
        if (attached) run(config, repo, ['worktree', 'remove', '--force', stage]);
        fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
      } catch (error) { process.stderr.write('临时工作目录清理失败：' + error.message + '\n'); }
    }
  }
}

async function update(config) {
  const tag = crypto.createHash('sha256').update(path.resolve(config.repo).toLowerCase()).digest('hex').slice(0, 24);
  const lock = net.createServer(socket => socket.destroy());
  await new Promise((resolve, reject) => {
    lock.once('error', () => reject(new Error('另一个更新正在运行，请稍后重试。')));
    lock.listen('\\\\.\\pipe\\vocabmeld-update-' + tag, resolve);
  });
  try {
    // Keep the update source fixed. Neither a web page nor the extension can
    // supply a remote, a shell command, a local path, or a Git revision.
    const ref = 'refs/vocabmeld-updater/cui-sky/main';
    run(config, config.repo, ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always',
      'fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', upstream, upstreamBranch + ':' + ref]);
    const incoming = run(config, config.repo, ['rev-parse', '--verify', ref + '^{commit}']).output.trim();
    return integrate(config, incoming);
  } finally {
    lock.close();
  }
}

async function readMessage() {
  let data = Buffer.alloc(0);
  for await (const chunk of process.stdin) {
    data = Buffer.concat([data, chunk]);
    if (data.length < 4) continue;
    const length = data.readUInt32LE();
    if (length > 1024 || data.length > length + 4) throw new Error('无效的更新请求。');
    if (data.length === length + 4) return JSON.parse(data.subarray(4).toString('utf8'));
  }
  throw new Error('更新请求不完整。');
}

function respond(value) {
  const payload = Buffer.from(JSON.stringify(value));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(payload.length);
  process.stdout.write(Buffer.concat([size, payload]));
}

async function main() {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
  if (process.argv[2] !== config.origin) throw new Error('扩展标识与安装记录不一致。');
  const message = await readMessage();
  if (message?.action !== 'update' || Object.keys(message).length !== 1) throw new Error('不支持此更新请求。');
  respond(await update(config));
}

if (require.main === module) main().catch(error => respond({ status: 'error', message: error.message }));
module.exports = { integrate };
