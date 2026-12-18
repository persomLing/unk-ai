import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, relative, resolve } from 'node:path';
import { unzipSync } from 'fflate';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const versionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const jsonFile = path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));

function git(args, cwd = root) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
}

// Inspect each outgoing commit, including changes reverted in a later commit.
const privateDocTerms = 'ecommerce-studio|/ecom([^a-z]|$)|电商图文工作台';
export function assertPublicHistory(runGit = git) {
  const log = ['log', '--full-history', '-m', '-1', '--format=%h'];
  const outgoing = ['HEAD', '--not', '--remotes=origin', '--'];
  const blocked = runGit([...log, ...outgoing, 'src/plugins', 'output/workbench', 'dist', '*.zip'])
    || runGit([...log, '-G' + privateDocTerms, ...outgoing, 'README.md', 'CHANGELOG.md', 'docs/USER-GUIDE.md', 'docs/USER-GUIDE.html']);
  if (blocked) throw new Error('待推送提交 ' + blocked + ' 含本机私有插件、构建产物或私有插件文档。请用独立的公开提交历史发布。');
}

function checkPublicDocument(text) {
  if (new RegExp(privateDocTerms, 'i').test(text)) throw new Error('发布说明或操作手册中含有本机工作台资料。');
}

export function parseRepositoryUrl(remote, host, label) {
  const escaped = host.replaceAll('.', '\\.');
  const pattern = new RegExp('^(?:https:\\/\\/' + escaped + '\\/|git@' + escaped + ':)([\\w.-]+)\\/([\\w.-]+?)(?:\\.git)?\\/?$');
  const match = String(remote).match(pattern);
  if (!match || match.slice(1).some(part => part === '.' || part === '..')) throw new Error(label + '。');
  return match[1] + '/' + match[2];
}

export function githubRepository(remote) {
  return parseRepositoryUrl(remote, 'github.com', '发布仅支持明确的 GitHub 仓库地址');
}

export function giteeRepository(remote) {
  return parseRepositoryUrl(remote, 'gitee.com', 'Gitee 发布仅支持明确的 Gitee 仓库地址');
}

export function readGiteeToken(env = process.env) {
  const direct = env.GITEE_TOKEN?.trim();
  if (direct) return direct;
  if (process.platform === 'win32') {
    try {
      const value = execFileSync('powershell', ['-NoProfile', '-Command', "[Environment]::GetEnvironmentVariable('GITEE_TOKEN','User')"], {
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (value) return value;
    } catch { /* Treat unreadable user environment variable as absent. */ }
  }
  return '';
}

export function releaseNotes(markdown, version) {
  if (!versionPattern.test(version)) throw new Error('版本号必须为 X.Y.Z。');
  const headings = [...markdown.matchAll(/^## (\d+\.\d+\.\d+) [—-] (\d{4}-\d{2}-\d{2})\s*$/gm)];
  const matches = headings.filter(heading => heading[1] === version);
  if (matches.length !== 1) throw new Error('CHANGELOG 必须有且只有一段当前版本的更新说明。');
  const heading = matches[0], next = headings.find(item => item.index > heading.index);
  const body = markdown.slice(heading.index + heading[0].length, next?.index ?? markdown.length).trim();
  if (!body || !/^-\s+\S/m.test(body)) throw new Error('当前版本的更新说明不能为空。');
  return { date: heading[2], body };
}

export function prepareReleaseFiles(cwd = root, { skipGuide = false } = {}) {
  const metadata = jsonFile(resolve(cwd, 'package.json'));
  const manifest = jsonFile(resolve(cwd, 'manifest.json'));
  const lock = jsonFile(resolve(cwd, 'package-lock.json'));
  const version = metadata.version;
  if (!versionPattern.test(version) || [manifest.version, lock.version, lock.packages?.['']?.version].some(value => value !== version)) {
    throw new Error('manifest、package 和锁文件版本必须一致。');
  }
  if (!skipGuide) {
    const guide = readFileSync(resolve(cwd, 'docs/USER-GUIDE.html'), 'utf8');
    checkPublicDocument(guide);
    const guideVersion = guide.match(/适用版本：(\d+\.\d+\.\d+)/)?.[1];
    if (guideVersion !== version) throw new Error('请先更新操作手册并运行 npm run docs:build。');
  }
  const section = releaseNotes(readFileSync(resolve(cwd, 'CHANGELOG.md'), 'utf8'), version);
  checkPublicDocument(section.body);
  const guideNote = skipGuide ? '' : '包内 `USER-GUIDE.html` 可离线阅读。';
  const notes = '# UNK AI v' + version + '\n\n' + section.body + '\n\n## 安装与更新\n\n'
    + '下载并解压 `unk-ai-v' + version + '.zip`，在 Chrome 扩展管理页加载直接包含 `manifest.json` 的目录。'
    + '更新时替换扩展程序文件、重新加载扩展并重开侧栏。' + guideNote + '\n';
  const output = resolve(cwd, 'output');
  mkdirSync(output, { recursive: true });
  const notesPath = resolve(output, 'release-notes-v' + version + '.md');
  writeFileSync(notesPath, notes, 'utf8');
  return { version, tag: 'v' + version, date: section.date, notes, notesPath };
}

export function validatePackage(packagePath, report, version, commit) {
  if (report?.version !== version || report.commit !== commit || !report.manifestAtRoot
    || !(report.allBuildFilesEqualDist || report.allFilesEqualDist)) throw new Error('版本包校验记录与当前版本、提交不匹配。');
  const bytes = readFileSync(packagePath);
  if (bytes.length !== report.bytes || digest(bytes) !== report.sha256) throw new Error('版本包的大小或 SHA-256 与校验记录不同。');
  return { path: packagePath, name: basename(packagePath), bytes: bytes.length, sha256: report.sha256 };
}

/** A cached ZIP must still contain exactly this build and its current documentation. */
export function assertPublicPackage(cwd, bytes, { version, commit, notes, skipGuide = false }) {
  const dist = resolve(cwd, 'dist');
  const scope = jsonFile(resolve(dist, 'assets/build-scope.json'));
  if (scope.version !== 1 || scope.scope !== 'public') throw new Error('只能发布公开构建。');
  const entries = new Map(Object.entries(unzipSync(bytes)));
  function verify(name, expected) {
    const actual = entries.get(name);
    if (!actual || digest(actual) !== digest(expected)) throw new Error('版本包与当前公开构建不一致，文件 ' + name);
    entries.delete(name);
  }
  for (const file of readdirSync(dist, { recursive: true, withFileTypes: true })) {
    if (file.isDirectory()) continue;
    if (!file.isFile()) throw new Error('公开构建中存在非常规文件。');
    const path = resolve(file.parentPath, file.name);
    verify(relative(dist, path).replaceAll('\\', '/'), readFileSync(path));
  }
  verify('RELEASE-NOTES.md', notes);
  if (!skipGuide) verify('USER-GUIDE.html', readFileSync(resolve(cwd, 'docs/USER-GUIDE.html')));
  const info = JSON.parse(Buffer.from(entries.get('RELEASE-INFO.json') ?? []).toString('utf8'));
  if (entries.size !== 1 || info.version !== version || info.commit !== commit) throw new Error('版本包包含额外文件或版本信息不匹配。');
}

export function createGitHubClient({ token, fetchImpl = fetch } = {}) {
  if (!token) throw new Error('GitHub 登录凭据不可用。');
  async function request(url, { method = 'GET', body, binary = false, missingOkay = false } = {}) {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || !['api.github.com', 'uploads.github.com'].includes(parsed.hostname)) throw new Error('无效的 GitHub 发布地址。');
    const response = await fetchImpl(url, { method, redirect: 'error',
      signal: AbortSignal.timeout(binary ? 120000 : 30000),
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'unk-ai-release',
        ...(body ? { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' } : {}) },
      ...(body ? { body: binary ? body : JSON.stringify(body) } : {}) });
    if (missingOkay && response.status === 404) return null;
    if (!response.ok) throw new Error('GitHub 发布请求失败（HTTP ' + response.status + '）。');
    return response.json();
  }
  return {
    json: (path, options) => request('https://api.github.com' + path, options),
    upload: (repository, releaseId, name, bytes) => request('https://uploads.github.com/repos/' + repository
      + '/releases/' + releaseId + '/assets?name=' + encodeURIComponent(name), { method: 'POST', body: bytes, binary: true }),
  };
}

/** Read the configured Git helper into memory; credentials never enter logs or artifacts. */
export function authenticatedGitHubClient(remote, cwd = root) {
  githubRepository(remote);
  let token;
  try {
    const credential = execFileSync('git', ['credential', 'fill'], { cwd, encoding: 'utf8', windowsHide: true,
      input: 'url=https://github.com/' + githubRepository(remote) + '.git\n\n', stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' } });
    token = credential.split(/\r?\n/).find(line => line.startsWith('password='))?.slice(9);
  } catch { /* Report only the missing login, never helper output. */ }
  return createGitHubClient({ token });
}

function readReleaseAssets(assets) {
  const files = assets.map(path => {
    const bytes = readFileSync(path), name = basename(path);
    if (!/^[\w.-]+$/.test(name)) throw new Error('无效的版本资产文件名。');
    return { name, bytes, sha256: digest(bytes) };
  });
  if (new Set(files.map(file => file.name)).size !== files.length) throw new Error('版本资产不能同名。');
  return files;
}

export function createGiteeClient({ token, fetchImpl = fetch } = {}) {
  if (!token) throw new Error('Gitee 登录凭据不可用。');
  async function request(url, { method = 'GET', body, form, missingOkay = false, timeoutMs = 30000 } = {}) {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'gitee.com' || !parsed.pathname.startsWith('/api/v5/')) {
      throw new Error('无效的 Gitee 发布地址。');
    }
    const headers = { Authorization: 'Bearer ' + token, 'User-Agent': 'unk-ai-release' };
    let payload;
    if (form) {
      payload = form;
    } else if (body) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify({ ...body, access_token: token });
    }
    const response = await fetchImpl(url, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers,
      ...(payload !== undefined ? { body: payload } : {}),
    });
    if (missingOkay && response.status === 404) return null;
    if (!response.ok) throw new Error('Gitee 发布请求失败（HTTP ' + response.status + '）。');
    return response.json();
  }
  return {
    json: (path, options) => request('https://gitee.com/api/v5' + path, options),
    async downloadHash(url, expectedBytes) {
      const signal = AbortSignal.timeout(180000);
      for (let hop = 0; hop <= 5; ++hop) {
        const target = new URL(url);
        if (target.protocol !== 'https:' || target.port || target.username || target.password
          || !(target.hostname === 'gitee.com' || target.hostname.endsWith('.gitee.com'))) {
          throw new Error('不受信任的下载地址。');
        }
        // Public asset requests must never inherit the API bearer token.
        const response = await fetchImpl(target.href, { redirect: 'manual', credentials: 'omit', signal });
        if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
          await response.body?.cancel();
          url = new URL(response.headers.get('location'), target).href;
          continue;
        }
        if (!response.ok || !response.body) throw new Error('无法读取远端附件。');
        const hash = createHash('sha256');
        let size = 0;
        for await (const chunk of response.body) {
          size += chunk.length;
          if (size > expectedBytes) throw new Error('远端文件过大。');
          hash.update(chunk);
        }
        if (size !== expectedBytes) throw new Error('远端文件大小不符。');
        return hash.digest('hex');
      }
      throw new Error('下载重定向次数过多。');
    },
    upload: (repository, releaseId, name, bytes) => {
      const form = new FormData();
      form.append('access_token', token);
      form.append('file', new Blob([bytes]), name);
      return request('https://gitee.com/api/v5/repos/' + repository + '/releases/' + releaseId + '/attach_files', {
        method: 'POST',
        form,
        timeoutMs: 180000,
      });
    },
  };
}

async function verifyGiteeAsset(client, repository, tag, file, asset) {
  const failure = 'Gitee 资产校验失败，已停止发布 ' + file.name;
  if ((asset?.name && asset.name !== file.name)
    || (asset?.size != null && Number(asset.size) !== file.bytes.length)) throw new Error(failure);
  let remote = asset?.digest || asset?.sha256;
  if (!remote) {
    const base = 'https://gitee.com/' + repository;
    const canonical = base + '/releases/download/' + tag + '/' + encodeURIComponent(file.name);
    const url = asset?.browser_download_url || canonical;
    try {
      const target = new URL(url);
      if (url !== canonical && !target.href.startsWith(base + '/attach_files/')) throw new Error();
      remote = await client.downloadHash(url, file.bytes.length);
    } catch {
      throw new Error(failure + '（未能核验远端内容）');
    }
  }
  if (String(remote).toLowerCase().replace(/^sha256:/, '') !== file.sha256) throw new Error(failure);
}

export async function publishGiteeRelease({ client, repository, tag, commit, notes, assets, defaultBranch = 'main',
  progress = () => {} }) {
  giteeRepository('https://gitee.com/' + repository);
  if (!/^v\d+\.\d+\.\d+$/.test(tag) || !/^[a-f0-9]{40}$/.test(commit) || !notes?.trim() || !assets?.length) {
    throw new Error('Gitee 发布信息不完整。');
  }
  const files = readReleaseAssets(assets);
  const repoPath = '/repos/' + repository;
  let release = await client.json(repoPath + '/releases/tags/' + encodeURIComponent(tag), { missingOkay: true });
  const updating = Boolean(release);
  if (!release) {
    const body = { tag_name: tag, target_commitish: commit, name: 'UNK AI ' + tag, body: notes, prerelease: false };
    try {
      release = await client.json(repoPath + '/releases', { method: 'POST', body });
    } catch (error) {
      if (commit === defaultBranch) throw error;
      release = await client.json(repoPath + '/releases', { method: 'POST', body: { ...body, target_commitish: defaultBranch } });
    }
  }
  if (!Number.isSafeInteger(release?.id) || release.id <= 0) throw new Error('Gitee 未返回有效的 Release。');
  const existingList = await client.json(repoPath + '/releases/' + release.id + '/attach_files?per_page=100');
  if (!Array.isArray(existingList) || existingList.length >= 100 || existingList.some(item => !item?.name)) {
    throw new Error('Gitee 资产清单不完整，无法校验。');
  }
  const missing = [];
  for (const file of files) {
    const matches = existingList.filter(item => item.name === file.name);
    if (matches.length > 1) throw new Error('Gitee 资产校验失败，存在同名文件 ' + file.name);
    if (!matches.length) { missing.push(file); continue; }
    await verifyGiteeAsset(client, repository, tag, file, matches[0]);
    progress('Gitee 已核验并保留 ' + file.name);
  }
  for (const file of missing) {
    progress('Gitee 上传 ' + file.name);
    const uploaded = await client.upload(repository, release.id, file.name, file.bytes);
    await verifyGiteeAsset(client, repository, tag, file, uploaded);
  }
  if (updating) {
    await client.json(repoPath + '/releases/' + release.id, {
      method: 'PATCH',
      body: { tag_name: tag, name: 'UNK AI ' + tag, body: notes, prerelease: false },
    });
  }
  return {
    tag,
    commit,
    url: 'https://gitee.com/' + repository + '/releases/tag/' + tag,
    assets: files.map(file => ({ name: file.name, bytes: file.bytes.length, sha256: file.sha256 })),
  };
}

export async function publishGitHubRelease({ client, repository, tag, commit, notes, assets, latest = true,
  progress = () => {} }) {
  githubRepository('https://github.com/' + repository);
  if (!/^v\d+\.\d+\.\d+$/.test(tag) || !/^[a-f0-9]{40}$/.test(commit) || !notes?.trim() || !assets?.length) throw new Error('发布信息不完整。');
  const repoPath = '/repos/' + repository;
  const reference = await client.json(repoPath + '/git/ref/tags/' + tag);
  let object = reference.object;
  for (let depth = 0; object?.type === 'tag' && depth < 5; depth++) {
    if (!/^[a-f0-9]{40}$/.test(object.sha)) throw new Error('无效的远端 tag。');
    object = (await client.json(repoPath + '/git/tags/' + object.sha)).object;
  }
  if (object?.type !== 'commit' || object.sha !== commit) throw new Error('远端 tag 未指向待发布的提交。');
  // Hash every local artifact before creating a draft or changing a release.
  const files = readReleaseAssets(assets);
  let release = await client.json(repoPath + '/releases/tags/' + tag, { missingOkay: true });
  // Drafts may be absent from the by-tag endpoint; retry the same draft safely.
  if (!release) release = (await client.json(repoPath + '/releases?per_page=100')).find(item => item.tag_name === tag);
  if (!release) release = await client.json(repoPath + '/releases', { method: 'POST', body: {
    tag_name: tag, target_commitish: commit, name: 'UNK AI ' + tag, body: notes, draft: true, prerelease: false,
  } });
  if (!Number.isSafeInteger(release.id) || release.id <= 0) throw new Error('GitHub 未返回有效的 Release。');
  for (const file of files) {
    const existing = (release.assets || []).find(asset => asset.name === file.name);
    progress((existing ? '核对 ' : '上传 ') + file.name);
    const asset = existing || await client.upload(repository, release.id, file.name, file.bytes);
    if (asset.size !== file.bytes.length || asset.digest !== 'sha256:' + file.sha256) {
      throw new Error('GitHub 资产校验不匹配：' + file.name + '。保留现有资产，请核对后重试。');
    }
  }
  const published = await client.json(repoPath + '/releases/' + release.id, { method: 'PATCH', body: {
    name: 'UNK AI ' + tag, body: notes, draft: false, prerelease: false, make_latest: latest ? 'true' : 'false',
  } });
  if (published.draft || published.tag_name !== tag) throw new Error('Release 尚未确认发布成功。');
  return { tag, commit, url: published.html_url, assets: files.map(file => ({ name: file.name, bytes: file.bytes.length, sha256: file.sha256 })) };
}

async function releaseCurrent({ skipGuide } = {}) {
  if (git(['status', '--porcelain'])) throw new Error('请先提交本次版本代码，再运行 npm run release。');
  assertPublicHistory();
  const prepared = prepareReleaseFiles(root, { skipGuide });
  const commit = git(['rev-parse', 'HEAD']);
  const branch = git(['branch', '--show-current']);
  if (!branch) throw new Error('请在明确的发布分支上运行。');
  const remote = git(['remote', 'get-url', 'origin']);
  const repository = githubRepository(remote);
  const existingTag = git(['tag', '--list', prepared.tag])
    ? git(['rev-parse', '--verify', 'refs/tags/' + prepared.tag + '^{commit}']) : null;
  if (existingTag && existingTag !== commit) throw new Error('该版本 tag 已绑定其他提交，请递增版本号。');
  console.log('检查版本 ' + prepared.version + '（' + commit.slice(0, 7) + '）');
  if (process.platform === 'win32') execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm run check:release'], { cwd: root, stdio: 'inherit', windowsHide: true });
  else execFileSync('npm', ['run', 'check:release'], { cwd: root, stdio: 'inherit' });
  if (git(['status', '--porcelain']) || git(['rev-parse', 'HEAD']) !== commit) throw new Error('检查期间源码或提交发生变化，请重新提交并发布。');
  writeFileSync(resolve(root, 'output/release-check-v' + prepared.version + '.json'), JSON.stringify({
    version: prepared.version, commit, command: 'npm run check:release', passed: true, completedAt: new Date().toISOString(),
  }, null, 2) + '\n');
  const packagePath = resolve(root, 'unk-ai-v' + prepared.version + '.zip');
  const reportPath = resolve(root, 'output/package-v' + prepared.version + '-validation.json');
  if (!existsSync(packagePath)) {
    const packageArgs = ['-NoProfile', '-File', resolve(root, 'scripts/package-release.ps1')];
    if (skipGuide) packageArgs.push('-SkipGuide');
    try {
      execFileSync('pwsh', packageArgs, { cwd: root, stdio: 'inherit', windowsHide: true });
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      execFileSync('powershell', packageArgs, { cwd: root, stdio: 'inherit', windowsHide: true });
    }
  }
  const packageReport = jsonFile(reportPath);
  const packageInfo = validatePackage(packagePath, packageReport, prepared.version, commit);
  assertPublicPackage(root, readFileSync(packagePath), { ...prepared, commit, skipGuide });
  if (packageReport.releaseFiles?.includes('USER-GUIDE.html') !== !skipGuide) {
    throw new Error('版本包内的操作手册与发布选项不符。');
  }
  const checksum = resolve(root, 'output/unk-ai-v' + prepared.version + '.sha256');
  const assets = [packagePath, checksum];
  let checksumContents = packageInfo.sha256 + '  ' + basename(packagePath) + '\n';
  if (!skipGuide) {
    const guidePath = resolve(root, 'output/unk-ai-v' + prepared.version + '-user-guide.html');
    const guideBytes = readFileSync(resolve(root, 'docs/USER-GUIDE.html'));
    writeFileSync(guidePath, guideBytes);
    checksumContents += digest(guideBytes) + '  ' + basename(guidePath) + '\n';
    assets.push(guidePath);
  }
  writeFileSync(checksum, checksumContents);
  const client = authenticatedGitHubClient(remote);
  const details = await client.json('/repos/' + repository);
  if (details.permissions?.push !== true) throw new Error('当前 GitHub 登录没有仓库发布权限。');
  let giteeRepo = '';
  let giteeClient = null;
  let giteeRemote = '';
  try { giteeRemote = git(['remote', 'get-url', 'gitee']); } catch { /* Gitee dual push is optional. */ }
  const giteeToken = giteeRemote ? readGiteeToken() : '';
  if (giteeRemote && giteeToken) {
    giteeRepo = giteeRepository(giteeRemote);
    giteeClient = createGiteeClient({ token: giteeToken });
    await giteeClient.json('/user');
  }
  if (git(['status', '--porcelain']) || git(['rev-parse', 'HEAD']) !== commit || git(['branch', '--show-current']) !== branch) {
    throw new Error('打包期间工作区或分支发生变化，请重新检查。');
  }
  if (!existingTag) git(['tag', '-a', prepared.tag, commit, '-F', prepared.notesPath]);
  console.log('推送 ' + branch + ' 与 ' + prepared.tag);
  git(['push', '--atomic', 'origin', 'HEAD:refs/heads/' + branch, 'refs/tags/' + prepared.tag]);
  if (giteeClient) {
    console.log('推送 Gitee ' + branch + ' 与 ' + prepared.tag);
    git(['push', 'gitee', 'HEAD:refs/heads/' + branch, 'refs/tags/' + prepared.tag]);
  }
  let result;
  if (giteeClient) {
    const [githubResult, giteeResult] = await Promise.all([
      publishGitHubRelease({ client, repository, tag: prepared.tag, commit, notes: prepared.notes, assets, progress: console.log }),
      publishGiteeRelease({
        client: giteeClient,
        repository: giteeRepo,
        tag: prepared.tag,
        commit,
        notes: prepared.notes,
        assets,
        defaultBranch: branch,
        progress: console.log,
      }),
    ]);
    result = { ...githubResult, gitee: giteeResult };
  } else {
    result = await publishGitHubRelease({ client, repository, tag: prepared.tag, commit, notes: prepared.notes,
      assets, progress: console.log });
  }
  writeFileSync(resolve(root, 'output/release-v' + prepared.version + '-published.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    const skipGuide = args.at(-1) === '--skip-guide';
    if (skipGuide) args.pop();
    if (args.length === 1 && args[0] === '--prepare-notes') console.log(JSON.stringify(prepareReleaseFiles(root, { skipGuide })));
    else if (args.length === 0) await releaseCurrent({ skipGuide });
    else throw new Error('使用 npm run release（省略手册时追加 -- --skip-guide），或 node scripts/release.mjs --prepare-notes。');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
