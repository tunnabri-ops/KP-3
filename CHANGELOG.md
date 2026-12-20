# Changelog

## 1.0.0 — 2026-12-20

First release.

- Deterministic knowledge packs: paragraph chunking, per-chunk and
  per-document SHA-256, Merkle root pin, manifest hash covering name,
  description and document list.
- `verify` with optional pin check; failures name the exact chunk or
  document and exit with code 2 for CI use.
- Deterministic BM25 query over verified packs, with receipts that
  re-run exactly (`receipt-verify`) and detect edited receipts.
- `inspect`, `diff`, `compose` (conflicts reported, first pack wins),
  and path-safe `unpack`.
- Secret-shaped text is reported at pack time and stripped with
  `--redact`.
- Local web studio on 127.0.0.1 and an MCP stdio server with five
  inline-only tools.
- 23 automated tests, zero dependencies.
