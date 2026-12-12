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
    .gr-split-table { width: 100%; table-layout: fixed; border-spacing: 0; border-collapse: collapse; font: 12px/1.6 ui-monospace, SFMono-Regular, Consolas, monospace; tab-size: 4; }
    .dsh-git-review .gr-split-table tr, .dsh-git-review .gr-split-table td { border: 0; border-radius: 0; box-shadow: none; }
    .gr-split-number-column { width: 4.5em; }
    .gr-split-table th { padding: 5px 8px; text-align: start; font-weight: 500; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-1); }
    .gr-split-table thead th { border-bottom: 1px solid var(--dsw-alias-border-l1); }
    .gr-split-table td { padding: 0; vertical-align: top; }
    .gr-split-table .gr-split-number { padding-inline: 4px 8px; text-align: end; user-select: none; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
    .gr-split-table .gr-split-text { padding-inline: 8px; }
    .dsh-git-review .gr-split-table .gr-split-text code { display: block; margin: 0; padding: 0; border: 0; border-radius: 0; outline: 0; box-shadow: none; background: transparent; color: inherit; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }
    .gr-split-addition { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 13%, var(--dsw-alias-bg-base)); }
    .gr-split-deletion { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 13%, var(--dsw-alias-bg-base)); }
    .gr-split-empty { background: var(--dsw-alias-bg-layer-1); }
    .gr-split-no-newline { display: block; color: var(--dsw-alias-label-secondary); font-style: italic; }
    .gr-split-message { margin: 12px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
  `;

  return { createReviewViews, splitHunk, buildTree, css };
}
