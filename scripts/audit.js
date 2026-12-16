// Zero-network and XSS audit. Fails on any banned API in shipped source.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const targets = process.argv.slice(2);
// Shipped source only. demo/hyperframes is local video production,
// gitignored and never shipped, so it is not audited here.
const scanRoots = targets.length
  ? targets
  : ['src', 'demo/index.html', 'demo/app.js', 'demo/sw.js', 'manifest.json'];
const BANNED = [
  [/\bfetch\s*\(/, 'fetch'],
  [/XMLHttpRequest/, 'XMLHttpRequest'],
  [/WebSocket/, 'WebSocket'],
  [/EventSource/, 'EventSource'],
  [/sendBeacon/, 'sendBeacon'],
  [/RTCPeerConnection/, 'RTCPeerConnection'],
  [/\beval\s*\(/, 'eval'],
  [/new\s+Function\s*\(/, 'new Function'],
  [/innerHTML/, 'innerHTML'],
  [/outerHTML/, 'outerHTML'],
  [/insertAdjacentHTML/, 'insertAdjacentHTML'],
  [/document\.write/, 'document.write'],
  [/https?:\/\/[^\s"']+\.(js|css|png|jpg|svg|woff2?)/, 'remote asset'],
];

function filesUnder(entry) {
  const full = path.isAbsolute(entry) ? entry : path.join(root, entry);
  if (!fs.existsSync(full)) return [];
  if (fs.statSync(full).isFile()) return [full];
  return fs.readdirSync(full, { withFileTypes: true }).flatMap((item) => {
    const child = path.join(full, item.name);
    return item.isDirectory() ? filesUnder(child) : [child];
  });
}

let failures = 0;
for (const file of scanRoots.flatMap(filesUnder)) {
  if (!/\.(js|html|css|json)$/.test(file)) continue;
  const text = fs.readFileSync(file, 'utf8');
  for (const [pattern, name] of BANNED) {
    if (pattern.test(text)) {
      console.error('AUDIT FAIL ' + name + ' in ' + path.relative(root, file));
      failures++;
    }
  }
}

const allowed = ['activeTab', 'scripting', 'storage'];
for (const rel of ['manifest.json', 'dist/chromium/manifest.json', 'dist/firefox/manifest.json']) {
  const file = path.join(root, rel);
  if (!fs.existsSync(file)) continue;
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const permission of manifest.permissions || []) {
    if (!allowed.includes(permission)) {
      console.error('AUDIT FAIL install permission not allowed in ' + rel + ': ' + permission);
      failures++;
    }
  }
  if (manifest.host_permissions) {
    console.error('AUDIT FAIL host_permissions at install in ' + rel);
    failures++;
  }
  const csp = manifest.content_security_policy.extension_pages;
  if (!csp.includes("connect-src 'none'")) {
    console.error('AUDIT FAIL CSP missing connect-src none in ' + rel);
    failures++;
  }
}
// Inline style elements are blocked by the extension CSP. Layout CSS
// belongs in ui.css; an inline block silently does nothing.
for (const rel of ['src/ui/popup.html', 'src/ui/app.html']) {
  if (fs.readFileSync(path.join(root, rel), 'utf8').includes('<style')) {
    console.error('AUDIT FAIL inline style in ' + rel + ' (CSP blocks it)');
    failures++;
  }
}

if (failures) process.exit(1);
console.log('Audit passed. No network or HTML-injection APIs in shipped source.');
