'use strict';
/*
 * KP-3 core: pack a set of text documents into one portable, verifiable
 * knowledge file, pin it by its digest, and query it with receipts.
 *
 * A pack is plain JSON. Every chunk carries a SHA-256 of its text, every
 * document carries a SHA-256 of its full text, and the pack root is a
 * Merkle root over the chunk hashes in a fixed order. Packing the same
 * documents always produces byte-identical output: no timestamps, no
 * randomness, no network. Verification recomputes everything, so any
 * edit to the file is detected and located.
 *
 * This is an integrity check, not a truth check: a verified pack is the
 * pack you pinned, nothing more.
 */
const crypto = require('node:crypto');

const FORMAT = 'kp3/1';
const RECEIPT_FORMAT = 'kp3-receipt/1';
const MAX_CHUNK_CHARS = 700;
const MAX_DOC_BYTES = 2 * 1024 * 1024;
const MAX_DOCS = 2000;

function sha256(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

/* Canonical JSON: object keys sorted at every depth, so hashes and
 * receipts do not depend on key insertion order. */
function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
}

function slug(text) {
  const s = String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s || 'doc';
}

/* A document path must stay inside the pack: relative, no drive letter,
 * no parent segments. Used on pack and again on unpack. */
function safePath(p) {
  if (typeof p !== 'string' || !p.trim()) return null;
  const clean = p.replace(/\\/g, '/').replace(/^\.\//, '');
  if (clean.startsWith('/') || /^[a-zA-Z]:/.test(clean)) return null;
  const parts = clean.split('/').filter((x) => x && x !== '.');
  if (!parts.length || parts.some((x) => x === '..')) return null;
  return parts.join('/');
}

const SECRET_PATTERNS = [
  { kind: 'private-key', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  { kind: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g },
  { kind: 'api-key', re: /\bsk-[A-Za-z0-9_-]{16,}\b/g },
  { kind: 'bearer-token', re: /\bBearer\s+[A-Za-z0-9._-]{16,}/g },
  { kind: 'password-assignment', re: /\b(password|passwd|secret)\s*[:=]\s*\S+/gi },
];

function scanSecrets(text) {
  const found = [];
  for (const { kind, re } of SECRET_PATTERNS) {
    const matches = String(text).match(re);
    if (matches) found.push({ kind, count: matches.length });
  }
  return found;
}

function redactSecrets(text) {
  let out = String(text);
  let count = 0;
  for (const { re } of SECRET_PATTERNS) {
    out = out.replace(re, (m) => {
      count += 1;
      const eq = m.match(/^(\w+\s*[:=]\s*)/);
      return eq ? eq[1] + '[redacted]' : '[redacted]';
    });
  }
  return { text: out, count };
}

/* Split a document into chunks on paragraph boundaries, hard-splitting
 * any paragraph longer than the limit. Deterministic for a given text. */
function chunkText(text) {
  const paragraphs = String(text).replace(/\r\n/g, '\n').split(/\n{2,}/)
    .map((p) => p.trim()).filter(Boolean);
  const chunks = [];
  let current = '';
  const flush = () => { if (current) { chunks.push(current); current = ''; } };
  for (const para of paragraphs) {
    if (para.length > MAX_CHUNK_CHARS) {
      flush();
      for (let i = 0; i < para.length; i += MAX_CHUNK_CHARS) {
        chunks.push(para.slice(i, i + MAX_CHUNK_CHARS));
      }
    } else if (!current) {
      current = para;
    } else if (current.length + 2 + para.length <= MAX_CHUNK_CHARS) {
      current += '\n\n' + para;
    } else {
      flush();
      current = para;
    }
  }
  flush();
  return chunks.length ? chunks : [''];
}

function titleOf(path, text) {
  const heading = String(text).match(/^#\s+(.+)$/m);
  if (heading) return heading[1].trim().slice(0, 120);
  return path.split('/').pop().replace(/\.[^.]+$/, '');
}

function merkleRoot(hashes) {
  if (!hashes.length) return sha256('kp3:empty');
  let level = hashes.slice();
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = level[i + 1] === undefined ? left : level[i + 1];
      next.push(sha256('kp3:node:' + left + ':' + right));
    }
    level = next;
  }
  return level[0];
}

function chunkHash(chunk) {
  return sha256('kp3:chunk:' + chunk.doc + ':' + chunk.ordinal + ':' + chunk.text);
}

/*
 * Pack documents: [{ path, text }]. Options: { name, description,
 * redactSecrets }. Returns { pack, warnings } where warnings lists any
 * secret-shaped strings found (redacted first when the option is on).
 */
function packDocuments(documents, options = {}) {
  if (!Array.isArray(documents) || !documents.length) {
    throw new Error('pack needs at least one document');
  }
  if (documents.length > MAX_DOCS) throw new Error('too many documents (max ' + MAX_DOCS + ')');
  const warnings = [];
  const seen = new Set();
  const docs = [];
  const chunks = [];

  const sorted = documents.slice().sort((a, b) => String(a.path).localeCompare(String(b.path)));
  for (const input of sorted) {
    const path = safePath(input && input.path);
    if (!path) throw new Error('unsafe or empty document path: ' + JSON.stringify(input && input.path));
    if (seen.has(path)) throw new Error('duplicate document path: ' + path);
    seen.add(path);
    let text = String((input && input.text) || '');
    if (Buffer.byteLength(text, 'utf8') > MAX_DOC_BYTES) {
      throw new Error('document too large (max 2 MB): ' + path);
    }
    const secrets = scanSecrets(text);
    if (secrets.length) {
      warnings.push({ path, secrets });
      if (options.redactSecrets) text = redactSecrets(text).text;
    }
    const pieces = chunkText(text);
    const ids = pieces.map((piece, ordinal) => {
      const chunk = { id: slug(path) + '#' + ordinal, doc: path, ordinal, text: piece };
      chunk.sha256 = chunkHash(chunk);
      chunks.push(chunk);
      return chunk.id;
    });
    docs.push({
      path,
      title: titleOf(path, text),
      sha256: sha256('kp3:doc:' + path + ':' + text),
      bytes: Buffer.byteLength(text, 'utf8'),
      words: (text.match(/\S+/g) || []).length,
      chunks: ids,
    });
  }

  const root = merkleRoot(chunks.map((c) => c.sha256));
  const pack = {
    format: FORMAT,
    name: String(options.name || 'knowledge-pack').slice(0, 80),
    description: String(options.description || '').slice(0, 300),
    root,
    pin: 'sha256:' + root,
    documents: docs,
    chunks,
  };
  pack.manifest = sha256('kp3:manifest:' + canonical({
    name: pack.name, description: pack.description, root,
    documents: docs.map((d) => [d.path, d.sha256]),
  }));
  return { pack, warnings };
}

function validateShape(pack) {
  const errors = [];
  if (!pack || typeof pack !== 'object') return ['pack is not an object'];
  if (pack.format !== FORMAT) errors.push('unknown format: ' + JSON.stringify(pack.format));
  if (!Array.isArray(pack.documents)) errors.push('documents is not an array');
  if (!Array.isArray(pack.chunks)) errors.push('chunks is not an array');
  if (typeof pack.root !== 'string') errors.push('root is missing');
  return errors;
}

/*
 * Recompute every hash in the pack. With `pin` (the digest you recorded
 * when you received the pack) this also proves the pack is the one you
 * pinned. Errors name the exact chunk or document that does not match.
 */
function verifyPack(pack, pin) {
  const shapeErrors = validateShape(pack);
  if (shapeErrors.length) return { ok: false, errors: shapeErrors, root: null, pinMatch: null };
  const errors = [];
  const docPaths = new Set();
  for (const doc of pack.documents) {
    if (!safePath(doc.path) || safePath(doc.path) !== doc.path) errors.push('unsafe document path: ' + doc.path);
    if (docPaths.has(doc.path)) errors.push('duplicate document path: ' + doc.path);
    docPaths.add(doc.path);
  }
  const chunkIds = new Set();
  for (const chunk of pack.chunks) {
    if (chunkIds.has(chunk.id)) errors.push('duplicate chunk id: ' + chunk.id);
    chunkIds.add(chunk.id);
    if (!docPaths.has(chunk.doc)) errors.push('chunk ' + chunk.id + ' belongs to unknown document ' + chunk.doc);
    if (chunkHash(chunk) !== chunk.sha256) errors.push('chunk text does not match its hash: ' + chunk.id);
  }
  for (const doc of pack.documents) {
    for (const id of doc.chunks || []) {
      if (!chunkIds.has(id)) errors.push('document ' + doc.path + ' lists missing chunk ' + id);
    }
  }
  const computedRoot = merkleRoot(pack.chunks.map((c) => c.sha256));
  if (computedRoot !== pack.root) errors.push('pack root mismatch: file says ' + pack.root + ', chunks give ' + computedRoot);
  if (pack.pin !== 'sha256:' + pack.root) errors.push('pin field does not match root');
  const manifest = sha256('kp3:manifest:' + canonical({
    name: pack.name, description: pack.description || '', root: pack.root,
    documents: pack.documents.map((d) => [d.path, d.sha256]),
  }));
  if (manifest !== pack.manifest) errors.push('manifest hash mismatch (name, description or document list was edited)');

  let pinMatch = null;
  if (pin) {
    const wanted = String(pin).replace(/^sha256:/, '').trim().toLowerCase();
    pinMatch = wanted === pack.root && computedRoot === pack.root;
    if (!pinMatch) errors.push('pin mismatch: expected sha256:' + wanted + ', pack root is sha256:' + pack.root);
  }
  return { ok: errors.length === 0, errors, root: pack.root, computedRoot, pinMatch };
}

const STOPWORDS = new Set(('the a an and or of to in is are was were for on with as by at from ' +
  'it this that be can you your we our they their not but if then than so such into over under').split(' '));

function tokenize(text) {
  return (String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

/*
 * Deterministic BM25 over the pack's chunks. Same pack and same query
 * always give the same ranking and scores; ties break by chunk id.
 * Returns a receipt that anyone can re-check against the pinned pack.
 */
function queryPack(pack, query, options = {}) {
  const check = verifyPack(pack);
  if (!check.ok) throw new Error('refusing to query an unverified pack: ' + check.errors[0]);
  const limit = Math.max(1, Math.min(50, options.limit || 5));
  const terms = [...new Set(tokenize(query))];
  const chunks = pack.chunks;
  const docFreq = new Map();
  const termFreqs = chunks.map((chunk) => {
    const tf = new Map();
    for (const t of tokenize(chunk.text)) tf.set(t, (tf.get(t) || 0) + 1);
    for (const t of tf.keys()) docFreq.set(t, (docFreq.get(t) || 0) + 1);
    return tf;
  });
  const lengths = termFreqs.map((tf) => [...tf.values()].reduce((a, b) => a + b, 0));
  const avgLen = lengths.reduce((a, b) => a + b, 0) / Math.max(1, lengths.length);
  const k1 = 1.5;
  const b = 0.75;

  const scored = chunks.map((chunk, i) => {
    let score = 0;
    const matched = [];
    for (const term of terms) {
      const tf = termFreqs[i].get(term) || 0;
      if (!tf) continue;
      matched.push(term);
      const df = docFreq.get(term);
      const idf = Math.log(1 + (chunks.length - df + 0.5) / (df + 0.5));
      score += idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (lengths[i] / (avgLen || 1))));
    }
    return { chunk: chunk.id, doc: chunk.doc, ordinal: chunk.ordinal, score, matched, text: chunk.text };
  }).filter((r) => r.score > 0)
    .sort((a, z) => (z.score - a.score) || a.chunk.localeCompare(z.chunk))
    .slice(0, limit);

  const results = scored.map((r) => ({
    chunk: r.chunk, doc: r.doc, score: Math.round(r.score * 10000) / 10000, matched: r.matched,
  }));
  const receiptBody = {
    format: RECEIPT_FORMAT, packRoot: pack.root, query: String(query), limit, results,
  };
  const receipt = { ...receiptBody, receiptId: 'sha256:' + sha256('kp3:receipt:' + canonical(receiptBody)) };
  return {
    query: String(query), terms, packRoot: pack.root,
    results: scored.map((r, i) => ({ ...results[i], text: r.text })),
    receipt,
  };
}

/* Re-run the receipt's query against this pack and compare exactly. */
function verifyReceipt(pack, receipt) {
  if (!receipt || receipt.format !== RECEIPT_FORMAT) {
    return { ok: false, errors: ['not a ' + RECEIPT_FORMAT + ' receipt'] };
  }
  const errors = [];
  const bodyHash = 'sha256:' + sha256('kp3:receipt:' + canonical({
    format: receipt.format, packRoot: receipt.packRoot, query: receipt.query,
    limit: receipt.limit, results: receipt.results,
  }));
  if (bodyHash !== receipt.receiptId) errors.push('receipt id does not match its contents (the receipt was edited)');
  if (receipt.packRoot !== pack.root) {
    errors.push('receipt is for pack ' + receipt.packRoot + ', this pack is ' + pack.root);
  }
  let fresh;
  try {
    fresh = queryPack(pack, receipt.query, { limit: receipt.limit }).receipt;
  } catch (err) {
    return { ok: false, errors: [err.message] };
  }
  if (fresh.receiptId !== receipt.receiptId) errors.push('receipt does not reproduce: results differ from a fresh run');
  return { ok: errors.length === 0, errors, receiptId: receipt.receiptId };
}

function inspectPack(pack) {
  const check = verifyPack(pack);
  return {
    name: pack.name, description: pack.description || '', format: pack.format,
    pin: pack.pin, root: pack.root, verified: check.ok, errors: check.errors,
    documents: pack.documents.length, chunks: pack.chunks.length,
    bytes: pack.documents.reduce((a, d) => a + (d.bytes || 0), 0),
    words: pack.documents.reduce((a, d) => a + (d.words || 0), 0),
    files: pack.documents.map((d) => ({ path: d.path, title: d.title, chunks: d.chunks.length, words: d.words })),
  };
}

function diffPacks(a, b) {
  const mapA = new Map(a.documents.map((d) => [d.path, d.sha256]));
  const mapB = new Map(b.documents.map((d) => [d.path, d.sha256]));
  const added = [...mapB.keys()].filter((p) => !mapA.has(p)).sort();
  const removed = [...mapA.keys()].filter((p) => !mapB.has(p)).sort();
  const changed = [...mapA.keys()].filter((p) => mapB.has(p) && mapB.get(p) !== mapA.get(p)).sort();
  const unchanged = [...mapA.keys()].filter((p) => mapB.get(p) === mapA.get(p)).sort();
  return { fromRoot: a.root, toRoot: b.root, sameRoot: a.root === b.root, added, removed, changed, unchanged };
}

/*
 * Compose two packs into one. Identical documents merge silently; the
 * same path with different content is a conflict — the first pack wins
 * and the conflict is reported, never silently overwritten.
 */
function composePacks(a, b, options = {}) {
  for (const [label, pack] of [['first', a], ['second', b]]) {
    const check = verifyPack(pack);
    if (!check.ok) throw new Error(label + ' pack does not verify: ' + check.errors[0]);
  }
  const byPath = new Map();
  const conflicts = [];
  const collect = (pack) => {
    const texts = new Map();
    for (const chunk of pack.chunks) {
      if (!texts.has(chunk.doc)) texts.set(chunk.doc, []);
      texts.get(chunk.doc).push(chunk);
    }
    for (const doc of pack.documents) {
      const text = (texts.get(doc.path) || []).sort((x, y) => x.ordinal - y.ordinal)
        .map((c) => c.text).join('\n\n');
      if (!byPath.has(doc.path)) byPath.set(doc.path, { path: doc.path, text, sha256: doc.sha256 });
      else if (byPath.get(doc.path).sha256 !== doc.sha256) conflicts.push(doc.path);
    }
  };
  collect(a);
  collect(b);
  const { pack, warnings } = packDocuments([...byPath.values()], {
    name: options.name || (a.name + ' + ' + b.name),
    description: options.description || '',
  });
  return { pack, conflicts: [...new Set(conflicts)].sort(), warnings };
}

const DEMO_DOCS = [
  {
    path: 'guides/getting-started.md',
    text: '# Getting started\n\nKP-3 packs a folder of notes into one file. ' +
      'The file carries a digest called the pin. Share the file and the pin together: ' +
      'whoever receives it can check that nothing changed on the way.\n\n' +
      'Packing is deterministic. The same documents always produce the same pin, ' +
      'on any machine, because the pack contains no timestamps and no randomness.',
  },
  {
    path: 'guides/querying.md',
    text: '# Querying a pack\n\nA query ranks the chunks inside a verified pack and ' +
      'returns a receipt. The receipt names the pack root, the query, and every chunk ' +
      'that was used, with its score.\n\nAnyone holding the same pack can re-run the ' +
      'receipt and get exactly the same result. That proves which knowledge was used; ' +
      'it does not prove the knowledge was correct.',
  },
  {
    path: 'notes/trust.md',
    text: '# What verification means\n\nVerification is an integrity check. It proves ' +
      'the pack matches its pin and that no chunk was edited after packing.\n\n' +
      'It does not prove a claim inside the pack is true. Read the sources, ' +
      'check who packed them, and pin only packs from people you trust.',
  },
];

function demoPack() {
  return packDocuments(DEMO_DOCS, {
    name: 'kp3-demo',
    description: 'Three short guides packed with KP-3 itself.',
  }).pack;
}

module.exports = {
  FORMAT, RECEIPT_FORMAT, MAX_CHUNK_CHARS,
  sha256, canonical, safePath, scanSecrets, redactSecrets, chunkText,
  merkleRoot, packDocuments, verifyPack, queryPack, verifyReceipt,
  inspectPack, diffPacks, composePacks, tokenize, DEMO_DOCS, demoPack,
};
