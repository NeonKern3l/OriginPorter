(function () {
  'use strict';
  const Core = window.OriginPorterCore;
  const Ext = window.OriginPorterExt;
  const Browser = window.OriginPorterBrowser;
  const $ = (id) => document.getElementById(id);
  let tab = null;
  let origin = null;
  let last = null;
  let confirmRestore = false;

  function setStatus(text, kind) {
    const el = $('status');
    el.textContent = text || '';
    el.className = 'status' + (kind ? ' ' + kind : '');
  }

  function ageText(iso) {
    const seconds = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (seconds < 60) return 'just now';
    if (seconds < 3600) return Math.floor(seconds / 60) + ' min ago';
    if (seconds < 86400) return Math.floor(seconds / 3600) + ' h ago';
    return Math.floor(seconds / 86400) + ' d ago';
  }

  async function refresh() {
    tab = await Ext.activeTab();
    origin = Ext.tabOrigin(tab);
    if (!origin) {
      $('origin').textContent = 'No site tab';
      setStatus('OriginPorter cannot read this page. Open the site tab and try again.', 'error');
      $('snapshot').disabled = true;
      return;
    }
    $('origin').textContent = Core.originLabel(origin);
    const snapshots = await Ext.listSnapshots();
    last = snapshots.find((snap) => snap.origin === origin) || null;
    if (last) {
      $('lastSnapshot').textContent =
        'Last snapshot ' + ageText(last.createdAt) + ', ' + last.records + ' records, ' + Core.humanBytes(last.bytes);
      $('restoreLast').hidden = false;
      $('restoreLast').textContent = 'Restore last snapshot';
    } else {
      $('lastSnapshot').textContent = 'No snapshot for this origin yet.';
      $('restoreLast').hidden = true;
    }
  }

  $('snapshot').addEventListener('click', async () => {
    $('snapshot').disabled = true;
    setStatus('Reading origin state');
    try {
      const snapshot = await Ext.capture(tab, { requestCookies: true });
      await Ext.saveSnapshot(snapshot);
      const skipped = snapshot.skipped.length
        ? ' Skipped: ' + snapshot.skipped.map((s) => s.store + ' ' + s.item).join(', ') + '.'
        : '';
      setStatus('Saved. ' + snapshot.records + ' records, ' + Core.humanBytes(snapshot.bytes) + '.' + skipped, 'ok');
      await refresh();
    } catch (error) {
      setStatus(String(error && error.message || error), 'error');
    } finally {
      $('snapshot').disabled = false;
    }
  });

  $('restoreLast').addEventListener('click', async () => {
    if (!last) return;
    if (!confirmRestore) {
      confirmRestore = true;
      $('restoreLast').textContent = 'Replace state on ' + Core.originLabel(origin);
      setStatus('Safety snapshot runs first. Press again to replace.');
      return;
    }
    $('restoreLast').disabled = true;
    setStatus('Restoring and verifying');
    try {
      const report = await Ext.restore(tab, last, { mode: 'replace', unregisterWorkers: true });
      if (report.partial) {
        const names = report.mismatched.map((m) => m.store + ' ' + m.item)
          .concat(report.verification.mismatched).join(', ');
        setStatus('Restore incomplete. Mismatched: ' + names + '. Undo is in the panel.', 'error');
      } else {
        setStatus('Restored and verified. Reload the tab to use the state.', 'ok');
      }
      confirmRestore = false;
      await refresh();
    } catch (error) {
      setStatus(String(error && error.message || error), 'error');
    } finally {
      $('restoreLast').disabled = false;
    }
  });

  $('openPanel').addEventListener('click', async () => {
    await Browser.storageSessionSet({ originPorterTarget: { tabId: tab ? tab.id : null, origin } });
    const url = Browser.runtimeGetURL('src/ui/app.html');
    await Browser.tabsCreate({ url });
    window.close();
  });

  refresh().catch((error) => setStatus(String(error && error.message || error), 'error'));
})();
