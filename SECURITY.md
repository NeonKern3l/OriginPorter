# Security

Origin Porter can read session material for origins you pick. That is the
feature, and it is also the risk.

What stays local: everything. Snapshots live in extension storage on your
device. Export writes a file you asked for. There is no server, no
account, no analytics, and no network call in shipped code. The manifest
Content Security Policy sets connect-src to none for extension pages,
and scripts/audit.js fails if a network or HTML-injection API appears in
shipped source.

Permissions: activeTab, scripting, and storage at install. Cookies need
a per-origin host grant requested at runtime, one origin at a time.
Grants are listed in the panel and can be removed there. No all-sites
host permission at install, no content script running on pages, no page
facing API.

Snapshot files: a full snapshot contains live session cookies. Treat it
like a password file. Redacted seeds replace cookie values, secret-keyed
values, OPFS bodies, and cache bodies, and the export preview lists every
masked item. Redaction reduces leak risk, it does not eliminate it. Read
the preview before sharing.

Imported files are untrusted input. Format, version, and per-store
SHA-256 hashes are verified before anything is saved or written. Values
render as text only. Restore paths reject traversal.

Out of scope: malware already on the machine, the browser vendor, and
servers that bind sessions to device or IP. A restored session can still
be rejected by the server.

Report security issues through the repository issue tracker with a
redacted seed, never a full snapshot.
