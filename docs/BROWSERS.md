# Browser support

One source tree, two packages. `node scripts/build.js` writes
`dist/chromium` and `dist/firefox`. The code is identical; only the
manifest differs. `src/lib/browser-api.js` is the compatibility layer:
promise-based wrappers over `browser.*` (Firefox) and `chrome.*`
(Chromium), callback `lastError` handling, and a `storage.session`
fallback to `storage.local` where session storage is missing.

## Tested in a real browser

| Browser | Version tested | Result |
|---|---|---|
| Chromium (Chrome for Testing via Playwright) | 160.0.8195.19 | Full flow passed: real popup snapshot on localhost:3000, move to localhost:5173, read-back verification, diff, redacted export canary, zero external requests. Screenshots in `docs/browser-test/chromium-*.png`. |
| Firefox (Playwright build, geckodriver temporary add-on) | 162.0 | Full flow passed: panel snapshot, move to localhost:5173, read-back verification, redacted export canary. Screenshots in `docs/browser-test/firefox-*.png`. |

Test harnesses: `test/e2e/e2e-chromium.js`,
`test/e2e/e2e-firefox-selenium.js`. Both serve `demo/` on ports 3000
and 5173 and drive the shipped `dist/` builds, not the source tree.

## Code-compatible, not separately tested

Chrome, Edge, Brave, Arc, and Opera all load the `dist/chromium` MV3
build unchanged. They share Chromium's extension platform, and the
build uses no vendor-specific APIs. They were not individually run;
treat them as compatible by platform, verified only on Chromium.

Firefox floor is 128, set by `optional_host_permissions` (128) over
MV3 (109), `scripting` (102), and `storage.session` (115). The Firefox
manifest carries `browser_specific_settings.gecko` with the add-on id
and `data_collection_permissions: { required: ["none"] }`, which AMO
requires for new submissions. Nothing is transmitted anywhere, so
"none" is the honest declaration; cookie and storage handling is
local-only.

## Safari: not supported, not claimed

Safari Web Extensions could host this code with work, but it is not
built or tested, and this file will not pretend otherwise. Known gaps
from platform documentation:

- `scripting.executeScript` returns raw result arrays instead of
  `InjectionResult` objects. The compat layer already normalizes
  both shapes.
- `storage.session` needs Safari 16.4+. The fallback to
  `storage.local` covers older versions.
- Cookies API has no `partitionKey` or `firstPartyDomain`;
  partitioned and embedded cookies are unreachable.
- Optional host permissions are per-website Ask/Allow/Deny grants
  that can expire, so source and destination origins mean two
  prompts.
- OPFS `createWritable` is recent (Safari 26); older Safari OPFS is
  read-mostly from a page context, so OPFS restore would fail there.
- Distribution means a signed containing app: Apple Developer
  Program, Xcode or App Store Connect packaging
  (`safari-web-extension-packager`), App Review per release. There
  is no load-unpacked equivalent for end users.

A Safari build is a distribution project, not a code port. It starts
only with a Mac, a developer account, and a real Safari test pass.

## Platform differences the code already handles

Found by the real-browser tests, kept here so they are not
rediscovered:

- Cookie host grants must not carry a port. A grant for
  `http://localhost:3000/*` satisfies `permissions.contains` but the
  cookies API returns nothing. Grants are per host, all ports,
  because cookies ignore ports.
- Firefox resolves injected script files relative to the calling
  page; Chromium resolves from the extension root. Injected paths
  are root-absolute (`/src/lib/agent.js`) so both mean the same file.
- Firefox content-script sandbox: `window` expandos are not shared
  between injections, async-iterator protocol does not cross the
  wrapper, and wrapping page `ArrayBuffer`s in sandbox typed arrays
  throws. The agent registers on `globalThis`, walks OPFS with a
  manual `next()` loop, reads binary through `FileReader` data URLs,
  and writes `Blob`s instead of raw bytes.
- Extension CSP `style-src 'self'` blocks inline `<style>` elements
  in both browsers. All layout CSS lives in `src/ui/ui.css`.
- Permission prompts must stay inside the user gesture. Cookie
  access is requested first in snapshot and restore, before any page
  capture or write, and an already-held grant is accepted even if a
  prompt-less request fails.
- Partitioned cookies: Firefox enumeration passes
  `firstPartyDomain: null` and `partitionKey: {}` so isolated
  cookies are visible. On write, source partition keys are stripped;
  a moved cookie lands unpartitioned on the target. Chromium
  partitioned third-party cookies do not round-trip.
