window.__ModuleLoader__.load({
  id: '@local/dsh-git-review',
  factory(require) {
    const React = require('react');
    const { Component, createElement: h, useCallback, useEffect, useMemo, useRef, useState } = React;
    let primitives = null;
    try {
      primitives = require('@deepseek-ai/dsh-client-ui-primitives');
    } catch {
      try { primitives = require('@deepseek-ai/dsh-client-ui-primitives/client'); } catch { primitives = null; }
    }
    const useSafeCodeHighlighter = typeof primitives?.useCodeHighlighter === 'function'
      ? primitives.useCodeHighlighter
      : () => undefined;
    const languageForPath = typeof primitives?.languageForPath === 'function'
      ? primitives.languageForPath
      : () => undefined;
    const FileTypeIcon = primitives?.FileTypeIcon || null;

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

    const views = createReviewModule();
    const { FileTree, SplitDiff } = views.createReviewViews(React, { FileTypeIcon });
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
        filterFiles: '筛选文件…', noMatchingFiles: '没有匹配的文件。',
        unifiedView: '单列视图', splitView: '双栏对比', wrapLines: '自动换行',
        toggleTree: '切换文件树', copyPath: '复制路径', copied: '已复制',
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
        filterFiles: 'Filter files…', noMatchingFiles: 'No matching files.',
        unifiedView: 'Unified view', splitView: 'Split view', wrapLines: 'Wrap lines',
        toggleTree: 'Toggle file tree', copyPath: 'Copy path', copied: 'Copied',
      },
    };
    const css = `
      .dsh-git-review {
        container-type: inline-size;
        box-sizing: border-box;
        height: 100%;
        min-height: 0;
        width: 100%;
        display: flex;
        flex-direction: column;
        overflow: hidden;
        color: var(--dsw-alias-label-primary);
        background: var(--dsw-alias-bg-base);
        font-size: 12px;
        line-height: 18px;
      }
      .dsh-git-review * { box-sizing: border-box; }
      .dsh-git-review :focus-visible {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)));
        outline-offset: 1px;
      }

      /* Top controls bar */
      .dsh-git-review .gr-header-wrap {
        position: relative;
        flex: none;
        background: var(--dsw-alias-bg-base);
        border-bottom: 0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l1));
      }
      .dsh-git-review .gr-controls {
        display: grid;
        grid-template-columns: minmax(96px, 1fr) minmax(96px, 1fr) minmax(140px, 1.55fr) auto;
        align-items: end;
        gap: 6px;
        padding: 8px 10px;
        overflow-x: auto;
      }
      .dsh-git-review .gr-label {
        display: flex;
        flex-direction: column;
        gap: 3px;
        min-width: 0;
        font-size: 11px;
        font-weight: 500;
        color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
      }
      .dsh-git-review .gr-select-wrap {
        position: relative;
        display: flex;
        align-items: center;
      }
      .dsh-git-review .gr-select-wrap select {
        width: 100%;
        min-width: 0;
        height: 28px;
        padding: 0 24px 0 8px;
        appearance: none;
        -webkit-appearance: none;
        font: inherit;
        font-size: 12px;
        font-weight: 400;
        color: var(--dsw-alias-label-primary);
        background: var(--dsw-alias-bg-layer-1);
        border: 0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l1));
        border-radius: var(--dsw-radius-sm, 6px);
        cursor: pointer;
        text-overflow: ellipsis;
        transition: border-color 110ms ease, background-color 110ms ease;
      }
      .dsh-git-review .gr-select-wrap select:hover {
        background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2));
      }
      .dsh-git-review .gr-select-wrap select:focus {
        border-color: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary));
      }
      .dsh-git-review .gr-select-caret {
        position: absolute;
        right: 7px;
        pointer-events: none;
        color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
      }
      .dsh-git-review .gr-icon-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        height: 28px;
        min-width: 28px;
        padding: 0 8px;
        border: 0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l1));
        border-radius: var(--dsw-radius-sm, 6px);
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-secondary);
        font: inherit;
        font-size: 12px;
        cursor: pointer;
        transition: background-color 110ms ease, color 110ms ease, border-color 110ms ease;
      }
      .dsh-git-review .gr-icon-btn:hover:not(:disabled) {
        background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2));
        color: var(--dsw-alias-label-primary);
      }
      .dsh-git-review .gr-icon-btn:disabled { opacity: 0.5; cursor: default; }
      .dsh-git-review .gr-icon-btn[aria-pressed='true'] {
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)) 14%, transparent);
        border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)) 40%, transparent);
        color: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary));
      }
      .dsh-git-review .gr-ghost-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        height: 24px;
        min-width: 24px;
        padding: 0 6px;
        border: 0;
        border-radius: var(--dsw-radius-sm, 5px);
        background: transparent;
        color: var(--dsw-alias-label-secondary);
        font: inherit;
        font-size: 11px;
        cursor: pointer;
        transition: background-color 110ms ease, color 110ms ease;
      }
      .dsh-git-review .gr-ghost-btn:hover {
        background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2));
        color: var(--dsw-alias-label-primary);
      }
      .dsh-git-review .gr-ghost-btn[aria-pressed='true'] {
        background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2));
        color: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary));
      }

      @keyframes gr-spin { to { transform: rotate(360deg); } }
      .dsh-git-review .gr-spinning { animation: gr-spin 850ms linear infinite; }
      @keyframes gr-progress {
        0% { transform: translateX(-100%); }
        100% { transform: translateX(300%); }
      }
      .dsh-git-review .gr-loading-bar {
        position: absolute;
        left: 0;
        right: 0;
        bottom: 0;
        height: 2px;
        overflow: hidden;
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)) 14%, transparent);
      }
      .dsh-git-review .gr-loading-bar::after {
        content: '';
        display: block;
        width: 35%;
        height: 100%;
        border-radius: 2px;
        background: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary));
        animation: gr-progress 1.1s ease-in-out infinite;
      }

      /* Summary & view controls strip */
      .dsh-git-review .gr-summary {
        flex: none;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-height: 32px;
        padding: 4px 10px;
        border-bottom: 0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l1));
        background: var(--dsw-alias-bg-base);
      }
      .dsh-git-review .gr-summary-left {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }
      .dsh-git-review .gr-summary-count {
        font-weight: 500;
        color: var(--dsw-alias-label-secondary);
        white-space: nowrap;
      }
      .dsh-git-review .gr-summary-totals {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
        font-size: 11px;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      .dsh-git-review .gr-summary-right {
        display: flex;
        align-items: center;
        gap: 4px;
        flex: none;
      }
      .dsh-git-review .gr-segmented {
        display: inline-flex;
        align-items: center;
        padding: 2px;
        gap: 1px;
        border-radius: var(--dsw-radius-sm, 6px);
        background: var(--dsw-alias-bg-layer-1);
        border: 0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l1));
      }
      .dsh-git-review .gr-segmented button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        height: 20px;
        padding: 0 7px;
        border: 0;
        border-radius: 4px;
        background: transparent;
        color: var(--dsw-alias-label-secondary);
        font: inherit;
        font-size: 11px;
        cursor: pointer;
        transition: background-color 110ms ease, color 110ms ease;
      }
      .dsh-git-review .gr-segmented button:hover {
        color: var(--dsw-alias-label-primary);
      }
      .dsh-git-review .gr-segmented button[aria-pressed='true'] {
        background: var(--dsw-alias-bg-base);
        color: var(--dsw-alias-label-primary);
        font-weight: 500;
        box-shadow: 0 1px 2px rgb(0 0 0 / 0.08);
      }

      /* Alerts & empty banners */
      .dsh-git-review .gr-note {
        margin: 0;
        padding: 7px 12px;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
        background: var(--dsw-alias-bg-layer-1);
        border-bottom: 0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l1));
        overflow-wrap: anywhere;
      }
      .dsh-git-review .gr-error {
        color: var(--dsw-alias-state-error-primary);
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, var(--dsw-alias-bg-base));
      }
      .dsh-git-review .gr-empty-banner {
        flex: 1;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 8px;
        padding: 32px 16px;
        color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
        text-align: center;
      }
      .dsh-git-review .gr-empty-banner p { margin: 0; font-size: 13px; color: var(--dsw-alias-label-secondary); }

      /* Split workspace: file tree + diff viewer */
      .dsh-git-review .gr-layout {
        flex: 1;
        min-height: 0;
        display: grid;
        grid-template-columns: clamp(160px, 27%, 270px) minmax(0, 1fr);
        overflow: hidden;
      }
      .dsh-git-review .gr-layout.is-tree-hidden {
        grid-template-columns: minmax(0, 1fr);
      }
      .dsh-git-review .gr-tree-pane {
        min-width: 0;
        overflow: auto;
        border-inline-end: 0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l1));
        background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 45%, var(--dsw-alias-bg-base));
        padding: 6px;
      }
      .dsh-git-review .gr-diff-pane {
        min-width: 0;
        display: flex;
        flex-direction: column;
        overflow: auto;
        background: var(--dsw-alias-bg-base);
      }

      /* Sticky modern file header */
      .dsh-git-review .gr-file-header {
        position: sticky;
        top: 0;
        z-index: 2;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-height: 38px;
        padding: 6px 10px 6px 12px;
        border-bottom: 0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l1));
        background: linear-gradient(var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1)), var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1))), var(--dsw-alias-bg-base);
      }
      .dsh-git-review .gr-file-title-group {
        display: flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
        flex: 1;
      }
      .dsh-git-review .gr-file-path {
        display: flex;
        align-items: baseline;
        min-width: 0;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
        font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
        font-size: 12px;
      }
      .dsh-git-review .gr-file-dir {
        color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .dsh-git-review .gr-file-base {
        color: var(--dsw-alias-label-primary);
        font-weight: 600;
        flex: none;
      }
      .dsh-git-review .gr-file-rename-arrow {
        color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
        margin: 0 5px;
        flex: none;
      }
      .dsh-git-review .gr-file-right {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex: none;
      }
      .dsh-git-review .gr-pill {
        display: inline-flex;
        align-items: center;
        height: 18px;
        padding: 0 6px;
        border-radius: 4px;
        font-size: 10.5px;
        font-weight: 500;
        line-height: 1;
        white-space: nowrap;
      }
      .dsh-git-review .gr-lang-pill {
        background: var(--dsw-alias-bg-layer-1);
        border: 0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l1));
        color: var(--dsw-alias-label-secondary);
        font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
        text-transform: lowercase;
      }
      .dsh-git-review .gr-status-pill-added,
      .dsh-git-review .gr-status-pill-untracked {
        color: var(--dsw-alias-file-diff-added-marker, var(--dsw-alias-state-success-primary));
        background: var(--dsw-alias-file-diff-added-bg, color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent));
      }
      .dsh-git-review .gr-status-pill-deleted {
        color: var(--dsw-alias-file-diff-deleted-marker, var(--dsw-alias-state-error-primary));
        background: var(--dsw-alias-file-diff-deleted-bg, color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent));
      }
      .dsh-git-review .gr-status-pill-modified,
      .dsh-git-review .gr-status-pill-renamed {
        color: var(--dsw-alias-state-warn-primary);
        background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent);
      }
      .dsh-git-review .gr-stat-bar {
        display: inline-flex;
        align-items: center;
        gap: 2px;
      }
      .dsh-git-review .gr-stat-block {
        width: 6px;
        height: 6px;
        border-radius: 1.5px;
        background: var(--dsw-alias-border-l2, var(--dsw-alias-border-l1));
      }
      .dsh-git-review .gr-stat-block.is-add { background: var(--dsw-alias-file-diff-added-marker, var(--dsw-alias-state-success-primary)); }
      .dsh-git-review .gr-stat-block.is-del { background: var(--dsw-alias-file-diff-deleted-marker, var(--dsw-alias-state-error-primary)); }

      @container (max-width: 460px) {
        .dsh-git-review .gr-controls {
          grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        }
        .dsh-git-review .gr-stat-bar,
        .dsh-git-review .gr-lang-pill,
        .dsh-git-review .gr-btn-text {
          display: none;
        }
      }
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

    function SelectCaret() {
      return h('svg', { className: 'gr-select-caret', width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M3 4.5L6 7.5L9 4.5', stroke: 'currentColor', strokeWidth: 1.35, strokeLinecap: 'round', strokeLinejoin: 'round' }));
    }

    function RefreshSvg({ spinning }) {
      return h('svg', { className: spinning ? 'gr-spinning' : undefined, width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M13.25 8a5.25 5.25 0 1 1-1.3-3.45M13.25 2.75v2.75H10.5', stroke: 'currentColor', strokeWidth: 1.35, strokeLinecap: 'round', strokeLinejoin: 'round' }));
    }

    function SidebarSvg() {
      return h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('rect', { x: 2, y: 2.5, width: 12, height: 11, rx: 2, stroke: 'currentColor', strokeWidth: 1.25 }),
        h('path', { d: 'M6 2.5v11', stroke: 'currentColor', strokeWidth: 1.25 }));
    }

    function WrapSvg() {
      return h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M2.5 4h11M2.5 8h8.25a2.25 2.25 0 0 1 0 4.5H8.5m0 0 1.75-1.75M8.5 12.5l1.75 1.75M2.5 12h3', stroke: 'currentColor', strokeWidth: 1.25, strokeLinecap: 'round', strokeLinejoin: 'round' }));
    }

    function CopySvg({ copied }) {
      return copied
        ? h('svg', { width: 13, height: 13, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
          h('path', { d: 'M3.25 8.5 6.5 11.75 12.75 4.75', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' }))
        : h('svg', { width: 13, height: 13, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
          h('rect', { x: 5.5, y: 5.5, width: 8, height: 8, rx: 1.5, stroke: 'currentColor', strokeWidth: 1.25 }),
          h('path', { d: 'M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5', stroke: 'currentColor', strokeWidth: 1.25 }));
    }

    function DiffStatBar({ additions, deletions }) {
      const total = additions + deletions;
      if (total <= 0) return null;
      const blocks = 5;
      let addBlocks = Math.round((additions / total) * blocks);
      let delBlocks = Math.round((deletions / total) * blocks);
      if (additions > 0 && addBlocks === 0) addBlocks = 1;
      if (deletions > 0 && delBlocks === 0) delBlocks = 1;
      while (addBlocks + delBlocks > blocks) {
        if (addBlocks >= delBlocks && addBlocks > 1) addBlocks -= 1;
        else delBlocks -= 1;
      }
      const neutralBlocks = Math.max(0, blocks - addBlocks - delBlocks);
      const items = [];
      for (let i = 0; i < addBlocks; i += 1) items.push('is-add');
      for (let i = 0; i < delBlocks; i += 1) items.push('is-del');
      for (let i = 0; i < neutralBlocks; i += 1) items.push('');
      return h('span', { className: 'gr-stat-bar', 'aria-hidden': true },
        items.map((cls, index) => h('span', { key: index, className: `gr-stat-block ${cls}` })));
    }

    function splitFilePath(path) {
      const slash = path.lastIndexOf('/');
      if (slash === -1) return { dir: '', base: path };
      return { dir: path.slice(0, slash + 1), base: path.slice(slash + 1) };
    }

    function Review({ ctx, sessionId, tab, t }) {
      const [revision, setRevision] = useState(0);
      const [repository, setRepository] = useState('');
      const [branch, setBranch] = useState('');
      const [diffChoice, setDiffChoice] = useState('working');
      const [selected, setSelected] = useState('');
      const [viewMode, setViewMode] = useState('unified');
      const [wrap, setWrap] = useState(false);
      const [treeVisible, setTreeVisible] = useState(true);
      const [copied, setCopied] = useState(false);
      const copyTimerRef = useRef(null);

      useEffect(() => () => { if (copyTimerRef.current) clearTimeout(copyTimerRef.current); }, []);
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
      const language = file ? languageForPath(file.path) : undefined;
      const highlighter = useSafeCodeHighlighter(language);

      const totals = useMemo(() => {
        let additions = 0;
        let deletions = 0;
        for (const item of files) {
          additions += item.additions || 0;
          deletions += item.deletions || 0;
        }
        return { additions, deletions };
      }, [files]);

      const copyPath = useCallback(() => {
        if (!file || !navigator.clipboard?.writeText) return;
        navigator.clipboard.writeText(file.path).then(() => {
          setCopied(true);
          if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
          copyTimerRef.current = setTimeout(() => setCopied(false), 1200);
        }).catch(() => {});
      }, [file]);

      const warnings = [...new Set([...(repositories.value?.warnings ?? []), ...(history.value?.warnings ?? []), ...(diff.value?.warnings ?? [])])];
      const error = repositories.error || history.error || (enabled && diff.error);
      const loading = repositories.loading || (activeRepository !== undefined && history.loading) || (enabled && diff.loading);
      const option = (value, labelText) => h('option', { key: value, value }, labelText);
      const selectControl = (text, value, onChange, options) => h('label', { className: 'gr-label' },
        t(text),
        h('span', { className: 'gr-select-wrap' },
          h('select', { value: value ?? '', onChange: event => onChange(event.target.value) }, options),
          h(SelectCaret)));
      const commitOptions = commits.map(commit => option(commit.sha, `${commit.shortHash || commit.sha.slice(0, 8)} ${commit.subject}`));

      const fileStatus = file ? (file.untracked ? 'untracked' : file.status) : null;
      const pathParts = file ? splitFilePath(file.path) : null;

      return h('section', { className: 'dsh-git-review', 'aria-label': t('title') },
        h('style', null, css),
        h('div', { className: 'gr-header-wrap' },
          h('div', { className: 'gr-controls' },
            selectControl('repository', activeRepository, value => { setRepository(value); setBranch(''); setDiffChoice('working'); setSelected(''); }, choices.map(item => option(item.path, item.path))),
            selectControl('branchSelect', selectedBranch, value => { setBranch(value); setDiffChoice('working'); setSelected(''); }, [
              ...(!ownBranch ? [option('', t('currentBranch'))] : []),
              ...(branch && !branches.some(item => item.ref === branch) ? [option(branch, branch.replace(/^refs\/(heads|remotes)\//, ''))] : []),
              ...branches.map(item => option(item.ref, item.name)),
            ]),
            selectControl('diffSelect', activeDiff, value => { setDiffChoice(value); setSelected(''); }, [
              option(isOwnBranch ? 'working' : 'branch', t(isOwnBranch ? 'working' : 'branchChanges')),
              ...commitOptions,
            ]),
            h('button', {
              type: 'button',
              className: 'gr-icon-btn',
              onClick: refresh,
              disabled: loading,
              title: t('refresh'),
              'aria-label': t('refresh'),
            }, h(RefreshSvg, { spinning: loading }), h('span', { className: 'gr-btn-text' }, t('refresh'))),
          ),
          loading && h('div', { className: 'gr-loading-bar', role: 'progressbar', 'aria-label': t('loading') }),
        ),
        error && h('p', { className: 'gr-note gr-error', role: 'alert' }, error),
        warnings.map(warning => h('p', { key: warning, className: 'gr-note', role: 'status' }, warning)),
        !repositories.loading && !repositories.error && choices.length === 0 && h('div', { className: 'gr-empty-banner', role: 'status' },
          h('p', null, t('noRepositories'))),
        enabled && !loading && !error && files.length === 0 && h('div', { className: 'gr-empty-banner', role: 'status' },
          h('p', null, t('empty'))),
        files.length > 0 && h('div', { className: 'gr-summary' },
          h('div', { className: 'gr-summary-left' },
            h('button', {
              type: 'button',
              className: 'gr-ghost-btn',
              'aria-pressed': treeVisible,
              title: t('toggleTree'),
              'aria-label': t('toggleTree'),
              onClick: () => setTreeVisible(value => !value),
            }, h(SidebarSvg)),
            h('span', { className: 'gr-summary-count', role: 'status' }, t('files', { count: files.length })),
            h('span', { className: 'gr-summary-totals', 'aria-hidden': true },
              totals.additions > 0 && h('span', { className: 'gr-tree-added' }, `+${totals.additions}`),
              totals.deletions > 0 && h('span', { className: 'gr-tree-deleted' }, `−${totals.deletions}`)),
          ),
          h('div', { className: 'gr-summary-right' },
            h('div', { className: 'gr-segmented', role: 'group', 'aria-label': t('diffSelect') },
              h('button', {
                type: 'button',
                'aria-pressed': viewMode === 'unified',
                title: t('unifiedView'),
                onClick: () => setViewMode('unified'),
              }, t('unifiedView')),
              h('button', {
                type: 'button',
                'aria-pressed': viewMode === 'split',
                title: t('splitView'),
                onClick: () => setViewMode('split'),
              }, t('splitView'))),
            h('button', {
              type: 'button',
              className: 'gr-ghost-btn',
              'aria-pressed': wrap,
              title: t('wrapLines'),
              'aria-label': t('wrapLines'),
              onClick: () => setWrap(value => !value),
            }, h(WrapSvg)),
          ),
        ),
        files.length > 0 && h('div', { className: `gr-layout${treeVisible ? '' : ' is-tree-hidden'}` },
          treeVisible && h('div', { className: 'gr-tree-pane' },
            h(FileTree, { key: activeRepository, files, selected: file?.path, onSelect: setSelected, t })),
          h('div', { className: 'gr-diff-pane' },
            file && h('div', { className: 'gr-file-header' },
              h('div', { className: 'gr-file-title-group' },
                FileTypeIcon && h('span', { className: 'gr-tree-icon', 'aria-hidden': true }, h(FileTypeIcon, { path: file.path, size: 16 })),
                h('div', { className: 'gr-file-path', title: file.previousPath ? `${file.previousPath} → ${file.path}` : file.path },
                  file.previousPath && h('span', { className: 'gr-file-dir' }, file.previousPath),
                  file.previousPath && h('span', { className: 'gr-file-rename-arrow' }, '→'),
                  pathParts.dir && h('span', { className: 'gr-file-dir' }, pathParts.dir),
                  h('span', { className: 'gr-file-base' }, pathParts.base)),
              ),
              h('div', { className: 'gr-file-right' },
                language && h('span', { className: 'gr-pill gr-lang-pill' }, language),
                h('span', { className: `gr-pill gr-status-pill-${fileStatus}` }, t(fileStatus)),
                h('span', { className: 'gr-tree-counts' },
                  file.additions > 0 && h('span', { className: 'gr-tree-added' }, `+${file.additions}`),
                  file.deletions > 0 && h('span', { className: 'gr-tree-deleted' }, `−${file.deletions}`)),
                h(DiffStatBar, { additions: file.additions, deletions: file.deletions }),
                h('button', {
                  type: 'button',
                  className: 'gr-ghost-btn',
                  title: copied ? t('copied') : t('copyPath'),
                  'aria-label': copied ? t('copied') : t('copyPath'),
                  onClick: copyPath,
                }, h(CopySvg, { copied })),
              ),
            ),
            file
              ? h(SplitDiff, { file, t, highlighter, viewMode, wrap })
              : h('div', { className: 'gr-diff-empty-state' }, h('p', { className: 'gr-split-message' }, t('chooseFile')))),
        ),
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
          h('button', { className: 'gr-icon-btn', onClick: () => this.setState({ error: null }) }, this.props.t('refresh')));
      }
    }
    function Icon({ size = 18, className } = {}) {
      return h('svg', { width: size, height: size, className, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', 'aria-hidden': true },
        h('rect', { x: 3, y: 4, width: 18, height: 16, rx: 3 }), h('path', { d: 'M7 10h5m-2.5-2.5v5M13 15h4' }));
    }
    return {
      inject: ['slots', 'locale', 'sidebarRightTabs'],
      apply(ctx) {
        for (const [locale, dictionary] of Object.entries(dictionaries)) ctx.effect(() => ctx.locale.register(kind, locale, dictionary));
        const title = () => ctx.locale.bind(kind)('title');
        ctx.effect(() => ctx.sidebarRightTabs.register({ id, kind, title, keepMounted: true, guide: [{ id: kind, order: 30, title, description: () => ctx.locale.bind(kind)('guide'), icon: Icon }] }));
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
