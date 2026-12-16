// Snapshot format, diff, redaction, cookie rewrite. Pure functions, Node-testable.
(function (root) {
  'use strict';

  const FORMAT = 'originporter';
  const VERSION = 1;
  const SECRET_KEY = /(token|secret|pass(word|wd)?|authorization|session|auth|credential|api[-_]?key|private[-_]?key|cookie)/i;
  const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
  const LONG_TOKEN = /^[A-Za-z0-9_\-+/=.]{32,}$/;

  function canonical(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    const keys = Object.keys(value).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  }

  async function sha256(text) {
    const data = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  async function hashStores(stores) {
    const hashes = {};
    for (const name of Object.keys(stores).sort()) {
      hashes[name] = await sha256(canonical(stores[name]));
    }
    return hashes;
  }

  function emptyStores() {
    return {
      cookies: [],
      localStorage: {},
      sessionStorage: {},
      indexedDB: [],
      opfs: [],
      cache: [],
      serviceWorkers: [],
    };
  }

  function countRecords(stores) {
    let total = 0;
    total += (stores.cookies || []).length;
    total += Object.keys(stores.localStorage || {}).length;
    total += Object.keys(stores.sessionStorage || {}).length;
    for (const db of stores.indexedDB || []) {
      for (const store of db.stores || []) total += (store.records || []).length;
    }
    total += (stores.opfs || []).length;
    for (const cache of stores.cache || []) total += (cache.entries || []).length;
    return total;
  }

  function snapshotBytes(snapshot) {
    return new TextEncoder().encode(JSON.stringify(snapshot)).length;
  }

  function humanBytes(bytes) {
    if (!Number.isFinite(bytes)) return 'unknown size';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1).replace(/\.0$/, '') + ' KB';
    if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1).replace(/\.0$/, '') + ' MB';
    return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }

  function originLabel(origin) {
    try {
      const url = new URL(origin);
      return url.host;
    } catch {
      return origin;
    }
  }

  function defaultName(origin, date) {
    const d = date || new Date();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return originLabel(origin) + ' ' + hh + ':' + mm;
  }

  function fileName(snapshot) {
    const host = originLabel(snapshot.origin).replace(/[^A-Za-z0-9.-]+/g, '-').replace(':', '-');
    const d = new Date(snapshot.createdAt);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return host + '-' + hh + mm + (snapshot.redacted ? '-redacted-seed' : '-full-sensitive') + '.originporter';
  }

  function isSecretKey(key) {
    return SECRET_KEY.test(String(key));
  }

  function looksSecretValue(value) {
    if (typeof value !== 'string') return false;
    if (EMAIL.test(value)) return true;
    if (LONG_TOKEN.test(value.trim())) return true;
    return false;
  }

  function maskValue(value) {
    if (typeof value === 'string') return 'masked, ' + value.length + ' chars';
    return 'masked';
  }

  function placeholder(value) {
    if (typeof value === 'string') {
      if (EMAIL.test(value)) return 'redacted@example.invalid';
      const length = Math.max(8, Math.min(value.length, 64));
      return 'redacted-' + 'x'.repeat(Math.max(0, length - 9));
    }
    if (typeof value === 'number') return 0;
    if (typeof value === 'boolean') return false;
    return value;
  }

  // Deep-redact an encoded value tree. Returns count of masked leaves.
  function redactEncoded(node, keyHint, report, path) {
    if (typeof node === 'string') {
      if (isSecretKey(keyHint) || looksSecretValue(node)) {
        report.push(path);
        return placeholder(node);
      }
      return node;
    }
    if (node === null || typeof node !== 'object') {
      if (isSecretKey(keyHint) && (typeof node === 'number' || typeof node === 'boolean')) {
        report.push(path);
        return placeholder(node);
      }
      return node;
    }
    if (Array.isArray(node)) {
      return node.map((item, i) => redactEncoded(item, keyHint, report, path + '[' + i + ']'));
    }
    if (node.$t === 'object' && node.props) {
      const props = {};
      for (const key of Object.keys(node.props)) {
        props[key] = redactEncoded(node.props[key], key, report, path + '.' + key);
      }
      return Object.assign({}, node, { props });
    }
    if (node.$t === 'array' && node.items) {
      return Object.assign({}, node, {
        items: node.items.map((item, i) => redactEncoded(item, keyHint, report, path + '[' + i + ']')),
      });
    }
    if (node.$t === 'map' && node.entries) {
      return Object.assign({}, node, {
        entries: node.entries.map(([k, v], i) => [
          k,
          redactEncoded(v, typeof k === 'string' ? k : keyHint, report, path + '.entry' + i),
        ]),
      });
    }
    if (node.$t === 'set' && node.items) {
      return Object.assign({}, node, {
        items: node.items.map((item, i) => redactEncoded(item, keyHint, report, path + '[' + i + ']')),
      });
    }
    if ((node.$t === 'blob' || node.$t === 'file' || node.$t === 'arraybuffer' || node.$t === 'typedarray') && isSecretKey(keyHint)) {
      report.push(path);
      return Object.assign({}, node, { v: '' });
    }
    const out = {};
    for (const key of Object.keys(node)) {
      out[key] = redactEncoded(node[key], key, report, path + '.' + key);
    }
    return out;
  }

  function redactSnapshot(snapshot) {
    const copy = JSON.parse(JSON.stringify(snapshot));
    const report = [];
    copy.stores.cookies = (copy.stores.cookies || []).map((cookie) => {
      report.push('Cookies.' + cookie.name);
      const name = looksSecretValue(cookie.name) ? 'redacted-cookie' : cookie.name;
      return Object.assign({}, cookie, { name, value: placeholder(String(cookie.value || '')) });
    });
    for (const area of ['localStorage', 'sessionStorage']) {
      const out = {};
      for (const key of Object.keys(copy.stores[area] || {})) {
        const safeKey = looksSecretValue(key) ? 'redacted-key' : key;
        if (safeKey !== key) report.push(area + ' key name');
        Object.defineProperty(out, safeKey, {
          value: redactEncoded(copy.stores[area][key], key, report, area + '.' + safeKey),
          enumerable: true, writable: true, configurable: true,
        });
      }
      copy.stores[area] = out;
    }
    for (const db of copy.stores.indexedDB || []) {
      for (const store of db.stores || []) {
        store.records = (store.records || []).map((record, i) => ({
          key: record.key,
          value: redactEncoded(record.value, '', report, 'IndexedDB.' + db.name + '.' + store.name + '[' + i + ']'),
        }));
      }
    }
    copy.stores.opfs = (copy.stores.opfs || []).map((file) => {
      const safePath = file.path.split('/').map((part) => looksSecretValue(part) ? 'redacted-name' : part).join('/');
      if (safePath !== file.path) report.push('OPFS path name');
      file = Object.assign({}, file, { path: safePath });
      if (file.directory) return file;
      report.push('OPFS.' + file.path.split('/').map((part) => looksSecretValue(part) ? 'redacted-name' : part).join('/'));
      const text = 'redacted file content';
      return Object.assign({}, file, { size: text.length, data: btoa(text) });
    });
    copy.stores.cache = (copy.stores.cache || []).map((cache) => ({
      name: cache.name,
      entries: (cache.entries || []).map((entry) => {
        report.push('Cache Storage.' + cache.name + ' entry');
        const headers = {};
        for (const key of Object.keys(entry.headers || {})) {
          headers[key] = isSecretKey(key) ? placeholder(String(entry.headers[key])) : entry.headers[key];
        }
        let url = entry.url;
        try {
          const parsed = new URL(entry.url);
          for (const key of Array.from(parsed.searchParams.keys())) {
            if (isSecretKey(key) || looksSecretValue(parsed.searchParams.get(key))) {
              parsed.searchParams.set(key, 'redacted');
            }
          }
          url = parsed.toString();
        } catch { /* keep url, body still redacted */ }
        const text = 'redacted cache body';
        return Object.assign({}, entry, {
          url, headers, size: entry.body === null ? entry.size : text.length,
          body: entry.body === null ? null : btoa(text),
        });
      }),
    }));
    if (looksSecretValue(copy.name || '') || isSecretKey(copy.name || '')) {
      report.push('Snapshot name');
      copy.name = defaultName(copy.origin, new Date(copy.createdAt));
    }
    delete copy.note;
    copy.redacted = true;
    copy.redactionReport = report;
    return copy;
  }

  function flatten(snapshot) {
    const stores = snapshot.stores || emptyStores();
    const flat = {};
    const put = (store, key, value) => {
      if (!flat[store]) flat[store] = new Map();
      flat[store].set(key, value);
    };
    for (const cookie of stores.cookies || []) {
      put('Cookies', cookie.name + ' @ ' + cookie.domain + cookie.path, cookie);
    }
    for (const key of Object.keys(stores.localStorage || {})) put('localStorage', key, stores.localStorage[key]);
    for (const key of Object.keys(stores.sessionStorage || {})) put('sessionStorage', key, stores.sessionStorage[key]);
    for (const db of stores.indexedDB || []) {
      for (const store of db.stores || []) {
        for (const record of store.records || []) {
          put('IndexedDB', db.name + '/' + store.name + '/' + canonical(record.key), record.value);
        }
      }
    }
    for (const file of stores.opfs || []) {
      put('OPFS', file.path, { size: file.size, hash: file.hash || null });
    }
    for (const cache of stores.cache || []) {
      for (const entry of cache.entries || []) {
        put('Cache Storage', cache.name + ' ' + entry.method + ' ' + entry.url, {
          status: entry.status,
          size: entry.size,
          hash: entry.hash || null,
        });
      }
    }
    for (const worker of stores.serviceWorkers || []) {
      put('Service worker', worker.scope, worker);
    }
    return flat;
  }

  function preview(value, key) {
    if (isSecretKey(key) || looksSecretValue(value)) return maskValue(value);
    if (typeof value === 'string') {
      return value.length > 120 ? value.slice(0, 120) + '... (' + value.length + ' chars)' : value;
    }
    const text = canonical(value);
    return text.length > 240 ? text.slice(0, 240) + '...' : text;
  }

  function diffSnapshots(left, right) {
    const a = flatten(left);
    const b = flatten(right);
    const storeNames = Array.from(new Set([...Object.keys(a), ...Object.keys(b)])).sort();
    const stores = [];
    let totalChanges = 0;
    for (const name of storeNames) {
      const leftMap = a[name] || new Map();
      const rightMap = b[name] || new Map();
      const added = [];
      const removed = [];
      const changed = [];
      let unchanged = 0;
      for (const [key, value] of rightMap) {
        if (!leftMap.has(key)) added.push({ key, after: preview(value, key) });
        else if (canonical(leftMap.get(key)) !== canonical(value)) {
          changed.push({ key, before: preview(leftMap.get(key), key), after: preview(value, key) });
        } else unchanged++;
      }
      for (const [key, value] of leftMap) {
        if (!rightMap.has(key)) removed.push({ key, before: preview(value, key) });
      }
      totalChanges += added.length + removed.length + changed.length;
      stores.push({ name, added, removed, changed, unchanged });
    }
    return {
      stores,
      totalChanges,
      sizeDelta: snapshotBytes(right) - snapshotBytes(left),
    };
  }

  function diffReport(left, right, diff) {
    const lines = [
      'OriginPorter diff',
      originLabel(left.origin) + ' snapshot ' + left.createdAt + ' against ' + originLabel(right.origin) + ' ' + right.createdAt,
      '',
    ];
    for (const store of diff.stores) {
      lines.push(store.name + '  +' + store.added.length + '  ~' + store.changed.length + '  -' + store.removed.length);
      for (const item of store.added) lines.push('  + ' + item.key + ' = ' + item.after);
      for (const item of store.changed) lines.push('  ~ ' + item.key + ': ' + item.before + ' -> ' + item.after);
      for (const item of store.removed) lines.push('  - ' + item.key + ' = ' + item.before);
    }
    if (diff.totalChanges === 0) lines.push('No differences.');
    return lines.join('\n');
  }

  function rewriteCookie(cookie, targetOrigin) {
    const target = new URL(targetOrigin);
    const isLocal = target.hostname === 'localhost' || target.hostname === '127.0.0.1' || target.hostname === '::1';
    const secureAllowed = target.protocol === 'https:' || isLocal;
    const out = {
      url: targetOrigin + (cookie.path || '/'),
      name: cookie.name,
      value: cookie.value,
      path: cookie.path || '/',
      secure: Boolean(cookie.secure) && secureAllowed,
      httpOnly: Boolean(cookie.httpOnly),
      sameSite: cookie.sameSite || 'unspecified',
    };
    if (!cookie.hostOnly && cookie.domain && cookie.domain.replace(/^\./, '') === target.hostname) {
      out.domain = cookie.domain;
    }
    if (out.sameSite === 'no_restriction' && !out.secure) out.sameSite = 'lax';
    if (cookie.expirationDate && cookie.expirationDate > Date.now() / 1000) {
      out.expirationDate = cookie.expirationDate;
    }
    return out;
  }

  function validateSnapshot(data) {
    const errors = [];
    if (!data || typeof data !== 'object') errors.push('File is not a snapshot object.');
    else {
      if (data.format !== FORMAT) errors.push('Unknown format: ' + String(data.format));
      if (data.version !== VERSION) errors.push('Unsupported snapshot version: ' + String(data.version));
      if (!data.origin) errors.push('Snapshot has no origin.');
      if (!data.stores || typeof data.stores !== 'object') errors.push('Snapshot has no stores.');
    }
    return errors;
  }

  async function verifyHashes(snapshot) {
    if (!snapshot.hashes) return { ok: false, mismatched: ['hashes missing'] };
    const actual = await hashStores(snapshot.stores);
    const mismatched = [];
    for (const name of Object.keys(snapshot.hashes)) {
      if (actual[name] !== snapshot.hashes[name]) mismatched.push(name);
    }
    return { ok: mismatched.length === 0, mismatched };
  }

  const api = {
    FORMAT, VERSION, canonical, sha256, hashStores, emptyStores, countRecords,
    snapshotBytes, humanBytes, originLabel, defaultName, fileName, isSecretKey,
    looksSecretValue, maskValue, placeholder, redactSnapshot, flatten,
    diffSnapshots, diffReport, rewriteCookie, validateSnapshot, verifyHashes,
  };
  root.OriginPorterCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
