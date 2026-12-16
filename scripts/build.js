// Build per-browser packages from one source tree.
// dist/chromium: Chrome, Edge, Brave, Arc, Opera. Same MV3 build.
// dist/firefox: Firefox MV3 variant. Same code, manifest adjusted:
// gecko id, minimum version, no Chromium-only keys.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
const SHIP = ['manifest.json', 'src', 'icons', 'LICENSE', 'README.md', 'SECURITY.md'];

function copyTree(from, to) {
  const stat = fs.statSync(from);
  if (stat.isDirectory()) {
    fs.mkdirSync(to, { recursive: true });
    for (const entry of fs.readdirSync(from)) copyTree(path.join(from, entry), path.join(to, entry));
  } else {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
}

function build(target, manifest) {
  const out = path.join(dist, target);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  for (const entry of SHIP) {
    if (entry === 'manifest.json') continue;
    copyTree(path.join(root, entry), path.join(out, entry));
  }
  fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return out;
}

const base = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

const chromium = build('chromium', base);

const firefoxManifest = JSON.parse(JSON.stringify(base));
delete firefoxManifest.minimum_chrome_version;
firefoxManifest.browser_specific_settings = {
  gecko: {
    id: 'originporter@neonkern3l.dev',
    strict_min_version: '128.0',
    data_collection_permissions: { required: ['none'] },
  },
};
const firefox = build('firefox', firefoxManifest);

console.log('Built ' + path.relative(root, chromium) + ' (Chrome, Edge, Brave, Arc, Opera)');
console.log('Built ' + path.relative(root, firefox) + ' (Firefox 128+)');
