// Real Firefox E2E via geckodriver temporary add-on install.
// Needs selenium-webdriver, geckodriver, Firefox, and an xpi zipped
// from dist/firefox. Run with MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1.
// Playwright Firefox rejects profile sideloading; geckodriver
// installAddon is the supported temporary-install route.
const fs = require('fs');
const http = require('http');
const path = require('path');
const { Builder, By, until } = require('selenium-webdriver');
const firefox = require('selenium-webdriver/firefox');

const DEMO = path.resolve(path.join(__dirname, '..', '..', 'demo'));
const SHOTS = path.resolve(path.join(__dirname, '..', '..', 'docs', 'browser-test'));
const XPI = process.env.ORIGINPORTER_XPI || path.join(__dirname, 'originporter-firefox.xpi');
const FIREFOX_BIN = process.env.FIREFOX_BIN || 'firefox';
const UUID = '7c2e1a40-9b3d-4f6e-8a51-0a1b2c3d4e5f';
const CANARY = 'CANARY-E2E-SECRET-9f27c1';

let failures = 0;
function check(name, ok, detail) {
  console.log((ok ? 'ok   - ' : 'FAIL - ') + name + (detail ? ' :: ' + detail : ''));
  if (!ok) failures++;
}

function serve(port) {
  const types = { '.html': 'text/html', '.js': 'text/javascript' };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const full = path.join(DEMO, file);
    if (!full.startsWith(DEMO) || !fs.existsSync(full)) { res.writeHead(404); res.end('nope'); return; }
    const headers = { 'Content-Type': types[path.extname(full)] || 'application/octet-stream' };
    if (file === 'index.html') headers['Set-Cookie'] = 'server_session=httpOnly-' + CANARY + '; Path=/; HttpOnly; SameSite=Lax';
    res.writeHead(200, headers);
    res.end(fs.readFileSync(full));
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const servers = [await serve(3000), await serve(5173)];
  const options = new firefox.Options()
    .setBinary(FIREFOX_BIN)
    .addArguments('-headless')
    .setPreference('extensions.webextensions.uuids',
      JSON.stringify({ 'originporter@neonkern3l.dev': UUID }))
    .setPreference('xpinstall.signatures.required', false)
    // Test profile only: auto-approve optional permission prompts,
    // standing in for the user pressing Allow in the doorhanger.
    .setPreference('extensions.webextOptionalPermissionPrompts', false);
  const service = new firefox.ServiceBuilder(process.env.GECKODRIVER || 'geckodriver');
  const driver = await new Builder().forBrowser('firefox')
    .setFirefoxOptions(options).setFirefoxService(service).build();
  try {
    const caps = await driver.getCapabilities();
    console.log('firefox version:', caps.get('browserVersion'));
    const addonId = await driver.installAddon(XPI, true);
    console.log('installed temporary addon:', addonId);

    await driver.get('http://localhost:3000/');
    await driver.findElement(By.id('seed')).click();
    await driver.wait(until.elementTextContains(driver.findElement(By.id('session')), 'Mara Santos'), 10000);
    await driver.executeScript('localStorage.setItem("authToken", arguments[0])', CANARY);
    await driver.sleep(600);
    const demoHandle = await driver.getWindowHandle();

    // WebDriver refuses moz-extension navigation. Open the panel tab
    // from privileged chrome context, as the browser UI would.
    await driver.setContext(firefox.Context.CHROME);
    await driver.executeScript(`
      const win = Services.wm.getMostRecentWindow('navigator:browser');
      win.gBrowser.selectedTab = win.gBrowser.addTab(arguments[0], {
        triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      });
    `, 'moz-extension://' + UUID + '/src/ui/app.html');
    await driver.setContext(firefox.Context.CONTENT);
    const handles = await driver.getAllWindowHandles();
    for (const handle of handles) {
      await driver.switchTo().window(handle);
      if ((await driver.getCurrentUrl()).startsWith('moz-extension://')) break;
    }
    console.log('panel url:', await driver.getCurrentUrl());
    await driver.wait(until.elementLocated(By.id('snapshotList')), 10000);
    const panelHandle = await driver.getWindowHandle();
    check('firefox panel loads', true);

    const apiInfo = await driver.executeAsyncScript(`
      const done = arguments[arguments.length - 1];
      (async () => {
        const out = { isFirefox: window.OriginPorterBrowser.isFirefox() };
        out.containsBefore = await browser.permissions.contains({ permissions: ['cookies'], origins: ['http://localhost/*'] });
        out.tabs = (await browser.tabs.query({})).map((t) => ({ id: t.id, url: t.url || null }));
        done(out);
      })().catch((e) => done({ error: String(e && e.message || e) }));
    `);
    console.log('api info:', JSON.stringify(apiInfo));
    check('compat layer detects Firefox', apiInfo.isFirefox === true);

    // Grant via a real click on a harness button in the panel, so the
    // permission request runs inside a user gesture.
    await driver.executeScript(`
      const b = document.createElement('button');
      b.id = 'harness-grant'; b.textContent = 'grant';
      b.addEventListener('click', async () => {
        window.__grantResult = await browser.permissions.request({
          permissions: ['cookies'], origins: ['http://localhost/*'],
        }).catch((e) => 'error: ' + e.message);
      });
      document.body.append(b);
    `);
    await driver.findElement(By.id('harness-grant')).click();
    await driver.sleep(1500);
    const grantResult = await driver.executeScript('return window.__grantResult');
    console.log('grant result:', grantResult);
    check('cookie/host grant approved', grantResult === true);

    const snapResult = await driver.executeAsyncScript(`
      const done = arguments[arguments.length - 1];
      (async () => {
        const tabs = await browser.tabs.query({});
        const tab = tabs.find((t) => t.url && t.url.startsWith('http://localhost:3000'));
        if (!tab) return done({ error: 'demo tab url not visible', tabs: tabs.map((t) => t.url || null) });
        const snapshot = await window.OriginPorterExt.capture(tab, { requestCookies: true });
        await window.OriginPorterExt.saveSnapshot(snapshot);
        done({
          origin: snapshot.origin, records: snapshot.records, cookiesIncluded: snapshot.cookiesIncluded,
          cookies: snapshot.stores.cookies.map((c) => c.name + (c.httpOnly ? ' (httpOnly)' : '')),
          idb: snapshot.stores.indexedDB.map((d) => d.name + ':' + d.stores.map((s) => s.records.length).join(',')),
          opfs: snapshot.stores.opfs.map((f) => f.path),
          cache: snapshot.stores.cache.map((c) => c.name + ':' + c.entries.length),
          skipped: snapshot.skipped,
        });
      })().catch((e) => done({ error: String(e && e.message || e) }));
    `);
    console.log('snapshot:', JSON.stringify(snapResult, null, 1));
    if (snapResult.error) {
      const probe = await driver.executeAsyncScript(`
        const done = arguments[arguments.length - 1];
        (async () => {
          const tabs = await browser.tabs.query({});
          const tab = tabs.find((t) => t.url && t.url.startsWith('http://localhost:3000'));
          const results = await browser.scripting.executeScript({
            target: { tabId: tab.id },
            func: () => ({ origin: location.origin, href: location.href }),
          });
          done(JSON.stringify(results));
        })().catch((e) => done('error: ' + e.message));
      `);
      console.log('agent origin probe:', probe);
      const probe2 = await driver.executeAsyncScript(`
        const done = arguments[arguments.length - 1];
        (async () => {
          const tabs = await browser.tabs.query({});
          const tab = tabs.find((t) => t.url && t.url.startsWith('http://localhost:3000'));
          await browser.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/lib/serializer.js', 'src/lib/agent.js'] });
          const has = await browser.scripting.executeScript({ target: { tabId: tab.id }, func: () => typeof window.__OriginPorterAgent });
          const snap = await browser.scripting.executeScript({ target: { tabId: tab.id }, func: () => window.__OriginPorterAgent.snapshot() });
          done(JSON.stringify({ has, snapType: typeof (snap[0] && snap[0].result), snapKeys: snap[0] && snap[0].result ? Object.keys(snap[0].result) : null, snapError: snap[0] && snap[0].error || null }).slice(0, 600));
        })().catch((e) => done('error: ' + e.message));
      `);
      console.log('agent snapshot probe:', probe2);
    }
    check('firefox snapshot captured', !snapResult.error, snapResult.error || '');
    if (!snapResult.error) {
      check('firefox cookies incl httpOnly', snapResult.cookiesIncluded && snapResult.cookies.some((c) => c.includes('httpOnly')), snapResult.cookies.join(', '));
      check('firefox IndexedDB 3 records', snapResult.idb.join() === 'notes-db:3', snapResult.idb.join());
      check('firefox OPFS files', snapResult.opfs.includes('attachments/receipt.png'), snapResult.opfs.join(', '));
    }
    await driver.navigate().refresh();
    await driver.wait(until.elementLocated(By.css('.snap-item')), 10000);
    fs.writeFileSync(path.join(SHOTS, 'firefox-panel-detail.png'), await driver.takeScreenshot(), 'base64');

    // Target tab on 5173.
    await driver.switchTo().newWindow('tab');
    await driver.get('http://localhost:5173/');
    await driver.wait(async () => (await driver.findElement(By.id('session')).getText()).length > 0, 10000);
    check('5173 starts signed out', (await driver.findElement(By.id('session')).getText()).includes('Signed out'));
    const targetHandle = await driver.getWindowHandle();

    await driver.switchTo().window(panelHandle);
    await driver.executeAsyncScript(`
      const done = arguments[arguments.length - 1];
      (async () => {
        const tabs = await browser.tabs.query({});
        const tab = tabs.find((t) => t.url && t.url.startsWith('http://localhost:5173'));
        await window.OriginPorterBrowser.storageSessionSet({
          originPorterTarget: { tabId: tab.id, origin: 'http://localhost:5173' },
        });
        done(true);
      })().catch((e) => done(String(e && e.message || e)));
    `);
    await driver.navigate().refresh();
    await driver.wait(until.elementLocated(By.css('.snap-item')), 10000);
    await driver.executeScript(`
      Array.from(document.querySelectorAll('.snap-item'))
        .find((el) => el.textContent.includes('localhost:3000')).click();
    `);
    await driver.findElement(By.xpath("//button[text()='Move']")).click();
    await driver.findElement(By.xpath("//button[text()='Move to localhost:5173']")).click();
    await driver.wait(async () => /Moved and verified|Restore incomplete/
      .test(await driver.findElement(By.css('#detail h2')).getText()), 30000);
    const reportTitle = await driver.findElement(By.css('#detail h2')).getText();
    const reportText = await driver.findElement(By.id('detail')).getText();
    check('firefox move verified', reportTitle.trim() === 'Moved and verified',
      reportTitle + ' :: ' + reportText.replace(/\s+/g, ' ').slice(0, 300));
    fs.writeFileSync(path.join(SHOTS, 'firefox-panel-move-report.png'), await driver.takeScreenshot(), 'base64');

    await driver.switchTo().window(targetHandle);
    await driver.navigate().refresh();
    await driver.wait(until.elementTextContains(driver.findElement(By.id('session')), 'Mara Santos'), 10000)
      .catch(() => null);
    check('5173 signed in after move', (await driver.findElement(By.id('session')).getText()).includes('Mara Santos'));
    check('5173 notes moved', (await driver.findElement(By.id('notes')).getText()).includes('Port move test'));
    const cookies = await driver.manage().getCookies();
    check('5173 cookies incl httpOnly', cookies.some((c) => c.name === 'server_session' && c.httpOnly),
      cookies.map((c) => c.name).join(','));

    // Redacted export: capture download via panel evaluate of redact path
    // plus UI export screen screenshot. Download dir handling in
    // geckodriver is profile-bound, so verify the exact bytes the UI
    // would download through Core.redactSnapshot on the stored snapshot.
    await driver.switchTo().window(panelHandle);
    await driver.findElement(By.xpath("//button[text()='Back']")).click();
    await driver.executeScript(`
      Array.from(document.querySelectorAll('.snap-item'))
        .find((el) => el.textContent.includes('localhost:3000')).click();
    `);
    await driver.findElement(By.xpath("//button[text()='Export']")).click();
    await driver.wait(async () => (await driver.findElement(By.id('detail')).getText()).includes('values will be masked'), 10000);
    fs.writeFileSync(path.join(SHOTS, 'firefox-panel-export.png'), await driver.takeScreenshot(), 'base64');
    const exported = await driver.executeAsyncScript(`
      const done = arguments[arguments.length - 1];
      (async () => {
        const snaps = await window.OriginPorterExt.listSnapshots();
        const snap = snaps.find((s) => s.origin === 'http://localhost:3000');
        done(JSON.stringify(window.OriginPorterCore.redactSnapshot(snap)));
      })().catch((e) => done('error: ' + e.message));
    `);
    check('firefox redacted export zero canary',
      !exported.includes(CANARY) && !exported.includes('demo-session-value'));
    fs.writeFileSync(path.join(SHOTS, 'firefox-redacted-seed.originporter'), exported);
  } finally {
    await driver.quit().catch(() => null);
    servers.forEach((s) => s.close());
  }
  console.log(failures ? '\n' + failures + ' FIREFOX E2E FAILURES' : '\nALL FIREFOX E2E CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch((error) => {
  console.error('FIREFOX E2E CRASH:', error && error.stack || error);
  process.exit(2);
});
