window.__ModuleLoader__.load({
  id: '@local/dsh-git-review',
  factory(require) {
    const React = require('react');
    const { Component, createElement: h, useCallback, useEffect, useMemo, useState } = React;
    function createReviewModule() {
  /** Build a directory-first tree without changing the supplied files. */
  function buildTree(files) {
    const root = { children: [], directories: new Map() };
    for (const file of files) {
      const parts = file.path.split('/');
      const name = parts.pop();
      let parent = root;
      let path = '';
      for (const part of parts) {
        path = path ? `${path}/${part}` : part;
        let directory = parent.directories.get(part);
        if (!directory) {
          directory = { kind: 'directory', path, name: part, children: [], directories: new Map() };
          parent.directories.set(part, directory);
          parent.children.push(directory);
        }
        parent = directory;
      }
      parent.children.push({ kind: 'file', path: file.path, name, file });
    }

    function sortedChildren(parent) {
      return parent.children.sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
        return a.name.localeCompare(b.name);
      }).map(node => {
        if (node.kind === 'file') return node;
        return { kind: node.kind, path: node.path, name: node.name, children: sortedChildren(node) };
      });
    }
    return sortedChildren(root);
  }

  /** A row has old/new cells, each containing number, text, kind and noNewline. */
  function splitHunk(hunk) {
    const rows = [];
    let oldNumber = hunk.oldStart;
    let newNumber = hunk.newStart;
    let deleted = [];
    let added = [];
    let previous = [];

    function flushChanges() {
      const length = Math.max(deleted.length, added.length);
      for (let index = 0; index < length; index += 1) {
        rows.push({ old: deleted[index] || null, new: added[index] || null });
      }
      deleted = [];
      added = [];
    }

    for (const line of hunk.lines) {
      const prefix = line[0];
      const text = line.slice(1);
      if (prefix === '\\') {
        for (const cell of previous) cell.noNewline = true;
        continue;
      }
      if (prefix === '-') {
        const cell = { number: oldNumber++, text, kind: 'deletion', noNewline: false };
        deleted.push(cell);
        previous = [cell];
        continue;
      }
      if (prefix === '+') {
        const cell = { number: newNumber++, text, kind: 'addition', noNewline: false };
        added.push(cell);
        previous = [cell];
        continue;
      }
      flushChanges();
      const oldCell = { number: oldNumber++, text, kind: 'context', noNewline: false };
      const newCell = { number: newNumber++, text, kind: 'context', noNewline: false };
      rows.push({ old: oldCell, new: newCell });
      previous = [oldCell, newCell];
    }
    flushChanges();
    return rows;
  }

  function createReviewViews(React) {
    const { createElement: h, useMemo, useState } = React;

    function FileTree({ files, selected, onSelect, t }) {
      const nodes = useMemo(() => buildTree(files), [files]);
      const [collapsed, setCollapsed] = useState(() => new Set());

      function toggle(path) {
        setCollapsed(previous => {
          const next = new Set(previous);
          if (next.has(path)) next.delete(path);
          else next.add(path);
          return next;
        });
      }

      function renderNodes(children) {
        return h('ul', { className: 'gr-tree-list' }, children.map(node => {
          if (node.kind === 'directory') {
            const expanded = !collapsed.has(node.path);
            return h('li', { key: `directory:${node.path}`, className: 'gr-tree-directory' },
              h('button', {
                type: 'button', className: 'gr-tree-row gr-tree-toggle',
                'aria-expanded': expanded, title: node.path,
                onClick: () => toggle(node.path),
              },
              h('span', { className: 'gr-tree-chevron', 'aria-hidden': true }, expanded ? '▾' : '▸'),
              h('span', { className: 'gr-tree-name' }, node.name)),
              expanded && renderNodes(node.children),
            );
          }
          const { file } = node;
          const status = file.untracked ? 'untracked' : file.status;
          const title = file.previousPath ? `${file.previousPath} → ${file.path}` : file.path;
          return h('li', { key: `file:${node.path}` },
            h('button', {
              type: 'button', className: 'gr-tree-row gr-tree-file',
              'aria-current': selected === file.path ? 'true' : undefined,
              'aria-label': `${title}, ${t(status)}, +${file.additions} −${file.deletions}`,
              title, onClick: () => onSelect(file.path),
            },
            h('span', { className: `gr-tree-status gr-tree-status-${status}`, title: t(status), 'aria-hidden': true },
              { added: 'A', deleted: 'D', modified: 'M', renamed: 'R', untracked: '?' }[status]),
            h('span', { className: 'gr-tree-name' }, node.name),
            h('span', { className: 'gr-tree-counts', 'aria-hidden': true },
              h('span', { className: 'gr-tree-added' }, `+${file.additions}`),
              ' ', h('span', { className: 'gr-tree-deleted' }, `−${file.deletions}`))),
          );
        }));
      }

      return h('nav', { className: 'gr-tree', 'aria-label': t('fileTree') }, renderNodes(nodes));
    }

    function SplitDiff({ file, t }) {
      if (!file) return null;
      const message = file.oversized ? 'oversized' : file.binary ? 'binary' : file.hunks.length === 0 ? 'noHunks' : null;
      if (message) return h('p', { className: 'gr-split-message', role: 'status' }, t(message));

      function rows(hunk) {
        let oldNumber = hunk.oldStart;
        let newNumber = hunk.newStart;
        return hunk.lines.map((line, index) => {
          const prefix = line[0];
          if (prefix === '\\') return h('tr', { key: index },
            h('td', { colSpan: 3, className: 'gr-split-no-newline' }, `\\ ${t('noNewline')}`));
          const addition = prefix === '+';
          const deletion = prefix === '-';
          const className = addition ? 'gr-split-addition' : deletion ? 'gr-split-deletion' : '';
          return h('tr', { key: index, className },
            h('td', { className: 'gr-split-number', 'aria-hidden': true }, addition ? '' : oldNumber++),
            h('td', { className: 'gr-split-number', 'aria-hidden': true }, deletion ? '' : newNumber++),
            h('td', { className: 'gr-split-text' }, h('code', null, line || ' ')));
        });
      }

      return h('div', { className: 'gr-split', tabIndex: 0, role: 'region', 'aria-label': file.path },
        h('table', { className: 'gr-split-table' },
          h('colgroup', null,
            h('col', { className: 'gr-split-number-column' }),
            h('col', { className: 'gr-split-number-column' }), h('col')),
          file.hunks.map((hunk, index) => h('tbody', { key: index },
            h('tr', { className: 'gr-split-hunk' },
              h('th', { colSpan: 3, scope: 'rowgroup' },
                `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`)),
            rows(hunk))),
        ),
      );
    }

    return { FileTree, SplitDiff };
  }

  const css = `
    .gr-tree { min-width: 0; color: var(--dsw-alias-label-primary); }
    .gr-tree .gr-tree-list { list-style: none; margin: 0; padding: 0; }
    .gr-tree .gr-tree-directory > .gr-tree-list { padding-inline-start: 14px; }
    .gr-tree .gr-tree-row { display: flex; align-items: center; gap: 6px; width: 100%; min-height: 30px; box-sizing: border-box; padding: 4px 6px; border: 1px solid transparent; border-radius: 5px; background: transparent; color: inherit; font: inherit; text-align: start; cursor: pointer; }
    .gr-tree .gr-tree-row:hover { background: var(--dsw-alias-bg-layer-2); }
    .gr-tree .gr-tree-row[aria-current=true] { background: var(--dsw-alias-bg-layer-2); border-color: var(--dsw-alias-brand-primary); }
    .gr-tree .gr-tree-row:focus-visible, .gr-split:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px; }
    .gr-tree-chevron, .gr-tree-status { flex: none; width: 14px; text-align: center; color: var(--dsw-alias-label-secondary); }
    .gr-tree-name { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    .gr-tree-counts { flex: none; font-size: 11px; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .gr-tree-added, .gr-tree-status-added, .gr-tree-status-untracked { color: var(--dsw-alias-state-success-primary); }
    .gr-tree-deleted, .gr-tree-status-deleted { color: var(--dsw-alias-state-error-primary); }
    .gr-tree-status-modified, .gr-tree-status-renamed { color: var(--dsw-alias-state-warn-primary); }
    .gr-split { min-width: 0; overflow: auto; border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base); }
    .gr-split-table { width: 100%; table-layout: fixed; border-spacing: 0; border-collapse: separate; font: 12px/1.6 ui-monospace, SFMono-Regular, Consolas, monospace; tab-size: 4; }
    .gr-split-number-column { width: 4.5em; }
    .gr-split-table th { padding: 5px 8px; text-align: start; font-weight: 500; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-1); }
    .gr-split-table thead th { border-bottom: 1px solid var(--dsw-alias-border-l1); }
    .gr-split-table td { padding: 0; vertical-align: top; }
    .gr-split-table .gr-split-number { padding-inline: 4px 8px; text-align: end; user-select: none; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
    .gr-split-table .gr-split-text { padding-inline: 8px; }
    .gr-split-text code { display: block; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }
    .gr-split-addition { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 13%, var(--dsw-alias-bg-base)); }
    .gr-split-deletion { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 13%, var(--dsw-alias-bg-base)); }
    .gr-split-empty { background: var(--dsw-alias-bg-layer-1); }
    .gr-split-no-newline { display: block; color: var(--dsw-alias-label-secondary); font-style: italic; }
    .gr-split-message { margin: 12px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
  `;

  return { createReviewViews, splitHunk, buildTree, css };
}

    const views = createReviewModule();
    const { FileTree, SplitDiff } = views.createReviewViews(React);
    const id = '@local/dsh-git-review';
    const kind = 'local-git-review';
    const dictionaries = {
      zh: {
        title: 'Git 审阅', guide: '选择仓库、分支或提交，查看文件差异',
        repository: '目录', branchSelect: 'Git 分支', diffSelect: 'Git diff', branchChanges: '分支变更', currentBranch: '当前分支', working: '未提交变更',
        baseBranch: '基准分支', from: '起始提交', to: '目标提交', refresh: '刷新',
        loading: '正在读取…', noRepositories: '当前目录及子目录中没有找到 Git 仓库。',
        empty: '此次比较没有文件变更。', noCommits: '此仓库尚无提交。', noBranches: '没有可比较的分支。', chooseFile: '从左侧选择文件查看差异。',
        fileTree: '变更文件', oldVersion: '旧版本', newVersion: '新版本', noNewline: '文件末尾没有换行',
        binary: '二进制文件已变更。', oversized: '文件超出预览大小上限。', noHunks: '没有可显示的文本差异。',
        added: '新增', deleted: '删除', modified: '修改', renamed: '重命名', untracked: '未跟踪',
        renderFailed: 'Git 审阅界面加载失败。', files: '{count} 个文件',
        workingHint: 'HEAD → 当前工作区，包含已暂存、未暂存和未跟踪文件',
        branchHint: '共同祖先 → 当前工作区，包含提交后的全部变更',
        commitsHint: '起始提交 → 目标提交，仅比较提交内容',
      },
      en: {
        title: 'Git review', guide: 'Review repository, branch or commit changes',
        repository: 'Directory', branchSelect: 'Git branch', diffSelect: 'Git diff', branchChanges: 'Branch changes', currentBranch: 'Current branch', working: 'Uncommitted changes',
        baseBranch: 'Base branch', from: 'Base commit', to: 'Target commit', refresh: 'Refresh',
        loading: 'Reading…', noRepositories: 'No Git repositories found in this directory or its descendants.',
        empty: 'No file changes in this comparison.', noCommits: 'This repository has no commits yet.', noBranches: 'No branches available to compare.', chooseFile: 'Select a file on the left to view its diff.',
        fileTree: 'Changed files', oldVersion: 'Old version', newVersion: 'New version', noNewline: 'No newline at end of file',
        binary: 'Binary file changed.', oversized: 'File exceeds the preview size limit.', noHunks: 'No text differences to display.',
        added: 'Added', deleted: 'Deleted', modified: 'Modified', renamed: 'Renamed', untracked: 'Untracked',
        renderFailed: 'Git review could not render.', files: '{count} files',
        workingHint: 'HEAD → working tree, including staged, unstaged and untracked files',
        branchHint: 'Merge base → working tree, including committed changes',
        commitsHint: 'Base commit → target commit, committed content only',
      },
    };
    const css = `
      .dsh-git-review { box-sizing: border-box; height: 100%; min-height: 0; width: 100%; display: flex; flex-direction: column; overflow: hidden; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base); font-size: 13px; }
      .dsh-git-review * { box-sizing: border-box; }
      .dsh-git-review button, .dsh-git-review select { font: inherit; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px; padding: 6px 8px; }
      .dsh-git-review button { cursor: pointer; }
      .dsh-git-review button:hover { background: var(--dsw-alias-bg-layer-2); }
      .dsh-git-review button:disabled { opacity: .6; cursor: default; }
      .dsh-git-review :focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
      .dsh-git-review .gr-controls { flex: none; overflow-x: auto; display: grid; grid-template-columns: minmax(110px, 1fr) minmax(110px, 1fr) minmax(170px, 1.6fr) auto; align-items: end; gap: 8px; padding: 10px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
      .dsh-git-review .gr-label { display: grid; gap: 4px; min-width: 0; color: var(--dsw-alias-label-secondary); }
      .dsh-git-review select { width: 100%; min-width: 0; }
      .dsh-git-review .gr-note { margin: 0; padding: 8px 12px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
      .dsh-git-review .gr-controls .gr-note { padding: 0; }
      .dsh-git-review .gr-error { color: var(--dsw-alias-state-error-primary); }
      .dsh-git-review progress { width: 100%; height: 3px; flex: none; }
      .dsh-git-review .gr-layout { flex: 1; min-height: 0; display: grid; grid-template-columns: clamp(140px, 25%, 260px) minmax(0, 1fr); overflow: hidden; }
      .dsh-git-review .gr-tree-pane { min-width: 0; overflow: auto; border-right: 1px solid var(--dsw-alias-border-l1); padding: 6px; }
      .dsh-git-review .gr-diff-pane { min-width: 0; overflow: auto; }
      .dsh-git-review .gr-file-header { position: sticky; top: 0; z-index: 1; padding: 10px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); overflow-wrap: anywhere; }
      .dsh-git-review .gr-file-meta { color: var(--dsw-alias-label-secondary); margin-top: 4px; }
      .dsh-git-review .gr-summary { padding: 6px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
    ` + views.css;

    async function command(ctx, sessionId, request, signal) {
      const query = new URLSearchParams({ session: sessionId, request: JSON.stringify(request) });
      const response = await fetch(`api/local-git-review/v2/read?${query}`, { signal, credentials: 'same-origin', cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Git review request failed');
      return result;
    }

    function useRead(load, dependencies, enabled) {
      const [state, setState] = useState({ loading: true });
      const key = JSON.stringify(dependencies);
      useEffect(() => {
        if (!enabled) return;
        const controller = new AbortController();
        setState({ key, loading: true });
        Promise.resolve().then(() => load(controller.signal)).then(value => {
          if (!controller.signal.aborted) setState({ key, value, loading: false });
        }).catch(error => {
          if (!controller.signal.aborted) setState({ key, error: error.message, loading: false });
        });
        return () => controller.abort();
      }, [key, enabled]);
      return state.key === key ? state : { loading: enabled };
    }

    function Review({ ctx, sessionId, tab, t }) {
      const [revision, setRevision] = useState(0);
      const [repository, setRepository] = useState('');
      const [branch, setBranch] = useState('');
      const [diffChoice, setDiffChoice] = useState('working');
      const [selected, setSelected] = useState('');
      const refresh = useCallback(() => setRevision(value => value + 1), []);
      useEffect(() => tab.actions.bindCommands({ refresh }), [tab.actions, refresh]);
      const repositories = useRead(signal => command(ctx, sessionId, { action: 'repositories' }, signal), [sessionId, revision], tab.visible);
      const choices = repositories.value?.repositories ?? [];
      const activeRepository = choices.some(item => item.path === repository) ? repository : choices[0]?.path;
      const history = useRead(signal => command(ctx, sessionId, { action: 'history', repository: activeRepository, branch: branch || undefined }, signal), [sessionId, activeRepository, branch, revision], tab.visible && activeRepository !== undefined);
      const branches = history.value?.branches ?? [];
      const commits = history.value?.commits ?? [];
      const ownBranch = history.value?.branch ? `refs/heads/${history.value.branch}` : '';
      const selectedBranch = branch || ownBranch;
      const isOwnBranch = !branch || branch === ownBranch;
      const selectedCommit = commits.find(item => item.sha === diffChoice);
      const activeDiff = selectedCommit ? diffChoice : isOwnBranch ? 'working' : 'branch';
      const comparison = selectedCommit ? 'commit' : isOwnBranch ? 'working' : 'branch-tip';
      const selectedHead = selectedCommit?.sha || selectedBranch;
      const enabled = tab.visible && activeRepository !== undefined && !!history.value;
      const diff = useRead(signal => command(ctx, sessionId, {
        action: 'diff', repository: activeRepository, comparison,
        head: selectedHead,
      }, signal), [sessionId, activeRepository, comparison, selectedHead, revision], enabled);
      const files = enabled ? diff.value?.files ?? [] : [];
      const file = files.find(item => item.path === selected) || files[0];
      const warnings = [...new Set([...(repositories.value?.warnings ?? []), ...(history.value?.warnings ?? []), ...(diff.value?.warnings ?? [])])];
      const error = repositories.error || history.error || (enabled && diff.error);
      const loading = repositories.loading || (activeRepository !== undefined && history.loading) || (enabled && diff.loading);
      const option = (value, label) => h('option', { key: value, value }, label);
      const label = (text, value, onChange, options) => h('label', { className: 'gr-label' }, t(text), h('select', { value: value ?? '', onChange: event => onChange(event.target.value) }, options));
      const commitOptions = commits.map(commit => option(commit.sha, `${commit.shortHash || commit.sha.slice(0, 8)} ${commit.subject}`));
      return h('section', { className: 'dsh-git-review', 'aria-label': t('title') },
        h('style', null, css),
        h('div', { className: 'gr-controls' },
          label('repository', activeRepository, value => { setRepository(value); setBranch(''); setDiffChoice('working'); setSelected(''); }, choices.map(item => option(item.path, item.path))),
          label('branchSelect', selectedBranch, value => { setBranch(value); setDiffChoice('working'); setSelected(''); }, [
            ...(!ownBranch ? [option('', t('currentBranch'))] : []),
            ...(branch && !branches.some(item => item.ref === branch) ? [option(branch, branch.replace(/^refs\/(heads|remotes)\//, ''))] : []),
            ...branches.map(item => option(item.ref, item.name)),
          ]),
          label('diffSelect', activeDiff, value => { setDiffChoice(value); setSelected(''); }, [
            option(isOwnBranch ? 'working' : 'branch', t(isOwnBranch ? 'working' : 'branchChanges')),
            ...commitOptions,
          ]),
          h('button', { type: 'button', onClick: refresh, disabled: loading }, t('refresh')),
        ),
        loading && h('progress', { 'aria-label': t('loading') }),
        error && h('p', { className: 'gr-note gr-error', role: 'alert' }, error),
        warnings.map(warning => h('p', { key: warning, className: 'gr-note', role: 'status' }, warning)),
        !repositories.loading && !repositories.error && choices.length === 0 && h('p', { className: 'gr-note', role: 'status' }, t('noRepositories')),
        enabled && !loading && !error && files.length === 0 && h('p', { className: 'gr-note', role: 'status' }, t('empty')),
        files.length > 0 && h('div', { className: 'gr-summary', role: 'status' }, t('files', { count: files.length })),
        files.length > 0 && h('div', { className: 'gr-layout' },
          h('div', { className: 'gr-tree-pane' }, h(FileTree, { key: activeRepository, files, selected: file?.path, onSelect: setSelected, t })),
          h('div', { className: 'gr-diff-pane' }, file && h('div', { className: 'gr-file-header' },
            h('strong', null, file.previousPath ? `${file.previousPath} → ${file.path}` : file.path),
            h('div', { className: 'gr-file-meta' }, `${t(file.untracked ? 'untracked' : file.status)}  +${file.additions} −${file.deletions}`)),
          file ? h(SplitDiff, { file, t }) : h('p', { className: 'gr-note' }, t('chooseFile')))),
      );
    }

    class Boundary extends Component {
      state = { error: null };
      static getDerivedStateFromError(error) { return { error }; }
      render() {
        if (!this.state.error) return this.props.children;
        return h('section', { className: 'dsh-git-review', role: 'alert' }, h('style', null, css),
          h('p', { className: 'gr-note' }, this.props.t('renderFailed')),
          h('p', { className: 'gr-note gr-error' }, String(this.state.error.message || this.state.error)),
          h('button', { onClick: () => this.setState({ error: null }) }, this.props.t('refresh')));
      }
    }
    function Icon({ size = 18, className } = {}) {
      return h('svg', { width: size, height: size, className, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', 'aria-hidden': true },
        h('rect', { x: 3, y: 4, width: 18, height: 16, rx: 3 }), h('path', { d: 'M7 10h5m-2.5-2.5v5M13 15h4' }));
    }
    return {
      inject: ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight'],
      apply(ctx) {
        for (const [locale, dictionary] of Object.entries(dictionaries)) ctx.effect(() => ctx.locale.register(kind, locale, dictionary));
        const title = () => ctx.locale.bind(kind)('title');
        ctx.effect(() => ctx.sidebarRightTabs.register({ id, kind, title, keepMounted: true, guide: [{ id: kind, order: 30, title, description: () => ctx.locale.bind(kind)('guide'), icon: Icon }] }));
        const launcher = 'conversation.session.header.utilities';
        ctx.slots.inject(launcher, () => ctx.slots.register({ name: launcher, id: kind, order: 80, locale: kind }, function OpenReview({ t }) {
          return h('button', { type: 'button', title: t('title'), onClick: () => ctx.sidebarRight.openTab(kind), style: { display: 'inline-flex', alignItems: 'center', gap: 4, border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 7, padding: '4px 6px', background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)', font: 'inherit', cursor: 'pointer' } }, h(Icon, { size: 16 }), t('title'));
        }));
        function Body({ sessionId, useTabInfo, t }) {
          const { tab } = useTabInfo();
          return h(Review, { key: sessionId, ctx, sessionId, tab, t });
        }
        ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({ name: 'sidebar.right.pane.tab', key: id, locale: kind }, function GitReview(props) {
          return h(Boundary, { t: props.t }, h(Body, props));
        }));
      },
    };
  },
});
