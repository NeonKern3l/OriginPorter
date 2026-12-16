(function () {
  'use strict';
  const Core = window.OriginPorterCore;
  const Ext = window.OriginPorterExt;
  const Browser = window.OriginPorterBrowser;
  const $ = (id) => document.getElementById(id);
  let snapshots = [];
  let selectedId = null;
  let view = 'detail';
  let lastReport = null;
  let targetInfo = null;
  let diffData = null;

  function h(tag, attrs, children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (key === 'class') el.className = value;
      else if (key === 'text') el.textContent = value;
      else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
      else if (value === true) el.setAttribute(key, '');
      else if (value !== false && value !== null && value !== undefined) el.setAttribute(key, value);
    }
    for (const child of [].concat(children || [])) {
      if (child === null || child === undefined) continue;
      el.append(child.nodeType ? child : document.createTextNode(String(child)));
    }
    return el;
  }

  function selected() {
    return snapshots.find((snap) => snap.id === selectedId) || null;
  }

  function setListStatus(text, kind) {
    const el = $('listStatus');
    el.textContent = text || '';
    el.className = 'status' + (kind ? ' ' + kind : '');
  }

  function detailStatus(text, kind) {
    const el = $('detailStatus');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'status' + (kind ? ' ' + kind : '');
  }

  async function refresh(keepView) {
    snapshots = await Ext.listSnapshots();
    if (!selected() && snapshots.length) selectedId = snapshots[0].id;
    if (!keepView) view = 'detail';
    renderList();
    renderDetail();
    renderGrants();
  }

  function renderList() {
    const list = $('snapshotList');
    list.replaceChildren();
    if (!snapshots.length) {
      list.append(h('div', { class: 'muted', text: 'No snapshots yet. Snapshot an origin from the popup. Diff shows what changed. Move carries state to another port.' }));
      return;
    }
    for (const snap of snapshots) {
      const button = h('button', {
        class: 'snap-item' + (snap.id === selectedId ? ' selected' : ''),
        onclick: () => { selectedId = snap.id; view = 'detail'; renderList(); renderDetail(); },
      }, [
        h('div', {}, [h('strong', { text: snap.name }), snap.redacted ? h('span', { class: 'muted', text: ' redacted seed' }) : null]),
        h('div', { class: 'snap-meta muted mono', text: Core.originLabel(snap.origin) + ' · ' + snap.records + ' records · ' + Core.humanBytes(snap.bytes) }),
        h('div', { class: 'snap-meta muted', text: new Date(snap.createdAt).toLocaleString() }),
      ]);
      list.append(button);
    }
  }

  async function renderGrants() {
    const box = $('grants');
    if (!box) return;
    box.replaceChildren();
    let origins = [];
    try {
      const all = await Browser.permissionsGetAll();
      origins = (all.origins || []).filter((origin) => origin !== 'http://*/*' && origin !== 'https://*/*');
    } catch { origins = []; }
    box.append(h('div', { class: 'muted', text: origins.length ? 'Cookie access granted for:' : 'No cookie access granted.' }));
    for (const origin of origins) {
      box.append(h('div', { class: 'row spread' }, [
        h('span', { class: 'mono', text: origin }),
        h('button', {
          class: 'quiet', text: 'Remove',
          onclick: async () => {
            await Browser.permissionsRemove({ origins: [origin] });
            renderGrants();
          },
        }),
      ]));
    }
  }

  function storeCounts(snap) {
    const s = snap.stores;
    const idbRecords = (s.indexedDB || []).reduce(
      (sum, db) => sum + db.stores.reduce((n, store) => n + store.records.length, 0), 0);
    const cacheEntries = (s.cache || []).reduce((sum, cache) => sum + cache.entries.length, 0);
    return [
      ['Cookies', snap.cookiesIncluded ? String(s.cookies.length) : 'not granted'],
      ['localStorage', String(Object.keys(s.localStorage || {}).length)],
      ['sessionStorage', String(Object.keys(s.sessionStorage || {}).length) + ' (this tab)'],
      ['IndexedDB', idbRecords + ' records, ' + (s.indexedDB || []).length + ' databases'],
      ['Cache Storage', cacheEntries + ' entries, ' + (s.cache || []).length + ' caches'],
      ['OPFS', (s.opfs || []).length + ' entries'],
      ['Service worker', (s.serviceWorkers || []).length + ' registrations, facts only'],
    ];
  }

  function actionButton(label, action, primary, quiet) {
    return h('button', {
      class: (primary ? 'primary ' : '') + (quiet ? 'quiet danger-text' : ''),
      text: label,
      onclick: () => onAction(action),
    });
  }

  function backButton() {
    return h('button', { class: 'quiet', text: 'Back', onclick: () => { view = 'detail'; renderDetail(); } });
  }

  function statusEl() {
    return h('div', { class: 'status', id: 'detailStatus', role: 'status' });
  }

  function renderDetail() {
    const detail = $('detail');
    const snap = selected();
    detail.replaceChildren();
    if (!snap) {
      detail.append(
        h('h2', { text: 'No snapshot selected' }),
        h('div', { class: 'muted', text: 'Snapshot a site from the popup, or import a snapshot file.' }),
      );
      return;
    }
    if (view === 'move') return renderMove(snap);
    if (view === 'restore') return renderRestore(snap);
    if (view === 'export') return renderExport(snap);
    if (view === 'diff') return renderDiff(snap);
    if (view === 'report') return renderReport(snap);
    const hash = snap.hashes ? Object.values(snap.hashes)[0].slice(0, 12) : 'none';
    const table = h('table', {}, [
      h('thead', {}, h('tr', {}, [h('th', { text: 'Store' }), h('th', { text: 'Captured' })])),
      h('tbody', {}, storeCounts(snap).map(([name, count]) =>
        h('tr', {}, [h('td', { text: name }), h('td', { text: count })]))),
    ]);
    detail.append(
      h('div', {}, [
        h('div', { class: 'origin mono', text: Core.originLabel(snap.origin) }),
        h('div', { class: 'muted', text: snap.name + ' · ' + new Date(snap.createdAt).toLocaleString() + ' · ' + Core.humanBytes(snap.bytes) + ' · hash ' + hash }),
      ]),
      h('div', { class: 'row detail-actions' }, [
        actionButton('Move', 'move', true),
        actionButton('Diff', 'diff'),
        actionButton('Export', 'export'),
        actionButton('Restore', 'restore'),
        actionButton('Delete', 'delete', false, true),
      ]),
      table,
    );
    if ((snap.skipped || []).length) {
      detail.append(h('h2', { text: 'Skipped' }));
      for (const item of snap.skipped) {
        detail.append(h('div', { text: item.store + ' ' + item.item + ': ' + item.reason }));
      }
    }
    detail.append(statusEl());
  }

  async function onAction(action) {
    const snap = selected();
    if (!snap) return;
    if (action === 'delete') {
      await Ext.deleteSnapshot(snap.id);
      selectedId = null;
      setListStatus('Deleted ' + snap.name + '.', 'ok');
      await refresh();
      return;
    }
    view = action;
    renderDetail();
  }

  function isLocal(origin) {
    const host = new URL(origin).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  }

  function targetTab() {
    if (!targetInfo || !targetInfo.tabId || !targetInfo.origin) return null;
    return { id: targetInfo.tabId, url: targetInfo.origin + '/' };
  }

  function renderMove(snap) {
    const detail = $('detail');
    const target = targetTab();
    const needsFriction = !isLocal(snap.origin) && target && isLocal(targetInfo.origin);
    const children = [
      h('h2', { text: 'Move to another origin' }),
      h('div', { class: 'muted', text: 'From ' + Core.originLabel(snap.origin) + '. Safety snapshot of the target runs first.' }),
    ];
    if (!target) {
      children.push(h('div', { class: 'muted', text: 'Open the target site, open OriginPorter there, then press Open panel. The target is the tab you came from. No typing.' }));
    } else if (targetInfo.origin === snap.origin) {
      children.push(h('div', { class: 'muted', text: 'You came from ' + Core.originLabel(targetInfo.origin) + ', the same origin. Open the target site tab, open OriginPorter there, then press Open panel.' }));
    } else {
      children.push(
        h('div', {}, ['Target: ', h('span', { class: 'mono', text: Core.originLabel(targetInfo.origin) })]),
        h('div', { class: 'muted', text: 'Cookie domain follows the target host. Secure stays on https and localhost, drops on plain http. Cache URLs on the source origin move to the target origin. Nothing inside records is rewritten.' }),
      );
      let checkbox = null;
      if (needsFriction) {
        checkbox = h('input', { type: 'checkbox', id: 'liveSession' });
        children.push(h('label', { class: 'row' }, [checkbox, 'This target will hold live session cookies.']));
      }
      const moveButton = h('button', {
        class: 'primary',
        text: (needsFriction ? 'Move live session to ' : 'Move to ') + Core.originLabel(targetInfo.origin),
        disabled: needsFriction ? true : false,
        onclick: () => runRestore(target, snap, 'replace'),
      });
      if (checkbox) checkbox.addEventListener('change', () => { moveButton.disabled = !checkbox.checked; });
      children.push(h('div', { class: 'row' }, [moveButton, backButton()]));
    }
    if (!target || targetInfo.origin === snap.origin) children.push(h('div', {}, [backButton()]));
    children.push(statusEl());
    detail.replaceChildren(...children);
  }

  function renderRestore(snap) {
    const detail = $('detail');
    const target = targetTab();
    const children = [h('h2', { text: 'Restore on ' + Core.originLabel(snap.origin) })];
    if (!target || targetInfo.origin !== snap.origin) {
      children.push(
        h('div', { class: 'muted', text: 'Open ' + Core.originLabel(snap.origin) + ', open OriginPorter there, then press Open panel. To put this state on a different origin, use Move.' }),
        h('div', {}, [backButton()]),
      );
    } else {
      const replace = h('input', { type: 'radio', name: 'mode', value: 'replace', checked: true });
      const merge = h('input', { type: 'radio', name: 'mode', value: 'merge' });
      const button = h('button', {
        class: 'primary',
        text: 'Replace state on ' + Core.originLabel(snap.origin),
        onclick: () => runRestore(target, snap, merge.checked ? 'merge' : 'replace'),
      });
      const sync = () => {
        button.textContent = (merge.checked ? 'Merge into ' : 'Replace state on ') + Core.originLabel(snap.origin);
      };
      replace.addEventListener('change', sync);
      merge.addEventListener('change', sync);
      children.push(
        h('label', { class: 'radio' }, [replace, h('span', {}, [h('strong', { text: 'Replace. ' }), 'The origin ends matching this snapshot. Safety snapshot runs first.'])]),
        h('label', { class: 'radio' }, [merge, h('span', {}, [h('strong', { text: 'Merge. ' }), 'Snapshot records overwrite matching keys. Nothing is deleted.'])]),
        h('div', { class: 'row' }, [button, backButton()]),
      );
    }
    children.push(statusEl());
    detail.replaceChildren(...children);
  }

  async function runRestore(tab, snap, mode) {
    detailStatus('Writing state and verifying');
    try {
      lastReport = await Ext.restore(tab, snap, { mode, unregisterWorkers: true });
      lastReport.tabId = tab.id;
      view = 'report';
      await refresh(true);
      view = 'report';
      renderDetail();
    } catch (error) {
      detailStatus(String(error && error.message || error), 'error');
    }
  }

  function renderReport(snap) {
    const report = lastReport;
    if (!report) { view = 'detail'; renderDetail(); return; }
    const mismatched = report.mismatched.map((m) => m.store + ' ' + m.item + ': ' + m.reason)
      .concat(report.verification.mismatched.map((m) => 'Verification mismatch: ' + m));
    const children = [
      h('h2', { text: report.partial ? 'Restore incomplete' : (report.moved ? 'Moved and verified' : 'Restored and verified') }),
      h('div', { class: 'muted', text: 'Target ' + Core.originLabel(report.targetOrigin) + '. State moved and verified. The server can still reject this session. Reload and check.' }),
    ];
    if (mismatched.length) children.push(h('div', { class: 'status error', text: mismatched.join(' ') }));
    if (report.skipped.length) {
      children.push(h('div', { text: 'Skipped: ' + report.skipped.map((s) => s.store + ' ' + s.item + ': ' + s.reason).join(' ') }));
    }
    children.push(h('div', { text: 'Matched: ' + (report.verification.matched.join(', ') || 'none') }));
    const reload = h('button', {
      class: 'primary', text: 'Reload tab',
      onclick: async () => {
        try {
          await Browser.tabsReload(report.tabId);
          detailStatus('Tab reloaded.', 'ok');
        } catch {
          detailStatus('Reload the target tab yourself. The state is already written.', 'error');
        }
      },
    });
    const buttons = [reload];
    if (report.safetyId) {
      buttons.push(h('button', {
        text: 'Undo',
        onclick: async () => {
          const safety = await Ext.getSnapshot(report.safetyId);
          if (!safety) { detailStatus('Safety snapshot is gone. Undo is not available.', 'error'); return; }
          await runRestore({ id: report.tabId, url: report.targetOrigin + '/' }, safety, 'replace');
        },
      }));
    }
    buttons.push(backButton());
    children.push(h('div', { class: 'row' }, buttons), statusEl());
    $('detail').replaceChildren(...children);
  }

  async function renderDiff(snap) {
    const detail = $('detail');
    detail.replaceChildren(h('h2', { text: 'Diff' }), h('div', { class: 'muted', text: 'Reading live origin' }));
    let right = null;
    let rightLabel = 'live';
    const target = targetTab();
    if (target && targetInfo.origin === snap.origin) {
      try {
        right = await Ext.capture(target, { requestCookies: false });
      } catch { right = null; }
    }
    if (!right) {
      const other = snapshots.find((item) => item.id !== snap.id && item.origin === snap.origin);
      if (other) { right = other; rightLabel = other.name; }
    }
    if (view !== 'diff') return;
    if (!right) {
      detail.replaceChildren(
        h('h2', { text: 'Diff' }),
        h('div', { class: 'muted', text: 'Open ' + Core.originLabel(snap.origin) + ', open OriginPorter there, press Open panel, then Diff again.' }),
        h('div', {}, [backButton()]),
      );
      return;
    }
    const diff = Core.diffSnapshots(snap, right);
    diffData = { left: snap, right, diff };
    const children = [
      h('h2', { text: Core.originLabel(snap.origin) + ', snapshot against ' + rightLabel }),
    ];
    if (diff.totalChanges === 0) children.push(h('div', { text: 'No differences. Live state matches this snapshot.' }));
    const summary = h('table', {}, [
      h('thead', {}, h('tr', {}, [h('th', { text: 'Store' }), h('th', { text: 'Changes' }), h('th', { text: '' })])),
      h('tbody', {}, diff.stores.map((store) => h('tr', {
        class: store.added.length + store.changed.length + store.removed.length ? 'changed' : '',
      }, [
        h('td', { text: store.name }),
        h('td', {}, [
          h('span', { class: 'added', text: '+' + store.added.length + ' ' }),
          h('span', { class: 'changed-mark', text: '~' + store.changed.length + ' ' }),
          h('span', { class: 'removed', text: '-' + store.removed.length }),
        ]),
        h('td', { text: store.unchanged + ' unchanged' }),
      ]))),
    ]);
    children.push(summary);
    children.push(h('div', {
      class: 'muted',
      text: 'Size delta ' + Core.humanBytes(Math.abs(diff.sizeDelta)) + (diff.sizeDelta < 0 ? ' smaller' : '') + '. Secret values are masked.',
    }));
    for (const store of diff.stores) {
      const items = []
        .concat(store.added.map((i) => ['+', 'added', i.key, i.after]))
        .concat(store.changed.map((i) => ['~', 'changed-mark', i.key, i.before + ' -> ' + i.after]))
        .concat(store.removed.map((i) => ['-', 'removed', i.key, i.before]));
      if (!items.length) continue;
      children.push(h('h2', { text: store.name }));
      children.push(h('div', { class: 'scroll' }, h('table', {}, h('tbody', {},
        items.map(([mark, cls, key, value]) => h('tr', {}, [
          h('td', { class: cls, text: mark }),
          h('td', { class: 'mono', text: key }),
          h('td', { class: 'mono', text: value }),
        ]))))));
    }
    children.push(h('div', { class: 'row' }, [
      h('button', {
        text: 'Copy diff report',
        onclick: async () => {
          await navigator.clipboard.writeText(Core.diffReport(diffData.left, diffData.right, diffData.diff));
          detailStatus('Diff report copied. Secrets stay masked.', 'ok');
        },
      }),
      backButton(),
    ]), statusEl());
    detail.replaceChildren(...children);
  }

  function download(snapshot) {
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = Core.fileName(snapshot);
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function renderExport(snap) {
    const redacted = Core.redactSnapshot(snap);
    const report = redacted.redactionReport || [];
    const redactedRadio = h('input', { type: 'radio', name: 'kind', value: 'redacted', checked: true });
    const fullRadio = h('input', { type: 'radio', name: 'kind', value: 'full' });
    const search = h('input', { type: 'search', placeholder: 'Search masked keys', 'aria-label': 'Search masked keys' });
    const list = h('div', { class: 'scroll mono' });
    const paintList = (query) => {
      const hits = report.filter((item) => item.toLowerCase().includes(query));
      list.replaceChildren(...(hits.length
        ? hits.slice(0, 200).map((item) => h('div', { text: item }))
        : [h('div', { text: report.length ? 'No masked key matches that search.' : 'Nothing matched the secret rules. Check anyway before sharing.' })]));
    };
    paintList('');
    search.addEventListener('input', () => paintList(search.value.toLowerCase()));
    const preview = h('div', { class: 'stack' }, [
      h('div', { text: report.length + ' values will be masked.' }),
      search,
      list,
    ]);
    const exportButton = h('button', {
      class: 'primary',
      text: 'Export redacted seed',
      onclick: async () => {
        const kind = fullRadio.checked ? 'full' : 'redacted';
        const out = kind === 'redacted' ? redacted : JSON.parse(JSON.stringify(snap));
        delete out.id;
        out.hashes = await Core.hashStores(out.stores);
        out.records = Core.countRecords(out.stores);
        out.bytes = Core.snapshotBytes(out);
        download(out);
        detailStatus(kind === 'redacted' ? 'Redacted seed exported.' : 'Full snapshot exported. Treat it like a password file.', 'ok');
      },
    });
    const sync = () => {
      preview.hidden = fullRadio.checked;
      exportButton.textContent = fullRadio.checked ? 'Export full snapshot' : 'Export redacted seed';
    };
    redactedRadio.addEventListener('change', sync);
    fullRadio.addEventListener('change', sync);
    $('detail').replaceChildren(
      h('h2', { text: 'Export ' + snap.name }),
      h('label', { class: 'radio' }, [redactedRadio, h('span', {}, [h('strong', { text: 'Redacted seed. ' }), 'Secrets replaced. Safe to attach to a bug report.'])]),
      h('label', { class: 'radio' }, [fullRadio, h('span', {}, [h('strong', { text: 'Full snapshot. ' }), 'Everything, including live session cookies. Treat it like a password file.'])]),
      preview,
      h('div', { class: 'row' }, [exportButton, backButton()]),
      statusEl(),
    );
  }

  async function importFile(file) {
    try {
      if (file.size > 256 * 1024 * 1024) throw new Error('File is over the 256 MB snapshot limit. Nothing was imported.');
      const data = JSON.parse(await file.text());
      const errors = Core.validateSnapshot(data);
      if (errors.length) throw new Error(errors.join(' ') + ' Nothing was imported.');
      const verification = await Core.verifyHashes(data);
      if (!verification.ok) {
        throw new Error('This file failed its hash check in ' + verification.mismatched.join(', ') + '. Nothing was imported.');
      }
      data.id = null;
      data.records = Core.countRecords(data.stores);
      data.bytes = Core.snapshotBytes(data);
      if (!data.name) data.name = Core.defaultName(data.origin, new Date(data.createdAt));
      await Ext.saveSnapshot(data);
      selectedId = data.id;
      setListStatus('Imported ' + data.name + (data.redacted ? ' (redacted seed)' : '') + '.', 'ok');
      await refresh();
    } catch (error) {
      setListStatus(String(error && error.message || error), 'error');
    }
  }

  $('importButton').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', (event) => {
    if (event.target.files[0]) importFile(event.target.files[0]);
    event.target.value = '';
  });
  document.addEventListener('dragover', (event) => event.preventDefault());
  document.addEventListener('drop', (event) => {
    event.preventDefault();
    const file = event.dataTransfer.files[0];
    if (file) importFile(file);
  });

  document.addEventListener('keydown', async (event) => {
    if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
    const index = snapshots.findIndex((snap) => snap.id === selectedId);
    if (event.key === 'ArrowDown' && index < snapshots.length - 1) {
      selectedId = snapshots[index + 1].id; view = 'detail'; renderList(); renderDetail();
    } else if (event.key === 'ArrowUp' && index > 0) {
      selectedId = snapshots[index - 1].id; view = 'detail'; renderList(); renderDetail();
    } else if (event.key === 'Escape') {
      view = 'detail'; renderDetail();
    } else if (event.key === 'd') onAction('diff');
    else if (event.key === 'm') onAction('move');
    else if (event.key === 'e') onAction('export');
    else if (event.key === 'r') onAction('restore');
    else if (event.key === 's') {
      const target = targetTab();
      if (!target) { setListStatus('Open a site tab, open OriginPorter there, then press Open panel.', 'error'); return; }
      const snapshot = await Ext.capture(target, { requestCookies: true });
      await Ext.saveSnapshot(snapshot);
      selectedId = snapshot.id;
      setListStatus('Saved. ' + snapshot.records + ' records, ' + Core.humanBytes(snapshot.bytes) + '.', 'ok');
      await refresh();
    }
  });

  (async () => {
    try {
      const stored = await Browser.storageSessionGet('originPorterTarget');
      targetInfo = stored.originPorterTarget || null;
    } catch { targetInfo = null; }
    await refresh();
  })().catch((error) => setListStatus(String(error && error.message || error), 'error'));
})();
