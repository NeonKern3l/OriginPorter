// Injected into the tab the user picked. Reads and writes that origin only.
(function () {
  'use strict';
  // Register on globalThis, not window. Firefox runs injected files
  // and injected functions in a content-script sandbox where window
  // expandos are not shared between injections. globalThis is.
  if (globalThis.__OriginPorterAgent) return;
  const S = globalThis.OriginPorterSerializer;
  const MAX_BYTES = 256 * 1024 * 1024;

  function storageArea(area) {
    const out = {};
    for (let i = 0; i < area.length; i++) {
      const key = area.key(i);
      out[key] = area.getItem(key);
    }
    return out;
  }

  function openDb(name, version, upgrade) {
    return new Promise((resolve, reject) => {
      const request = version ? indexedDB.open(name, version) : indexedDB.open(name);
      request.onupgradeneeded = (event) => {
        if (upgrade) upgrade(request.result, event);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Could not open ' + name));
      request.onblocked = () => reject(new Error(name + ' is held open by the app. Close the app tab, then try again.'));
    });
  }

  function txDone(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
  }

  async function snapshotIndexedDB(skipped) {
    const databases = [];
    if (!indexedDB.databases) {
      skipped.push({ store: 'IndexedDB', item: 'all databases', reason: 'This browser cannot list IndexedDB databases.' });
      return databases;
    }
    const infos = await indexedDB.databases();
    for (const info of infos) {
      if (!info.name) continue;
      let db;
      try {
        db = await openDb(info.name);
        const stores = [];
        for (const storeName of Array.from(db.objectStoreNames)) {
          const tx = db.transaction(storeName, 'readonly');
          const store = tx.objectStore(storeName);
          const indexes = Array.from(store.indexNames).map((indexName) => {
            const index = store.index(indexName);
            return {
              name: index.name,
              keyPath: index.keyPath,
              unique: index.unique,
              multiEntry: index.multiEntry,
            };
          });
          const records = [];
          await new Promise((resolve, reject) => {
            const cursorRequest = store.openCursor();
            cursorRequest.onsuccess = async () => {
              const cursor = cursorRequest.result;
              if (!cursor) return resolve();
              try {
                records.push({
                  key: await S.encodeValue(cursor.key),
                  value: await S.encodeValue(cursor.value),
                });
                cursor.continue();
              } catch (error) {
                reject(error);
              }
            };
            cursorRequest.onerror = () => reject(cursorRequest.error);
          });
          stores.push({
            name: storeName,
            keyPath: store.keyPath,
            autoIncrement: store.autoIncrement,
            indexes,
            records,
          });
        }
        databases.push({ name: db.name, version: db.version, stores });
      } catch (error) {
        skipped.push({ store: 'IndexedDB', item: info.name, reason: String(error && error.message || error) });
      } finally {
        if (db) db.close();
      }
    }
    return databases;
  }

  async function dirEntries(dir) {
    // Chromium supports values(). Firefox directory handles expose
    // entries()/keys() async iterators instead. Try in that order.
    const out = [];
    // Manual next() loop, not for-await: in Firefox's content-script
    // sandbox the async-iterator protocol does not cross the wrapper,
    // so for-await throws "not iterable" on a valid iterator.
    try {
      const iterator = dir.entries();
      for (;;) {
        const step = await iterator.next();
        if (step.done) break;
        out.push(step.value);
      }
      return out;
    } catch { /* fall through */ }
    const keys = dir.keys();
    for (;;) {
      const step = await keys.next();
      if (step.done) break;
      const name = step.value;
      try {
        out.push([name, await dir.getFileHandle(name)]);
      } catch {
        out.push([name, await dir.getDirectoryHandle(name)]);
      }
    }
    return out;
  }

  async function walkOpfs(dir, prefix, files, skipped, budget) {
    for (const [entryName, handle] of await dirEntries(dir)) {
      const path = prefix ? prefix + '/' + handle.name : handle.name;
      if (handle.kind === 'directory') {
        files.push({ path, directory: true, size: 0, data: null });
        await walkOpfs(handle, path, files, skipped, budget);
      } else {
        try {
          let file;
          try {
            file = await handle.getFile();
          } catch {
            // Firefox: handles from the directory iterator can be
            // wrapper-broken. Re-resolving by name works.
            file = await (await dir.getFileHandle(entryName)).getFile();
          }
          if (budget.used + file.size > MAX_BYTES) {
            skipped.push({ store: 'OPFS', item: path, reason: 'Over the 256 MB snapshot limit.' });
            continue;
          }
          budget.used += file.size;
          files.push({ path, directory: false, size: file.size, type: file.type, data: await S.blobToBase64(file) });
        } catch (error) {
          skipped.push({ store: 'OPFS', item: path, reason: 'Locked or unreadable (' + (error && (error.name + ': ' + error.message) || 'error') + '). Close other tabs using it and retry.' });
        }
      }
    }
  }

  async function snapshotOpfs(skipped) {
    const files = [];
    if (!navigator.storage || !navigator.storage.getDirectory) {
      skipped.push({ store: 'OPFS', item: 'all files', reason: 'OPFS is not available on this origin.' });
      return files;
    }
    try {
      const root = await navigator.storage.getDirectory();
      await walkOpfs(root, '', files, skipped, { used: 0 });
    } catch (error) {
      skipped.push({ store: 'OPFS', item: 'all files', reason: String(error && error.message || error) });
    }
    return files;
  }

  async function snapshotCache(skipped) {
    const cachesOut = [];
    if (!window.caches) {
      skipped.push({ store: 'Cache Storage', item: 'all caches', reason: 'Cache Storage needs a secure context. Localhost counts.' });
      return cachesOut;
    }
    const budget = { used: 0 };
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      const entries = [];
      for (const request of await cache.keys()) {
        // Match by URL string. Firefox wrapper objects from keys()
        // can produce responses whose bodies will not read.
        const response = await cache.match(request.url);
        if (!response) continue;
        const headers = {};
        response.headers.forEach((value, key) => { headers[key] = value; });
        let body = null;
        let size = 0;
        if (response.type === 'opaque') {
          skipped.push({ store: 'Cache Storage', item: request.url, reason: 'Opaque response. Inventoried, body not copied.' });
        } else {
          try {
            const blob = await response.blob();
            size = blob.size;
            if (budget.used + size > MAX_BYTES) {
              skipped.push({ store: 'Cache Storage', item: request.url, reason: 'Over the 256 MB snapshot limit. Body not copied.' });
            } else {
              budget.used += size;
              body = await S.blobToBase64(blob);
            }
          } catch (error) {
            skipped.push({ store: 'Cache Storage', item: request.url, reason: 'Body could not be read (' + (error && (error.name + ': ' + error.message) || 'error') + ').' });
          }
        }
        entries.push({
          url: request.url,
          method: request.method,
          status: response.status,
          statusText: response.statusText,
          headers,
          size,
          body,
          opaque: response.type === 'opaque',
        });
      }
      cachesOut.push({ name, entries });
    }
    return cachesOut;
  }

  async function snapshotServiceWorkers() {
    if (!navigator.serviceWorker || !navigator.serviceWorker.getRegistrations) return [];
    const registrations = await navigator.serviceWorker.getRegistrations();
    return registrations.map((registration) => {
      const worker = registration.active || registration.waiting || registration.installing;
      return {
        scope: registration.scope,
        scriptURL: worker ? worker.scriptURL : null,
        state: worker ? worker.state : 'none',
      };
    });
  }

  async function snapshot() {
    const skipped = [];
    const stores = {
      localStorage: storageArea(localStorage),
      sessionStorage: storageArea(sessionStorage),
      indexedDB: await snapshotIndexedDB(skipped),
      opfs: await snapshotOpfs(skipped),
      cache: await snapshotCache(skipped),
      serviceWorkers: await snapshotServiceWorkers(),
    };
    let usage = null;
    try {
      if (navigator.storage && navigator.storage.estimate) usage = await navigator.storage.estimate();
    } catch { usage = null; }
    return { origin: location.origin, stores, skipped, usage };
  }

  function restoreStorage(area, data, mode) {
    if (mode === 'replace') area.clear();
    for (const key of Object.keys(data || {})) area.setItem(key, data[key]);
  }

  function deleteDb(name) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error || new Error('Could not delete ' + name));
      request.onblocked = () => reject(new Error(name + ' is held open by the app. Close the app tab, then restore again.'));
    });
  }

  async function restoreIndexedDB(databases, mode, report) {
    if (mode === 'replace' && indexedDB.databases) {
      const live = await indexedDB.databases();
      const wanted = new Set((databases || []).map((db) => db.name));
      for (const info of live) {
        if (info.name && !wanted.has(info.name)) {
          try {
            await deleteDb(info.name);
            report.removed.push('IndexedDB ' + info.name);
          } catch (error) {
            report.mismatched.push({ store: 'IndexedDB', item: info.name, reason: String(error.message || error) });
          }
        }
      }
    }
    for (const spec of databases || []) {
      try {
        if (mode === 'replace') await deleteDb(spec.name);
        const db = await openDb(spec.name, spec.version, (database) => {
          for (const storeSpec of spec.stores || []) {
            if (database.objectStoreNames.contains(storeSpec.name)) continue;
            const store = database.createObjectStore(storeSpec.name, {
              keyPath: storeSpec.keyPath === null ? undefined : storeSpec.keyPath,
              autoIncrement: Boolean(storeSpec.autoIncrement),
            });
            for (const index of storeSpec.indexes || []) {
              store.createIndex(index.name, index.keyPath, {
                unique: Boolean(index.unique),
                multiEntry: Boolean(index.multiEntry),
              });
            }
          }
        });
        try {
          for (const storeSpec of spec.stores || []) {
            if (!db.objectStoreNames.contains(storeSpec.name)) {
              report.mismatched.push({
                store: 'IndexedDB',
                item: spec.name + '/' + storeSpec.name,
                reason: 'Live database schema differs. Replace mode recreates it.',
              });
              continue;
            }
            const tx = db.transaction(storeSpec.name, 'readwrite');
            const store = tx.objectStore(storeSpec.name);
            if (mode === 'replace') store.clear();
            for (const record of storeSpec.records || []) {
              const value = S.decodeValue(record.value);
              if (storeSpec.keyPath === null || storeSpec.keyPath === undefined) {
                store.put(value, S.decodeValue(record.key));
              } else {
                store.put(value);
              }
            }
            await txDone(tx);
          }
          report.matched.push('IndexedDB ' + spec.name);
        } finally {
          db.close();
        }
      } catch (error) {
        report.mismatched.push({ store: 'IndexedDB', item: spec.name, reason: String(error && error.message || error) });
      }
    }
  }

  async function clearOpfs(root) {
    const names = (await dirEntries(root)).map(([name]) => name);
    for (const name of names) await root.removeEntry(name, { recursive: true });
  }

  async function restoreOpfs(files, mode, report) {
    if (!navigator.storage || !navigator.storage.getDirectory) {
      report.mismatched.push({ store: 'OPFS', item: 'all files', reason: 'OPFS is not available on this origin.' });
      return;
    }
    const root = await navigator.storage.getDirectory();
    if (mode === 'replace') {
      try {
        await clearOpfs(root);
      } catch (error) {
        report.mismatched.push({ store: 'OPFS', item: 'clear before restore', reason: String(error && error.message || error) });
      }
    }
    for (const file of files || []) {
      try {
        const parts = file.path.split('/').filter(Boolean);
        if (parts.some((part) => part === '..' || part === '.')) throw new Error('Unsafe path in snapshot.');
        let dir = root;
        const dirParts = file.directory ? parts : parts.slice(0, -1);
        for (const part of dirParts) dir = await dir.getDirectoryHandle(part, { create: true });
        if (!file.directory) {
          const handle = await dir.getFileHandle(parts[parts.length - 1], { create: true });
          const writable = await handle.createWritable();
          // Blob, not raw bytes: Firefox's sandbox rejects sandbox
          // typed arrays crossing into page writable streams.
          await writable.write(new Blob([S.base64ToBytes(file.data || '')]));
          await writable.close();
        }
      } catch (error) {
        report.mismatched.push({ store: 'OPFS', item: file.path, reason: String(error && error.message || error) });
      }
    }
    report.matched.push('OPFS ' + (files || []).length + ' entries');
  }

  async function restoreCache(cacheSpecs, mode, report, targetOrigin) {
    if (!window.caches) {
      report.mismatched.push({ store: 'Cache Storage', item: 'all caches', reason: 'Cache Storage needs a secure context.' });
      return;
    }
    if (mode === 'replace') {
      const wanted = new Set((cacheSpecs || []).map((cache) => cache.name));
      for (const name of await caches.keys()) {
        if (!wanted.has(name)) await caches.delete(name);
      }
    }
    for (const spec of cacheSpecs || []) {
      if (mode === 'replace') await caches.delete(spec.name);
      const cache = await caches.open(spec.name);
      for (const entry of spec.entries || []) {
        if (entry.body === null || entry.body === undefined) {
          report.skipped.push({ store: 'Cache Storage', item: entry.url, reason: 'No body in snapshot. Entry not restored.' });
          continue;
        }
        try {
          let url = entry.url;
          try {
            const parsed = new URL(entry.url);
            if (parsed.origin !== targetOrigin && entry.url.startsWith(location.origin) === false) {
              // Keep third-party URLs as they are. Only same-origin paths move.
            }
            if (parsed.pathname && parsed.origin !== location.origin && spec.moveFromOrigin && parsed.origin === spec.moveFromOrigin) {
              url = location.origin + parsed.pathname + parsed.search;
            }
          } catch { /* keep original */ }
          const nullBody = [204, 205, 304].includes(entry.status);
          const response = new Response(nullBody ? null : new Blob([S.base64ToBytes(entry.body)]), {
            status: entry.status || 200,
            statusText: entry.statusText || '',
            headers: entry.headers || {},
          });
          await cache.put(new Request(url, { method: entry.method || 'GET' }), response);
        } catch (error) {
          report.mismatched.push({ store: 'Cache Storage', item: entry.url, reason: String(error && error.message || error) });
        }
      }
      report.matched.push('Cache Storage ' + spec.name);
    }
  }

  async function restore(snapshotData, options) {
    const mode = options.mode || 'replace';
    const selected = options.stores || {};
    const report = { matched: [], mismatched: [], skipped: [], removed: [] };
    const stores = snapshotData.stores;
    if (options.unregisterWorkers && navigator.serviceWorker) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      for (const registration of registrations) await registration.unregister();
      if (registrations.length) report.removed.push('Service worker registrations: ' + registrations.length);
    }
    if (selected.localStorage !== false) {
      restoreStorage(localStorage, stores.localStorage, mode);
      report.matched.push('localStorage');
    }
    if (selected.sessionStorage !== false) {
      restoreStorage(sessionStorage, stores.sessionStorage, mode);
      report.matched.push('sessionStorage (this tab)');
    }
    if (selected.indexedDB !== false) await restoreIndexedDB(stores.indexedDB, mode, report);
    if (selected.opfs !== false) await restoreOpfs(stores.opfs, mode, report);
    if (selected.cache !== false) {
      const specs = (stores.cache || []).map((cache) => Object.assign({}, cache, { moveFromOrigin: snapshotData.origin }));
      await restoreCache(specs, mode, report, location.origin);
    }
    return report;
  }

  async function reset() {
    const report = { matched: [], mismatched: [], skipped: [], removed: [] };
    localStorage.clear();
    sessionStorage.clear();
    if (navigator.serviceWorker) {
      for (const registration of await navigator.serviceWorker.getRegistrations()) {
        await registration.unregister();
        report.removed.push('Service worker ' + registration.scope);
      }
    }
    if (window.caches) {
      for (const name of await caches.keys()) {
        await caches.delete(name);
        report.removed.push('Cache Storage ' + name);
      }
    }
    if (indexedDB.databases) {
      for (const info of await indexedDB.databases()) {
        if (!info.name) continue;
        try {
          await deleteDb(info.name);
          report.removed.push('IndexedDB ' + info.name);
        } catch (error) {
          report.mismatched.push({ store: 'IndexedDB', item: info.name, reason: String(error.message || error) });
        }
      }
    }
    if (navigator.storage && navigator.storage.getDirectory) {
      const root = await navigator.storage.getDirectory();
      await clearOpfs(root);
      report.removed.push('OPFS files');
    }
    return report;
  }

  globalThis.__OriginPorterAgent = { snapshot, restore, reset };
})();
