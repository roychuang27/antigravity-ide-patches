'use strict';

/**
 * Returns the HTML + CSS + JS snippet injected into the outer WebviewPanel shell
 * (above the Jetski iframe) to render the dedicated floating Conversations Overlay
 * (full-text search, Group By, Sort By, Archived Only, Mark All Read, inline Rename,
 * Pin, Archive, Delete, + New, Plugins, Settings).
 */
function getOverlayInjectionSnippet() {
  return `<style id="agy-conv-overlay-style">
  #agy-conv-overlay {
    position: fixed;
    inset: 0;
    z-index: 2147483640;
    display: none;
    align-items: flex-start;
    justify-content: center;
    padding-top: 44px;
    background: rgba(0, 0, 0, 0.45);
    backdrop-filter: blur(4px);
    font-family: var(--vscode-font-family, system-ui, sans-serif);
    font-size: 13px;
    color: var(--vscode-foreground, #cccccc);
  }
  #agy-conv-overlay.open {
    display: flex;
  }
  .agy-ov-card {
    width: min(680px, calc(100vw - 32px));
    max-height: min(640px, calc(100vh - 88px));
    display: flex;
    flex-direction: column;
    background: var(--vscode-quickInput-background, var(--vscode-editorWidget-background, #1e1e1e));
    border: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.14));
    border-radius: 10px;
    box-shadow: 0 16px 48px rgba(0, 0, 0, 0.55);
    overflow: hidden;
  }
  .agy-ov-header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 12px;
    border-bottom: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.1));
  }
  .agy-ov-search {
    flex: 1;
    min-width: 0;
    background: var(--vscode-input-background, rgba(255,255,255,0.06));
    color: var(--vscode-input-foreground, inherit);
    border: 1px solid var(--vscode-input-border, rgba(255,255,255,0.14));
    border-radius: 6px;
    padding: 6px 10px;
    font-size: 13px;
    font-family: inherit;
    outline: none;
  }
  .agy-ov-search:focus {
    border-color: var(--vscode-focusBorder, #3794ff);
  }
  .agy-ov-btn {
    background: var(--vscode-button-secondaryBackground, rgba(255,255,255,0.08));
    color: var(--vscode-button-secondaryForeground, inherit);
    border: 1px solid transparent;
    border-radius: 5px;
    padding: 5px 9px;
    font-size: 12px;
    font-family: inherit;
    cursor: pointer;
    white-space: nowrap;
  }
  .agy-ov-btn:hover {
    background: var(--vscode-button-secondaryHoverBackground, rgba(255,255,255,0.15));
  }
  .agy-ov-btn.primary {
    background: var(--vscode-button-background, #007acc);
    color: var(--vscode-button-foreground, #ffffff);
  }
  .agy-ov-btn.primary:hover {
    background: var(--vscode-button-hoverBackground, #0062a3);
  }
  .agy-ov-btn.active {
    border-color: var(--vscode-focusBorder, #3794ff);
    background: var(--vscode-list-activeSelectionBackground, rgba(55,148,255,0.22));
  }
  .agy-ov-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 7px 12px;
    font-size: 12px;
    color: var(--vscode-descriptionForeground, #999);
    border-bottom: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.08));
  }
  .agy-ov-toolbar label {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .agy-ov-select {
    background: var(--vscode-dropdown-background, #252526);
    color: var(--vscode-dropdown-foreground, inherit);
    border: 1px solid var(--vscode-dropdown-border, rgba(255,255,255,0.14));
    border-radius: 4px;
    padding: 2px 6px;
    font-size: 12px;
    font-family: inherit;
    outline: none;
  }
  .agy-ov-spacer { flex: 1; }
  .agy-ov-list {
    flex: 1;
    overflow-y: auto;
    padding: 6px;
  }
  .agy-ov-group-title {
    padding: 6px 8px 3px;
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--vscode-descriptionForeground, #888);
  }
  .agy-ov-row {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 7px 9px;
    border-radius: 6px;
    cursor: pointer;
    position: relative;
  }
  .agy-ov-row:hover {
    background: var(--vscode-list-hoverBackground, rgba(255,255,255,0.06));
  }
  .agy-ov-row.selected {
    background: var(--vscode-list-activeSelectionBackground, rgba(55,148,255,0.2));
    color: var(--vscode-list-activeSelectionForeground, inherit);
  }
  .agy-ov-dot {
    width: 16px;
    text-align: center;
    flex-shrink: 0;
    margin-top: 1px;
    font-size: 12px;
  }
  .agy-ov-main {
    flex: 1;
    min-width: 0;
  }
  .agy-ov-title-line {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .agy-ov-title {
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .agy-ov-badge {
    font-size: 10px;
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--vscode-badge-background, rgba(255,255,255,0.12));
    color: var(--vscode-badge-foreground, inherit);
    flex-shrink: 0;
  }
  .agy-ov-meta {
    font-size: 11px;
    color: var(--vscode-descriptionForeground, #888);
    flex-shrink: 0;
    margin-left: auto;
  }
  .agy-ov-snippet {
    margin-top: 3px;
    font-size: 11.5px;
    color: var(--vscode-descriptionForeground, #9a9a9a);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .agy-ov-actions {
    display: none;
    align-items: center;
    gap: 3px;
    flex-shrink: 0;
    margin-left: 6px;
  }
  .agy-ov-row:hover .agy-ov-actions,
  .agy-ov-row.selected .agy-ov-actions {
    display: flex;
  }
  .agy-ov-icon-btn {
    background: transparent;
    color: var(--vscode-foreground, #ccc);
    border: 1px solid transparent;
    border-radius: 4px;
    padding: 2px 5px;
    font-size: 12px;
    cursor: pointer;
    line-height: 1.2;
  }
  .agy-ov-icon-btn:hover {
    background: var(--vscode-toolbar-hoverBackground, rgba(255,255,255,0.14));
  }
  .agy-ov-icon-btn.danger:hover {
    color: var(--vscode-errorForeground, #f48771);
  }
  .agy-ov-rename-input {
    width: 100%;
    background: var(--vscode-input-background, #111);
    color: var(--vscode-input-foreground, #fff);
    border: 1px solid var(--vscode-focusBorder, #3794ff);
    border-radius: 4px;
    padding: 2px 6px;
    font-size: 13px;
    font-family: inherit;
    outline: none;
  }
  .agy-ov-empty {
    padding: 28px 16px;
    text-align: center;
    color: var(--vscode-descriptionForeground, #888);
  }
  .agy-ov-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 12px;
    font-size: 11px;
    color: var(--vscode-descriptionForeground, #888);
    border-top: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.08));
  }
</style>
<div id="agy-conv-overlay" role="dialog" aria-modal="true" aria-label="Antigravity Conversations">
  <div class="agy-ov-card">
    <div class="agy-ov-header">
      <input id="agy-ov-search" class="agy-ov-search" type="text" placeholder="Search conversations by title or chat content…" autocomplete="off" />
      <button id="agy-ov-new" class="agy-ov-btn primary" title="New Conversation Tab (Ctrl+Shift+O)">+ New</button>
      <button id="agy-ov-plugins" class="agy-ov-btn" title="Open Antigravity Plugins">Plugins</button>
      <button id="agy-ov-settings" class="agy-ov-btn" title="Open Antigravity Settings (Ctrl+,)">Settings</button>
      <button id="agy-ov-close" class="agy-ov-btn" title="Close (Esc)">✕</button>
    </div>
    <div class="agy-ov-toolbar">
      <label>Group:
        <select id="agy-ov-group" class="agy-ov-select">
          <option value="none">None</option>
          <option value="workspace">Workspace</option>
          <option value="date">Date</option>
        </select>
      </label>
      <label>Sort:
        <select id="agy-ov-sort" class="agy-ov-select">
          <option value="updated">Last Updated</option>
          <option value="title">Title</option>
        </select>
      </label>
      <button id="agy-ov-archived" class="agy-ov-btn" title="Show Archived Conversations Only">Archived Only</button>
      <span class="agy-ov-spacer"></span>
      <button id="agy-ov-mark-read" class="agy-ov-btn" title="Mark all open tabs as read">Mark All Read</button>
    </div>
    <div id="agy-ov-list" class="agy-ov-list"></div>
    <div class="agy-ov-footer">
      <span id="agy-ov-status">Loading…</span>
      <span>↑↓ Navigate · Enter Open/Jump · Esc Close</span>
    </div>
  </div>
</div>
<script>(function(){
  var overlay = document.getElementById('agy-conv-overlay');
  var searchEl = document.getElementById('agy-ov-search');
  var listEl = document.getElementById('agy-ov-list');
  var statusEl = document.getElementById('agy-ov-status');
  var groupEl = document.getElementById('agy-ov-group');
  var sortEl = document.getElementById('agy-ov-sort');
  var archivedBtn = document.getElementById('agy-ov-archived');

  var state = {
    open: false,
    loading: false,
    items: [],
    query: '',
    groupBy: 'none',
    sortBy: 'updated',
    archivedOnly: false,
    selectedIdx: 0,
    renamingId: null,
    searchTimer: null
  };

  function post(msg) {
    try { window.__agyVscodeApi && window.__agyVscodeApi.postMessage(msg); } catch (e) {}
  }

  function closeOverlay() {
    state.open = false;
    state.renamingId = null;
    overlay.classList.remove('open');
    var f = document.querySelector('iframe');
    if (f) { try { f.focus(); } catch (e) {} }
  }

  function dateBucket(iso) {
    if (!iso) return 'Older';
    var ts = Date.parse(iso);
    if (isNaN(ts)) return 'Older';
    var diffDays = Math.floor((Date.now() - ts) / 86400000);
    if (diffDays <= 0) return 'Today';
    if (diffDays === 1) return 'Yesterday';
    if (diffDays <= 7) return 'Last 7 Days';
    return 'Older';
  }

  function getDisplayItems() {
    var arr = state.items.slice();
    if (!state.query) {
      arr = arr.filter(function(it) {
        return state.archivedOnly ? Boolean(it.archived) : !it.archived;
      });
    }
    arr.sort(function(a, b) {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      if (state.sortBy === 'title') {
        return String(a.title || '').localeCompare(String(b.title || ''));
      }
      return (Date.parse(b.updateTime || '') || 0) - (Date.parse(a.updateTime || '') || 0);
    });
    return arr;
  }

  function render() {
    var items = getDisplayItems();
    if (state.selectedIdx >= items.length) state.selectedIdx = Math.max(0, items.length - 1);
    listEl.innerHTML = '';

    if (state.loading && items.length === 0) {
      statusEl.textContent = state.query ? 'Searching…' : 'Loading…';
      var loadingEl = document.createElement('div');
      loadingEl.className = 'agy-ov-empty';
      loadingEl.textContent = state.query ? 'Searching conversations…' : 'Loading conversations…';
      listEl.appendChild(loadingEl);
      return;
    }

    statusEl.textContent = state.query
      ? items.length + ' match' + (items.length === 1 ? '' : 'es') + ' for "' + state.query + '"'
      : items.length + ' conversation' + (items.length === 1 ? '' : 's') + (state.archivedOnly ? ' (archived)' : '');

    if (items.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'agy-ov-empty';
      empty.textContent = state.query ? 'No matching conversations.' : 'No conversations found.';
      listEl.appendChild(empty);
      return;
    }

    var groups = [];
    if (state.groupBy === 'none' || state.query) {
      groups.push({ label: null, items: items });
    } else {
      var map = new Map();
      items.forEach(function(it) {
        var key = state.groupBy === 'workspace'
          ? (it.workspace || 'No Workspace')
          : dateBucket(it.updateTime);
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(it);
      });
      map.forEach(function(vals, k) { groups.push({ label: k, items: vals }); });
    }

    var flatIdx = 0;
    groups.forEach(function(g) {
      if (g.label) {
        var hdr = document.createElement('div');
        hdr.className = 'agy-ov-group-title';
        hdr.textContent = g.label;
        listEl.appendChild(hdr);
      }
      g.items.forEach(function(it) {
        var idx = flatIdx++;
        var row = document.createElement('div');
        row.className = 'agy-ov-row' + (idx === state.selectedIdx ? ' selected' : '');
        row.dataset.idx = String(idx);

        var dot = document.createElement('div');
        dot.className = 'agy-ov-dot';
        dot.textContent = it.status === 'permission' ? '⚠'
          : it.status === 'running' ? '✦'
          : it.status === 'done' ? '✓'
          : it.pinned ? '📌'
          : it.isOpen ? '●' : '○';
        row.appendChild(dot);

        var main = document.createElement('div');
        main.className = 'agy-ov-main';

        if (state.renamingId === it.id) {
          var inp = document.createElement('input');
          inp.className = 'agy-ov-rename-input';
          inp.value = it.title || '';
          inp.addEventListener('click', function(e) { e.stopPropagation(); });
          inp.addEventListener('keydown', function(e) {
            e.stopPropagation();
            if (e.key === 'Enter') {
              var next = inp.value.trim();
              state.renamingId = null;
              if (next && next !== it.title) {
                post({
                  type: 'agy-overlay-rename',
                  conversationId: it.id,
                  title: next,
                  query: state.query,
                  includeArchived: state.archivedOnly
                });
              } else {
                render();
              }
            } else if (e.key === 'Escape') {
              state.renamingId = null;
              render();
              searchEl.focus();
            }
          });
          main.appendChild(inp);
          setTimeout(function() { inp.focus(); inp.select(); }, 10);
        } else {
          var titleLine = document.createElement('div');
          titleLine.className = 'agy-ov-title-line';
          var titleSpan = document.createElement('span');
          titleSpan.className = 'agy-ov-title';
          titleSpan.textContent = it.title || 'Untitled Conversation';
          titleLine.appendChild(titleSpan);
          if (it.isOpen) {
            var openBadge = document.createElement('span');
            openBadge.className = 'agy-ov-badge';
            openBadge.textContent = 'Open';
            titleLine.appendChild(openBadge);
          }
          if (it.workspace) {
            var wsBadge = document.createElement('span');
            wsBadge.className = 'agy-ov-badge';
            wsBadge.textContent = it.workspace;
            titleLine.appendChild(wsBadge);
          }
          var meta = document.createElement('span');
          meta.className = 'agy-ov-meta';
          meta.textContent = it.relTime || '';
          titleLine.appendChild(meta);
          main.appendChild(titleLine);

          if (it.snippet) {
            var snip = document.createElement('div');
            snip.className = 'agy-ov-snippet';
            snip.textContent = it.snippet;
            main.appendChild(snip);
          }
        }
        row.appendChild(main);

        if (state.renamingId !== it.id) {
          var actions = document.createElement('div');
          actions.className = 'agy-ov-actions';

          var btnRename = document.createElement('button');
          btnRename.className = 'agy-ov-icon-btn';
          btnRename.title = 'Rename';
          btnRename.textContent = '✎';
          btnRename.addEventListener('click', function(e) {
            e.stopPropagation();
            state.renamingId = it.id;
            render();
          });
          actions.appendChild(btnRename);

          var btnPin = document.createElement('button');
          btnPin.className = 'agy-ov-icon-btn';
          btnPin.title = it.pinned ? 'Unpin' : 'Pin';
          btnPin.textContent = '📌';
          btnPin.addEventListener('click', function(e) {
            e.stopPropagation();
            post({
              type: 'agy-overlay-pin',
              conversationId: it.id,
              pinned: !it.pinned,
              query: state.query,
              includeArchived: state.archivedOnly
            });
          });
          actions.appendChild(btnPin);

          var btnArchive = document.createElement('button');
          btnArchive.className = 'agy-ov-icon-btn';
          btnArchive.title = it.archived ? 'Unarchive' : 'Archive';
          btnArchive.textContent = '📥';
          btnArchive.addEventListener('click', function(e) {
            e.stopPropagation();
            post({
              type: 'agy-overlay-archive',
              conversationId: it.id,
              archived: !it.archived,
              query: state.query,
              includeArchived: state.archivedOnly
            });
          });
          actions.appendChild(btnArchive);

          var btnDelete = document.createElement('button');
          btnDelete.className = 'agy-ov-icon-btn danger';
          btnDelete.title = 'Delete';
          btnDelete.textContent = '🗑';
          btnDelete.addEventListener('click', function(e) {
            e.stopPropagation();
            post({
              type: 'agy-overlay-delete',
              conversationId: it.id,
              title: it.title || it.id,
              query: state.query,
              includeArchived: state.archivedOnly
            });
          });
          actions.appendChild(btnDelete);

          row.appendChild(actions);
        }

        row.addEventListener('click', function() {
          if (state.renamingId) return;
          closeOverlay();
          post({ type: 'agy-overlay-open-conv', conversationId: it.id, title: it.title || '' });
        });
        listEl.appendChild(row);
      });
    });

    var selRow = listEl.querySelector('.agy-ov-row.selected');
    if (selRow) selRow.scrollIntoView({ block: 'nearest' });
  }

  overlay.addEventListener('click', function(e) {
    if (e.target === overlay) closeOverlay();
  });
  document.getElementById('agy-ov-close').addEventListener('click', closeOverlay);
  document.getElementById('agy-ov-new').addEventListener('click', function() {
    closeOverlay();
    post({ type: 'agy-overlay-new-conv' });
  });
  document.getElementById('agy-ov-plugins').addEventListener('click', function() {
    closeOverlay();
    post({ type: 'agy-overlay-open-plugins' });
  });
  document.getElementById('agy-ov-settings').addEventListener('click', function() {
    closeOverlay();
    post({ type: 'agy-overlay-open-settings' });
  });
  document.getElementById('agy-ov-mark-read').addEventListener('click', function() {
    post({ type: 'agy-overlay-mark-all-read', query: state.query, includeArchived: state.archivedOnly });
  });

  groupEl.addEventListener('change', function() { state.groupBy = groupEl.value; render(); });
  sortEl.addEventListener('change', function() { state.sortBy = sortEl.value; render(); });
  archivedBtn.addEventListener('click', function() {
    state.archivedOnly = !state.archivedOnly;
    archivedBtn.classList.toggle('active', state.archivedOnly);
    post({ type: 'agy-overlay-refresh', includeArchived: state.archivedOnly, query: state.query });
  });

  searchEl.addEventListener('input', function() {
    state.query = searchEl.value.trim();
    state.selectedIdx = 0;
    if (state.searchTimer) clearTimeout(state.searchTimer);
    statusEl.textContent = state.query ? 'Searching…' : 'Loading…';
    state.searchTimer = setTimeout(function() {
      post({ type: 'agy-overlay-search', query: state.query, includeArchived: state.archivedOnly });
    }, 150);
  });

  window.addEventListener('keydown', function(e) {
    if (!state.open || state.renamingId) return;
    var items = getDisplayItems();
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopImmediatePropagation();
      closeOverlay();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault(); e.stopImmediatePropagation();
      if (items.length > 0) {
        state.selectedIdx = (state.selectedIdx + 1) % items.length;
        render();
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault(); e.stopImmediatePropagation();
      if (items.length > 0) {
        state.selectedIdx = (state.selectedIdx - 1 + items.length) % items.length;
        render();
      }
    } else if (e.key === 'Enter') {
      e.preventDefault(); e.stopImmediatePropagation();
      var chosen = items[state.selectedIdx];
      if (chosen) {
        closeOverlay();
        post({ type: 'agy-overlay-open-conv', conversationId: chosen.id, title: chosen.title || '' });
      }
    }
  }, true);

  window.addEventListener('message', function(ev) {
    if (!ev.data || typeof ev.data !== 'object') return;
    if (ev.data.type === 'agy-overlay-open') {
      ev.stopImmediatePropagation();
      state.open = true;
      state.renamingId = null;
      state.query = '';
      state.selectedIdx = 0;
      searchEl.value = '';
      if (Array.isArray(ev.data.items) && ev.data.items.length > 0) {
        state.items = ev.data.items;
        state.loading = false;
      } else {
        state.items = [];
        state.loading = true;
      }
      overlay.classList.add('open');
      render();
      setTimeout(function() { searchEl.focus(); }, 20);
    } else if (ev.data.type === 'agy-overlay-data') {
      ev.stopImmediatePropagation();
      if (typeof ev.data.query === 'string' && ev.data.query !== state.query) return;
      state.loading = false;
      state.items = Array.isArray(ev.data.items) ? ev.data.items : [];
      if (state.open) render();
    }
  });

  post({ type: 'agy-overlay-ready' });
})();</script>`;
}

module.exports = { getOverlayInjectionSnippet };
