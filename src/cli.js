#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const core = require('./core');

const TEXT_EXT = new Set(['.md', '.txt', '.json', '.csv', '.rst', '.org', '.text']);

function usage() {
  console.log(`KP-3 — pack knowledge into one verifiable file, pin it by digest, query it with receipts.

Usage:
  kp3 pack <folder|files...> -o <pack.kp3.json> [--name NAME] [--description TEXT] [--redact]
  kp3 verify <pack> [--pin sha256:...]
  kp3 inspect <pack> [--json]
  kp3 query <pack> "<question>" [--limit N] [--receipt <file>]
  kp3 receipt-verify <pack> <receipt.json>
  kp3 diff <old-pack> <new-pack>
  kp3 compose <pack-a> <pack-b> -o <out> [--name NAME]
  kp3 unpack <pack> <folder>
  kp3 demo [-o <pack.kp3.json>]
  kp3 serve [--port 4173]
  kp3 mcp

Exit codes: 0 ok, 2 verification failed, 1 usage or IO error.`);
}

function flag(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function readPack(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function collectFiles(inputs) {
  const docs = [];
  for (const input of inputs) {
    const stat = fs.statSync(input);
    if (stat.isDirectory()) {
      const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
          if (entry.name.startsWith('.')) continue;
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (TEXT_EXT.has(path.extname(entry.name).toLowerCase())) {
            docs.push({ path: path.relative(input, full), text: fs.readFileSync(full, 'utf8') });
          }
        }
      };
      walk(input);
    } else {
      docs.push({ path: path.basename(input), text: fs.readFileSync(input, 'utf8') });
    }
  }
  return docs;
}

function writePack(file, pack) {
  fs.writeFileSync(file, JSON.stringify(pack, null, 2) + '\n');
}

function main(argv) {
  const [command, ...args] = argv;
  const valueFlags = new Set(['-o', '--out', '--name', '--description', '--pin', '--limit', '--receipt', '--port']);
  const positional = args.filter((a, i) => !a.startsWith('-') && !(i > 0 && valueFlags.has(args[i - 1])));

  switch (command) {
    case 'pack': {
      const out = flag(args, '-o') || flag(args, '--out');
      if (!positional.length || !out) { usage(); return 1; }
      const docs = collectFiles(positional);
      if (!docs.length) { console.error('No text documents found (.md, .txt, .json, .csv, .rst).'); return 1; }
      const { pack, warnings } = core.packDocuments(docs, {
        name: flag(args, '--name') || path.basename(out).replace(/\.kp3\.json$|\.json$/, ''),
        description: flag(args, '--description') || '',
        redactSecrets: args.includes('--redact'),
      });
      for (const w of warnings) {
        console.error('warning: ' + w.path + ' contains secret-shaped text (' +
          w.secrets.map((s) => s.kind + ' x' + s.count).join(', ') + ')' +
          (args.includes('--redact') ? ' — redacted before packing' : ' — packed as-is; use --redact to strip'));
      }
      writePack(out, pack);
      console.log('Packed ' + pack.documents.length + ' documents, ' + pack.chunks.length + ' chunks -> ' + out);
      console.log('Pin: ' + pack.pin);
      console.log('Share the pin with the file; receivers run: kp3 verify ' + path.basename(out) + ' --pin ' + pack.pin);
      return 0;
    }
    case 'verify': {
      if (!positional[0]) { usage(); return 1; }
      const result = core.verifyPack(readPack(positional[0]), flag(args, '--pin'));
      if (result.ok) {
        console.log('OK — pack verifies' + (result.pinMatch ? ' and matches the pin' : '') + '.');
        console.log('Root: sha256:' + result.root);
        return 0;
      }
      console.error('FAILED — this pack does not verify:');
      for (const e of result.errors) console.error('  - ' + e);
      return 2;
    }
    case 'inspect': {
      if (!positional[0]) { usage(); return 1; }
      const info = core.inspectPack(readPack(positional[0]));
      if (args.includes('--json')) { console.log(JSON.stringify(info, null, 2)); return info.verified ? 0 : 2; }
      console.log(info.name + (info.description ? ' — ' + info.description : ''));
      console.log('Pin: ' + info.pin);
      console.log('Verified: ' + (info.verified ? 'yes' : 'NO — ' + info.errors.join('; ')));
      console.log(info.documents + ' documents, ' + info.chunks + ' chunks, ' + info.words + ' words, ' + info.bytes + ' bytes');
      for (const f of info.files) console.log('  ' + f.path + '  (' + f.chunks + ' chunks, ' + f.words + ' words)');
      return info.verified ? 0 : 2;
    }
    case 'query': {
      if (!positional[0] || !positional[1]) { usage(); return 1; }
      const pack = readPack(positional[0]);
      const result = core.queryPack(pack, positional[1], { limit: Number(flag(args, '--limit')) || 5 });
      if (!result.results.length) console.log('No chunk matched: ' + positional[1]);
      for (const r of result.results) {
        console.log('\n[' + r.chunk + '] score ' + r.score + ' — matched: ' + r.matched.join(', '));
        console.log(r.text.length > 400 ? r.text.slice(0, 400) + '…' : r.text);
      }
      const receiptFile = flag(args, '--receipt');
      if (receiptFile) {
        fs.writeFileSync(receiptFile, JSON.stringify(result.receipt, null, 2) + '\n');
        console.log('\nReceipt written to ' + receiptFile + ' (' + result.receipt.receiptId + ')');
      } else {
        console.log('\nReceipt: ' + result.receipt.receiptId + '  (pack ' + result.packRoot.slice(0, 16) + '…)');
      }
      return 0;
    }
    case 'receipt-verify': {
      if (!positional[0] || !positional[1]) { usage(); return 1; }
      const result = core.verifyReceipt(readPack(positional[0]), JSON.parse(fs.readFileSync(positional[1], 'utf8')));
      if (result.ok) { console.log('OK — receipt reproduces exactly against this pack.'); return 0; }
      console.error('FAILED:'); for (const e of result.errors) console.error('  - ' + e);
      return 2;
    }
    case 'diff': {
      if (!positional[0] || !positional[1]) { usage(); return 1; }
      const d = core.diffPacks(readPack(positional[0]), readPack(positional[1]));
      console.log('Roots: ' + d.fromRoot.slice(0, 16) + '… -> ' + d.toRoot.slice(0, 16) + '…' + (d.sameRoot ? ' (identical)' : ''));
      for (const [label, list] of [['added', d.added], ['removed', d.removed], ['changed', d.changed]]) {
        console.log(label + ': ' + (list.length ? list.join(', ') : '(none)'));
      }
      console.log('unchanged: ' + d.unchanged.length + ' documents');
      return 0;
    }
    case 'compose': {
      const out = flag(args, '-o') || flag(args, '--out');
      if (!positional[0] || !positional[1] || !out) { usage(); return 1; }
      const { pack, conflicts } = core.composePacks(readPack(positional[0]), readPack(positional[1]), { name: flag(args, '--name') });
      for (const c of conflicts) console.error('conflict: ' + c + ' differs between packs — kept the first pack\u2019s version');
      writePack(out, pack);
      console.log('Composed ' + pack.documents.length + ' documents -> ' + out);
      console.log('Pin: ' + pack.pin);
      return 0;
    }
    case 'unpack': {
      if (!positional[0] || !positional[1]) { usage(); return 1; }
      const pack = readPack(positional[0]);
      const check = core.verifyPack(pack);
      if (!check.ok) { console.error('Refusing to unpack an unverified pack: ' + check.errors[0]); return 2; }
      const dest = path.resolve(positional[1]);
      for (const doc of pack.documents) {
        const rel = core.safePath(doc.path);
        if (!rel) { console.error('Skipping unsafe path: ' + doc.path); continue; }
        const target = path.join(dest, rel);
        if (!target.startsWith(dest + path.sep)) { console.error('Skipping escaping path: ' + doc.path); continue; }
        const text = pack.chunks.filter((c) => c.doc === doc.path)
          .sort((a, b) => a.ordinal - b.ordinal).map((c) => c.text).join('\n\n');
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, text + '\n');
        console.log('wrote ' + rel);
      }
      console.log('Note: unpacked text is rebuilt from chunks, so original blank lines may differ.');
      return 0;
    }
    case 'demo': {
      const pack = core.demoPack();
      const out = flag(args, '-o') || flag(args, '--out');
      if (out) { writePack(out, pack); console.log('Demo pack -> ' + out); }
      console.log('Pin: ' + pack.pin);
      const result = core.queryPack(pack, 'what does verification prove', { limit: 2 });
      for (const r of result.results) console.log('[' + r.chunk + '] ' + r.text.split('\n')[0]);
      console.log('Receipt: ' + result.receipt.receiptId);
      return 0;
    }
    case 'serve': {
      const { start } = require('./server');
      const port = Number(flag(args, '--port')) || 4173;
      start(port);
      return 0;
    }
    case 'mcp': {
      require('./mcp').start();
      return 0;
    }
    default:
      usage();
      return command ? 1 : 0;
  }
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error('error: ' + err.message);
    process.exitCode = 1;
  }
}

module.exports = { main, collectFiles };
