# AGENTS.md

KP-3 packs text documents into one deterministic, verifiable JSON file
pinned by a Merkle-root digest, and answers queries with reproducible
receipts (Node >= 18, zero dependencies).

- Run tests with `node --test`.
- Core logic lives in `src/core.js`; CLI, studio server and MCP server
  are thin wrappers. Keep it that way, and keep zero dependencies.
- Determinism is the product: same documents, same bytes, same pin.
  Never add timestamps, randomness, or network access to pack, verify,
  or query paths.
- Verification is integrity, not truth, and packs are unsigned. Keep
  that wording honest in docs and UI.
- Format changes need a version bump (`kp3/1`, `kp3-receipt/1`) and
  tests.
