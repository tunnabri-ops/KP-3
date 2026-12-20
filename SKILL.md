---
name: kp3
description: Pack documents into one verifiable knowledge file pinned by digest, verify packs against a pin, and query them with reproducible receipts. Use when an agent must share knowledge with another agent or person and prove exactly which chunks were used.
---

# KP-3 — verifiable knowledge packs

Run from the repository root. Node.js 18+, zero dependencies.

## Pack and share

```sh
node src/cli.js pack ./notes -o help.kp3.json --name help --redact
```

Send the file **and** the printed pin (`sha256:...`) to the receiver.
The pin is the identity of the pack; without it, verification only
proves internal consistency.

## Receive and check before use

```sh
node src/cli.js verify help.kp3.json --pin sha256:...
node src/cli.js inspect help.kp3.json
```

Never query a pack that fails verification, and never trust a pack
whose pin arrived through the same untrusted channel as the file.

## Query with a receipt

```sh
node src/cli.js query help.kp3.json "how long do refunds take" --receipt receipt.json
node src/cli.js receipt-verify help.kp3.json receipt.json
```

Cite chunk ids from the receipt in your answer so a reviewer can check
exactly which knowledge you used. A receipt proves which chunks were
used; it does not prove the chunks are correct.

## MCP

`node src/cli.js mcp` exposes `kp3_pack_text`, `kp3_verify`,
`kp3_query`, `kp3_inspect`, and `kp3_diff` over stdio. Tools take
packs inline and never touch disk.

## Limits

Text only, keyword BM25 (not semantic search), unsigned and
unencrypted packs, pattern-based secret detection. Read the README's
limits section before promising more.
