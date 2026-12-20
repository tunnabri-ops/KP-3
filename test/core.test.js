'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const core = require('../src/core');
const mcp = require('../src/mcp');
const { createServer } = require('../src/server');
const { collectFiles } = require('../src/cli');

const DOCS = [
  { path: 'guides/refunds.md', text: '# Refunds\n\nRefunds go to the original payment method within five working days. Keep the receipt id ready.' },
  { path: 'guides/passwords.md', text: '# Passwords\n\nPassword reset links expire after one hour. Request a fresh reset link instead of reusing an old one.' },
  { path: 'notes/team.md', text: '# Team\n\nThe support team answers refund and password questions every working day.' },
];

test('packing is deterministic: same documents, same bytes, any order', () => {
  const a = core.packDocuments(DOCS, { name: 'help' }).pack;
  const b = core.packDocuments([...DOCS].reverse(), { name: 'help' }).pack;
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.match(a.pin, /^sha256:[0-9a-f]{64}$/);
});

test('a fresh pack verifies, with and without its pin', () => {
  const { pack } = core.packDocuments(DOCS, { name: 'help' });
  assert.equal(core.verifyPack(pack).ok, true);
  assert.equal(core.verifyPack(pack, pack.pin).pinMatch, true);
  assert.equal(core.verifyPack(pack, pack.root).ok, true);
});

test('a wrong pin fails verification', () => {
  const { pack } = core.packDocuments(DOCS, { name: 'help' });
  const result = core.verifyPack(pack, 'sha256:' + '0'.repeat(64));
  assert.equal(result.ok, false);
  assert.match(result.errors.join(' '), /pin mismatch/);
});

test('editing one chunk is detected and located', () => {
  const { pack } = core.packDocuments(DOCS, { name: 'help' });
  const tampered = JSON.parse(JSON.stringify(pack));
  tampered.chunks[0].text += ' Send money elsewhere.';
  const result = core.verifyPack(tampered, pack.pin);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes(tampered.chunks[0].id)));
});

test('editing the pack name breaks the manifest hash', () => {
  const { pack } = core.packDocuments(DOCS, { name: 'help' });
  const tampered = JSON.parse(JSON.stringify(pack));
  tampered.name = 'official-help';
  const result = core.verifyPack(tampered);
  assert.equal(result.ok, false);
  assert.match(result.errors.join(' '), /manifest/);
});

test('removing a chunk breaks the root', () => {
  const { pack } = core.packDocuments(DOCS, { name: 'help' });
  const tampered = JSON.parse(JSON.stringify(pack));
  tampered.chunks.pop();
  assert.equal(core.verifyPack(tampered).ok, false);
});

test('unsafe and duplicate paths are refused at pack time', () => {
  assert.throws(() => core.packDocuments([{ path: '../escape.md', text: 'x' }]), /unsafe/);
  assert.throws(() => core.packDocuments([{ path: '/etc/passwd', text: 'x' }]), /unsafe/);
  assert.throws(() => core.packDocuments([
    { path: 'a.md', text: 'one' }, { path: 'a.md', text: 'two' },
  ]), /duplicate/);
  assert.equal(core.safePath('notes/./a.md'), 'notes/a.md');
  assert.equal(core.safePath('..\\windows.md'), null);
});

test('long documents chunk deterministically within the size limit', () => {
  const text = '# Long\n\n' + 'word '.repeat(600) + '\n\n' + 'tail paragraph here.';
  const chunks = core.chunkText(text);
  assert.ok(chunks.length > 2);
  assert.ok(chunks.every((c) => c.length <= core.MAX_CHUNK_CHARS));
  assert.deepEqual(core.chunkText(text), chunks);
});

test('secret-shaped text is reported, and redacted on request', () => {
  const docs = [{ path: 'keys.md', text: 'Deploy key: sk-abcdefghijklmnopqrstuv and password = hunter2' }];
  const warned = core.packDocuments(docs, { name: 'x' });
  assert.equal(warned.warnings.length, 1);
  assert.ok(JSON.stringify(warned.pack).includes('sk-abcdefghijklmnopqrstuv'));
  const redacted = core.packDocuments(docs, { name: 'x', redactSecrets: true });
  assert.ok(!JSON.stringify(redacted.pack).includes('sk-abcdefghijklmnopqrstuv'));
  assert.ok(!JSON.stringify(redacted.pack).includes('hunter2'));
  assert.equal(core.verifyPack(redacted.pack).ok, true);
});

test('query ranks the relevant chunk first and is deterministic', () => {
  const { pack } = core.packDocuments(DOCS, { name: 'help' });
  const a = core.queryPack(pack, 'how long do refunds take');
  const b = core.queryPack(pack, 'how long do refunds take');
  assert.equal(a.results[0].doc, 'guides/refunds.md');
  assert.deepEqual(a.receipt, b.receipt);
  assert.ok(a.results[0].matched.includes('refunds'));
});

test('query refuses an unverified pack', () => {
  const { pack } = core.packDocuments(DOCS, { name: 'help' });
  const tampered = JSON.parse(JSON.stringify(pack));
  tampered.chunks[1].text = 'changed';
  assert.throws(() => core.queryPack(tampered, 'refund'), /unverified/);
});

test('a receipt verifies against its pack and fails against another', () => {
  const { pack } = core.packDocuments(DOCS, { name: 'help' });
  const { receipt } = core.queryPack(pack, 'password reset link', { limit: 2 });
  assert.equal(core.verifyReceipt(pack, receipt).ok, true);
  const other = core.packDocuments([{ path: 'x.md', text: 'password reset link' }], { name: 'other' }).pack;
  assert.equal(core.verifyReceipt(other, receipt).ok, false);
  const forged = JSON.parse(JSON.stringify(receipt));
  forged.results[0].score = 99;
  assert.equal(core.verifyReceipt(pack, forged).ok, false);
});

test('inspect summarises a pack', () => {
  const info = core.inspectPack(core.demoPack());
  assert.equal(info.verified, true);
  assert.equal(info.documents, 3);
  assert.ok(info.chunks >= 3);
  assert.equal(info.files.length, 3);
});

test('diff reports added, removed, changed and unchanged documents', () => {
  const a = core.packDocuments(DOCS, { name: 'v1' }).pack;
  const b = core.packDocuments([
    DOCS[0],
    { path: 'guides/passwords.md', text: '# Passwords\n\nReset links now expire after thirty minutes.' },
    { path: 'guides/shipping.md', text: '# Shipping\n\nOrders ship within two working days.' },
  ], { name: 'v2' }).pack;
  const d = core.diffPacks(a, b);
  assert.deepEqual(d.added, ['guides/shipping.md']);
  assert.deepEqual(d.removed, ['notes/team.md']);
  assert.deepEqual(d.changed, ['guides/passwords.md']);
  assert.deepEqual(d.unchanged, ['guides/refunds.md']);
  assert.equal(d.sameRoot, false);
});

test('compose merges packs and reports conflicts, first pack wins', () => {
  const a = core.packDocuments([DOCS[0], DOCS[2]], { name: 'a' }).pack;
  const b = core.packDocuments([
    DOCS[1],
    { path: 'notes/team.md', text: '# Team\n\nA different team note.' },
  ], { name: 'b' }).pack;
  const { pack, conflicts } = core.composePacks(a, b);
  assert.deepEqual(conflicts, ['notes/team.md']);
  assert.equal(pack.documents.length, 3);
  assert.equal(core.verifyPack(pack).ok, true);
  assert.ok(pack.chunks.some((c) => c.text.includes('support team answers')));
});

test('compose refuses an unverified input pack', () => {
  const a = core.packDocuments([DOCS[0]], { name: 'a' }).pack;
  const bad = JSON.parse(JSON.stringify(a));
  bad.chunks[0].text = 'tampered';
  assert.throws(() => core.composePacks(a, bad), /does not verify/);
});

test('demo pack verifies and answers its own question', () => {
  const pack = core.demoPack();
  assert.equal(core.verifyPack(pack, pack.pin).ok, true);
  const result = core.queryPack(pack, 'what does verification prove');
  assert.ok(result.results.length > 0);
  assert.equal(core.verifyReceipt(pack, result.receipt).ok, true);
});

test('example notes pack and query cleanly', () => {
  const dir = path.join(__dirname, '..', 'examples', 'notes');
  const docs = collectFiles([dir]);
  assert.equal(docs.length, 3);
  const { pack, warnings } = core.packDocuments(docs, { name: 'examples' });
  assert.deepEqual(warnings, []);
  assert.equal(core.verifyPack(pack).ok, true);
  assert.equal(core.queryPack(pack, 'refund receipt').results[0].doc, 'support-answers.md');
});

test('canonical JSON ignores key order', () => {
  assert.equal(core.canonical({ b: 1, a: { d: 2, c: 3 } }), core.canonical({ a: { c: 3, d: 2 }, b: 1 }));
});

test('merkle root changes when any leaf changes', () => {
  const leaves = ['a', 'b', 'c'].map((x) => core.sha256(x));
  assert.notEqual(core.merkleRoot(leaves), core.merkleRoot([leaves[0], leaves[1], core.sha256('z')]));
  assert.equal(core.merkleRoot(leaves), core.merkleRoot(leaves.slice()));
});

test('MCP tools pack, verify, query and diff inline', () => {
  const list = mcp.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(list.result.tools.length, 5);
  const packed = mcp.callTool('kp3_pack_text', { documents: DOCS, name: 'help' });
  assert.equal(mcp.callTool('kp3_verify', { pack: packed.pack, pin: packed.pack.pin }).ok, true);
  const answer = mcp.callTool('kp3_query', { pack: packed.pack, query: 'refunds payment method' });
  assert.equal(answer.results[0].doc, 'guides/refunds.md');
  assert.equal(mcp.callTool('kp3_inspect', { pack: packed.pack }).documents, 3);
  const bad = mcp.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'nope', arguments: {} } });
  assert.equal(bad.result.isError, true);
});

test('studio API packs, verifies and queries over HTTP', async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const home = await (await fetch(base + '/')).text();
    assert.match(home, /KP-3 studio/);
    const demo = await (await fetch(base + '/api/demo')).json();
    assert.equal(core.verifyPack(demo.pack).ok, true);
    const packed = await (await fetch(base + '/api/pack', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'web', documents: DOCS }),
    })).json();
    const verified = await (await fetch(base + '/api/verify', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pack: packed.pack, pin: packed.pack.pin }),
    })).json();
    assert.equal(verified.ok, true);
    const answer = await (await fetch(base + '/api/query', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pack: packed.pack, query: 'password reset' }),
    })).json();
    assert.equal(answer.results[0].doc, 'guides/passwords.md');
  } finally {
    server.close();
  }
});

test('CLI pack, verify, query and receipt round-trip on disk', () => {
  const { execFileSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kp3-'));
  const notes = path.join(dir, 'notes');
  fs.mkdirSync(notes);
  fs.writeFileSync(path.join(notes, 'refunds.md'), DOCS[0].text);
  fs.writeFileSync(path.join(notes, 'passwords.md'), DOCS[1].text);
  const packFile = path.join(dir, 'help.kp3.json');
  const receiptFile = path.join(dir, 'receipt.json');
  const cli = path.join(__dirname, '..', 'src', 'cli.js');
  const packOut = execFileSync(process.execPath, [cli, 'pack', notes, '-o', packFile, '--name', 'help'], { encoding: 'utf8' });
  const pin = packOut.match(/Pin: (sha256:[0-9a-f]{64})/)[1];
  assert.match(execFileSync(process.execPath, [cli, 'verify', packFile, '--pin', pin], { encoding: 'utf8' }), /OK/);
  const queryOut = execFileSync(process.execPath, [cli, 'query', packFile, 'refunds payment method', '--receipt', receiptFile], { encoding: 'utf8' });
  assert.match(queryOut, /refunds/);
  assert.match(execFileSync(process.execPath, [cli, 'receipt-verify', packFile, receiptFile], { encoding: 'utf8' }), /OK/);
  const unpackDir = path.join(dir, 'out');
  execFileSync(process.execPath, [cli, 'unpack', packFile, unpackDir], { encoding: 'utf8' });
  assert.match(fs.readFileSync(path.join(unpackDir, 'refunds.md'), 'utf8'), /Refunds/);
  fs.rmSync(dir, { recursive: true, force: true });
});
