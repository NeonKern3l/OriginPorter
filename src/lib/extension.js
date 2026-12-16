// Extension-side operations: library, cookies, snapshot, restore, verify.
(function (root) {
  'use strict';
  const Core = root.OriginPorterCore;
  const Browser = root.OriginPorterBrowser;

  function libraryDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('originporter-library', 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('snapshots', { keyPath: 'id' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function libraryTx(mode, work) {
    const db = await libraryDb();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('snapshots', mode);
        const store = tx.objectStore('snapshots');
        let result;
        Promise.resolve(work(store)).then((value) => { result = value; }, reject);
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Library transaction aborted'));
      });
    } finally {
      db.close();
    }
  }

  function requestValue(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function listSnapshots() {
    const all = await libraryTx('readonly', (store) => requestValue(store.getAll()));
    return (all || []).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async function getSnapshot(id) {
    return libraryTx('readonly', (store) => requestValue(store.get(id)));
  }

  async function saveSnapshot(snapshot) {
    if (!snapshot.id) snapshot.id = 'snap-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    await libraryTx('readwrite', (store) => requestValue(store.put(snapshot)));
    return snapshot;
  }

  async function deleteSnapshot(id) {
    await libraryTx('readwrite', (store) => requestValue(store.delete(id)));
  }

  async function activeTab() {
    const tabs = await Browser.tabsQuery({ active: true, currentWindow: true });
    return tabs[0] || null;
  }

  function tabOrigin(tab) {
    if (!tab || !tab.url) return null;
    try {
      const url = new URL(tab.url);
      if (!['http:', 'https:'].includes(url.protocol)) return null;
      return url.origin;
    } catch {
      return null;
    }
  }

  function cookiePattern(origin) {
    // Cookies ignore ports, and a host grant carrying a port does
    // not satisfy the cookies API: getAll returns empty. Grant the
    // host, all ports. Verified in Chromium E2E.
    const url = new URL(origin);
    return url.protocol + '//' + url.hostname + '/*';
  }

  async function ensureCookieAccess(origin) {
    // Request directly, with no contains() await first. Permission
    // prompts must stay inside the user gesture that started the flow,
    // and Firefox is stricter about that than Chromium. Requesting an
    // already-granted permission resolves true without a prompt.
    try {
      const granted = await Browser.permissionsRequest({
        permissions: ['cookies'],
        origins: [cookiePattern(origin)],
      });
      if (granted) return true;
    } catch { /* fall through to the contains check */ }
    // A request can fail without a live gesture even when the grant
    // already exists. The grant is what matters, not the prompt.
    return hasCookieAccess(origin);
  }

  async function hasCookieAccess(origin) {
    try {
      return await Browser.permissionsContains({ permissions: ['cookies'], origins: [cookiePattern(origin)] });
    } catch {
      return false;
    }
  }

  async function readCookies(origin) {
    const host = new URL(origin).hostname;
    const details = { domain: host };
    if (Browser.isFirefox()) {
      // Without these, Firefox hides partitioned and first-party
      // isolated cookies from getAll.
      details.firstPartyDomain = null;
      details.partitionKey = {};
    }
    const all = await Browser.cookiesGetAll(details);
    return all
      .filter((cookie) => {
        const domain = cookie.domain.replace(/^\./, '');
        return host === domain || host.endsWith('.' + domain);
      })
      .map((cookie) => ({
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path,
        secure: cookie.secure,
        httpOnly: cookie.httpOnly,
        sameSite: cookie.sameSite,
        hostOnly: cookie.hostOnly,
        session: cookie.session,
        expirationDate: cookie.expirationDate || null,
        storeId: cookie.storeId,
        partitionKey: cookie.partitionKey || null,
        firstPartyDomain: cookie.firstPartyDomain || null,
      }))
      .sort((a, b) => (a.name + a.domain + a.path).localeCompare(b.name + b.domain + b.path));
  }

  async function injectAgent(tabId) {
    await Browser.scriptingExecuteScript({
      target: { tabId },
      // Leading slash: Firefox resolves injected files relative to
      // the calling page, Chromium relative to the extension root.
      // Root-absolute paths mean the same file in both.
      files: ['/src/lib/serializer.js', '/src/lib/agent.js'],
    });
  }

  async function callAgent(tabId, method, args) {
    await injectAgent(tabId);
    const results = await Browser.scriptingExecuteScript({
      target: { tabId },
      func: (name, payload) => globalThis.__OriginPorterAgent[name](...(payload || [])),
      args: [method, args || []],
    });
    const first = results && results[0];
    if (first && typeof first === 'object' && 'result' in first) {
      if (first.error) throw new Error(String(first.error.message || first.error));
      return first.result;
    }
    return first;
  }

  async function capture(tab, options) {
    const opts = options || {};
    const origin = tabOrigin(tab);
    if (!origin) throw new Error('OriginPorter cannot read this page. Open the site tab and try again.');
    // Ask for cookie access first, while the click that started this
    // is still a live user gesture. Asking after the page capture can
    // lose the gesture and the prompt never appears.
    let cookieGrant = null;
    if (opts.cookies !== false && opts.requestCookies) {
      cookieGrant = await ensureCookieAccess(origin);
    }
    const page = await callAgent(tab.id, 'snapshot');
    if (!page || page.origin !== origin) {
      throw new Error('The tab changed origin during capture. Nothing was saved.');
    }
    const skipped = page.skipped || [];
    let cookies = [];
    let cookiesIncluded = false;
    if (opts.cookies !== false) {
      const granted = cookieGrant !== null ? cookieGrant : await hasCookieAccess(origin);
      if (granted) {
        cookies = await readCookies(origin);
        cookiesIncluded = true;
      } else {
        skipped.push({
          store: 'Cookies',
          item: Core.originLabel(origin),
          reason: 'Cookies were not included. Grant access for ' + Core.originLabel(origin) + ' to include them.',
        });
      }
    }
    const stores = Object.assign(Core.emptyStores(), page.stores, { cookies });
    const snapshot = {
      format: Core.FORMAT,
      version: Core.VERSION,
      id: null,
      name: opts.name || Core.defaultName(origin),
      origin,
      createdAt: new Date().toISOString(),
      redacted: false,
      cookiesIncluded,
      stores,
      skipped,
      usage: page.usage || null,
    };
    snapshot.hashes = await Core.hashStores(stores);
    snapshot.records = Core.countRecords(stores);
    snapshot.bytes = Core.snapshotBytes(snapshot);
    return snapshot;
  }

  async function writeCookies(snapshot, targetOrigin, mode, report, preGranted) {
    const granted = preGranted === undefined ? await ensureCookieAccess(targetOrigin) : preGranted;
    if (!granted) {
      report.mismatched.push({
        store: 'Cookies',
        item: Core.originLabel(targetOrigin),
        reason: 'Cookie access was not granted. Cookies were not written.',
      });
      return;
    }
    if (mode === 'replace') {
      const live = await readCookies(targetOrigin);
      const wanted = new Set((snapshot.stores.cookies || []).map((c) => c.name + '|' + c.path));
      for (const cookie of live) {
        if (!wanted.has(cookie.name + '|' + cookie.path)) {
          await Browser.cookiesRemove({ url: targetOrigin + cookie.path, name: cookie.name });
          report.removed.push('Cookie ' + cookie.name);
        }
      }
    }
    let written = 0;
    for (const cookie of snapshot.stores.cookies || []) {
      if (cookie.expirationDate && cookie.expirationDate <= Date.now() / 1000) {
        report.skipped.push({ store: 'Cookies', item: cookie.name, reason: 'Expired in the snapshot. Not written.' });
        continue;
      }
      const details = Core.rewriteCookie(cookie, targetOrigin);
      const result = await Browser.cookiesSet(details);
      if (result) written++;
      else {
        report.mismatched.push({
          store: 'Cookies',
          item: cookie.name,
          reason: 'Rejected by the browser, likely Secure or SameSite rules on this origin.',
        });
      }
    }
    if (written) report.matched.push('Cookies ' + written + ' written');
  }

  async function verify(tab, snapshot, selected) {
    const live = await capture(tab, { cookies: selected.cookies !== false, requestCookies: false });
    const mismatched = [];
    const matched = [];
    const check = (label, a, b) => {
      if (Core.canonical(a) === Core.canonical(b)) matched.push(label);
      else mismatched.push(label);
    };
    if (selected.localStorage !== false) check('localStorage', snapshot.stores.localStorage, live.stores.localStorage);
    if (selected.sessionStorage !== false) check('sessionStorage', snapshot.stores.sessionStorage, live.stores.sessionStorage);
    if (selected.indexedDB !== false) check('IndexedDB', snapshot.stores.indexedDB, live.stores.indexedDB);
    if (selected.opfs !== false) {
      const strip = (files) => (files || []).map((f) => ({ path: f.path, size: f.size, data: f.data }));
      check('OPFS', strip(snapshot.stores.opfs), strip(live.stores.opfs));
    }
    if (selected.cache !== false) {
      const strip = (caches) => (caches || []).map((cache) => ({
        name: cache.name,
        entries: (cache.entries || []).filter((e) => e.body !== null).map((e) => ({
          path: safePath(e.url), method: e.method, status: e.status, body: e.body,
        })),
      }));
      check('Cache Storage', strip(snapshot.stores.cache), strip(live.stores.cache));
    }
    if (selected.cookies !== false && snapshot.cookiesIncluded) {
      const wanted = (snapshot.stores.cookies || []).map((c) => c.name + '=' + c.value).sort();
      const got = (live.stores.cookies || []).map((c) => c.name + '=' + c.value).sort();
      const missing = wanted.filter((item) => !got.includes(item));
      if (missing.length === 0) matched.push('Cookies');
      else mismatched.push('Cookies missing: ' + missing.map((m) => m.split('=')[0]).join(', '));
    }
    return { matched, mismatched, live };
  }

  function safePath(url) {
    try {
      const parsed = new URL(url);
      return parsed.pathname + parsed.search;
    } catch {
      return url;
    }
  }

  async function restore(tab, snapshot, options) {
    const opts = options || {};
    const mode = opts.mode || 'replace';
    const selected = opts.stores || {};
    const targetOrigin = tabOrigin(tab);
    if (!targetOrigin) throw new Error('OriginPorter cannot write to this page. Open the site tab and try again.');
    // Cookie grant first, inside the click gesture. Requesting it
    // after the page write risks losing the gesture entirely.
    let cookieGrant;
    if (selected.cookies !== false && snapshot.cookiesIncluded) {
      cookieGrant = await ensureCookieAccess(targetOrigin);
    }

    let safety = null;
    if (opts.safety !== false) {
      safety = await capture(tab, {
        name: 'before restore ' + Core.defaultName(targetOrigin).split(' ').pop(),
        cookies: true,
        requestCookies: false,
      });
      await saveSnapshot(safety);
    }

    const pageReport = await callAgent(tab.id, 'restore', [snapshot, {
      mode,
      stores: selected,
      unregisterWorkers: Boolean(opts.unregisterWorkers),
    }]);
    const report = pageReport || { matched: [], mismatched: [], skipped: [], removed: [] };
    if (selected.cookies !== false && snapshot.cookiesIncluded) {
      await writeCookies(snapshot, targetOrigin, mode, report, cookieGrant);
    }
    const verification = await verify(tab, snapshot, selected);
    report.verification = verification;
    report.safetyId = safety ? safety.id : null;
    report.partial = report.mismatched.length > 0 || verification.mismatched.length > 0;
    report.targetOrigin = targetOrigin;
    report.moved = snapshot.origin !== targetOrigin;
    return report;
  }

  async function resetOrigin(tab) {
    const origin = tabOrigin(tab);
    if (!origin) throw new Error('OriginPorter cannot read this page. Open the site tab and try again.');
    const safety = await capture(tab, { name: 'before reset ' + Core.defaultName(origin).split(' ').pop() });
    await saveSnapshot(safety);
    const report = await callAgent(tab.id, 'reset');
    if (await hasCookieAccess(origin)) {
      for (const cookie of await readCookies(origin)) {
        await Browser.cookiesRemove({ url: origin + cookie.path, name: cookie.name });
      }
      report.removed.push('Cookies');
    }
    report.safetyId = safety.id;
    return report;
  }

  root.OriginPorterExt = {
    listSnapshots, getSnapshot, saveSnapshot, deleteSnapshot,
    activeTab, tabOrigin, ensureCookieAccess, hasCookieAccess,
    capture, restore, verify, resetOrigin,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
