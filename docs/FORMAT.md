# Snapshot format

Version 1. One JSON file, extension .originporter.

Top level fields:

- format: the string originporter
- version: 1
- name, origin, createdAt: display name, source origin, ISO time
- redacted: true for a redacted seed
- cookiesIncluded: false when cookie access was not granted
- stores: cookies, localStorage, sessionStorage, indexedDB, opfs, cache,
  serviceWorkers
- skipped: items not captured, each with store, item, reason
- hashes: SHA-256 per store over canonical JSON, verified on import

IndexedDB records and keys use the tagged encoding from
src/lib/serializer.js. Plain JSON values stay plain. Types JSON cannot
hold carry a $t tag: undefined, number for NaN and infinities and -0,
bigint, date, regexp, arraybuffer, dataview, typedarray, blob, file,
map, set, array, object, error, ref for cycles and shared references,
hole for sparse array slots. Binary payloads are base64.

OPFS files carry path, size, and base64 data. Directories are entries
with directory true. Cache entries carry url, method, status, headers,
size, and base64 body, or body null when the response was opaque or over
the size cap. The skipped list names those entries.

Import validates format and version, then verifies every store hash
before saving anything. A mismatch fails closed and names the store.
Restore paths reject traversal segments.
