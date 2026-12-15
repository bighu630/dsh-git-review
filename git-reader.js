const MAX_OUTPUT = 4 * 1024 * 1024;
const MAX_FILE = 512 * 1024;
const MAX_FILES = 300;
const SKIP = new Set(['.git', 'node_modules', '.cache', '.venv', 'venv']);
const DIFF = ['diff', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '--submodule=short', '--no-color', '-M'];
const ENV = {
  GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C',
  ...Object.fromEntries(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_CONFIG',
    'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_CEILING_DIRECTORIES',
    'GIT_PREFIX', 'GIT_SHALLOW_FILE', 'GIT_GRAFT_FILE', 'GIT_REPLACE_REF_BASE',
    'GIT_ATTR_SOURCE'].map(key => [key, undefined])),
};

function parseHunks(patch) {
  const hunks = [];
  let current;
  let additions = 0;
  let deletions = 0;
  for (const line of patch.split('\n')) {
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
    if (match) {
      current = { oldStart: Number(match[1]), oldLines: Number(match[2] ?? 1),
        newStart: Number(match[3]), newLines: Number(match[4] ?? 1),
        header: match[5]?.trim() || '', lines: [] };
      hunks.push(current);
    } else if (current && /^[ +\\-]/.test(line)) {
      current.lines.push(line);
      if (line.startsWith('+')) additions++;
      if (line.startsWith('-')) deletions++;
    }
  }
  return { hunks, additions, deletions };
}

/** Read-only Git operations using the receiving Agent's filesystem and policy. */
export class GitReviewReader {
  constructor(ctx) { this.ctx = ctx; }

  async read(agent, request, signal) {
    signal?.throwIfAborted();
    if (!agent?.session) throw new Error('Git review requires a receiving session');
    if (!request || !['repositories', 'history', 'diff'].includes(request.action)) {
      throw new Error('Unknown Git review action');
    }
    const ctx = agent.ctx ?? this.ctx;
    const service = name => ctx.get?.(name) ?? this.ctx[name];
    const fs = service('fs');
    const cwd = service('workingDirectory').get(agent.session);
    const workspace = await fs.resolve(cwd, { signal });
    const warnings = [];
    const git = async (directory, args, allowed = [0], maxBytes = MAX_OUTPUT, overrides = {}) => {
      const operationSignal = AbortSignal.any([signal, AbortSignal.timeout(15_000)].filter(Boolean));
      const subprocess = service('subprocess');
      const program = await subprocess.resolveExecutable('git', undefined, operationSignal);
      const policy = service('sandboxPolicy').resolve({ session: agent.session });
      const command = [program, '--no-optional-locks', '--literal-pathspecs',
        '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args];
      const argv = policy.mode === 'danger-full-access' ? command
        : (await service('sandbox').confine(command, policy, operationSignal)).argv;
      const entries = Object.entries(overrides);
      const child = subprocess.spawn({ argv, cwd: directory, signal: operationSignal, graceMs: 1000,
        env: { ...ENV, GIT_CONFIG_COUNT: String(entries.length),
          ...Object.fromEntries(entries.flatMap(([key, value], index) => [
            [`GIT_CONFIG_KEY_${index}`, key], [`GIT_CONFIG_VALUE_${index}`, value],
          ])) },
        stdio: { stdin: 'ignore', stdout: { maxBytes }, stderr: { maxBytes: 65536 } } });
      try {
        const outcome = await child.done;
        operationSignal.throwIfAborted();
        const stdout = child.collected.stdout.readFrom(0);
        const stderr = child.collected.stderr.readFrom(0);
        if (!allowed.includes(outcome.exitCode)) throw new Error(stderr.text.trim() || `Git exited with ${outcome.exitCode}`);
        if (stdout.lossy) throw new Error('Git output exceeds the preview limit');
        return { text: stdout.text, code: outcome.exitCode };
      } finally {
        child.terminate();
        await child.waitForExit();
      }
    };
    if (request.action === 'repositories') {
      const repositories = [];
      const roots = new Set();
      const add = async (target, path) => {
        const directory = fs.processPath(target);
        const result = await git(directory, ['rev-parse', '--show-toplevel'], [0, 128]);
        if (result.code !== 0) return;
        const root = fs.processPath(await fs.resolve(result.text.trim(), { cwd: directory, signal }));
        if (roots.has(root)) return;
        roots.add(root);
        repositories.push({ path, root, name: path === '.' ? root.split(/[\\/]/).pop() : path });
      };
      const queue = [{ target: workspace, path: '.', depth: 0 }];
      const visited = new Set();
      let scanned = 0;
      while (queue.length && scanned < 2000 && repositories.length < 100) {
        signal?.throwIfAborted();
        const item = queue.shift();
        if (visited.has(item.target.targetKey)) continue;
        visited.add(item.target.targetKey);
        scanned++;
        try {
          const entries = await fs.listDir(item.target, signal);
          if (entries.some(entry => entry.name === '.git')) await add(item.target, item.path);
          if (item.depth >= 8) {
            if (entries.some(entry => entry.type === 'directory' && !SKIP.has(entry.name))) warnings.push(`Discovery depth limit reached at ${item.path}`);
            continue;
          }
          for (const entry of entries) {
            if (entry.type !== 'directory' || SKIP.has(entry.name)) continue;
            queue.push({ target: entry.target, path: item.path === '.' ? entry.name : `${item.path}/${entry.name}`, depth: item.depth + 1 });
          }
        } catch (error) {
          if (signal?.aborted) throw error;
          warnings.push(`Could not inspect ${item.path}: ${error.message}`);
        }
      }
      if (queue.length) warnings.push('Repository discovery reached its directory or repository limit');
      return { repositories, warnings };
    }
    const relative = request.repository ?? '.';
    if (typeof relative !== 'string' || relative.includes('\0') || /^(?:[\\/]|[a-z]:|~(?:$|[\\/]))/i.test(relative)) throw new Error('Repository must be a relative path');
    if (relative.split(/[\\/]/).includes('..')) throw new Error('Repository is outside the session directory');
    const target = await fs.resolve(relative, { cwd, signal });
    const directory = fs.processPath(target);
    const rootResult = await git(directory, ['rev-parse', '--show-toplevel']);
    const root = fs.processPath(await fs.resolve(rootResult.text.trim(), { cwd: directory, signal }));
    const run = (args, allowed, maxBytes, overrides) => git(root, args, allowed, maxBytes, overrides);
    const headResult = await run(['rev-parse', '--verify', 'HEAD'], [0, 128]);
    const head = headResult.code === 0 ? headResult.text.trim() : null;
    const branchResult = await run(['symbolic-ref', '--quiet', '--short', 'HEAD'], [0, 1]);
    const branch = branchResult.code === 0 ? branchResult.text.trim() : null;
    const resolveCommit = async value => {
      if (typeof value !== 'string' || !value || value.includes('\0')) throw new Error('Choose a valid Git reference');
      return (await run(['rev-parse', '--verify', '--end-of-options', `${value}^{commit}`])).text.trim();
    };
    if (request.action === 'history') {
      const refs = await run(['for-each-ref', '--format=%(refname)%00%(refname:short)', 'refs/heads', 'refs/remotes']);
      const branches = refs.text.trimEnd().split('\n').filter(Boolean).map(line => {
        const [ref, name] = line.split('\0');
        return { ref, name, remote: ref.startsWith('refs/remotes/') };
      }).filter(value => !value.ref.endsWith('/HEAD'));
      const tip = request.branch ? await resolveCommit(request.branch) : head;
      const log = tip ? await run(['log', '-100', '--format=%H%x00%h%x00%s%x00%an%x00%aI%x00', tip, '--']) : { text: '' };
      const fields = log.text.split('\0');
      const commits = [];
      for (let index = 0; index + 4 < fields.length; index += 5) {
        const sha = fields[index].trim();
        if (sha) commits.push({ sha, hash: sha, shortHash: fields[index + 1], subject: fields[index + 2], author: fields[index + 3], date: fields[index + 4] });
      }
      return { root, branch, head, branches, commits, warnings };
    }
    const comparison = request.comparison ?? 'working';
    if (!['working', 'branch', 'commits', 'commit', 'branch-tip'].includes(comparison)) throw new Error('Unknown Git comparison');
    const commit = resolveCommit;
    let base = head;
    let comparedHead = head;
    if (comparison === 'commit') {
      comparedHead = await commit(request.head);
      const parents = (await run(['rev-list', '--parents', '-n', '1', comparedHead])).text.trim().split(/\s+/);
      base = parents[1] ?? null;
    } else if (comparison === 'branch-tip') {
      if (!head) throw new Error('This repository has no HEAD commit');
      comparedHead = await commit(request.head);
      const fork = await run(['merge-base', head, comparedHead], [0, 1]);
      if (fork.code !== 0) throw new Error('These references have no common ancestor');
      base = fork.text.trim();
    } else if (comparison === 'commits') {
      base = await commit(request.base);
      comparedHead = await commit(request.head);
    } else if (comparison === 'branch') {
      if (!head) throw new Error('This repository has no HEAD commit');
      const chosenBase = await commit(request.base);
      const fork = await run(['merge-base', chosenBase, head], [0, 1]);
      if (fork.code !== 0) throw new Error('These references have no common ancestor');
      base = fork.text.trim();
    }
    if (!base) base = (await run(['hash-object', '-t', 'tree', '--stdin'])).text.trim();
    const committed = ['commits', 'commit', 'branch-tip'].includes(comparison);
    const revisions = committed ? [base, comparedHead] : [base];
    const configured = await run(['config', '--null', '--name-only', '--get-regexp', '^filter\\.'], [0, 1]);
    const overrides = {};
    for (const key of configured.text.split('\0')) {
      if (!key.endsWith('.clean') && !key.endsWith('.process')) continue;
      const driver = key.slice(0, key.lastIndexOf('.'));
      overrides[`${driver}.clean`] = '';
      overrides[`${driver}.process`] = '';
      overrides[`${driver}.required`] = 'false';
    }
    const changes = await run([...DIFF, '--name-status', '-z', ...revisions, '--'], [0], MAX_OUTPUT, overrides);
    const fields = changes.text.split('\0');
    const records = [];
    for (let index = 0; index + 1 < fields.length;) {
      const status = fields[index++];
      const path = fields[index++];
      if (!status) continue;
      if (/^[RC]/.test(status)) records.push({ status, previousPath: path, path: fields[index++] });
      else records.push({ status, path });
    }
    let omittedUntracked = 0;
    if (!committed) {
      const untracked = await run(['ls-files', '--others', '--exclude-standard', '-z']);
      for (const path of untracked.text.split('\0').filter(Boolean)) records.push({ status: '?', path });
    }
    if (records.length > MAX_FILES) warnings.push(`Showing the first ${MAX_FILES} of ${records.length} changed files`);
    const files = [];
    let previewBytes = 0;
    for (const record of records.slice(0, MAX_FILES)) {
      const status = ({ A: 'added', D: 'deleted', R: 'renamed', C: 'added', '?': 'added' })[record.status[0]] ?? 'modified';
      const file = { path: record.path, previousPath: record.previousPath, status, untracked: record.status === '?', binary: false,
        oversized: false, hunks: [], additions: 0, deletions: 0 };
      if (previewBytes >= MAX_OUTPUT) {
        file.oversized = true;
        files.push(file);
        continue;
      }
      if (record.status === '?') {
        const fileTarget = await fs.resolve(record.path, { cwd: root, signal });
        const rootTarget = await fs.resolve(root, { signal });
        if (!fs.contains(rootTarget, fileTarget)) {
          warnings.push(`Skipped untracked path outside repository: ${record.path}`);
          continue;
        }
        const info = await fs.stat(fileTarget, signal);
        if (!info || info.type !== 'file') {
          warnings.push(`Skipped non-regular untracked path: ${record.path}`);
          continue;
        }
        if (info.size > MAX_FILE) file.oversized = true;
        else {
          const bytes = await fs.readBytes(fileTarget, signal, MAX_FILE);
          file.binary = bytes.slice(0, 8000).includes(0);
          if (!file.binary) {
            const text = new TextDecoder().decode(bytes);
            const lines = text ? text.replace(/\n$/, '').split('\n').map(line => `+${line}`) : [];
            file.additions = lines.length;
            if (lines.length) file.hunks = [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.length, lines }];
            if (text && !text.endsWith('\n')) lines.push('\\ No newline at end of file');
          }
        }
      } else {
        try {
          const paths = record.previousPath ? [record.previousPath, record.path] : [record.path];
          const patch = await run([...DIFF, '--unified=3', ...revisions, '--', ...paths], [0], MAX_FILE, overrides);
          Object.assign(file, parseHunks(patch.text));
          file.binary = /^Binary files .* differ$|^GIT binary patch$/m.test(patch.text);
        } catch (error) {
          if (!error.message.includes('preview limit')) throw error;
          file.oversized = true;
        }
      }
      previewBytes += Buffer.byteLength(JSON.stringify(file));
      files.push(file);
    }
    if (previewBytes >= MAX_OUTPUT) warnings.push('The comparison reached its total preview limit');
    omittedUntracked = records.slice(MAX_FILES).filter(record => record.status === '?').length;
    return { root, directory, branch, base, head: comparedHead, comparison, files, warnings, omittedUntracked };
  }
}
