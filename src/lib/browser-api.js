// Promise-based extension API layer for Chromium and Firefox.
// Firefox exposes browser.* with promises. Chromium exposes chrome.*,
// which returns promises in MV3 but still accepts callbacks. This layer
// normalizes both, including callback-style lastError reporting, so the
// rest of the extension never branches on the browser.
(function (root) {
  'use strict';

  function rawApi() {
    if (typeof root.browser !== 'undefined' && root.browser && root.browser.runtime && root.browser.runtime.id) {
      return root.browser;
    }
    if (typeof root.chrome !== 'undefined' && root.chrome && root.chrome.runtime) {
      return root.chrome;
    }
    return null;
  }

  function isFirefox() {
    // Both browsers define browser.* and chrome.* now. The extension
    // URL scheme is the reliable tell: moz-extension in Firefox,
    // chrome-extension in Chromium, safari-web-extension in Safari.
    const api = rawApi();
    try {
      return Boolean(api && api.runtime.getURL('').startsWith('moz-extension:'));
    } catch {
      return false;
    }
  }

  // Call an extension API that may return a promise, take a callback,
  // or both. Rejects with the browser's own error message.
  function call(namespace, method, args) {
    const api = rawApi();
    if (!api || !api[namespace] || typeof api[namespace][method] !== 'function') {
      return Promise.reject(new Error('Extension API unavailable: ' + namespace + '.' + method));
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (value) => { if (!settled) { settled = true; resolve(value); } };
      const fail = (error) => {
        if (!settled) {
          settled = true;
          reject(error instanceof Error ? error : new Error(String(error && error.message || error)));
        }
      };
      let result;
      try {
        result = api[namespace][method].apply(api[namespace], (args || []).concat([(value) => {
          const lastError = api.runtime && api.runtime.lastError;
          if (lastError) fail(new Error(lastError.message || String(lastError)));
          else done(value);
        }]));
      } catch (error) {
        // Some Firefox APIs throw when handed a callback. Retry promise-style.
        try {
          result = api[namespace][method].apply(api[namespace], args || []);
        } catch (retryError) {
          fail(retryError);
          return;
        }
      }
      if (result && typeof result.then === 'function') result.then(done, fail);
    });
  }

  // storage.session exists in Chrome 102+ and Firefox 115+. Older or
  // partial implementations fall back to storage.local under a prefix;
  // the value is one small target-tab record, cleared on next open.
  function sessionArea() {
    const api = rawApi();
    if (api && api.storage && api.storage.session) return 'session';
    return 'local';
  }

  async function storageSessionGet(key) {
    const area = sessionArea();
    if (area === 'session') {
      const result = await new Promise((resolve, reject) => {
        const api = rawApi();
        const maybe = api.storage.session.get(key, (value) => {
          const lastError = api.runtime && api.runtime.lastError;
          if (lastError) reject(new Error(lastError.message));
          else resolve(value || {});
        });
        if (maybe && typeof maybe.then === 'function') maybe.then(resolve, reject);
      });
      return result;
    }
    const result = await new Promise((resolve, reject) => {
      const api = rawApi();
      const maybe = api.storage.local.get('session:' + key, (value) => {
        const lastError = api.runtime && api.runtime.lastError;
        if (lastError) reject(new Error(lastError.message));
        else resolve(value || {});
      });
      if (maybe && typeof maybe.then === 'function') maybe.then(resolve, reject);
    });
    const out = {};
    if (result['session:' + key] !== undefined) out[key] = result['session:' + key];
    return out;
  }

  async function storageSessionSet(items) {
    const api = rawApi();
    const area = sessionArea();
    const payload = {};
    for (const key of Object.keys(items)) {
      payload[area === 'session' ? key : 'session:' + key] = items[key];
    }
    await new Promise((resolve, reject) => {
      const maybe = api.storage[area].set(payload, () => {
        const lastError = api.runtime && api.runtime.lastError;
        if (lastError) reject(new Error(lastError.message));
        else resolve();
      });
      if (maybe && typeof maybe.then === 'function') maybe.then(resolve, reject);
    });
  }

  function runtimeGetURL(path) {
    const api = rawApi();
    return api.runtime.getURL(path);
  }

  const api = {
    isFirefox,
    tabsQuery: (query) => call('tabs', 'query', [query]),
    tabsCreate: (props) => call('tabs', 'create', [props]),
    tabsReload: (tabId) => call('tabs', 'reload', [tabId]),
    scriptingExecuteScript: (injection) => call('scripting', 'executeScript', [injection]),
    permissionsContains: (permissions) => call('permissions', 'contains', [permissions]),
    permissionsRequest: (permissions) => call('permissions', 'request', [permissions]),
    permissionsGetAll: () => call('permissions', 'getAll', []),
    permissionsRemove: (permissions) => call('permissions', 'remove', [permissions]),
    cookiesGetAll: (details) => call('cookies', 'getAll', [details]),
    cookiesSet: (details) => call('cookies', 'set', [details]),
    cookiesRemove: (details) => call('cookies', 'remove', [details]),
    storageSessionGet,
    storageSessionSet,
    runtimeGetURL,
  };

  root.OriginPorterBrowser = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
