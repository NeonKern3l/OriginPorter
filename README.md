# OriginPorter

[![CI](https://github.com/NeonKern3l/OriginPorter/actions/workflows/ci.yml/badge.svg)](https://github.com/NeonKern3l/OriginPorter/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Snapshot, diff, and restore everything an origin owns.

Your dev server changed ports and the app forgot you. Signed out, empty
database, attachments gone, because localhost:5173 is a different origin
from localhost:3000 and every store is keyed by origin. OriginPorter
moves the whole origin state across in three clicks, then reads it back
and proves it landed.

Origin Porter is a browser extension for developers who work with real
browser state: local-first and PWA apps, QA reproduction, support cases
where the bug lives in storage. It captures cookies, localStorage,
sessionStorage, IndexedDB, Cache Storage, OPFS, and service worker facts
for one origin, into one local file. It diffs two snapshots at record
level. It moves state across origins, for example localhost:3000 to
localhost:5173, or staging to local. It exports a redacted seed for bug
reports.

No account. No server. No network calls. Snapshots stay on your machine
until you export a file yourself.

![Move report: state moved from localhost:3000 to localhost:5173 and verified per store](docs/browser-test/chromium-panel-move-report.png)

Demo video (30 seconds): [`demo/originporter-demo.mp4`](demo/originporter-demo.mp4),
also attached to the
[latest release](https://github.com/NeonKern3l/OriginPorter/releases/latest)
as `originporter-demo.mp4`.

## The short version

1. Open your app on localhost:3000. Signed in, data present.
2. Open Origin Porter, press Snapshot this origin. One click. The receipt
   lists records, size, and anything skipped, with the reason.
3. Open the same app on localhost:5173. New port, new origin, empty app.
   Open Origin Porter there and press Open panel. That tab is the target.
4. Press Move, then Move to localhost:5173. Rewrite rules are shown before
   anything is written. A safety snapshot of the target runs first.
5. Reload. The report shows what matched, verified by reading state back.
6. Edit one record in the app, press Diff. One changed record, named.
   Secret values stay masked.

That is the whole product. The rest of this file is detail and limits.

## Install

Unpacked, for development or audit:

```sh
node scripts/build.js
```

1. Clone this repository and run the build. It writes `dist/chromium`
   and `dist/firefox` from the same source.
2. Chromium browsers (Chrome, Edge, Brave, Arc, Opera): open the
   extensions page, turn on Developer mode, press Load unpacked,
   select `dist/chromium`.
3. Firefox 128+: open about:debugging, This Firefox, Load Temporary
   Add-on, select `dist/firefox/manifest.json`. Temporary add-ons
   unload when Firefox closes; a signed AMO build is the permanent
   route.
4. Pin Origin Porter. Open a site tab, press the toolbar button.

Chromium 160 and Firefox 162 were run end to end against the demo
app: snapshot, move across ports, diff, redacted export. Other
Chromium browsers load the same build by platform. Safari is not
supported and not claimed. Detail and honest limits in
docs/BROWSERS.md.

## What it captures, and what it does not

One origin per snapshot. You open a tab on the origin, the tool reads that
origin's storage from that tab. There is no background access and no
silent cross-origin reading. Moving state means a tab on each side.

| Store | Captured | Restored | Limits |
|---|---|---|---|
| Cookies | Yes, including HttpOnly, with domain, path, expiry, Secure, SameSite, host-only | Yes, with rewrite rules on host change, verified by read-back | Needs a per-origin grant you approve. Partitioned third-party cookies do not round-trip. Rejected cookies are named in the report |
| localStorage | Yes, every key | Yes | None known |
| sessionStorage | Yes, current tab only | Yes, into the target tab | Per tab by platform design |
| IndexedDB | Yes, schema, indexes, every record. Date, BigInt, Map, Set, Blob, File, typed arrays, cycles preserved | Yes, verified | A database held open by the app is skipped or reported, named. Replace deletes the live database first |
| Cache Storage | Cache names, request URLs, status, headers, body bytes where readable | Yes, where a body was captured | Opaque responses are inventoried, body not copied, and the receipt says so |
| OPFS | Yes, full file tree including empty directories | Yes | A locked file is reported per file. Close the app tab and retry |
| Service worker | Facts only: scope, script URL, state | Not restored. Unregister runs before restore | A registration belongs to its origin and cannot be copied |

Not captured, ever: in-memory JavaScript state, open connections,
passwords, passkeys, autofill, history, other origins including
third-party iframes.

One more limit, stated plainly: moving state does not promise the server
accepts it. A session cookie can be bound to origin, IP, or fingerprint.
Origin Porter moves and verifies the state. Whether you are still signed
in after reload is the server's decision, and the report does not claim
otherwise.

## Flows and click counts

Defaults do the work. There is no settings page and no typing in the
main path. Click budgets are design limits, not aspirations:

| Flow | Clicks | Notes |
|---|---|---|
| Snapshot | 1 | From the popup. Name is origin plus time, automatic |
| Move | 3 | Pick snapshot, Move, confirm. Target is the tab you opened the panel from, no tab picker |
| Diff | 2 | Snapshot against live origin by default. Summary counts first, then record detail. Report copies redacted |
| Export | 2 | Redacted seed by default. The preview is the export screen, every masked item listed first |
| Restore | 2 | Replace by default, merge one radio away. Safety snapshot first |
| Undo | 1 | Restores the safety snapshot |
| Import | drop | Drop the file on the panel. Hashes verified before anything else, corrupt files fail closed naming the store |

Restore and move end with a verification pass. Matched, mismatched, and
skipped are listed with reasons. An incomplete restore says so at the top
of the report.

## Export kinds

Redacted seed, the default. Cookie values are replaced. Keys matching
token, secret, password, authorization, session, auth, credential, and
api key patterns are masked in every store. OPFS and cache bodies are
replaced. Placeholders keep type and rough length so the seed boots the
app into the same shape. The file is marked redacted inside the format.

Redaction reduces leak risk. It does not eliminate it. Read the preview
before you share a seed.

Full snapshot. Everything, including live session cookies. The file name
says full-sensitive. Treat it like a password file. Do not attach it to
bug reports or commit it to git.

## File format

One JSON file per snapshot, extension .originporter. Inspectable with
tools you already have. Stores are plain JSON with an explicit type
encoding for values JSON cannot hold, documented in docs/FORMAT.md.
SHA-256 hashes per store are verified on import before anything is
written. A tampered file fails closed and names the store.

## Security

The claim is zero network calls. Here is how to check it, in minutes:

1. Open DevTools on the panel, watch the network tab while you snapshot,
   diff, move, and export. Count the requests. It is zero.
2. Read manifest.json. Install permissions are activeTab, scripting, and
   storage. Cookies need a per-origin host grant requested at runtime,
   one origin at a time. No all-sites host permission at install. Grants
   are listed in the panel with a remove button each.
3. Run the audit: `node scripts/audit.js`. It fails if shipped source
   gains a network or HTML-injection API. The test suite plants a
   violation and asserts the audit catches it.
4. Content Security Policy blocks network connections from extension
   pages, so the browser refuses the call even if code tried.

No analytics, no telemetry, no crash reporting, no remote code, no
update checks beyond the browser store mechanism. Zero dependencies.
The shipped code is the readable source in this repository.

Threat model, short version. This tool can read session material for
origins you pick. That is the feature, and it is also the risk. Snapshot
files are sensitive; a full snapshot is a password file. The local
library is only as safe as your device account, and deleting the
extension deletes the library. Full text in SECURITY.md.

There is no cloud sync, no account, and no sharing link, and there will
not be.

## Demo app

demo/ contains a small notes app that uses cookies, localStorage,
sessionStorage, IndexedDB, Cache Storage, OPFS, and a service worker.

```sh
cd demo
python3 -m http.server 3000
# second terminal
python3 -m http.server 5173
```

Open http://localhost:3000, press Seed demo state, snapshot it, then move
it to the same app on http://localhost:5173.

## Limits

- Chromium browsers and Firefox 128+. Safari is not supported; see
  docs/BROWSERS.md for what a Safari build would actually take.
- Restricted pages (chrome://, the Web Store, extension pages) cannot be
  read. The tool says so and stops.
- Partitioned third-party cookies and third-party iframe storage are out
  of scope.
- Snapshot cap is 256 MB per binary store group. Over it, items are
  skipped and named in the receipt, never silently dropped.
- A live app can overwrite restored state from memory. Reload after
  restore; the report offers it and never reloads for you.
- Values nested deeper than 500 levels refuse capture with a named error.

## Development

```sh
node test/run.js
node scripts/audit.js
node scripts/build.js
```

Serializer round-trip tests, redaction canary tests, diff, cookie
rewrite, hash verification, and the network audit are the gates. CI
runs all three commands on every push and pull request.

Real-browser end-to-end harnesses live in test/e2e and drive the
dist builds against the demo app. See CONTRIBUTING.md for setup and
the rules that will not bend.

## Contributing

Read CONTRIBUTING.md first. Short version: zero dependencies, no
network APIs, no silent data loss, never attach a full snapshot to
an issue.

## License

MIT. See LICENSE.
