# Contributing

Origin Porter is small on purpose. Zero dependencies, no build step for
the shipped code, readable source. Contributions that keep it that way
merge fast.

## Before you open a pull request

```sh
node test/run.js
node scripts/audit.js
node scripts/build.js
```

All three must pass. The audit is a hard gate: shipped source must not
gain a network API (`fetch`, XHR, WebSocket, beacon) or an
HTML-injection API (`innerHTML` and friends). Zero network calls is
the product claim, and the audit plus the manifest CSP are how it
stays true.

## Rules that will not bend

- No network calls. No analytics, no telemetry, no remote code, no
  cloud sync, no accounts. Not behind a flag either.
- No new install permissions without a written case. Cookie access
  stays a per-origin runtime grant.
- No silent data loss. Anything skipped, capped, or partially
  restored is named in the receipt or report, with the reason.
- Snapshot values are untrusted input. Render as text only. Import
  verifies hashes before writing anything.
- Never attach a full snapshot to an issue or pull request. It
  contains live session material. Use a redacted seed, and read its
  preview first. The `.gitignore` blocks `*.originporter` as a
  safety net.

## Style

Plain JavaScript, no framework, minimal comments. Comment the why
when it is not obvious, especially platform quirks. Browser
differences found the hard way are recorded in docs/BROWSERS.md;
add yours there instead of leaving the next person to rediscover it.

Click budgets are part of the design: Snapshot 1, Move 3, Diff 2,
Export 2, Restore 2, Undo 1. A change that adds typing or extra
clicks to the main path needs a strong reason.

## Testing a change in a real browser

Unit tests cover the serializer, redaction, diff, cookie rewrite, and
hash verification. Browser behavior needs a browser:

- `test/e2e/e2e-chromium.js` drives the real popup and panel in
  Chromium against the demo app on ports 3000 and 5173. Needs
  playwright-core and a Chromium build.
- `test/e2e/e2e-firefox-selenium.js` does the same in Firefox via
  geckodriver. Needs selenium-webdriver, geckodriver, and Firefox.

Both serve `demo/` and drive the `dist/` builds, not the source tree,
so run `node scripts/build.js` first.

## Reporting bugs

Say the browser and version, the origin shape (localhost port, staging
host, do not paste tokens), which store misbehaved, and what the
receipt or report said. A redacted seed that reproduces it is worth
more than a long description.
