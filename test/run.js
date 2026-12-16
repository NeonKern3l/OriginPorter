const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const S = require('../src/lib/serializer.js');
const Core = require('../src/lib/core.js');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('ok - ' + name);
  } catch (error) {
    failed++;
    console.error('FAIL - ' + name + ': ' + (error && error.message || error));
  }
}

async function roundTrip(value) {
  return S.decodeValue(JSON.parse(JSON.stringify(await S.encodeValue(value))));
}

(async () => {
  await test('primitives and special numbers', async () => {
    assert.strictEqual(await roundTrip(undefined), undefined);
    assert.strictEqual(await roundTrip(null), null);
    assert.ok(Object.is(await roundTrip(-0), -0));
    assert.ok(Number.isNaN(await roundTrip(NaN)));
    assert.strictEqual(await roundTrip(Infinity), Infinity);
    assert.strictEqual(await roundTrip(-Infinity), -Infinity);
    assert.strictEqual(await roundTrip(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
  });
  await test('bigint huge', async () => {
    const value = BigInt('9'.repeat(1000));
    assert.strictEqual(await roundTrip(value), value);
  });
  await test('date invalid and regexp', async () => {
    assert.ok(Number.isNaN((await roundTrip(new Date(NaN))).getTime()));
    const re = await roundTrip(/a+b/gimsuy);
    assert.strictEqual(re.source, 'a+b');
    assert.strictEqual(re.flags, 'gimsuy');
  });
  await test('map set order and typed keys', async () => {
    const key = { id: 1 };
    const map = await roundTrip(new Map([[key, 'x'], [new Date(5), 'y'], [2, 'z']]));
    assert.deepStrictEqual(Array.from(map.values()), ['x', 'y', 'z']);
    assert.strictEqual(Array.from(map.keys())[0].id, 1);
    assert.ok(Array.from(map.keys())[1] instanceof Date);
    const set = await roundTrip(new Set([1, NaN, 'a']));
    assert.strictEqual(set.size, 3);
    assert.ok(set.has(NaN));
  });
  await test('binary types', async () => {
    const buffer = await roundTrip(new Uint8Array([1, 2, 250]).buffer);
    assert.deepStrictEqual(Array.from(new Uint8Array(buffer)), [1, 2, 250]);
    for (const Ctor of [Int8Array, Uint8ClampedArray, Int16Array, Float64Array, BigInt64Array]) {
      const input = Ctor === BigInt64Array ? new Ctor([3n, -4n]) : new Ctor([1, 2]);
      const out = await roundTrip(input);
      assert.ok(out instanceof Ctor);
      assert.deepStrictEqual(Array.from(out), Array.from(input));
    }
    const view = await roundTrip(new DataView(new Uint8Array([9, 8, 7]).buffer, 1, 2));
    assert.strictEqual(view.getUint8(0), 8);
    const sub = await roundTrip(new Uint8Array([1, 2, 3, 4]).subarray(1, 3));
    assert.deepStrictEqual(Array.from(sub), [2, 3]);
  });
  await test('blob and file', async () => {
    const blob = await roundTrip(new Blob(['hello'], { type: 'text/plain' }));
    assert.strictEqual(blob.type, 'text/plain');
    assert.strictEqual(await blob.text(), 'hello');
    const file = await roundTrip(new File(['x'], 'a.txt', { type: 'text/plain', lastModified: 123 }));
    assert.strictEqual(file.name, 'a.txt');
    assert.strictEqual(file.lastModified, 123);
  });
  await test('cycles and shared refs', async () => {
    const a = { name: 'a' };
    a.self = a;
    const shared = { n: 1 };
    const out = await roundTrip({ a, first: shared, second: shared });
    assert.strictEqual(out.a.self, out.a);
    assert.strictEqual(out.first, out.second);
  });
  await test('tag collision and proto keys', async () => {
    const input = JSON.parse('{"$t":"date","v":5,"__proto__":{"polluted":true},"constructor":1}');
    const out = await roundTrip(input);
    assert.strictEqual(out.$t, 'date');
    assert.strictEqual({}.polluted, undefined);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(out, '__proto__'), true);
    assert.strictEqual(out.constructor, 1);
  });
  await test('sparse array and extra props', async () => {
    const input = [1, , 3];
    input.note = 'kept';
    const out = await roundTrip(input);
    assert.strictEqual(1 in out, false);
    assert.strictEqual(out.note, 'kept');
  });
  await test('deep nesting refuses by name', async () => {
    let deep = { end: true };
    for (let i = 0; i < 600; i++) deep = { next: deep };
    await assert.rejects(() => S.encodeValue(deep), /500 levels/);
  });
  await test('unknown tag fails closed', async () => {
    assert.throws(() => S.decodeValue({ $t: 'nope' }), /Unknown encoded type/);
  });

  function fixture() {
    return {
      format: 'originporter', version: 1, id: 'x', name: 'localhost:3000 21:04',
      origin: 'http://localhost:3000', createdAt: '2026-12-16T13:04:00.000Z',
      redacted: false, cookiesIncluded: true,
      stores: {
        cookies: [{ name: 'session_id', value: 'CANARYCOOKIE1234567890', domain: 'localhost', path: '/', secure: false, httpOnly: true, sameSite: 'lax', hostOnly: true, session: true, expirationDate: null }],
        localStorage: { 'notes.user': 'Mara Santos', authToken: 'CANARYTOKEN1234567890', note: 'mail mara@example.test' },
        sessionStorage: { 'notes.tab.filter': 'pinned' },
        indexedDB: [{ name: 'notes-db', version: 1, stores: [{ name: 'notes', keyPath: 'id', autoIncrement: false, indexes: [], records: [
          { key: 'note-001', value: { $t: 'object', id: 1, props: { id: 'note-001', title: 'Port move test', api_key: 'CANARYIDB1234567890' } } },
        ] }] }],
        opfs: [{ path: 'attachments/receipt.png', directory: false, size: 4, data: Buffer.from('CANARYOPFS').toString('base64') }],
        cache: [{ name: 'notes-shell-v1', entries: [{ url: 'http://localhost:3000/x?token=CANARYCACHE123', method: 'GET', status: 200, headers: { authorization: 'Bearer CANARYHEADER' }, size: 4, body: Buffer.from('CANARYBODY').toString('base64') }] }],
        serviceWorkers: [{ scope: 'http://localhost:3000/', scriptURL: 'http://localhost:3000/sw.js', state: 'activated' }],
      },
      skipped: [],
    };
  }

  await test('redacted export has zero canary hits', async () => {
    const redacted = Core.redactSnapshot(fixture());
    const text = JSON.stringify(redacted);
    for (const canary of ['CANARYCOOKIE', 'CANARYTOKEN', 'CANARYIDB', 'CANARYOPFS', 'CANARYCACHE', 'CANARYHEADER', 'CANARYBODY', 'mara@example.test']) {
      assert.ok(!text.includes(canary), 'leaked ' + canary);
      assert.ok(!Buffer.from(text).includes(Buffer.from(canary).toString('base64')), 'leaked base64 ' + canary);
    }
    assert.strictEqual(redacted.redacted, true);
    assert.ok(redacted.redactionReport.length >= 5);
  });
  await test('diff counts and masks secrets', async () => {
    const left = fixture();
    const right = fixture();
    right.stores.localStorage['notes.user'] = 'Mara S.';
    right.stores.localStorage.authToken = 'OTHERSECRET123456789';
    right.stores.localStorage.added = 'yes';
    const diff = Core.diffSnapshots(left, right);
    const ls = diff.stores.find((s) => s.name === 'localStorage');
    assert.strictEqual(ls.added.length, 1);
    assert.strictEqual(ls.changed.length, 2);
    const report = Core.diffReport(left, right, diff);
    assert.ok(!report.includes('CANARYTOKEN'));
    assert.ok(!report.includes('OTHERSECRET'));
    assert.ok(report.includes('masked'));
  });
  await test('identical snapshots diff zero', async () => {
    assert.strictEqual(Core.diffSnapshots(fixture(), fixture()).totalChanges, 0);
  });
  await test('cookie rewrite host change and downgrade', async () => {
    const out = Core.rewriteCookie(
      { name: 'session_id', value: 'v', domain: 'staging.example.com', path: '/app', secure: true, httpOnly: true, sameSite: 'no_restriction', hostOnly: true },
      'http://localhost:5173');
    assert.strictEqual(out.domain, undefined);
    assert.strictEqual(out.path, '/app');
    assert.strictEqual(out.secure, true);
    const plain = Core.rewriteCookie(
      { name: 'a', value: 'v', domain: 'example.com', path: '/', secure: true, sameSite: 'no_restriction', hostOnly: false },
      'http://example.org');
    assert.strictEqual(plain.secure, false);
    assert.strictEqual(plain.sameSite, 'lax');
  });
  await test('hash verify and corrupt import fails closed', async () => {
    const snap = fixture();
    snap.hashes = await Core.hashStores(snap.stores);
    assert.strictEqual((await Core.verifyHashes(snap)).ok, true);
    snap.stores.localStorage['notes.user'] = 'tampered';
    const result = await Core.verifyHashes(snap);
    assert.strictEqual(result.ok, false);
    assert.ok(result.mismatched.includes('localStorage'));
    assert.ok(Core.validateSnapshot({ format: 'originporter', version: 99 }).length > 0);
  });
  await test('file names carry sensitivity', async () => {
    const snap = fixture();
    assert.ok(Core.fileName(snap).includes('full-sensitive'));
    snap.redacted = true;
    assert.ok(Core.fileName(snap).includes('redacted-seed'));
  });
  await test('manifest permissions capped', async () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'));
    assert.deepStrictEqual(manifest.permissions.sort(), ['activeTab', 'scripting', 'storage']);
    assert.strictEqual(manifest.host_permissions, undefined);
    assert.ok(manifest.content_security_policy.extension_pages.includes("connect-src 'none'"));
  });
  await test('audit passes shipped source and fails planted fetch', async () => {
    execFileSync('node', [path.join(__dirname, '..', 'scripts', 'audit.js')], { stdio: 'pipe' });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'originporter-audit-'));
    fs.writeFileSync(path.join(dir, 'bad.js'), 'fetch("https://example.com")');
    assert.throws(() => execFileSync('node', [path.join(__dirname, '..', 'scripts', 'audit.js'), dir], { stdio: 'pipe' }));
  });

  await test('cross-browser build manifests', async () => {
    execFileSync('node', [path.join(__dirname, '..', 'scripts', 'build.js')], { stdio: 'pipe' });
    const chromium = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'dist', 'chromium', 'manifest.json'), 'utf8'));
    const firefox = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'dist', 'firefox', 'manifest.json'), 'utf8'));
    for (const manifest of [chromium, firefox]) {
      assert.strictEqual(manifest.manifest_version, 3);
      assert.deepStrictEqual([...manifest.permissions].sort(), ['activeTab', 'scripting', 'storage']);
      assert.deepStrictEqual(manifest.optional_permissions, ['cookies']);
      assert.strictEqual(manifest.host_permissions, undefined);
      assert.ok(manifest.content_security_policy.extension_pages.includes("connect-src 'none'"));
      assert.strictEqual(manifest.background, undefined);
    }
    assert.strictEqual(chromium.browser_specific_settings, undefined);
    assert.strictEqual(firefox.minimum_chrome_version, undefined);
    assert.strictEqual(firefox.browser_specific_settings.gecko.id, 'originporter@neonkern3l.dev');
    assert.strictEqual(firefox.browser_specific_settings.gecko.strict_min_version, '128.0');
    assert.deepStrictEqual(firefox.browser_specific_settings.gecko.data_collection_permissions, { required: ['none'] });
    assert.strictEqual(chromium.version, firefox.version);
    for (const target of ['chromium', 'firefox']) {
      assert.ok(fs.existsSync(path.join(__dirname, '..', 'dist', target, 'src', 'lib', 'browser-api.js')));
    }
  });
  await test('no inline style or direct chrome refs outside compat layer', async () => {
    for (const file of ['popup.html', 'app.html']) {
      const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', file), 'utf8');
      assert.ok(!html.includes('<style'), file + ' has inline style, CSP blocks it');
    }
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? walk(full) : [full];
    });
    for (const file of walk(path.join(__dirname, '..', 'src'))) {
      if (!file.endsWith('.js') || file.endsWith('browser-api.js')) continue;
      assert.ok(!/\bchrome\./.test(fs.readFileSync(file, 'utf8')), file + ' uses chrome.* directly');
    }
  });
  await test('compat layer callback, promise, and error shapes', async () => {
    const Browser = require('../src/lib/browser-api.js');
    global.chrome = {
      runtime: { id: 'x', lastError: null, getURL: () => 'chrome-extension://x/' },
      tabs: {
        query: (query, callback) => callback([{ id: 1 }]),
        reload: (tabId, callback) => {
          global.chrome.runtime.lastError = { message: 'no tab' };
          callback();
          global.chrome.runtime.lastError = null;
        },
      },
    };
    delete global.browser;
    assert.deepStrictEqual(await Browser.tabsQuery({}), [{ id: 1 }]);
    assert.strictEqual(Browser.isFirefox(), false);
    await assert.rejects(() => Browser.tabsReload(9), /no tab/);
    global.browser = {
      runtime: { id: 'y', getURL: () => 'moz-extension://y/' },
      tabs: { query: async () => [{ id: 2 }] },
    };
    assert.deepStrictEqual(await Browser.tabsQuery({}), [{ id: 2 }]);
    assert.strictEqual(Browser.isFirefox(), true);
    delete global.browser;
    delete global.chrome;
  });

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  if (failed) process.exit(1);
})();
