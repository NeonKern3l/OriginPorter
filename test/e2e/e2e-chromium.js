// Real Chromium E2E for OriginPorter. Needs playwright-core and a
// Chromium build: npm i playwright-core && npx playwright install chromium
// Loads the unpacked dist/chromium
// build, serves demo/ on 3000 and 5173, drives the real popup and panel.
const fs = require('fs');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { chromium } = require('playwright-core');

const EXT = path.resolve(process.env.EXT_DIR || path.join(__dirname, '..', '..', 'dist', 'chromium'));
const DEMO = path.resolve(path.join(__dirname, '..', '..', 'demo'));
const SHOTS = path.resolve(path.join(__dirname, '..', '..', 'docs', 'browser-test'));
const PROFILE = path.join(require('os').tmpdir(), 'originporter-profile-chromium');
const CANARY = 'CANARY-E2E-SECRET-9f27c1';

let failures = 0;
function check(name, ok, detail) {
  console.log((ok ? 'ok   - ' : 'FAIL - ') + name + (detail ? ' :: ' + detail : ''));
  if (!ok) failures++;
}

function extensionId(extPath) {
  const hash = crypto.createHash('sha256').update(extPath).digest('hex').slice(0, 32);
  return hash.split('').map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

function serve(port) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const full = path.join(DEMO, file);
    if (!full.startsWith(DEMO) || !fs.existsSync(full)) { res.writeHead(404); res.end('nope'); return; }
    const headers = { 'Content-Type': types[path.extname(full)] || 'application/octet-stream' };
    if (file === 'index.html') {
      headers['Set-Cookie'] = 'server_session=httpOnly-' + CANARY + '; Path=/; HttpOnly; SameSite=Lax';
    }
    res.writeHead(200, headers);
    res.end(fs.readFileSync(full));
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

async function launch() {
  return chromium.launchPersistentContext(PROFILE, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1280, height: 860 },
    args: [
      '--disable-extensions-except=' + EXT,
      '--load-extension=' + EXT,
      '--no-first-run',
      '--remote-debugging-port=9333',
    ],
  });
}

function grantPermissions(id) {
  const prefPath = path.join(PROFILE, 'Default', 'Preferences');
  const prefs = JSON.parse(fs.readFileSync(prefPath, 'utf8'));
  const settings = prefs.extensions.settings[id];
  if (!settings) throw new Error('extension settings not found for ' + id);
  const hosts = ['http://localhost/*'];
  for (const key of ['active_permissions', 'granted_permissions']) {
    settings[key] = settings[key] || {};
    settings[key].api = Array.from(new Set([...(settings[key].api || []), 'cookies']));
    settings[key].explicit_host = Array.from(new Set([...(settings[key].explicit_host || []), ...hosts]));
    settings[key].scriptable_host = Array.from(new Set([...(settings[key].scriptable_host || []), ...hosts]));
  }
  fs.writeFileSync(prefPath, JSON.stringify(prefs));
}

// Playwright does not surface the action popup as a Page. Drive the
// real popup target over CDP instead: evaluate, click, screenshot.
// Playwright does not surface the action popup as a Page. Drive the
// real popup target over its own CDP websocket: evaluate, click,
// screenshot. The debugging port is a harness detail, not product.
async function openPopup(context, panelPage, demoPage) {
  await demoPage.bringToFront();
  await panelPage.evaluate(() => chrome.action.openPopup());
  let target = null;
  for (let i = 0; i < 50 && !target; i++) {
    const list = await (await fetch('http://127.0.0.1:9333/json/list')).json();
    target = list.find((t) => t.url.endsWith('/src/ui/popup.html'));
    if (!target) await new Promise((r) => setTimeout(r, 200));
  }
  if (!target) throw new Error('popup target never appeared');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let nextId = 1;
  const pending = new Map();
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  };
  const send = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
  await send('Runtime.enable');
  await send('Page.enable');
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true,
    });
    if (exceptionDetails) throw new Error('popup evaluate failed: ' + JSON.stringify(exceptionDetails).slice(0, 300));
    return result.value;
  };
  const waitFor = async (expression, timeout) => {
    const deadline = Date.now() + (timeout || 20000);
    while (Date.now() < deadline) {
      if (await evaluate(expression)) return;
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error('popup waitFor timed out: ' + expression);
  };
  await waitFor("document.getElementById('origin') && document.getElementById('origin').textContent !== 'Reading tab'", 10000);
  return {
    evaluate,
    waitFor,
    text: (selector) => evaluate('document.querySelector(' + JSON.stringify(selector) + ').textContent'),
    click: (selector) => evaluate('document.querySelector(' + JSON.stringify(selector) + ').click(), true'),
    screenshot: async (file) => {
      // Headless popup windows start tiny. Resize the popup window
      // to the popup's real CSS size before capturing.
      try {
        const version = await (await fetch('http://127.0.0.1:9333/json/version')).json();
        const browserWs = new WebSocket(version.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => { browserWs.onopen = resolve; browserWs.onerror = reject; });
        const browserSend = (method, params) => new Promise((resolve) => {
          const id = Math.floor(Math.random() * 1e9);
          const handler = (event) => {
            const msg = JSON.parse(event.data);
            if (msg.id === id) { browserWs.removeEventListener('message', handler); resolve(msg.result); }
          };
          browserWs.addEventListener('message', handler);
          browserWs.send(JSON.stringify({ id, method, params }));
        });
        const { windowId } = await browserSend('Browser.getWindowForTarget', { targetId: target.id });
        await browserSend('Browser.setWindowBounds', { windowId, bounds: { width: 380, height: 620 } });
        browserWs.close();
        await new Promise((r) => setTimeout(r, 400));
      } catch { /* capture at native size */ }
      const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
    },
    close: () => ws.close(),
  };
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.rmSync(PROFILE, { recursive: true, force: true });
  const servers = [await serve(3000), await serve(5173)];
  const id = extensionId(EXT);
  console.log('extension id (from path):', id);

  // Phase 1: first launch registers the extension in the profile.
  let context = await launch();
  let page = context.pages()[0] || await context.newPage();
  await page.goto('http://localhost:3000/');
  const version = page.context().browser().version();
  console.log('chromium version:', version);
  await context.close();

  // Simulate the user granting the per-origin cookie/host permission.
  grantPermissions(id);

  // Phase 2: real run.
  context = await launch();
  const externalRequests = [];
  context.on('request', (req) => {
    const url = req.url();
    if (!/^(http:\/\/localhost:|chrome-extension:|data:|blob:|about:|chrome:)/.test(url)) externalRequests.push(url);
  });
  page = context.pages()[0] || await context.newPage();
  await page.goto('http://localhost:3000/');
  await page.click('#seed');
  await page.waitForFunction(() => document.getElementById('session').textContent.includes('Mara Santos'));
  await page.evaluate((canary) => {
    localStorage.setItem('authToken', canary);
  }, CANARY);
  // Let the service worker register so facts capture is real.
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true)).catch(() => null);
  await page.waitForTimeout(600);
  check('demo seeded on 3000', true);

  const panel = await context.newPage();
  await panel.goto('chrome-extension://' + id + '/src/ui/app.html');
  await panel.waitForSelector('#snapshotList');
  const granted = await panel.evaluate(() => chrome.permissions.contains({
    permissions: ['cookies'], origins: ['http://localhost/*'],
  }));
  check('cookie/host grant active for 3000', granted === true);

  // Snapshot through the real popup.
  let popup = await openPopup(context, panel, page);
  const popupOrigin = await popup.text('#origin');
  check('popup sees active tab origin', popupOrigin.trim() === 'localhost:3000', popupOrigin);
  console.log('popup inner size:', await popup.evaluate('window.innerWidth + "x" + window.innerHeight'));
  await popup.screenshot(path.join(SHOTS, 'chromium-popup.png'));
  await popup.click('#snapshot');
  await popup.waitFor("/Saved\\.|error|Cannot|not/i.test(document.getElementById('status').textContent)");
  const snapStatus = await popup.text('#status');
  check('popup snapshot saved', snapStatus.startsWith('Saved.'), snapStatus);
  await popup.screenshot(path.join(SHOTS, 'chromium-popup-saved.png'));

  // Inspect the stored snapshot from the panel (library truth).
  await panel.bringToFront();
  await panel.reload();
  await panel.waitForFunction(() => document.querySelectorAll('.snap-item').length >= 1);
  const snapInfo = await panel.evaluate(async () => {
    const snaps = await window.OriginPorterExt.listSnapshots();
    const s = snaps[0];
    return {
      origin: s.origin, records: s.records, cookiesIncluded: s.cookiesIncluded,
      cookies: s.stores.cookies.map((c) => c.name + (c.httpOnly ? ' (httpOnly)' : '')),
      ls: Object.keys(s.stores.localStorage),
      idb: s.stores.indexedDB.map((d) => d.name + ':' + d.stores.map((st) => st.records.length).join(',')),
      opfs: s.stores.opfs.map((f) => f.path),
      cache: s.stores.cache.map((c) => c.name + ':' + c.entries.length),
      sw: s.stores.serviceWorkers.length,
      skipped: s.skipped,
    };
  });
  console.log('snapshot:', JSON.stringify(snapInfo, null, 1));
  check('snapshot cookies included', snapInfo.cookiesIncluded && snapInfo.cookies.length >= 4, snapInfo.cookies.join(', '));
  check('httpOnly cookie captured', snapInfo.cookies.some((c) => c.includes('httpOnly')));
  check('snapshot IndexedDB 3 records', snapInfo.idb.join() === 'notes-db:3', snapInfo.idb.join());
  check('snapshot OPFS files', snapInfo.opfs.includes('attachments/receipt.png') && snapInfo.opfs.includes('exports/notes-backup.json'), snapInfo.opfs.join(', '));
  check('snapshot cache entry', snapInfo.cache.includes('notes-shell-v1:1'), snapInfo.cache.join());
  await panel.screenshot({ path: path.join(SHOTS, 'chromium-panel-detail.png') });

  // Empty target on 5173, move through popup -> panel -> Move.
  const target = await context.newPage();
  await target.goto('http://localhost:5173/');
  await target.waitForFunction(() => document.getElementById('session').textContent.length > 0);
  const beforeText = await target.textContent('#session');
  check('5173 starts signed out', beforeText.includes('Signed out'), beforeText);
  popup = await openPopup(context, panel, target);
  const panelPromise = context.waitForEvent('page', { timeout: 10000 });
  await popup.click('#openPanel');
  const movePanel = await panelPromise;
  await movePanel.waitForLoadState('domcontentloaded');
  await movePanel.waitForFunction(() => document.querySelectorAll('.snap-item').length >= 1);
  await movePanel.click('.snap-item');
  await movePanel.getByRole('button', { name: 'Move', exact: true }).click();
  await movePanel.getByRole('button', { name: 'Move to localhost:5173' }).click();
  await movePanel.waitForFunction(() => /Moved and verified|Restore incomplete/.test(document.querySelector('#detail h2').textContent), null, { timeout: 30000 });
  const reportTitle = await movePanel.textContent('#detail h2');
  const reportText = await movePanel.textContent('#detail');
  check('move report verified', reportTitle.trim() === 'Moved and verified', reportTitle + ' :: ' + reportText.replace(/\s+/g, ' ').slice(0, 300));
  await movePanel.screenshot({ path: path.join(SHOTS, 'chromium-panel-move-report.png') });

  await target.reload();
  await target.waitForFunction(() => document.getElementById('session').textContent.includes('Mara Santos'), null, { timeout: 10000 })
    .catch(() => null);
  const afterSession = await target.textContent('#session');
  const afterNotes = await target.textContent('#notes');
  check('5173 signed in after move+reload', afterSession.includes('Mara Santos'), afterSession);
  check('5173 notes moved', afterNotes.includes('Port move test') && afterNotes.includes('Diff target'), afterNotes.replace(/\s+/g, ' ').slice(0, 160));
  const targetState = await target.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const attachments = await root.getDirectoryHandle('attachments');
    const receipt = await (await attachments.getFileHandle('receipt.png')).getFile();
    const cache = await caches.open('notes-shell-v1');
    const hit = await cache.match('/demo-cached.txt');
    return {
      opfsReceiptBytes: receipt.size,
      cacheBody: hit ? await hit.text() : null,
      authToken: localStorage.getItem('authToken'),
      cookieVisible: document.cookie,
    };
  });
  check('5173 OPFS receipt moved', targetState.opfsReceiptBytes > 0, String(targetState.opfsReceiptBytes));
  check('5173 cache body moved', targetState.cacheBody === 'cached note export', String(targetState.cacheBody));
  check('5173 localStorage canary moved (full state)', targetState.authToken === CANARY);
  const cookies5173 = await context.cookies('http://localhost:5173/');
  check('5173 cookies present incl httpOnly', cookies5173.some((c) => c.name === 'session_id')
    && cookies5173.some((c) => c.name === 'server_session' && c.httpOnly),
    cookies5173.map((c) => c.name).join(','));
  await target.screenshot({ path: path.join(SHOTS, 'chromium-target-after-move.png') });

  // Diff on 3000: change one value, add one key.
  await page.bringToFront();
  await page.evaluate(() => {
    localStorage.setItem('notes.user', 'Mara S.');
    localStorage.setItem('notes.new', 'added after snapshot');
  });
  popup = await openPopup(context, panel, page);
  const diffPanelPromise = context.waitForEvent('page', { timeout: 10000 });
  await popup.click('#openPanel');
  const diffPanel = await diffPanelPromise;
  await diffPanel.waitForLoadState('domcontentloaded');
  await diffPanel.waitForFunction(() => document.querySelectorAll('.snap-item').length >= 1);
  // Pick the 3000 snapshot (first matching item).
  await diffPanel.evaluate(() => {
    const items = Array.from(document.querySelectorAll('.snap-item'));
    const item = items.find((el) => el.textContent.includes('localhost:3000'));
    item.click();
  });
  await diffPanel.getByRole('button', { name: 'Diff', exact: true }).click();
  await diffPanel.waitForFunction(() => /snapshot against live|No differences/.test(document.querySelector('#detail h2')?.textContent || '')
    || document.querySelector('#detail').textContent.includes('No differences'), null, { timeout: 20000 });
  const diffText = await diffPanel.textContent('#detail');
  check('diff names changed + added keys', diffText.includes('notes.user') && diffText.includes('notes.new'),
    diffText.replace(/\s+/g, ' ').slice(0, 300));
  check('diff masks canary', !diffText.includes(CANARY));
  await diffPanel.screenshot({ path: path.join(SHOTS, 'chromium-panel-diff.png') });

  // Redacted export download + canary.
  await diffPanel.getByRole('button', { name: 'Back' }).click();
  await diffPanel.getByRole('button', { name: 'Export', exact: true }).click();
  await diffPanel.waitForFunction(() => document.querySelector('#detail').textContent.includes('values will be masked'));
  await diffPanel.screenshot({ path: path.join(SHOTS, 'chromium-panel-export.png') });
  const downloadPromise = diffPanel.waitForEvent('download', { timeout: 15000 });
  await diffPanel.getByRole('button', { name: 'Export redacted seed' }).click();
  const download = await downloadPromise;
  const downloadPath = path.join(SHOTS, 'redacted-seed.originporter');
  await download.saveAs(downloadPath);
  const exported = fs.readFileSync(downloadPath, 'utf8');
  check('redacted export has zero canary', !exported.includes(CANARY) && !exported.includes('demo-session-value'));
  check('redacted export marked redacted', JSON.parse(exported).redacted === true);

  check('zero external network requests', externalRequests.length === 0, externalRequests.join(', '));

  await context.close();
  servers.forEach((s) => s.close());
  console.log(failures ? '\n' + failures + ' E2E FAILURES' : '\nALL E2E CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch((error) => {
  console.error('E2E CRASH:', error && error.stack || error);
  process.exit(2);
});
