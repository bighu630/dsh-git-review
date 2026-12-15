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

  /** Collapse single-child directory chains (e.g. src/client/ui) for compact sidebar trees. */
  function compactTree(nodes) {
    return nodes.map(node => {
      if (node.kind !== 'directory') return node;
      let current = node;
      let name = current.name;
      while (current.children.length === 1 && current.children[0].kind === 'directory') {
        current = current.children[0];
        name = `${name}/${current.name}`;
      }
      return { kind: 'directory', path: current.path, name, children: compactTree(current.children) };
    });
  }

  /** Tokenize one source line into words, whitespace runs, and single punctuation chars with offsets. */
  function tokenizeLine(text) {
    const tokens = [];
    const pattern = /[A-Za-z0-9_$]+|\s+|[^\sA-Za-z0-9_$]/g;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      tokens.push({ text: match[0], start: match.index, end: match.index + match[0].length });
    }
    return tokens;
  }

  function mergeRanges(ranges) {
    if (ranges.length <= 1) return ranges;
    const merged = [ranges[0].slice()];
    for (let index = 1; index < ranges.length; index += 1) {
      const [start, end] = ranges[index];
      const last = merged[merged.length - 1];
      if (start <= last[1]) last[1] = Math.max(last[1], end);
      else merged.push([start, end]);
    }
    return merged;
  }

  /** Compute intraline changed character ranges for a modified (old, new) line pair. */
  function computeIntralineDiff(oldText, newText) {
    if (!oldText || !newText || oldText === newText) return null;
    if (oldText.length + newText.length > 2000) return null;
    const oldTokens = tokenizeLine(oldText);
    const newTokens = tokenizeLine(newText);

    let prefix = 0;
    const minLen = Math.min(oldTokens.length, newTokens.length);
    while (prefix < minLen && oldTokens[prefix].text === newTokens[prefix].text) prefix += 1;

    let suffix = 0;
    while (
      suffix < minLen - prefix
      && oldTokens[oldTokens.length - 1 - suffix].text === newTokens[newTokens.length - 1 - suffix].text
    ) {
      suffix += 1;
    }

    const oldMid = oldTokens.slice(prefix, oldTokens.length - suffix);
    const newMid = newTokens.slice(prefix, newTokens.length - suffix);
    if (oldMid.length === 0 && newMid.length === 0) return null;

    let sharedChars = 0;
    for (let i = 0; i < prefix; i += 1) sharedChars += oldTokens[i].text.length;
    for (let i = 0; i < suffix; i += 1) sharedChars += oldTokens[oldTokens.length - 1 - i].text.length;

    const oldChanged = [];
    const newChanged = [];

    const m = oldMid.length;
    const n = newMid.length;
    if (m > 0 && n > 0 && m * n <= 16000) {
      const stride = n + 1;
      const dp = new Uint16Array((m + 1) * stride);
      for (let i = m - 1; i >= 0; i -= 1) {
        const rowOffset = i * stride;
        const nextRow = (i + 1) * stride;
        for (let j = n - 1; j >= 0; j -= 1) {
          if (oldMid[i].text === newMid[j].text) {
            dp[rowOffset + j] = dp[nextRow + j + 1] + 1;
          } else {
            const down = dp[nextRow + j];
            const right = dp[rowOffset + j + 1];
            dp[rowOffset + j] = down >= right ? down : right;
          }
        }
      }
      let i = 0;
      let j = 0;
      while (i < m && j < n) {
        if (oldMid[i].text === newMid[j].text) {
          sharedChars += oldMid[i].text.length;
          i += 1;
          j += 1;
        } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
          oldChanged.push([oldMid[i].start, oldMid[i].end]);
          i += 1;
        } else {
          newChanged.push([newMid[j].start, newMid[j].end]);
          j += 1;
        }
      }
      while (i < m) { oldChanged.push([oldMid[i].start, oldMid[i].end]); i += 1; }
      while (j < n) { newChanged.push([newMid[j].start, newMid[j].end]); j += 1; }
    } else {
      if (m > 0) oldChanged.push([oldMid[0].start, oldMid[m - 1].end]);
      if (n > 0) newChanged.push([newMid[0].start, newMid[n - 1].end]);
    }

    const maxChars = Math.max(oldText.length, newText.length);
    if (maxChars === 0 || sharedChars / maxChars < 0.25) return null;

    return {
      oldRanges: mergeRanges(oldChanged),
      newRanges: mergeRanges(newChanged),
    };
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

  /** Parse one hunk into unified & split rows, attaching dual-side syntax tokens and intraline ranges. */
  function buildHunkData(hunk, highlighter) {
    const unified = [];
    let oldNumber = hunk.oldStart;
    let newNumber = hunk.newStart;

    for (const line of hunk.lines) {
      const prefix = line[0];
      if (prefix === '\\') {
        unified.push({ kind: 'no-newline', text: line });
        continue;
      }
      const text = line.slice(1);
      if (prefix === '-') {
        unified.push({ kind: 'deletion', oldNumber: oldNumber++, newNumber: null, text, spans: undefined, ranges: null });
      } else if (prefix === '+') {
        unified.push({ kind: 'addition', oldNumber: null, newNumber: newNumber++, text, spans: undefined, ranges: null });
      } else {
        unified.push({ kind: 'context', oldNumber: oldNumber++, newNumber: newNumber++, text, spans: undefined, ranges: null });
      }
    }

    // Compute intraline highlights for adjacent deletion/addition runs.
    let index = 0;
    while (index < unified.length) {
      if (unified[index].kind !== 'deletion') { index += 1; continue; }
      const delStart = index;
      while (index < unified.length && unified[index].kind === 'deletion') index += 1;
      const delEnd = index;
      const addStart = index;
      while (index < unified.length && unified[index].kind === 'addition') index += 1;
      const addEnd = index;
      const delCount = delEnd - delStart;
      const addCount = addEnd - addStart;
      if (addCount > 0 && Math.max(delCount, addCount) <= 24) {
        const pairs = Math.min(delCount, addCount);
        for (let offset = 0; offset < pairs; offset += 1) {
          const delRow = unified[delStart + offset];
          const addRow = unified[addStart + offset];
          const intra = computeIntralineDiff(delRow.text, addRow.text);
          if (intra) {
            delRow.ranges = intra.oldRanges;
            addRow.ranges = intra.newRanges;
          }
        }
      }
    }

    // Tokenize old side (context + deletions) and new side (context + additions) separately
    // so multiline comments/strings in removed lines never corrupt added lines.
    if (typeof highlighter === 'function') {
      const oldRows = [];
      const newRows = [];
      for (const row of unified) {
        if (row.kind === 'context') {
          oldRows.push(row);
          newRows.push(row);
        } else if (row.kind === 'deletion') {
          oldRows.push(row);
        } else if (row.kind === 'addition') {
          newRows.push(row);
        }
      }
      const oldTokens = oldRows.length ? highlighter(oldRows.map(row => row.text).join('\n')) : undefined;
      const newTokens = newRows.length ? highlighter(newRows.map(row => row.text).join('\n')) : undefined;
      if (oldTokens) {
        for (let i = 0; i < oldRows.length; i += 1) {
          if (oldTokens[i]) oldRows[i].spans = oldTokens[i];
        }
      }
      if (newTokens) {
        for (let i = 0; i < newRows.length; i += 1) {
          const row = newRows[i];
          if (newTokens[i] && (row.kind === 'addition' || !row.spans)) row.spans = newTokens[i];
        }
      }
    }

    // Build side-by-side paired rows reusing the same spans and intraline ranges.
    const split = [];
    let pendingDels = [];
    let pendingAdds = [];
    const flushSplit = () => {
      const count = Math.max(pendingDels.length, pendingAdds.length);
      for (let i = 0; i < count; i += 1) {
        split.push({ kind: 'pair', old: pendingDels[i] || null, new: pendingAdds[i] || null });
      }
      pendingDels = [];
      pendingAdds = [];
    };
    for (const row of unified) {
      if (row.kind === 'deletion') pendingDels.push(row);
      else if (row.kind === 'addition') pendingAdds.push(row);
      else if (row.kind === 'context') {
        flushSplit();
        split.push({ kind: 'pair', old: row, new: row });
      } else if (row.kind === 'no-newline') {
        flushSplit();
        split.push(row);
      }
    }
    flushSplit();

    return { unified, split };
  }

  /** Render syntax-highlighted spans overlaid with intraline <mark> ranges. */
  function renderCodeLine(h, text, spans, ranges, markClass) {
    if (!text) return ' ';
    const base = spans && spans.length > 0 ? spans : [{ text, style: undefined }];
    if (!ranges || ranges.length === 0) {
      if (!spans || spans.length === 0) return text;
      return base.map((span, index) => h('span', { key: index, style: span.style }, span.text));
    }

    const parts = [];
    let cursor = 0;
    let rangeIndex = 0;
    let key = 0;

    for (const span of base) {
      const spanEnd = cursor + span.text.length;
      let pos = cursor;

      while (pos < spanEnd) {
        while (rangeIndex < ranges.length && ranges[rangeIndex][1] <= pos) rangeIndex += 1;
        if (rangeIndex >= ranges.length || ranges[rangeIndex][0] >= spanEnd) {
          const slice = span.text.slice(pos - cursor);
          if (slice) parts.push(h('span', { key: key++, style: span.style }, slice));
          pos = spanEnd;
        } else if (ranges[rangeIndex][0] > pos) {
          const next = Math.min(ranges[rangeIndex][0], spanEnd);
          const slice = span.text.slice(pos - cursor, next - cursor);
          if (slice) parts.push(h('span', { key: key++, style: span.style }, slice));
          pos = next;
        } else {
          const next = Math.min(ranges[rangeIndex][1], spanEnd);
          const slice = span.text.slice(pos - cursor, next - cursor);
          if (slice) parts.push(h('mark', { key: key++, className: markClass, style: span.style }, slice));
          pos = next;
        }
      }
      cursor = spanEnd;
    }

    return parts;
  }

  function createReviewViews(React, options = {}) {
    const { createElement: h, useMemo, useState } = React;
    const FileTypeIcon = options.FileTypeIcon || null;

    function ChevronSvg({ expanded }) {
      return h('svg', {
        className: `gr-tree-chevron-svg${expanded ? ' is-open' : ''}`,
        width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none', 'aria-hidden': true,
      }, h('path', {
        d: 'M4.25 2.75L7.75 6L4.25 9.25',
        stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
      }));
    }

    function FolderSvg({ expanded }) {
      return h('svg', {
        className: 'gr-tree-folder-svg',
        width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true,
      }, expanded
        ? h('path', {
          d: 'M1.75 4.25C1.75 3.42 2.42 2.75 3.25 2.75H6.1c.38 0 .74.16.99.45l.71.8h4.95c.83 0 1.5.67 1.5 1.5v.75H3.35c-.55 0-1.02.38-1.15.92l-.45 1.83V4.25Zm.6 7.5 1.05-4.25h10.85l-1.02 4.1c-.16.65-.75 1.15-1.43 1.15H3.35c-.66 0-1.15-.48-1-1Z',
          stroke: 'currentColor', strokeWidth: 1.15, strokeLinejoin: 'round',
        })
        : h('path', {
          d: 'M2 4.25C2 3.42 2.67 2.75 3.5 2.75h2.6c.38 0 .74.16.99.45l.71.8h4.7c.83 0 1.5.67 1.5 1.5v5.75c0 .83-.67 1.5-1.5 1.5h-9c-.83 0-1.5-.67-1.5-1.5v-7Z',
          stroke: 'currentColor', strokeWidth: 1.15, strokeLinejoin: 'round',
        }));
    }

    function DefaultFileSvg() {
      return h('svg', {
        className: 'gr-tree-file-svg',
        width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true,
      }, h('path', {
        d: 'M4 2.25h5.25L12.75 5.75v8c0 .55-.45 1-1 1h-7.75c-.55 0-1-.45-1-1v-10.5c0-.55.45-1 1-1Z',
        stroke: 'currentColor', strokeWidth: 1.15, strokeLinejoin: 'round',
      }), h('path', {
        d: 'M9 2.25V6h3.75',
        stroke: 'currentColor', strokeWidth: 1.15, strokeLinejoin: 'round',
      }));
    }

    function FileIcon({ path }) {
      if (FileTypeIcon) {
        return h('span', { className: 'gr-tree-icon', 'aria-hidden': true }, h(FileTypeIcon, { path, size: 15 }));
      }
      return h('span', { className: 'gr-tree-icon', 'aria-hidden': true }, h(DefaultFileSvg));
    }

    function FileTree({ files, selected, onSelect, t }) {
      const [query, setQuery] = useState('');
      const [collapsed, setCollapsed] = useState(() => new Set());
      const normalized = query.trim().toLowerCase();
      const filtered = useMemo(
        () => normalized ? files.filter(file => file.path.toLowerCase().includes(normalized)) : files,
        [files, normalized],
      );
      const nodes = useMemo(() => compactTree(buildTree(filtered)), [filtered]);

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
            const expanded = normalized ? true : !collapsed.has(node.path);
            return h('li', { key: `directory:${node.path}`, className: 'gr-tree-directory' },
              h('button', {
                type: 'button', className: 'gr-tree-row gr-tree-toggle',
                'aria-expanded': expanded, title: node.path,
                onClick: () => toggle(node.path),
              },
              h('span', { className: 'gr-tree-chevron', 'aria-hidden': true }, h(ChevronSvg, { expanded })),
              h(FolderSvg, { expanded }),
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
            h(FileIcon, { path: file.path }),
            h('span', { className: 'gr-tree-name' }, node.name),
            h('span', { className: 'gr-tree-meta', 'aria-hidden': true },
              (file.additions > 0 || file.deletions > 0) && h('span', { className: 'gr-tree-counts' },
                file.additions > 0 && h('span', { className: 'gr-tree-added' }, `+${file.additions}`),
                file.deletions > 0 && h('span', { className: 'gr-tree-deleted' }, `−${file.deletions}`)),
              h('span', { className: `gr-tree-status gr-tree-status-${status}`, title: t(status) },
                { added: 'A', deleted: 'D', modified: 'M', renamed: 'R', untracked: '?' }[status]))),
          );
        }));
      }

      const showFilter = files.length > 3;
      const filterLabel = t('filterFiles');
      const noMatchesLabel = t('noMatchingFiles');

      return h('nav', { className: 'gr-tree', 'aria-label': t('fileTree') },
        showFilter && h('div', { className: 'gr-tree-search' },
          h('svg', { className: 'gr-tree-search-icon', width: 13, height: 13, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
            h('circle', { cx: 7, cy: 7, r: 4.75, stroke: 'currentColor', strokeWidth: 1.35 }),
            h('path', { d: 'M10.75 10.75L14 14', stroke: 'currentColor', strokeWidth: 1.35, strokeLinecap: 'round' })),
          h('input', {
            type: 'search',
            className: 'gr-tree-search-input',
            value: query,
            placeholder: filterLabel !== 'filterFiles' ? filterLabel : 'Filter files…',
            'aria-label': filterLabel !== 'filterFiles' ? filterLabel : 'Filter files',
            onChange: event => setQuery(event.target.value),
          }),
          query && h('button', {
            type: 'button',
            className: 'gr-tree-search-clear',
            'aria-label': 'Clear',
            onClick: () => setQuery(''),
          }, '×'),
        ),
        nodes.length > 0
          ? renderNodes(nodes)
          : h('p', { className: 'gr-tree-empty', role: 'status' }, noMatchesLabel !== 'noMatchingFiles' ? noMatchesLabel : 'No matching files.'),
      );
    }

    function SplitDiff({ file, t, highlighter, viewMode = 'unified', wrap = false }) {
      const processed = useMemo(() => {
        if (!file || !file.hunks || file.hunks.length === 0) return [];
        return file.hunks.map(hunk => ({
          hunk,
          data: buildHunkData(hunk, highlighter),
        }));
      }, [file, highlighter]);

      const numWidthStyle = useMemo(() => {
        if (!file || !file.hunks) return undefined;
        let maxNumber = 1;
        for (const hunk of file.hunks) {
          maxNumber = Math.max(maxNumber, hunk.oldStart + hunk.oldLines, hunk.newStart + hunk.newLines);
        }
        const digits = Math.max(2, String(maxNumber).length);
        return { '--gr-num-w': `calc(${digits}ch + 14px)` };
      }, [file]);

      if (!file) return null;
      const message = file.oversized ? 'oversized' : file.binary ? 'binary' : file.hunks.length === 0 ? 'noHunks' : null;
      if (message) {
        return h('div', { className: 'gr-diff-empty-state', role: 'status' },
          h('p', { className: 'gr-split-message' }, t(message)));
      }

      const isSplit = viewMode === 'split';

      function renderHunkHeader(hunk) {
        const range = `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`;
        return h('div', { className: 'gr-hunk-bar' },
          h('span', { className: 'gr-hunk-range' }, range),
          hunk.header && h('span', { className: 'gr-hunk-context', title: hunk.header }, hunk.header),
        );
      }

      function renderUnifiedRow(row, rowIndex) {
        if (row.kind === 'no-newline') {
          return h('div', { key: rowIndex, className: 'gr-diff-row gr-diff-no-newline' },
            h('span', { className: 'gr-diff-num', 'aria-hidden': true }),
            h('span', { className: 'gr-diff-num', 'aria-hidden': true }),
            h('span', { className: 'gr-diff-sign', 'aria-hidden': true }, '∅'),
            h('span', { className: 'gr-diff-code gr-diff-no-newline-text' }, t('noNewline')));
        }
        const kindClass = row.kind === 'addition' ? 'is-add' : row.kind === 'deletion' ? 'is-del' : 'is-ctx';
        const sign = row.kind === 'addition' ? '+' : row.kind === 'deletion' ? '−' : ' ';
        const markClass = row.kind === 'addition' ? 'gr-word-add' : 'gr-word-del';
        return h('div', { key: rowIndex, className: `gr-diff-row ${kindClass}` },
          h('span', { className: 'gr-diff-num', 'aria-hidden': true }, row.oldNumber ?? ''),
          h('span', { className: 'gr-diff-num', 'aria-hidden': true }, row.newNumber ?? ''),
          h('span', { className: 'gr-diff-sign', 'aria-hidden': true }, sign),
          h('code', { className: 'gr-diff-code' }, renderCodeLine(h, row.text, row.spans, row.ranges, markClass)));
      }

      function renderSplitCell(cell, side) {
        if (!cell) {
          return h('div', { className: 'gr-split-cell is-empty' },
            h('span', { className: 'gr-diff-num', 'aria-hidden': true }),
            h('span', { className: 'gr-diff-sign', 'aria-hidden': true }),
            h('code', { className: 'gr-diff-code' }, ' '));
        }
        const kindClass = cell.kind === 'addition' ? 'is-add' : cell.kind === 'deletion' ? 'is-del' : 'is-ctx';
        const number = side === 'old' ? cell.oldNumber : cell.newNumber;
        const sign = cell.kind === 'addition' ? '+' : cell.kind === 'deletion' ? '−' : ' ';
        const markClass = cell.kind === 'addition' ? 'gr-word-add' : 'gr-word-del';
        return h('div', { className: `gr-split-cell ${kindClass}` },
          h('span', { className: 'gr-diff-num', 'aria-hidden': true }, number ?? ''),
          h('span', { className: 'gr-diff-sign', 'aria-hidden': true }, sign),
          h('code', { className: 'gr-diff-code' }, renderCodeLine(h, cell.text, cell.spans, cell.ranges, markClass)));
      }

      function renderSplitRow(entry, rowIndex) {
        if (entry.kind === 'no-newline') {
          return h('div', { key: rowIndex, className: 'gr-diff-no-newline-banner' }, `∅ ${t('noNewline')}`);
        }
        return h('div', { key: rowIndex, className: 'gr-split-pair' },
          renderSplitCell(entry.old, 'old'),
          renderSplitCell(entry.new, 'new'));
      }

      return h('div', {
        className: 'gr-split',
        'data-view': isSplit ? 'split' : 'unified',
        'data-wrap': wrap ? 'true' : undefined,
        style: numWidthStyle,
        tabIndex: 0,
        role: 'region',
        'aria-label': file.path,
      },
      h('div', { className: 'gr-diff-surface' },
        processed.map(({ hunk, data }, hunkIndex) =>
          h('section', { key: hunkIndex, className: 'gr-hunk' },
            renderHunkHeader(hunk),
            isSplit ? data.split.map(renderSplitRow) : data.unified.map(renderUnifiedRow)))));
    }

    return { FileTree, SplitDiff };
  }

  const css = `
    .gr-tree { min-width: 0; color: var(--dsw-alias-label-primary); display: flex; flex-direction: column; gap: 4px; }
    .gr-tree-search { position: relative; display: flex; align-items: center; margin: 2px 2px 4px; }
    .gr-tree-search-icon { position: absolute; left: 8px; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); pointer-events: none; }
    .gr-tree-search-input { width: 100%; height: 26px; padding: 0 22px 0 26px; border: 0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l1)); border-radius: var(--dsw-radius-sm, 6px); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; outline: none; }
    .gr-tree-search-input:focus { border-color: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); }
    .gr-tree-search-input::-webkit-search-cancel-button { display: none; }
    .gr-tree-search-clear { position: absolute; right: 4px; width: 18px; height: 18px; display: inline-flex; align-items: center; justify-content: center; padding: 0; border: 0; border-radius: 4px; background: transparent; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); font-size: 14px; line-height: 1; cursor: pointer; }
    .gr-tree-search-clear:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
    .gr-tree-empty { margin: 12px 8px; font-size: 12px; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); text-align: center; }
    .gr-tree .gr-tree-list { list-style: none; margin: 0; padding: 0; }
    .gr-tree .gr-tree-directory > .gr-tree-list { margin-inline-start: 10px; padding-inline-start: 8px; border-inline-start: 1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1)); }
    .gr-tree .gr-tree-row { display: flex; align-items: center; gap: 5px; width: 100%; min-height: 27px; box-sizing: border-box; padding: 3px 6px; border: 0; border-radius: var(--dsw-radius-sm, 6px); background: transparent; color: inherit; font: inherit; font-size: 12px; line-height: 18px; text-align: start; cursor: pointer; transition: background-color 110ms ease, color 110ms ease; }
    .gr-tree .gr-tree-toggle { color: var(--dsw-alias-label-secondary); font-weight: 500; }
    .gr-tree .gr-tree-row:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-primary); }
    .gr-tree .gr-tree-row[aria-current=true] { background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)) 12%, transparent); color: var(--dsw-alias-label-primary); font-weight: 500; box-shadow: inset 2px 0 0 var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); }
    .gr-tree .gr-tree-row:focus-visible, .gr-split:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary))); outline-offset: -2px; }
    .gr-tree-chevron { flex: none; width: 12px; height: 12px; display: inline-flex; align-items: center; justify-content: center; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); }
    .gr-tree-chevron-svg { transition: transform 120ms ease; }
    .gr-tree-chevron-svg.is-open { transform: rotate(90deg); }
    .gr-tree-folder-svg { flex: none; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); }
    .gr-tree-icon { flex: none; width: 15px; height: 15px; display: inline-flex; align-items: center; justify-content: center; color: var(--dsw-alias-label-secondary); }
    .gr-tree-name { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    .gr-tree-meta { flex: none; display: inline-flex; align-items: center; gap: 5px; }
    .gr-tree-counts { display: inline-flex; align-items: center; gap: 3px; font-size: 11px; font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-variant-numeric: tabular-nums; white-space: nowrap; }
    .gr-tree-added { color: var(--dsw-alias-file-diff-added-marker, var(--dsw-alias-state-success-primary)); }
    .gr-tree-deleted { color: var(--dsw-alias-file-diff-deleted-marker, var(--dsw-alias-state-error-primary)); }
    .gr-tree-status { flex: none; min-width: 16px; height: 16px; padding: 0 3px; display: inline-flex; align-items: center; justify-content: center; border-radius: 4px; font-size: 10px; font-weight: 600; font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); line-height: 1; }
    .gr-tree-status-added, .gr-tree-status-untracked { color: var(--dsw-alias-file-diff-added-marker, var(--dsw-alias-state-success-primary)); background: var(--dsw-alias-file-diff-added-bg, color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent)); }
    .gr-tree-status-deleted { color: var(--dsw-alias-file-diff-deleted-marker, var(--dsw-alias-state-error-primary)); background: var(--dsw-alias-file-diff-deleted-bg, color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent)); }
    .gr-tree-status-modified, .gr-tree-status-renamed { color: var(--dsw-alias-state-warn-primary); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent); }

    .gr-split {
      --gr-add-bg: var(--dsw-alias-file-diff-added-bg, color-mix(in srgb, var(--dsw-alias-state-success-primary) 11%, var(--dsw-alias-bg-base)));
      --gr-add-gutter: var(--dsw-alias-file-diff-added-gutter, color-mix(in srgb, var(--dsw-alias-state-success-primary) 16%, var(--dsw-alias-bg-base)));
      --gr-add-marker: var(--dsw-alias-file-diff-added-marker, var(--dsw-alias-state-success-primary));
      --gr-add-word: color-mix(in srgb, var(--gr-add-marker) 26%, transparent);
      --gr-del-bg: var(--dsw-alias-file-diff-deleted-bg, color-mix(in srgb, var(--dsw-alias-state-error-primary) 11%, var(--dsw-alias-bg-base)));
      --gr-del-gutter: var(--dsw-alias-file-diff-deleted-gutter, color-mix(in srgb, var(--dsw-alias-state-error-primary) 16%, var(--dsw-alias-bg-base)));
      --gr-del-marker: var(--dsw-alias-file-diff-deleted-marker, var(--dsw-alias-state-error-primary));
      --gr-del-word: color-mix(in srgb, var(--gr-del-marker) 26%, transparent);
      --gr-empty-bg: color-mix(in srgb, var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1)) 55%, transparent);
      min-width: 0;
      overflow-x: auto;
      color: var(--dsw-alias-label-primary);
      background: var(--dsw-alias-bg-base);
      font: var(--dsw-font-markdown-code-block, 12px/21px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
      tab-size: 4;
    }
    .gr-split[data-view='unified']:not([data-wrap='true']) .gr-diff-surface {
      display: grid;
      grid-template-columns: minmax(max-content, 100%);
    }
    .gr-split[data-view='split'] .gr-diff-surface {
      display: flex;
      flex-direction: column;
      min-width: 100%;
    }
    .gr-hunk { margin-bottom: 6px; }
    .gr-hunk:last-child { margin-bottom: 16px; }
    .gr-hunk-bar {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 5px 12px;
      border-top: 0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l1));
      border-bottom: 0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l1));
      background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)) 6%, var(--dsw-alias-bg-layer-1));
      color: var(--dsw-alias-label-secondary);
      font-size: 11px;
      line-height: 18px;
      user-select: none;
      white-space: pre;
    }
    .gr-hunk:first-child .gr-hunk-bar { border-top: 0; }
    .gr-hunk-range { color: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); font-weight: 500; opacity: 0.9; }
    .gr-hunk-context { color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

    .gr-diff-row {
      display: grid;
      grid-template-columns: var(--gr-num-w, 42px) var(--gr-num-w, 42px) 18px minmax(0, 1fr);
      min-height: 22px;
      line-height: 22px;
      white-space: pre;
    }
    .gr-split[data-view='unified']:not([data-wrap='true']) .gr-diff-row {
      grid-template-columns: var(--gr-num-w, 42px) var(--gr-num-w, 42px) 18px max-content;
    }
    .gr-split[data-wrap='true'] .gr-diff-row,
    .gr-split[data-wrap='true'] .gr-split-pair {
      white-space: pre-wrap;
    }
    .gr-split[data-wrap='true'] .gr-diff-code {
      overflow-wrap: anywhere;
    }

    .gr-diff-num {
      padding: 0 7px 0 6px;
      text-align: end;
      user-select: none;
      color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
      font-size: 11px;
      font-variant-numeric: tabular-nums;
      opacity: 0.78;
    }
    .gr-diff-sign {
      text-align: center;
      user-select: none;
      font-weight: 600;
      font-size: 12px;
    }
    .dsh-git-review .gr-diff-code,
    .gr-split .gr-diff-code {
      display: block;
      margin: 0;
      padding: 0 14px 0 4px;
      border: 0;
      border-radius: 0;
      outline: 0;
      box-shadow: none;
      background: transparent;
      color: inherit;
      font: inherit;
      white-space: inherit;
    }

    .gr-diff-row.is-ctx:hover,
    .gr-split-cell.is-ctx:hover {
      background: color-mix(in srgb, var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1)) 55%, transparent);
    }
    .gr-diff-row.is-add,
    .gr-split-cell.is-add {
      background: var(--gr-add-bg);
    }
    .gr-diff-row.is-add .gr-diff-num,
    .gr-split-cell.is-add .gr-diff-num {
      background: var(--gr-add-gutter);
      color: var(--gr-add-marker);
      opacity: 1;
    }
    .gr-diff-row.is-add .gr-diff-num:first-child,
    .gr-split-cell.is-add .gr-diff-num:first-child {
      box-shadow: inset 3px 0 0 var(--gr-add-marker);
    }
    .gr-diff-row.is-add .gr-diff-sign,
    .gr-split-cell.is-add .gr-diff-sign {
      color: var(--gr-add-marker);
    }

    .gr-diff-row.is-del,
    .gr-split-cell.is-del {
      background: var(--gr-del-bg);
    }
    .gr-diff-row.is-del .gr-diff-num,
    .gr-split-cell.is-del .gr-diff-num {
      background: var(--gr-del-gutter);
      color: var(--gr-del-marker);
      opacity: 1;
    }
    .gr-diff-row.is-del .gr-diff-num:first-child,
    .gr-split-cell.is-del .gr-diff-num:first-child {
      box-shadow: inset 3px 0 0 var(--gr-del-marker);
    }
    .gr-diff-row.is-del .gr-diff-sign,
    .gr-split-cell.is-del .gr-diff-sign {
      color: var(--gr-del-marker);
    }

    .gr-word-add,
    .gr-word-del {
      color: inherit;
      border-radius: 3px;
      padding: 1px 0;
      box-decoration-break: clone;
      -webkit-box-decoration-break: clone;
    }
    .gr-word-add { background: var(--gr-add-word); }
    .gr-word-del { background: var(--gr-del-word); }

    .gr-split-pair {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      min-height: 22px;
      line-height: 22px;
      white-space: pre;
    }
    .gr-split-cell {
      display: grid;
      grid-template-columns: var(--gr-num-w, 42px) 16px minmax(0, 1fr);
      min-width: 0;
    }
    .gr-split-cell + .gr-split-cell {
      border-inline-start: 0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l1));
    }
    .gr-split:not([data-wrap='true']) .gr-split-cell .gr-diff-code {
      overflow-x: auto;
      scrollbar-width: none;
    }
    .gr-split-cell.is-empty { background: var(--gr-empty-bg); }

    .gr-diff-no-newline,
    .gr-diff-no-newline-banner {
      color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
      font-style: italic;
      font-size: 11px;
    }
    .gr-diff-no-newline-banner { padding: 3px 12px; }
    .gr-diff-empty-state { display: flex; align-items: center; justify-content: center; min-height: 160px; padding: 24px; }
    .gr-split-message { margin: 0; font-size: 13px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; text-align: center; }
  `;

  return { createReviewViews, splitHunk, buildTree, compactTree, computeIntralineDiff, buildHunkData, css };
}
