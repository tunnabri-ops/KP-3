# Contributing

Thanks for looking at KP-3.

- Run the tests before and after your change: `node --test`
  (Node.js 18 or newer, nothing to install).
- Keep zero dependencies. Core logic belongs in `src/core.js`; the CLI,
  studio server and MCP server stay thin wrappers.
- Packing and querying must stay deterministic: no timestamps, no
  randomness, no network in those paths. A pack made today must verify
  identically in ten years.
- Any change to the pack or receipt format needs a format version bump
  and a test proving old behaviour is either preserved or rejected
  loudly, never silently misread.
- State limits plainly in the README when you add a feature.
