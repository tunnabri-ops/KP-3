# KP-3

**Pack knowledge into one verifiable file, pin it by digest, and query it with receipts.**

One person packs a folder of notes into a single JSON file. Another person
receives that file, checks it against the pin (a SHA-256 digest) that came
with it, and queries it locally. Every query returns a *receipt* naming the
pack root, the question, and exactly which chunks were used — anyone holding
the same pack can re-run the receipt and get exactly the same result.

No account, no server, no vector database, no API key. Zero dependencies,
Node.js 18 or newer.

> Verification is an integrity check. It proves the pack matches its pin and
> that no chunk was edited after packing. It does **not** prove that a claim
> inside the pack is true.

## Quick start

```sh
git clone https://github.com/tunnabri-ops/KP-3.git
cd KP-3

# See it work end to end
node src/cli.js demo

# Pack a folder of Markdown/text notes
node src/cli.js pack ./my-notes -o help.kp3.json --name help
# Pin: sha256:2de9a6ef…   <- share this pin alongside the file

# The receiver checks the file against the pin before trusting it
node src/cli.js verify help.kp3.json --pin sha256:2de9a6ef…

# Query it, and keep a receipt of what was used
node src/cli.js query help.kp3.json "how long do refunds take" --receipt receipt.json
node src/cli.js receipt-verify help.kp3.json receipt.json
```

## Commands

| Command | What it does |
| --- | --- |
| `pack <folder\|files...> -o <out> [--name N] [--description T] [--redact]` | Pack `.md/.txt/.json/.csv/.rst` documents into one verifiable file and print its pin. Secret-shaped text (API keys, tokens, password assignments) is reported; `--redact` strips it before packing. |
| `verify <pack> [--pin sha256:…]` | Recompute every hash. Any edit is detected and the exact chunk or document is named. Exit code 2 on failure, so it works as a CI gate. |
| `inspect <pack> [--json]` | Name, pin, verification status, document/chunk/word counts, file list. |
| `query <pack> "<question>" [--limit N] [--receipt <file>]` | Deterministic BM25 ranking over the pack's chunks. Refuses to run on an unverified pack. |
| `receipt-verify <pack> <receipt.json>` | Re-run a receipt's query and compare exactly; also catches receipts edited after the fact. |
| `diff <old> <new>` | Added / removed / changed / unchanged documents between two packs. |
| `compose <a> <b> -o <out>` | Merge two packs. Same path with different content is a reported conflict; the first pack wins, nothing is silently overwritten. |
| `unpack <pack> <folder>` | Write the documents back out (verified packs only, paths cannot escape the folder). Text is rebuilt from chunks, so original blank lines may differ. |
| `demo [-o <out>]` | Build the bundled three-guide demo pack and query it. |
| `serve [--port 4173]` | Local web studio on `127.0.0.1`: pack, verify (including a tamper demo), query with receipts, download the pack. |
| `mcp` | MCP stdio server for AI agents (see below). |

## How a pack works

A pack is plain, readable JSON:

- Documents are split into chunks on paragraph boundaries (max 700 characters).
- Every chunk carries a SHA-256 of its text, bound to its document and position.
- Every document carries a SHA-256 of its full text.
- The pack **root** is a Merkle root over the chunk hashes; the **pin** is
  `sha256:<root>`. A manifest hash additionally covers the name, description
  and document list, so renaming a pack to look official is also detected.
- Packing is **deterministic**: the same documents always produce a
  byte-identical file and the same pin, on any machine. There are no
  timestamps and no randomness in a pack.

Because the pin is just a digest, it travels well: put it next to a download
link, in a release note, or in a chat message. If the file was changed on the
way — by accident or on purpose — `verify --pin` fails and says where.

## Query receipts

```json
{
  "format": "kp3-receipt/1",
  "packRoot": "2de9a6ef…",
  "query": "how long do refunds take",
  "limit": 5,
  "results": [
    { "chunk": "guides-refunds-md#0", "doc": "guides/refunds.md", "score": 1.8421, "matched": ["refunds", "take"] }
  ],
  "receiptId": "sha256:6b9165fc…"
}
```

Ranking is deterministic BM25 (keyword matching with a small stopword list,
ties broken by chunk id), so a receipt either reproduces exactly or it does
not. That is the point: an agent, a support tool, or a teammate can show
*which* knowledge produced an answer, and a reviewer can check it.

## For AI agents (MCP)

```sh
node src/cli.js mcp
```

Five tools over stdio JSON-RPC: `kp3_pack_text`, `kp3_verify`, `kp3_query`,
`kp3_inspect`, `kp3_diff`. Packs and documents travel inline; no tool reads
or writes disk, and no tool modifies a pack in place. See `SKILL.md` for the
agent-facing guide.

## Limits, stated plainly

- Text documents only (Markdown, plain text, JSON, CSV, reStructuredText),
  up to 2 MB per document and 2,000 documents per pack. No PDFs, images, or
  office formats.
- Retrieval is keyword BM25, not embeddings: it finds chunks that share words
  with the question, not chunks that merely mean the same thing.
- A pack is not encrypted and not signed. The pin proves integrity against a
  digest you received through a channel you trust; it does not prove who made
  the pack. For authorship you still need signatures (for example, sign the
  pin with a key your readers already trust).
- Secret detection is pattern-based. It catches common key/token shapes, not
  every possible secret. Read what you pack.
- `unpack` rebuilds text from chunks, so exact original whitespace is not
  preserved.

## Development

```sh
node --test   # 23 tests, no dependencies to install
```

Core logic lives in `src/core.js`; the CLI, studio server and MCP server are
thin wrappers around it.

Inspired by [HiveForensics-AI/knolo-core](https://github.com/HiveForensics-AI/knolo-core),
the portable, verifiable knowledge-image framework trending on GitHub when
this was built. KP-3 is an independent implementation of the same idea at a
smaller scale; no code or text was copied.

## License

MIT — see `LICENSE`.
